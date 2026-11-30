import type { Repo, SyncStatus } from './repo';
import { emptyData } from './repo';
import type { Coll, DataSet } from './types';
import { BUCKETED, COLLS } from './types';
import { riyadhDate } from './util';

/* Cloud edition storage on the artifact's document database.
 * - Settings, users, products, shifts, purchases: one document per record.
 * - Append-only records (sales, refunds, cash moves, stock movements, scans) are packed into
 *   per-device, per-day bucket documents (<= ~180 KB each) so years of trading fit the store.
 * - Each device only ever writes its own buckets, so devices never overwrite each other's sales.
 * - Writes are queued per document, retried with backoff, and reported as "pending". */

type Body = Record<string, unknown>;
const MAX_BUCKET = 180_000;

export class CloudRepo implements Repo {
  kind = 'cloud' as const;
  private cache = new Map<Coll, Map<string, Body>>();
  private chains = new Map<string, Promise<void>>();
  private pendingDocs = new Set<string>();
  private inflight = new Map<string, number>();
  private lastSync: number | null = null;
  private err: string | undefined;
  private derived: DataSet = emptyData();
  private onRemote: () => void = () => {};

  constructor(private db: any, private device: string) {
    for (const c of COLLS) this.cache.set(c, new Map());
  }

  start(onRemote: () => void): Promise<DataSet> {
    this.onRemote = onRemote;
    return new Promise((resolve) => {
      const seen = new Set<Coll>();
      let done = false;
      const finish = () => { if (!done) { done = true; this.derive(); resolve(this.derived); } };
      const timer = setTimeout(() => { this.err = 'تعذّر الوصول للسحابة — قد تكون البيانات غير محدثة'; finish(); }, 12000);
      for (const c of COLLS) {
        this.db.collection(c).onSnapshot(
          (snap: any) => {
            const m = this.cache.get(c)!;
            for (const ch of snap.docChanges()) {
              if (ch.type === 'removed') { if (!this.pendingDocs.has(c + '/' + ch.doc.id)) m.delete(ch.doc.id); continue; }
              const remote = ch.doc.data() as Body;
              // never let a stale snapshot drop records we wrote locally but have not confirmed yet
              if (BUCKETED.includes(c) && this.pendingDocs.has(c + '/' + ch.doc.id)) {
                const local = (m.get(ch.doc.id)?.items || {}) as Body;
                m.set(ch.doc.id, { items: { ...(remote.items as Body || {}), ...local } });
              } else if (!this.pendingDocs.has(c + '/' + ch.doc.id)) m.set(ch.doc.id, remote);
            }
            if (!snap.metadata.fromCache) { this.lastSync = Date.now(); this.err = undefined; }
            seen.add(c);
            if (done) { this.derive(); this.onRemote(); } else if (seen.size === COLLS.length) { clearTimeout(timer); finish(); }
          },
          (e: any) => { this.err = 'انقطع الاتصال بالسحابة (' + (e?.code || 'error') + ')'; seen.add(c); if (!done && seen.size === COLLS.length) { clearTimeout(timer); finish(); } this.onRemote(); },
        );
      }
    });
  }

  private derive() {
    const d = emptyData();
    for (const c of COLLS) {
      const arr = d[c] as unknown[];
      for (const body of this.cache.get(c)!.values()) {
        if (BUCKETED.includes(c)) arr.push(...Object.values((body.items || {}) as Body));
        else arr.push(body);
      }
    }
    this.derived = d;
  }
  snapshot() { return this.derived; }

  private bucketId(c: Coll, rec: { id: string; ts?: number; bizDate?: string }) {
    const m = this.cache.get(c)!;
    const day = (rec.bizDate || riyadhDate(rec.ts || Date.now())).replace(/-/g, '');
    for (let n = 0; n < 500; n++) {
      const id = `${this.device}_${day}_${n}`;
      const doc = m.get(id);
      if (!doc) return id;
      const items = (doc.items || {}) as Body;
      if (items[rec.id] || JSON.stringify(doc).length < MAX_BUCKET) return id;
    }
    throw new Error('bucket overflow');
  }

  putMany(items: [Coll, { id: string }][]): Promise<void> {
    const dirty = new Set<string>();
    for (const [c, r] of items) {
      const m = this.cache.get(c)!;
      if (BUCKETED.includes(c)) {
        const id = this.bucketId(c, r as any);
        const doc = m.get(id) || { items: {} };
        m.set(id, { items: { ...(doc.items as Body), [r.id]: JSON.parse(JSON.stringify(r)) } });
        dirty.add(c + '/' + id);
      } else {
        m.set(r.id, JSON.parse(JSON.stringify(r)));
        dirty.add(c + '/' + r.id);
      }
    }
    this.derive();
    return Promise.all(Array.from(dirty).map((p) => this.flush(p))).then(() => undefined);
  }

  private flush(path: string): Promise<void> {
    this.pendingDocs.add(path);
    const prev = this.chains.get(path) || Promise.resolve();
    const next = prev.then(async () => {
      const [c, id] = path.split('/') as [Coll, string];
      for (let attempt = 0; ; attempt++) {
        const body = this.cache.get(c)!.get(id);
        try {
          if (body) await this.db.doc(path).set(body); else await this.db.doc(path).delete();
          this.lastSync = Date.now(); this.err = undefined;
          return;
        } catch (e: any) {
          const code = e?.code || 'unavailable';
          if (code === 'quota_exceeded' || code === 'invalid_argument' || code === 'revoked' || attempt > 8) {
            this.err = 'فشل الحفظ في السحابة (' + code + ')'; this.onRemote();
            throw e;
          }
          this.err = 'جارٍ إعادة المحاولة…';
          await new Promise((r) => setTimeout(r, Math.min(30000, 800 * 2 ** attempt) + Math.random() * 400));
        }
      }
    });
    this.inflight.set(path, (this.inflight.get(path) || 0) + 1);
    const settle = () => {
      const n = (this.inflight.get(path) || 1) - 1;
      if (n <= 0) { this.inflight.delete(path); this.chains.delete(path); this.pendingDocs.delete(path); } else this.inflight.set(path, n);
      this.onRemote();
    };
    this.chains.set(path, next.then(settle, settle));
    return next;
  }

  remove(c: Coll, id: string) {
    this.cache.get(c)!.delete(id); this.derive();
    return this.flush(c + '/' + id);
  }
  async wipe() {
    const paths: string[] = [];
    for (const c of COLLS) for (const id of this.cache.get(c)!.keys()) paths.push(c + '/' + id);
    for (const c of COLLS) this.cache.get(c)!.clear();
    this.derive();
    for (const p of paths) await this.flush(p);
  }
  status(): SyncStatus { return { online: typeof navigator === 'undefined' || navigator.onLine, pending: this.pendingDocs.size, lastSync: this.lastSync, error: this.err }; }
}

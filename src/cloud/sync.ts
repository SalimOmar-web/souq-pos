// Sends the shop's changes to the cloud, in order, from the on-device queue. The till never waits for it:
// sales are saved on the tablet first; this catches up whenever there is internet.
import { riyadhDate } from '../core/util';
import type { Coll, DataSet } from '../core/types';
import { COLLS } from '../core/types';
import { CLOUD_COLLS, cloudError, isAppend, isSizeError, type CloudBackend, type WriteOp } from './backend';
import type { Outbox, QOp } from './outbox';

/** a day document is closed and a new one started past this size (Firestore's limit is 1 MiB) */
export const PART_LIMIT = 700_000;
const BATCH_OPS = 400, BATCH_BYTES = 3_500_000;
const BACKOFF = [3_000, 10_000, 30_000, 60_000, 120_000];

export interface SyncStatus { pending: number; lastOk: number | null; error?: string; busy: boolean; uploaded: number }
type Parts = Record<string, { part: number; bytes: number }>;

/** day documents are named and filtered by epoch|day, so an "erase everything" starts a fresh, empty set */
export const pad = (e: number) => String(e).padStart(4, '0');
export const bucketPath = (c: Coll, epoch: number, day: string, device: string, part: number) => `${c}/${pad(epoch)}_${day}_${device}_${part}`;
const dayOf = (r: any) => (typeof r.bizDate === 'string' ? r.bizDate : riyadhDate(r.ts || Date.now()));
const size = (r: unknown) => Math.ceil(JSON.stringify(r).length * 1.1) + 32;

export class CloudSync {
  private status: SyncStatus = { pending: 0, lastOk: null, busy: false, uploaded: 0 };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private fails = 0; private running = false; private stopped = false;
  private epoch = 1; private parts: Parts = {};
  private lastStock = 0; private lastBeat = 0;
  private beat: ReturnType<typeof setInterval> | null = null;

  constructor(
    private b: CloudBackend, private out: Outbox, private device: string,
    private opts: { now?: () => number; stock?: () => Record<string, number>; version?: string; storeName?: () => string } = {},
  ) {}
  private now() { return (this.opts.now || Date.now)(); }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  get state() { return this.status; }
  private emit(p: Partial<SyncStatus>) { this.status = { ...this.status, ...p }; this.listeners.forEach((f) => f()); }

  /** reads where the queue left off and which "epoch" the cloud store is on */
  async init() {
    this.parts = (await this.out.getMeta<Parts>('parts')) || {};
    const e = await this.out.getMeta<number>('epoch');
    if (e) this.epoch = e;
    else {
      const store = await this.b.get('meta/store').catch(() => undefined);
      this.epoch = store?.epoch || 1;
      if (!store) await this.b.commit([{ t: 'set', path: 'meta/store', data: { epoch: this.epoch, created: this.now(), name: this.opts.storeName?.() || '' } }]);
      await this.out.setMeta('epoch', this.epoch);
    }
    this.emit({ pending: await this.out.count(), lastOk: (await this.out.getMeta<number>('lastOk')) || null });
  }

  /** queues every record the tablet already has (first connection, or "send everything again") */
  async backfill(data: DataSet, lazy: Partial<Record<Coll, any[]>> = {}) {
    const ops: QOp[] = [];
    for (const c of COLLS) {
      if (!CLOUD_COLLS(c)) continue;
      for (const r of (lazy[c] || (data[c] as any[]))) ops.push({ op: 'put', c, r });
    }
    for (let i = 0; i < ops.length; i += 500) await this.out.add(ops.slice(i, i + 500));
    this.emit({ pending: await this.out.count() });
    return ops.length;
  }

  start() {
    this.stopped = false;
    if (typeof window !== 'undefined') window.addEventListener('online', this.kick);
    // the owner sees when the shop was last heard from, even on a quiet day
    this.beat = setInterval(() => { if (!this.running && this.now() - this.lastBeat > 4 * 60_000) this.flush(true).catch(() => {}); }, 60_000);
    this.kick();
  }
  stop() {
    this.stopped = true;
    if (typeof window !== 'undefined') window.removeEventListener('online', this.kick);
    if (this.timer) clearTimeout(this.timer);
    if (this.beat) clearInterval(this.beat);
  }
  /** something was queued: send soon (several quick sales travel together) */
  kick = () => {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; this.flush().catch(() => {}); }, 400);
  };

  /** Sends what is queued, batch by batch, until empty or offline. `beat` sends the heartbeat even if nothing is queued. */
  async flush(beat = false): Promise<boolean> {
    if (this.running) return false;
    this.running = true; this.emit({ busy: true });
    let sizeRetries = 0;
    try {
      for (;;) {
        const entries = await this.out.peek(BATCH_OPS);
        if (!entries.length && !beat) { this.emit({ pending: 0 }); break; }
        beat = false;
        // housekeeping commands run on their own
        const head = entries[0]?.v;
        if (head && (head.op === 'wipe' || head.op === 'purge')) {
          if (head.op === 'wipe') await this.wipeCloud(); else await this.purge(head.c, head.cutoff);
          await this.out.drop([entries[0].k]);
          continue;
        }
        const take: typeof entries = [];
        for (const e of entries) { if (e.v.op === 'wipe' || e.v.op === 'purge') break; take.push(e); }
        const parts: Parts = JSON.parse(JSON.stringify(this.parts));
        const { ops, used, stockTouched, keys } = this.build(take, parts);
        const rest = (await this.out.count()) - used.length;
        ops.push({ t: 'set', path: `meta/dev_${this.device}`, data: { device: this.device, at: this.now(), pending: rest, v: this.opts.version || '' } });
        if (this.opts.stock && (stockTouched || this.now() - this.lastStock > 30 * 60_000)) {
          ops.push({ t: 'set', path: 'meta/stock', data: { at: this.now(), device: this.device, levels: this.opts.stock() } });
          this.lastStock = this.now();
        }
        try {
          await this.b.commit(ops);
        } catch (e) {
          if (isSizeError(e) && sizeRetries++ < 6) {
            // a day document filled up (or already existed in the cloud): start new ones and try again
            for (const k of keys) this.parts[k] = { part: (this.parts[k]?.part ?? 0) + 1, bytes: 0 };
            await this.out.setMeta('parts', this.parts);
            continue;
          }
          throw e;
        }
        this.parts = parts;
        await this.out.setMeta('parts', parts);
        await this.out.drop(used);
        this.lastBeat = this.now(); this.fails = 0;
        await this.out.setMeta('lastOk', this.lastBeat);
        this.emit({ lastOk: this.lastBeat, error: undefined, pending: rest, uploaded: this.status.uploaded + used.length });
        if (!rest) break;
      }
      return true;
    } catch (e) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      this.emit({ error: offline ? 'لا يوجد اتصال بالإنترنت — سيُرسل تلقائياً عند عودته' : cloudError(e), pending: await this.out.count().catch(() => this.status.pending) });
      if (!this.stopped && !offline) {
        const wait = BACKOFF[Math.min(this.fails++, BACKOFF.length - 1)];
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.timer = null; this.flush().catch(() => {}); }, wait);
      }
      return false;
    } finally {
      this.running = false; this.emit({ busy: false });
    }
  }

  /** turns queued changes into cloud writes: day documents for sales and the like, one document per record otherwise */
  private build(entries: { k: number; v: QOp }[], parts: Parts) {
    const ops: WriteOp[] = []; const used: number[] = [];
    const groups = new Map<string, { path: string; items: any[]; fields: Record<string, unknown> }>();
    const sets = new Map<string, WriteOp>();
    let bytes = 0; let stockTouched = false; const keys = new Set<string>();
    for (const { k, v } of entries) {
      if (v.op !== 'put' && v.op !== 'del') break;
      const rec: Record<string, any> = v.op === 'put' ? v.r : { id: v.id, _del: 1, ts: this.now() };
      const n = size(rec);
      if (used.length && bytes + n > BATCH_BYTES) break;
      bytes += n; used.push(k);
      if (v.c === 'sales' || v.c === 'refunds' || v.c === 'movements') stockTouched = true;
      if (isAppend(v.c)) {
        const day = dayOf(rec); const key = `${v.c}|${day}|${this.device}`;
        let p = parts[key] || { part: 0, bytes: 0 };
        if (p.bytes && p.bytes + n > PART_LIMIT) p = { part: p.part + 1, bytes: 0 };
        p = { ...p, bytes: p.bytes + n }; parts[key] = p; keys.add(key);
        const path = bucketPath(v.c, this.epoch, day, this.device, p.part);
        const g = groups.get(path) || { path, items: [] as any[], fields: { e: this.epoch, day, dev: this.device, ed: `${pad(this.epoch)}|${day}` } };
        g.items.push(rec); groups.set(path, g);
      } else if (v.op === 'put') sets.set(`${v.c}/${v.r.id}`, { t: 'set', path: `${v.c}/${v.r.id}`, data: v.r });
      else sets.set(`${v.c}/${v.id}`, { t: 'del', path: `${v.c}/${v.id}` });
    }
    for (const g of groups.values()) ops.push({ t: 'append', path: g.path, items: g.items, fields: g.fields });
    ops.push(...sets.values());
    return { ops, used, stockTouched, keys: [...keys] };
  }

  /** "erase everything" on the tablet: delete what the rules allow and move to a new, empty epoch */
  private async wipeCloud() {
    this.epoch += 1; this.parts = {};
    for (const c of COLLS) {
      if (!CLOUD_COLLS(c) || isAppend(c)) continue;
      const docs = await this.b.list(c);
      for (let i = 0; i < docs.length; i += 400) await this.b.commit(docs.slice(i, i + 400).map((d) => ({ t: 'del', path: `${c}/${d.id}` }) as WriteOp));
    }
    await this.b.commit([{ t: 'set', path: 'meta/store', data: { epoch: this.epoch, created: this.now(), name: this.opts.storeName?.() || '' } }, { t: 'del', path: 'meta/stock' }]);
    await this.out.setMeta('epoch', this.epoch); await this.out.setMeta('parts', {});
  }
  /** attendance photos past the retention period leave the cloud too */
  private async purge(c: Coll, cutoff: number) {
    const old = await this.b.list(c, { field: 'ts', lt: cutoff });
    for (let i = 0; i < old.length; i += 400) await this.b.commit(old.slice(i, i + 400).map((d) => ({ t: 'del', path: `${c}/${d.id}` }) as WriteOp));
  }
}

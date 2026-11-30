import { describe, expect, it } from 'vitest';
import { CloudRepo } from '../src/core/cloudRepo';
import { PosStore, newCart } from '../src/core/store';

/** Minimal in-memory stand-in for the artifact document database (same call shapes). */
function fakeDb(opts: { failFirst?: number } = {}) {
  const docs = new Map<string, any>();
  const listeners = new Map<string, Set<(s: any) => void>>();
  let fails = opts.failFirst || 0; let writes = 0;
  const notify = (coll: string, id: string, type: 'added' | 'modified' | 'removed', body?: any) => {
    for (const l of listeners.get(coll) || []) l({ docs: [], docChanges: () => [{ type, doc: { id, data: () => body } }], metadata: { fromCache: false, hasPendingWrites: false } });
  };
  return {
    docs, get writes() { return writes; },
    collection: (c: string) => ({
      onSnapshot(next: (s: any) => void) {
        if (!listeners.has(c)) listeners.set(c, new Set());
        listeners.get(c)!.add(next);
        const changes = Array.from(docs.entries()).filter(([k]) => k.startsWith(c + '/')).map(([k, v]) => ({ type: 'added', doc: { id: k.split('/')[1], data: () => v } }));
        setTimeout(() => next({ docs: [], docChanges: () => changes, metadata: { fromCache: false, hasPendingWrites: false } }), 1);
        return () => listeners.get(c)!.delete(next);
      },
    }),
    doc: (path: string) => ({
      async set(body: any) {
        if (fails > 0) { fails--; throw { code: 'unavailable' }; }
        writes++;
        const existed = docs.has(path); docs.set(path, JSON.parse(JSON.stringify(body)));
        const [c, id] = path.split('/'); notify(c, id, existed ? 'modified' : 'added', docs.get(path));
      },
      async delete() { docs.delete(path); const [c, id] = path.split('/'); notify(c, id, 'removed'); },
    }),
  };
}

describe('cloud edition storage', () => {
  it('two devices sell offline-style, retries succeed, and an owner device sees both', async () => {
    const db = fakeDb({ failFirst: 2 });
    let t = Date.UTC(2026, 10, 30, 7);
    const a = await new PosStore(new CloudRepo(db, 'A'), 'A', () => (t += 1000)).init();
    await a.setup({ storeName: 'م', vatNo: '310122393500003' }, { name: 'مالك', pin: '1234' });
    await a.saveProduct({ id: 'p', name: 'لوز', category: 'مكسرات', unit: 'pc', price: 1150, cost: 600, barcodes: ['1'], vat: 'S', active: true, updatedAt: 0 }, 1000);
    await new Promise((r) => setTimeout(r, 4000)); // let retries drain
    const b = await new PosStore(new CloudRepo(db, 'B'), 'B', () => (t += 1000)).init();
    await b.login(b.data.users[0].id, '1234');
    // the last unit sold on both devices: both sales are kept, stock goes negative and is visible as a discrepancy
    await a.openShift(0); await b.openShift(0);
    const ca = newCart(); ca.lines.push({ key: '1', pid: 'p', qty: 1000, disc: 0 });
    const cb = newCart(); cb.lines.push({ key: '2', pid: 'p', qty: 1000, disc: 0 });
    const sa = await a.completeSale(ca, [{ method: 'cash', amount: 1150 }], 1150);
    const sb = await b.completeSale(cb, [{ method: 'cash', amount: 1150 }], 1150);
    expect(sa.no).toBe('A-000001'); expect(sb.no).toBe('B-000001');
    await new Promise((r) => setTimeout(r, 300));
    const owner = await new PosStore(new CloudRepo(db, 'C'), 'C').init();
    expect(owner.data.sales.length).toBe(2);
    expect(owner.stock('p')).toBe(-1000);
    expect(a.repo.status().pending).toBe(0);
  }, 15000);
});

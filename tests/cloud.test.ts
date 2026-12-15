import { describe, expect, it } from 'vitest';
import { MemoryRepo } from '../src/core/repo';
import { PosStore, newCart } from '../src/core/store';
import type { Coll, Product } from '../src/core/types';
import { FakeBackend } from '../src/cloud/fake';
import { MemoryOutbox, type QOp } from '../src/cloud/outbox';
import { CloudSync } from '../src/cloud/sync';
import { CloudViewRepo, downloadAll } from '../src/cloud/viewRepo';
import { CLOUD_COLLS } from '../src/cloud/backend';
import { buildMonitor } from '../src/core/monitor';

/** like the tablet's on-device storage: every write also queues its upload ticket */
class QueueingRepo extends MemoryRepo {
  out = new MemoryOutbox(); onQueued = () => {};
  async putMany(items: [Coll, { id: string }][]) {
    await super.putMany(items);
    await this.out.add(items.filter(([c]) => CLOUD_COLLS(c)).map(([c, r]) => ({ op: 'put', c, r }) as QOp));
    this.onQueued();
  }
  async wipe() { await super.wipe(); await this.out.add([{ op: 'wipe' }]); }
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const P = (id: string, name: string, price: number): Product => ({ id, name, category: 'قهوة', unit: 'pc', price, cost: 1000, barcodes: [], vat: 'S', active: true, updatedAt: 0 });

async function shop() {
  let t = Date.UTC(2026, 11, 14, 9, 0, 0);
  const repo = new QueueingRepo();
  const s = await new PosStore(repo, 'A', () => (t += 60_000)).init();
  await s.setup({ storeName: 'مذاق الفنجان', vatNo: '310122393500003', vatRegistered: true }, { name: 'سالم', pin: '1234' });
  await s.saveProduct(P('c1', 'قهوة شاجي', 4500), 20_000);
  await s.saveProduct(P('c2', 'هيل', 1500), 10_000);
  await s.openShift(20_000);
  const sell = async (pid: string, n = 1) => {
    const c = newCart(); c.lines.push({ key: 'k' + Math.random(), pid, qty: n * 1000, disc: 0 });
    const total = s.priceCart(c).t.total;
    return s.completeSale(c, [{ method: 'cash', amount: total }], total);
  };
  const cloud = new FakeBackend();
  await cloud.signUp('owner@shop.sa', 'secret1');
  const sync = new CloudSync(cloud, repo.out, 'A', { stock: () => Object.fromEntries(s.stockMap()), now: () => t });
  await sync.init();
  await sync.backfill(s.data);
  return { s, repo, cloud, sync, sell, clock: { get: () => t, set: (v: number) => { t = v; } } };
}

describe('cloud sync from the tablet', () => {
  it('sends records, packs sales into day documents, reports stock and a heartbeat', async () => {
    const { s, cloud, sync, sell } = await shop();
    await sell('c1', 2); await sell('c2');
    expect(await sync.flush()).toBe(true);
    const d = cloud.dump();
    const day = Object.keys(d).filter((k) => k.startsWith('sales/'));
    expect(day).toEqual(['sales/0001_2026-12-14_A_0']);
    expect(d[day[0]].items).toHaveLength(2);
    expect(d[day[0]].ed).toBe('0001|2026-12-14');
    expect(d['products/c1'].name).toBe('قهوة شاجي');
    expect(d['meta/dev_A'].pending).toBe(0);
    expect(d['meta/stock'].levels.c1).toBe(18_000);
    expect(d['meta/store'].epoch).toBe(1);
    expect(sync.state.pending).toBe(0);
    expect(Object.keys(d).some((k) => k.startsWith('scans/'))).toBe(false);
    expect(s.data.sales).toHaveLength(2);
  });

  it('keeps selling offline and catches up when the internet returns', async () => {
    const { cloud, sync, sell } = await shop();
    await sync.flush();
    cloud.online = false;
    await sell('c1'); await sell('c1');
    expect(await sync.flush()).toBe(false);
    expect(sync.state.pending).toBe(2);
    expect(sync.state.error).toBeTruthy();
    cloud.online = true;
    expect(await sync.flush()).toBe(true);
    expect(sync.state.pending).toBe(0);
    expect(sync.state.error).toBeUndefined();
    expect(cloud.dump()['sales/0001_2026-12-14_A_0'].items).toHaveLength(2);
  });

  it('a record sent twice is stored once', async () => {
    const { s, repo, cloud, sync, sell } = await shop();
    await sell('c1');
    await sync.flush();
    await repo.out.add([{ op: 'put', c: 'sales', r: s.data.sales[0] }]);
    await sync.flush();
    expect(cloud.dump()['sales/0001_2026-12-14_A_0'].items).toHaveLength(1);
  });

  it('starts a new day document before one gets too large, and recovers if the cloud says it is full', async () => {
    const { s, repo, cloud, sync } = await shop();
    await sync.flush();
    const big = 'x'.repeat(150_000);
    for (let i = 0; i < 9; i++) await s.waste('c2', 10, big + i);
    await sync.flush();
    const parts = Object.keys(cloud.dump()).filter((k) => k.startsWith('movements/0001_2026-12-14_A_'));
    expect(parts.length).toBeGreaterThan(1);
    // the queue's own record of sizes is lost (e.g. reinstall) while the cloud document is nearly full
    await repo.out.setMeta('parts', {});
    (sync as any).parts = {};
    for (let i = 0; i < 3; i++) await s.waste('c2', 10, big + 'b' + i);
    expect(await sync.flush()).toBe(true);
    const view = new CloudViewRepo(cloud, 35, () => Date.UTC(2026, 11, 14, 12));
    const data = await view.start(() => {});
    expect(data.movements.filter((m) => m.reason?.startsWith('x')).length).toBe(12);
  });
});

describe("owner's remote view", () => {
  it('shows the shop live, read-only, with the shop’s own stock', async () => {
    const { s, cloud, sync, sell, clock } = await shop();
    await sell('c1');
    await sync.flush();
    let changed = 0;
    const view = new CloudViewRepo(cloud, 35, () => clock.get());
    const owner = await new PosStore(view, 'OWNER', () => clock.get()).init();
    view.start; // already started by init
    expect(owner.data.sales).toHaveLength(1);
    expect(owner.stock('c1')).toBe(19_000);
    expect(owner.settings.storeName).toBe('مذاق الفنجان');
    expect(owner.repo.remoteDevices!()[0].device).toBe('A');
    owner.subscribe(() => changed++);
    await sell('c1'); await sync.flush();
    await tick(80);
    expect(owner.data.sales).toHaveLength(2);
    expect(owner.stock('c1')).toBe(18_000);
    expect(changed).toBeGreaterThan(0);
    // from the owner's phone only products and prices change; stock, shifts and sales stay at the shop
    await owner.login(owner.data.users[0].id, '1234');
    await expect(owner.waste('c1', 1000, 'x')).rejects.toThrow('المنتجات والأسعار فقط');
    await expect(owner.openShift(0)).rejects.toThrow('المنتجات والأسعار فقط');
    // and a second account cannot see this shop
    const other = new FakeBackend();
    (other as any).st = (cloud as any).st;
    await other.signUp('someone@else.sa', 'secret2');
    expect(await other.list('sales')).toEqual([]);
  });

  it('erasing everything on the tablet starts an empty store in the cloud; day records stay protected', async () => {
    const { s, cloud, sync, sell } = await shop();
    await sell('c1'); await sync.flush();
    await expect(cloud.commit([{ t: 'del', path: 'sales/0001_2026-12-14_A_0' }])).rejects.toThrow('cannot be deleted');
    await s.wipeAll();
    await sync.flush();
    const d = cloud.dump();
    expect(d['meta/store'].epoch).toBe(2);
    expect(d['products/c1']).toBeUndefined();
    const view = new CloudViewRepo(cloud, 35, () => Date.UTC(2026, 11, 14, 12));
    const data = await view.start(() => {});
    expect(data.sales).toHaveLength(0);
    expect(data.products).toHaveLength(0);
  });

  it('a replacement tablet restores everything from the cloud', async () => {
    const { cloud, sync, sell } = await shop();
    await sell('c1'); await sell('c2'); await sync.flush();
    const data = await downloadAll(cloud);
    const fresh = await new PosStore(new MemoryRepo(), 'B').init();
    const n = await fresh.restoreFromCloud(data);
    expect(n).toBeGreaterThan(5);
    expect(fresh.data.sales).toHaveLength(2);
    expect(fresh.stock('c1')).toBe(19_000);
    expect(fresh.settings.setupDone).toBe(true);
    await expect(fresh.restoreFromCloud(data)).rejects.toThrow('مُعدّ مسبقاً');
  });
});

describe('removals log and dashboard', () => {
  it('records items taken off before payment and shows them with shift variances', async () => {
    const { s, sell, sync, cloud } = await shop();
    await sell('c1');
    s.logCartChange('remove', [{ pid: 'c1', qty: 1000 }], 'cart1');
    s.logCartChange('clear', [{ pid: 'c1', qty: 2000 }, { pid: 'c2', qty: 1000 }], 'cart2');
    await tick();
    expect(s.data.audit).toHaveLength(2);
    expect(s.data.audit[0].value).toBe(4500);
    expect(s.data.audit[1].value).toBe(10_500);
    await s.closeShift(20_000 + 4500 - 1000, 'عد');
    const m = buildMonitor(s, Date.UTC(2026, 11, 14, 15));
    expect(m.invoices).toBe(1);
    expect(m.removals).toBe(2);
    expect(m.removedValue).toBe(15_000);
    expect(m.byUser[0]).toMatchObject({ name: 'سالم', invoices: 1, removals: 2 });
    const kinds = m.alerts.map((a) => a.kind);
    expect(kinds).toContain('variance');
    expect(kinds).toContain('removal');
    expect(kinds).toContain('clear');
    expect(m.alerts.find((a) => a.kind === 'variance')!.text).toContain('عجز 10.00');
    await sync.flush();
    expect(Object.keys(cloud.dump()).some((k) => k.startsWith('audit/0001_2026-12-14_A_'))).toBe(true);
  });
});

describe("changes from the owner's phone", () => {
  const setup = async () => {
    const shopCtx = await shop();
    const { s, cloud, sync, clock } = shopCtx;
    await sync.flush();
    const view = new CloudViewRepo(cloud, 35, () => clock.get());
    const owner = await new PosStore(view, 'PHONE', () => clock.get()).init();
    await owner.login(owner.data.users[0].id, '1234');
    const { watchCommands } = await import('../src/cloud/runtime');
    const stop = watchCommands(cloud, s);
    return { ...shopCtx, owner, view, stop };
  };

  it('a price change from the phone reaches the tablet without undoing a cost change made there', async () => {
    const { s, owner, view, cloud, sync, stop } = await setup();
    await s.login(s.data.users[0].id, '1234');
    const p = owner.product('c1')!;
    await owner.saveProduct({ ...p, price: 4800 });
    expect(owner.product('c1')!.price).toBe(4800); // shown at once on the phone
    expect(view.pendingIds().has('c1')).toBe(true);
    const cmd = Object.entries(cloud.dump()).find(([k]) => k.startsWith('cmd/'))![1];
    expect(cmd.patch).toEqual({ price: 4800 });
    expect(cmd.label).toContain('45.00 ← 48.00');
    // meanwhile at the shop a purchase changes the cost
    await s.receivePurchase({ supplier: 'مورد', lines: [{ pid: 'c1', qty: 20_000, unitCost: 2000 }], vatInput: 0, paidBy: 'cash' });
    const cost = s.product('c1')!.cost;
    expect(cost).not.toBe(1000);
    await tick(60);
    expect(s.product('c1')!.price).toBe(4800);
    expect(s.product('c1')!.cost).toBe(cost);
    expect(Object.entries(cloud.dump()).find(([k]) => k.startsWith('cmd/'))![1].st).toBe('done');
    await sync.flush(); await tick(80);
    expect(view.pendingIds().size).toBe(0);
    expect(owner.product('c1')!.price).toBe(4800);
    expect(owner.product('c1')!.cost).toBe(cost);
    stop();
  });

  it('a new product with stock, a new category; applying twice changes nothing; other changes are refused', async () => {
    const { s, owner, cloud, stop } = await setup();
    await owner.addCategory('هدايا');
    await owner.saveProduct({ ...P('g1', 'علبة هدايا', 9900), category: 'هدايا' }, 12_000);
    expect(owner.product('g1')!.name).toBe('علبة هدايا');
    await tick(60);
    expect(s.settings.categories).toContain('هدايا');
    expect(s.product('g1')!.price).toBe(9900);
    expect(s.stock('g1')).toBe(12_000);
    // the tablet restarts before it could mark it done: the same change arrives again
    stop();
    const cmd = Object.values(cloud.dump()).find((c: any) => c.pid === 'g1') as any;
    await cloud.commit([{ t: 'set', path: `cmd/${cmd.id}`, data: { ...cmd, open: 1, st: 'new' } }]);
    const { watchCommands } = await import('../src/cloud/runtime');
    const stop2 = watchCommands(cloud, s);
    await tick(60);
    expect(s.stock('g1')).toBe(12_000);
    expect(s.data.movements.filter((m) => m.pid === 'g1')).toHaveLength(1);
    // counting stock or selling is not done from the phone
    await expect(owner.waste('c1', 1000, 'x')).rejects.toThrow('المنتجات والأسعار فقط');
    stop2();
  });

  it('a change the shop cannot accept is marked failed with the reason', async () => {
    const { s, owner, cloud, stop } = await setup();
    await s.login(s.data.users[0].id, '1234');
    stop(); // the shop adds a barcode before the phone hears of it
    await s.saveProduct({ ...s.product('c1')!, barcodes: ['6281234567890'] });
    await owner.saveProduct({ ...owner.product('c2')!, barcodes: ['6281234567890'] });
    const { watchCommands } = await import('../src/cloud/runtime');
    const stop2 = watchCommands(cloud, s);
    await tick(60);
    const cmd = Object.values(cloud.dump()).find((c: any) => c.pid === 'c2' && c.kind === 'product') as any;
    expect(cmd.st).toBe('failed');
    expect(cmd.error).toContain('مستخدم للمنتج');
    expect(s.product('c2')!.barcodes).toEqual([]);
    stop2();
  });
});

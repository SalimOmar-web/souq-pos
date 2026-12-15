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
    // nothing can be changed from the owner's phone
    await owner.login(owner.data.users[0].id, '1234');
    await expect(owner.saveProduct(P('x', 'x', 1), 0)).rejects.toThrow('للمتابعة فقط');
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

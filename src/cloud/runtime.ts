// Which role this device plays with the cloud, and the one cloud connection the app uses.
//  - 'till'   : the shop's tablet. Works from its own storage; sends every change to the cloud.
//  - 'viewer' : the owner's phone or laptop. Reads the shop live from the cloud; changes nothing.
import type { FirebaseOptions } from 'firebase/app';
import type { IdbRepo } from '../core/idbRepo';
import type { PosStore } from '../core/store';
import { cloudError, type CloudBackend, type CloudUser } from './backend';
import type { RemoteCmd } from '../core/types';
import { CloudSync } from './sync';

/** The shop's Firebase project (these values identify the project; they are not secrets). */
export const FIREBASE_CONFIG: FirebaseOptions = {
  apiKey: 'AIzaSyBW7RiSwD5yZXBHkDRluEyBQD1m28Wcrf8',
  authDomain: 'soup-pos.firebaseapp.com',
  projectId: 'soup-pos',
  storageBucket: 'soup-pos.firebasestorage.app',
  messagingSenderId: '383893128590',
  appId: '1:383893128590:web:f7c72ff00c7c56eb8250df',
};

export interface CloudCfg { mode: 'till' | 'viewer'; uid: string; email: string; days?: number }
const KEY = 'souq-pos:cloud';
const fake = () => typeof window !== 'undefined' && !!(window as any).__souqFakeCloud;
/** the cloud can be used once the Firebase project is filled in (tests use a stand-in) */
export const cloudReady = () => fake() || !!FIREBASE_CONFIG.apiKey;

export function cloudCfg(): CloudCfg | null { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } }
export function saveCfg(c: CloudCfg | null) { if (c) localStorage.setItem(KEY, JSON.stringify(c)); else localStorage.removeItem(KEY); }

let backend: Promise<CloudBackend> | null = null;
/** loads the cloud code only on devices that use it, so the till starts as fast as before */
export function getBackend(keepOffline = false): Promise<CloudBackend> {
  if (!backend) {
    backend = fake()
      ? import('./fake').then((m) => new m.FakeBackend('souq-pos:fakecloud'))
      : import('./firebase').then((m) => m.createFirebase(FIREBASE_CONFIG, keepOffline));
    backend.catch(() => { backend = null; });
  }
  return backend;
}

// ---------- the till's sync ----------
let sync: CloudSync | null = null;
const syncListeners = new Set<() => void>();
export const getSync = () => sync;
export const onSyncChange = (fn: () => void) => { syncListeners.add(fn); return () => { syncListeners.delete(fn); }; };
const announce = () => syncListeners.forEach((f) => f());

/** Starts sending this tablet's changes (called at start-up, and right after the owner connects it). */
export async function startTillSync(store: PosStore, opts: { backfill?: boolean } = {}) {
  const repo = store.repo as IdbRepo;
  if (!('syncOn' in repo)) return null;
  const b = await getBackend(false);
  const user = await b.ready();
  const cfg = cloudCfg();
  if (!user || !cfg || cfg.mode !== 'till' || user.uid !== cfg.uid) throw new Error('انتهت جلسة السحابة — اربط الجهاز من جديد من الإعدادات');
  sync?.stop();
  const s = new CloudSync(b, repo, store.device, {
    stock: () => Object.fromEntries(store.stockMap()),
    version: typeof __BUILD__ !== 'undefined' ? __BUILD__ : '',
    storeName: () => store.settings.storeName,
  });
  repo.syncOn = true;
  repo.onQueued = () => s.kick();
  await s.init();
  if (opts.backfill) await s.backfill(store.data, { photos: await repo.all('photos') });
  sync = s; s.subscribe(announce); s.start(); announce();
  watchCommands(b, store);
  return s;
}

// ---------- changes sent from the owner's phone ----------
let stopCmds: (() => void) | null = null;
/**
 * The tablet applies the owner's product and price changes in the order they were made, then marks each
 * one done (or failed, with the reason) so the phone can show it. Applying twice changes nothing.
 */
export function watchCommands(b: CloudBackend, store: PosStore) {
  stopCmds?.();
  let chain = Promise.resolve();
  const seen = new Set<string>();
  const unacked = new Map<string, RemoteCmd>();
  const ack = async (c: RemoteCmd) => {
    try { await b.commit([{ t: 'set', path: `cmd/${c.id}`, data: c }]); unacked.delete(c.id); } catch { unacked.set(c.id, c); }
  };
  const retry = setInterval(() => { for (const c of [...unacked.values()]) ack(c); }, 30_000);
  const run = (c: RemoteCmd) => {
    if (seen.has(c.id)) return; seen.add(c.id);
    chain = chain.then(async () => {
      let done: RemoteCmd;
      try {
        await store.applyRemote(c);
        done = { ...c, open: 0, st: 'done', appliedAt: Date.now() };
        if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('souq-remote', { detail: c.label }));
      } catch (e) {
        done = { ...c, open: 0, st: 'failed', appliedAt: Date.now(), error: cloudError(e) };
      }
      await ack(done);
    });
  };
  const off = b.watch('cmd', { field: 'open', gte: 1 }, (ch) => {
    for (const x of [...ch].sort((a, z) => (a.data?.ts || 0) - (z.data?.ts || 0))) if (x.data && x.data.open === 1 && x.data.st === 'new') run(x.data as RemoteCmd);
  }, (e) => console.warn('remote changes', e));
  stopCmds = () => { off(); clearInterval(retry); stopCmds = null; };
  return stopCmds;
}

/** Signs in (or creates the account) and makes this tablet send everything it has. */
export async function connectTill(store: PosStore, email: string, password: string, create: boolean) {
  const b = await getBackend(false);
  const u: CloudUser = create ? await b.signUp(email, password) : await b.signIn(email, password);
  saveCfg({ mode: 'till', uid: u.uid, email: u.email });
  try { return await startTillSync(store, { backfill: true }); } catch (e) { saveCfg(null); throw e; }
}

/** Stops sending from this tablet. What is already in the cloud stays there. */
export async function disconnectTill(store: PosStore) {
  sync?.stop(); sync = null; stopCmds?.();
  const repo = store.repo as IdbRepo;
  if ('syncOn' in repo) { repo.syncOn = false; repo.onQueued = () => {}; await repo.clearOutbox(); await repo.setMeta('epoch', 0); await repo.setMeta('parts', {}); }
  saveCfg(null);
  try { await (await getBackend()).signOut(); } catch { /* offline: the saved session is dropped with the settings */ }
  announce();
}

/** The owner's device: sign in and reload into the live view. */
export async function connectViewer(email: string, password: string) {
  const b = await getBackend(true);
  const u = await b.signIn(email, password);
  saveCfg({ mode: 'viewer', uid: u.uid, email: u.email, days: 35 });
}
export async function leaveViewer() {
  try { await (await getBackend(true)).signOut(); } catch { /* ignore */ }
  saveCfg(null);
}

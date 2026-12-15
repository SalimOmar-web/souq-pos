import type { Coll, DataSet, RemoteCmd } from './types';
import { COLLS } from './types';

export interface SyncStatus { online: boolean; pending: number; lastSync: number | null; error?: string }

/** Storage backend. Records are keyed by `id` within each collection. */
export interface Repo {
  kind: 'local' | 'cloud' | 'memory';
  /** Loads everything; `onRemote` is called when another device changes data (cloud only). */
  start(onRemote: () => void): Promise<DataSet>;
  /** Writes all records in one durable step where the backend supports it. */
  putMany(items: [Coll, { id: string }][]): Promise<void>;
  remove(coll: Coll, id: string): Promise<void>;
  status(): SyncStatus;
  /** current full data (cloud adapters keep a live cache) */
  snapshot?(): DataSet;
  /** erase every record (used to end a demo and start the real business) */
  wipe(): Promise<void>;
  /** collections not loaded at start-up, read one record at a time instead (attendance photos) */
  lazy?: Coll[];
  get?(coll: Coll, id: string): Promise<any>;
  /** deletes records of a lazy collection older than `cutoff` (by their `ts`) */
  purgeOlder?(coll: Coll, cutoff: number): Promise<number>;
  /** a copy kept for viewing from another place (the owner's phone): nothing can be changed from it */
  readOnly?: boolean;
  /** stock on hand as reported by the shop, when this copy holds only recent records */
  stockLevels?(): Map<string, number> | undefined;
  /** the shop's devices and when each was last heard from (owner's remote view) */
  remoteDevices?(): { device: string; at: number; pending: number }[];
  /** owner's phone: product and price changes are sent to the tablet as change instructions */
  remoteWrite?(cmds: RemoteCmd[]): Promise<void>;
  /** owner's phone: recent change instructions, newest first */
  remoteCmds?(): RemoteCmd[];
  /** owner's phone: products with a change the tablet has not applied yet */
  pendingIds?(): Set<string>;
}

export const emptyData = (): DataSet => Object.fromEntries(COLLS.map((c) => [c, []])) as unknown as DataSet;

export class MemoryRepo implements Repo {
  kind = 'memory' as const;
  data: DataSet = emptyData();
  async start() { return this.data; }
  async putMany(items: [Coll, { id: string }][]) {
    for (const [c, r] of items) {
      const arr = this.data[c] as { id: string }[];
      const i = arr.findIndex((x) => x.id === r.id);
      if (i >= 0) arr[i] = r; else arr.push(r);
    }
  }
  async remove(c: Coll, id: string) {
    (this.data as any)[c] = (this.data[c] as { id: string }[]).filter((x) => x.id !== id);
  }
  status() { return { online: true, pending: 0, lastSync: Date.now() }; }
  async wipe() { for (const c of Object.keys(this.data)) (this.data as any)[c] = []; }
}

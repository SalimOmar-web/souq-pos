// The list of changes still to be sent to the cloud. On the tablet it lives in the same on-device database
// as the sales and is written in the same transaction, so a sale can never be saved without its upload ticket.
import type { Coll } from '../core/types';

export type QOp =
  | { op: 'put'; c: Coll; r: { id: string } & Record<string, any> }
  | { op: 'del'; c: Coll; id: string }
  | { op: 'wipe' }
  | { op: 'purge'; c: Coll; cutoff: number };

export interface Outbox {
  add(ops: QOp[]): Promise<void>;
  peek(n: number): Promise<{ k: number; v: QOp }[]>;
  drop(keys: number[]): Promise<void>;
  count(): Promise<number>;
  getMeta<T>(k: string): Promise<T | undefined>;
  setMeta(k: string, v: unknown): Promise<void>;
  clearOutbox(): Promise<void>;
}

export class MemoryOutbox implements Outbox {
  q: { k: number; v: QOp }[] = []; meta = new Map<string, unknown>(); private n = 1;
  async add(ops: QOp[]) { for (const v of ops) this.q.push({ k: this.n++, v: JSON.parse(JSON.stringify(v)) }); }
  async peek(n: number) { return this.q.slice(0, n); }
  async drop(keys: number[]) { const s = new Set(keys); this.q = this.q.filter((e) => !s.has(e.k)); }
  async count() { return this.q.length; }
  async getMeta<T>(k: string) { return this.meta.get(k) as T | undefined; }
  async setMeta(k: string, v: unknown) { this.meta.set(k, JSON.parse(JSON.stringify(v))); }
  async clearOutbox() { this.q = []; }
}

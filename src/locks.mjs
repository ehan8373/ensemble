// File locks (session 3): a file one panel writes belongs to that panel until its turn ends,
// so the two panels never write the same file at once. Pure logic.
import path from 'node:path';

const key = (p) => path.resolve(String(p)).toLowerCase();

export class FileLocks {
  constructor({ onChange = () => {} } = {}) { this.map = new Map(); this.onChange = onChange; } // key -> { owner, path }
  holder(p) { return this.map.get(key(p))?.owner || null; }
  /** Take the lock for `owner`. Returns { ok: true } or { ok: false, owner } if the other panel has it. */
  acquire(p, owner) {
    const k = key(p), cur = this.map.get(k);
    if (cur && cur.owner !== owner) return { ok: false, owner: cur.owner };
    if (!cur) { this.map.set(k, { owner, path: path.resolve(String(p)) }); this.onChange(); }
    return { ok: true };
  }
  /** Turn ended / stopped: free everything this owner holds. Returns the freed paths. */
  releaseAll(owner) {
    const freed = [];
    for (const [k, v] of this.map) if (v.owner === owner) { this.map.delete(k); freed.push(v.path); }
    if (freed.length) this.onChange();
    return freed;
  }
  list() { return [...this.map.values()]; }
}

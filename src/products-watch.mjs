// PRODUCTS guard (session 3), pure Node — no Electron.
//  - snapshot(dir): size + modified time of every file (skips node_modules/.git/__pycache__)
//  - diffSnapshots(before, after): which existing files changed or disappeared (=> red alert), which are new
//  - previousVersion(): is a new .md/.json/.ps1/.py file a new version of an existing workflow file?
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';

export const WORKFLOW_EXT = new Set(['.md', '.json', '.ps1', '.py']);
const SKIP_DIRS = new Set(['node_modules', '.git', '__pycache__']);

/** Map relPathLower -> { rel, size, mtimeMs } for every file under dir. */
export async function snapshot(dir) {
  const out = new Map();
  const files = [];
  const walk = async (d, rel) => {
    let ents;
    try { ents = await fs.readdir(d, { withFileTypes: true }); } catch { return; }
    const subs = [];
    for (const e of ents) {
      const r = rel ? rel + '\\' + e.name : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name.toLowerCase())) subs.push(walk(path.join(d, e.name), r)); }
      else if (e.isFile()) files.push(r);
    }
    await Promise.all(subs);
  };
  await walk(dir, '');
  for (let i = 0; i < files.length; i += 512) {
    await Promise.all(files.slice(i, i + 512).map(async (r) => {
      try { const s = await fs.stat(path.join(dir, r)); out.set(r.toLowerCase(), { rel: r, size: s.size, mtimeMs: Math.floor(s.mtimeMs) }); } catch {}
    }));
  }
  return out;
}

/** Existing files that changed (size or modified time) or disappeared; plus new files. */
export function diffSnapshots(before, after) {
  const changed = [], missing = [], added = [];
  for (const [k, b] of before) {
    const a = after.get(k);
    if (!a) missing.push(b.rel);
    else if (a.size !== b.size || a.mtimeMs !== b.mtimeMs) changed.push({ rel: b.rel, before: b, after: a });
  }
  for (const [k, a] of after) if (!before.has(k)) added.push(a.rel);
  return { changed, missing, added };
}

/** File name with version markers removed: "build_572k_v2.py" -> "build_572k.py", "x (1).md" -> "x.md". */
export function stemKey(name) {
  const ext = path.extname(name).toLowerCase();
  let s = path.basename(name, path.extname(name)).toLowerCase();
  for (let i = 0; i < 3; i++) {
    s = s.replace(/[\s_.-]*before[\s_.-]*v\d+$/, '')
      .replace(/[\s_.-]*\(\d+\)$/, '')
      .replace(/[\s_.-]*(copy|new|old|final|draft)$/, '')
      .replace(/[\s_.-]*v(er(sion)?)?[\s_.-]?\d+([._]\d+)*$/, '');
  }
  return s + ext;
}

// Versions are matched inside one product folder (first folder under PRODUCTS), or among root files.
const groupOf = (rel) => { const parts = rel.split(/[\\/]/); return parts.length > 1 ? parts[0].toLowerCase() : ''; };

/**
 * If `relNew` (path relative to PRODUCTS, not existing yet) is a workflow file and an existing file in the
 * same product folder has the same name once version markers are removed, return that file's rel path.
 */
export function previousVersion(relNew, snap) {
  const ext = path.extname(relNew).toLowerCase();
  if (!WORKFLOW_EXT.has(ext)) return null;
  const key = stemKey(path.basename(relNew)), g = groupOf(relNew), self = relNew.toLowerCase();
  let best = null;
  for (const [k, v] of snap) {
    if (k === self || !k.endsWith(ext) || groupOf(v.rel) !== g) continue;
    if (stemKey(path.basename(v.rel)) !== key) continue;
    if (!best || v.mtimeMs > best.mtimeMs) best = v; // newest earlier version
  }
  return best ? best.rel : null;
}

/** Keeps a current snapshot of PRODUCTS and checks it around shell commands. */
export class ProductsWatch {
  constructor(dir) { this.dir = dir; this.snap = new Map(); this.pending = new Map(); this.ready = this.refresh(); }
  async refresh() { this.snap = await snapshot(this.dir); return this.snap; }
  rel(abs) { return path.relative(this.dir, abs); }
  /** Before a shell command runs: remember the state under `key` (tool use id). */
  async before(key) { const s = await this.refresh(); this.pending.set(key, s); }
  has(key) { return this.pending.has(key); }
  /** After the command: compare. Returns null if `key` was not watched. */
  async after(key) {
    const b = this.pending.get(key);
    if (!b) return null;
    this.pending.delete(key);
    const a = await this.refresh();
    return diffSnapshots(b, a);
  }
  /**
   * The snapshot can be stale (files made after the last refresh, e.g. by the Write tool or by the user),
   * so the new file's own folder is read from disk right now and added to the candidates.
   */
  previousVersion(abs) {
    const cand = new Map(this.snap);
    try {
      const dir = path.dirname(abs);
      for (const d of fss.readdirSync(dir, { withFileTypes: true })) {
        if (!d.isFile()) continue;
        const f = path.join(dir, d.name);
        const rel = this.rel(f);
        cand.set(rel.toLowerCase(), { rel, size: 0, mtimeMs: fss.statSync(f).mtimeMs });
      }
    } catch {}
    return previousVersion(this.rel(abs), cand);
  }
}

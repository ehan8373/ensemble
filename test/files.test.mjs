// node test/files.test.mjs — PRODUCTS guard + file locks (session 3)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshot, diffSnapshots, stemKey, previousVersion, ProductsWatch } from '../src/products-watch.mjs';
import { FileLocks } from '../src/locks.mjs';

let n = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
const eq = (a, b, msg) => { assert.deepEqual(a, b, msg); n++; };

// --- stemKey ---
eq(stemKey('build_572k_v2.py'), 'build_572k.py');
eq(stemKey('build_572k_v3.py'), 'build_572k.py');
eq(stemKey('build_572k.py'), 'build_572k.py');
eq(stemKey('PLAN v2.md'), 'plan.md');
eq(stemKey('plan-v1.2.md'), 'plan.md');
eq(stemKey('notes (1).json'), 'notes.json');
eq(stemKey('TEMPLATE_QC_before_v74.md'), 'template_qc.md');
eq(stemKey('AD_FORMATS_10.md'), 'ad_formats_10.md'); // a plain number is part of the name, not a version

// --- snapshot + diff + previousVersion on a temp folder ---
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-files-'));
const P = path.join(dir, 'PRODUCTS');
const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(P, rel)), { recursive: true }); fs.writeFileSync(path.join(P, rel), text); };
w('P1\\01_docs\\PLAN.md', 'plan');
w('P1\\06_tools\\build_v2.py', 'print(1)');
w('P1\\media\\clip.mp4', 'xxxx');
w('P2\\PLAN.md', 'other product');
w('P1\\node_modules\\pkg\\index.js', 'skip me');
w('CLAUDE.md', 'root');

const s1 = await snapshot(P);
ok(s1.has('p1\\01_docs\\plan.md') && s1.has('p1\\media\\clip.mp4'), 'snapshot lists files');
ok(![...s1.keys()].some((k) => k.includes('node_modules')), 'snapshot skips node_modules');

eq(previousVersion('P1\\01_docs\\PLAN_v2.md', s1), 'P1\\01_docs\\PLAN.md', 'v2 of PLAN.md');
eq(previousVersion('P1\\workflow_versions\\v3\\PLAN_v3.md', s1), 'P1\\01_docs\\PLAN.md', 'version in another folder of the same product');
eq(previousVersion('P1\\06_tools\\build_v3.py', s1), 'P1\\06_tools\\build_v2.py', 'v3 of build_v2.py');
eq(previousVersion('P1\\01_docs\\NEW_IDEA.md', s1), null, 'brand-new file is not a version');
eq(previousVersion('P1\\media\\clip_v2.mp4', s1), null, 'media files are not workflow files');
eq(previousVersion('P3\\PLAN_v2.md', s1), null, 'other product folders do not count');
eq(previousVersion('CLAUDE_v2.md', s1), 'CLAUDE.md', 'root files compare with root files');

// change one, delete one, add one
await new Promise((r) => setTimeout(r, 30));
fs.appendFileSync(path.join(P, 'P1\\01_docs\\PLAN.md'), ' more');
fs.unlinkSync(path.join(P, 'P1\\media\\clip.mp4'));
w('P1\\01_docs\\PLAN_v2.md', 'new');
const d = diffSnapshots(s1, await snapshot(P));
eq(d.changed.map((c) => c.rel), ['P1\\01_docs\\PLAN.md'], 'changed file found');
eq(d.missing, ['P1\\media\\clip.mp4'], 'removed file found');
eq(d.added, ['P1\\01_docs\\PLAN_v2.md'], 'added file found');

// modified time alone (same size) also counts
const s2 = await snapshot(P);
const f = path.join(P, 'P2\\PLAN.md');
fs.utimesSync(f, new Date(), new Date(Date.now() + 60000));
eq(diffSnapshots(s2, await snapshot(P)).changed.map((c) => c.rel), ['P2\\PLAN.md'], 'touch without size change');

// ProductsWatch before/after keyed by tool use id
const pw = new ProductsWatch(P);
await pw.ready;
await pw.before('t1');
ok(pw.has('t1'), 'watch remembers the command');
w('P2\\new.txt', 'added only');
const d2 = await pw.after('t1');
ok(d2.changed.length === 0 && d2.missing.length === 0 && d2.added.length === 1, 'new files are not an alert');
ok(!pw.has('t1') && (await pw.after('t1')) === null, 'each command checked once');
await pw.before('t2');
fs.writeFileSync(path.join(P, 'CLAUDE.md'), 'overwritten!');
eq((await pw.after('t2')).changed.map((c) => c.rel), ['CLAUDE.md'], 'overwrite caught');
eq(pw.previousVersion(path.join(P, 'P2', 'PLAN v9.md')), 'P2\\PLAN.md', 'previousVersion from an absolute path');
fs.rmSync(dir, { recursive: true, force: true });

// --- FileLocks ---
let changes = 0;
const L = new FileLocks({ onChange: () => changes++ });
ok(L.acquire('C:\\X\\Research\\a.md', 'pro').ok, 'pro takes a.md');
ok(L.acquire('c:\\x\\research\\A.MD', 'pro').ok, 'same owner again is fine (case-insensitive)');
const r = L.acquire('C:\\X\\Research\\a.md', 'max');
ok(!r.ok && r.owner === 'pro', 'max is refused while pro writes');
eq(L.holder('C:\\X\\Research\\a.md'), 'pro');
ok(L.acquire('C:\\X\\Research\\b.md', 'max').ok, 'other files are free');
eq(L.releaseAll('pro'), ['C:\\X\\Research\\a.md'], 'turn end frees pro locks');
ok(L.acquire('C:\\X\\Research\\a.md', 'max').ok, 'max can write after pro is done');
eq(changes, 4, 'onChange fires on take/free only');

// Live test 2026-12-14: a file made AFTER the snapshot must still count as the earlier version.
{
  const { ProductsWatch } = await import('../src/products-watch.mjs');
  const fsx = await import('node:fs'); const os = await import('node:os'); const pth = await import('node:path');
  const root = fsx.mkdtempSync(pth.join(os.tmpdir(), 'tandem-pw-'));
  const W = new ProductsWatch(root); await W.ready;
  fsx.mkdirSync(pth.join(root, '_t'), { recursive: true });
  fsx.writeFileSync(pth.join(root, '_t', 'PLAN.md'), 'x');
  eq(W.previousVersion(pth.join(root, '_t', 'PLAN_v2.md')), pth.join('_t', 'PLAN.md'), 'stale snapshot: new file in same folder found');
  fsx.rmSync(root, { recursive: true, force: true });
}

console.log(`${n} passed`);

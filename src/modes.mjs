// The work modes: WHAT gets done. The team mode says WHO does it.
//   0 general    = anything, no special workflow, in whichever team is on; when an
//                  account runs out of usage another panel carries the task on (failover in main.mjs)
//   1 production = make stills / videos for an EXISTING product, with that product's own workflow
//   2 research   = for one product, or general (the trend library)
//   3 newproduct = new product: its folder + workflow v1 are copied from the live base here, then its first batch
// Every new product goes through mode 3: mode 1 refuses anything that is not ready, and policy.mjs refuses
// new folders in PRODUCTS from the panels (only createProduct() below makes one).
// Pure Node, no Electron: node test/modes.test.mjs
import { V1 } from './harness.mjs';
import fs from 'node:fs';
import path from 'node:path';

export const MODES = [
  { id: 'general', label: '0 · General', hint: 'Anything: small jobs the lead does itself, big ones the team shares' },
  { id: 'production', label: '1 · Production', hint: 'What to make, e.g. 3 stills and the video for reel R2' },
  { id: 'research', label: '2 · Research', hint: 'What to find out, e.g. top competitor reels of the last 30 days' },
  { id: 'newproduct', label: '3 · New product', hint: 'What the product is + links (reel, shop, supplier); then its first batch is made' },
];
export const GENERAL = 'general'; // research without a product

const read = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^﻿/, ''); } catch { return ''; } };
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
/** "P10_Cross_Lamp" -> "crosslamp" (to spot a product that already exists under another number). */
const bare = (s) => s.replace(/^P\d+_/i, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Every product folder with its state:
 *   ready  = has its own workflow and its first batch is finished -> mode 1
 *   setup  = made by mode 3, first batch not finished yet (01_docs\FIRST_BATCH.json is not hands_off) -> mode 3
 *   none   = no workflow of its own (no CLAUDE.md, or "PLANNED, not started") -> has to start in mode 3
 *   closed = HANDOFF\STATE.md or HANDOFF.md starts with "> **CLOSED" -> in no list
 */
export function listProducts(products) {
  let dirs = [];
  try { dirs = fs.readdirSync(products, { withFileTypes: true }); } catch { return []; }
  return dirs.filter((d) => d.isDirectory() && !/^[_.]/.test(d.name)).map((d) => {
    const dir = path.join(products, d.name);
    const at = (...p) => path.join(dir, ...p);
    let state = 'ready';
    const guide = read(at('CLAUDE.md'));
    const closed = [at('HANDOFF', 'STATE.md'), at('HANDOFF.md')].some((f) => /^\s*>?\s*\**CLOSED\b/.test(read(f)));
    if (closed) state = 'closed';
    else if (!guide || /^Status:\s*PLANNED, not started/mi.test(guide)) state = 'none';
    else if (fs.existsSync(at('01_docs', 'FIRST_BATCH.json'))) {
      let mode = '';
      try { mode = JSON.parse(read(at('01_docs', 'FIRST_BATCH.json'))).mode; } catch {}
      if (mode !== 'hands_off') state = 'setup'; // unreadable = not finished
    }
    return { id: d.name, state };
  }).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Is this file one a NEW product's setup has to fill in (its own copies of the base's documents)? Never tools or the budget. */
export function isSetupDoc(abs, products) {
  const rel = path.relative(products, path.resolve(abs)).split(path.sep);
  if (rel.length < 2 || rel[0] === '..') return false;
  const p = listProducts(products).find((x) => same(x.id, rel[0]));
  if (p?.state !== 'setup') return false;
  const inner = rel.slice(1).join('\\').toLowerCase();
  return inner === 'claude.md' || inner === 'handoff.md' || /^01_docs\\.+\.(md|json|txt|csv)$/.test(inner);
}

/** First folder under PRODUCTS that `abs` names, if that folder does not exist (= somebody is starting a new product). */
export function newProductFolder(abs, products) {
  const rel = path.relative(products, path.resolve(abs)).split(path.sep);
  if (!rel[0] || rel[0] === '..' || path.isAbsolute(rel[0])) return null;
  if (rel.length === 1 && path.extname(rel[0])) return null; // a file straight in PRODUCTS
  return fs.existsSync(path.join(products, rel[0])) ? null : rel[0];
}

/** Same, for a shell command: every PRODUCTS\<folder> it names, plus a bare P<number>_<Name>. */
export function newProductInShell(cmd, products) {
  const c = String(cmd || '');
  const names = [...c.matchAll(/PRODUCTS[\\/]+([^\\/'"\s;|)}$*?]+)(?=[\\/'"\s;|)}]|$)/gi)].map((m) => m[1]); // not "P1*" or "$name"
  // A bare "P12_Name" only counts in a command that makes something, and never a version name (P9_v2_...).
  if (/\b(new-item|ni|mkdir|md|copy-item|copy|cp|set-content|out-file|add-content)\b|>/i.test(c)) {
    names.push(...[...c.matchAll(/(?<![\w\\/.-])(P\d+_(?!v\d)[A-Za-z]\w*)(?![\w.])/g)].map((m) => m[1]));
  }
  return names.find((n) => newProductFolder(path.join(products, n), products)) || null;
}

/** Newest saved base version by number, e.g. "BASE_v94_2026-12-15". */
export function latestBase(products) {
  let l = [];
  try { l = fs.readdirSync(path.join(products, '_VERSIONING', 'BASE')); } catch {}
  return l.map((n) => [n, +(/^BASE_v(\d+)_/.exec(n)?.[1] || 0)]).filter((x) => x[1]).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

const BASE_ONLY = new Set(['base_readme.md', 'sync_to_product.ps1']);
/** Make PRODUCTS\P<next>_<Name> from the live base and mark it v1. All or nothing. */
export function createProduct(products, name, { date = new Date() } = {}) {
  const clean = String(name || '').trim().replace(/^P\d+[_\s-]+/i, '');
  if (!/^[A-Za-z0-9][A-Za-z0-9 _-]{1,39}$/.test(clean) || !bare(clean)) return { ok: false, error: 'Give the new product a short name (letters and numbers, 2 to 40 characters).' };
  const twin = listProducts(products).find((p) => p.state !== 'none' && bare(p.id) === bare(clean));
  if (twin) return { ok: false, error: twin.state === 'ready' ? `${twin.id} already exists. Use mode 1 · Production for it.`
    : twin.state === 'setup' ? `${twin.id} is already being set up. Pick "Continue ${twin.id}" instead.` : `${twin.id} was closed, so it can't be started again under the same name.` };
  const base = path.join(products, '_BASE_WORKFLOW');
  if (!fs.existsSync(path.join(base, 'CLAUDE.md'))) return { ok: false, error: `The base workflow was not found (${base}).` };
  const used = [products, path.join(products, '_archive')].flatMap((d) => { try { return fs.readdirSync(d); } catch { return []; } })
    .map((n) => +(/^P(\d+)(_|$)/i.exec(n)?.[1] || 0));
  const id = `P${Math.max(0, ...used) + 1}_${clean.replace(/[\s-]+/g, '_')}`;
  const tmp = path.join(products, `_setup_${id}`), dir = path.join(products, id);
  try {
    fs.cpSync(base, tmp, { recursive: true, errorOnExist: true, force: false,
      filter: (s) => !(BASE_ONLY.has(path.basename(s).toLowerCase()) && path.dirname(s) === base) && path.basename(s) !== '__pycache__' });
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const ver = latestBase(products);
    fs.mkdirSync(path.join(tmp, '01_docs'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '01_docs', 'WORKFLOW_VERSIONS.md'),
      `# ${id} workflow versions (this product's own copy; the base in ..\\_BASE_WORKFLOW stays untouched)\n- v1 (${day}): copy of the live base pipeline${ver ? `, latest saved base version ${ver}` : ''}. Made by Ensemble mode 3 (New product).\n`);
    // The first batch is what moves a product from mode 3 to mode 1, so it always starts unfinished.
    const fb = path.join(tmp, '01_docs', 'FIRST_BATCH.json');
    let j = {}; try { j = JSON.parse(read(fb)); } catch {}
    fs.writeFileSync(fb, JSON.stringify({ ...j, mode: 'supervised', batch: 1, questions_asked: false, cleared_shots: [], switched_on: null, switched_by_user_words: '' }, null, 2) + '\n');
    const cm = path.join(tmp, 'CLAUDE.md');
    fs.writeFileSync(cm, read(cm).replace(/^# <product>/, `# ${id}`));
    fs.renameSync(tmp, dir);
    return { ok: true, id, dir, base: ver };
  } catch (e) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    return { ok: false, error: `The product folder could not be made: ${e.message}` };
  }
}

/** Check a request { mode, product, name, text } and turn it into the lead's task. Creates the folder for a new product. */
export function startMode(req, { products, research, texts = V1 }) {
  const K = (k) => texts[k] ?? V1[k]; // the tunable kickoff texts (harness.mjs)
  const text = String(req?.text || '').trim();
  const list = listProducts(products);
  const p = list.find((x) => same(x.id, String(req?.product || '')));
  const bad = (error) => ({ ok: false, error });
  if (!text) return bad('Write what you want first.');

  if (req.mode === 'general') {
    return { ok: true, mode: 'general', product: '', title: text, goal: [
      `MODE 0 · GENERAL (no special workflow).`,
      `The task: ${text}`,
      ``,
      K('kickoff.general'),
    ].join('\n') };
  }

  if (req.mode === 'production') {
    if (!req.product) return bad('Pick the product first. A product that is not in the list is new: start it in mode 3 · New product.');
    if (!p || p.state === 'none') return bad(`${req.product} has no workflow of its own yet. New products start in mode 3 · New product.`);
    if (p.state === 'setup') return bad(`${p.id} has not finished its first batch yet. Continue it in mode 3 · New product.`);
    if (p.state === 'closed') return bad(`${p.id} is closed.`);
    return { ok: true, mode: 'production', product: p.id, title: `${p.id}: ${text}`, goal: [
      `MODE 1 · PRODUCTION for ${p.id} (an existing product; folder ${path.join(products, p.id)}).`,
      `What to make: ${text}`,
      ``,
      K('kickoff.production'),
    ].join('\n') };
  }

  if (req.mode === 'research') {
    const general = !req.product || req.product === GENERAL;
    if (!general && !p) return bad(`Product ${req.product} was not found.`);
    if (p?.state === 'closed') return bad(`${p.id} is closed.`);
    const save = general ? path.join(research, '_trend_library') : path.join(research, p.id);
    return { ok: true, mode: 'research', product: general ? GENERAL : p.id, title: `Research${general ? '' : ' ' + p.id}: ${text}`, goal: [
      general ? `MODE 2 · RESEARCH, general (for the trend library, not for one product).` : `MODE 2 · RESEARCH for ${p.id} (folder ${path.join(products, p.id)}).`,
      `What to find: ${text}`,
      ``,
      general
        ? `Put reels into the library with tools\\trend-library\\library.py (run it with --help first). Write the summary as a new dated .md file in ${save}.`
        : `First read this product's ${p.state === 'none' ? 'existing notes, if there are any' : 'CLAUDE.md and PRODUCT_LOCK'}, so the research fits it. Write the summary as a new dated .md file in ${save}; reels that are useful for every product also go into the trend library (tools\\trend-library\\library.py).`,
      K('kickoff.research'),
    ].join('\n') };
  }

  if (req.mode === 'newproduct') {
    let id, made = null;
    if (req.product) {
      if (p?.state !== 'setup') return bad(p?.state === 'ready' ? `${p.id} already has its workflow and first batch. Use mode 1 · Production for it.` : `${req.product} is not being set up. Start it as a new product.`);
      id = p.id;
    } else {
      made = createProduct(products, req.name);
      if (!made.ok) return made;
      id = made.id;
    }
    const dir = path.join(products, id);
    return { ok: true, mode: 'newproduct', product: id, created: !!made, title: `${made ? 'New product' : 'First batch'} ${id}: ${text}`, goal: [
      `MODE 3 · NEW PRODUCT: ${made ? 'start' : 'continue'} ${id} (folder ${dir}).`,
      `From the user: ${text}`,
      ``,
      made
        ? `Ensemble has ALREADY copied the latest base workflow into that folder${made.base ? ` (${made.base})` : ''} and logged it as v1. Do not copy the base again and do not make another product folder.`
        : `Its folder and workflow already exist. Read its CLAUDE.md, HANDOFF.md and 01_docs\\FIRST_BATCH.json and go on where it stopped.`,
      `Follow the stages of its workflow: questions to the user, product lock, outliers, references, then the supervised first batch (01_docs\\FIRST_BATCH_QA.md).`,
      `Tune this product's OWN workflow as you learn: you may fill in and edit its CLAUDE.md, HANDOFF.md and 01_docs files in place (only while it is in mode 3) and log every change as v2, v3 ... in 01_docs\\WORKFLOW_VERSIONS.md. The base itself is not touched by this task.`,
      `When the first batch is delivered, ask the user if the product is ready. Only on their yes: set mode to "hands_off" in 01_docs\\FIRST_BATCH.json with their own words. From then on it is made in mode 1 · Production.`,
    ].join('\n') };
  }
  return bad('Pick a mode first.');
}

// node test/modes.test.mjs   (works in a temp folder, never in the real PRODUCTS)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProduct, isSetupDoc, listProducts, startMode } from '../src/modes.mjs';
import { makePolicy } from '../src/policy.mjs';

const D = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-modes-'));
const PR = path.join(D, 'PRODUCTS'), RS = path.join(D, 'Research');
const w = (rel, t = 'x') => { const f = path.join(PR, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
w('P1_Old\\clip.mp4');
w('P8_Ark\\CLAUDE.md', '# P8');
w('P9_Lamp\\CLAUDE.md', '# P9'); w('P9_Lamp\\01_docs\\FIRST_BATCH.json', '{"mode":"hands_off"}'); w('P9_Lamp\\01_docs\\PLAN.md');
w('P7_Gone\\CLAUDE.md', '# P7'); w('P7_Gone\\HANDOFF\\STATE.md', '﻿> **CLOSED 2026-12-16 (user)**\n');
w('Planned\\CLAUDE.md', '# X\r\n\r\nStatus: PLANNED, not started. 2 videos\r\n');
w('_BASE_WORKFLOW\\CLAUDE.md', '# <product>: read'); w('_BASE_WORKFLOW\\BASE_README.md'); w('_BASE_WORKFLOW\\sync_to_product.ps1');
w('_BASE_WORKFLOW\\01_docs\\FIRST_BATCH.json', '{"mode":"hands_off","how":"see"}'); w('_BASE_WORKFLOW\\01_docs\\PRODUCT_LOCK.md'); w('_BASE_WORKFLOW\\06_tools\\hf_gate.ps1'); w('_BASE_WORKFLOW\\HANDOFF\\BUDGET.json', '{}');
w('_VERSIONING\\BASE\\BASE_v9_2026-01-01\\a'); w('_VERSIONING\\BASE\\BASE_v94_2026-12-15\\a');
const state = () => Object.fromEntries(listProducts(PR).map((p) => [p.id, p.state]));
const start = (r) => startMode(r, { products: PR, research: RS });
let n = 0; const t = (name, f) => Promise.resolve(f()).then(() => { n++; console.log('PASS - ' + name); });

await t('product states', () => assert.deepEqual(state(), { P1_Old: 'none', P7_Gone: 'closed', P8_Ark: 'ready', P9_Lamp: 'ready', Planned: 'none' }));
await t('mode 1: existing products only', () => {
  assert.match(start({ mode: 'production', product: 'P8_Ark', text: 'a still' }).goal, /MODE 1 · PRODUCTION for P8_Ark[^]*a still/);
  for (const product of ['', 'P1_Old', 'Planned', 'P7_Gone', 'P99_Nope', '..\\x']) assert.equal(start({ mode: 'production', product, text: 'a' }).ok, false, product);
  assert.equal(start({ mode: 'production', product: 'P8_Ark', text: ' ' }).ok, false);
  assert.equal(start({ text: 'a' }).ok, false); // no mode (phone)
});
await t('mode 1 text never fires the new-product hook', () => {
  const rx = /(\bnew product\b|\blaunch(ing)?\b[^.?!]{0,30}\bproduct\b|\bproduct\b[^.?!]{0,20}\blaunch|\bgo(ing|nna)? to launch\b|\bstart(ing)? (a |another )?(new )?product\b|\bnext product\b)/i;
  assert.equal(rx.test(start({ mode: 'production', product: 'P8_Ark', text: 'a still' }).goal), false);
  assert.equal(rx.test(start({ mode: 'research', text: 'reels' }).goal), false);
});
await t('mode 2: general or one product', () => {
  assert.equal(start({ mode: 'research', text: 'a' }).product, 'general');
  assert.match(start({ mode: 'research', product: 'P1_Old', text: 'a' }).goal, /RESEARCH for P1_Old/);
  assert.equal(start({ mode: 'research', product: 'P7_Gone', text: 'a' }).ok, false);
});
await t('mode 0: anything, no product, no folder', () => {
  const r = start({ mode: 'general', product: 'P8_Ark', text: 'sort my notes' });
  assert.equal(r.ok, true); assert.equal(r.product, ''); assert.equal(r.title, 'sort my notes');
  assert.match(r.goal, /MODE 0 · GENERAL[^]*sort my notes[^]*small job[^]*runs out of usage/);
  assert.equal(start({ mode: 'general', text: ' ' }).ok, false);
  assert.equal(Object.keys(state()).length, 5);
});
await t('mode 3: bad names and twins refused, nothing made', () => {
  for (const name of ['', '..', 'a\\b', 'x', '---', 'lamp', 'P12_Lamp', 'gone']) assert.equal(createProduct(PR, name).ok, false, name);
  assert.equal(Object.keys(state()).length, 5);
});
await t('mode 3: folder from the base, next number, v1, first batch open', () => {
  const r = start({ mode: 'newproduct', name: 'Night Light', text: 'link' });
  assert.equal(r.product, 'P10_Night_Light');
  const at = (f) => fs.readFileSync(path.join(PR, r.product, f), 'utf8');
  assert.match(at('01_docs\\WORKFLOW_VERSIONS.md'), /v1 .*BASE_v94_2026-12-15/);
  assert.match(at('CLAUDE.md'), /^# P10_Night_Light: read/);
  const fb = JSON.parse(at('01_docs\\FIRST_BATCH.json'));
  assert.equal(fb.mode, 'supervised'); assert.equal(fb.how, 'see');
  for (const f of ['BASE_README.md', 'sync_to_product.ps1']) assert.equal(fs.existsSync(path.join(PR, r.product, f)), false);
  assert.ok(fs.existsSync(path.join(PR, r.product, '06_tools', 'hf_gate.ps1')));
  assert.equal(fs.readdirSync(PR).some((x) => x.startsWith('_setup_')), false);
  assert.equal(fs.readFileSync(path.join(PR, '_BASE_WORKFLOW', '01_docs', 'FIRST_BATCH.json'), 'utf8'), '{"mode":"hands_off","how":"see"}'); // base untouched
});
await t('setup product: mode 3 continues it, mode 1 refuses, mode 1 takes it once hands_off', () => {
  assert.equal(start({ mode: 'production', product: 'P10_Night_Light', text: 'a' }).ok, false);
  assert.equal(start({ mode: 'newproduct', product: 'P10_Night_Light', text: 'go on' }).created, false);
  assert.equal(start({ mode: 'newproduct', product: 'P8_Ark', text: 'a' }).ok, false);
  assert.equal(start({ mode: 'newproduct', name: 'night light', text: 'a' }).ok, false);
});
const cards = [];
const mk = (role) => makePolicy({ panel: { id: role, role }, downloads: D, research: RS, askUser: async (_i, r) => { cards.push(r); return { allow: true }; } });
const lead = mk('lead'), helper = mk('helper');
const ok = async (pol, tool, input) => (await pol(tool, input)).behavior === 'allow';
await t('panels cannot make a product folder', async () => {
  for (const [tool, input] of [
    ['Write', { file_path: PR + '\\P11_Sneaky\\CLAUDE.md' }], ['Write', { file_path: PR + '\\New Thing\\a.txt' }],
    ['PowerShell', { command: `New-Item -ItemType Directory "${PR}\\P11_Sneaky"` }],
    ['PowerShell', { command: `Copy-Item "${PR}\\_BASE_WORKFLOW" "${PR}\\P11_Sneaky" -Recurse` }],
    ['PowerShell', { command: `cd PRODUCTS; mkdir P11_Sneaky` }], ['PowerShell', { command: `mkdir PRODUCTS/Sneaky` }],
  ]) assert.equal(await ok(lead, tool, input), false, JSON.stringify(input));
  assert.equal(await ok(helper, 'Write', { file_path: PR + '\\P11_Sneaky\\05_competitor_ref\\a.md' }), false);
  assert.equal(cards.length, 0);
});
await t('normal work on existing products still runs', async () => {
  for (const [tool, input] of [
    ['Write', { file_path: PR + '\\P8_Ark\\01_docs\\NEW.md' }],
    ['PowerShell', { command: `New-Item -ItemType Directory "${PR}\\P8_Ark\\02_stills\\r2"` }],
    ['PowerShell', { command: `Copy-Item "${PR}\\P8_Ark\\a.txt" "${PR}\\P8_Ark\\P9_v2_2026.txt"` }],
    ['PowerShell', { command: `Get-ChildItem "${PR}\\P8*" | Out-File "${RS}\\a.txt"` }],
    ['Write', { file_path: RS + '\\P12_Idea\\notes.md' }],
  ]) assert.equal(await ok(lead, tool, input), true, JSON.stringify(input));
});
await t('in-place edits: only the setup documents of a product in mode 3', async () => {
  const P = PR + '\\P10_Night_Light\\';
  for (const f of ['CLAUDE.md', '01_docs\\PRODUCT_LOCK.md', '01_docs\\FIRST_BATCH.json']) assert.equal(await ok(lead, 'Edit', { file_path: P + f }), true, f);
  for (const f of ['06_tools\\hf_gate.ps1', 'HANDOFF\\BUDGET.json']) assert.equal(await ok(lead, 'Edit', { file_path: P + f }), false, f);
  assert.equal(await ok(lead, 'Edit', { file_path: PR + '\\P9_Lamp\\01_docs\\PLAN.md' }), false);
  assert.equal(await ok(lead, 'Edit', { file_path: PR + '\\_BASE_WORKFLOW\\CLAUDE.md' }), false);
  assert.equal(await ok(helper, 'Edit', { file_path: P + 'CLAUDE.md' }), false);
  fs.writeFileSync(P + '01_docs\\FIRST_BATCH.json', '{"mode":"hands_off"}');
  assert.equal(isSetupDoc(P + 'CLAUDE.md', PR), false);
  assert.equal(await ok(lead, 'Edit', { file_path: P + 'CLAUDE.md' }), false);
  assert.equal(start({ mode: 'production', product: 'P10_Night_Light', text: 'a' }).ok, true);
});
fs.rmSync(D, { recursive: true, force: true });
console.log(`modes: ${n}/${n} pass`);

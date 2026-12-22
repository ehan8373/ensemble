// node test/blocks.test.mjs — the team map's rules, the relay's per-pair repeats, and the Codex engine with a stand-in program.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as B from '../src/blocks.mjs';
import { Relay } from '../src/relay.mjs';
import { CodexBackend, codexArgs } from '../src/backends/codex-backend.mjs';
let n = 0; const t = async (name, fn) => { await fn(); n++; console.log('PASS -', name); };

await t('the same account fits in any number of blocks, each with its own place and name', () => {
  const m = B.defaultTeam();
  for (let i = 0; i < 40; i++) assert.ok(B.addBlock(m, { account: 'max', model: 'sonnet' }).ok);
  assert.equal(m.blocks.length, 43); assert.equal(new Set(m.blocks.map((b) => b.x + ',' + b.y)).size, 43);
  assert.equal(new Set(Object.values(B.blockNames(m))).size, 43); assert.equal(new Set(m.blocks.map((b) => b.id)).size, 43);
});
await t('model names read well', () => { assert.equal(B.niceModel('claude-opus-5-6'), 'Opus 5.6'); assert.equal(B.niceModel('claude-haiku-5-5-20261001'), 'Haiku 5.5'); assert.equal(B.niceModel('sonnet'), 'Sonnet'); });
await t('deleting the lead makes the backup lead; the last one that can lead stays', () => {
  const m = B.defaultTeam(); assert.equal(B.removeBlock(m, 'max').newLead, 'pro'); assert.equal(m.backup, '');
  assert.equal(B.removeBlock(m, 'pro').newLead, 'gemini'); assert.equal(B.removeBlock(m, 'gemini').ok, false); assert.equal(m.blocks.length, 1);
});
await t('choosing the backup as lead swaps the two; Codex cannot lead', () => {
  const m = B.defaultTeam(); B.setLead(m, 'pro'); assert.deepEqual([m.lead, m.backup], ['pro', 'max']);
  const a = B.addAccount(m, { vendor: 'codex' }).account, b = B.addBlock(m, { account: a.id }).block;
  assert.equal(B.setLead(m, b.id).ok, false); assert.equal(B.setBackup(m, b.id).ok, false); assert.equal(B.updateBlock(m, 'pro', { account: a.id }).ok, false);
});
await t('damaged settings are repaired', () => {
  assert.deepEqual(B.cleanTeam(null), B.defaultTeam());
  const m = B.cleanTeam({ accounts: [{ id: '../x', vendor: 'claude' }], blocks: [{ id: 'max', account: 'max', next: 'gone' }, { id: 'zz', account: 'nope' }, { id: 'b7', account: 'pro' }], lead: 'gone', backup: 'gone', max: 99 });
  assert.deepEqual(m.blocks.map((b) => b.id), ['max', 'b7']); assert.equal(m.lead, 'max'); assert.equal(m.max, 12); assert.equal(m.blocks[0].next, ''); assert.equal(m.seq, 8);
  assert.ok(!m.accounts.some((a) => a.id.includes('/')));
});
await t('API accounts need https, a key and a model; this PC may use http', () => {
  const m = B.defaultTeam();
  assert.equal(B.addAccount(m, { vendor: 'api', preset: 'other', baseUrl: 'http://example.com/v1', model: 'x', key: 'k' }).ok, false);
  assert.equal(B.addAccount(m, { vendor: 'api', preset: 'xai', model: 'grok-4.6' }).ok, false);
  assert.ok(B.addAccount(m, { vendor: 'api', preset: 'meta', key: 'k' }).ok); assert.ok(B.addAccount(m, { vendor: 'api', preset: 'other', baseUrl: 'http://localhost:1234/v1', model: 'x' }).ok);
  assert.equal(B.addAccount(m, { vendor: 'gemini' }).ok, false); assert.equal(B.removeAccount(m, 'max').ok, false);
  assert.ok(!JSON.stringify(m).includes('"k"')); // the key is not in the settings
});
await t('the plan drops unknown names and circles', () => {
  const f = (x) => (['a', 'b', 'c'].includes(x) ? x : '');
  const p = B.cleanPlan([{ block: 'a', job: 'x', after: ['c'] }, { block: 'b', after: ['a', 'zz', 'b'] }, { block: 'c', after: ['b'] }, { block: 'q' }], f);
  assert.equal(p.length, 3); const by = Object.fromEntries(p.map((s) => [s.block, s.after]));
  const loop = (x, seen = []) => seen.includes(x) || by[x].some((y) => loop(y, [...seen, x])); assert.ok(!loop('a') && !loop('b') && !loop('c'));
});
await t('90% counts as nearly out, until the window resets', () => {
  const at = Date.now(), w = (used, resets) => ({ windows: [{ used, resets: new Date(at + resets).toISOString() }] });
  assert.equal(B.nearlyOut(w(89, 1e6), at), 0); assert.ok(B.nearlyOut(w(90, 1e6), at) > at); assert.equal(B.nearlyOut(w(99, -1000), at), 0); assert.equal(B.nearlyOut(null), 0);
});
await t('one job for three blocks is no loop; three times the same to one block is', () => {
  const sent = [], r = new Relay({ ids: ['l', 'a', 'b', 'c'], lead: () => 'l', perPair: true, cap: 40, sendTo: (i) => sent.push(i), onEvent: () => {} });
  for (const x of ['a', 'b', 'c']) r.deliver('l', 'Research this desk please', undefined, x);
  assert.equal(r.paused, false); assert.equal(sent.length, 3);
  r.deliver('l', 'Research this desk please', undefined, 'a'); r.deliver('l', 'Research this desk please', undefined, 'a'); assert.equal(r.paused, true);
  r.reset(); r.stop(); r.again(); assert.equal(r.paused, false);
});
// --- Codex: the real program is not installed here, so a stand-in plays its documented output ---
const fake = (lines, code = 0, err = '') => { const runs = []; const spawn = (cmd, args, o) => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.kill = () => {}; c.stdin = { on() {}, end(x) { runs.push({ args, text: x, env: o.env }); setTimeout(() => { c.stdout.emit('data', lines.map((l) => JSON.stringify(l)).join('\n') + '\n'); if (err) c.stderr.emit('data', err); c.emit('close', code); }, 5); } }; return c; }; return { spawn, runs }; };
const mk = (f, x = {}) => { const ev = [], replies = []; const b = new CodexBackend({ id: 'b1', configDir: 'C:/x/codex-2', cwd: 'C:/w', appendPrompt: 'ROLE', find: () => ({ cmd: 'codex', pre: [] }), spawn: f.spawn, onEvent: (e) => ev.push(e), autoReply: (s) => replies.push(s), ...x }); return { b, ev, replies }; };
const wait = () => new Promise((r) => setTimeout(r, 40));
await t('Codex: read-only, own login folder, the answer goes to the lead, then it resumes', async () => {
  const f = fake([{ type: 'thread.started', thread_id: 'th-12345678' }, { type: 'item.completed', item: { type: 'agent_message', text: 'Done: 42' } }, { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 3 } }]);
  const { b, ev, replies } = mk(f); b.send('job 1'); await wait(); b.send('job 2'); await wait();
  assert.deepEqual(replies, ['Done: 42', 'Done: 42']); assert.equal(b.busy, false);
  assert.ok(f.runs[0].args.includes('sandbox_mode="read-only"') && f.runs[1].args.includes('sandbox_mode="read-only"')); assert.equal(f.runs[0].env.CODEX_HOME, 'C:/x/codex-2');
  assert.match(f.runs[0].text, /^ROLE/); assert.equal(f.runs[1].text, 'job 2'); assert.deepEqual(f.runs[1].args.slice(0, 2), ['exec', 'resume']);
  assert.equal(ev.find((e) => e.type === 'result').usage.input_tokens, 6);
});
await t('Codex: a used-up plan reports the limit with the open job; other errors tell the lead', async () => {
  let x = mk(fake([{ type: 'turn.failed', error: { message: "You've hit your usage limit." } }], 1)); x.b.send('job'); await wait();
  assert.deepEqual(x.ev.find((e) => e.type === 'limit').pending, ['job']); assert.equal(x.replies.length, 0);
  x = mk(fake([], 1, 'boom')); x.b.send('job'); await wait(); assert.match(x.replies[0], /boom/); assert.ok(!x.ev.some((e) => e.type === 'limit'));
  assert.ok(!codexArgs({ cwd: 'C:/w' }).join(' ').includes('danger'));
});
console.log(`${n} passed`);

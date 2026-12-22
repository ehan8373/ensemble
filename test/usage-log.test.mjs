// Usage log (12-15): steps are charged to what caused them; files, ranges and the summary table.
// Run: node test/usage-log.test.mjs   (no accounts, no engines: the Claude backend is fed SDK-shaped messages)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UsageLog, summarize, toolCategory, causeCategory, messageKind, costOf } from '../src/usage-log.mjs';
import { ClaudeBackend } from '../src/backends/claude-backend.mjs';

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ens-ulog-'));

// A Claude backend that is never started: handle() gets the messages the SDK would stream.
function rig(sessionId = 's1') {
  const dir = tmp();
  const log = new UsageLog({ dir, session: () => sessionId });
  const b = new ClaudeBackend({ id: 'max', onEvent: (ev) => { if (ev.type === 'call') log.call({ ...ev, acct: 'max' }); if (ev.type === 'result') log.flush('max'); } });
  b.input = { push() {} }; b.q = {}; // pretend the engine runs (send() must not start a real one)
  return { dir, log, b };
}
const start = (id, u) => ({ type: 'stream_event', event: { type: 'message_start', message: { id, model: 'claude-opus-5-5', usage: u, content: [] } } });
const delta = (out) => ({ type: 'stream_event', event: { type: 'message_delta', usage: { output_tokens: out } } });
const asst = (id, content, u, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { id, model: 'claude-opus-5-5', usage: u, content } });
const toolRes = (id, content, parent = null) => ({ type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const result = { type: 'result', is_error: false, subtype: 'success', usage: {}, result: 'ok' };

t('tool names -> categories', () => {
  assert.equal(toolCategory('mcp__tandem__flow_look'), 'Flow: look (screenshot)');
  assert.equal(toolCategory('mcp__tandem__flow_click'), 'Flow: click / type / download');
  assert.equal(toolCategory('mcp__claude-in-chrome__computer'), 'Chrome browsing');
  assert.equal(toolCategory('mcp__tandem__send_to'), 'Relay: messages between panels');
  assert.equal(toolCategory('Read'), 'Reading files');
  assert.equal(toolCategory('read_file'), 'Reading files');
  assert.equal(toolCategory('Write'), 'Writing files');
  assert.equal(toolCategory('PowerShell'), 'Shell commands');
  assert.equal(toolCategory('Agent'), 'Subagent results');
  assert.equal(toolCategory('WebSearch'), 'Web search / fetch');
  assert.equal(toolCategory('Skill'), 'Skills');
  assert.equal(toolCategory('mcp__x__y'), 'Other tools');
  // Antigravity names (live 12-15: "ReadFile" landed in "Other tools")
  assert.equal(toolCategory('ReadFile'), 'Reading files');
  assert.equal(toolCategory('Search'), 'Reading files');
  assert.equal(toolCategory('Shell'), 'Shell commands');
  assert.equal(toolCategory('Delete'), 'Writing files');
  assert.equal(toolCategory('flow_look'), 'Flow: look (screenshot)');
  assert.equal(toolCategory('send_to'), 'Relay: messages between panels');
});

t('message kinds: user task, relay, Ensemble note', () => {
  assert.equal(messageKind('Make 3 stills'), 'user');
  assert.equal(messageKind('[Message from your partner — Gemini (helper) panel] hi'), 'relay');
  assert.equal(messageKind('[Note from Ensemble: roles now…]'), 'note');
  assert.equal(messageKind('[Handover from Ensemble: Max ran out…]'), 'note');
  // live 12-15: a note put in front of the user's task must not hide the task
  assert.equal(messageKind('[Note from Ensemble: the user switched Flow generation cards OFF: Flow is free.]\n\nLIVE TEST L1. Use the Read tool'), 'user');
  assert.equal(messageKind('[Note from Ensemble: roles now…]\n[Message from your partner — Gemini] saved'), 'relay');
  assert.equal(causeCategory([{ kind: 'relay' }]), 'Relay: messages between panels');
  assert.equal(causeCategory([]), 'Continuing (no new input)');
});

t('a screenshot weighs more than a short text result when one step gets both', () => {
  assert.equal(causeCategory([{ tool: 'Read', chars: 2000 }, { tool: 'mcp__tandem__flow_look', chars: 500, images: 1 }]), 'Flow: look (screenshot)');
  assert.equal(causeCategory([{ tool: 'Read', chars: 40000 }, { tool: 'mcp__tandem__flow_look', chars: 500, images: 1 }]), 'Reading files');
});

t('Claude steps: task -> flow_look -> answer; each step charged to what came in, pieces merged, output from message_delta', () => {
  const { log, b } = rig();
  b.send('Make a kitchen still in Flow');
  b.handle(start('m1', { input_tokens: 12, cache_creation_input_tokens: 3000, cache_read_input_tokens: 20000, output_tokens: 1 }));
  b.handle(asst('m1', [{ type: 'tool_use', id: 't1', name: 'mcp__tandem__flow_look', input: {} }], { input_tokens: 12, cache_creation_input_tokens: 3000, cache_read_input_tokens: 20000, output_tokens: 1 }));
  b.handle(delta(85));
  b.handle(toolRes('t1', [{ type: 'text', text: 'elements…' }, { type: 'image', source: {} }]));
  b.handle(start('m2', { input_tokens: 5, cache_creation_input_tokens: 1800, cache_read_input_tokens: 23000, output_tokens: 1 }));
  b.handle(asst('m2', [{ type: 'text', text: 'It shows the projects page.' }], { input_tokens: 5, cache_creation_input_tokens: 1800, cache_read_input_tokens: 23000, output_tokens: 1 }));
  b.handle(delta(40));
  b.handle(result);
  const recs = log.read({ session: 's1' });
  assert.equal(recs.length, 2, 'two steps, not one per piece');
  assert.equal(recs[0].cat, 'User message / task');
  assert.deepEqual(recs[0].tools, ['mcp__tandem__flow_look']);
  assert.equal(recs[0].out, 85, 'final output count from message_delta');
  assert.equal(recs[0].cw, 3000);
  assert.equal(recs[1].cat, 'Flow: look (screenshot)', 'the step after the screenshot is charged to it');
  assert.equal(recs[1].cost, costOf({ in: 5, cw: 1800, cr: 23000, out: 40 }));
  assert.equal(recs[1].acct, 'max');
});

t('relay message and subagent steps', () => {
  const { log, b } = rig();
  b.send('[Message from your partner — Gemini (helper) panel · reply with send_to] the still is saved');
  b.handle(asst('m1', [{ type: 'tool_use', id: 'a1', name: 'Agent', input: { subagent_type: 'frame-qc', prompt: 'QC it' } }], { input_tokens: 3, output_tokens: 60 }));
  b.handle(asst('s1', [{ type: 'text', text: 'checking' }], { input_tokens: 9000, output_tokens: 300 }, 'a1'));
  b.handle(asst('s2', [{ type: 'tool_use', id: 'r1', name: 'Read', input: {} }], { input_tokens: 400, cache_read_input_tokens: 9000, output_tokens: 50 }, 'a1'));
  b.handle(toolRes('r1', 'img', 'a1')); // subagent's own tool result: not the main thread's feed
  b.handle(toolRes('a1', 'Verdict: PASS'));
  b.handle(asst('m2', [{ type: 'text', text: 'QC passed' }], { input_tokens: 4, output_tokens: 20 }));
  b.handle(result);
  const recs = log.read({ session: 's1' });
  const cats = recs.map((r) => r.cat);
  assert.equal(cats[0], 'Relay: messages between panels');
  assert.equal(cats.filter((c) => c === 'Subagent: frame-qc').length, 2);
  assert.equal(recs.at(-1).cat, 'Subagent results', 'the step reading the agent\'s verdict');
});

t('Gemini / Free AI turns: one record per answer, charged to the tools used', () => {
  const log = new UsageLog({ dir: tmp(), session: () => 's9' });
  log.turn({ panel: 'gemini', acct: 'gemini', usage: { input_tokens: 50000, output_tokens: 900 }, tools: ['flow_look', 'flow_click', 'flow_type', 'flow_click'] });
  log.turn({ panel: 'gemini', acct: 'gemini', usage: { input_tokens: 2000, output_tokens: 30 }, tools: [] });
  const r = log.read({ session: 's9' });
  assert.equal(r[0].cat, 'Flow: click / type / download'); // 3 actions vs 1 look
  assert.equal(r[1].cat, 'Answer (no tools)');
  assert.equal(r[0].kind, 'turn');
});

t('files per day, ranges, sessions', () => {
  let now = new Date('2026-12-14T10:00:00').getTime();
  let sid = 'old';
  const dir = tmp();
  const log = new UsageLog({ dir, now: () => now, session: () => sid });
  log.turn({ panel: 'gemini', usage: { input_tokens: 10 } });
  now = new Date('2026-12-15T09:00:00').getTime(); sid = 'new';
  log.call({ panel: 'max', msgId: 'x', usage: { input_tokens: 100, output_tokens: 10 }, feed: [{ kind: 'user' }] }); log.flush('max');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2026-12-14.jsonl', '2026-12-15.jsonl']);
  assert.equal(log.read({ sinceMs: new Date('2026-12-15T00:00:00').getTime() }).length, 1);
  assert.equal(log.read({ sinceMs: 0 }).length, 2);
  assert.equal(log.read({ session: 'old' }).length, 1);
  // a broken line does not break reading
  fs.appendFileSync(path.join(dir, '2026-12-15.jsonl'), '{broken\n');
  assert.equal(log.read({ sinceMs: 0 }).length, 2);
});

t('summary: per panel, categories by cost, shares add up to ~100 %, per-step cost, top tools', () => {
  const log = new UsageLog({ dir: tmp(), session: () => 's' });
  const step = (id, cat, cr, out, tools = []) => { log.call({ panel: 'max', msgId: id, usage: { cache_read_input_tokens: cr, output_tokens: out }, tools, feed: cat }); };
  step('a', [{ tool: 'mcp__tandem__flow_look', images: 1 }], 100000, 100, ['mcp__tandem__flow_click']);
  step('b', [{ tool: 'mcp__tandem__flow_look', images: 1 }], 100000, 100, ['mcp__tandem__flow_click']);
  step('c', [{ kind: 'user' }], 20000, 2000);
  log.flush('max');
  log.turn({ panel: 'gemini', usage: { input_tokens: 5000, output_tokens: 10 }, tools: ['read_file'] });
  const s = summarize(log.read({ session: 's' }));
  const max = s.find((p) => p.panel === 'max');
  assert.equal(max.steps, 3);
  assert.equal(max.cats[0].cat, 'Flow: look (screenshot)');
  assert.equal(max.cats[0].steps, 2);
  assert.equal(max.cats[0].perStep, 10500);
  assert.deepEqual(max.cats[0].tools, ['flow_click ×2']);
  const total = max.cats.reduce((a, c) => a + c.share, 0);
  assert.ok(Math.abs(total - 100) < 0.5, 'shares ' + total);
  assert.equal(s.find((p) => p.panel === 'gemini').cats[0].cat, 'Reading files');
});

let pass = 0;
for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log('ok - ' + name); } catch (e) { console.log('FAIL - ' + name + '\n   ' + e.message); }
}
console.log(`\n${pass}/${tests.length} passed`);
process.exit(pass === tests.length ? 0 : 1);

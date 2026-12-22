// node test/history.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HistoryRecorder, listSessions, loadSession, searchSessions, toMarkdown, isSessionId } from '../src/history.mjs';
import { makePolicy } from '../src/policy.mjs';

let pass = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-hist-'));
const PANELS = () => [{ id: 'max', label: 'Max', role: 'lead', model: 'opus' }, { id: 'pro', label: 'Pro', role: 'helper', model: 'sonnet' }];
let clockNow = Date.UTC(2026, 11, 14, 10, 0, 0);
const now = () => (clockNow += 1000);
const make = (dir = tmp(), panels = PANELS()) => ({ dir, panels, h: new HistoryRecorder({ dir, panels, delay: 5, now }) });

/** A small scripted session, like the events main.mjs sees. */
function play(h) {
  h.task('max', 'Find the 3 best reels for the desk lamp');
  h.event({ panel: 'max', type: 'init', sessionId: 'sess-max-1', model: 'claude-opus-5-5' });
  h.event({ panel: 'max', type: 'info', account: { email: 'max@x', subscriptionType: 'max' } });
  h.event({ panel: 'max', type: 'delta', text: 'Plan' });
  h.event({ panel: 'max', type: 'assistant', blocks: [{ type: 'text', text: 'Plan: 1. helper scans' }, { type: 'tool_use', id: 'tu1', name: 'mcp__tandem__send_to_partner', input: { message: 'scan @desklamp reels' } }] });
  h.event({ panel: '*', type: 'relayed', from: 'max', to: 'pro', text: 'scan @desklamp reels', turn: 1, limit: 12 });
  h.event({ panel: 'pro', type: 'incoming', text: '[Message from your partner — Max (lead) panel]\nscan @desklamp reels' });
  h.event({ panel: '*', type: 'relay-state', turn: 1, limit: 12 });
  h.event({ panel: 'max', type: 'tool_result', id: 'tu1', text: 'Delivered' });
  h.event({ panel: 'max', type: 'assistant', blocks: [{ type: 'text', text: 'sub chatter' }], sub: true });
  h.event({ panel: 'pro', type: 'init', sessionId: 'sess-pro-1' });
  h.event({ panel: 'pro', type: 'assistant', blocks: [{ type: 'tool_use', id: 'tu2', name: 'Write', input: { file_path: 'C:\\D\\Research\\r.md', content: 'x'.repeat(9000) } }] });
  h.event({ panel: 'pro', type: 'approval', id: 1, kind: 'version', path: 'P\\a_v2.md', prev: 'P\\a.md', input: {} });
  h.approvalOutcome(1, { allow: false, note: 'not now' });
  h.event({ panel: 'pro', type: 'tool_result', id: 'tu2', text: 'denied', isError: true });
  h.event({ panel: 'pro', type: 'question', id: 1, question: 'Which colour, ```blue``` or red?' });
  h.answer(1, 'blue');
  h.event({ panel: 'pro', type: 'red-alert', lines: ['CHANGED: P1\\x.md (1 → 2 bytes)'] });
  h.event({ panel: '*', type: 'red-alert', from: 'pro', lines: ['CHANGED: P1\\x.md (1 → 2 bytes)'] });
  h.event({ panel: '*', type: 'relay-paused', reason: 'Red alert: …' });
  h.event({ panel: 'pro', type: 'result', usage: { input_tokens: 10, output_tokens: 5 }, ms: 1200 });
  h.userMessage('pro', 'thanks, zebra-word here');
}

t('records a session to one JSON file with roles, ids, cards and outcomes', async () => {
  const { dir, h } = make();
  play(h);
  assert.ok(h.flush());
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 1);
  assert.ok(isSessionId(files[0].replace('.json', '')));
  const s = loadSession(dir, h.s.id);
  assert.equal(s.title, 'Find the 3 best reels for the desk lamp');
  assert.equal(s.tasks.length, 1);
  assert.equal(s.panels.max.engineSessionId, 'sess-max-1');
  assert.equal(s.panels.pro.engineSessionId, 'sess-pro-1');
  assert.equal(s.panels.max.account, 'max@x · max');
  assert.deepEqual(s.relay, { turn: 1, limit: 12 });
  const kinds = s.entries.map((e) => e.kind);
  assert.ok(!kinds.includes('delta'));
  assert.equal(s.entries.filter((e) => e.kind === 'assistant').length, 1, 'subagent chatter is not saved');
  assert.equal(s.entries.filter((e) => e.kind === 'red-alert').length, 1, 'red alert saved once');
  const ap = s.entries.find((e) => e.kind === 'approval');
  assert.deepEqual([ap.cardKind, ap.outcome, ap.note, ap.role], ['version', 'denied', 'not now', 'helper']);
  const q = s.entries.find((e) => e.kind === 'question');
  assert.equal(q.answer, 'blue');
  const tool = s.entries.find((e) => e.id === 'tu2');
  assert.ok(tool.isError && tool.result === 'denied');
  assert.ok(tool.input.content.length < 4200, 'long tool input is shortened');
  assert.equal(s.entries.find((e) => e.id === 'tu1').result, 'Delivered');
});

t('debounced save writes by itself; empty sessions are never written', async () => {
  const { dir, h } = make();
  h.event({ panel: '*', type: 'relay-state', turn: 0, limit: 12 });
  h.event({ panel: 'max', type: 'info', account: { email: 'a' } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fs.readdirSync(dir).length, 0);
  assert.equal(h.flush(), false);
  h.userMessage('max', 'hello');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length, 1);
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);
});

t('swap is recorded and later entries carry the new role', () => {
  const { h, panels } = make();
  h.userMessage('max', 'one');
  for (const p of panels) p.role = p.role === 'lead' ? 'helper' : 'lead';
  h.roles();
  h.userMessage('max', 'two');
  const [a, sw, b] = h.s.entries;
  assert.equal(a.role, 'lead');
  assert.deepEqual(sw.roles, { max: 'helper', pro: 'lead' });
  assert.equal(b.role, 'helper');
  assert.equal(h.s.panels.max.role, 'helper');
});

t('newSession writes the old one and starts an empty one; adopt continues a saved one', () => {
  const { dir, h } = make();
  play(h);
  const first = h.s.id;
  h.newSession();
  assert.notEqual(h.s.id, first);
  assert.ok(fs.existsSync(path.join(dir, first + '.json')));
  assert.equal(h.s.entries.length, 0);
  h.userMessage('max', 'second session text');
  h.flush();
  const saved = loadSession(dir, first);
  const n = saved.entries.length;
  h.adopt(saved);
  h.userMessage('max', 'after continue');
  h.flush();
  const again = loadSession(dir, first);
  assert.equal(again.entries.length, n + 2);
  assert.equal(again.entries[n].kind, 'system');
  assert.equal(again.runs.length, 2);
  // ids of the earlier run do not match this run's cards
  h.approvalOutcome(1, { allow: true });
  assert.equal(h.s.entries.find((e) => e.kind === 'approval').outcome, 'denied');
});

t('new workflow versions: only those made since the session began are kept', () => {
  const { h } = make();
  h.userMessage('max', 'x');
  const since = h.since;
  h.event({ panel: '*', type: 'versions', list: [{ path: 'old_v2.md', time: since - 5000 }, { path: 'new_v2.md', time: since + 1 }] });
  h.event({ panel: '*', type: 'versions', list: [{ path: 'old_v2.md', time: since - 5000 }, { path: 'new_v2.md', time: since + 1 }, { path: 'b_v3.py', time: since + 2 }] });
  assert.deepEqual(h.s.versions.map((v) => v.path), ['new_v2.md', 'b_v3.py']);
});

t('listSessions: newest first, counts, resumable only when the engine says so', () => {
  const { dir, h } = make();
  play(h);
  h.newSession();
  h.userMessage('pro', 'later one');
  h.flush();
  fs.writeFileSync(path.join(dir, 'junk.json'), '{');
  fs.writeFileSync(path.join(dir, '20260101-000000-zzzz.json'), 'not json');
  const list = listSessions(dir, (panel, sid) => sid === 'sess-max-1');
  assert.equal(list.length, 2);
  assert.equal(list[0].title, 'later one');
  const old = list[1];
  assert.equal(old.tasks, 1);
  assert.ok(old.messages >= 4 && old.tools === 2);
  assert.equal(old.panels.max.resumable, true);
  assert.equal(old.panels.pro.resumable, false);
  assert.equal(list[0].panels.max.resumable, false, 'no engine id = not resumable');
  assert.deepEqual(listSessions(path.join(dir, 'nope')), []);
});

t('loadSession refuses ids that are not plain session ids', () => {
  const { dir } = make();
  for (const bad of ['..\\x', '../../secret', 'C:\\x', '20261214-100000-ab/c', '', null]) assert.throws(() => loadSession(dir, bad));
});

t('search: all words, any case, across sessions, with snippets and entry index', () => {
  const { dir, h } = make();
  play(h);
  h.newSession();
  h.userMessage('max', 'Something about Zebra stripes');
  h.flush();
  let r = searchSessions(dir, 'ZEBRA');
  assert.equal(r.length, 2);
  r = searchSessions(dir, 'zebra stripes');
  assert.equal(r.length, 1);
  assert.match(r[0].hits[0].snippet, /Zebra stripes/);
  r = searchSessions(dir, 'desklamp');
  assert.equal(r.length, 1);
  const s = loadSession(dir, r[0].id);
  assert.ok(r[0].hits.every((x) => /desklamp/i.test(JSON.stringify(s.entries[x.i]))));
  assert.equal(searchSessions(dir, 'not-there-anywhere').length, 0);
  assert.deepEqual(searchSessions(dir, '   '), []);
  assert.equal(searchSessions(dir, 'not now').length, 1, 'approval notes are searchable');
  assert.equal(searchSessions(dir, 'desk lamp').length, 1, 'task / title text is searchable');
});

t('Markdown export: header, tasks, messages, cards with outcomes, safe fences', () => {
  const { h } = make();
  play(h);
  const md = toMarkdown(h.s);
  assert.match(md, /^# Ensemble session — Find the 3 best reels/);
  assert.match(md, /engine session `sess-max-1`/);
  assert.match(md, /## Tasks\n\n1\. Find the 3 best reels/);
  assert.match(md, /Task from you → Max \(lead\)/);
  assert.match(md, /Plan: 1\. helper scans/);
  assert.match(md, /Message from your partner — Max \(lead\) panel → Pro \(helper\)/);
  assert.match(md, /Max → Pro \(relay turn 1\/12\)/);
  assert.match(md, /New workflow version `P\\a_v2\.md`.*❌ denied \(note: not now\)/);
  assert.match(md, /→ You: blue/);
  assert.match(md, /RED ALERT/);
  assert.match(md, /used `Write` C:\\D\\Research\\r\.md — \*\*refused \/ error\*\*/);
  assert.match(md, /You → Pro \(helper\)/);
  assert.ok(!/sub chatter/.test(md));
  // a result containing ``` gets a longer fence
  h.event({ panel: 'max', type: 'assistant', blocks: [{ type: 'tool_use', id: 'z', name: 'Read', input: { file_path: 'a' } }] });
  h.event({ panel: 'max', type: 'tool_result', id: 'z', text: 'x\n```\ny' });
  assert.match(toMarkdown(h.s), /````\nx\n```\ny\n````/);
  // a session that ended with an open card
  h.event({ panel: 'max', type: 'approval', id: 9, tool: 'PowerShell', input: { command: 'Remove-Item x' } });
  assert.match(toMarkdown(h.s), /Remove-Item x → — no answer/);
});

t('history folder (in .tandem) is off limits to both panels', async () => {
  const downloads = tmp();
  const research = path.join(downloads, 'Research');
  const hist = path.join(os.homedir(), '.tandem', 'history', '20261214-100000-abcd.json');
  for (const p of PANELS()) {
    const pol = makePolicy({ panel: p, downloads, research, askUser: async () => ({ allow: true }) });
    for (const [tool, input] of [['Read', { file_path: hist }], ['Write', { file_path: hist, content: 'x' }], ['Grep', { pattern: 'x', path: path.dirname(hist) }], ['PowerShell', { command: `Get-Content "${hist}"` }]]) {
      const r = await pol(tool, input, { toolUseID: 'x' });
      assert.equal(r.behavior, 'deny', `${p.id} ${tool}`);
    }
  }
});

for (const [name, fn] of tests) { await fn(); pass++; console.log('ok -', name); }
console.log(`\n${pass} passed`);

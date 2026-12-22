// Failover helpers (session 5): node test/failover.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isLimitText, copyClaudeSession, syncNewestSession, pickNextAccount, resetTime, isFull, buildHandoff } from '../src/failover.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };

// 1. Limit wording
for (const t of ["You've hit your usage limit · resets 3pm", 'Claude AI usage limit reached|1797000000', 'RESOURCE_EXHAUSTED: Quota exceeded for quota metric', 'You have reached your weekly limit', '429 Too Many Requests'])
  check(`limit text: "${t.slice(0, 40)}"`, isLimitText(t));
for (const t of ['All done, files saved.', 'The limit of the panel is 75% of the house', ''])
  check(`not a limit: "${t.slice(0, 40)}"`, !isLimitText(t));

// 2. Copy a conversation between profiles
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-fo-'));
const A = path.join(tmp, 'max'), B = path.join(tmp, 'pro');
const sid = '1b2c3d4e-aaaa-bbbb-cccc-1234567890ab';
fs.mkdirSync(path.join(A, 'projects', 'C--Users-x-Downloads', sid, 'subagents'), { recursive: true });
fs.writeFileSync(path.join(A, 'projects', 'C--Users-x-Downloads', sid + '.jsonl'), '{"a":1}\n');
fs.writeFileSync(path.join(A, 'projects', 'C--Users-x-Downloads', sid, 'subagents', 's.jsonl'), 'x');
const copied = copyClaudeSession(A, B, sid);
check('copy: conversation file in the other profile, same folder name', copied && fs.readFileSync(path.join(B, 'projects', 'C--Users-x-Downloads', sid + '.jsonl'), 'utf8') === '{"a":1}\n');
check('copy: subagent folder copied too', fs.existsSync(path.join(B, 'projects', 'C--Users-x-Downloads', sid, 'subagents', 's.jsonl')));
check('copy: unknown / bad id -> null', copyClaudeSession(A, B, 'nope-not-there-1234') === null && copyClaudeSession(A, B, '../x') === null);

// 3. Newest copy wins when continuing later
fs.writeFileSync(path.join(B, 'projects', 'C--Users-x-Downloads', sid + '.jsonl'), '{"a":1}\n{"b":2}\n');
const later = new Date(Date.now() + 5000);
fs.utimesSync(path.join(B, 'projects', 'C--Users-x-Downloads', sid + '.jsonl'), later, later);
check('sync: older profile gets the newer copy', syncNewestSession([A, B], A, sid) && /"b":2/.test(fs.readFileSync(path.join(A, 'projects', 'C--Users-x-Downloads', sid + '.jsonl'), 'utf8')));
check('sync: nothing newer -> no copy', !syncNewestSession([A, B], B, sid));
fs.rmSync(tmp, { recursive: true, force: true });

// 4. Next account
const signed = async (a) => a !== 'nologin';
check('next: max -> pro', (await pickNextAccount(['max', 'pro'], 'max', () => false, signed)) === 'pro');
check('next: pro -> max', (await pickNextAccount(['max', 'pro'], 'pro', () => false, signed)) === 'max');
check('next: other one out -> none', (await pickNextAccount(['max', 'pro'], 'max', (a) => a === 'pro', signed)) === null);
check('next: not signed in skipped', (await pickNextAccount(['max', 'nologin', 'pro'], 'max', () => false, signed)) === 'pro');

// 5. Reset time
const now = Date.parse('2026-12-14T12:00:00Z');
const u = { windows: [{ used: 100, resets: '2026-12-14T15:00:00Z' }, { used: 40, resets: '2026-12-19T00:00:00Z' }] };
check('reset: time of the full window', resetTime(u, 3600000, now) === Date.parse('2026-12-14T15:00:00Z'));
check('reset: unknown -> fallback', resetTime(null, 3600000, now) === now + 3600000);
check('isFull', isFull(u) && !isFull({ windows: [{ used: 50 }] }));

// 6. Handover brief
const entries = [
  { kind: 'task', panel: 'max', text: 'Make 3 stills for reel R2' },
  { kind: 'assistant', panel: 'max', text: 'Plan: 1) brief 2) generate 3) QC' },
  { kind: 'tool', panel: 'max', name: 'Write', input: { file_path: 'C:\\x\\brief.md' }, result: 'ok' },
  { kind: 'assistant', panel: 'gemini', text: 'not mine' },
];
const b = buildHandoff(entries, { fromId: 'max', fromName: 'Claude Max', wasLead: true, pending: ['do step 2'], until: now + 3600000 });
check('brief: says lead role moves', /you are now the LEAD/.test(b));
check('brief: has task, unfinished message, steps', /Make 3 stills/.test(b) && /do step 2/.test(b) && /brief\.md/.test(b) && /Plan: 1\)/.test(b));
check('brief: only the out panel\'s own steps', !/not mine/.test(b));
check('brief: tells to check what is done first', /check what is already done/.test(b));
const long = buildHandoff(Array.from({ length: 200 }, (_, i) => ({ kind: 'assistant', panel: 'max', text: 'step ' + i + ' ' + 'x'.repeat(400) })), { fromId: 'max', fromName: 'M', pending: [], maxChars: 3000 });
check('brief: long history trimmed, newest kept', long.length < 6000 && /step 199/.test(long) && /earlier steps left out/.test(long));

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

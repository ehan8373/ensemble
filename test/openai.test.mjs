// Open Ensemble engine test: node test/openai.test.mjs
// A stand-in OpenAI-compatible server (two "providers") + the real policy and tools, in a temp workspace.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpenAIBackend, providerOut, trimMessages, classify, usageFromHeaders } from '../src/backends/openai-backend.mjs';
import { makePolicy } from '../src/policy.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-ws-'));
fs.mkdirSync(path.join(ws, 'Research'));
fs.writeFileSync(path.join(ws, 'notes.txt'), 'APPLE-42 is the code\nline two\n');
const convDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-conv-'));

// --- stand-in providers: behaviour set per test ---
const seen = { p1: [], p2: [] };
const mode = { p1: 'ok', p2: 'ok', stream: true };
const lastUser = (b) => [...b.messages].reverse().find((m) => m.role === 'user')?.content || '';
const toolMsgs = (b) => { const i = b.messages.map((m) => m.role).lastIndexOf('user'); return b.messages.slice(i + 1).filter((m) => m.role === 'tool'); }; // this turn only
function reply(b) {
  const u = lastUser(b);
  if (/READ NOTES/.test(u) && !toolMsgs(b).length) return { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.txt' }) } }] };
  if (/READ SECRET/.test(u) && !toolMsgs(b).length) return { tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: path.join(os.homedir(), '.ensemble', 'providers.json') }) } }] };
  if (/READ PRODUCT/.test(u) && !toolMsgs(b).length) return { tool_calls: [{ id: 'c4', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'PRODUCTS/P1/PLAN.md' }) } }] };
  if (/WRITE RESEARCH/.test(u) && !toolMsgs(b).length) return { tool_calls: [{ id: 'c3', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: path.join(ws, 'Research', 'out.md'), content: 'done' }) } }] };
  if (toolMsgs(b).length) return { content: 'TOOL SAID: ' + toolMsgs(b).at(-1).content.slice(0, 200) };
  if (/HOW MANY/.test(u)) return { content: `I see ${b.messages.filter((m) => m.role === 'user').length} user messages` };
  return { content: 'hello from ' + b._p };
}
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const p = req.url.split('/')[1];
    const b = JSON.parse(raw || '{}'); b._p = p;
    seen[p]?.push(b);
    const m = mode[p];
    if (m === '429') { res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' }); return res.end(JSON.stringify({ error: { message: 'Rate limit reached for requests' } })); }
    if (m === '429long') { res.writeHead(429, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'You exceeded your daily quota' } })); }
    if (m === '500') { res.writeHead(500); return res.end('boom'); }
    if (m === 'slow') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'late' } }] })); }, 3000); return; }
    const r = reply(b);
    const hdr = { 'x-ratelimit-limit-requests': '100', 'x-ratelimit-remaining-requests': '75', 'x-ratelimit-reset-requests': '2m30s' };
    if (!mode.stream) { res.writeHead(200, { 'content-type': 'application/json', ...hdr }); return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', ...r } }], usage: { prompt_tokens: 10, completion_tokens: 5 } })); }
    res.writeHead(200, { 'content-type': 'text/event-stream', ...hdr });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (r.content) for (const part of r.content.match(/.{1,6}/gs)) send({ choices: [{ delta: { content: part } }] });
    (r.tool_calls || []).forEach((c, i) => { // arguments split over two chunks, like real providers
      const a = c.function.arguments;
      send({ choices: [{ delta: { tool_calls: [{ index: i, id: c.id, type: 'function', function: { name: c.function.name, arguments: a.slice(0, 5) } }] } }] });
      send({ choices: [{ delta: { tool_calls: [{ index: i, function: { arguments: a.slice(5) } }] } }] });
    });
    send({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const chainBoth = () => [{ id: 'p1', name: 'One', baseUrl: base + '/p1', apiKey: 'k1', model: 'm1' }, { id: 'p2', name: 'Two', baseUrl: base + '/p2', apiKey: '', model: 'm2' }];

const events = [];
const policy = makePolicy({ panel: { id: 'a', role: 'helper' }, downloads: ws, research: path.join(ws, 'Research'), askUser: async () => ({ allow: false }) });
const mk = (o = {}) => new OpenAIBackend({ id: 'a', cwd: ws, appendPrompt: 'ROLE PROMPT', canUseTool: policy, chain: chainBoth, convDir, onEvent: (e) => events.push(e), waitMax: 5000, ...o });
async function turn(b, text, ms = 15000) {
  const n = events.filter((e) => e.type === 'result').length;
  b.send(text);
  const end = Date.now() + ms;
  while (Date.now() < end && events.filter((e) => e.type === 'result').length === n) await sleep(30);
  return events.filter((e) => e.type === 'result').at(-1);
}
const lastText = () => events.filter((e) => e.type === 'assistant').at(-1)?.blocks.find((x) => x.type === 'text')?.text || '';

// 1. plain answer, streamed
const b = mk();
let r = await turn(b, 'hi');
check('stream: answer arrives, live deltas, tokens counted', lastText() === 'hello from p1' && events.some((e) => e.type === 'delta') && r.usage.output_tokens === 5);
check('system prompt + key sent', seen.p1[0].messages[0].content === 'ROLE PROMPT' && seen.p1[0].messages[0].role === 'system' && seen.p1[0].tools.some((t) => t.function.name === 'run_shell'));
check('usage meter from rate-limit headers', events.some((e) => e.type === 'usage' && e.windows[0].used === 25 && e.windows[0].resets));

// 2. tool loop through the policy (relative path resolved into the workspace)
await turn(b, 'READ NOTES please');
check('tool: read_file (split streamed arguments) -> result -> answer', /TOOL SAID: 1\tAPPLE-42/.test(lastText()), lastText().slice(0, 60));
check('tool: card events for the window', events.some((e) => e.type === 'tool_result' && /APPLE-42/.test(e.text)));
await turn(b, 'READ SECRET now');
check('policy: login/keys folder refused, model told', /Refused by Ensemble/.test(lastText()), lastText().slice(0, 100));
await turn(b, 'WRITE RESEARCH');
check('policy: helper write into Research allowed', fs.readFileSync(path.join(ws, 'Research', 'out.md'), 'utf8') === 'done');

// 3. failover: provider 1 at its limit -> provider 2 continues the SAME conversation
mode.p1 = '429';
seen.p2.length = 0;
await turn(b, 'HOW MANY');
check('failover: provider 2 answered', /^I see 5 user messages/.test(lastText()), lastText());
check('failover: provider 2 got the whole conversation (incl. earlier tool steps)', seen.p2[0].messages.some((m) => m.role === 'tool' && /APPLE-42/.test(m.content)) && seen.p2[0].messages.filter((m) => m.role === 'user').length === 5);
check('failover: notice + account event', events.some((e) => e.type === 'notice' && /One could not answer; continuing on Two/.test(e.text)) && events.some((e) => e.type === 'account' && e.account === 'p2'));
check('failover: provider 1 marked out (retry-after)', (providerOut.get('p1') || 0) > Date.now());
check('failover: no error shown to the user', !events.some((e) => e.type === 'error'));

// 4. every provider out for long -> "limit" (main hands the work over)
providerOut.clear(); mode.p1 = '429long'; mode.p2 = '429long';
r = await turn(b, 'stuck task');
const lim = events.filter((e) => e.type === 'limit').at(-1);
check('all out (long): limit event with the unfinished message', lim && lim.pending[0] === 'stuck task' && r.isError && lim.resetsAt > Date.now());

// 5. every provider briefly out -> waits, then carries on
providerOut.clear(); mode.p1 = '429'; mode.p2 = '429';
setTimeout(() => { mode.p1 = 'ok'; mode.p2 = 'ok'; }, 600);
r = await turn(b, 'after a short wait');
check('all out (short): waits and continues', !r.isError && /hello from p/.test(lastText()) && events.some((e) => e.type === 'notice' && /Waiting \d+ s/.test(e.text)), lastText());

// 6. server error -> next provider; non-streamed JSON answers work too
providerOut.clear(); mode.p1 = 'ok'; mode.p2 = '500'; mode.stream = false;
await b.setModel('p2|m2x');
r = await turn(b, 'json please');
check('500 -> switch; JSON (non-stream) answer', lastText() === 'hello from p1' && !r.isError);
check('setModel: chosen model sent to that provider', seen.p2.at(-1).model === 'm2x');
mode.stream = true; mode.p2 = 'ok';

// 7. saved + resumed (History -> Continue, or app restart)
const sid = b.sessionId;
const n = b.messages.length;
const b2 = mk(); b2.sessionId = sid;
check('resume: conversation file exists', b2.canResume(sid));
b2.start();
check('resume: all messages back', b2.messages.length === n, `${b2.messages.length} vs ${n}`);

// 8. Stop during a slow answer
mode.p1 = 'slow'; providerOut.clear();
const b3 = mk();
b3.send('slow one');
await sleep(300);
await b3.interrupt();
await sleep(300);
check('Stop: turn ends as cancelled, not an error', events.filter((e) => e.type === 'result').at(-1)?.subtype === 'cancelled' && !b3.busy);
mode.p1 = 'ok';

// 9. no provider set up
const b4 = mk({ chain: () => [] });
check('no provider: not "signed in", tells where to set one up', !(await b4.authStatus()).loggedIn && /Providers/.test((await b4.authStatus()).error));

// 9b. privacy lock (user 12-14): once a job reads a product file, only productsOk providers get the conversation
providerOut.clear(); mode.p1 = 'ok'; mode.p2 = 'ok';
fs.mkdirSync(path.join(ws, 'PRODUCTS', 'P1'), { recursive: true });
fs.writeFileSync(path.join(ws, 'PRODUCTS', 'P1', 'PLAN.md'), 'SECRET-PLAN-77\n');
const chainPriv = () => [{ ...chainBoth()[0], productsOk: false }, { ...chainBoth()[1], productsOk: true }];
const touches = (name, a) => /PRODUCTS/i.test(String(a?.path || ''));
const b5 = mk({ chain: chainPriv, touchesPrivate: touches });
seen.p1.length = 0; seen.p2.length = 0;
await turn(b5, 'hi first');
check('privacy: before any product file, the first provider answers', lastText() === 'hello from p1' && !b5.privateOnly);
await turn(b5, 'READ PRODUCT file');
const leaked = seen.p1.some((x) => JSON.stringify(x).includes('SECRET-PLAN-77'));
check('privacy: product file read, answer came from the allowed provider only', /TOOL SAID: 1\tSECRET-PLAN-77/.test(lastText()) && !leaked && b5.privateOnly, lastText().slice(0, 60));
check('privacy: user told on the panel', events.some((e) => e.type === 'notice' && /only goes to Ollama \/ Google AI Studio/.test(e.text)));
const n1 = seen.p1.length;
await turn(b5, 'hi again');
check('privacy: rest of the conversation stays locked (even with the other provider healthy)', lastText() === 'hello from p2' && seen.p1.length === n1);
const b6 = mk({ chain: chainPriv, touchesPrivate: touches }); b6.sessionId = b5.sessionId; b6.start();
check('privacy: the lock is saved with the conversation (resume)', b6.privateOnly === true);
const b7 = mk({ chain: chainPriv, touchesPrivate: touches });
await turn(b7, 'fresh one');
check('privacy: a new conversation starts unlocked', lastText() === 'hello from p1' && !b7.privateOnly);
const b8 = mk({ chain: () => [{ ...chainBoth()[0], productsOk: false }], touchesPrivate: touches });
seen.p1.length = 0;
await turn(b8, 'READ PRODUCT file');
check('privacy: no allowed provider set up -> read refused, nothing sent', /TOOL SAID: Refused by Ensemble: product files may only go to Ollama or Google AI Studio/.test(lastText()) && !seen.p1.some((x) => JSON.stringify(x).includes('SECRET-PLAN-77')), lastText().slice(0, 90));
b5.privateOnly = false; mode.p1 = 'ok';
// per-provider extra request fields (Ollama: thinking off, 12-15)
providerOut.clear(); seen.p1.length = 0;
await turn(mk({ chain: () => [{ ...chainBoth()[0], extraBody: { reasoning_effort: 'none' } }] }), 'hi extra');
check('extraBody: provider-specific field sent (Ollama thinking off)', seen.p1.at(-1)?.reasoning_effort === 'none' && seen.p1.at(-1)?.model === 'm1');

// 10. helpers
const msgs = [{ role: 'user', content: 'TASK' }, ...Array.from({ length: 30 }, (_, i) => [
  { role: 'assistant', content: '', tool_calls: [{ id: 't' + i, type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 't' + i, content: 'x'.repeat(3000) }]).flat(), { role: 'user', content: 'LAST' }];
const t = trimMessages(msgs, 20000);
const ok = t.every((m, i) => m.role !== 'tool' || (t[i - 1]?.tool_calls || t[i - 1]?.role === 'tool'));
check('trim: fits, keeps task + newest, never orphans tool results', JSON.stringify(t).length < 24000 && t[0].content === 'TASK' && t.at(-1).content === 'LAST' && ok && /left out/.test(t[1].content));
check('classify', classify(429, '') === 'limit' && classify(400, 'quota exceeded') === 'limit' && classify(401, '') === 'switch' && classify(503, '') === 'switch' && classify(400, 'bad json') === 'fatal');
check('rate headers: seconds reset', usageFromHeaders(new Headers({ 'x-ratelimit-limit-tokens': '1000', 'x-ratelimit-remaining-tokens': '100', 'x-ratelimit-reset-tokens': '7.5s' }), 'G')[0].used === 90);

server.close();
fs.rmSync(ws, { recursive: true, force: true }); fs.rmSync(convDir, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

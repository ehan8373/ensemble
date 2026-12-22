// node test/gemini.test.mjs — the Gemini panel engine against a stand-in ACP agent (no account used),
// with the REAL policy, file locks and the local relay tool server.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiBackend, agyNoPaidCredits } from '../src/backends/gemini-backend.mjs';
import { makePolicy } from '../src/policy.mjs';
import { FileLocks } from '../src/locks.mjs';
import { ProductsWatch } from '../src/products-watch.mjs';
import { startToolServer } from '../src/mcp-http.mjs';

const AGENT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-acp-agent.mjs');
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-gem-'));
const downloads = path.join(root, 'Downloads');
const research = path.join(downloads, 'Research');
const products = path.join(downloads, 'PRODUCTS');
fs.mkdirSync(research, { recursive: true });
fs.mkdirSync(path.join(products, 'P1'), { recursive: true });
fs.writeFileSync(path.join(products, 'P1', 'PLAN.md'), '# Plan v1\nline two\n');
fs.writeFileSync(path.join(downloads, 'hello.txt'), 'hello world\nsecond\n');
fs.writeFileSync(path.join(root, 'outside.txt'), 'secret-ish\n');

const relayed = [];
const server = await startToolServer((id) => [{ name: 'send_to_partner', description: 'x', inputSchema: { type: 'object' }, call: async ({ message }) => { relayed.push({ id, message }); return `Delivered: ${message}`; } }]);
const watch = new ProductsWatch(products);
await watch.ready;

function make({ role = 'helper', sessionId = null, answers = [], engine } = {}) {
  const events = [], cards = [];
  const panel = { id: 'gemini', label: 'Gemini', role, type: 'gemini' };
  const askUser = async (pid, req) => { cards.push(req); return answers.shift() || { allow: false, note: 'no' }; };
  const b = new GeminiBackend({
    id: 'gemini', configDir: path.join(root, 'home'), cwd: downloads, model: '', appendPrompt: 'ROLE',
    agentCommand: [process.execPath, AGENT], engine, agyDir: path.join(root, 'agy'),
    canUseTool: makePolicy({ panel, downloads, research, askUser, locks: new FileLocks(), watch }),
    makeMcpServers: () => [{ type: 'http', name: 'ensemble', url: server.url('gemini'), headers: [{ name: 'Authorization', value: `Bearer ${server.token}` }] }],
    onEvent: (e) => events.push(e),
  });
  b.sessionId = sessionId;
  const texts = () => events.filter((e) => e.type === 'assistant').flatMap((e) => e.blocks.filter((x) => x.type === 'text').map((x) => x.text));
  const turn = async (text) => {
    const n = events.filter((e) => e.type === 'result').length;
    b.send(text);
    const end = Date.now() + 8000;
    while (events.filter((e) => e.type === 'result').length === n) { if (Date.now() > end) throw new Error('timeout: ' + text); await sleep(10); }
    await sleep(20);
    return texts().pop();
  };
  return { b, events, cards, turn, texts };
}

t('starts, gets a session + model list, answers with streamed text, token counts and busy dots', async () => {
  const { b, events, turn } = make();
  assert.equal(await turn('hi there'), 'echo: hi there');
  assert.ok(events.some((e) => e.type === 'delta'));
  const init = events.find((e) => e.type === 'init');
  assert.equal(init.sessionId, 'fake-gem-1');
  assert.deepEqual(events.find((e) => e.type === 'info').models.map((m) => m.value), ['gemini-x', 'gemini-y']);
  const r = events.find((e) => e.type === 'result');
  assert.equal(r.usage.input_tokens + r.usage.output_tokens, 8);
  assert.deepEqual(events.filter((e) => e.type === 'busy').map((e) => e.busy), [true, false]);
  b.stop();
});

t('file reads go through the policy: inside Downloads ok, outside and login folders refused', async () => {
  const { b, turn, events } = make();
  assert.equal(await turn('READ ' + path.join(downloads, 'hello.txt')), 'first line: hello world');
  assert.ok(events.some((e) => e.type === 'tool_result' && e.id === 'r1' && /hello world/.test(e.text)));
  assert.match(await turn('READ ' + path.join(root, 'outside.txt')), /read failed: Reading outside/);
  assert.match(await turn('READ ' + path.join(os.homedir(), '.ensemble', 'history', 'x.json')), /read failed: .*off limits/);
  assert.match(await turn('READ ' + path.join(os.homedir(), '.gemini', 'oauth_creds.json')), /read failed: .*off limits/);
  b.stop();
});

t('helper writes: Research allowed (one check, no second card); elsewhere rejected with a note next turn', async () => {
  const { b, turn, events } = make();
  const ok = path.join(research, 'g.md');
  assert.equal(await turn('WRITE ' + ok), 'write ok');
  assert.equal(fs.readFileSync(ok, 'utf8'), 'written by fake gemini');
  const bad = path.join(downloads, 'notes.md');
  assert.equal(await turn('WRITE ' + bad), 'write rejected');
  assert.ok(!fs.existsSync(bad));
  assert.ok(events.some((e) => e.type === 'notice' && /Refused for Gemini: Helper may only write/.test(e.text)));
  assert.match(await turn('next please'), /echo: \[Note from Ensemble: your earlier action "WriteFile .*notes\.md" was refused: Helper may only write/);
  assert.match(await turn('and again'), /^echo: and again$/, 'the note is given once');
  b.stop();
});

t('lead: new version of a PRODUCTS workflow file asks ONCE (card), approve writes it; in-place edit refused', async () => {
  const { b, turn, cards } = make({ role: 'lead', answers: [{ allow: true }] });
  const v2 = path.join(products, 'P1', 'PLAN_v2.md');
  assert.equal(await turn('WRITE ' + v2), 'write ok');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].kind, 'version');
  assert.ok(fs.existsSync(v2));
  assert.equal(await turn('WRITE ' + path.join(products, 'P1', 'PLAN.md')), 'write rejected');
  assert.equal(fs.readFileSync(path.join(products, 'P1', 'PLAN.md'), 'utf8'), '# Plan v1\nline two\n');
  b.stop();
});

t('shell: read-only runs without a card; a delete asks and Deny rejects it', async () => {
  const { b, turn, cards } = make({ answers: [{ allow: false, note: 'no deleting' }] });
  assert.equal(await turn(`SHELL Get-ChildItem "${downloads}"`), 'shell allowed');
  assert.equal(cards.length, 0);
  assert.equal(await turn(`SHELL Remove-Item "${path.join(downloads, 'hello.txt')}"`), 'shell rejected');
  assert.equal(cards.length, 1);
  assert.ok(fs.existsSync(path.join(downloads, 'hello.txt')));
  b.stop();
});

t('relay tools reach Gemini over the local tool server (token checked), no card', async () => {
  const { b, turn, cards } = make();
  assert.match(await turn('MCP hello partner'), /tools: send_to_partner \| Delivered: hello partner/);
  assert.deepEqual(relayed.pop(), { id: 'gemini', message: 'hello partner' });
  assert.equal(cards.length, 0);
  const res = await fetch(server.url('gemini'), { method: 'POST', body: '{}', headers: { Authorization: 'Bearer wrong' } });
  assert.equal(res.status, 401);
  b.stop();
});

t('resume: session/load keeps the id and the replayed old chat is not shown again; unknown id starts fresh', async () => {
  let m = make({ sessionId: 'fake-gem-1' });
  assert.equal(await m.turn('after resume'), 'echo: after resume');
  assert.ok(!m.texts().some((x) => /REPLAYED/.test(x)), 'replay hidden');
  assert.equal(m.events.find((e) => e.type === 'init').sessionId, 'fake-gem-1');
  m.b.stop();
  m = make({ sessionId: 'gone-session-1234' });
  assert.equal(await m.turn('hi'), 'echo: hi');
  assert.ok(m.events.some((e) => e.type === 'notice' && /could not reopen/.test(e.text)));
  assert.equal(m.b.sessionId, 'fake-gem-1');
  m.b.stop();
});

t('Stop cancels a running turn and drops queued messages', async () => {
  const { b, events } = make();
  b.send('WAIT');
  b.send('queued one');
  await sleep(400);
  assert.equal(b.busy, true);
  await b.interrupt();
  const end = Date.now() + 5000;
  while (b.busy && Date.now() < end) await sleep(10);
  assert.equal(b.busy, false);
  assert.equal(events.find((e) => e.type === 'result').subtype, 'cancelled');
  assert.ok(!events.some((e) => e.type === 'assistant' && /queued one/.test(JSON.stringify(e))));
  b.stop();
});

t('sign-in status and resumable check read the Gemini home folder', async () => {
  const home = path.join(root, 'home2');
  const b = new GeminiBackend({ id: 'gemini', configDir: home, cwd: downloads, onEvent: () => {} });
  assert.equal((await b.authStatus()).loggedIn, false);
  fs.mkdirSync(path.join(home, '.gemini', 'tmp', 'proj', 'chats'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), '{}');
  fs.writeFileSync(path.join(home, '.gemini', 'google_accounts.json'), '{"active":"me@gmail.com"}');
  assert.deepEqual(await b.authStatus(), { loggedIn: true, email: 'me@gmail.com', authMethod: 'google' });
  const sid = '1234abcd-0000-1111-2222-333344445555';
  assert.equal(b.canResume(sid), false);
  fs.writeFileSync(path.join(home, '.gemini', 'tmp', 'proj', 'chats', 'session-2026-12-14T10-00-1234abcd.json'), JSON.stringify({ sessionId: sid }));
  assert.equal(b.canResume(sid), true);
  assert.equal(b.canResume('..\\..\\x'), false);
  b.prepareHome = GeminiBackend.prototype.prepareHome;
  b.appendPrompt = 'You are the HELPER';
  b.prepareHome();
  assert.equal(fs.readFileSync(path.join(home, '.gemini', 'GEMINI.md'), 'utf8'), 'You are the HELPER');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'settings.json'), 'utf8')).security.auth.selectedType, 'oauth-personal');
});

t('no saved Google login: the real engine is NOT started (no surprise browser login), panel says Sign in', async () => {
  const events = [];
  const b = new GeminiBackend({ id: 'gemini', configDir: path.join(root, 'empty-home'), cwd: downloads, onEvent: (e) => events.push(e) });
  const t0 = Date.now();
  await assert.rejects(b.start(), /auth/);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(b.proc, null);
  assert.ok(events.some((e) => e.type === 'error' && /not signed in.*Sign in/.test(e.text)));
});

t('start-up that never answers gives up with a clear message', async () => {
  const events = [];
  const b = new GeminiBackend({ id: 'gemini', configDir: path.join(root, 'h3'), cwd: downloads, onEvent: (e) => events.push(e), startTimeout: 300,
    agentCommand: [process.execPath, '-e', 'setInterval(()=>{},1000)'] });
  await assert.rejects(b.start(), /did not answer/);
  assert.equal(b.proc, null);
  assert.ok(events.some((e) => e.type === 'error' && /did not answer/.test(e.text)));
});

t('Sign in: no console window; asks the engine to log in with Google, shows the link, then reports signed in', async () => {
  const home = path.join(root, 'login-home');
  const events = [];
  process.env.FAKE_HOME = home;
  const b = new GeminiBackend({ id: 'gemini', configDir: home, cwd: downloads, onEvent: (e) => events.push(e), loginCommand: [process.execPath, AGENT] });
  const st = await b.openLoginWindow();
  delete process.env.FAKE_HOME;
  assert.equal(st.loggedIn, true);
  assert.match(events.find((e) => e.type === 'login-link').url, /^https:\/\/accounts\.google\.com\/o\/oauth2\//);
  assert.ok(events.some((e) => e.type === 'notice' && /Opening Google sign-in in your browser/.test(e.text)));
  assert.ok(events.some((e) => e.type === 'notice' && /Gemini signed in as me@gmail\.com/.test(e.text)));
  assert.equal(b.loginProc, null, 'the sign-in engine is closed afterwards');
});

// ---- Antigravity (agy) mode: the request shapes the real agy 1.5.30 sends ----
t('agy: role instructions ride on the first message only (and again after a role swap)', async () => {
  const { b, turn } = make({ engine: 'agy' });
  const first = await turn('hello');
  assert.match(first, /\[Ensemble role instructions[^\]]*\]\nROLE\n\[End of role instructions\]\n\nhello$/);
  assert.equal(await turn('second'), 'echo: second');
  b.restart('ROLE2');
  assert.match(await turn('third'), /ROLE2[\s\S]*third$/);
  b.stop();
});

t('agy: writes — Research allowed, elsewhere denied with a note; the policy sees the real path + content', async () => {
  const { b, turn, events } = make({ engine: 'agy' });
  await turn('warm-up');
  const ok = path.join(research, 'agy.md');
  assert.equal(await turn('AGYWRITE ' + ok), 'AGYWRITE allowed');
  assert.equal(fs.readFileSync(ok, 'utf8'), 'hello');
  const bad = path.join(downloads, 'agy-bad.md');
  assert.equal(await turn('AGYWRITE ' + bad), 'AGYWRITE denied');
  assert.ok(!fs.existsSync(bad));
  assert.ok(events.some((e) => e.type === 'notice' && /Refused for Gemini: Helper may only write/.test(e.text)));
  b.stop();
});

t('agy: reads outside Downloads (asked by agy) are refused; login folders too', async () => {
  const { b, turn } = make({ engine: 'agy' });
  await turn('warm-up');
  assert.equal(await turn('AGYREAD ' + path.join(root, 'outside.txt')), 'AGYREAD denied');
  assert.equal(await turn('AGYREAD ' + path.join(os.homedir(), '.tandem', 'profiles', 'max', '.credentials.json')), 'AGYREAD denied');
  assert.equal(await turn('AGYREAD ' + path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json')), 'AGYREAD denied');
  b.stop();
});

t('agy: shell uses the exact command line: read-only runs, delete asks (Deny)', async () => {
  const { b, turn, cards } = make({ engine: 'agy', answers: [{ allow: false, note: 'no' }] });
  await turn('warm-up');
  assert.equal(await turn(`AGYSHELL Get-ChildItem "${downloads}" | Select-Object -First 2`), 'AGYSHELL allowed');
  assert.equal(cards.length, 0);
  assert.equal(await turn(`AGYSHELL Remove-Item "${path.join(downloads, 'hello.txt')}"`), 'AGYSHELL denied');
  assert.equal(cards.length, 1);
  b.stop();
});

t('agy: relay tool call (named mcp_ensemble_send_to_partner) runs without a card', async () => {
  const { b, turn, cards } = make({ engine: 'agy' });
  await turn('warm-up');
  assert.equal(await turn('AGYRELAY hi lead'), 'AGYRELAY allowed');
  assert.equal(cards.length, 0);
  b.stop();
});

t('agy: MCP tools asked as "MCP Tool <name>" (execute): relay runs without a card, unknown tools ask', async () => {
  const { b, turn, cards } = make({ engine: 'agy', answers: [{ allow: false, note: 'no' }] });
  await turn('warm-up');
  assert.equal(await turn('AGYMCP send_to_partner'), 'AGYMCP allowed');
  assert.equal(await turn('AGYMCP ask_user'), 'AGYMCP allowed');
  assert.equal(await turn('AGYMCP flow_look'), 'AGYMCP allowed');
  assert.equal(await turn('AGYMCP flow_click'), 'AGYMCP allowed', 'Flow tools gate credits themselves');
  assert.equal(cards.length, 0);
  assert.equal(await turn('AGYMCP delete_everything'), 'AGYMCP denied');
  assert.equal(cards.length, 1, 'an unknown MCP tool is not treated as the relay');
  b.stop();
});

t('agy: a refusal that ends the turn gets one automatic follow-up with the reason',async () => {
  const { b, events } = make({ engine: 'agy' });
  const results = () => events.filter((e) => e.type === 'result').length;
  const waitResults = async (n) => { const end = Date.now() + 8000; while (results() < n) { if (Date.now() > end) throw new Error('timeout'); await sleep(10); } await sleep(50); };
  b.send('warm-up'); await waitResults(1);
  b.send('AGYSTOP ' + path.join(downloads, 'agy-stop.md'));
  await waitResults(3); // the cancelled turn + the follow-up
  const last = events.filter((e) => e.type === 'assistant').flatMap((e) => e.blocks).filter((x) => x.type === 'text').pop().text;
  assert.match(last, /Note from Ensemble: your earlier action "File .*agy-stop\.md" was refused: Helper may only write/);
  assert.match(last, /Continue your task without it/);
  assert.ok(events.some((e) => e.type === 'notice' && /asked it to carry on/.test(e.text)));
  assert.equal(b.busy, false);
  await sleep(300);
  assert.equal(results(), 3, 'only one follow-up');
  assert.ok(!fs.existsSync(path.join(downloads, 'agy-stop.md')));
  b.stop();
});

t('agy: resumable = a conversation file exists; paid credits forced off in its settings', async () => {
  const dir = path.join(root, 'agy');
  fs.mkdirSync(path.join(dir, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'conversations', '4c30c747-75b8-4c68-951e-83394cdad339.db'), '');
  const b = new GeminiBackend({ id: 'gemini', engine: 'agy', agyDir: dir, configDir: dir, cwd: downloads, onEvent: () => {} });
  assert.equal(b.canResume('4c30c747-75b8-4c68-951e-83394cdad339'), true);
  assert.equal(b.canResume('00000000-0000-0000-0000-000000000000'), false);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ useG1Credits: true, modelProvider: 'gemini', other: 1 }));
  agyNoPaidCredits(dir);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')), { useG1Credits: false, other: 1 });
});

let pass = 0;
for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log('ok -', name); }
  catch (e) { console.log('FAIL -', name, '\n   ', e.message); }
}
server.close();
await sleep(500); // stand-in engines are still exiting (their working folder is inside root)
try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
console.log(`\n${pass}/${tests.length} passed`);
process.exit(pass === tests.length ? 0 : 1);

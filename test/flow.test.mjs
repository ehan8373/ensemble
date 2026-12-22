// Flow window controller against a stand-in Flow page, in real (headless) Chrome. No Google, no credits.
// Run: node test/flow.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlowBrowser, flowTools, findChrome, CREDIT_RE } from '../src/flow.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-flow-'));
const downloads = path.join(root, 'Downloads');
const research = path.join(downloads, 'Research');
fs.mkdirSync(research, { recursive: true });
fs.writeFileSync(path.join(downloads, 'ref.png'), 'fake image');
fs.writeFileSync(path.join(root, 'outside.png'), 'x');

const PAGE = `<!doctype html><title>Flow (stand-in)</title><body>
<textarea id="p" aria-label="Prompt" placeholder="Describe your video"></textarea>
<button id="set" onclick="log('settings')">Settings</button>
<button id="go" aria-label="Create" onclick="log('CREATED:'+document.getElementById('p').value)">➜</button>
<button id="icon" onclick="log('ICON')"><svg width="16" height="16"></svg></button>
<button id="add" onclick="document.getElementById('f').click()">Add image</button>
<input id="f" type="file" style="display:none" onchange="log('UPLOADED:'+this.files[0].name)">
<a id="dl" href="/clip.mp4" download="clip.mp4">Download</a>
<a id="other" href="https://example.com/">Elsewhere</a>
<div id="ce" contenteditable="true" role="textbox" aria-label="What do you want to create?" style="min-height:20px;border:1px solid"></div>
<div role="group" aria-label="LIT_front_reel.png" onclick="log('TILE')"><img width="120" height="80" alt="tile" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></div>
<button aria-label="Delete project" onclick="log('DELETED')">🗑</button>
<pre id="out"></pre>
<script>function log(t){document.getElementById('out').textContent+=t+'\\n'}
document.getElementById('p').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();log('ENTER:'+e.target.value)}});</script>`;
const server = http.createServer((req, res) => {
  if (req.url === '/clip.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Disposition': 'attachment; filename="clip.mp4"' }); return res.end('MP4DATA'); }
  res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(PAGE);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/flow`;

const cards = []; let answer = { allow: false, note: 'no' };
const askUser = async (panel, req) => { cards.push({ panel, req }); return answer; };
// Stand-in policy: reads only in Downloads, writes only in Research.
const check = async (panel, tool, input) => {
  const inside = (dir) => !path.relative(dir, input.file_path).startsWith('..');
  if (tool === 'Read') return inside(downloads) ? { behavior: 'allow' } : { behavior: 'deny', message: 'outside Downloads' };
  return inside(research) ? { behavior: 'allow' } : { behavior: 'deny', message: 'helper may only write in Research' };
};
let askCredits = true; // the "Ask before Flow generations" switch (default off in the app; on for the card tests)
const flow = new FlowBrowser({ chrome: findChrome(), profileDir: path.join(root, 'profile'), downloads, askUser, check, askCredits: () => askCredits, startUrl: url, hosts: ['127.0.0.1'], headless: true });
const tools = Object.fromEntries(flowTools(flow, 'gemini').map((t) => [t.name, t]));
const out = () => flow.evalPage(`document.getElementById('out').textContent`);
const num = (look, re) => { const m = look.text.split('\n').find((l) => re.test(l)); assert.ok(m, 'element not listed: ' + re); return +/^\[(\d+)\]/.exec(m)[1]; };

const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t('credit words: real Flow labels (live 12-15: "Back button to go to previous page" wrongly asked)', async () => {
  for (const l of ['Start generation', 'Create', 'Go', 'Extend', 'Upscale', 'arrow_forward']) assert.ok(CREDIT_RE.test(l), 'should ask: ' + l);
  for (const l of ['Back button to go to previous page', 'Show asset info', 'Settings trigger', 'Go back', 'Download']) assert.ok(!CREDIT_RE.test(l), 'should not ask: ' + l);
});

t('opens Chrome on the Flow page; flow_look gives a screenshot and numbered elements', async () => {
  const look = await tools.flow_look.call({});
  assert.ok(look.image && look.image.length > 1000, 'screenshot');
  assert.match(look.text, /Flow \(stand-in\)/);
  assert.match(look.text, /\] textarea: Prompt/);
  assert.match(look.text, /\] button: Create/);
  assert.match(look.text, /\] button: \(no label\)/);
  assert.doesNotMatch(look.text, /input:file/, 'hidden file input not listed');
});

t('a screenshot that never comes back does not hang flow_look or the queue (minimized window, 12-14)', async () => {
  const realPage = flow.page.bind(flow), realT = flow.shotTimeoutMs;
  flow.page = (m, p) => (m === 'Page.captureScreenshot' ? new Promise(() => {}) : realPage(m, p));
  flow.shotTimeoutMs = 500;
  try {
    const t0 = Date.now();
    const look = await tools.flow_look.call({});
    assert.ok(Date.now() - t0 < 5000, 'gave up in time');
    assert.ok(!look.image, 'no image');
    assert.match(look.text, /NO SCREENSHOT/);
    assert.match(look.text, /\] button: Create/, 'element list still there');
  } finally { flow.page = realPage; flow.shotTimeoutMs = realT; }
  const again = await tools.flow_look.call({});
  assert.ok(again.image && again.image.length > 1000, 'next look works');
});

t('ordinary click runs without a card', async () => {
  const look = await tools.flow_look.call({});
  assert.match(await tools.flow_click.call({ n: num(look, /: Settings$/) }), /Clicked/);
  assert.match(await out(), /settings/);
  assert.equal(cards.length, 0);
});

t('Create asks first and shows the prompt; Deny does not click, Allow does', async () => {
  let look = await tools.flow_look.call({});
  await tools.flow_type.call({ n: num(look, /textarea: Prompt/), text: 'a red kite over hills' });
  look = await tools.flow_look.call({});
  const go = num(look, /button: Create/);
  assert.match(await tools.flow_click.call({ n: go }), /did not allow/);
  assert.equal(cards.length, 1);
  assert.match(cards[0].req.input.prompt, /a red kite over hills/);
  assert.equal(cards[0].panel, 'gemini');
  assert.doesNotMatch(await out(), /CREATED/);
  answer = { allow: true };
  assert.match(await tools.flow_click.call({ n: go }), /Clicked/);
  assert.match(await out(), /CREATED:a red kite over hills/);
  answer = { allow: false, note: 'no' };
});

t('a button with no label counts as possibly spending credits (asks)', async () => {
  const look = await tools.flow_look.call({});
  const n0 = cards.length;
  assert.match(await tools.flow_click.call({ n: num(look, /button: \(no label\)/) }), /did not allow/);
  assert.equal(cards.length, n0 + 1);
  assert.doesNotMatch(await out(), /ICON/);
});

t('switch off (the default): Create and Enter run with no card; Delete still asks', async () => {
  askCredits = false;
  try {
    let look = await tools.flow_look.call({});
    const n0 = cards.length;
    await tools.flow_type.call({ n: num(look, /textarea: Prompt/), text: 'free run', clear: true });
    look = await tools.flow_look.call({});
    assert.match(await tools.flow_click.call({ n: num(look, /button: Create/) }), /Clicked/);
    assert.match(await out(), /CREATED:free run/);
    assert.match(await tools.flow_type.call({ text: '', enter: true }), /pressed Enter/);
    assert.equal(cards.length, n0, 'no card for generations');
    look = await tools.flow_look.call({});
    assert.match(await tools.flow_click.call({ n: num(look, /: Delete project$/) }), /deletes something/);
    assert.equal(cards.length, n0 + 1, 'delete still asks');
    assert.doesNotMatch(await out(), /DELETED/);
  } finally { askCredits = true; }
});

t('Flow layout seen live: result tiles listed + clickable; clicking into "What do you want to create?" does not ask; Delete always asks', async () => {
  const look = await tools.flow_look.call({});
  assert.match(look.text, /\] tile:image: LIT_front_reel\.png/);
  const n0 = cards.length;
  assert.match(await tools.flow_click.call({ n: num(look, /: LIT_front_reel\.png$/) }), /Clicked/);
  assert.match(await out(), /TILE/);
  assert.match(await tools.flow_click.call({ n: num(look, /textbox: What do you want to create\?/) }), /Clicked/);
  assert.equal(cards.length, n0, 'no card for a tile or a text box');
  assert.match(await tools.flow_click.call({ n: num(look, /: Delete project$/) }), /deletes something/);
  assert.equal(cards.length, n0 + 1);
  assert.equal(cards.at(-1).req.input.destroy, true);
  assert.doesNotMatch(await out(), /DELETED/);
});

t('Enter in the prompt box asks first; Deny leaves the text typed but not submitted', async () => {
  const look = await tools.flow_look.call({});
  const n0 = cards.length;
  assert.match(await tools.flow_type.call({ n: num(look, /textarea: Prompt/), text: 'x', clear: true, enter: true }), /Enter was not pressed/);
  assert.equal(cards.length, n0 + 1);
  assert.doesNotMatch(await out(), /ENTER:/);
  assert.equal(await flow.evalPage(`document.getElementById('p').value`), 'x', 'clear=true emptied the box first');
});

t('upload: from Downloads through the file chooser; outside Downloads refused', async () => {
  const look = await tools.flow_look.call({});
  const add = num(look, /: Add image$/);
  assert.match(await tools.flow_upload.call({ n: add, file: path.join(root, 'outside.png') }), /Refused/);
  assert.match(await tools.flow_upload.call({ n: add, file: path.join(downloads, 'ref.png') }), /Uploaded ref\.png/);
  assert.match(await out(), /UPLOADED:ref\.png/);
});

t('download: into an allowed folder, never overwriting; a folder the panel may not write is refused', async () => {
  const look = await tools.flow_look.call({});
  const dl = num(look, /: Download$/);
  assert.match(await tools.flow_download.call({ n: dl, folder: downloads }), /Refused/);
  fs.writeFileSync(path.join(research, 'clip.mp4'), 'OLD');
  const r = await tools.flow_download.call({ n: dl, folder: research });
  assert.match(r, /Saved .*clip \(2\)\.mp4/);
  assert.equal(fs.readFileSync(path.join(research, 'clip.mp4'), 'utf8'), 'OLD', 'existing file untouched');
  assert.equal(fs.readFileSync(path.join(research, 'clip (2).mp4'), 'utf8'), 'MP4DATA');
});

t('flow_open only opens Flow addresses; actions refuse when the window left Flow', async () => {
  assert.match(await tools.flow_open.call({ url: 'https://example.com/' }), /Refused/);
  await flow.page('Page.navigate', { url: 'data:text/html,<p>elsewhere</p>' });
  await new Promise((r) => setTimeout(r, 500));
  await assert.rejects(tools.flow_look.call({}), /not Flow/);
  assert.match(await tools.flow_open.call({ url }), /Opened/);
  assert.match((await tools.flow_look.call({})).text, /stand-in/);
});

t('flow_wait finds text on the page', async () => {
  await flow.evalPage(`setTimeout(()=>log('Render done'),700)`);
  assert.match(await tools.flow_wait.call({ seconds: 5, text: 'render done' }), /is on the page/);
});

t('reconnects to the same Chrome (by its DevTools port file) instead of starting another', async () => {
  const pid = flow.proc.pid;
  flow.disconnect();
  const f2 = new FlowBrowser({ chrome: findChrome(), profileDir: path.join(root, 'profile'), downloads, askUser, check, startUrl: url, hosts: ['127.0.0.1'], headless: true });
  assert.equal((await f2.open()).connected, true);
  assert.equal(f2.proc, null, 'no second Chrome started');
  assert.match((await f2.look()).text, /stand-in/);
  f2.disconnect();
  flow.proc = { pid, kill: () => process.kill(pid) };
});

let pass = 0;
if (!findChrome()) { console.log('SKIP - Google Chrome not installed'); process.exit(0); }
for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log('ok -', name); }
  catch (e) { console.log('FAIL -', name, '\n   ', e.message); }
}
flow.kill();
server.close();
await new Promise((r) => setTimeout(r, 800));
try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
console.log(`\n${pass}/${tests.length} passed`);
process.exit(pass === tests.length ? 0 : 1);

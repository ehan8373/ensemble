// 📱 Phone server (12-15): secret link, home network only, allow-listed actions, pictures only from Downloads.
// Run: node test/phone.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startPhoneServer, isPrivateAddress, phoneConfig, gate, tailscaleSelf } from '../src/phone.mjs';

const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-phone-'));
const downloads = path.join(root, 'Downloads');
fs.mkdirSync(path.join(downloads, 'Research'), { recursive: true });
fs.writeFileSync(path.join(downloads, 'Research', 'still.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
fs.writeFileSync(path.join(downloads, 'notes.txt'), 'secret notes');
fs.writeFileSync(path.join(root, 'outside.png'), 'x');
const page = path.join(root, 'phone.html');
fs.writeFileSync(page, '<!doctype html><title>Ensemble phone</title>');

const acts = [];
let allowAddr = true, serveMode = {};
const manifest = path.join(root, 'manifest.webmanifest'); fs.writeFileSync(manifest, '{"name":"Ensemble"}');
const libPage = path.join(downloads, 'Research', 'page.html'); fs.writeFileSync(libPage, '<!doctype html><title>Trend library</title>');
const TOKEN = 'T'.repeat(10) + 'abcdefghijklmnopqrstuvwxyz0123';
const server = await startPhoneServer({ token: TOKEN, port: 0, host: '127.0.0.1', page, imageRoot: downloads,
  getState: (since) => ({ key: 'k1', same: since === 'k1', entries: [] }), act: async (a) => { acts.push(a); return { ok: true, got: a.action }; },
  allow: (addr) => allowAddr && isPrivateAddress(addr), serve: () => serveMode, assets: { 'manifest.webmanifest': manifest }, library: () => libPage });
const base = `http://127.0.0.1:${server.address().port}`;
const get = (p) => fetch(base + p);
const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

t('home-network addresses allowed, internet addresses refused', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:192.168.1.20', '192.168.0.5', '10.0.0.8', '172.16.4.1', '172.31.255.1', '100.101.102.103', 'fd7a:115c:a1e0::1']) assert.ok(isPrivateAddress(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '203.0.113.9', '::ffff:1.2.3.4', '2001:db8::1', '']) assert.ok(!isPrivateAddress(a), a);
});

t('the page needs the secret link; a wrong or missing token is a plain 404', async () => {
  const ok = await get(`/${TOKEN}/`);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /Ensemble phone/);
  assert.match(ok.headers.get('content-security-policy') || '', /default-src 'self'/);
  for (const p of ['/', '/state', `/${TOKEN.slice(0, -1)}x/`, `/${TOKEN}x/`, '/wrong/state']) assert.equal((await get(p)).status, 404, p);
  assert.equal((await post('/wrong/act', { action: 'stop' })).status, 404);
  assert.equal(acts.length, 0, 'nothing acted on without the token');
});

t('state passes the "since" key through (unchanged = tiny answer)', async () => {
  assert.deepEqual(await (await get(`/${TOKEN}/state`)).json(), { key: 'k1', same: false, entries: [] });
  assert.equal((await (await get(`/${TOKEN}/state?since=k1`)).json()).same, true);
});

t('actions go to the app\'s act(); bad JSON and huge bodies are refused', async () => {
  assert.deepEqual(await (await post(`/${TOKEN}/act`, { action: 'task', text: 'new product today' })).json(), { ok: true, got: 'task' });
  assert.equal(acts.at(-1).text, 'new product today');
  assert.equal((await post(`/${TOKEN}/act`, '{not json')).status, 400);
  assert.equal((await post(`/${TOKEN}/act`, JSON.stringify({ action: 'send', text: 'x'.repeat(70000) }))).status, 413);
  assert.equal((await get(`/${TOKEN}/act`)).status, 404, 'GET cannot act');
});

t('pictures: only image files inside Downloads', async () => {
  const img = (p) => get(`/${TOKEN}/img?p=${encodeURIComponent(p)}`);
  const ok = await img(path.join(downloads, 'Research', 'still.png'));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'image/png');
  assert.equal((await img(path.join(downloads, 'notes.txt'))).status, 404, 'not an image');
  assert.equal((await img(path.join(root, 'outside.png'))).status, 404, 'outside Downloads');
  assert.equal((await img(path.join(downloads, '..', 'outside.png'))).status, 404, '.. trick');
  assert.equal((await img(path.join(downloads, 'Research', 'missing.png'))).status, 404);
});

t('a request from outside the home network is refused before anything else', async () => {
  allowAddr = false;
  try {
    assert.equal((await get(`/${TOKEN}/`)).status, 403);
    assert.equal((await post(`/${TOKEN}/act`, { action: 'stop' })).status, 403);
  } finally { allowAddr = true; }
  assert.ok(!acts.some((a) => a.action === 'stop'));
});

t('config: a long random token is made once and kept; port defaults to 8787', () => {
  const f = path.join(root, 'cfg', 'phone.json');
  const a = phoneConfig(f);
  assert.match(a.token, /^[A-Za-z0-9_-]{32,}$/);
  assert.equal(a.port, 8787);
  assert.equal(phoneConfig(f).token, a.token, 'same token next start');
  fs.writeFileSync(f, JSON.stringify({ token: 'short', port: 80 }));
  const b = phoneConfig(f);
  assert.notEqual(b.token, 'short', 'weak token replaced');
  assert.equal(b.port, 8787, 'bad port replaced');
});

// --- away from home: Tailscale Serve (12-16) ---
const SV = { on: true };
const viaServe = (extra = {}) => ({ 'tailscale-user-login': 'me@gmail.com', 'tailscale-user-name': 'Me', 'x-forwarded-for': '100.101.1.2', ...extra });
t('Serve: a request through Serve (127.0.0.1 + Tailscale identity) is let in', () => {
  const g = gate('127.0.0.1', viaServe(), SV);
  assert.equal(g.ok, true); assert.equal(g.via, 'serve'); assert.equal(g.login, 'me@gmail.com');
  assert.equal(gate('::ffff:127.0.0.1', viaServe({ 'x-forwarded-for': 'fd7a:115c:a1e0::5' }), SV).ok, true, 'IPv6 tailnet address');
});
t('Serve on: a plain request from 127.0.0.1 without the Serve identity is refused', () => {
  assert.deepEqual(gate('127.0.0.1', {}, SV), { ok: false, why: 'no-serve-identity' });
  assert.equal(gate('::1', { 'tailscale-user-login': '  ' }, SV).ok, false, 'blank login');
});
t('Funnel (public internet) is always refused, Serve on or off', () => {
  assert.equal(gate('127.0.0.1', viaServe({ 'tailscale-funnel-request': '?1' }), SV).why, 'funnel');
  assert.equal(gate('127.0.0.1', { 'tailscale-funnel-request': '?1' }, {}).why, 'funnel');
  assert.equal(gate('192.168.1.5', { 'tailscale-funnel-request': '?1' }, {}).why, 'funnel');
  assert.equal(gate('127.0.0.1', viaServe({ 'x-forwarded-for': '8.8.8.8' }), SV).why, 'not-tailnet', 'forwarded from outside the tailnet');
});
t('Serve: limited to the PC owner\'s Tailscale account when one is set', () => {
  assert.equal(gate('127.0.0.1', viaServe(), { on: true, login: 'ME@gmail.com' }).ok, true, 'case does not matter');
  assert.equal(gate('127.0.0.1', viaServe({ 'tailscale-user-login': 'friend@gmail.com' }), { on: true, login: 'me@gmail.com' }).why, 'other-account');
});
t('Serve only: Wi-Fi requests are refused; Serve off keeps the old home-network rules', () => {
  assert.equal(gate('192.168.1.37', {}, { on: true, only: true }).why, 'serve-only');
  assert.equal(gate('100.100.1.1', {}, { on: true, only: true }).ok, false);
  for (const a of ['127.0.0.1', '192.168.1.37', '10.0.0.4', '100.101.102.103']) assert.equal(gate(a, {}, {}).ok, true, a);
  assert.equal(gate('8.8.8.8', {}, {}).why, 'not-private');
  assert.equal(gate('192.168.1.37', {}, { on: true }).ok, true, 'Serve on, not "only": Wi-Fi still works');
});
t('Serve over HTTP: identity let in, plain local and Funnel refused, secret still needed', async () => {
  serveMode = { on: true };
  try {
    const h = { 'tailscale-user-login': 'me@gmail.com', 'x-forwarded-for': '100.101.1.2' };
    assert.equal((await fetch(`${base}/${TOKEN}/state`, { headers: h })).status, 200);
    assert.equal((await fetch(`${base}/${TOKEN}/state`)).status, 403, 'plain 127.0.0.1');
    assert.equal((await fetch(`${base}/${TOKEN}/state`, { headers: { ...h, 'tailscale-funnel-request': '?1' } })).status, 403, 'funnel');
    assert.equal((await fetch(`${base}/wrong/state`, { headers: h })).status, 404, 'secret link is the second lock');
  } finally { serveMode = {}; }
});
t('tailscale status --json: tailnet name, login, HTTPS and peers read', () => {
  const j = { BackendState: 'Running', Self: { UserID: 7, DNSName: 'my-pc.tail1234.ts.net.' }, User: { 7: { LoginName: 'me@gmail.com' } }, CertDomains: ['my-pc.tail1234.ts.net'], Peer: { a: {}, b: {} } };
  assert.deepEqual(tailscaleSelf(JSON.stringify(j)), { running: true, dns: 'my-pc.tail1234.ts.net', login: 'me@gmail.com', https: true, peers: 2 });
  assert.equal(tailscaleSelf('not json'), null);
  assert.equal(tailscaleSelf({ BackendState: 'NeedsLogin', Self: {} }).https, false);
});
t('PWA files and the trend library page are served read-only behind the secret', async () => {
  const m = await get(`/${TOKEN}/manifest.webmanifest`);
  assert.equal(m.status, 200); assert.match(m.headers.get('content-type'), /manifest\+json/);
  assert.equal((await get(`/wrong/manifest.webmanifest`)).status, 404);
  assert.equal((await get(`/${TOKEN}/../phone.json`)).status, 404, 'only listed files');
  const lib = await get(`/${TOKEN}/library`);
  assert.equal(lib.status, 200); assert.match(lib.headers.get('content-security-policy'), /connect-src 'none'/);
  assert.equal((await post(`/${TOKEN}/library`, {})).status, 404, 'no writing');
});

t('📎 upload: behind the secret and the Tailscale check, size-capped, handed to Ensemble to save', async () => {
  const got = [];
  const us = await startPhoneServer({ token: TOKEN, port: 0, host: '127.0.0.1', page, imageRoot: downloads, getState: () => ({}), act: async () => ({ ok: true }),
    allow: () => true, serve: () => serveMode, uploadMax: 1000, upload: async (name, buf) => { got.push([name, buf.length]); return { ok: true, path: 'X:\\_attachments\\' + name }; } });
  const ub = `http://127.0.0.1:${us.address().port}`;
  const up = (tok, name, body, headers = {}) => fetch(`${ub}/${tok}/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body, headers });
  try {
    const r = await up(TOKEN, 'a photo.jpg', Buffer.alloc(1000, 7));
    assert.equal(r.status, 200); assert.equal((await r.json()).ok, true);
    assert.deepEqual(got, [['a photo.jpg', 1000]], 'name and bytes passed through');
    assert.equal((await up('wrong', 'x.jpg', Buffer.alloc(10))).status, 404, 'wrong secret');
    assert.equal((await up(TOKEN, 'big.jpg', Buffer.alloc(1001))).status, 413, 'over the cap');
    serveMode = { on: true };
    assert.equal((await up(TOKEN, 'x.jpg', Buffer.alloc(10))).status, 403, 'Serve on, no Tailscale header');
    assert.equal((await up(TOKEN, 'x.jpg', Buffer.alloc(10), { 'tailscale-user-login': 'me@gmail.com', 'x-forwarded-for': '100.101.1.2' })).status, 200, 'via Serve');
    assert.equal(got.length, 2, 'refused uploads never reached the save');
  } finally { serveMode = {}; us.close(); }
});

let pass = 0;
for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log('ok - ' + name); } catch (e) { console.log('FAIL - ' + name + '\n   ' + e.message); }
}
server.close();
console.log(`\n${pass}/${tests.length} passed`);
process.exit(pass === tests.length ? 0 : 1);

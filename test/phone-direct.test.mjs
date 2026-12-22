// The direct phone entrance (12-22): what a stranger gets, pairing, unlocking, sessions, files, alerts.
// Run: node test/phone-direct.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startPhoneServer } from '../src/phone.mjs';
import { createDoor, pushUrlOk, filePlace, listFiles, PAIR_MS, CHALLENGE_MS, SESSION_MS } from '../src/phone-direct.mjs';
import { qrMatrix, qrSvg } from '../src/qr.mjs';

const tests = []; const t = (n, f) => tests.push([n, f]);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-door-')), dl = path.join(root, 'Downloads');
const put = (p, s = 'x') => { fs.mkdirSync(path.dirname(path.join(dl, p)), { recursive: true }); fs.writeFileSync(path.join(dl, p), s); };
put('Reels/final cut.mp4', '0123456789'); put('Reels/notes.txt', 'hi'); put('Reels/run.ps1'); put('Reels/page.html'); put('Reels/config.json'); put('.env.txt', 'KEY'); put('.tandem/a.txt'); put('Ensemble/README.md');
put('my tokens.txt'); put('client_secret.txt'); put('still.png', 'PNG'); fs.writeFileSync(path.join(root, 'outside.txt'), 'outside');
let linked = false; try { fs.symlinkSync(root, path.join(dl, 'link'), 'junction'); linked = true; } catch {}
const page = path.join(root, 'phone.html'), lockPage = path.join(root, 'lock.html');
fs.writeFileSync(page, 'THE APP'); fs.writeFileSync(lockPage, 'LOCK PAGE');

let clock = Date.now(), port = 0; const acts = [], pushes = []; let pushStatus = 201;
const origin = () => `http://localhost:${port}`, file = path.join(root, 'phones.json');
const door = createDoor({ file, origin, lockPage, note: () => ({ title: 'T', body: 'B' }), now: () => clock, fetch: async (u, o) => { pushes.push([u, o]); return { status: pushStatus }; } });
const server = await startPhoneServer({ port: 0, host: '127.0.0.1', page, imageRoot: dl, door, getState: () => ({ key: 'k' }), act: async (a) => { acts.push(a); return { ok: true }; }, upload: async () => ({ ok: true }), assets: {} });
port = server.address().port;
const call = (method, p, { body, cookie, headers = {} } = {}) => new Promise((done, bad) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `localhost:${port}`, ...(method === 'POST' ? { Origin: origin() } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers } }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const s = Buffer.concat(c).toString(); let j = null; try { j = JSON.parse(s); } catch {} done({ status: res.statusCode, text: s, json: j, headers: res.headers }); }); });
  r.on('error', bad); r.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
});
const sha = (b) => crypto.createHash('sha256').update(b).digest(), e64 = (b) => Buffer.from(b).toString('base64url');
function fakePhone() { // what a phone's screen lock does
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }), id = crypto.randomBytes(32); let n = 0;
  const auth = (flags, extra = Buffer.alloc(0), rp = 'localhost') => { const c = Buffer.alloc(4); c.writeUInt32BE(++n); return Buffer.concat([sha(rp), Buffer.from([flags]), c, extra]); };
  const client = (type, challenge, o = origin()) => Buffer.from(JSON.stringify({ type, challenge, origin: o, crossOrigin: false }));
  return { id: e64(id), setCount: (x) => { n = x; },
    create: (challenge, code, x = {}) => ({ code, id: e64(id), key: e64(publicKey.export({ format: 'der', type: 'spki' })), client: e64(client('webauthn.create', challenge, x.origin)), auth: e64(auth(x.flags ?? 0x45, Buffer.concat([Buffer.alloc(16), Buffer.from([0, 32]), id, Buffer.alloc(77)]), x.rp)) }),
    get: (challenge, x = {}) => { const a = auth(x.flags ?? 5, undefined, x.rp), c = client(x.type || 'webauthn.get', challenge, x.origin); return { id: e64(id), client: e64(c), auth: e64(a), sig: e64(crypto.sign('sha256', Buffer.concat([a, sha(c)]), x.key || privateKey)) }; } };
}
const chal = async () => { clock += 61e3 / 30; return (await call('POST', '/door/challenge', { body: {} })).json.challenge; };
const codeNow = () => door.newPair().url.split('#pair=')[1];
const phone = fakePhone(); let cookie = '';

t('A stranger gets the lock page and nothing else', async () => {
  assert.equal((await call('GET', '/')).text, 'LOCK PAGE');
  for (const p of ['/state', '/files', '/file?p=still.png', '/img?p=x.png', '/library', '/flowshot', '/note', '/xyz', '//state', '/%73tate']) assert.equal((await call('GET', p)).status, 401, p);
  for (const p of ['/act', '/upload?name=a', '/door/lock', '/door/push', '/door/push-key']) assert.equal((await call('POST', p, { body: { action: 'task', text: 'x' } })).status, 401, p);
  assert.equal(acts.length, 0);
});
t('Wrong host, foreign page or odd method is refused', async () => {
  assert.equal((await call('GET', '/', { headers: { Host: 'evil.example' } })).status, 421);
  assert.equal((await call('POST', '/door/challenge', { body: {}, headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('PUT', '/')).status, 405);
});
t('Pairing: needs the live code, a finger/PIN check, our own site and a fresh challenge', async () => {
  const no = async (b) => { const r = await call('POST', '/door/pair', { body: b }); assert.equal(r.status, 403); assert.ok(!r.headers['set-cookie']); };
  await no(phone.create(await chal(), '')); await no(phone.create(await chal(), 'x'.repeat(22)));
  const code = codeNow();
  await no(phone.create(await chal(), 'x'.repeat(22)));
  await no(phone.create(await chal(), code, { flags: 0x41 })); await no(phone.create(await chal(), code, { origin: 'https://evil.example' })); await no(phone.create(await chal(), code, { rp: 'evil.example' }));
  await no(phone.create(e64(crypto.randomBytes(56)), code));
  const old = await chal(); clock += CHALLENGE_MS + 1; await no(phone.create(old, code));
  assert.equal(door.devices().length, 0);
});
t('Pairing: an old code is refused, a good one works once', async () => {
  const late = codeNow(); clock += PAIR_MS + 1; assert.equal((await call('POST', '/door/pair', { body: phone.create(await chal(), late) })).status, 403);
  const code = codeNow(), r = await call('POST', '/door/pair', { body: phone.create(await chal(), code), headers: { 'User-Agent': 'Mozilla (Linux; Android 14) Mobile' } });
  assert.equal(r.status, 200); const c = r.headers['set-cookie'][0]; assert.match(c, /HttpOnly; Secure; SameSite=Strict/); cookie = c.split(';')[0];
  assert.equal((await call('POST', '/door/pair', { body: fakePhone().create(await chal(), code) })).status, 403);
  assert.deepEqual(door.devices().map((d) => d.name), ['Android phone']);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(cookie.split('=')[1]), 'no session on disk');
});
t('The paired phone gets the app and may act; a foreign page still may not', async () => {
  assert.equal((await call('GET', '/', { cookie })).text, 'THE APP'); assert.equal((await call('GET', '/state', { cookie })).json.key, 'k'); assert.equal((await call('GET', '/note', { cookie })).json.title, 'T');
  assert.equal((await call('POST', '/act', { cookie, body: { action: 'stop' } })).status, 200); assert.equal(acts.length, 1);
  assert.equal((await call('POST', '/act', { cookie, body: { action: 'stop' }, headers: { Origin: 'https://evil.example' } })).status, 403); assert.equal(acts.length, 1);
  assert.equal((await call('GET', '/state', { cookie: cookie.slice(0, -2) + 'AA' })).status, 401);
});
t('Unlock: right key only, no replay, no copied key, no missing finger check', async () => {
  const go = async (b) => call('POST', '/door/login', { body: b });
  const good = phone.get(await chal()); const r = await go(good); assert.equal(r.status, 200); cookie = r.headers['set-cookie'][0].split(';')[0];
  assert.equal((await go(good)).status, 403, 'replay');
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  for (const x of [{ key: other }, { flags: 1 }, { origin: 'https://evil.example' }, { rp: 'evil.example' }, { type: 'webauthn.create' }]) assert.equal((await go(phone.get(await chal(), x))).status, 403, JSON.stringify(Object.keys(x)));
  assert.equal((await go(fakePhone().get(await chal()))).status, 403);
  phone.setCount(0); assert.equal((await go(phone.get(await chal()))).status, 403, 'counter went back'); phone.setCount(1000);
  assert.equal((await go('{bad')).status, 400); assert.equal((await go('x'.repeat(20000))).status, 400);
});
t('Files: videos and documents only; nothing private, nothing outside Downloads', async () => {
  const top = (await call('GET', '/files', { cookie })).json;
  assert.deepEqual(top.files.map((f) => f.name), ['still.png']); assert.ok(top.folders.some((f) => f.name === 'Reels')); assert.ok(!top.folders.some((f) => /ensemble|tandem/i.test(f.name)));
  assert.deepEqual(listFiles(dl, 'Reels').files.map((f) => f.name).sort(), ['final cut.mp4', 'notes.txt']);
  for (const p of ['../outside.txt', '..\\outside.txt', 'Reels/../../outside.txt', path.join(root, 'outside.txt'), 'Ensemble/README.md', '.env.txt', '.tandem/a.txt', 'my tokens.txt', 'client_secret.txt', 'Reels/run.ps1', 'Reels/page.html', 'Reels/config.json', 'Reels', 'still.png:x', ...(linked ? ['link/outside.txt'] : [])]) assert.equal((await call('GET', '/file?p=' + encodeURIComponent(p), { cookie })).status, 404, p);
  if (linked) assert.equal(filePlace(dl, 'link'), '');
});
t('Files: a video can be scrubbed (ranges) and saved', async () => {
  const p = '/file?p=' + encodeURIComponent('Reels/final cut.mp4'); const all = await call('GET', p, { cookie });
  assert.equal(all.text, '0123456789'); assert.equal(all.headers['content-type'], 'video/mp4');
  const r = await call('GET', p, { cookie, headers: { Range: 'bytes=2-4' } }); assert.equal(r.status, 206); assert.equal(r.text, '234'); assert.equal(r.headers['content-range'], 'bytes 2-4/10');
  assert.equal((await call('GET', p, { cookie, headers: { Range: 'bytes=-3' } })).text, '789'); assert.equal((await call('GET', p, { cookie, headers: { Range: 'bytes=99-' } })).status, 416);
  assert.match((await call('GET', p + '&save=1', { cookie })).headers['content-disposition'], /^attachment/);
});
t('Alerts: only real push services, empty body, signed; a dead one is dropped', async () => {
  for (const u of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.evil.example/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com:99/x', '']) assert.equal(pushUrlOk(u), false, u);
  assert.equal((await call('POST', '/door/push', { cookie, body: { endpoint: 'https://127.0.0.1/x' } })).status, 400);
  const k = (await call('POST', '/door/push-key', { cookie, body: {} })).json; assert.equal(Buffer.from(k.key, 'base64url').length, 65);
  assert.equal((await call('POST', '/door/push', { cookie, body: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' } })).json.on, true);
  await door.push(); const [u, o] = pushes.at(-1); assert.equal(u, 'https://fcm.googleapis.com/fcm/send/abc'); assert.equal(o.body, undefined);
  const [, jwt] = /vapid t=([^,]+), k=/.exec(o.headers.Authorization), [h, b, s] = jwt.split('.'), raw = Buffer.from(k.key, 'base64url');
  const pub = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: e64(raw.subarray(1, 33)), y: e64(raw.subarray(33)) } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${b}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'))); assert.equal(JSON.parse(Buffer.from(b, 'base64url')).aud, 'https://fcm.googleapis.com');
  pushStatus = 410; await door.push(); assert.equal(door.devices()[0].push, false);
});
t('The session ends after 12 hours, on Lock, and at once when the phone is removed', async () => {
  const again = async () => { const r = await call('POST', '/door/login', { body: phone.get(await chal()) }); return r.headers['set-cookie'][0].split(';')[0]; };
  assert.equal((await call('POST', '/door/lock', { cookie, body: {} })).status, 200); assert.equal((await call('GET', '/state', { cookie })).status, 401);
  cookie = await again(); clock += SESSION_MS + 1; assert.equal((await call('GET', '/state', { cookie })).status, 401);
  cookie = await again(); assert.equal((await call('GET', '/state', { cookie })).status, 200);
  door.remove(phone.id); assert.equal((await call('GET', '/state', { cookie })).status, 401); assert.equal((await call('POST', '/door/login', { body: phone.get(await chal()) })).status, 403);
});
t('Too many tries from one address are slowed down, others are not', async () => {
  let last; for (let i = 0; i < 45; i++) last = await call('POST', '/door/login', { body: {}, headers: { 'X-Forwarded-For': '9.9.9.9' } });
  assert.equal(last.status, 429); assert.equal((await call('POST', '/door/challenge', { body: {}, headers: { 'X-Forwarded-For': '8.8.8.8' } })).status, 200);
});
t('QR: right size, refuses too long, draws an SVG', () => { assert.equal(qrMatrix('hi').length, 21); assert.throws(() => qrMatrix('x'.repeat(214))); assert.match(qrSvg('hi'), /^<svg /); });

let bad = 0;
for (const [n, f] of tests) { try { await f(); console.log('ok -', n); } catch (e) { bad++; console.log('FAIL -', n, '\n  ', String(e.stack).split('\n').slice(0, 6).join('\n   ')); } }
server.close(); server.closeAllConnections?.(); fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${tests.length - bad}/${tests.length} passed`); process.exit(bad ? 1 : 0);

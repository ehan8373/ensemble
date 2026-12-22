// The direct phone entrance (12-22, user: "something more direct"): scan once, then tap the icon from anywhere.
// Tailscale Funnel gives this PC a public https address; everything that arrives there lands on its OWN local port,
// and this file is the lock on it. The older home link and Tailscale Serve (phone.mjs) are separate and unchanged.
//
// The rules of the lock:
//  - A stranger gets only the lock page, its icons and the two unlock calls. Everything else answers 401.
//  - Pairing needs the code inside the QR shown on the PC: random 128 bits, 5 minutes, one phone. It sits after the #
//    of the address, so it never reaches a server log.
//  - A paired phone holds a passkey-type key made by its own screen lock (WebAuthn, fingerprint/PIN required every
//    time). The PC keeps only the public half, so nothing stored here can open the door.
//  - Unlocking gives a session cookie (HttpOnly, Secure, SameSite=Strict) for 12 hours, kept in memory: closing
//    Ensemble ends it. Removing a phone on the PC ends its sessions at once.
//  - Every POST must come from our own page (Origin), bodies are small, and tries are limited per address.
//  - Notifications carry NO content through Google: an empty nudge, and the phone then asks this PC what it is about.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const b64 = (b) => Buffer.from(b).toString('base64url');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64url');
const sha = (b) => crypto.createHash('sha256').update(b).digest();
const same = (a, b) => { const x = sha(String(a)), y = sha(String(b)); return crypto.timingSafeEqual(x, y); };

export const PAIR_MS = 5 * 60e3, CHALLENGE_MS = 2 * 60e3, SESSION_MS = 12 * 3600e3;
const COOKIE = '__Host-ens';
// Only real push services may be called (a phone hands us this address, so it must not point anywhere else).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /^web\.push\.apple\.com$/];
export const pushUrlOk = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !x.port && !x.username && PUSH_HOSTS.some((r) => r.test(x.hostname)); } catch { return false; } };

export function phoneName(ua = '') {
  const s = String(ua);
  return /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? (/Mobile/.test(s) ? 'Android phone' : 'Android tablet') : /Windows|Macintosh|Linux/.test(s) ? 'Computer' : 'Phone';
}

/**
 * @param o.file     where the paired phones (public keys) are kept
 * @param o.origin   () => 'https://pc.tailnet.ts.net:8443' (the only origin that counts)
 * @param o.lockPage path of the lock page
 * @param o.note     () => { title, body } what a notification should say
 * @param o.onChange (what) => void (paired / removed / unlocked: the window redraws its list)
 * @param o.now, o.fetch  for tests
 */
export function createDoor(o) {
  const now = o.now || Date.now, http = o.fetch || fetch;
  const secret = crypto.randomBytes(32); // signs challenges; new at every start
  const sessions = new Map(), used = new Map(), tries = new Map();
  let pair = null;
  let db = { devices: [], vapid: null };
  try { const j = JSON.parse(fs.readFileSync(o.file, 'utf8')); if (Array.isArray(j.devices)) db = { devices: j.devices, vapid: j.vapid || null }; } catch {}
  const save = () => { fs.mkdirSync(path.dirname(o.file), { recursive: true }); const t = o.file + '.tmp'; fs.writeFileSync(t, JSON.stringify(db, null, 1)); fs.renameSync(t, o.file); };
  const changed = (w) => { try { o.onChange?.(w); } catch {} };
  const host = () => new URL(o.origin()).hostname;

  // --- challenges: signed and dated, so a stranger asking for thousands fills no memory ---
  function challenge() { const body = Buffer.alloc(24); body.writeDoubleBE(now(), 0); crypto.randomBytes(16).copy(body, 8); return b64(Buffer.concat([body, crypto.createHmac('sha256', secret).update(body).digest()])); }
  function challengeOk(c) {
    const b = unb64(c);
    if (b.length !== 56 || !crypto.timingSafeEqual(b.subarray(24), crypto.createHmac('sha256', secret).update(b.subarray(0, 24)).digest())) return false;
    const at = b.readDoubleBE(0);
    return now() - at <= CHALLENGE_MS && !used.has(b64(b));
  }
  function burn(c) { for (const [k, t] of used) if (now() - t > CHALLENGE_MS) used.delete(k); used.set(b64(unb64(c)), now()); }

  // --- WebAuthn: the parts that matter, checked by hand ---
  function clientOk(raw, type) {
    let c; try { c = JSON.parse(raw.toString('utf8')); } catch { return null; }
    return c.type === type && c.origin === o.origin() && c.crossOrigin !== true && challengeOk(c.challenge) ? c : null;
  }
  // this site's hash, then flags: 1 = the person was there, 4 = the phone checked finger / face / PIN
  const authOk = (a) => a.length >= 37 && crypto.timingSafeEqual(a.subarray(0, 32), sha(host())) && (a[32] & 5) === 5;

  function newPair() { pair = { code: b64(crypto.randomBytes(16)), until: now() + PAIR_MS }; return { url: `${o.origin()}/#pair=${pair.code}`, until: pair.until }; }
  function endPair() { pair = null; }

  function register(b, ua) {
    if (!pair || now() > pair.until || !same(b.code, pair.code)) return { ok: false, error: 'This code is used or too old. Show a new one on the PC and scan again.' };
    const raw = unb64(b.client), auth = unb64(b.auth), c = clientOk(raw, 'webauthn.create');
    if (!c || !authOk(auth) || !(auth[32] & 64)) return { ok: false, error: 'The phone\'s answer did not check out. Scan the code again.' };
    const len = auth.length >= 55 ? auth.readUInt16BE(53) : 0, id = b64(auth.subarray(55, 55 + len));
    if (!len || id !== b.id) return { ok: false, error: 'The phone\'s answer did not check out. Scan the code again.' };
    let k; try { k = crypto.createPublicKey({ key: unb64(b.key), format: 'der', type: 'spki' }); } catch { return { ok: false, error: 'This phone\'s key type is not supported.' }; }
    const ec = k.asymmetricKeyType === 'ec' && k.asymmetricKeyDetails?.namedCurve === 'prime256v1', rsa = k.asymmetricKeyType === 'rsa' && k.asymmetricKeyDetails?.modulusLength >= 2048;
    if (!ec && !rsa) return { ok: false, error: 'This phone\'s key type is not supported.' };
    pair = null; burn(c.challenge);
    const d = { id, name: phoneName(ua), key: b64(k.export({ format: 'der', type: 'spki' })), count: auth.readUInt32BE(33), added: now(), seen: now() };
    db.devices = db.devices.filter((x) => x.id !== id).concat(d); save(); changed('paired');
    return { ok: true, device: d };
  }
  function login(b) {
    const no = { ok: false, error: 'Not unlocked. Try again, or pair this phone again from the PC.' };
    const d = db.devices.find((x) => x.id === String(b.id));
    const raw = unb64(b.client), auth = unb64(b.auth), c = clientOk(raw, 'webauthn.get');
    if (!d || !c || !authOk(auth)) return no;
    let good = false; try { good = crypto.verify('sha256', Buffer.concat([auth, sha(raw)]), crypto.createPublicKey({ key: unb64(d.key), format: 'der', type: 'spki' }), unb64(b.sig)); } catch {}
    if (!good) return no;
    const n = auth.readUInt32BE(33);
    if ((n || d.count) && n <= d.count) return no; // a copied key would fall behind
    burn(c.challenge); d.count = n; d.seen = now(); save(); changed('unlocked');
    return { ok: true, device: d };
  }

  // --- sessions ---
  function open(d) {
    for (const [k, s] of sessions) if (now() > s.until) sessions.delete(k);
    const t = b64(crypto.randomBytes(32)); sessions.set(b64(sha(t)), { id: d.id, until: now() + SESSION_MS });
    return `${COOKIE}=${t}; Path=/; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`;
  }
  const cookieOf = (req) => (String(req.headers.cookie || '').split(/;\s*/).find((x) => x.startsWith(COOKIE + '=')) || '').slice(COOKIE.length + 1);
  function session(req) {
    const t = cookieOf(req); if (!t) return null;
    const k = b64(sha(t)), s = sessions.get(k);
    if (!s) return null;
    const d = db.devices.find((x) => x.id === s.id);
    if (!d || now() > s.until) { sessions.delete(k); return null; }
    return { key: k, s, device: d };
  }
  function remove(id) {
    db.devices = db.devices.filter((d) => d.id !== id); save();
    for (const [k, s] of sessions) if (s.id === id) sessions.delete(k);
    changed('removed');
  }

  // --- push: signed for the push service (VAPID), always empty ---
  function vapid() {
    if (!db.vapid) { const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }); const j = publicKey.export({ format: 'jwk' });
      db.vapid = { pub: b64(Buffer.concat([Buffer.from([4]), unb64(j.x), unb64(j.y)])), key: b64(privateKey.export({ format: 'der', type: 'pkcs8' })) }; save(); }
    return db.vapid;
  }
  async function push() {
    const v = vapid(), key = crypto.createPrivateKey({ key: unb64(v.key), format: 'der', type: 'pkcs8' });
    return Promise.all(db.devices.filter((d) => d.push && pushUrlOk(d.push)).map(async (d) => {
      const body = [{ typ: 'JWT', alg: 'ES256' }, { aud: new URL(d.push).origin, exp: Math.floor(now() / 1000) + 3600, sub: o.origin() }].map((x) => b64(JSON.stringify(x))).join('.');
      const jwt = `${body}.${b64(crypto.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }))}`;
      try {
        const r = await http(d.push, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { TTL: '3600', Urgency: 'high', 'Content-Length': '0', Authorization: `vapid t=${jwt}, k=${v.pub}` } });
        if (r.status === 404 || r.status === 410) { delete d.push; save(); changed('push'); } // the phone turned it off
        return r.status;
      } catch { return 0; }
    }));
  }

  // --- the door itself ---
  const PUBLIC = new Set(['manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon.svg']);
  function tooMany(req) { // per outside address (Funnel adds it); 40 unlock calls a minute is plenty for a person
    const who = String(req.headers['x-forwarded-for'] || 'local').split(',').pop().trim().slice(0, 60), t = now();
    if (tries.size > 5000) tries.clear();
    const e = tries.get(who);
    if (!e || t - e.at > 60e3) { tries.set(who, { at: t, n: 1 }); return false; }
    return ++e.n > 40;
  }
  async function json(req, max) {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > max) return null; parts.push(c); }
    try { const j = JSON.parse(Buffer.concat(parts).toString('utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; }
  }
  /** true = answered here (or refused); false = a paired, unlocked phone: the normal page may answer. */
  async function handle(req, route, send) {
    const u = new URL(o.origin());
    if (String(req.headers.host || '').toLowerCase() !== u.host) { send(421, { error: 'Wrong address.' }); return true; }
    if (req.method !== 'GET' && req.method !== 'POST') { send(405, { error: 'no' }); return true; }
    if (req.method === 'POST' && req.headers.origin !== o.origin()) { req.resume(); send(403, { error: 'Only Ensemble\'s own page can do this.' }); return true; }
    const who = session(req);
    if (req.method === 'GET' && (route === '' || route === 'index.html') && !who) {
      send(200, fs.readFileSync(o.lockPage), 'text/html; charset=utf-8', { 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      return true;
    }
    if (req.method === 'GET' && PUBLIC.has(route)) return false;
    if (route.startsWith('door/')) {
      if (req.method === 'GET' && route === 'door/me') { send(200, { in: !!who }); return true; }
      if (req.method !== 'POST') { send(404, { error: 'Not found' }); return true; }
      if (!who && tooMany(req)) { req.resume(); send(429, { ok: false, error: 'Too many tries. Wait a minute.' }); return true; }
      const b = await json(req, 16 * 1024);
      if (!b) { send(400, { ok: false, error: 'bad request' }); return true; }
      if (route === 'door/challenge') send(200, { ok: true, challenge: challenge(), rp: host() });
      else if (route === 'door/pair' || route === 'door/login') {
        const r = route === 'door/pair' ? register(b, req.headers['user-agent']) : login(b);
        if (r.ok) send(200, { ok: true }, undefined, { 'Set-Cookie': open(r.device) }); else send(403, r);
      } else if (!who) send(401, { error: 'locked' });
      else if (route === 'door/lock') { sessions.delete(who.key); send(200, { ok: true }, undefined, { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` }); }
      else if (route === 'door/push-key') send(200, { ok: true, key: vapid().pub, on: !!who.device.push });
      else if (route === 'door/push') {
        if (b.endpoint && !pushUrlOk(b.endpoint)) send(400, { ok: false, error: 'This browser\'s notification service is not supported.' });
        else { if (b.endpoint) who.device.push = String(b.endpoint).slice(0, 1000); else delete who.device.push; save(); changed('push'); send(200, { ok: true, on: !!who.device.push }); }
      } else send(404, { error: 'Not found' });
      return true;
    }
    if (!who) { req.resume(); send(401, { error: 'locked' }); return true; }
    if (req.method === 'GET' && route === 'note') { send(200, o.note?.() || {}); return true; }
    return false;
  }
  return { handle, newPair, endPair, remove, push, challenge, devices: () => db.devices.map((d) => ({ id: d.id, name: d.name, added: d.added, seen: d.seen, push: !!d.push })), pairing: () => (pair && now() < pair.until ? { url: `${o.origin()}/#pair=${pair.code}`, until: pair.until } : null) };
}

// --- files from Downloads: videos, pictures, sound and documents only; never program, settings or key files ---
export const FILE_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.srt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
const HIDE = /^[.$~]|^node_modules$|^ensemble$|tandem|token|secret|credential|passw|api[-_ ]?key|private[-_ ]?key|recovery|seed[-_ ]?phrase|backup[-_ ]?code/i;
/** The real path when this place inside `root` may be shown to the phone, else ''. Links that lead outside do not count. */
export function filePlace(root, rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => p === '..' || HIDE.test(p) || /[:\0]/.test(p))) return '';
  try {
    const top = fs.realpathSync.native(root), real = fs.realpathSync.native(path.join(root, ...parts)), r = path.relative(top, real);
    if (path.isAbsolute(r) || r.split(path.sep).some((p) => p === '..' || HIDE.test(p))) return '';
    return real;
  } catch { return ''; }
}
export function listFiles(root, rel) {
  const dir = filePlace(root, rel);
  if (!dir) return { ok: false, error: 'This folder is not shown on the phone.' };
  let all; try { all = fs.readdirSync(dir, { withFileTypes: true }); } catch { return { ok: false, error: 'This folder cannot be opened.' }; }
  const folders = [], files = [];
  for (const e of all) {
    if (HIDE.test(e.name)) continue;
    if (e.isDirectory()) { folders.push({ name: e.name }); continue; }
    const type = FILE_TYPES[path.extname(e.name).toLowerCase()];
    if (!e.isFile() || !type) continue;
    try { const s = fs.statSync(path.join(dir, e.name)); files.push({ name: e.name, size: s.size, at: s.mtimeMs, kind: type.split('/')[0] }); } catch {}
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  files.sort((a, b) => b.at - a.at);
  return { ok: true, folders: folders.slice(0, 500), files: files.slice(0, 500), more: Math.max(0, files.length - 500) };
}
/** Sends one file; understands Range, which phones need to play and scrub a video. */
export function sendFile(req, res, root, rel, save) {
  const f = filePlace(root, rel), type = FILE_TYPES[path.extname(f).toLowerCase()];
  let s = null; try { s = f && type && fs.statSync(f); } catch {}
  if (!s || !s.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
  const name = encodeURIComponent(path.basename(f)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16));
  const h = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; frame-ancestors 'none'",
    'Content-Disposition': `${save ? 'attachment' : 'inline'}; filename*=UTF-8''${name}` };
  let from = 0, to = s.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { from = +m[1]; if (m[2]) to = Math.min(to, +m[2]); } else from = Math.max(0, s.size - +m[2]);
    if (from > to) { res.writeHead(416, { 'Content-Range': `bytes */${s.size}` }); res.end(); return; }
    code = 206; h['Content-Range'] = `bytes ${from}-${to}/${s.size}`;
  }
  h['Content-Length'] = Math.max(0, to - from + 1);
  res.writeHead(code, h);
  if (!s.size) { res.end(); return; }
  const stream = fs.createReadStream(f, { start: from, end: to });
  stream.on('error', () => res.destroy()); res.on('close', () => stream.destroy()); stream.pipe(res);
}

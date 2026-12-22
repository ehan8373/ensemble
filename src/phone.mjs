// "Ensemble on your phone" (12-15, user: work from the phone straight with the lead, without Claude Code in between).
// A small web server inside Ensemble serves one phone-sized page. The phone talks to the SAME app the window does:
// the same task / message / card answers / stop (the window's own handlers), and reads the same saved history.
//
// Safety:
//  - Off until the user switches it on (📱 Phone in the top bar). Nothing listens while it is off.
//  - Secret link: every address starts with a long random token (~\.ensemble\phone.json, never in Downloads).
//    A wrong token gets a plain 404.
//  - Home network only: requests are answered only from this PC, private LAN addresses (10.x, 172.16-31.x, 192.168.x)
//    and Tailscale (100.64-127.x, fd7a:115c:a1e0::). Never meant for the open internet; nothing is forwarded.
//  - Away from home (12-16): Tailscale Serve only (tailnet HTTPS, never Funnel); see gate() below.
//  - The direct entrance (12-22) is a SECOND server on its own port with its own lock (paired phone + fingerprint):
//    phone-direct.mjs. It has no secret link, and this one still refuses Funnel.
//  - Only an allow-list of actions, each checked again in main.mjs phoneAct: task, message, card answers, stop,
//    pause/continue/redirect, swap, team mode, model, five named switches (the two risky ones need { sure: true }),
//    history (read, search, export, continue, new), usage log, trend library rebuild, Free AI providers (no saved
//    key ever goes out; a new key can only be pasted in). No sign-in, no shell, no raw file access.
//  - Read-only extras: pictures inside Downloads, the built trend-library page, the latest Flow screenshot,
//    the page's manifest / service worker / icons.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { listFiles, sendFile } from './phone-direct.mjs';

const IMG = /\.(png|jpe?g|webp|gif)$/i;
const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

/** Is this remote address on this PC, the home network or Tailscale? */
export function isPrivateAddress(addr = '') {
  let a = String(addr).toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a.startsWith('127.')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
  if (m) {
    const [x, y] = [+m[1], +m[2]];
    return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
  }
  return a.startsWith('fd7a:115c:a1e0:') || a.startsWith('fe80:');
}

const isLoopback = (addr = '') => { const a = String(addr).toLowerCase().replace(/^::ffff:/, ''); return a === '::1' || a.startsWith('127.'); };
const isTailnet = (addr = '') => { const a = String(addr).toLowerCase().replace(/^::ffff:/, ''); const m = /^(\d+)\.(\d+)\./.exec(a); return (m && +m[1] === 100 && +m[2] >= 64 && +m[2] <= 127) || a.startsWith('fd7a:115c:a1e0:'); };

/**
 * Away from home (12-16): Tailscale Serve (tailnet-only HTTPS, `tailscale serve --https=443 http://127.0.0.1:<port>`)
 * hands each request to this server from 127.0.0.1 and adds the caller's Tailscale identity (Tailscale-User-Login).
 * serve = { on, only, login }:
 *  - on:    requests from 127.0.0.1 must carry Tailscale-User-Login (a plain local request is refused), must not be
 *           Funnel (public internet: Tailscale-Funnel-Request header, or a forwarded address outside the tailnet),
 *           and, if `login` is set, must be that Tailscale account. The secret link is still needed on top.
 *  - only:  the server listens on 127.0.0.1 only (main.mjs), so the Wi-Fi port can be closed; LAN requests can't arrive.
 *  - off:   as before: this PC, the home network and Tailscale addresses.
 * Returns { ok, why }.
 */
export function gate(remote, headers = {}, serve = {}) {
  const h = (k) => String(headers[k] ?? '').trim();
  const funnel = h('tailscale-funnel-request') !== '';
  if (isLoopback(remote) && serve.on) {
    if (funnel) return { ok: false, why: 'funnel' };
    const login = h('tailscale-user-login');
    if (!login) return { ok: false, why: 'no-serve-identity' };
    const fwd = h('x-forwarded-for').split(',')[0].trim();
    if (fwd && !isTailnet(fwd) && !isLoopback(fwd)) return { ok: false, why: 'not-tailnet' };
    if (serve.login && login.toLowerCase() !== String(serve.login).toLowerCase()) return { ok: false, why: 'other-account' };
    return { ok: true, via: 'serve', login };
  }
  if (funnel) return { ok: false, why: 'funnel' };
  if (serve.only && !isLoopback(remote)) return { ok: false, why: 'serve-only' };
  return isPrivateAddress(remote) ? { ok: true, via: isLoopback(remote) ? 'pc' : 'lan' } : { ok: false, why: 'not-private' };
}

/** From `tailscale status --json`: this PC's tailnet name and the signed-in account (to show the link / limit Serve). */
export function tailscaleSelf(json) {
  try {
    const j = typeof json === 'string' ? JSON.parse(json) : json;
    const self = j?.Self || {};
    const user = j?.User?.[self.UserID] || {};
    return { running: j?.BackendState === 'Running', dns: String(self.DNSName || '').replace(/\.$/, ''), login: String(user.LoginName || ''),
      https: Array.isArray(j?.CertDomains) && j.CertDomains.length > 0, peers: Object.keys(j?.Peer || {}).length };
  } catch { return null; }
}

/** This PC's home-network addresses (for the link shown in the window). */
export function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address)) out.push({ name, address: i.address, tailscale: /^100\./.test(i.address) });
  }
  return out;
}

/** Saved token + port (made once). */
export function phoneConfig(file) {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (!/^[A-Za-z0-9_-]{32,}$/.test(c.token || '')) c.token = crypto.randomBytes(24).toString('base64url');
  if (!Number.isInteger(c.port) || c.port < 1024 || c.port > 65535) c.port = 8787;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(c, null, 1));
  return c;
}

const sameToken = (a, b) => { const x = Buffer.from(String(a)); const y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const inside = (root, p) => { const r = path.relative(path.resolve(root), path.resolve(p)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

/**
 * @param o.token, o.port, o.host ('0.0.0.0' default; tests use 127.0.0.1)
 * @param o.page      path of the phone page (html)
 * @param o.getState  (sinceKey) => state object (see main.mjs phoneState)
 * @param o.act       async ({action, ...}) => result (allow-listed in main.mjs)
 * @param o.imageRoot only images inside this folder are served (Downloads)
 * @param o.allow     (addr) => bool (extra address check, tests; default: none beyond gate())
 * @param o.serve     () => { on, only, login } (Tailscale Serve, see gate())
 * @param o.assets    { route: file } read-only extras (manifest, service worker, icons)
 * @param o.library   () => path of the built trend-library page (read-only), or ''
 * @param o.upload    async (name, buffer) => { ok, path, name, size, kind } | { ok: false, error } (attachments, 12-16)
 * @param o.door      the lock of the direct entrance (phone-direct.mjs): replaces the address check and the secret link
 * @param o.uploadMax bytes a file (default 25 MB; bigger = 413)
 */
const ASSET_TYPES = { '.webmanifest': 'application/manifest+json', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
export function startPhoneServer(o) {
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8', extra = {}) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...extra });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      let url, route;
      if (o.door) {
        url = new URL('http://x' + req.url); route = url.pathname.slice(1);
        if (await o.door.handle(req, route, send)) return;
      } else {
      const g = gate(req.socket.remoteAddress, req.headers, o.serve?.() || {});
      if (!g.ok || (o.allow && !o.allow(req.socket.remoteAddress))) return send(403, { error: 'Only your home network or your own Tailscale can open Ensemble.' });
      url = new URL(req.url, 'http://x');
      const [, tok, ...rest] = url.pathname.split('/');
      if (!tok || !sameToken(tok, o.token)) return send(404, 'Not found', 'text/plain');
      route = rest.join('/');
      }
      if (req.method === 'GET' && (route === '' || route === 'index.html')) {
        return send(200, fs.readFileSync(o.page), 'text/html; charset=utf-8', { 'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline' 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'" });
      }
      if (req.method === 'GET' && o.assets && Object.hasOwn(o.assets, route)) {
        const f = o.assets[route];
        return send(200, fs.readFileSync(f), ASSET_TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', route === 'sw.js' ? { 'Service-Worker-Allowed': './' } : {});
      }
      if (req.method === 'GET' && route === 'library') { // the trend library page, read-only: its own inline script draws it, but it may load or send nothing
        const f = o.library?.() || '';
        if (!f || !fs.existsSync(f)) return send(404, 'The trend library page is not built yet.', 'text/plain; charset=utf-8');
        return send(200, fs.readFileSync(f), 'text/html; charset=utf-8', { 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'" });
      }
      if (req.method === 'GET' && route === 'flowshot') { // the latest Flow screenshot a panel took (read-only; the phone never takes one)
        const s = o.flowShot?.();
        if (!s?.data) return send(404, 'No Flow screenshot yet.', 'text/plain; charset=utf-8');
        return send(200, Buffer.from(s.data, 'base64'), 'image/jpeg');
      }
      if (req.method === 'GET' && route === 'state') return send(200, await o.getState(url.searchParams.get('since') || '', !!o.door && url.searchParams.get('v') === '1'));
      // Downloads on the phone: only through the direct entrance (https + paired phone), never over the plain Wi-Fi link
      if (o.door && req.method === 'GET' && route === 'files') return send(200, listFiles(o.imageRoot, url.searchParams.get('d') || ''));
      if (o.door && req.method === 'GET' && route === 'file') return sendFile(req, res, o.imageRoot, url.searchParams.get('p') || '', url.searchParams.get('save') === '1');
      if (req.method === 'GET' && route === 'img') {
        const p = url.searchParams.get('p') || '';
        if (!IMG.test(p) || !inside(o.imageRoot, p) || !fs.existsSync(p) || !inside(fs.realpathSync(o.imageRoot), fs.realpathSync(p))) return send(404, 'Not found', 'text/plain');
        return send(200, fs.readFileSync(p), TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream', { 'Cache-Control': 'private, max-age=300' });
      }
      if (req.method === 'POST' && route === 'upload' && o.upload) { // one attachment as the raw body; Ensemble saves it (attachments.mjs)
        const max = o.uploadMax || 25 * 1024 * 1024;
        if (+req.headers['content-length'] > max) { req.resume(); return send(413, { ok: false, error: `Too big: the limit is ${Math.round(max / 1048576)} MB a file.` }); }
        const parts = [];
        let n = 0;
        for await (const chunk of req) { n += chunk.length; if (n > max) { req.destroy(); return send(413, { ok: false, error: `Too big: the limit is ${Math.round(max / 1048576)} MB a file.` }); } parts.push(chunk); }
        return send(200, await o.upload(url.searchParams.get('name') || 'file', Buffer.concat(parts)));
      }
      if (req.method === 'POST' && route === 'act') {
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 64 * 1024) return send(413, { error: 'too long' }); }
        let a; try { a = JSON.parse(body); } catch { return send(400, { error: 'bad request' }); }
        return send(200, (await o.act(a)) ?? { ok: true });
      }
      return send(404, 'Not found', 'text/plain');
    } catch (e) {
      return send(500, { error: String(e.message || e).slice(0, 200) });
    }
  });
  if (o.door) { server.headersTimeout = 15000; server.maxConnections = 200; }
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host || '0.0.0.0', () => { server.off('error', reject); resolve(server); });
  });
}

// Google Flow in its own Chrome window, driven by Ensemble over the Chrome DevTools Protocol.
// Why not inside the app: Google refuses sign-in in embedded browsers ("This browser or app may not be secure",
// checked live 2026-12-14). Real Chrome with a private Ensemble profile is a normal browser to Google.
//
// The profile (C:\Users\<you>\.ensemble\profiles\flow-chrome) holds the Google sign-in; it is outside Downloads and the
// policy refuses every panel tool call that names .ensemble. DevTools listens on 127.0.0.1 only (random port).
//
// Safety: deleting things in Flow always needs the user's OK on a card.
// Generations (Generate/Create/Extend/Upscale…, Enter in the prompt box, buttons with no readable label) run
// WITHOUT a card since 2026-12-14 (user: "Flow is free for us"); the top-bar switch "Ask before Flow generations"
// (askCredits) brings the card back, showing the button and the current prompt text.
// Uploads only from Downloads; downloads only into a folder the calling panel may write, never overwriting a file.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const FLOW_URL = 'https://labs.google/fx/tools/flow';
export const FLOW_HOSTS = ['labs.google', 'flow.google.com', 'flow.google'];

// Clicks/keys whose label matches this may start a generation (credits). Checked on the element's readable label.
export const CREDIT_RE = /generat|creat|\bmake\b|\bsend\b|submit|extend|upscal|animat|render|re-?roll|retry|try again|remix|\brun\b|^\s*go\s*$|arrow_forward|arrow_upward|\bjump\b|\bbuild\b/i;

// Clicks that delete things in Flow (projects, clips, images) always ask too.
export const DESTROY_RE = /delete|remove|trash|discard|clear all|erase/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  const c = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return c.find((p) => p && fs.existsSync(p)) || null;
}

/** Minimal CDP client over the browser WebSocket (flat sessions). */
class Cdp {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.wait = new Map(); this.listeners = new Set();
    ws.addEventListener('message', (m) => {
      let msg; try { msg = JSON.parse(String(m.data)); } catch { return; }
      if (msg.id && this.wait.has(msg.id)) {
        const { ok, fail } = this.wait.get(msg.id); this.wait.delete(msg.id);
        msg.error ? fail(new Error(msg.error.message)) : ok(msg.result);
      } else if (msg.method) for (const l of this.listeners) l(msg);
    });
    ws.addEventListener('close', () => { for (const { fail } of this.wait.values()) fail(new Error('Chrome connection closed')); this.wait.clear(); this.closed = true; this.onClose?.(); });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error('Could not connect to the Flow Chrome window')), { once: true });
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    return new Promise((ok, fail) => {
      this.wait.set(id, { ok, fail });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  once(pred, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { off(); reject(new Error('timed out')); }, ms);
      const off = this.on((m) => { if (pred(m)) { clearTimeout(t); off(); resolve(m); } });
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

// Runs in the page: number the visible things you can interact with and describe them.
const SCAN = `(() => {
  // [role=group][aria-label] = Flow's result tiles (images / videos: flow-grid-tile-container), seen live 2026-12-14.
  const sel = 'button,a[href],input,textarea,select,[role=button],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=combobox],[role=slider],[contenteditable=""],[contenteditable=true],[role=group][aria-label]';
  document.querySelectorAll('[data-ens]').forEach((e) => e.removeAttribute('data-ens'));
  const out = []; let n = 0;
  const vw = innerWidth, vh = innerHeight;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || +st.opacity === 0) continue;
    const cx = Math.min(Math.max(r.left + r.width / 2, 1), vw - 1), cy = Math.min(Math.max(r.top + r.height / 2, 1), vh - 1);
    const top = document.elementFromPoint(cx, cy);
    if (top && top !== el && !el.contains(top) && !top.contains(el)) continue; // covered by something else
    el.setAttribute('data-ens', String(++n));
    const label = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    const role = el.getAttribute('role');
    const kind = el.tagName === 'INPUT' ? 'input:' + (el.type || 'text') : el.isContentEditable ? 'textbox' : role === 'group' ? (el.querySelector('video') ? 'tile:video' : 'tile:image') : (role || el.tagName.toLowerCase());
    out.push({ n, kind, label, disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'), x: Math.round(cx), y: Math.round(cy) });
  }
  return { url: location.href, title: document.title, items: out, text: document.body.innerText.replace(/\\n{3,}/g, '\\n\\n').slice(0, 3500) };
})()`;

// Runs in the page: the prompt text currently typed (for the credit card).
const PROMPT = `(() => {
  const els = [...document.querySelectorAll('textarea,[contenteditable=""],[contenteditable=true],input[type=text]')];
  return els.map((e) => (e.value ?? e.innerText ?? '').trim()).filter(Boolean).join('\\n---\\n').slice(0, 2000);
})()`;

export class FlowBrowser {
  /**
   * @param {object} o
   * @param {string} o.profileDir  Chrome --user-data-dir (holds the Google sign-in)
   * @param {string} o.downloads   uploads must come from here
   * @param {(panel:string, req:object)=>Promise<{allow:boolean,note?:string}>} o.askUser  approval card
   * @param {(panel:string, tool:string, input:object)=>Promise<{behavior:string,message?:string}>} o.check  the panel's file policy
   * @param {(ev:object)=>void} [o.onEvent]
   * @param {()=>boolean} [o.askCredits]  true = a card before anything that may start a generation (default: no card)
   */
  constructor({ chrome = findChrome(), profileDir, downloads, askUser, check, onEvent = () => {}, askCredits = () => false, startUrl = FLOW_URL, hosts = FLOW_HOSTS, headless = false, extraArgs = [], shotTimeoutMs = 15000 }) {
    Object.assign(this, { chrome, profileDir, downloads, askUser, check, onEvent, askCredits, startUrl, hosts, headless, extraArgs, shotTimeoutMs });
    this.cdp = null; this.sid = null; this.targetId = null; this.proc = null; this.busy = Promise.resolve();
  }

  status() { return { connected: !!(this.cdp && !this.cdp.closed && this.sid), chrome: !!this.chrome, url: this.url || '' }; }
  emit(s) { this.onEvent({ type: 'flow-status', ...this.status(), ...s }); }
  allowedUrl(u) { try { const h = new URL(u).hostname; return this.hosts.some((x) => h === x || h.endsWith('.' + x)); } catch { return false; } }

  /** Open (or find) the Flow window and attach to its tab. */
  async open() {
    if (this.status().connected) { await this.cdp.send('Target.activateTarget', { targetId: this.targetId }).catch(() => {}); return this.status(); }
    if (!this.chrome) throw new Error('Google Chrome is not installed (needed for the Flow window).');
    fs.mkdirSync(this.profileDir, { recursive: true });
    const portFile = path.join(this.profileDir, 'DevToolsActivePort');
    let ws = await this.tryPortFile(portFile);
    if (!ws) {
      try { fs.rmSync(portFile, { force: true }); } catch {}
      const args = [`--user-data-dir=${this.profileDir}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
        '--no-first-run', '--no-default-browser-check', '--disable-features=ChromeWhatsNewUI', ...(this.headless ? ['--headless=new'] : []), ...this.extraArgs, '--new-window', this.startUrl];
      this.proc = spawn(this.chrome, args, { detached: !this.headless, stdio: 'ignore', windowsHide: false });
      this.proc.on('error', () => {});
      if (!this.headless) this.proc.unref();
      const end = Date.now() + 20000;
      while (!ws && Date.now() < end) { await sleep(250); ws = await this.tryPortFile(portFile); }
      if (!ws) throw new Error('The Flow Chrome window did not start (no DevTools port).');
    }
    this.cdp = await Cdp.connect(ws);
    this.cdp.onClose = () => { this.sid = null; this.emit({}); };
    this.cdp.on((m) => { if (m.method === 'Target.detachedFromTarget' && m.params.sessionId === this.sid) { this.sid = null; this.emit({}); } });
    await this.attach();
    this.emit({});
    return this.status();
  }

  async tryPortFile(file) {
    try {
      const [port, p] = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (!r.ok) return null;
      return `ws://127.0.0.1:${port}${p}`;
    } catch { return null; }
  }

  async attach() {
    const { targetInfos } = await this.cdp.send('Target.getTargets');
    const pages = targetInfos.filter((t) => t.type === 'page');
    let t = pages.find((x) => this.allowedUrl(x.url)) || pages.find((x) => /^(about:blank|chrome:\/\/newtab)/.test(x.url));
    if (!t) { const { targetId } = await this.cdp.send('Target.createTarget', { url: this.startUrl }); t = { targetId }; }
    this.targetId = t.targetId;
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
    this.sid = sessionId;
    await this.page('Page.enable');
    await this.page('Runtime.enable').catch(() => {});
    const u = await this.evalPage('location.href').catch(() => '');
    if (!this.allowedUrl(u)) await this.page('Page.navigate', { url: this.startUrl });
  }

  page(method, params) { return this.cdp.send(method, params, this.sid); }
  async evalPage(expr) {
    const r = await this.page('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page script failed');
    return r.result.value;
  }

  /** One Flow action at a time (both panels may call), and always on an attached, allowed Flow page. */
  run(fn, { lookOnly = false } = {}) {
    const go = async () => {
      if (!this.status().connected) await this.open();
      const u = await this.evalPage('location.href');
      this.url = u;
      if (!this.allowedUrl(u)) {
        // Sign-in pages: look only. Panels never type or click there (passwords and 2-step checks are the user's).
        if (/^https:\/\/accounts\.google\.com\//.test(u)) { if (!lookOnly) throw new Error('The Flow window shows Google sign-in. Ask the user to sign in there themselves, then call flow_look.'); }
        else throw new Error(`The Flow window is on ${new URL(u).host}, not Flow. Use flow_open to go back to Flow.`);
      }
      return fn();
    };
    const p = this.busy.then(go, go);
    this.busy = p.catch(() => {});
    return p;
  }

  // ---------------- tools ----------------

  /** Screenshot + numbered list of what can be clicked/typed + page text. */
  look() {
    return this.run(async () => {
      const s = await this.evalPage(SCAN);
      this.last = s;
      const shot = await this.screenshot();
      if (shot.data) this.lastShot = { data: shot.data, at: Date.now() }; // the phone page shows the latest one (read-only)
      const signIn = /accounts\.google\.com/.test(s.url) || /\bSign in\b/.test(s.text.slice(0, 400));
      const start = /^https:\/\/(flow\.google\.com|labs\.google)\/(about|fx\/?$|fx\/tools\/flow\/?(about)?$)/.test(s.url);
      const lines = [
        `Flow window: ${s.title} — ${s.url}`,
        signIn ? 'NOT SIGNED IN (or a sign-in page): ask the user to click "Flow sign-in" in Ensemble\'s top bar and sign in themselves (Google refuses sign-in in this controlled window); never type a password.' : '',
        !signIn && start ? 'START PAGE (public page, not inside Flow yet): click "Create with Google Flow"; if Google asks to sign in, the user does that themselves.' : '',
        'Elements (use the number with flow_click / flow_type / flow_upload / flow_download):',
        ...s.items.map((i) => `[${i.n}] ${i.kind}${i.disabled ? ' (disabled)' : ''}: ${i.label || '(no label)'}`),
        shot.note || '',
        '', 'Page text:', s.text,
      ].filter((x) => x !== '');
      return { text: lines.join('\n'), image: shot.data };
    }, { lookOnly: true });
  }

  /**
   * Chrome does not paint a minimized window, so a screenshot of it never returns (12-14: the
   * whole Flow queue hung for 3 min). Restore the window first; never wait longer than shotTimeoutMs.
   */
  async screenshot() {
    if (!this.headless) {
      try {
        const { windowId, bounds } = await this.cdp.send('Browser.getWindowForTarget', { targetId: this.targetId });
        if (bounds?.windowState === 'minimized') { await this.cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }); await sleep(400); }
      } catch {}
    }
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(null), this.shotTimeoutMs); });
    try {
      const shot = await Promise.race([this.page('Page.captureScreenshot', { format: 'jpeg', quality: 60 }).catch(() => null), late]);
      if (shot?.data) return shot;
    } finally { clearTimeout(timer); }
    return { note: 'NO SCREENSHOT: the Flow window did not paint in time (minimized or hidden?). The element list below is current; tell the user to bring the Flow window up (🎬 Flow) if this repeats.' };
  }

  async element(n) {
    if (!this.last) throw new Error('Call flow_look first, then use an element number from it.');
    const el = await this.evalPage(`(() => { const e = document.querySelector('[data-ens="${Number(n)}"]'); if (!e) return null; e.scrollIntoView({ block: 'center', inline: 'center' }); const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, label: (e.getAttribute('aria-label') || e.innerText || e.value || e.placeholder || e.title || '').replace(/\\s+/g, ' ').trim().slice(0, 120), file: e.tagName === 'INPUT' && e.type === 'file', text: e.tagName === 'TEXTAREA' || e.isContentEditable || (e.tagName === 'INPUT' && /^(text|search|)$/.test(e.type)), disabled: !!(e.disabled || e.getAttribute('aria-disabled') === 'true') }; })()`);
    if (!el) throw new Error(`Element [${n}] is gone (the page changed). Call flow_look again.`);
    return el;
  }

  /** Gate: returns null when OK to go on, else a refusal text. Deletes always ask; generations only with askCredits on. */
  async creditGate(panel, what, label) {
    const destroy = !!label && DESTROY_RE.test(label);
    if (label && !destroy && !CREDIT_RE.test(label)) return null;
    if (!destroy && !this.askCredits()) return null;
    const prompt = destroy ? '' : await this.evalPage(PROMPT).catch(() => '');
    const r = await this.askUser(panel, {
      tool: destroy ? 'Google Flow — deletes something' : 'Google Flow — may spend credits',
      input: { command: `${what}: "${label || '(button without a label)'}"`, prompt: destroy ? '' : (prompt || '(no prompt text on the page)'), page: this.url || '', destroy },
      kind: 'flow',
    });
    if (r.allow) return null;
    return `The user did not allow this (${destroy ? 'it deletes something in Flow' : 'it may spend Flow credits'})${r.note ? ': ' + r.note : '.'} Do not retry it; ask your partner or the user what to do instead.`;
  }

  async mouseClick(x, y) {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await this.page('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
  }

  click(panel, { n }) {
    return this.run(async () => {
      const el = await this.element(n);
      if (el.disabled) return `Element [${n}] "${el.label}" is disabled.`;
      const no = el.text ? null : await this.creditGate(panel, 'Click', el.label); // clicking into a text field spends nothing
      if (no) return no;
      await this.mouseClick(el.x, el.y);
      await sleep(600);
      return `Clicked [${n}] "${el.label || '(no label)'}". Call flow_look to see the result.`;
    });
  }

  type(panel, { n, text, enter = false, clear = false }) {
    return this.run(async () => {
      if (n != null) { const el = await this.element(n); await this.mouseClick(el.x, el.y); await sleep(150); }
      if (clear) {
        await this.page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
        await this.page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
        await this.page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        await this.page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      }
      if (text) await this.page('Input.insertText', { text: String(text) });
      if (enter) {
        const no = await this.creditGate(panel, 'Press Enter (submits the prompt)', '');
        if (no) return `Typed the text, but Enter was not pressed. ${no}`;
        await this.page('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
        await this.page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      }
      return `Typed ${text ? String(text).length + ' characters' : 'nothing'}${enter ? ' and pressed Enter' : ''}${n != null ? ` into [${n}]` : ''}.`;
    });
  }

  scroll(panel, { direction = 'down', amount = 3 }) {
    return this.run(async () => {
      const dy = (direction === 'up' ? -1 : 1) * 300 * Math.min(Math.max(+amount || 3, 1), 10);
      const vp = await this.evalPage('({w: innerWidth, h: innerHeight})');
      await this.page('Input.dispatchMouseEvent', { type: 'mouseWheel', x: vp.w / 2, y: vp.h / 2, deltaX: 0, deltaY: dy });
      await sleep(400);
      return `Scrolled ${direction}.`;
    });
  }

  /** Put a file from Downloads into Flow: click element n (an upload button or a file input) and answer the file chooser. */
  upload(panel, { n, file }) {
    return this.run(async () => {
      const f = path.resolve(String(file || ''));
      const rel = path.relative(this.downloads, f);
      if (!file || rel.startsWith('..') || path.isAbsolute(rel)) return `Refused: uploads must come from ${this.downloads}.`;
      const ok = await this.check(panel, 'Read', { file_path: f });
      if (ok.behavior !== 'allow') return `Refused: ${ok.message || 'not allowed'}`;
      if (!fs.existsSync(f)) return `No such file: ${f}`;
      const el = await this.element(n);
      await this.page('Page.setInterceptFileChooserDialog', { enabled: true });
      try {
        const chooser = this.cdp.once((m) => m.method === 'Page.fileChooserOpened' && m.sessionId === this.sid, 8000);
        await this.mouseClick(el.x, el.y);
        const m = await chooser.catch(() => null);
        if (!m) return `Clicking [${n}] "${el.label}" did not open a file chooser. Pick the upload button or file input from flow_look.`;
        await this.page('DOM.setFileInputFiles', { files: [f], backendNodeId: m.params.backendNodeId });
      } finally { await this.page('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {}); }
      await sleep(800);
      return `Uploaded ${path.basename(f)} through [${n}]. Call flow_look to check it arrived.`;
    });
  }

  /** Click element n (a download button/menu item) and save the file into `folder` (new name if the name is taken). */
  download(panel, { n, folder }) {
    return this.run(async () => {
      const dir = path.resolve(String(folder || ''));
      if (!folder) return 'Give the folder to save into.';
      const ok = await this.check(panel, 'Write', { file_path: path.join(dir, '_flow_download_check.tmp'), content: '' });
      if (ok.behavior !== 'allow') return `Refused: ${ok.message || 'you may not save there'}`;
      fs.mkdirSync(dir, { recursive: true });
      const el = await this.element(n);
      const no = await this.creditGate(panel, 'Download click', el.label);
      if (no) return no;
      const tmp = path.join(this.profileDir, 'flow-downloads');
      fs.mkdirSync(tmp, { recursive: true });
      await this.cdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: tmp, eventsEnabled: true });
      const begin = this.cdp.once((m) => m.method === 'Browser.downloadWillBegin', 15000);
      await this.mouseClick(el.x, el.y);
      let b;
      try { b = (await begin).params; } catch { return `Clicking [${n}] "${el.label}" did not start a download (maybe it opened a menu: call flow_look).`; }
      let state = 'inProgress';
      const end = Date.now() + 10 * 60 * 1000;
      const off = this.cdp.on((m) => { if (m.method === 'Browser.downloadProgress' && m.params.guid === b.guid) state = m.params.state; });
      while (state === 'inProgress' && Date.now() < end) await sleep(300);
      off();
      if (state !== 'completed') return `Download ${state === 'inProgress' ? 'timed out' : state}.`;
      const name = (b.suggestedFilename || 'flow-download').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_');
      let dest = path.join(dir, name);
      for (let i = 2; fs.existsSync(dest); i++) { const e = path.extname(name); dest = path.join(dir, `${path.basename(name, e)} (${i})${e}`); }
      fs.copyFileSync(path.join(tmp, b.guid), dest, fs.constants.COPYFILE_EXCL);
      fs.rmSync(path.join(tmp, b.guid), { force: true });
      return `Saved ${dest} (${fs.statSync(dest).size} bytes).`;
    });
  }

  wait(panel, { seconds = 10, text }) {
    return this.run(async () => {
      const ms = Math.min(Math.max(+seconds || 10, 1), 600) * 1000;
      const end = Date.now() + ms;
      if (!text) { await sleep(ms); return `Waited ${ms / 1000} s.`; }
      while (Date.now() < end) {
        if (await this.evalPage(`document.body.innerText.toLowerCase().includes(${JSON.stringify(String(text).toLowerCase())})`)) return `"${text}" is on the page.`;
        await sleep(1500);
      }
      return `"${text}" did not appear within ${ms / 1000} s.`;
    });
  }

  /** Go to a Flow address (only Flow's own sites). */
  async navigate(panel, { url }) {
    if (!this.allowedUrl(url)) return `Refused: the Flow window only opens Flow (${this.hosts.join(', ')}).`;
    if (!this.status().connected) await this.open();
    await this.page('Page.navigate', { url });
    await sleep(1500);
    this.url = url; this.last = null;
    return `Opened ${url}. Call flow_look.`;
  }

  /**
   * Sign-in mode: Google refuses sign-in in a Chrome that has a DevTools connection (checked live 2026-12-14:
   * "Couldn't sign you in — This browser or app may not be secure"). So: close the controlled window, start plain
   * Chrome on the SAME profile (no debugging port, nothing attached), let the user sign in, and when they close that
   * window the sign-in is saved in the profile for the normal (controlled) Flow window.
   * Resolves when the sign-in window is closed.
   */
  async signIn() {
    if (!this.chrome) throw new Error('Google Chrome is not installed (needed for the Flow window).');
    this.disconnect();
    await this.closeProfileChrome();
    fs.mkdirSync(this.profileDir, { recursive: true });
    try { fs.rmSync(path.join(this.profileDir, 'DevToolsActivePort'), { force: true }); } catch {}
    this.signingIn = true; this.emit({ signingIn: true });
    const p = spawn(this.chrome, [`--user-data-dir=${this.profileDir}`, '--no-first-run', '--no-default-browser-check', '--new-window', this.startUrl], { stdio: 'ignore' });
    await new Promise((r) => { p.on('exit', r); p.on('error', r); });
    // chrome.exe may hand over to a browser process and exit at once: wait until no Chrome uses this profile.
    while (await this.profileChromePids().then((x) => x.length)) await sleep(1500);
    this.signingIn = false; this.emit({ signingIn: false });
  }

  /** Chrome browser processes started with this profile (Windows: from the process command lines). */
  async profileChromePids() {
    if (process.platform !== 'win32') return [];
    const dir = this.profileDir.replace(/'/g, "''");
    const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${dir}*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { $_.ProcessId }`;
    return new Promise((resolve) => {
      const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true });
      let out = ''; c.stdout.on('data', (d) => { out += d; });
      c.on('exit', () => resolve(out.split(/\s+/).filter(Boolean).map(Number)));
      c.on('error', () => resolve([]));
    });
  }

  /** Close the Chrome that uses the Flow profile (only that one; never your normal Chrome). */
  async closeProfileChrome() {
    for (const pid of await this.profileChromePids()) { try { process.kill(pid); } catch {} }
    for (let i = 0; i < 20 && (await this.profileChromePids()).length; i++) await sleep(300);
  }

  disconnect() { this.cdp?.close(); this.cdp = null; this.sid = null; }
  /** Tests only: close the Chrome this object started. */
  kill() { this.disconnect(); try { this.proc?.kill(); } catch {} }
}

/** Tool definitions for both engines. Results: string, or { text, image } for flow_look. */
export function flowTools(flow, panelId) {
  const n = { type: 'number', description: 'Element number from the last flow_look' };
  return [
    { name: 'flow_look', description: 'Look at the Google Flow window: screenshot, numbered list of buttons/fields, page text. Call it before clicking and after every action.',
      inputSchema: { type: 'object', properties: {} }, call: () => flow.look() },
    { name: 'flow_click', description: 'Click element [n] in the Flow window. Delete buttons ask the user first (and Generate/Create/… too if the user switched that on).',
      inputSchema: { type: 'object', properties: { n }, required: ['n'] }, call: (a) => flow.click(panelId, a) },
    { name: 'flow_type', description: 'Type text into element [n] (or the focused field). clear=true empties it first. enter=true presses Enter afterwards (submits a prompt: asks the user first).',
      inputSchema: { type: 'object', properties: { n, text: { type: 'string' }, clear: { type: 'boolean' }, enter: { type: 'boolean' } }, required: ['text'] }, call: (a) => flow.type(panelId, a) },
    { name: 'flow_scroll', description: 'Scroll the Flow page up or down.',
      inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down'] }, amount: { type: 'number' } } }, call: (a) => flow.scroll(panelId, a) },
    { name: 'flow_upload', description: 'Upload a file from Downloads into Flow: n = the upload/add-image button (or file input) from flow_look, file = absolute path inside Downloads.',
      inputSchema: { type: 'object', properties: { n, file: { type: 'string' } }, required: ['n', 'file'] }, call: (a) => flow.upload(panelId, a) },
    { name: 'flow_download', description: 'Click download element [n] and save the file into folder (absolute path you may write to, e.g. a product folder). Never overwrites: a taken name gets " (2)". Upscaled downloads ask the user first.',
      inputSchema: { type: 'object', properties: { n, folder: { type: 'string' } }, required: ['n', 'folder'] }, call: (a) => flow.download(panelId, a) },
    { name: 'flow_wait', description: 'Wait some seconds (max 600), or until some text appears on the Flow page (e.g. while a video renders).',
      inputSchema: { type: 'object', properties: { seconds: { type: 'number' }, text: { type: 'string' } } }, call: (a) => flow.wait(panelId, a) },
    { name: 'flow_open', description: 'Open a Flow address in the Flow window (only labs.google / flow.google.com), e.g. a project link.',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }, call: (a) => flow.navigate(panelId, a) },
  ];
}

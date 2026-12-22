// Codex as a helper block (12-22, experimental: built from OpenAI's documentation, not yet tried with a real account).
// Runs OpenAI's own unmodified program, `codex exec --json`, with the user's own ChatGPT sign-in, one run a message.
// Each account has its own CODEX_HOME folder. Always in Codex's read-only sandbox: it can read files on this PC and
// answer, but change nothing. It has no team tools, so its final answer goes back to the lead by itself.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isLimitText } from '../failover.mjs';

/** The real program, never a .cmd wrapper through a shell. */
export function findCodex(env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const exe = path.join(d, process.platform === 'win32' ? 'codex.exe' : 'codex');
    if (fs.existsSync(exe)) return { cmd: exe, pre: [] };
    const js = path.join(d, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'); // npm install -g on Windows
    if (fs.existsSync(js)) return { cmd: process.execPath, pre: [js], env: { ELECTRON_RUN_AS_NODE: '1' } };
  }
  return null;
}
export function codexArgs({ model, sessionId, cwd }) {
  const common = ['--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', ...(model ? ['-m', model] : [])];
  return sessionId ? ['exec', 'resume', ...common, sessionId, '-'] : ['exec', ...common, '-C', cwd, '-'];
}

export class CodexBackend {
  constructor(o) { Object.assign(this, { find: findCodex, spawn, ...o }); this.busy = false; this.sessionId = null; this.queue = []; this.child = null; this.told = false; }
  env(x) { return { ...process.env, ...(x?.env || {}), CODEX_HOME: this.configDir }; }
  authStatus() {
    const x = this.find();
    if (!x) return Promise.resolve({ loggedIn: false, error: 'Codex is not installed on this PC' });
    fs.mkdirSync(this.configDir, { recursive: true });
    return new Promise((done) => execFile(x.cmd, [...x.pre, 'login', 'status'], { env: this.env(x), windowsHide: true, timeout: 15000 }, (e) => done(e ? { loggedIn: false } : { loggedIn: true, email: 'ChatGPT account', authMethod: 'chatgpt' })));
  }
  openLoginWindow() {
    const x = this.find();
    if (!x) { this.emit('error', { text: 'Codex is not installed. Install it from developers.openai.com/codex, then restart Ensemble.' }); return; }
    fs.mkdirSync(this.configDir, { recursive: true });
    this.spawn(x.cmd, [...x.pre, 'login'], { env: this.env(x), windowsHide: true, stdio: 'ignore' }).on('error', (e) => this.emit('error', { text: e.message })); // opens the browser itself
  }
  start() {}
  async usage() { return null; } // Codex does not report what is left; its replacement starts when the limit is hit
  async setModel(m) { this.model = m; }
  canResume(sid) { return /^[\w-]{8,80}$/.test(sid || ''); }
  restart(p) { this.appendPrompt = p; this.told = false; }
  async interrupt() { this.stop(); }
  stop() { this.queue = []; const c = this.child; this.child = null; try { c?.kill(); } catch {} this.setBusy(false); }
  send(text) { this.queue.push(String(text)); if (!this.child) this.next(); }
  next() {
    const text = this.queue.shift();
    if (text === undefined) { this.setBusy(false); return; }
    const x = this.find();
    if (!x) { this.queue = []; this.emit('error', { text: 'Codex is not installed on this PC.' }); this.setBusy(false); return; }
    this.setBusy(true);
    const t0 = Date.now(), prompt = this.told ? text : `${this.appendPrompt}\n\n---\n\n${text}`;
    let left = '', err = '', last = '', failed = '', usage = {};
    const c = this.child = this.spawn(x.cmd, [...x.pre, ...codexArgs({ model: this.model, sessionId: this.sessionId, cwd: this.cwd })], { env: this.env(x), cwd: this.cwd, windowsHide: true });
    const line = (l) => {
      let e; try { e = JSON.parse(l); } catch { return; }
      const it = e.item || {};
      if (e.type === 'thread.started' && e.thread_id) { this.sessionId = e.thread_id; this.emit('init', { sessionId: e.thread_id, model: this.model }); }
      else if (e.type === 'item.started' && it.type === 'command_execution') this.emit('assistant', { blocks: [{ type: 'tool_use', id: it.id, name: 'command', input: { command: String(it.command || '') } }] });
      else if (e.type === 'item.completed' && it.type === 'command_execution') this.emit('tool_result', { id: it.id, text: String(it.aggregated_output || '').slice(0, 4000), isError: !!it.exit_code });
      else if (e.type === 'item.completed' && it.type === 'agent_message') { last = String(it.text || ''); this.emit('assistant', { blocks: [{ type: 'text', text: last }] }); }
      else if (e.type === 'turn.completed') { const u = e.usage || {}; usage = { input_tokens: Math.max(0, (u.input_tokens || 0) - (u.cached_input_tokens || 0)), cache_read_input_tokens: u.cached_input_tokens || 0, output_tokens: u.output_tokens || 0 }; }
      else if (e.type === 'turn.failed' || e.type === 'error') failed = String(e.error?.message || e.message || 'Codex stopped with an error');
    };
    c.stdout?.setEncoding?.('utf8'); c.stderr?.setEncoding?.('utf8');
    c.stdout?.on('data', (d) => { left += d; const ls = left.split('\n'); left = ls.pop(); ls.forEach(line); });
    c.stderr?.on('data', (d) => { err = (err + d).slice(-2000); });
    c.stdin?.on('error', () => {}); c.stdin?.end(prompt);
    let ended = false;
    const end = (code, why) => {
      if (ended || this.child !== c) return; // stopped by the user
      ended = true; if (left.trim()) line(left);
      this.child = null;
      const bad = why || failed || (code ? err.trim().split('\n').pop() || `Codex ended with code ${code}` : '');
      if (!bad) this.told = true;
      const more = this.queue.length > 0;
      if (bad && isLimitText(bad)) { const pending = [text, ...this.queue.splice(0)]; this.setBusy(false); this.emit('limit', { reason: bad, sure: true, resetsAt: null, pending }); this.emit('result', { isError: true, subtype: 'limit', usage, ms: Date.now() - t0 }); return; }
      if (bad) this.emit('error', { text: `Codex: ${bad}` });
      if (!more) this.setBusy(false);
      this.emit('result', { isError: !!bad, subtype: bad ? 'error' : undefined, usage, ms: Date.now() - t0 });
      this.autoReply?.(bad ? `I could not do this: ${bad}` : last || '(no answer)');
      if (more) this.next();
    };
    c.on('error', (e) => end(1, e.message)); c.on('close', (code) => end(code));
  }
  setBusy(b) { if (this.busy !== b) { this.busy = b; this.emit('busy', { busy: b }); } }
  emit(type, data) { this.onEvent({ panel: this.id, type, ...data }); }
}

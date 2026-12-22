// Gemini panel engine: Gemini CLI in ACP mode (JSON-RPC over stdio), signed in with the user's Google account.
// Same public surface as ClaudeBackend: start(), send(text), interrupt(), stop(), restart(p), setModel(m),
// authStatus(), openLoginWindow(), canResume(id) + events via onEvent (delta / assistant / tool_result / result / busy …).
//
// Safety: Ensemble tells Gemini it can read and write files *through the app* (ACP fs proxy), so every
// fs/read_text_file and fs/write_text_file inside the workspace comes here and passes the same policy as Claude
// (canUseTool). Tools that need confirmation (shell, edits, web fetch, MCP) arrive as session/request_permission
// and pass the policy too. Gemini's own file tools refuse paths outside the workspace (Downloads).
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fromAgyUsage } from '../usage.mjs';
import { isLimitText } from '../failover.mjs';

const require = createRequire(import.meta.url);

export function geminiEntry() {
  return path.join(path.dirname(require.resolve('@google/gemini-cli/package.json')), 'bundle', 'gemini.js');
}

/** Environment for the Gemini engine: its own login folder; stray API keys removed so the Google sign-in is used. */
export function geminiEnv(home) {
  const env = { ...process.env, GEMINI_CLI_HOME: home, ELECTRON_RUN_AS_NODE: '1' };
  for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GENAI_USE_GCA', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_APPLICATION_CREDENTIALS']) delete env[k];
  return env;
}

// ---- Antigravity CLI (agy) — Google's replacement for Gemini CLI on personal Google AI plans ----
// Login lives in Windows Credential Manager (target "gemini:antigravity-unified"), conversations in
// ~\.gemini\antigravity-cli\conversations\<id>.db, settings in ~\.gemini\antigravity-cli\settings.json.
export const AGY_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli');
export function agyExe() { return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe'); }
export function agyEnv() {
  const env = { ...process.env };
  for (const k of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AGY_ADC_AUTH', 'GOOGLE_GEMINI_BASE_URL', 'ELECTRON_RUN_AS_NODE']) delete env[k];
  return env;
}
/** Paid "AI credits" stay off: only the plan's own allowance is used. */
export function agyNoPaidCredits(dir = AGY_DIR) {
  const f = path.join(dir, 'settings.json');
  let s = {};
  try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
  if (s.useG1Credits !== false || s.modelProvider) {
    s.useG1Credits = false; delete s.modelProvider;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, JSON.stringify(s, null, 2) + '\n');
  }
}
function agyLoggedIn() {
  return new Promise((resolve) => {
    execFile('cmdkey', ['/list:gemini:antigravity-unified'], { windowsHide: true }, (err, out) => resolve(!err && /antigravity-unified/i.test(String(out))));
  });
}

/** Newline-delimited JSON-RPC 2.0 over a child's stdio. */
class Rpc {
  constructor(child, { onRequest, onNotify, onLog }) {
    this.child = child; this.seq = 0; this.pending = new Map(); this.buf = '';
    this.onRequest = onRequest; this.onNotify = onNotify;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { onLog?.(line); continue; }
        this.dispatch(m);
      }
    });
  }
  write(m) { try { this.child.stdin.write(JSON.stringify(m) + '\n'); } catch {} }
  request(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject, method }); this.write({ jsonrpc: '2.0', id, method, params }); });
  }
  notify(method, params) { this.write({ jsonrpc: '2.0', method, params }); }
  async dispatch(m) {
    if (m.id != null && (m.result !== undefined || m.error) && !m.method) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) { const e = new Error(m.error.message || 'error'); e.code = m.error.code; e.data = m.error.data; p.reject(e); } else p.resolve(m.result);
      return;
    }
    if (m.method && m.id != null) {
      try { this.write({ jsonrpc: '2.0', id: m.id, result: (await this.onRequest(m.method, m.params || {})) ?? null }); }
      catch (e) { this.write({ jsonrpc: '2.0', id: m.id, error: { code: e.code || -32000, message: e.message || String(e) } }); }
      return;
    }
    if (m.method) this.onNotify(m.method, m.params || {});
  }
  failAll(err) { for (const p of this.pending.values()) p.reject(err); this.pending.clear(); }
}

// agy titles its MCP tools "MCP Tool <name>" (seen live 12-14): use the real name (flow_look, send_to…), not "MCP".
const toolName = (kind, title) => { const mcp = /^MCP Tool (\S+)/.exec(String(title || '')); if (mcp) return mcp[1];
  return ({ execute: 'Shell', read: 'ReadFile', edit: 'Edit', search: 'Search', fetch: 'WebFetch', delete: 'Delete', move: 'Move', think: 'Think' }[kind] || String(title || 'tool').split(/[\s(]/)[0] || 'tool'); };
const winPath = (p) => path.resolve(String(p || '')).toLowerCase();

export class GeminiBackend {
  /**
   * @param {object} o  same as ClaudeBackend: id, configDir (= GEMINI_CLI_HOME), cwd, model, appendPrompt, canUseTool, onEvent,
   *                    makeMcpServers() -> ACP mcpServers list, agentCommand (tests: [cmd, ...args] instead of gemini --acp)
   */
  constructor(o) {
    Object.assign(this, o);
    this.busy = false; this.sessionId = null; this.proc = null; this.ready = null;
    this.queue = []; this.running = false; this.text = ''; this.seen = new Set(); this.done = new Set();
    this.approvedWrites = new Set(); this.notes = []; this.loading = false;
  }

  get geminiDir() { return path.join(this.configDir, '.gemini'); }
  /** 'agy' = Antigravity CLI (Google AI Pro/Ultra plans, current); 'gemini-cli' = old Gemini CLI (API-key / business use). */
  get isAgy() { return this.engine === 'agy'; }
  engineCommand() { return this.isAgy ? [agyExe(), 'acp'] : [process.execPath, geminiEntry(), '--acp']; }
  engineEnv() { return this.isAgy ? agyEnv() : geminiEnv(this.configDir); }

  /** Usage meter (session 4): Antigravity's 5-hour and weekly allowance (`agy usage --json`; no tokens spent). */
  usage() {
    if (!this.isAgy || this.agentCommand || !fs.existsSync(agyExe())) return Promise.resolve(null);
    return new Promise((resolve) => {
      execFile(agyExe(), ['usage', '--json'], { env: agyEnv(), cwd: this.cwd, timeout: 30000, windowsHide: true }, (err, out) => {
        if (err) { resolve({ windows: [], at: Date.now(), error: 'agy usage failed' }); return; }
        try { resolve(fromAgyUsage(JSON.parse(String(out)))); } catch { resolve({ windows: [], at: Date.now(), error: 'agy usage: unreadable answer' }); }
      });
    });
  }

  // ---- sign-in ----
  authStatus() {
    if (this.isAgy && !this.agentCommand) {
      if (!fs.existsSync(agyExe())) return Promise.resolve({ loggedIn: false, error: 'Antigravity CLI is not installed (see README, Gemini)' });
      return agyLoggedIn().then((ok) => ok ? { loggedIn: true, email: this.email || 'Google account', authMethod: 'google' } : { loggedIn: false });
    }
    try {
      const has = fs.existsSync(path.join(this.geminiDir, 'oauth_creds.json'));
      let email = '';
      try { email = JSON.parse(fs.readFileSync(path.join(this.geminiDir, 'google_accounts.json'), 'utf8')).active || ''; } catch {}
      return Promise.resolve(has ? { loggedIn: true, email: email || 'Google account', authMethod: 'google' } : { loggedIn: false });
    } catch (e) { return Promise.resolve({ loggedIn: false, error: e.message }); }
  }

  /**
   * Sign in: a short-lived engine (no console window) is asked to "Log in with Google" over ACP; it opens the Google
   * page in your default browser and waits for you (up to 10 min). The link is also shown in the panel, in case the
   * browser does not come up. (A console window does not work: Electron's program cannot draw in a console.)
   */
  async openLoginWindow() {
    if (this.loginProc) { this.emit('notice', { text: 'Google sign-in is already waiting in your browser.' }); return; }
    this.prepareHome();
    const [cmd, ...args] = this.loginCommand || this.engineCommand();
    const child = spawn(cmd, args, { cwd: this.cwd, env: this.loginCommand ? { ...process.env } : this.engineEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.loginProc = child;
    let shown = false;
    const findLink = (s) => {
      const m = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/.exec(String(s));
      if (m && !shown) { shown = true; this.emit('login-link', { url: m[0] }); }
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', findLink);
    const rpc = new Rpc(child, { onRequest: async () => { throw new Error('not during sign-in'); }, onNotify: (m, p) => findLink(JSON.stringify(p)), onLog: findLink });
    const end = () => { if (this.loginProc === child) this.loginProc = null; try { child.kill(); } catch {} };
    child.on('exit', () => { if (this.loginProc === child) this.loginProc = null; });
    try {
      await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'ensemble', version: '0.1.0' } });
      this.emit('notice', { text: 'Opening Google sign-in in your browser… Sign in with the Google account that has Gemini Pro, then come back here.' });
      await Promise.race([
        rpc.request('authenticate', { methodId: 'oauth-personal' }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('no sign-in within 10 minutes')), this.loginTimeout || 600000)),
      ]);
      end();
      const st = await this.authStatus();
      this.emit('notice', { text: st.loggedIn ? `Gemini signed in${st.email ? ' as ' + st.email : ''}.` : 'Sign-in finished, but no login was saved. Try Sign in again.' });
      return st;
    } catch (e) {
      end();
      this.emit('error', { text: 'Gemini sign-in did not finish: ' + e.message });
      return { loggedIn: false };
    }
  }

  /** Login settings + the role prompt (GEMINI.md = Gemini's global memory file inside its own home). */
  prepareHome() {
    if (this.isAgy) { if (!this.agentCommand) agyNoPaidCredits(); return; } // role prompt goes with the first message instead
    fs.mkdirSync(this.geminiDir, { recursive: true });
    const f = path.join(this.geminiDir, 'settings.json');
    let s = {};
    try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    s.security = { ...(s.security || {}), auth: { ...(s.security?.auth || {}), selectedType: 'oauth-personal' } };
    s.privacy = { ...(s.privacy || {}), usageStatisticsEnabled: false };
    fs.writeFileSync(f, JSON.stringify(s, null, 2));
    if (this.appendPrompt) fs.writeFileSync(path.join(this.geminiDir, 'GEMINI.md'), this.appendPrompt);
  }

  /** Gemini keeps chats as <home>\.gemini\tmp\<project>\chats\session-…-<first 8 of id>.json */
  canResume(sid) {
    if (!sid || !/^[\w-]{8,80}$/.test(sid)) return false;
    if (this.isAgy) return fs.existsSync(path.join(this.agyDir || AGY_DIR, 'conversations', sid + '.db'));
    try {
      const tmp = path.join(this.geminiDir, 'tmp');
      for (const d of fs.readdirSync(tmp)) {
        const chats = path.join(tmp, d, 'chats');
        if (!fs.existsSync(chats)) continue;
        for (const f of fs.readdirSync(chats)) {
          if (!f.includes(sid.slice(0, 8))) continue;
          try { if (fs.readFileSync(path.join(chats, f), 'utf8').includes(sid)) return true; } catch {}
        }
      }
    } catch {}
    return false;
  }

  // ---- engine ----
  start() {
    if (this.ready) return this.ready;
    this.ready = this.boot().catch((e) => {
      const msg = /auth/i.test(e.message) ? `Gemini is not signed in (${e.message}). Click "Sign in" on this panel.` : `Gemini engine failed to start: ${e.message}`;
      this.emit('error', { text: msg });
      this.kill();
      throw e;
    });
    this.ready.catch(() => {});
    return this.ready;
  }

  async boot() {
    if (!this.agentCommand) {
      // Without a saved Google login the engine would start a browser login on its own and wait: never do that silently.
      if (!(await this.authStatus()).loggedIn) throw new Error('auth: no Google sign-in saved yet');
      this.prepareHome();
    }
    if (this.agentCommand && this.isAgy) this.prepareHome();
    const [cmd, ...args] = this.agentCommand || this.engineCommand();
    const child = spawn(cmd, args, { cwd: this.cwd, env: this.agentCommand ? { ...process.env } : this.engineEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = child;
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => this.emit('log', { text: String(d) }));
    child.on('exit', (code) => {
      if (this.proc !== child) return;
      this.rpc?.failAll(new Error(`Gemini engine stopped (exit ${code})`));
      this.proc = null; this.ready = null; this.queue = []; this.running = false;
      if (!this.stopping) this.emit('error', { text: `The Gemini engine stopped (exit code ${code}). Send a message to start it again.` });
      this.setBusy(false);
    });
    child.on('error', (e) => this.emit('error', { text: 'Could not start Gemini: ' + e.message }));
    this.rpc = new Rpc(child, { onRequest: (m, p) => this.onRequest(m, p), onNotify: (m, p) => this.onNotify(m, p), onLog: (t) => this.emit('log', { text: t }) });

    // Start-up steps get a time limit (an expired login could otherwise wait for a browser forever).
    const limit = (p, what, ms = this.startTimeout || 90000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s (auth may need a new Sign in)`)), ms))]);
    const init = await limit(this.rpc.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
      clientInfo: { name: 'ensemble', title: 'Ensemble', version: '0.1.0' },
    }), 'Gemini start-up');
    this.agentInfo = init?.agentInfo;
    const params = { cwd: this.cwd, mcpServers: this.makeMcpServers ? this.makeMcpServers() : [] };
    let r = null;
    if (this.sessionId) {
      this.loading = true; // the agent replays the old chat as updates: the window already shows it from history
      try { r = await limit(this.rpc.request('session/load', { sessionId: this.sessionId, ...params }), 'Reopening the Gemini conversation'); }
      catch (e) { this.emit('notice', { text: `Gemini could not reopen its earlier conversation (${e.message}); starting a fresh one.` }); this.sessionId = null; }
      finally { this.loading = false; }
    }
    if (!this.sessionId) {
      r = await limit(this.rpc.request('session/new', params), 'Gemini sign-in check');
      this.sessionId = r.sessionId;
    }
    this.rolePending = this.isAgy && !!this.appendPrompt; // Antigravity: the role prompt rides on the next message
    const models = r?.models;
    this.emit('init', { sessionId: this.sessionId, model: models?.currentModelId });
    const st = await this.authStatus();
    this.emit('info', {
      account: { email: st.email || 'Google account', subscriptionType: this.isAgy ? 'Gemini · Antigravity' : 'Gemini' },
      models: (models?.availableModels || []).map((m) => ({ value: m.modelId, displayName: m.name || m.modelId })),
    });
    if (this.model && models?.currentModelId && this.model !== models.currentModelId) await this.applyModel();
  }

  async applyModel() {
    try { await this.rpc.request('session/set_model', { sessionId: this.sessionId, modelId: this.model }); }
    catch (e) { this.emit('notice', { text: `Model "${this.model}" could not be set: ${e.message}` }); }
  }

  send(text) {
    this.autoContinues = 0; this.userCancelled = false;
    this.setBusy(true);
    this.queue.push(String(text));
    this.pump();
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        let text = this.queue.shift();
        const orig = text; // failover (session 5): what to hand on if the allowance runs out mid-turn
        try { await this.start(); } catch { this.queue = []; break; }
        if (this.notes.length) { text = this.notes.splice(0).join('\n') + '\n\n' + text; }
        if (this.rolePending) { this.rolePending = false; text = `[Ensemble role instructions - follow them for this whole conversation; they replace any earlier role instructions]\n${this.appendPrompt}\n[End of role instructions]\n\n${text}`; }
        const t0 = Date.now();
        this.text = '';
        let r;
        try { r = await this.rpc.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] }); }
        catch (e) {
          const said = this.text;
          this.flushText(); this.emit('error', { text: 'Gemini: ' + e.message });
          if (isLimitText(e.message) || isLimitText(said)) this.emit('limit', { reason: e.message, pending: [orig, ...this.queue.splice(0)] });
          this.emit('result', { isError: true, subtype: 'error', usage: {}, ms: Date.now() - t0 });
          continue;
        }
        if (!['end_turn', 'cancelled'].includes(r?.stopReason) && isLimitText(this.text)) {
          this.flushText();
          this.emit('limit', { reason: 'Gemini stopped: allowance used up', pending: [orig, ...this.queue.splice(0)] });
        }
        this.flushText();
        // agy cancels the whole turn when a permission is rejected. Claude would read the refusal and carry on,
        // so give Gemini the same chance: one automatic follow-up with the refusal note (at most 3 in a row).
        if (this.stalledByRefusal && !this.userCancelled && this.autoContinues < 3) {
          this.autoContinues++;
          this.queue.unshift('[Ensemble: the action above was refused (see the note). Continue your task without it, or explain in one line why you cannot. Do not retry the refused action.]');
          this.emit('notice', { text: 'Gemini stopped after the refusal; Ensemble told it why and asked it to carry on.' });
        }
        this.stalledByRefusal = false;
        const u = r?.usage || {};
        this.emit('result', {
          isError: !['end_turn', 'cancelled'].includes(r?.stopReason), subtype: r?.stopReason, ms: Date.now() - t0,
          usage: { input_tokens: u.inputTokens || 0, output_tokens: u.outputTokens || 0, cache_read_input_tokens: u.cachedReadTokens || 0 },
        });
      }
    } finally {
      this.running = false;
      if (!this.queue.length) this.setBusy(false);
    }
  }

  flushText() {
    if (this.text.trim()) this.emit('assistant', { blocks: [{ type: 'text', text: this.text }] });
    this.text = '';
  }

  async interrupt() {
    this.queue = []; this.userCancelled = true;
    if (this.rpc && this.sessionId) this.rpc.notify('session/cancel', { sessionId: this.sessionId });
    if (!this.running) this.setBusy(false);
  }

  async setModel(model) {
    this.model = model;
    if (this.rpc && this.sessionId) await this.applyModel();
  }

  /** Role swap: new GEMINI.md, same conversation (session/load). */
  restart(appendPrompt) {
    this.appendPrompt = appendPrompt;
    const was = !!this.proc;
    this.stop();
    if (was) this.start().catch(() => {});
  }

  kill() {
    const p = this.proc;
    this.proc = null; this.ready = null; this.rpc?.failAll(new Error('stopped')); this.rpc = null;
    if (p) { this.stopping = true; try { p.kill(); } catch {} setTimeout(() => { this.stopping = false; }, 500); }
  }

  stop() {
    this.queue = []; this.running = false;
    this.kill();
    this.setBusy(false);
  }

  // ---- requests from the agent ----
  async onRequest(method, p) {
    if (method === 'fs/read_text_file') {
      const r = await this.canUseTool('Read', { file_path: p.path }, { toolUseID: `gemini-read-${Date.now()}` });
      if (r.behavior !== 'allow') throw Object.assign(new Error(r.message || 'Refused by Ensemble.'), { code: -32000 });
      let text;
      try { text = fs.readFileSync(p.path, 'utf8'); } catch (e) { throw Object.assign(new Error(e.code === 'ENOENT' ? `Resource not found: ${p.path}` : e.message), { code: -32002 }); }
      if (p.line || p.limit) {
        const lines = text.split('\n');
        const from = Math.max(0, (p.line || 1) - 1);
        text = lines.slice(from, p.limit ? from + p.limit : undefined).join('\n');
      }
      return { content: text };
    }
    if (method === 'fs/write_text_file') {
      const key = winPath(p.path);
      if (this.approvedWrites.has(key)) this.approvedWrites.delete(key); // already checked (and maybe approved by you) a moment ago
      else {
        const r = await this.canUseTool('Write', { file_path: p.path, content: p.content }, { toolUseID: `gemini-write-${Date.now()}` });
        if (r.behavior !== 'allow') throw Object.assign(new Error(r.message || 'Refused by Ensemble.'), { code: -32000 });
      }
      fs.mkdirSync(path.dirname(p.path), { recursive: true });
      fs.writeFileSync(p.path, p.content ?? '');
      return null;
    }
    if (method === 'session/request_permission') return this.permission(p);
    throw Object.assign(new Error(`Method not supported by Ensemble: ${method}`), { code: -32601 });
  }

  /** Map Gemini's confirmation to the policy's tool names, decide, and answer with an allow / reject option. */
  async permission({ toolCall = {}, options = [] }) {
    const tc = toolCall;
    const raw = tc.rawInput || tc.args || {};
    const OURS = /^(send_to_partner|send_to|ask_user|web_read|flow_(look|click|type|scroll|upload|download|wait|open))$/;
    const relay = /(?:^|[_.:-])(send_to_partner|send_to|ask_user|web_read|flow_[a-z]+)$/.exec(String(tc.name || ''));
    // agy asks for MCP tools as kind "execute" with the title "MCP Tool <name>" (no server name, no CommandLine).
    // Only Ensemble's own MCP server is registered with agy, but only Ensemble's tool names are mapped to it.
    // (The Flow tools check credits, uploads and downloads themselves.)
    const agyMcp = !raw.CommandLine && /^MCP Tool (\S+)$/.exec(String(tc.title || '').trim());
    const mcp = tc._meta?.['gemini-cli']?.mcp || (relay && OURS.test(relay[1]) && { server_name: 'ensemble', tool_name: relay[1] })
      || (agyMcp && { server_name: OURS.test(agyMcp[1]) ? 'ensemble' : 'unknown', tool_name: agyMcp[1] });
    const diff = (tc.content || []).find((c) => c.type === 'diff');
    const loc = tc.locations?.[0]?.path;
    let tool, input;
    if (mcp) {
      tool = mcp.server_name === 'ensemble' ? `mcp__tandem__${mcp.tool_name}` : `mcp__${mcp.server_name}__${mcp.tool_name}`;
      input = { title: tc.title };
    } else if (tc.kind === 'edit' && diff) {
      tool = diff.oldText ? 'Edit' : 'Write';
      input = { file_path: diff.path, content: diff.newText };
    } else if (tc.kind === 'edit' && (raw.Path || raw.TargetFile || loc)) {
      tool = 'Write'; input = { file_path: raw.Path || raw.TargetFile || loc, content: raw.Content ?? raw.CodeContent ?? '' };
    } else if (tc.kind === 'execute') {
      tool = 'PowerShell'; input = { command: String(raw.CommandLine || raw.command || tc.title || '') };
    } else if (tc.kind === 'fetch') {
      tool = 'WebFetch'; input = { url: String(tc.title || ''), file_path: undefined };
    } else if ((tc.kind === 'read' || tc.kind === 'search') && (loc || raw.Path)) {
      tool = 'Read'; input = { file_path: raw.Path || loc };
    } else {
      tool = `Gemini ${tc.kind || 'tool'}`; input = { title: tc.title, locations: (tc.locations || []).map((l) => l.path) };
    }
    const r = await this.canUseTool(tool, input, { toolUseID: tc.toolCallId });
    const pick = (kinds) => options.find((o) => kinds.includes(o.kind));
    if (r.behavior === 'allow') {
      if (diff && (tool === 'Write' || tool === 'Edit')) this.approvedWrites.add(winPath(diff.path));
      const o = pick(['allow_once']) || pick(['allow_always']);
      return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
    }
    const why = r.message || 'Refused by Ensemble.';
    this.notes.push(`[Note from Ensemble: your earlier action "${String(tc.title || tool).slice(0, 120)}" was refused: ${why}]`);
    this.emit('notice', { text: `Refused for Gemini: ${why}` });
    this.stalledByRefusal = true;
    const o = pick(['reject_once']) || pick(['reject_always']);
    return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } };
  }

  onNotify(method, p) {
    if (method !== 'session/update' || this.loading) return;
    const u = p.update || {};
    switch (u.sessionUpdate) {
      case 'agent_message_chunk':
        if (u.content?.type === 'text' && u.content.text) { this.stalledByRefusal = false; this.text += u.content.text; this.emit('delta', { text: u.content.text }); }
        break;
      case 'tool_call': {
        if (this.seen.has(u.toolCallId)) break;
        this.seen.add(u.toolCallId);
        this.stalledByRefusal = false;
        this.flushText();
        const input = { description: u.title };
        if (u.locations?.[0]?.path) input.path = u.locations[0].path;
        this.emit('assistant', { blocks: [{ type: 'tool_use', id: u.toolCallId, name: toolName(u.kind, u.title), input }] });
        if (u.status === 'completed' || u.status === 'failed') this.toolDone(u);
        break;
      }
      case 'tool_call_update':
        if (u.status === 'completed' || u.status === 'failed') this.toolDone(u);
        break;
    }
  }

  toolDone(u) {
    if (this.done.has(u.toolCallId)) return;
    this.done.add(u.toolCallId);
    const text = (u.content || []).map((c) => c.type === 'diff' ? `(edited ${c.path})` : c.content?.text || '').filter(Boolean).join('\n');
    this.emit('tool_result', { id: u.toolCallId, text: text.slice(0, 4000), isError: u.status === 'failed' });
  }

  setBusy(b) { if (this.busy !== b) { this.busy = b; this.emit('busy', { busy: b }); } }
  emit(type, data) { this.onEvent({ panel: this.id, type, ...data }); }
}

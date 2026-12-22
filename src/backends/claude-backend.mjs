// One Claude account = one ClaudeBackend.
// Each account has its own config folder (CLAUDE_CONFIG_DIR) and its own API key.
// Any future backend (e.g. Ollama) only needs the same public surface:
//   start(), send(text), interrupt(), stop(), setModel(m), status()  + emits events via onEvent.
import { query } from '@anthropic-ai/claude-agent-sdk';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fromClaudeRateLimits, mergeClaudeRateEvent } from '../usage.mjs';
import { isLimitText } from '../failover.mjs';
import { messageKind } from '../usage-log.mjs';

const require = createRequire(import.meta.url);

export function claudeExePath() {
  const pkg = require.resolve('@anthropic-ai/claude-agent-sdk-win32-x64/package.json');
  return path.join(path.dirname(pkg), 'claude.exe');
}

/** Claude runs on an Anthropic API key only. Any other Claude sign-in on this PC is left out on purpose. */
function profileEnv(configDir, key) {
  const env = { ...process.env, CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_API_KEY: key };
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  return env;
}

// Async queue that feeds user messages into a long-lived query() (streaming input mode).
class InputQueue {
  constructor() { this.items = []; this.waiters = []; this.closed = false; }
  push(v) {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: v, done: false }); else this.items.push(v);
  }
  close() {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }
  [Symbol.asyncIterator]() {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift(), done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => this.waiters.push(r));
      },
      return: () => { this.close(); return Promise.resolve({ value: undefined, done: true }); },
    };
  }
}

export class ClaudeBackend {
  /**
   * @param {object} o
   * @param {string} o.id           'max' | 'pro'
   * @param {string} o.configDir    profile folder for this account
   * @param {string} o.cwd          working folder (Downloads)
   * @param {string} o.model        model alias or id
   * @param {string} o.appendPrompt extra system prompt text
   * @param {Function} o.canUseTool permission callback (policy lives in main)
   * @param {Function} o.onEvent    (event) => void, sent to the window
   */
  constructor(o) {
    Object.assign(this, o);
    this.q = null;
    this.input = null;
    this.busy = false;
    this.sessionId = null;
    this.inFlight = []; // messages sent and not finished yet (failover resends them on the next account)
    // Usage log (12-15): what came in since the last API call, tool names by id, subagent types by Agent tool id.
    this.feed = []; this.toolNames = new Map(); this.subOf = new Map(); this.seenMsg = new Set(); this.curMsg = null;
  }

  /** Usage log: one API call (or a piece of one) with its token counts and what caused it. */
  noteCall(msg, sub) {
    if (!msg?.id || !msg.usage) return;
    const first = !this.seenMsg.has(msg.id);
    if (first) { this.seenMsg.add(msg.id); if (this.seenMsg.size > 500) this.seenMsg = new Set([...this.seenMsg].slice(-200)); }
    const tools = (msg.content || []).filter((b) => b.type === 'tool_use').map((b) => b.name);
    for (const b of msg.content || []) if (b.type === 'tool_use') {
      this.toolNames.set(b.id, b.name);
      if (/^(Agent|Task)$/.test(b.name)) this.subOf.set(b.id, b.input?.subagent_type || 'general');
    }
    if (this.toolNames.size > 2000) this.toolNames = new Map([...this.toolNames].slice(-500));
    let feed = [];
    if (first && !sub) { feed = this.feed; this.feed = []; }
    this.emit('call', { msgId: msg.id, model: msg.model || '', usage: msg.usage, tools, feed, sub: sub ? (this.subOf.get(sub) || 'subagent') : '' });
  }

  // --- API key (o.apiKey: () => string, kept by main.mjs) ---
  key() { return this.apiKey?.() || ''; }
  async authStatus() { return this.key() ? { loggedIn: true, authMethod: 'API key' } : { loggedIn: false, error: 'No Anthropic API key yet.' }; }

  // --- chat session ---
  start() {
    if (this.q) return;
    if (!this.key()) { this.emit('error', { text: 'This Claude account has no Anthropic API key yet. Add one with "Add key".' }); return; }
    this.input = new InputQueue();
    const abort = new AbortController();
    this.abort = abort;
    this.q = query({
      prompt: this.input,
      options: {
        cwd: this.cwd,
        env: profileEnv(this.configDir, this.key()),
        pathToClaudeCodeExecutable: claudeExePath(),
        model: this.model || undefined,
        includePartialMessages: true,
        permissionMode: 'default',
        canUseTool: this.canUseTool,
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: this.appendPrompt },
        // A fresh server instance per start(): an MCP server can only be connected once.
        mcpServers: this.makeMcpServers ? this.makeMcpServers() : undefined,
        extraArgs: this.chrome ? { chrome: null } : undefined,
        // Lean setup (main.mjs leanSetup): only the built-in tools / skills Ensemble uses. Omitted = engine defaults.
        ...(this.tools ? { tools: this.tools } : {}),
        ...(this.skills ? { skills: this.skills } : {}),
        abortController: abort,
        resume: this.sessionId || undefined,
        stderr: (d) => this.emit('log', { text: String(d) }),
      },
    });
    this.pump(this.q);
    this.loadInfo();
  }

  async loadInfo() {
    try {
      const [acct, models] = await Promise.all([this.q.accountInfo(), this.q.supportedModels()]);
      this.emit('info', { account: acct, models });
    } catch (e) { this.emit('log', { text: 'info failed: ' + e.message }); }
  }

  async pump(q) {
    try {
      for await (const m of q) this.handle(m);
    } catch (e) {
      if (!String(e.message).match(/abort/i)) this.emit('error', { text: e.message });
    } finally {
      if (this.q === q) { this.q = null; this.input = null; this.setBusy(false); }
    }
  }

  handle(m) {
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') {
          this.sessionId = m.session_id;
          this.emit('init', { model: m.model, tools: m.tools, mcp: m.mcp_servers, sessionId: m.session_id });
        }
        break;
      case 'stream_event': {
        const ev = m.event;
        if (m.parent_tool_use_id) break; // subagent chatter: skip live text
        // Usage log: the final output count arrives with message_delta (no id there, so remember the open message)
        if (ev?.type === 'message_start' && ev.message) { this.curMsg = ev.message.id; this.noteCall(ev.message, null); }
        if (ev?.type === 'message_delta' && ev.usage && this.curMsg) this.noteCall({ id: this.curMsg, usage: ev.usage, content: [] }, null);
        if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') this.emit('delta', { text: ev.delta.text });
        break;
      }
      case 'assistant':
        for (const x of m.message?.content || []) if (x.type === 'tool_use' && /^mcp__claude-in-chrome__(read_page|find|browser_batch)$/.test(x.name)) (this.pageReads ??= new Map()).set(x.id, x);
        // Failover (session 5): the engine marks "your plan's limit is used up" on the reply.
        if (!m.parent_tool_use_id && (m.error === 'rate_limit' || m.error === 'billing_error')) {
          const t = (m.message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join(' ');
          this.limitSignal = { ...(this.limitSignal || {}), reason: t || m.error, error: m.error };
        }
        this.noteCall(m.message, m.parent_tool_use_id || null);
        this.emit('assistant', { blocks: m.message.content, sub: !!m.parent_tool_use_id });
        break;
      case 'user': {
        const c = m.message?.content;
        if (Array.isArray(c)) {
          for (const b of c) if (b.type === 'tool_result') {
            // Page listings in full (subagents' too), for the click rules in chrome-guard.mjs.
            const read = this.pageReads?.get(b.tool_use_id);
            if (read) {
              this.pageReads.delete(b.tool_use_id);
              if (!b.is_error) this.canUseTool?.sawResult?.(read.name, read.input, Array.isArray(b.content) ? b.content.map((x) => x.text || '') : [String(b.content ?? '')]);
            }
            const text = Array.isArray(b.content) ? b.content.map((x) => x.text || '').join('\n') : String(b.content ?? '');
            if (!m.parent_tool_use_id) this.feed.push({ tool: this.toolNames.get(b.tool_use_id) || 'unknown', chars: text.length,
              images: Array.isArray(b.content) ? b.content.filter((x) => x.type === 'image').length : 0 });
            this.emit('tool_result', { id: b.tool_use_id, text: text.slice(0, 4000), isError: !!b.is_error });
          }
        }
        break;
      }
      case 'result': {
        this.setBusy(false);
        const sig = this.limitSignal;
        this.limitSignal = null;
        if (sig || (m.is_error && isLimitText(m.result))) {
          // Everything sent but not finished goes to the next account (the engine would fail each one in turn).
          const pending = this.inFlight.splice(0);
          this.emit('limit', { reason: sig?.reason || m.result, sure: !!sig?.rejected, resetsAt: sig?.resetsAt || null, pending });
        } else this.inFlight.shift();
        this.emit('result', {
          isError: m.is_error, subtype: m.subtype, usage: m.usage, cost: m.total_cost_usd,
          turns: m.num_turns, ms: m.duration_ms, text: m.result,
        });
        break;
      }
      case 'rate_limit_event':
        if (m.rate_limit_info?.status === 'rejected') {
          const r = m.rate_limit_info.resetsAt;
          this.limitSignal = { ...(this.limitSignal || {}), rejected: true, resetsAt: r ? r * (r < 1e12 ? 1000 : 1) : null, reason: this.limitSignal?.reason || `limit reached (${m.rate_limit_info.rateLimitType || 'plan'})` };
        }
        this.lastUsage = mergeClaudeRateEvent(this.lastUsage, m.rate_limit_info);
        this.emit('usage', this.lastUsage);
        break;
    }
  }

  // images (12-16): picture attachments as image content blocks, so Claude sees them directly (the path note stays in text)
  send(text, images = []) {
    if (!this.q) this.start();
    if (!this.q) return;
    this.setBusy(true);
    this.inFlight.push(String(text));
    this.feed.push({ kind: messageKind(text), chars: String(text).length });
    this.input.push({ type: 'user', message: { role: 'user', content: images.length ? [...images, { type: 'text', text: String(text) }] : text }, parent_tool_use_id: null, session_id: this.sessionId || '' });
  }

  /** Usage meter (session 4): the plan's 5-hour and weekly use, from the engine's /usage data (needs a running engine). */
  async usage() {
    if (!this.q) return this.lastUsage || null;
    try {
      const fn = this.q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      if (typeof fn !== 'function') return this.lastUsage || null;
      const r = await Promise.race([fn.call(this.q, { skipBehaviors: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]);
      this.lastUsage = r?.rate_limits_available === false ? { windows: [], at: Date.now(), error: 'plan limits not available' } : fromClaudeRateLimits(r?.rate_limits);
    } catch (e) { this.emit('log', { text: 'usage failed: ' + e.message }); }
    return this.lastUsage || null;
  }

  async interrupt() {
    this.inFlight = [];
    try { await this.q?.interrupt(); } catch {}
    this.setBusy(false);
  }

  async setModel(model) {
    this.model = model;
    if (this.q) { try { await this.q.setModel(model); } catch (e) { this.emit('error', { text: e.message }); } }
  }

  /** Saved history (session 4): can this engine conversation be picked up again? The engine keeps each one as
   *  <profile>\projects\<folder>\<session id>.jsonl; if that file is gone, `resume` would fail. */
  canResume(sid) {
    if (!sid || !/^[\w-]{8,80}$/.test(sid)) return false;
    try {
      const root = path.join(this.configDir, 'projects');
      return fs.readdirSync(root).some((d) => fs.existsSync(path.join(root, d, sid + '.jsonl')));
    } catch { return false; }
  }

  /** Restart with a new system prompt (role swap), keeping the conversation via resume. */
  restart(appendPrompt) {
    this.appendPrompt = appendPrompt;
    const wasRunning = !!this.q;
    this.stop();
    if (wasRunning) this.start();
  }

  stop() {
    this.abort?.abort();
    this.input?.close();
    this.q = null; this.input = null;
    this.setBusy(false);
  }

  setBusy(b) { if (this.busy !== b) { this.busy = b; this.emit('busy', { busy: b }); } }
  emit(type, data) { this.onEvent({ panel: this.id, type, ...data }); }
}

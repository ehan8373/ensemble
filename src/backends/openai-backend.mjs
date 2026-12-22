// Ensemble's Free AI panel engine (from Open Ensemble, 12-14): an agent loop over any OpenAI-compatible chat endpoint
// (official free tiers with the user's own keys, and Ollama on this PC).
// Same public surface as Ensemble's backends: start(), send(text), interrupt(), stop(), restart(p), setModel(m),
// authStatus(), openLoginWindow(), canResume(id), usage() + events via onEvent.
//
// No lost progress: the conversation (messages, tool calls, results) is kept HERE and saved to disk after every step,
// so when a provider hits its limit (429, quota, bad key, model gone, outage) the very same request goes to the next
// provider in the chain and the work just carries on. All providers busy for a short while -> it waits and retries.
// Only when every provider is out for long does it report "limit" (main.mjs then hands the work to another panel).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { TOOL_DEFS, policyView, runTool } from '../free-tools.mjs';
import { isLimitText } from '../failover.mjs';

// Providers that hit a limit, shared by all panels (the same key is shared too): provider id -> ms when usable again.
export const providerOut = new Map();
const PATH_ARGS = ['path'];
const MAX_STEPS = 40;

export class ProviderError extends Error {
  constructor(msg, { status = 0, retryAfter = 0, kind = 'error' } = {}) { super(msg); this.status = status; this.retryAfter = retryAfter; this.kind = kind; }
}

/** What to do with a failed request: 'limit' (out for a while), 'switch' (try another provider), 'fatal'. */
export function classify(status, text) {
  if (status === 429 || status === 402 || isLimitText(text) || /insufficient.{0,20}(credit|quota|balance)/i.test(text)) return 'limit';
  if ([401, 403, 404, 408, 409, 413, 422, 500, 502, 503, 504, 529].includes(status) || status === 0) return 'switch';
  if (status === 400 && /tool|function|context|too long|maximum|model/i.test(text)) return 'switch';
  return 'fatal';
}

/** Rate-limit headers (OpenAI style, used by Groq, OpenRouter, Cerebras, …) -> usage windows. */
export function usageFromHeaders(h, providerName) {
  const g = (k) => h?.get?.(k);
  const w = [];
  const add = (kind, lim, rem, reset) => {
    const L = +g(lim), R = +g(rem);
    if (L > 0 && R >= 0) w.push({ key: kind, label: `${providerName} ${kind}`, used: Math.round((1 - R / L) * 1000) / 10, resets: resetIso(g(reset)) });
  };
  add('requests', 'x-ratelimit-limit-requests', 'x-ratelimit-remaining-requests', 'x-ratelimit-reset-requests');
  add('tokens', 'x-ratelimit-limit-tokens', 'x-ratelimit-remaining-tokens', 'x-ratelimit-reset-tokens');
  return w;
}
function resetIso(v) {
  if (!v) return null;
  const s = String(v);
  if (/^\d{10,}$/.test(s)) return new Date(+s * (s.length > 11 ? 1 : 1000)).toISOString();
  let ms = 0;
  for (const m of s.matchAll(/([\d.]+)(ms|h|m|s)/g)) ms += +m[1] * { ms: 1, s: 1000, m: 60000, h: 3600000 }[m[2]];
  if (!ms && /^[\d.]+$/.test(s)) ms = +s * 1000;
  return ms ? new Date(Date.now() + ms).toISOString() : null;
}

/** Keep the conversation within a size the free models accept: drop the oldest turns (never split a tool call
 *  from its results), keep the first user message (usually the task). */
export function trimMessages(msgs, maxChars = 60000) {
  const size = (m) => JSON.stringify(m).length;
  let total = msgs.reduce((s, m) => s + size(m), 0);
  if (total <= maxChars) return msgs;
  const first = msgs.findIndex((m) => m.role === 'user');
  const out = [...msgs];
  let i = first + 1;
  let dropped = 0;
  while (total > maxChars && i < out.length - 1) {
    // a "block" = one message, or an assistant message with tool_calls plus its tool results
    let j = i + 1;
    if (out[i].role === 'assistant' && out[i].tool_calls?.length) while (j < out.length && out[j].role === 'tool') j++;
    if (j >= out.length) break;
    for (let k = i; k < j; k++) total -= size(out[k]);
    out.splice(i, j - i);
    dropped++;
  }
  while (out[i]?.role === 'tool') { total -= size(out[i]); out.splice(i, 1); }
  if (dropped) out.splice(first + 1, 0, { role: 'user', content: `[Ensemble: ${dropped} earlier step(s) were left out to fit the model's memory. Check files on disk for what is already done.]` });
  return out;
}

export class OpenAIBackend {
  /**
   * @param {object} o
   *  id, cwd (workspace), appendPrompt (role prompt), canUseTool (policy), onEvent,
   *  chain: () => [{ id, name, baseUrl, apiKey, model }]   providers in order (read each request: settings apply at once)
   *  extraTools: () => [{ name, description, inputSchema, call(args) }]   relay + Flow tools
   *  convDir: folder for saved conversations; fetchImpl: tests; waitMax: longest wait when all providers are busy (ms)
   *  touchesPrivate(name, args): true when a tool call reaches private files (PRODUCTS). From then on this conversation
   *    only goes to providers with productsOk, failover included.
   */
  constructor(o) {
    Object.assign(this, { waitMax: 10 * 60 * 1000, fetchImpl: (...a) => fetch(...a), ...o });
    this.busy = false; this.sessionId = null; this.messages = []; this.queue = []; this.running = false;
    this.current = null; this.models = {}; this.usageNow = null; this.started = false; this.privateOnly = false;
  }

  // ---- "sign-in" = at least one provider set up ----
  authStatus() {
    const c = this.chain();
    return Promise.resolve(c.length ? { loggedIn: true, email: this.curEndpoint()?.name || c[0].name, authMethod: 'api' } : { loggedIn: false, error: 'No AI provider set up: open 🔑 Providers' });
  }
  openLoginWindow() { this.emit('open-providers', {}); }

  /** Providers this conversation may use now (only productsOk ones once it has seen private files). */
  chainNow() { const c = this.chain(); return this.privateOnly ? c.filter((e) => e.productsOk) : c; }
  curEndpoint() {
    const c = this.chainNow();
    return c.find((e) => e.id === this.current) || c[0] || null;
  }
  modelOf(e) { return this.models[e.id] || e.model; }

  // ---- conversation ----
  file(sid = this.sessionId) { return path.join(this.convDir, `${sid}.json`); }
  canResume(sid) { return !!sid && /^[\w-]{8,80}$/.test(sid) && fs.existsSync(this.file(sid)); }
  save() {
    if (!this.convDir || !this.sessionId) return;
    try { fs.mkdirSync(this.convDir, { recursive: true }); fs.writeFileSync(this.file(), JSON.stringify({ id: this.sessionId, messages: this.messages, current: this.current, models: this.models, privateOnly: this.privateOnly })); }
    catch (e) { this.emit('log', { text: 'save failed: ' + e.message }); }
  }
  start() {
    if (this.started) return;
    this.started = true;
    if (this.sessionId && this.canResume(this.sessionId)) {
      try { const s = JSON.parse(fs.readFileSync(this.file(), 'utf8')); this.messages = s.messages || []; this.current = s.current || this.current; this.models = s.models || {}; this.privateOnly = !!s.privateOnly; }
      catch { this.messages = []; }
    } else { this.sessionId = this.sessionId || crypto.randomUUID(); this.messages = []; this.privateOnly = false; }
    this.emit('init', { sessionId: this.sessionId });
    this.emitInfo();
  }
  emitInfo() {
    const e = this.curEndpoint();
    const models = this.chain().map((x) => ({ value: `${x.id}|${this.modelOf(x)}`, displayName: `${x.name.replace(/ \(.*\)$/, '')} · ${this.modelOf(x)}` }));
    this.emit('info', { account: { email: e ? e.name : 'no provider', subscriptionType: e ? this.modelOf(e) : '' }, models, current: e ? `${e.id}|${this.modelOf(e)}` : '' });
  }

  send(text) {
    this.start();
    this.userCancelled = false;
    this.setBusy(true);
    this.queue.push(String(text));
    this.pump();
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length) {
        const text = this.queue.shift();
        const t0 = Date.now();
        this.messages.push({ role: 'user', content: text });
        this.save();
        this.tokens = { input_tokens: 0, output_tokens: 0 };
        let isError = false, subtype = 'end_turn';
        try { await this.loop(); }
        catch (e) {
          isError = true; subtype = e.kind || 'error';
          if (e.kind === 'cancelled') subtype = 'cancelled';
          else if (e.kind === 'limit') this.emit('limit', { reason: e.message, sure: true, resetsAt: e.until || null, pending: [text] });
          else this.emit('error', { text: e.message });
        }
        this.save();
        this.emit('result', { isError, subtype, usage: this.tokens, ms: Date.now() - t0 });
      }
    } finally {
      this.running = false;
      if (!this.queue.length) this.setBusy(false);
    }
  }

  tools() {
    const extra = (this.extraTools?.() || []).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
    return [...TOOL_DEFS, ...extra];
  }

  async loop() {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (this.userCancelled) throw new ProviderError('Stopped', { kind: 'cancelled' });
      const msg = await this.complete();
      this.messages.push(msg);
      this.save();
      const blocks = [];
      if (msg.content) blocks.push({ type: 'text', text: msg.content });
      for (const c of msg.tool_calls || []) blocks.push({ type: 'tool_use', id: c.id, name: c.function.name, input: safeJson(c.function.arguments) });
      this.emit('assistant', { blocks });
      if (!msg.tool_calls?.length) return;
      for (const c of msg.tool_calls) {
        const out = await this.callTool(c);
        this.messages.push({ role: 'tool', tool_call_id: c.id, content: out.text.slice(0, 12000) });
        this.emit('tool_result', { id: c.id, text: out.text.slice(0, 4000), isError: !!out.isError });
        this.save();
        if (this.userCancelled) throw new ProviderError('Stopped', { kind: 'cancelled' });
      }
    }
    this.emit('notice', { text: `Stopped after ${MAX_STEPS} steps in one turn (send a message to let it go on).` });
  }

  async callTool(c) {
    const name = c.function.name;
    const args = safeJson(c.function.arguments);
    if (args === null) return { text: 'Your tool arguments were not valid JSON. Send them again as a JSON object.', isError: true };
    for (const k of PATH_ARGS) if (typeof args[k] === 'string' && args[k] && !path.isAbsolute(args[k])) args[k] = path.resolve(this.cwd, args[k]);
    const extra = (this.extraTools?.() || []).find((t) => t.name === name);
    try {
      if (extra) { // relay + Flow tools: they check what they need themselves
        const r = await extra.call(args);
        return { text: typeof r === 'string' ? r : r?.text ?? JSON.stringify(r) };
      }
      if (!TOOL_DEFS.some((t) => t.function.name === name)) return { text: `There is no tool called "${name}".`, isError: true };
      if (!this.privateOnly && this.touchesPrivate?.(name, args)) {
        if (!this.chain().some((e) => e.productsOk)) return { text: 'Refused by Ensemble: product files may only go to Ollama or Google AI Studio, and neither is set up. Tell the lead; do not try another way.', isError: true };
        this.privateOnly = true;
        this.save();
        this.emit('notice', { text: 'This job reads product files: from now on this conversation only goes to Ollama / Google AI Studio (your privacy rule).' });
      }
      const [pTool, pInput] = policyView(name, args);
      const ok = await this.canUseTool(pTool, pInput, { toolUseID: c.id });
      if (ok.behavior !== 'allow') return { text: `Refused by Ensemble: ${ok.message} Do not try to get around this another way.`, isError: true };
      return { text: await runTool(name, args, { cwd: this.cwd, fetchImpl: this.fetchImpl }) };
    } catch (e) { return { text: `Tool error: ${e.message}`, isError: true }; }
  }

  /** One model reply, from the first provider in the chain that can give it. Same messages for every provider. */
  async complete() {
    for (;;) {
      const chain = this.chainNow();
      if (!chain.length) throw new ProviderError(this.privateOnly ? 'This conversation has seen product files, which may only go to Ollama or Google AI Studio, and neither is usable now. Open 🔑 Providers.' : 'No AI provider set up. Open 🔑 Providers and switch one on.', { kind: 'fatal' });
      const start = Math.max(0, chain.findIndex((e) => e.id === this.current));
      const order = [...chain.slice(start), ...chain.slice(0, start)];
      const errors = [];
      for (const e of order) {
        if ((providerOut.get(e.id) || 0) > Date.now()) { errors.push(`${e.name}: still out`); continue; }
        if (this.userCancelled) throw new ProviderError('Stopped', { kind: 'cancelled' });
        try {
          return await this.request(e, () => {
            // called once this provider has accepted the request, before its text streams in
            if (this.current === e.id) return;
            const was = chain.find((x) => x.id === this.current);
            this.current = e.id;
            if (was) this.emit('notice', { text: `${was.name} could not answer; continuing on ${e.name} · ${this.modelOf(e)} — same conversation, nothing lost.` });
            this.emit('account', { account: e.id, label: e.name, switched: !!was });
            this.emitInfo();
          });
        } catch (err) {
          if (err.kind === 'cancelled') throw err;
          const kind = err.kind === 'error' ? classify(err.status, err.message) : err.kind;
          errors.push(`${e.name}: ${err.message.slice(0, 160)}`);
          this.emit('log', { text: `${e.name} failed (${kind}): ${err.message}` });
          if (kind === 'fatal') throw new ProviderError(`${e.name}: ${err.message}`);
          // out for a while: retry-after, else a minute for "too many requests", longer for quota / key problems
          const wait = err.retryAfter ? err.retryAfter * 1000 : kind === 'limit' ? (/day|daily|quota|month/i.test(err.message) ? 3600000 : 60000) : [401, 403, 404].includes(err.status) ? 3600000 : 30000;
          providerOut.set(e.id, Date.now() + wait);
        }
      }
      // every provider is out: wait if one is back soon, otherwise report the limit
      const next = Math.min(...order.map((e) => providerOut.get(e.id) || Date.now()));
      const ms = next - Date.now();
      if (ms > this.waitMax) {
        const err = new ProviderError(`Every AI provider is out for now (${errors.join(' | ').slice(0, 400)})`, { kind: 'limit' });
        err.until = next;
        throw err;
      }
      this.emit('notice', { text: `All AI providers are busy or at their limit. Waiting ${Math.ceil(ms / 1000)} s, then continuing the same conversation.` });
      await this.sleep(Math.max(1000, ms));
    }
  }

  sleep(ms) { return new Promise((r) => { this.wakeUp = r; setTimeout(r, ms); }); }

  /** One HTTP request to one provider (streamed when possible). Returns the assistant message. */
  async request(e, onAccepted = () => {}) {
    const ac = new AbortController();
    this.abort = ac;
    const timer = setTimeout(() => ac.abort(new Error('timeout')), 180000);
    const body = {
      model: this.modelOf(e), stream: true,
      messages: [{ role: 'system', content: this.appendPrompt || '' }, ...trimMessages(this.messages, this.maxChars || 60000)],
      tools: this.tools(), tool_choice: 'auto',
      ...(e.extraBody || {}), // per provider, e.g. Ollama: thinking off
    };
    let r;
    try {
      r = await this.fetchImpl(`${e.baseUrl}/chat/completions`, {
        method: 'POST', signal: ac.signal,
        headers: { 'content-type': 'application/json', ...(e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : {}), 'x-title': 'Ensemble' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      clearTimeout(timer);
      if (this.userCancelled) throw new ProviderError('Stopped', { kind: 'cancelled' });
      throw new ProviderError(`could not reach it (${err.message})`, { status: 0 });
    }
    try {
      const w = usageFromHeaders(r.headers, e.name.replace(/ \(.*\)$/, ''));
      if (w.length) { this.usageNow = { windows: w, at: Date.now() }; this.emit('usage', this.usageNow); }
      if (!r.ok) {
        const t = await r.text().catch(() => '');
        throw new ProviderError(`HTTP ${r.status}: ${t.slice(0, 300)}`, { status: r.status, retryAfter: +r.headers.get('retry-after') || 0 });
      }
      onAccepted();
      const ct = r.headers.get('content-type') || '';
      const msg = /event-stream/i.test(ct) ? await this.readStream(r) : this.fromJson(await r.json());
      if (!msg.content && !msg.tool_calls?.length) throw new ProviderError('empty answer', { status: 502 });
      return msg;
    } catch (err) {
      if (this.userCancelled) throw new ProviderError('Stopped', { kind: 'cancelled' });
      throw err instanceof ProviderError ? err : new ProviderError(err.message, { status: 0 });
    } finally { clearTimeout(timer); }
  }

  fromJson(j) {
    if (j?.error) throw new ProviderError(j.error.message || JSON.stringify(j.error), { status: +j.error.code || 400 });
    const m = j?.choices?.[0]?.message || {};
    this.addTokens(j?.usage);
    if (m.content) this.emit('delta', { text: m.content });
    return this.clean({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls });
  }

  async readStream(r) {
    const dec = new TextDecoder();
    let buf = '', content = '';
    const calls = [];
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let j; try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new ProviderError(j.error.message || JSON.stringify(j.error), { status: +j.error.code || 400 });
        this.addTokens(j.usage);
        const d = j.choices?.[0]?.delta || {};
        if (d.content) { content += d.content; this.emit('delta', { text: d.content }); }
        for (const tc of d.tool_calls || []) {
          const k = tc.index ?? calls.length;
          const c = (calls[k] ||= { id: '', type: 'function', function: { name: '', arguments: '' } });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.function.name += tc.function.name;
          if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
        }
      }
    }
    return this.clean({ role: 'assistant', content, tool_calls: calls.filter(Boolean) });
  }

  clean(m) {
    const calls = (m.tool_calls || []).filter((c) => c?.function?.name).map((c) => ({ id: c.id || 'call_' + crypto.randomUUID().slice(0, 12), type: 'function', function: { name: c.function.name, arguments: c.function.arguments || '{}' } }));
    const out = { role: 'assistant', content: m.content || '' };
    if (calls.length) out.tool_calls = calls;
    return out;
  }
  addTokens(u) { if (u) { this.tokens.input_tokens += u.prompt_tokens || 0; this.tokens.output_tokens += u.completion_tokens || 0; } }

  async interrupt() {
    this.queue = []; this.userCancelled = true;
    try { this.abort?.abort(new Error('stopped')); } catch {}
    this.wakeUp?.();
    if (!this.running) this.setBusy(false);
  }
  /** "providerId|model": use that provider first, with that model. */
  async setModel(v) {
    const [id, ...rest] = String(v || '').split('|');
    if (!id) return;
    this.current = id;
    if (rest.length) this.models[id] = rest.join('|');
    this.save();
    this.emitInfo();
  }
  usage() { return Promise.resolve(this.usageNow); }
  restart(appendPrompt) { this.appendPrompt = appendPrompt; } // the prompt is sent with every request
  stop() { this.interrupt(); this.started = false; this.setBusy(false); }

  setBusy(b) { if (this.busy !== b) { this.busy = b; this.emit('busy', { busy: b }); } }
  emit(type, data) { this.onEvent({ panel: this.id, type, ...data }); }
}

function safeJson(s) {
  if (s && typeof s === 'object') return s;
  try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

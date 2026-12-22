// Free AI providers for the "Free AI" panel (mode "Claude plans, free AIs do", 12-14). Any OpenAI-compatible chat
// endpoint with tool calling. Only official free routes where the USER makes their own key, plus a local model
// (Ollama, no key). Never Pollinations or any keyless public / reseller service.
// Never paste keys found online: they belong to someone else.
// productsOk: may see files from PRODUCTS. Once the Free panel reads a
// product file, that conversation only goes to these providers (see openai-backend.mjs: privateOnly).
// Keys live in <home>\.ensemble\providers.json, outside Downloads (the policy refuses any path naming .ensemble).
import fs from 'node:fs';
import path from 'node:path';

export const CATALOG = [
  { id: 'gemini', name: 'Google AI Studio (Gemini)', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', key: true, productsOk: true, model: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'], signup: 'https://aistudio.google.com/apikey',
    note: 'Free tier with daily limits. Make a key with your Google account. Google may use free-tier prompts to improve its products. Allowed for product files (your choice, 12-14).' },
  { id: 'ollama', name: 'Ollama (on this PC)', baseUrl: 'http://127.0.0.1:11434/v1', key: false, productsOk: true, model: 'qwen3.5:4b',
    // thinking OFF: with it on, Qwen3.5 thinks for 20-60 s even on simple jobs (tested 12-15). "think": false is ignored on /v1.
    extraBody: { reasoning_effort: 'none', stream_options: { include_usage: true } }, // + token counts in the stream
    models: ['qwen3.5:4b', 'qwen3.5:2b', 'qwen3.5:9b'], signup: 'https://ollama.com/download',
    note: 'Free and private: runs on your own GPU, nothing leaves the PC. qwen3.5:4b (default) ~34 tokens/s, qwen3.5:2b ~52 tokens/s on a 6 GB graphics card, thinking off. Weaker than the cloud ones. Allowed for product files.' },
  { id: 'groq', name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', key: true, productsOk: false, model: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'], signup: 'https://console.groq.com/keys',
    note: 'Free tier, very fast, per-minute and per-day limits. Never sees product files.' },
  { id: 'cerebras', name: 'Cerebras', baseUrl: 'https://api.cerebras.ai/v1', key: true, productsOk: false, model: 'llama-3.3-70b',
    models: ['llama-3.3-70b', 'llama3.1-8b', 'qwen-3-32b'], signup: 'https://cloud.cerebras.ai',
    note: 'Free tier with daily token limits. Never sees product files.' },
  { id: 'openrouter', name: 'OpenRouter (free models)', baseUrl: 'https://openrouter.ai/api/v1', key: true, productsOk: false, model: 'meta-llama/llama-3.3-70b-instruct:free',
    models: ['meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen-2.5-72b-instruct:free', 'deepseek/deepseek-chat-v3-0324:free'], signup: 'https://openrouter.ai/keys',
    note: 'Only models ending in ":free" cost nothing (daily request limit). Never pick a paid model here. Never sees product files.' },
  { id: 'mistral', name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', key: true, productsOk: false, model: 'mistral-small-latest',
    models: ['mistral-small-latest', 'open-mistral-nemo'], signup: 'https://console.mistral.ai/api-keys',
    note: 'Free "Experiment" plan with rate limits. Never sees product files.' },
];
export const SIGNUP_URLS = new Set(CATALOG.map((p) => p.signup));
export const PRODUCTS_OK = new Set(CATALOG.filter((p) => p.productsOk).map((p) => p.id));

/**
 * Does a Free AI tool call reach into `dir` (the PRODUCTS folder)? Names it in a path or shell command, searches a
 * parent folder of it (e.g. all of Downloads), or runs a recursive shell command. When true, the conversation is
 * locked to productsOk providers (cautious on purpose: a false "yes" only narrows the provider list).
 */
export function touchesFolder(name, a, dir) {
  if (!['read_file', 'list_dir', 'find_files', 'search_text', 'write_file', 'edit_file', 'run_shell'].includes(name)) return false;
  const base = path.basename(dir).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^\\w])${base}([^\\w]|$)`, 'i'); // also matches the full path ...\Downloads\PRODUCTS\...
  if ([a?.path, a?.command].some((v) => typeof v === 'string' && re.test(v))) return true;
  if (['find_files', 'search_text'].includes(name) && typeof a?.path === 'string') {
    const at = path.resolve(a.path).toLowerCase().replace(/[\\/]+$/, '');
    if ((path.resolve(dir).toLowerCase() + path.sep).startsWith(at + path.sep)) return true;
  }
  return name === 'run_shell' && /-rec|recurse|\s-r\b|\s\/s\b|\btree\b/i.test(String(a?.command || ''));
}

/** Default: everything listed, only Ollama (no key) switched on. */
export function defaultConfig() {
  return {
    providers: Object.fromEntries(CATALOG.map((p) => [p.id, { enabled: p.id === 'ollama', apiKey: '', model: p.model, baseUrl: p.baseUrl }])),
    order: ['gemini', 'groq', 'cerebras', 'openrouter', 'mistral', 'ollama'],
  };
}

export class ProviderStore {
  constructor(file) { this.file = file; this.cfg = this.load(); }
  load() {
    const d = defaultConfig();
    try {
      const c = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^﻿/, '')); // a BOM from Notepad / PowerShell 5
      for (const id of Object.keys(d.providers)) d.providers[id] = { ...d.providers[id], ...(c.providers?.[id] || {}) };
      if (Array.isArray(c.order)) d.order = [...c.order.filter((x) => d.providers[x]), ...d.order.filter((x) => !c.order.includes(x))];
    } catch {}
    return d; // providers not in CATALOG (e.g. an old "pollinations" entry) are dropped here
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.cfg, null, 2));
  }
  info(id) { return CATALOG.find((p) => p.id === id); }
  /** Usable = switched on, and has a key if it needs one. */
  usable(id) {
    const c = this.cfg.providers[id], i = this.info(id);
    return !!(c && i && c.enabled && (!i.key || String(c.apiKey || '').trim()));
  }
  /** Usable providers in the user's order. */
  chain() { return this.cfg.order.filter((id) => this.usable(id)).map((id) => this.endpoint(id)); }
  endpoint(id) {
    const c = this.cfg.providers[id], i = this.info(id);
    return { id, name: i.name, baseUrl: String(c.baseUrl || i.baseUrl).replace(/\/+$/, ''), apiKey: String(c.apiKey || '').trim(), model: c.model || i.model, productsOk: !!i.productsOk, extraBody: i.extraBody || {} };
  }
  /** For the window: no keys, only whether one is set. */
  publicView() {
    return {
      order: this.cfg.order,
      providers: CATALOG.map((i) => ({ ...i, enabled: this.cfg.providers[i.id].enabled, model: this.cfg.providers[i.id].model,
        hasKey: !!String(this.cfg.providers[i.id].apiKey || '').trim(), usable: this.usable(i.id) })),
    };
  }
  /** Update from the window. apiKey: undefined = keep, '' = remove. */
  update(id, { enabled, apiKey, model } = {}) {
    const c = this.cfg.providers[id];
    if (!c) throw new Error('unknown provider');
    if (enabled !== undefined) c.enabled = !!enabled;
    if (apiKey !== undefined) c.apiKey = String(apiKey).trim();
    if (model) c.model = String(model).trim();
    this.save();
    return this.publicView();
  }
  setOrder(order) {
    this.cfg.order = [...order.filter((x) => this.cfg.providers[x]), ...this.cfg.order.filter((x) => !order.includes(x))];
    this.save();
    return this.publicView();
  }
}

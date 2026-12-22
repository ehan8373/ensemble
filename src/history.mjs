// Saved history (session 4). Pure Node, no Electron: main.mjs feeds it the same events the window gets.
//  - HistoryRecorder: one JSON file per Ensemble session in `dir` (written a moment after each change, and at quit)
//  - listSessions / loadSession / searchSessions: the history list, read-only view and search
//  - toMarkdown: export one session
// The folder lives outside Downloads (default C:\Users\<you>\.ensemble\history), where neither panel can read or write.
import fs from 'node:fs';
import path from 'node:path';

export const FORMAT = 1;
const ID_RE = /^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/;
export const isSessionId = (id) => typeof id === 'string' && ID_RE.test(id);

const MAX_TEXT = 20000;   // one message
const MAX_TOOL = 4000;    // one tool result / one tool input field

function cut(s, n) {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters not saved)` : s;
}
/** Copy of a tool input with long strings shortened (a Write's content can be huge). */
function shortInput(v, depth = 0) {
  if (typeof v === 'string') return cut(v, MAX_TOOL);
  if (!v || typeof v !== 'object' || depth > 4) return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => shortInput(x, depth + 1));
  return Object.fromEntries(Object.entries(v).slice(0, 50).map(([k, x]) => [k, shortInput(x, depth + 1)]));
}

function newId(now) {
  const d = new Date(now);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${rand}`;
}

const tokensOf = (u = {}) => (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);

export class HistoryRecorder {
  /**
   * @param {object} o
   * @param {string} o.dir                  history folder
   * @param {object[]} o.panels             the PANELS registry (id, label, role, model) — read live
   * @param {number} [o.delay=400]          ms to wait before writing after a change
   * @param {() => number} [o.now]
   */
  constructor({ dir, panels, delay = 400, now = () => Date.now() }) {
    this.dir = dir;
    this.panels = panels;
    this.delay = delay;
    this.now = now;
    this.timer = null;
    fs.mkdirSync(dir, { recursive: true });
    this.newSession();
  }

  file(id = this.s.id) { return path.join(this.dir, id + '.json'); }

  /** Start a fresh session (the old one is written first). Nothing is saved until something happens. */
  newSession() {
    if (this.s) this.flush();
    const t = this.now();
    this.s = {
      format: FORMAT, id: newId(t), title: '', started: t, updated: t, runs: [t],
      panels: Object.fromEntries(this.panels.map((p) => [p.id, { label: p.label, role: p.role, model: p.model, account: '', engineSessionId: null }])),
      tasks: [], relay: { turn: 0, limit: 12 }, versions: [], entries: [],
    };
    this.live = { approvals: new Map(), questions: new Map(), tools: new Map() }; // this run's ids -> entry
    this.since = t;
    return this.s;
  }

  /** Continue recording into a saved session (after "Continue this session"). */
  adopt(session) {
    if (this.s) this.flush();
    this.s = session;
    this.s.runs = [...(session.runs || []), this.now()];
    this.s.versions = session.versions || [];
    this.s.entries = session.entries || [];
    this.s.tasks = session.tasks || [];
    this.live = { approvals: new Map(), questions: new Map(), tools: new Map() };
    this.since = this.now();
    for (const p of this.panels) {
      this.s.panels[p.id] = { label: p.label, model: p.model, account: '', engineSessionId: null, ...this.s.panels[p.id], role: p.role };
    }
    this.push({ panel: '*', kind: 'system', text: `Continued from the saved history (${this.panels.map((p) => `${p.label} = ${p.role}`).join(', ')})` });
    return this.s;
  }

  hasContent() { return this.s.entries.some((e) => e.kind !== 'system'); }

  push(e) {
    const p = this.s.panels[e.panel];
    const entry = { t: this.now(), ...e };
    if (p) entry.role = p.role;
    this.s.entries.push(entry);
    this.s.updated = entry.t;
    if (!this.s.title && (e.kind === 'task' || e.kind === 'user')) this.s.title = cut(String(e.text).split('\n')[0], 80).trim();
    this.touch();
    return entry;
  }

  touch() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.save(); }, this.delay);
  }

  /** Write now (atomic: temp file, then rename). Empty sessions are not written. */
  save() {
    if (!this.hasContent()) return false;
    const f = this.file();
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.s, null, 1));
    fs.renameSync(tmp, f);
    return true;
  }
  flush() { clearTimeout(this.timer); this.timer = null; return this.save(); }

  // ---- what main.mjs calls ----
  // files: [{ name, path, size, kind }] the user attached (12-16), kept with the entry (names and paths only)
  task(panelId, goal, files) {
    this.s.tasks.push({ t: this.now(), lead: panelId, text: String(goal), ...(files?.length ? { files } : {}) });
    this.push({ panel: panelId, kind: 'task', text: cut(goal, MAX_TEXT), ...(files?.length ? { files } : {}) });
  }
  userMessage(panelId, text, files) { this.push({ panel: panelId, kind: 'user', text: cut(text, MAX_TEXT), ...(files?.length ? { files } : {}) }); }
  stopAll() { this.push({ panel: '*', kind: 'system', text: 'STOP pressed (all panels stopped)' }); }
  /** Team map: a block was added or changed while the session runs. */
  panel(p) { this.s.panels[p.id] = { account: '', engineSessionId: null, ...this.s.panels[p.id], label: p.label, role: p.role, model: p.model }; }
  roles() {
    for (const p of this.panels) { if (!this.s.panels[p.id]) this.panel(p); this.s.panels[p.id].role = p.role; }
    this.push({ panel: '*', kind: 'roles', roles: Object.fromEntries(this.panels.map((p) => [p.id, p.role])) });
  }
  model(panelId, model) { if (this.s.panels[panelId]) { this.s.panels[panelId].model = model; this.touch(); } }

  approvalOutcome(id, { allow, note } = {}) {
    const e = this.live.approvals.get(id);
    if (!e) return;
    e.outcome = allow ? 'allowed' : 'denied';
    if (note) e.note = cut(note, 2000);
    e.answeredAt = this.now();
    this.touch();
  }
  answer(id, text) {
    const e = this.live.questions.get(id);
    if (!e) return;
    e.answer = text ? cut(text, MAX_TEXT) : '';
    e.skipped = !text;
    e.answeredAt = this.now();
    this.touch();
  }

  /** Every event the window gets passes here (see send() in main.mjs). */
  event(ev) {
    const pid = ev.panel;
    const panel = this.s.panels[pid];
    switch (ev.type) {
      // panel events
      case 'init':
        if (panel && ev.sessionId) { panel.engineSessionId = ev.sessionId; if (ev.model) panel.model = ev.model; this.touch(); }
        break;
      case 'info':
        if (panel && ev.account?.email) { panel.account = `${ev.account.email}${ev.account.subscriptionType ? ' · ' + ev.account.subscriptionType : ''}`; this.touch(); }
        break;
      case 'assistant':
        if (!panel || ev.sub) break;
        for (const b of ev.blocks || []) {
          if (b.type === 'text' && b.text?.trim()) this.push({ panel: pid, kind: 'assistant', text: cut(b.text, MAX_TEXT) });
          else if (b.type === 'tool_use') this.live.tools.set(b.id, this.push({ panel: pid, kind: 'tool', id: b.id, name: b.name, input: shortInput(b.input || {}) }));
        }
        break;
      case 'tool_result': {
        const e = this.live.tools.get(ev.id);
        if (e) { e.result = cut(ev.text, MAX_TOOL); if (ev.isError) e.isError = true; this.touch(); }
        break;
      }
      case 'result':
        if (panel) this.push({ panel: pid, kind: 'result', tokens: tokensOf(ev.usage), ms: ev.ms || 0, isError: !!ev.isError, subtype: ev.isError ? ev.subtype : undefined, cost: ev.cost });
        break;
      case 'incoming':
        if (panel && !ev.task) this.push({ panel: pid, kind: 'incoming', text: cut(ev.text, MAX_TEXT) });
        break;
      case 'approval':
        if (panel) this.live.approvals.set(ev.id, this.push({ panel: pid, kind: 'approval', cardKind: ev.kind === 'version' ? 'version' : 'tool', tool: ev.tool, input: shortInput(ev.input || {}), path: ev.path, prev: ev.prev, outcome: null }));
        break;
      case 'question':
        if (panel) this.live.questions.set(ev.id, this.push({ panel: pid, kind: 'question', question: cut(ev.question, MAX_TEXT), answer: null }));
        break;
      case 'red-alert':
        if (panel) this.push({ panel: pid, kind: 'red-alert', lines: ev.lines });
        break;
      case 'lock-blocked':
        if (panel) this.push({ panel: pid, kind: 'lock-blocked', path: ev.path, owner: ev.owner });
        break;
      case 'error':
        if (panel) this.push({ panel: pid, kind: 'error', text: cut(ev.text, 4000) });
        break;
      case 'notice': // e.g. "Refused for Gemini: …"
        if (panel) this.push({ panel: pid, kind: 'system', text: cut(ev.text, 4000) });
        break;
      // shared events
      case 'relayed':
        // the text itself is saved once, as the partner's 'incoming' entry
        this.push({ panel: ev.from, kind: 'relayed', to: ev.to, turn: ev.turn, limit: ev.limit });
        break;
      case 'relay-paused':
        this.push({ panel: '*', kind: 'relay-paused', reason: ev.reason });
        break;
      case 'relay-resumed':
        this.push({ panel: '*', kind: 'relay-resumed' });
        break;
      case 'relay-state':
        this.s.relay = { turn: ev.turn, limit: ev.limit };
        if (this.hasContent()) this.touch();
        break;
      case 'versions': {
        // The app's list covers the whole run; keep the ones made since this session began (or was continued).
        const seen = new Set(this.s.versions.map((v) => `${v.path}|${v.time}`));
        for (const v of ev.list || []) if (!(v.time < this.since) && !seen.has(`${v.path}|${v.time}`)) this.s.versions.push({ ...v });
        this.touch();
        break;
      }
      case 'auto-approve':
        this.push({ panel: '*', kind: 'system', text: `Auto-approve workflow versions turned ${ev.on ? 'ON' : 'OFF'}` });
        break;
    }
  }
}

// ---------- reading ----------
export function loadSession(dir, id) {
  if (!isSessionId(id)) throw new Error('bad session id');
  return JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8'));
}

function counts(s) {
  const c = { messages: 0, tools: 0 };
  for (const e of s.entries || []) {
    if (['user', 'task', 'assistant', 'incoming', 'relayed'].includes(e.kind)) c.messages++;
    else if (e.kind === 'tool') c.tools++;
  }
  return c;
}

/** Newest first. `canResume(panelId, engineSessionId)` says whether that engine conversation still exists. */
export function listSessions(dir, canResume = () => false) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && isSessionId(n.slice(0, -5))); } catch { return []; }
  const out = [];
  for (const n of names) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      out.push({
        id: s.id, title: s.title || 'Untitled', started: s.started, updated: s.updated,
        tasks: (s.tasks || []).length, ...counts(s), relay: s.relay,
        panels: Object.fromEntries(Object.entries(s.panels || {}).map(([k, p]) => [k, { label: p.label, role: p.role, resumable: !!(p.engineSessionId && canResume(k, p.engineSessionId)) }])),
      });
    } catch { /* unreadable file: skip */ }
  }
  out.sort((a, b) => b.updated - a.updated);
  return out;
}

/** All searchable text of one entry. */
export function entryText(e) {
  const parts = [e.text, e.question, e.answer, e.note, e.reason, e.name, e.path, e.prev, e.result];
  if (e.input) parts.push(JSON.stringify(e.input));
  if (e.lines) parts.push(e.lines.join('\n'));
  return parts.filter((x) => x != null && x !== '').join('\n');
}

function snippet(text, word, width = 70) {
  const flat = String(text).replace(/\s+/g, ' ');
  const i = flat.toLowerCase().indexOf(word);
  const a = Math.max(0, i - width), b = Math.min(flat.length, i + word.length + width);
  return (a ? '…' : '') + flat.slice(a, b) + (b < flat.length ? '…' : '');
}

/**
 * Every word of `query` must appear (any case). A session matches if its title or tasks match, or an entry does.
 * Returns newest first: { id, title, started, updated, hits: [{ i, panel, kind, snippet }] } (max `perSession` hits).
 */
export function searchSessions(dir, query, { perSession = 5 } = {}) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const has = (t) => { const l = String(t).toLowerCase(); return words.every((w) => l.includes(w)); };
  const out = [];
  for (const meta of listSessions(dir)) {
    let s;
    try { s = loadSession(dir, meta.id); } catch { continue; }
    const hits = [];
    let total = 0;
    (s.entries || []).forEach((e, i) => {
      const t = entryText(e);
      if (t && has(t)) { total++; if (hits.length < perSession) hits.push({ i, panel: e.panel, kind: e.kind, snippet: snippet(t, words[0]) }); }
    });
    const head = [s.title, ...(s.tasks || []).map((x) => x.text)].join('\n');
    if (hits.length || has(head)) out.push({ ...meta, total, hits });
  }
  return out;
}

// ---------- Markdown export ----------
const when = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }); };
const clock = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };

function fence(text, lang = '') {
  const runs = String(text).match(/`{3,}/g) || [];
  const f = '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
  return `${f}${lang}\n${String(text).replace(/\n$/, '')}\n${f}`;
}
const quote = (text) => String(text).split('\n').map((l) => '> ' + l).join('\n');

function toolLine(e) {
  const i = e.input || {};
  const v = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.message || i.question || i.description || '';
  return `\`${String(e.name).replace(/^mcp__tandem__/, '')}\`${v ? ' ' + String(v).split('\n')[0].slice(0, 160) : ''}`;
}

const filesMd = (e) => (e.files?.length ? ['', ...e.files.map((f) => `- 📎 \`${f.path}\`${f.kind ? ` (${f.kind})` : ''}`)] : []);
export function toMarkdown(s) {
  const who = (id) => { const p = s.panels?.[id]; return p ? p.label : id; };
  const whoRole = (e) => `${who(e.panel)}${e.role ? ` (${e.role})` : ''}`;
  const out = [];
  out.push(`# Ensemble session — ${s.title || 'Untitled'}`, '');
  out.push(`- Started: ${when(s.started)} · last activity: ${when(s.updated)}`);
  for (const [id, p] of Object.entries(s.panels || {})) {
    out.push(`- ${p.label}: ${p.role}${p.model ? ` · model ${p.model}` : ''}${p.account ? ` · ${p.account}` : ''}${p.engineSessionId ? ` · engine session \`${p.engineSessionId}\`` : ''}`);
  }
  if (s.relay) out.push(`- Relay turns used: ${s.relay.turn} / ${s.relay.limit}`);
  out.push('');
  if (s.tasks?.length) {
    out.push('## Tasks', '');
    s.tasks.forEach((t, n) => out.push(`${n + 1}. ${String(t.text).replace(/\n/g, ' ')} _(${who(t.lead)}, ${when(t.t)})_`));
    out.push('');
  }
  if (s.versions?.length) {
    out.push('## New workflow versions', '');
    for (const v of s.versions) out.push(`- \`${v.path}\` (earlier: \`${v.prev}\`) — ${v.auto ? (v.via === 'shell' ? 'made by a shell command' : 'auto-approved') : 'approved by you'}`);
    out.push('');
  }
  out.push('## Conversation', '');
  for (const e of s.entries || []) {
    const h = `**${clock(e.t)} · ${whoRole(e)}**`;
    switch (e.kind) {
      case 'task': out.push(`**${clock(e.t)} · Task from you → ${whoRole(e)}**`, '', quote(e.text), ...filesMd(e), ''); break;
      case 'user': out.push(`**${clock(e.t)} · You → ${whoRole(e)}**`, '', quote(e.text), ...filesMd(e), ''); break;
      case 'assistant': out.push(h, '', e.text, ''); break;
      case 'incoming': {
        const [head, ...rest] = String(e.text).split('\n');
        out.push(`**${clock(e.t)} · ${head.replace(/^\[|\]$/g, '')} → ${whoRole(e)}**`, '', quote(rest.join('\n') || head), '');
        break;
      }
      case 'relayed': out.push(`_${clock(e.t)} · ${who(e.panel)} → ${who(e.to)} (relay turn ${e.turn}/${e.limit})_`, ''); break;
      case 'tool':
        out.push(`- ${clock(e.t)} ${who(e.panel)} used ${toolLine(e)}${e.isError ? ' — **refused / error**' : ''}`);
        if (e.result) out.push('', '  <details><summary>result</summary>', '', fence(e.result.slice(0, 1500)), '', '  </details>');
        out.push('');
        break;
      case 'result': out.push(`_${who(e.panel)} finished its turn: ${e.tokens.toLocaleString('en-US')} tokens · ${(e.ms / 1000).toFixed(1)} s${e.isError ? ' · ⚠ ' + (e.subtype || 'error') : ''}_`, ''); break;
      case 'approval': {
        const what = e.cardKind === 'version' ? `New workflow version \`${e.path}\` (earlier \`${e.prev}\`)` : `${e.tool}: ${toolLine({ name: e.tool, input: e.input })}`;
        const res = e.outcome ? (e.outcome === 'allowed' ? '✅ allowed' : '❌ denied') : '— no answer (session ended)';
        out.push(`${h} asked for your OK — ${what} → ${res}${e.note ? ` (note: ${e.note})` : ''}`, '');
        break;
      }
      case 'question': out.push(`${h} asked you:`, '', quote(e.question), '', `→ ${e.answer ? 'You: ' + e.answer : e.skipped ? 'Skipped' : 'No answer (session ended)'}`, ''); break;
      case 'red-alert': out.push(`**⚠ RED ALERT (${who(e.panel)}): PRODUCTS changed**`, '', fence(e.lines.join('\n')), ''); break;
      case 'lock-blocked': out.push(`_🔒 ${who(e.panel)} waited: ${e.owner} was writing \`${e.path}\`_`, ''); break;
      case 'error': out.push(`_⚠ ${who(e.panel)} error: ${e.text}_`, ''); break;
      case 'relay-paused': out.push(`_${clock(e.t)} · Relay paused: ${e.reason}_`, ''); break;
      case 'relay-resumed': out.push(`_${clock(e.t)} · Relay resumed_`, ''); break;
      case 'roles': out.push(`_${clock(e.t)} · Roles swapped: ${Object.entries(e.roles).map(([k, r]) => `${who(k)} = ${r}`).join(', ')}_`, ''); break;
      case 'system': out.push(`_${clock(e.t)} · ${e.text}_`, ''); break;
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

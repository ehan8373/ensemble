// Per-step usage log (12-15, user: "usage optimization: start with the usage log").
// Shows WHICH kind of step spends each panel's allowance, so we know what to cut.
//
// Claude panels: one record per API call ("step"). Each step is charged to what CAUSED it: the thing that came in
// since the previous step (a Flow screenshot, a file read, a message from Gemini, the user's task...). Every step
// re-reads the whole conversation, so many small steps cost a lot even when each one is tiny; the log shows that.
// Gemini / Free AI panels: their engines only report totals per answer, so one record per answer ("turn"),
// charged to the tools used in it.
//
// "cost" = a rough plan-weight estimate in input-token units: new input x1, cache write x1.25, cache read x0.1,
// output x5 (the API price ratios; the plans count usage in a similar way). Raw token counts are kept too.
//
// Files: ~\.ensemble\usage-log\YYYY-MM-DD.jsonl (one JSON record per line).
import fs from 'node:fs';
import path from 'node:path';

export const WEIGHTS = { in: 1, cw: 1.25, cr: 0.1, out: 5 };
export const costOf = (r) => Math.round((r.in || 0) * WEIGHTS.in + (r.cw || 0) * WEIGHTS.cw + (r.cr || 0) * WEIGHTS.cr + (r.out || 0) * WEIGHTS.out);

/** Tool name -> step category (what the user sees in the table). */
export function toolCategory(name = '') {
  const n = String(name);
  if (/flow_look/.test(n)) return 'Flow: look (screenshot)';
  if (/flow_/.test(n)) return 'Flow: click / type / download';
  if (/claude-in-chrome/.test(n)) return 'Chrome browsing';
  if (/send_to|ask_user/.test(n)) return 'Relay: messages between panels';
  if (/^(Agent|Task)$/.test(n)) return 'Subagent results';
  // Claude Code names, Gemini CLI names, Antigravity (agy) names (ReadFile, Search, Shell, Edit, Delete, Move, Think)
  if (/^(Read|Glob|Grep|LS|read_file|list_directory|glob|search_file_content|read_many_files|ReadFile|Search)$/i.test(n)) return 'Reading files';
  if (/^(Write|Edit|MultiEdit|NotebookEdit|write_file|replace|edit|Delete|Move)$/i.test(n)) return 'Writing files';
  if (/^(Bash|PowerShell|run_shell_command|shell)$/i.test(n) || /^execute/i.test(n)) return 'Shell commands';
  if (/WebSearch|WebFetch|web_fetch|web_read|google_web_search|web_search|fetch/i.test(n)) return 'Web search / fetch';
  if (/^Skill$/.test(n)) return 'Skills';
  if (/^(TodoWrite|ToolSearch|update_plan|Think)$/i.test(n)) return 'Bookkeeping';
  return 'Other tools';
}

/** What came in -> category of the step it caused. Images weigh like ~1,500 tokens (~6,000 chars). */
export function causeCategory(feed = []) {
  if (!feed.length) return 'Continuing (no new input)';
  const tools = feed.filter((f) => f.tool);
  if (tools.length) {
    const by = {};
    for (const f of tools) { const c = toolCategory(f.tool); by[c] = (by[c] || 0) + (f.chars || 0) + (f.images || 0) * 6000 + 1; }
    return Object.entries(by).sort((a, b) => b[1] - a[1])[0][0];
  }
  const m = feed.find((f) => f.kind);
  if (m?.kind === 'relay') return 'Relay: messages between panels';
  if (m?.kind === 'note') return 'Ensemble notes (roles, handover)';
  return 'User message / task';
}

/** A message text sent to a panel -> where it came from. */
export function messageKind(text = '') {
  // Ensemble puts its notes IN FRONT of the next real message (live 12-15: a task was charged to "notes"):
  // look past them; only a message that is nothing but notes counts as a note.
  let t = String(text).trimStart();
  let prev;
  do { prev = t; t = t.replace(/^\[(Note|Handover) from Ensemble[^\]]*\]\s*/i, ''); } while (t !== prev);
  if (!t && String(text).trim()) return 'note';
  if (/^\[Message from /i.test(t)) return 'relay';
  if (/^\[(Note|Handover) from Ensemble/i.test(t)) return 'note';
  return 'user';
}

export class UsageLog {
  /** dir: folder for the day files; now: clock (tests); session(): current history session id. */
  constructor({ dir, now = () => Date.now(), session = () => '' } = {}) {
    this.dir = dir; this.now = now; this.session = session;
    this.calls = new Map(); // `${panel}:${msgId}` -> open record (a step can arrive in several pieces)
    this.mem = [];          // records written this run (for the window, without re-reading files)
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }

  fileFor(ms) { const d = new Date(ms); const p = (x) => String(x).padStart(2, '0'); return path.join(this.dir, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`); }

  write(rec) {
    rec.cost = costOf(rec);
    this.mem.push(rec);
    if (this.dir) { try { fs.appendFileSync(this.fileFor(rec.t), JSON.stringify(rec) + '\n'); } catch (e) { console.error('usage log write failed', e.message); } }
    return rec;
  }

  /** Claude step: {panel, acct, msgId, model, usage, tools[], feed[], sub} (pieces with the same msgId are merged). */
  call({ panel, acct = '', msgId, model = '', usage = {}, tools = [], feed = [], sub = '' }) {
    const key = `${panel}:${msgId}`;
    let r = this.calls.get(key);
    if (!r) {
      r = { t: this.now(), kind: 'step', panel, acct, model, session: this.session(), cat: sub ? `Subagent: ${sub}` : causeCategory(feed),
        feed: feed.map((f) => f.tool || f.kind).slice(0, 8), tools: [], in: 0, cw: 0, cr: 0, out: 0 };
      this.calls.set(key, r);
    }
    for (const t of tools) if (!r.tools.includes(t)) r.tools.push(t);
    // usage on every piece of a step is the same call's numbers (output may grow): keep the largest
    r.in = Math.max(r.in, usage.input_tokens || 0);
    r.cw = Math.max(r.cw, usage.cache_creation_input_tokens || 0);
    r.cr = Math.max(r.cr, usage.cache_read_input_tokens || 0);
    r.out = Math.max(r.out, usage.output_tokens || 0);
    return r;
  }

  /** Close every open step of a panel (on its result / stop) and write them. */
  flush(panel) {
    const out = [];
    for (const [k, r] of this.calls) if (!panel || r.panel === panel) { this.calls.delete(k); out.push(this.write(r)); }
    return out;
  }

  /** Gemini / Free AI: one record per answer. */
  turn({ panel, acct = '', model = '', usage = {}, tools = [], feed = [] }) {
    const cats = tools.map(toolCategory);
    const top = cats.length ? Object.entries(cats.reduce((a, c) => ((a[c] = (a[c] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1])[0][0] : null;
    return this.write({ t: this.now(), kind: 'turn', panel, acct, model, session: this.session(),
      cat: top || (feed.length ? causeCategory(feed) : 'Answer (no tools)'), feed: feed.map((f) => f.tool || f.kind).slice(0, 8), tools: [...new Set(tools)].slice(0, 20),
      in: usage.input_tokens || 0, cw: 0, cr: usage.cache_read_input_tokens || 0, out: usage.output_tokens || 0 });
  }

  /** Records since `sinceMs` (from the day files), or of one history session. */
  read({ sinceMs = 0, session = '' } = {}) {
    const out = [];
    if (!this.dir || !fs.existsSync(this.dir)) return this.mem.filter((r) => r.t >= sinceMs && (!session || r.session === session));
    for (const f of fs.readdirSync(this.dir).filter((x) => /^\d{4}-\d\d-\d\d\.jsonl$/.test(x)).sort()) {
      const dayEnd = new Date(f.slice(0, 10) + 'T23:59:59').getTime();
      if (dayEnd < sinceMs) continue;
      for (const line of fs.readFileSync(path.join(this.dir, f), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { const r = JSON.parse(line); if (r.t >= sinceMs && (!session || r.session === session)) out.push(r); } catch {}
      }
    }
    return out;
  }
}

/** Records -> per panel: total + categories sorted by cost, each with steps, tokens, cost, share %. */
export function summarize(records) {
  const panels = {};
  for (const r of records) {
    const p = (panels[r.panel] ||= { panel: r.panel, steps: 0, cost: 0, tokens: 0, cats: {} });
    const c = (p.cats[r.cat] ||= { cat: r.cat, steps: 0, cost: 0, tokens: 0, out: 0, tools: {} });
    const tok = (r.in || 0) + (r.cw || 0) + (r.cr || 0) + (r.out || 0);
    const cost = r.cost ?? costOf(r);
    p.steps++; p.cost += cost; p.tokens += tok;
    c.steps++; c.cost += cost; c.tokens += tok; c.out += r.out || 0;
    for (const t of r.tools || []) c.tools[t] = (c.tools[t] || 0) + 1;
  }
  return Object.values(panels).map((p) => ({
    ...p,
    cats: Object.values(p.cats).sort((a, b) => b.cost - a.cost).map((c) => ({
      ...c, share: p.cost ? Math.round((c.cost / p.cost) * 1000) / 10 : 0, perStep: c.steps ? Math.round(c.cost / c.steps) : 0,
      tools: Object.entries(c.tools).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([t, n]) => `${t.replace(/^mcp__\w+__/, '')} ×${n}`),
    })),
  })).sort((a, b) => b.cost - a.cost);
}

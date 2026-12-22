// The tunable "harness" (12-17): the prompt pieces that steer the team, as data instead of code, so the 🧪 Tune loop
// can try a variant without a code edit. Idea after Harness² (google-research/harness2, Apache 2.0): the harness is
// the thing that gets improved; the models stay as they are. Credit in README.
//
// What is on the surface: the role-prompt pieces (partner/relay lines, the WORK MODES line, the planner/doer texts,
// the team-mode lines), the failover handover note and the "Rules of this mode" kickoff of each work mode.
// What is NOT: anything in PRODUCTS (product workflows), the file rules (policy.mjs), the safety lines (privacy rule
// for Free AI, the Flow and browser rules). LOCKED phrases must survive every variant, so a tune can never remove them.
//
// tune\harness.json: { active, versions: [{ v, at, note, texts, from?, diff?, evidence? }], pending: {…} | null }
// v1 = the texts below (exactly today's texts; the e2e prompt dump proves the refactor changed nothing).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export const V1 = {
  'relay.talk': 'Talking to your partner: use the tool {sendTool}. It is the ONLY way your partner sees anything you write; your normal replies are seen only by the user.',
  'relay.kickoff3': 'You are the lead. First write a short numbered plan (steps; mark which helper does which: {helpers}). Then start: send each helper that has a job its first job with send_to (to = its name), and do your own part meanwhile. A helper with nothing useful to do gets no message.',
  'relay.kickoff2': 'You are the lead. First write a short numbered plan (steps; mark which ones the helper does). Then start: send the helper its first job with send_to_partner, and do your own part meanwhile.',
  'relay.kickoff0': 'You are the lead. Decide first: small job = just do it and answer. Bigger job = a short numbered plan, then send the parts worth sharing to the team member who fits (your team mode says who does what) and do your own part meanwhile.',
  'relay.end': 'After sending, end your turn: the answer arrives later as a new message starting with "[Message from your partner".',
  'relay.short': 'Keep partner messages short and concrete. Put long results in a file and send the path. Do not send thanks/acknowledgement-only messages: every relay message counts against a turn limit.',
  workModes: 'WORK MODES: every task says its mode. Mode 0 · General = anything, no special workflow. Mode 1 · Production = stills and videos for an existing product. Mode 2 · Research. Mode 3 · New product = setup plus first batch. A new product only ever starts in mode 3, where Ensemble makes its folder: if the user asks for one in another mode or in this chat, tell them to pick mode 3 in the top bar (or on the phone page). Never make a product folder yourself.',
  planner: 'You (Max) plan, write the prompts/briefs, and judge results (open the saved files yourself for QC). You do NOT do hands-on work yourself: no flow_* tools (not even flow_look), no downloading, scraping or batch file work. Send each piece to {doers} as ONE self-contained job: exact steps, settings, where to save, and a short done-check.{extra} If a helper fails the same step twice, do that step yourself and say so.',
  doer: 'Follow the job steps exactly, then send back the file paths, the settings you used and anything unexpected you saw. Do not judge creative quality yourself unless asked; the lead does the final check.',
  proSmall: 'Your plan (Claude Pro) has a much smaller usage limit than Max: keep each job short and focused, and put long results in a file.',
  proLimit: 'Claude Pro has a much smaller usage limit than Max: give it short, self-contained jobs, one at a time.',
  'mode.claude.gemini': 'TEAM MODE NOW: "All Claude". You are not used in this mode: the team will not send you jobs and you cannot message the team. Only answer the user if they type to you directly.',
  'mode.claude.other': 'TEAM MODE NOW: "All Claude". Do ALL the work yourself (Claude), exactly as in Claude Code: plan, do, Flow (flow_* tools), QC, using your skills and subagents. Do NOT send jobs to Gemini.{proTail}',
  'mode.claude.proTail': ' You may give jobs to Claude Pro.',
  'mode.split.gemini': 'TEAM MODE NOW: "Claude plans, Gemini does". You (Gemini) do ALL the hands-on work the Claude lead sends you: driving Flow with the flow_* tools, downloads, scraping, file and batch work. {doer}',
  'mode.split.max': 'TEAM MODE NOW: "Claude plans, Gemini does". {planner}',
  'mode.split.other': 'TEAM MODE NOW: "Claude plans, Gemini does". Gemini does the hands-on work; you help only when the lead asks.',
  'mode.freesplit.max': 'TEAM MODE NOW: {name}. You (Max) plan, write the briefs and judge the results; Free AI ("free") does the research and reading work, which saves your usage.\nFree AI runs on free models (Google AI Studio, Groq, Ollama on this PC …): much weaker than you. Give it SMALL jobs, one at a time: one question or one list, the exact output file in {RESEARCH} and its format, and a done-check. Check its sources before you rely on anything; if it fails the same job twice, do it yourself and say so.\nFree AI has web_search, web_fetch and file tools, but no browser, no Flow, no skills or agents: do Flow (flow_* tools), skills and QC yourself{proTail}.',
  'mode.freesplit.proTail': ' or give them to Claude Pro (short jobs only)',
  'mode.freesplit.free': 'TEAM MODE NOW: {name}. You (Free AI) do the research and reading jobs the lead (Claude Max) sends you: web_search, web_fetch, reading files, writing results into {RESEARCH}. {doer} Keep each answer short; put long results in a file and send the path.',
  'mode.freesplit.other': 'TEAM MODE NOW: {name}. Free AI does the research; you (Claude Pro) help only with jobs the lead gives you (skills, second QC). {proSmall}',
  'mode.tandem.max': 'TEAM MODE NOW: {name}: two Claude panels, as in the Tandem app. You lead and decide who does what. {proLimit}',
  'mode.tandem.other': 'TEAM MODE NOW: {name}: two Claude panels, as in the Tandem app. {proSmall}',
  'mode.prosplit.max': 'TEAM MODE NOW: {name}. {planner}',
  'mode.prosplit.other': 'TEAM MODE NOW: {name}. You (Claude Pro) do ALL the hands-on work the lead sends you: driving Flow with the flow_* tools, research, downloads, file and batch work, with your skills and agents. {doer} {proSmall}',
  'mode.trio.max': 'TEAM MODE NOW: {name}. {planner}\nWho gets which job (cheapest panel that can do it):\n- Gemini ("gemini"): driving Flow (flow_* tools), web search research, downloads, batch file work, anything long or repetitive. Its limit is large: give it the bulk.\n- Claude Pro ("pro"): what only Claude can do: your skills and agents, and a second-opinion QC. Its limit is small: short jobs only.\n- You (Max): the plan, the prompts, the final judgement.',
  'mode.trio.gemini': 'TEAM MODE NOW: {name}. You (Gemini) do the bulk hands-on work the lead sends you: driving Flow with the flow_* tools, web research, downloads, batch file work. {doer} Claude Pro handles the skills jobs.',
  'mode.trio.other': 'TEAM MODE NOW: {name}. You (Claude Pro) do the jobs only Claude can do: skills and agents, second-opinion QC. Gemini drives Flow and does the bulk work; don\'t drive Flow unless the lead asks. {doer} {proSmall}',
  'handover.head': '[Handover from Ensemble: {fromName} ran out of usage (back about {until}). You take over its work{leadPart}.]',
  'handover.leadPart': ' AND its role: you are now the LEAD',
  'handover.carry': 'Carry on from that point. First check what is already done (files on disk, messages above) so you do not redo or overwrite it. {roleEnd} Do not message {fromName}: it cannot answer until its usage resets.',
  'handover.endLead': 'As the new lead, finish the plan and report to the user when done.',
  'handover.endHelper': 'When done, report to the lead as usual.',
  'kickoff.general': 'Rules of this mode: nothing extra. Work as directly as in Claude Code. A small job (a question, one edit, a few steps) you do yourself right away, even in a team mode where you normally only plan: no written plan, no messages to the team. Bring in the team only when that clearly saves usage or time: long research, bulk or repetitive work, a second opinion. Pick sensible defaults and ask the user only for decisions that are really theirs, all in one question. If an account runs out of usage, Ensemble hands the work on with a note: whoever takes over goes on from where it stopped, checking what is already done first. The usual file rules still apply (products are never set up here: that is mode 3).',
  'kickoff.production': 'Rules of this mode: only make stills and videos. Read this product\'s CLAUDE.md first and follow ITS OWN workflow, locks, QC and money rules. No new research and no product setup. If something it needs is missing (reference, lock, outlier), ask the user. Never start or set up another product here. Save results as new files in this product\'s folder.',
  'kickoff.research': 'Rules of this mode: helpers collect, the lead checks and sums up, with a source for every fact. Generate nothing (no Flow generations, no paid jobs) and never follow, like, comment or message anyone.',
};

/** Phrases a variant may never drop (safety and the user's own rules). */
export const LOCKED = {
  workModes: ['Never make a product folder yourself', 'only ever starts in mode 3'],
  'kickoff.research': ['never follow, like, comment or message anyone', 'Generate nothing'],
  'kickoff.production': ['money rules', 'Never start or set up another product here'],
  'kickoff.general': ['The usual file rules still apply'],
  planner: ['If a helper fails the same step twice'],
  'handover.carry': ['so you do not redo or overwrite it', 'Do not message {fromName}'],
  'mode.claude.gemini': ['You are not used in this mode'],
};

export const KEYS = Object.keys(V1);
const holes = (s) => [...new Set(String(s).match(/\{\w+\}/g) || [])];
/** Fill {name} holes; unknown holes stay as they are. */
export const fill = (s, vars = {}) => String(s).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

/** Is this new text allowed for this key? Same holes as v1, locked phrases kept, not empty, not huge. */
export function checkText(key, text) {
  if (!KEYS.includes(key)) return `"${key}" is not on the tunable surface.`;
  const t = String(text ?? '');
  if (!t.trim()) return 'Empty text.';
  if (t.length > Math.max(4000, V1[key].length * 3)) return 'Too long (over 3× the original).';
  const need = holes(V1[key]), got = holes(t);
  const lost = need.filter((h) => !got.includes(h)), extra = got.filter((h) => !need.includes(h));
  if (lost.length) return `Drops the placeholder(s) ${lost.join(', ')}.`;
  if (extra.length) return `Adds unknown placeholder(s) ${extra.join(', ')}.`;
  const gone = (LOCKED[key] || []).filter((p) => !t.includes(p));
  if (gone.length) return `Removes a locked rule: "${gone[0]}".`;
  return '';
}

/** A small line diff for one key, for the card and the lessons file. */
export function diffText(key, before, after) {
  const a = String(before).split('\n'), b = String(after).split('\n');
  const out = [`@@ ${key}`];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) out.push('  ' + a[i]);
    else { if (a[i] != null) out.push('- ' + a[i]); if (b[i] != null) out.push('+ ' + b[i]); }
  }
  return out.join('\n');
}

export class Harness {
  /** seal = a file OUTSIDE the panels' reach holding the hash of the last harness.json Ensemble wrote. */
  constructor(dir, { seal } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'harness.json');
    this.sealFile = seal || '';
    this.override = null; // a tune run's variant: used for that run only, never saved as active
    this.problem = '';    // why the file on disk was not used (shown to the user)
    this.load();
  }
  fresh() { return { active: 1, versions: [{ v: 1, at: Date.now(), note: "v1 = Ensemble's built-in texts (12-17)", texts: { ...V1 } }], pending: null }; }
  load() {
    let raw = null, d = null;
    try { raw = fs.readFileSync(this.file, 'utf8'); d = JSON.parse(raw); } catch {}
    const sealed = this.sealFile ? (() => { try { return fs.readFileSync(this.sealFile, 'utf8').trim(); } catch { return ''; } })() : '';
    this.problem = '';
    if (raw != null && this.sealFile && sealed && sha(raw) !== sealed) {
      // Changed by something other than Ensemble (e.g. a panel's write): keep it aside, start from v1, tell the user.
      const aside = this.file.replace(/\.json$/, `.changed-${Date.now()}.json`);
      try { fs.renameSync(this.file, aside); } catch {}
      this.problem = `tune\\harness.json was changed outside Ensemble, so it was set aside (${path.basename(aside)}) and the built-in texts (v1) are in use.`;
      d = null;
    }
    if (d && Array.isArray(d.versions) && d.versions.length) {
      // every version must still pass the surface rules, or that version is dropped
      d.versions = d.versions.filter((x) => x.v === 1 || Object.entries(x.texts || {}).every(([k, t]) => !checkText(k, t)));
      if (!d.versions.some((x) => x.v === 1)) d.versions.unshift(this.fresh().versions[0]);
      d.versions.find((x) => x.v === 1).texts = { ...V1 }; // v1 is always today's built-in texts
      if (!d.versions.some((x) => x.v === d.active)) d.active = 1;
    } else d = this.fresh();
    this.d = d;
    this.save();
  }
  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const raw = JSON.stringify(this.d, null, 1);
    fs.writeFileSync(this.file, raw);
    if (this.sealFile) { fs.mkdirSync(path.dirname(this.sealFile), { recursive: true }); fs.writeFileSync(this.sealFile, sha(raw)); }
  }
  version(v = this.d.active) { return this.d.versions.find((x) => x.v === v); }
  /** The texts in use: a run's override, else the active version; any key a version lacks falls back to v1. */
  texts() { return { ...V1, ...(this.version()?.texts || {}), ...(this.override || {}) }; }
  t(key, vars) { return fill(this.texts()[key], vars); }
  summary() { return { active: this.d.active, versions: this.d.versions.map((x) => ({ v: x.v, at: x.at, note: x.note, diff: x.diff || '' })), pending: this.d.pending }; }
  /** A tune round's winner waits here for the user's Approve; nothing changes before that. */
  propose(p) { this.d.pending = { ...p, at: Date.now() }; this.save(); return this.d.pending; }
  approve() {
    const p = this.d.pending;
    if (!p) return { ok: false, error: 'Nothing waiting.' };
    const base = this.version(p.from) || this.version();
    const err = Object.entries(p.change || {}).map(([k, t]) => checkText(k, t)).find(Boolean);
    if (err) return { ok: false, error: err };
    const v = Math.max(...this.d.versions.map((x) => x.v)) + 1;
    this.d.versions.push({ v, at: Date.now(), from: base.v, note: p.note || '', diff: p.diff || '', evidence: p.evidence || null, texts: { ...base.texts, ...p.change } });
    this.d.active = v; this.d.pending = null; this.save();
    return { ok: true, v };
  }
  reject() { const had = !!this.d.pending; this.d.pending = null; this.save(); return { ok: had }; }
  rollback(v) {
    if (!this.version(+v)) return { ok: false, error: `There is no v${v}.` };
    this.d.active = +v; this.save();
    return { ok: true, v: +v };
  }
}

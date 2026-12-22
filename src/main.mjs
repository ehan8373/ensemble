// Ensemble — Electron main process.
import { app, BrowserWindow, ipcMain, shell, Notification, dialog, nativeImage, powerSaveBlocker, safeStorage } from 'electron';
import { saveAttachment, checkAttachments, attachmentNote, inlineText, kindOf, MAX_FILE } from './attachments.mjs';
import path from 'node:path';
import { spawn as spawnTool } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ClaudeBackend } from './backends/claude-backend.mjs';
import { copyClaudeSession, syncNewestSession, pickNextAccount, resetTime, isFull, buildHandoff } from './failover.mjs';
import { GeminiBackend } from './backends/gemini-backend.mjs';
import { OpenAIBackend } from './backends/openai-backend.mjs';
import { ProviderStore, SIGNUP_URLS, touchesFolder } from './providers.mjs';
import { CodexBackend } from './backends/codex-backend.mjs';
import * as B from './blocks.mjs';
import { startToolServer } from './mcp-http.mjs';
import { FlowBrowser, flowTools, findChrome } from './flow.mjs';
import { makePolicy } from './policy.mjs';
import { Relay } from './relay.mjs';
import { FileLocks } from './locks.mjs';
import { ProductsWatch, previousVersion } from './products-watch.mjs';
import { MODES, isSetupDoc, listProducts, startMode } from './modes.mjs';
import { Harness } from './harness.mjs';
import { singleInstance, quitWhenAllClosed } from './lifecycle.mjs';
import { hardExitSoon } from './hard-exit.mjs';
import { TuneRound, listTasks, estimateRound, roundMinutes, DEFAULT_LIMITS } from './tune.mjs';
import { HistoryRecorder, listSessions, loadSession, searchSessions, toMarkdown, isSessionId } from './history.mjs';
import { UsageLog, summarize } from './usage-log.mjs';
import { startPhoneServer, phoneConfig, lanAddresses, tailscaleSelf } from './phone.mjs';
import { createDoor } from './phone-direct.mjs';
import { qrSvg } from './qr.mjs';
import { webReadTools } from './webread.mjs';
import { createHash } from 'node:crypto';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ROOT = path.resolve(__dirname, '..');

// Every window handler is also kept here, so the phone page (phone.mjs) runs EXACTLY the same code as the window's
// buttons (only an allow-listed few, see phoneAct).
const handlers = {};
{ const h = ipcMain.handle.bind(ipcMain); ipcMain.handle = (ch, fn) => { handlers[ch] = fn; return h(ch, fn); }; }

// `--e2e <dir>`: stand-in engines (no accounts used) + scripted click-through test of the window.
// The test works in a throw-away copy of Downloads (<dir>\sandbox), never the real one.
const E2E = process.argv.includes('--e2e');
const E2E_DIR = E2E ? path.resolve(process.argv[process.argv.indexOf('--e2e') + 1] || 'e2e-out') : null;
// One copy at a time (12-17, lifecycle.mjs): a second start brings the open window to the front and ends here, before it
// touches anything. Test runs (--e2e, --selftest, --live) have their own data and may run beside the real app.
const ONE_COPY = !E2E && !process.argv.includes('--selftest') && !process.argv.includes('--live');
if (ONE_COPY && !singleInstance(app, () => win)) { app.quit(); process.exit(0); }

// The test window keeps its own app data (window storage), apart from the real Ensemble's
// %APPDATA%\ensemble: a test run must not change the real window's remembered state, nor read it (found 12-16).
if (E2E) { // fresh every run (a hand-check window with E2E_HOLD keeps what it is given)
  const ud = path.join(E2E_DIR, 'userdata');
  if (!process.env.E2E_HOLD) fs.rmSync(ud, { recursive: true, force: true });
  app.setPath('userData', ud);
}
const DOWNLOADS = E2E ? path.join(E2E_DIR, 'sandbox') : path.resolve(process.env.ENSEMBLE_FOLDER || path.join(os.homedir(), 'Downloads'));
if (E2E) (await import('../test/e2e.mjs')).prepareSandbox(DOWNLOADS);
const RESEARCH = path.join(DOWNLOADS, 'Research');
const PRODUCTS = path.join(DOWNLOADS, 'PRODUCTS');
fs.mkdirSync(RESEARCH, { recursive: true });

// Each Claude account's own folder (settings, saved conversations), OUTSIDE the work folder the AIs may read.
const PROFILES = path.join(os.homedir(), '.ensemble', 'profiles');
fs.mkdirSync(PROFILES, { recursive: true });

// Ensemble's own things live in C:\Users\<you>\.ensemble, outside the work folder:
// the Gemini login (GEMINI_CLI_HOME) and the saved history. The policy refuses any tool call naming .ensemble / .gemini.
const ENSEMBLE_HOME = path.join(os.homedir(), '.ensemble');
const GEMINI_HOME = path.join(ENSEMBLE_HOME, 'profiles', 'gemini');
fs.mkdirSync(GEMINI_HOME, { recursive: true });
const HISTORY = E2E ? path.join(E2E_DIR, 'history') : path.join(ENSEMBLE_HOME, 'history');
// The tunable prompt texts (12-17, harness.mjs): ensemble\tune\harness.json. Its seal (a hash Ensemble writes) lives in the app's
// own data folder, outside Downloads, so a panel that edits harness.json cannot change the team's prompts: Ensemble ignores an unsealed file.
const TUNE_DIR = E2E ? path.join(E2E_DIR, 'tune') : path.join(ROOT, 'tune');
if (E2E && !process.env.E2E_HOLD) fs.rmSync(TUNE_DIR, { recursive: true, force: true }); // fresh every test run, like the test's app data
const harness = new Harness(TUNE_DIR, { seal: path.join(app.getPath('userData'), 'harness.seal') });
// Google Flow runs in its own Chrome window with this private profile (holds the Google sign-in; see flow.mjs).
const FLOW_PROFILE = path.join(ENSEMBLE_HOME, 'profiles', 'flow-chrome');
if (E2E) fs.rmSync(HISTORY, { recursive: true, force: true });

// Your own skills and agents (C:\Users\<you>\.claude) are linked into each profile (directory junctions,
// so edits in one place show in both). Your hooks are copied in too (see below).
const HOME_CLAUDE = path.join(os.homedir(), '.claude');
function linkPersonalSetup(profileDir) {
  const link = (target, at) => {
    try {
      if (!fs.existsSync(target)) return;
      try { fs.lstatSync(at); return; } catch {} // already there (link or real folder): leave it
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.symlinkSync(target, at, 'junction');
    } catch (e) { console.error('link failed', at, e.message); }
  };
  link(path.join(HOME_CLAUDE, 'agents'), path.join(profileDir, 'agents'));
  // Hooks: copy the "hooks" block of your settings.json into the profile's
  // settings.json on every start, so changes to your hooks carry over. Other profile settings are kept.
  try {
    const home = JSON.parse(fs.readFileSync(path.join(HOME_CLAUDE, 'settings.json'), 'utf8'));
    const file = path.join(profileDir, 'settings.json');
    let prof = {};
    try { prof = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (home.hooks) prof.hooks = home.hooks; else delete prof.hooks;
    fs.writeFileSync(file, JSON.stringify(prof, null, 2));
  } catch (e) { console.error('hooks sync failed', profileDir, e.message); }
  const skills = path.join(HOME_CLAUDE, 'skills');
  if (fs.existsSync(skills)) {
    for (const d of fs.readdirSync(skills, { withFileTypes: true })) {
      if (d.isDirectory()) link(path.join(skills, d.name), path.join(profileDir, 'skills', d.name));
    }
  }
}

// Settings that survive a restart (C:\Users\<you>\.ensemble\settings.json; tests use their own folder).
const SETTINGS_FILE = E2E ? path.join(E2E_DIR, 'settings.json') : path.join(ENSEMBLE_HOME, 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { return {}; } };
// flowAskCredits: card before each Flow generation (on by default: generations can cost credits).
const settings = { proPanel: false, failover: true, flowAskCredits: !E2E, teamMode: 'team', ...readSettings() };
if (E2E) { const mi = process.argv.indexOf('--mode'); settings.teamMode = mi > 0 ? process.argv[mi + 1] : 'team'; }
if (!E2E && !settings.mapSeen) { settings.mapSeen = true; settings.teamMode = 'blocks'; } // 12-22: the team map is the normal view now; the panels stay in the team list
if (!['blocks', 'team', 'claude', 'split', 'freesplit', 'tandem', 'prosplit', 'trio'].includes(settings.teamMode)) settings.teamMode = 'team';
// Team map (12-22, blocks.mjs): PANELS then holds the user's blocks and changes while the app runs.
const BLOCKS = settings.teamMode === 'blocks';
const team = B.cleanTeam(settings.blocks);
const titles = settings.modelTitles || {}; // 'opus' -> 'Opus 5.6', as the engine reported it
// Which panels a mode needs (12-14): the Pro modes always have Pro; Tandem and "Max plans, Pro does" run without Gemini.
const PRO_MODES = ['tandem', 'prosplit', 'trio'];
const PLAN_MODES = ['claude', 'split', 'freesplit', 'prosplit', 'trio']; // Max stays lead (no Swap roles)
// freesplit (12-14): Max + the Free AI panel (free providers / Ollama) instead of Gemini.
const panelIdsFor = (mode, proPanel) => ['max', ...(['tandem', 'prosplit', 'freesplit'].includes(mode) ? [] : ['gemini']), ...(mode === 'freesplit' ? ['free'] : []), ...(proPanel || PRO_MODES.includes(mode) ? ['pro'] : [])];
if (E2E) settings.proPanel = process.argv.includes('--pro');
else if (process.argv.includes('--pro')) settings.proPanel = true; // live test with 3 panels (not saved)
const saveSettings = () => fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));

// Panel registry: type = which engine (claude | gemini), role = lead | helper (exactly one lead).
// Claude Pro (type claude, id 'pro', its own API key) is optional: top-bar switch, off by default (session 3).
const ALL_PANELS = {
  max: { id: 'max', type: 'claude', label: 'Max', role: 'lead', model: 'opus' },
  gemini: { id: 'gemini', type: 'gemini', label: 'Gemini', role: 'helper', model: '' },
  pro: { id: 'pro', type: 'claude', label: 'Pro', role: 'helper', model: 'sonnet' }, // Sonnet: the Pro plan's limit is much smaller
  free: { id: 'free', type: 'free', label: 'Free AI', role: 'helper', model: '' }, // free providers + Ollama (providers.mjs)
};
const blockOf = (id) => team.blocks.find((b) => b.id === id);
const blockPanel = (b) => { const a = B.accountOfBlock(team, b.id); return { id: b.id, type: a.vendor === 'api' ? 'free' : a.vendor, vendor: a.vendor, account: a.id, label: B.blockNames(team, titles)[b.id], role: b.id === team.lead ? 'lead' : 'helper', model: b.model }; };
const PANELS = BLOCKS ? team.blocks.map(blockPanel) : panelIdsFor(settings.teamMode, settings.proPanel).map((id) => ALL_PANELS[id]);
const sameTeam = (mode) => (mode === 'blocks' || BLOCKS ? mode === 'blocks' && BLOCKS : panelIdsFor(mode, settings.proPanel).join() === PANELS.map((p) => p.id).join());
const many = () => BLOCKS || PANELS.length > 2;
const configDirOf = (p) => (p.type === 'gemini' ? GEMINI_HOME : p.type === 'free' ? path.join(ENSEMBLE_HOME, 'free') : p.type === 'codex' ? path.join(ENSEMBLE_HOME, 'profiles', p.account) : path.join(PROFILES, p.account || p.id));
// Free AI providers + the user's own keys: <home>\.ensemble\providers.json (tests: their own folder).
const providers = new ProviderStore(E2E ? path.join(E2E_DIR, 'providers.json') : path.join(ENSEMBLE_HOME, 'providers.json'));

let win;
const backends = {};
const pendingApprovals = new Map(); // id -> resolve
const tuneListeners = new Set(); // 🧪 Tune: watches panel events during a round (see tuneEngines)
let approvalSeq = 0;

const history = new HistoryRecorder({ dir: HISTORY, panels: PANELS });
// Per-step usage log (12-15): which kind of step spends each panel's allowance. Files: ~\.ensemble\usage-log\<day>.jsonl
const USAGE_LOG = E2E ? path.join(E2E_DIR, 'usage-log') : path.join(ENSEMBLE_HOME, 'usage-log');
if (E2E) fs.rmSync(USAGE_LOG, { recursive: true, force: true });
const usageLog = new UsageLog({ dir: USAGE_LOG, session: () => history.s?.id || '' });
const turnTools = {}; // non-Claude panel -> tool names used in the answer being written
// Everything the window is shown also goes to the history recorder.
function send(ev) {
  try { history.event(ev); } catch (e) { console.error('history', e); }
  try { phoneSeen(ev); } catch {}
  if (win && !win.isDestroyed()) win.webContents.send('ev', ev); // a closed or reloading window must not break the work (12-17)
}

const byId = (id) => PANELS.find((p) => p.id === id);
const labelOf = (id) => (byId(id) ? `${byId(id).label} (${byId(id).role})` : 'an AI that was removed');
const leadId = () => PANELS.find((p) => p.role === 'lead').id;
const who = (x) => (BLOCKS ? `${x.label} on ${team.accounts.find((a) => a.id === x.account)?.label}` : x.type === 'gemini' ? 'Gemini (Google)' : x.type === 'free' ? 'Free AI (free models)' : `Claude ${x.label}`);
const teamLine = (p) => PANELS.filter((x) => x.id !== p.id && (!BLOCKS || p.role === 'lead' || x.role === 'lead')).map((x) => `${who(x)} = "${x.id}" (${x.role})`).join(', ');

// After a role swap or a Continue from history, a panel's conversation still shows its OLD role. The next message it
// gets starts with a short note, so it does not get confused by its own earlier messages (found in the live test).
const roleNotes = {};
function noteRoles(why) {
  for (const p of PANELS) {
    const rest = PANELS.filter((x) => x.id !== p.id).map((x) => `${x.label} is the ${x.role.toUpperCase()}`).join(', ');
    roleNotes[p.id] = `[Note from Ensemble: ${why}. Roles NOW: you (${p.label}) are the ${p.role.toUpperCase()}, ${rest}. Earlier messages may show the old roles or old instructions; follow your current role.]`;
  }
}
// Flow generation cards switch: what each panel was last told (its prompt says the launch value) + a pending note.
const flowTold = {}, flowNote = {};
for (const p of PANELS) flowTold[p.id] = !!settings.flowAskCredits;
function toEngine(id, text, files = []) {
  if (BLOCKS) text = blockReady(id, text);
  const n = [roleNotes[id], flowNote[id]].filter(Boolean).join('\n');
  roleNotes[id] = null;
  if (flowNote[id]) { flowNote[id] = null; flowTold[id] = !!settings.flowAskCredits; }
  if (n) text = `${n}\n\n${text}`;
  if (!files.length) return backends[id].send(text);
  // Attachments (12-16): every panel gets the paths; Claude also sees the pictures themselves; Free AI gets text files inlined.
  const free = byId(id).type === 'free';
  text = `${text}\n\n${attachmentNote(files, { free })}`;
  if (free) { const t = inlineText(files); if (t) text += `\n\n${t}`; }
  return byId(id).type === 'claude' ? backends[id].send(text, imageBlocks(files)) : backends[id].send(text);
}
// Pictures for a Claude panel as image blocks: ≤ 1568 px on the long side and ≤ 3.75 MB each (≤ 5 MB once base64),
// at most 8 per message and 15 MB in all. A picture that can't be made small enough is sent by path only.
const IMG_MAX = 3.75 * 1024 * 1024;
function imageBlocks(files) {
  const out = [];
  let total = 0;
  for (const f of files) {
    if (f.kind !== 'image' || out.length >= 8) continue;
    const e = path.extname(f.path).slice(1).toLowerCase();
    let data = null, mt = '';
    try {
      const raw = fs.readFileSync(f.path);
      if (['png', 'jpg', 'jpeg'].includes(e)) {
        let img = nativeImage.createFromBuffer(raw);
        if (img.isEmpty()) continue;
        const { width, height } = img.getSize();
        if (raw.length <= IMG_MAX && Math.max(width, height) <= 1568) { data = raw; mt = e === 'png' ? 'image/png' : 'image/jpeg'; }
        else {
          if (Math.max(width, height) > 1568) img = img.resize(width >= height ? { width: 1568, quality: 'best' } : { height: 1568, quality: 'best' });
          data = img.toJPEG(85); mt = 'image/jpeg';
        }
      } else if (['gif', 'webp'].includes(e) && raw.length <= IMG_MAX) { data = raw; mt = `image/${e}`; }
    } catch { continue; }
    if (!data || data.length > IMG_MAX || total + data.length > 15 * 1024 * 1024) continue;
    total += data.length;
    out.push({ type: 'image', source: { type: 'base64', media_type: mt, data: data.toString('base64') } });
  }
  return out;
}
// Attachments are saved by Ensemble (never by a panel) into Downloads\_attachments\<day>\ (see attachments.mjs).
const ATTACH = path.join(DOWNLOADS, '_attachments');
const fileList = (files) => files.map((f) => ({ name: f.name, path: f.path, size: f.size, kind: f.kind }));
ipcMain.handle('attach-save', (_e, name, bytes) => {
  try { return saveAttachment(ATTACH, String(name || ''), Buffer.from(bytes || [])); } catch (e) { return { ok: false, error: e.message }; }
});
// Right-side area (12-16): today's attachments, and a read-only file viewer. The viewer asks the SAME policy the
// panels' Read tool goes through (makePolicy: inside Downloads only, login folders never), as a helper with no cards.
ipcMain.handle('attach-list', () => {
  const d = new Date(), dayDir = path.join(ATTACH, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  try {
    return fs.readdirSync(dayDir, { withFileTypes: true }).filter((x) => x.isFile()).map((x) => {
      const p = path.join(dayDir, x.name), st = fs.statSync(p);
      return { path: p, name: x.name, size: st.size, kind: kindOf(x.name), t: st.mtimeMs };
    }).sort((a, b) => b.t - a.t);
  } catch { return []; }
});
const viewPolicy = makePolicy({ panel: { id: 'viewer', role: 'helper' }, downloads: DOWNLOADS, research: RESEARCH, askUser: async () => ({ behavior: 'deny', message: 'no cards for the viewer' }), locks: { check: () => null, claim: () => null, release: () => {} }, watch: {} });
const VIEW_TEXT = 400 * 1024, VIEW_IMG = 15 * 1024 * 1024;
ipcMain.handle('file-view', async (_e, raw) => {
  const p = String(raw || '').trim().replace(/^["'`]+|["'`.,;:)]+$/g, '');
  if (!p || !path.isAbsolute(p)) return { ok: false, error: 'Not a full file path.' };
  const abs = path.resolve(p);
  const r = await viewPolicy('Read', { file_path: abs });
  if (r.behavior !== 'allow') return { ok: false, error: r.message || 'Not allowed.' };
  let st; try { st = fs.statSync(abs); } catch { return { ok: false, error: 'File not found.' }; }
  if (st.isDirectory()) return { ok: true, path: abs, kind: 'folder', list: fs.readdirSync(abs).slice(0, 300) };
  const kind = kindOf(abs), ext = path.extname(abs).slice(1).toLowerCase();
  if (kind === 'image') {
    if (st.size > VIEW_IMG) return { ok: false, error: 'Picture too big to show here.' };
    const mt = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[ext];
    if (!mt) return { ok: true, path: abs, kind: 'other', size: st.size };
    return { ok: true, path: abs, kind: 'image', size: st.size, src: `data:${mt};base64,${fs.readFileSync(abs).toString('base64')}` };
  }
  const buf = Buffer.alloc(Math.min(st.size, VIEW_TEXT));
  const fd = fs.openSync(abs, 'r'); try { fs.readSync(fd, buf, 0, buf.length, 0); } finally { fs.closeSync(fd); }
  if (buf.includes(0)) return { ok: true, path: abs, kind: 'other', size: st.size };
  return { ok: true, path: abs, kind: 'text', size: st.size, text: buf.toString('utf8'), cut: st.size > VIEW_TEXT };
});

function rolePrompt(p) {
  if (p.type === 'codex') return [`You are one member of a team of AI assistants inside the desktop app "Ensemble". The lead (${who(byId(leadId()))}) gives you jobs; your final answer goes back to the lead by itself.`, blockOf(p.id)?.job ? `You are here for: ${blockOf(p.id).job}.` : '', `Working folder: ${DOWNLOADS}. You can read files but not change anything. Keep the answer short and concrete, and say so when you could not do something.`].filter(Boolean).join('\n');
  const many = BLOCKS || PANELS.length > 2;
  const partner = PANELS.find((x) => x.id !== p.id) || p;
  const claude = p.type === 'claude';
  const srv = claude ? 'mcp__tandem__' : '';
  const free = p.type === 'free';
  const from = claude || free ? '' : ' (from the "ensemble" tool server)';
  const sendTool = many ? `${srv}send_to${from} (to = the panel's name)` : `${srv}send_to_partner${from}`;
  const askTool = `${srv}ask_user${from}`;
  return [
    `You are running inside "Ensemble", a desktop app where several AI assistants (Claude and Gemini) work as one team for the user.`,
    many
      ? `This panel is ${who(p).toUpperCase()} ("${p.id}"). Current role: ${p.role.toUpperCase()}. The rest of the team: ${teamLine(p)}. (Wherever this text or a message says "your partner", it means the team member you are working with.)`
      : `This panel is ${who(p).toUpperCase()}. Current role: ${p.role.toUpperCase()}. Your partner is ${who(partner)} (${partner.role}).`,
    `Working folder: ${DOWNLOADS}. You may read anything in it.`,
    p.role === 'helper'
      ? `As helper you write files inside ${RESEARCH}, and NEW files (never overwrite) inside a product's 05_competitor_ref folder (${DOWNLOADS}\\PRODUCTS\\<product>\\05_competitor_ref). yt-dlp, gallery-dl, ffmpeg/ffprobe, curl/Invoke-WebRequest and Python scripts run without asking the user when you save into those folders: always give downloaders an absolute output path there (yt-dlp -o "<folder>\\%(id)s.%(ext)s" or -P), and give ffmpeg an absolute output path there as its last argument.`
      : `As lead, never overwrite an existing file in ${PRODUCTS} — save changes as a new version file. A new version of an existing workflow file (.md .json .ps1 .py) there may need the user's OK first; if they refuse, do not retry it. After each of your shell commands the app checks that no existing PRODUCTS file changed or disappeared.`,
    `Moving or renaming with Move-Item / Rename-Item runs without asking when source and target are full literal paths inside ${p.role === 'helper' ? RESEARCH : `${DOWNLOADS} (not in PRODUCTS)`}, without -Force, wildcards or a pipe; otherwise it asks the user.`,
    `If a write is refused because your partner is writing that file, do not retry at once: wait for their message or use another file.`,
    ``,
    harness.t('relay.talk', { sendTool }),
    ...(many ? [p.role === 'lead'
      ? BLOCKS ? `As lead, always say who a message is for (to = its name in quotes, from your team list); give each helper its own job.` : `As lead, always say who a message is for (to = ${PANELS.filter((x) => x.id !== p.id).map((x) => `"${x.id}"`).join(' or ')}); give each helper its own job, and don't give two helpers the same job.`
      : `Send results to the lead (to = "lead", or ${srv}send_to_partner, which always goes to the lead). Message another helper directly only when the lead told you to work with it.`] : []),
    harness.t('relay.end'),
    harness.t('relay.short'),
    claude
      ? `To look at files use the built-in Glob, Grep and Read tools, not shell commands: they run without asking the user. Use the shell only when no built-in tool can do the job.`
      : `To look at files use your file tools (read_file, list_dir, find/grep), not shell commands: reads inside the working folder run without asking the user. Use the shell only when no file tool can do the job; every shell command is checked by Ensemble and some need the user's OK. Write files with your write_file tool (always absolute paths). If Ensemble refuses an action, do not try to get around it another way.`,
    ...(claude ? [
      `Browser: you have no browser of your own here (no Claude in Chrome). Use web_read or web search for public pages; if a job needs a site where the user is signed in, tell the user.`,
      `The user's own Claude Code skills and agents are available.`,
    ] : free ? [
      `You run on free AI models (the provider can change during a job; the conversation carries over). Research tools: web_search and web_fetch. You have no browser and no Flow tools: if a job needs the user's signed-in browser or Flow, tell the lead. Always give the source URL for every fact; write "not found" instead of guessing.`,
    ] : [
      `You have Google Search and web fetch for research. You have no browser of your own; if a job needs the user's signed-in browser, tell your partner.`,
    ]),
    ...(free ? [] : [`Google Flow (video/image generation): Ensemble has a Flow window (its own Chrome, signed in by the user) that you operate with the flow_* tools${claude ? ' (mcp__tandem__flow_look, flow_click, flow_type, flow_scroll, flow_upload, flow_download, flow_wait, flow_open)' : ' from the "ensemble" tool server'}. Always flow_look first and again after each action; use the element numbers it gives. In Ensemble this Flow window is the MAIN way to use Flow : use these tools for Flow. Where a skill or agent says to run Flow in a browser, do those same Flow steps with the flow_* tools instead (same prompts, references, settings and checks as the skill says; if you hand Flow work to a subagent, tell it to use the mcp__tandem__flow_* tools). ${settings.flowAskCredits ? 'Anything that may start a generation (Generate/Create/Extend/Upscale, Enter in the prompt box) asks the user on a card: if they deny, do not retry.' : 'The user switched the card for Flow generations off: Generate/Create/Extend/Upscale run WITHOUT asking, so go ahead with generations the task needs. Deleting things in Flow still asks the user; if they deny, do not retry.'} Never type a password or sign in for the user. Only one panel should drive Flow at a time: ${many ? 'the lead decides which one' : 'agree with your partner who does'}.`]),
    ...(free ? [] : [`Reading public web pages (12-15): use web_read${claude ? ' (mcp__tandem__web_read)' : ' from the "ensemble" tool server'}: it returns the page's main text (and a shop's own product name/price/rating), far cheaper than a screenshot or a browser. Use find = "price, shipping" for specific facts, links = true for a page's links; the full page is saved to a file you can search. Prefer it for competitor stores, product listings, articles and docs. Sites that need the user's sign-in (Instagram, Facebook, TikTok, Flow) still need Chrome / the flow_* tools.`]),
    `Asking the user: use ${askTool} when you need a decision only the user can make; it waits for their answer.`,
    p.role === 'lead'
      ? `As LEAD you own the task: break the goal into numbered steps, do the main work, give the helper${many ? 's' : ''} self-contained research/checking jobs, and decide when the task is done. When finished, tell the user (in your normal reply) what was done and where the files are.`
      : `As HELPER you do what the lead asks, then send back a short result (and file paths in ${RESEARCH}). Do not start new work on your own.`,
    ...(p.role === 'lead' ? [harness.t('workModes')] : []),
    ...modeLines(p),
  ].join('\n');
}

// Team mode (top-bar switch, saved; user 2026-12-14). Overrides the general lead/helper split above.
//   team   = Claude + Gemini as before (the lead decides who does what)
//   claude = All Claude: the Claude lead works alone, like Claude Code (Gemini is not used; Claude Pro may help)
//   split  = Claude plans + checks, Gemini does all hands-on work (Flow driving, downloads, batch file work)
//   tandem   = Max + Pro only, like the old Tandem app (the lead decides; no Gemini panel)
//   prosplit = Max plans + checks, Pro does the hands-on work (no Gemini panel)
//   trio     = Max plans + checks, Gemini does Flow/bulk work, Pro does Claude-only jobs (Chrome, skills, 2nd QC)
const TEAM_MODES = { blocks: 'Team map', claude: 'All Claude', split: 'Claude plans, Gemini does', freesplit: 'Claude plans, free AIs do', team: 'Claude + Gemini',
  tandem: 'Tandem (Max + Pro)', prosplit: 'Max plans, Pro does', trio: 'Max plans, Gemini + Pro do' };
// The texts of these lines are on the tunable surface (harness.mjs, tune\harness.json); the structure stays here.
const PLANNER = (doers, extra = '') => harness.t('planner', { doers, extra });
const DOER = () => harness.t('doer');
const PRO_SMALL = () => harness.t('proSmall');
const PRO_LIMIT = () => harness.t('proLimit');
function modeLines(p) {
  if (BLOCKS) return blockLines(p);
  const m = settings.teamMode, name = `"${TEAM_MODES[m]}"`;
  const hasPro = PANELS.some((x) => x.id === 'pro');
  const L = (key, vars = {}) => ['', harness.t(key, { name, RESEARCH, PRODUCTS, doer: DOER(), proSmall: PRO_SMALL(), proLimit: PRO_LIMIT(), ...vars })];
  if (m === 'claude') return p.type === 'gemini' ? L('mode.claude.gemini') : L('mode.claude.other', { proTail: hasPro ? harness.t('mode.claude.proTail') : '' });
  if (m === 'split') return p.type === 'gemini' ? L('mode.split.gemini') : p.id === 'max' ? L('mode.split.max', { planner: PLANNER('Gemini') }) : L('mode.split.other');
  if (m === 'freesplit') {
    if (p.id === 'max') return [...L('mode.freesplit.max', { proTail: hasPro ? harness.t('mode.freesplit.proTail') : '' }),
      // the user's privacy rule is not on the tunable surface
      `Privacy (user's rule): never paste the CONTENTS of product files (${PRODUCTS}) into a message to Free AI; give the file path. When it reads a product file, Ensemble keeps that job on Ollama / Google AI Studio only.`];
    if (p.type === 'free') return L('mode.freesplit.free');
    return L('mode.freesplit.other');
  }
  if (m === 'tandem') return p.id === 'max' ? L('mode.tandem.max') : L('mode.tandem.other');
  if (m === 'prosplit') return p.id === 'max' ? L('mode.prosplit.max', { planner: PLANNER('Claude Pro', ` ${PRO_LIMIT()}`) }) : L('mode.prosplit.other');
  if (m === 'trio') {
    if (p.id === 'max') return L('mode.trio.max', { planner: PLANNER('the right helper', '') });
    if (p.type === 'gemini') return L('mode.trio.gemini');
    return L('mode.trio.other');
  }
  return [];
}
// --- alerts (session 3): sound (in the window) + Windows pop-up + taskbar flash ---
// kind: 'pause' | 'approval' | 'question' | 'red'. Pop-ups show when the window is not in front, and always for red.
const alertLog = []; // for the e2e test
function alertUser(kind, title, body) {
  alertLog.push({ kind, title, body });
  send({ panel: '*', type: 'alert', kind, title, body });
  if (E2E || !win || win.isDestroyed()) return; // tests: no real pop-ups on the user's screen
  const away = !win.isFocused();
  if (away) win.flashFrame(true);
  if ((away || kind === 'red') && Notification.isSupported()) {
    const n = new Notification({ title, body: String(body || '').slice(0, 240), silent: true }); // the window plays the sound
    n.on('click', () => { if (win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
    n.show();
    alertLog[alertLog.length - 1].popup = true;
  }
}

function askUser(panel, req) {
  return new Promise((resolve) => {
    const id = ++approvalSeq;
    pendingApprovals.set(id, (r) => { history.approvalOutcome(id, r); resolve(r); sendTeam(); });
    send({ panel, type: 'approval', id, ...req });
    sendTeam();
    if (req.kind === 'version') alertUser('approval', `${byId(panel).label}: new workflow version needs your OK`, path.basename(req.path));
    else alertUser('approval', `${byId(panel).label} needs your OK`, `${req.tool}: ${String(req.input?.command || req.input?.file_path || '').slice(0, 160)}`);
  });
}

// --- file rules (session 3): locks, PRODUCTS guard, version approvals ---
const locks = new FileLocks({ onChange: () => sendLocks() });
const watch = new ProductsWatch(PRODUCTS);
let autoApprove = false;      // "Auto-approve workflow versions" (top bar). Starts OFF every launch.
const versions = [];          // new workflow versions this run: { panel, path, prev, auto, via, time }
const sendVersions = () => send({ panel: '*', type: 'versions', list: versions });
const sendLocks = () => send({ panel: '*', type: 'locks', list: locks.list() });

async function afterShell(panelId, toolUseId) {
  const d = await watch.after(toolUseId);
  if (!d) return;
  // A product in mode 3 fills in its own documents, also by shell: no red alert for those (modes.mjs).
  d.changed = d.changed.filter((c) => !isSetupDoc(path.join(PRODUCTS, c.rel), PRODUCTS));
  // New workflow versions made by a shell command (no card was possible): list them, flagged "via shell".
  const before = new Map([...watch.snap].filter(([, v]) => !d.added.includes(v.rel)));
  for (const rel of d.added) {
    const prev = previousVersion(rel, before);
    if (prev) versions.push({ panel: panelId, path: path.join(PRODUCTS, rel), prev: path.join(PRODUCTS, prev), auto: true, via: 'shell', time: Date.now() });
  }
  if (d.added.length) sendVersions();
  if (!d.changed.length && !d.missing.length) return;
  const lines = [
    ...d.changed.map((c) => `CHANGED: ${c.rel} (${c.before.size} → ${c.after.size} bytes)`),
    ...d.missing.map((r) => `GONE: ${r}`),
  ];
  send({ panel: panelId, type: 'red-alert', lines, products: PRODUCTS });
  send({ panel: '*', type: 'red-alert', from: panelId, lines, products: PRODUCTS });
  relay.pause(`Red alert: a shell command by ${byId(panelId).label} changed or removed PRODUCTS files. Check before continuing.`);
  alertUser('red', `RED ALERT: PRODUCTS file ${d.missing.length ? 'removed' : 'changed'}`, lines.slice(0, 3).join('\n'));
}

// Watches each panel's events: shell results -> PRODUCTS check; end of turn -> free that panel's file locks.
// Lean setup for Claude panels (12-15, usage optimization step 2). Measured with /context: every step re-read
// 46.4K tokens of setup, 62% built-in tool descriptions and 16% a skills list, much of it never used in Ensemble.
// Only the tools and skills Ensemble's work needs stay; the user's rules / lessons / memory were never in the setup.
// MCP tools (relay, Flow, Claude in Chrome) are not affected. Off switch: settings.json "leanSetup": false.
const LEAN_TOOLS = ['Task', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'PowerShell', 'Skill', 'WebSearch', 'ToolSearch', 'AskUserQuestion'];
function leanSetup() {
  if (settings.leanSetup === false) return {};
  let own = [];
  try { own = fs.readdirSync(path.join(os.homedir(), '.claude', 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory() || d.isSymbolicLink()).map((d) => d.name); } catch {}
  return { tools: LEAN_TOOLS, skills: own };
}

function logUsage(ev) {
  try {
    const p = byId(ev.panel);
    if (!p) return;
    const acct = p.type === 'claude' ? (accountOf[ev.panel] || ev.panel) : p.account || p.type;
    if (ev.type === 'call') { usageLog.call({ ...ev, acct }); return; }
    if (p.type !== 'claude' && ev.type === 'assistant') {
      for (const b of ev.blocks || []) if (b.type === 'tool_use') (turnTools[ev.panel] ||= []).push(b.name);
    }
    if (ev.type === 'result') {
      if (p.type === 'claude') usageLog.flush(ev.panel);
      else usageLog.turn({ panel: ev.panel, acct, model: backends[ev.panel]?.model || '', usage: ev.usage || {}, tools: turnTools[ev.panel] || [] });
      delete turnTools[ev.panel];
      send({ panel: '*', type: 'usage-log' });
    }
  } catch (e) { console.error('usage log', e.message); }
}

function onBackendEvent(ev) {
  if (!byId(ev.panel)) return; // a block that was deleted
  if (BLOCKS) blockSeen(ev);
  logUsage(ev);
  for (const fn of tuneListeners) { try { fn(ev); } catch {} }
  if (ev.type === 'call') return; // log only, not shown in the window
  send(ev);
  if (ev.type === 'tool_result' && watch.has(ev.id)) afterShell(ev.panel, ev.id).catch((e) => console.error('PRODUCTS check failed', e));
  if (ev.type === 'busy' && !ev.busy) locks.releaseAll(ev.panel);
  if (ev.type === 'result') usageSoon(ev.panel);
  if (ev.type === 'info' && !usageState[ev.panel]) usageSoon(ev.panel, 1500); // engine just started: first meter reading
  if (ev.type === 'usage') { usageState[ev.panel] = ev; if (BLOCKS) shareUsage(ev.panel, ev); }
  if (ev.type === 'limit') onLimit(ev).catch((e) => console.error('failover', e));
}

// --- failover (session 5): an account runs out of usage -> the next one carries on from the same point ---
// Claude panel: same conversation moves to the next Claude account (Max <-> Pro), interrupted message resent.
// None left / Gemini out: the panel's work (and a lead's role) goes to another panel with a handover brief.
// Switch "Auto-continue on next account" (top bar, saved, on by default).
const claudeAccounts = () => (BLOCKS ? team.accounts.filter((a) => a.vendor === 'claude').map((a) => a.id) : ['max', 'pro']);
const accountOf = Object.fromEntries(PANELS.filter((p) => p.type === 'claude').map((p) => [p.id, p.account || p.id]));
const accountOut = {}; // 'claude:max' | 'claude:pro' | 'gemini' -> ms when usable again
const panelOut = {};   // panel id -> ms when it is back (its work was handed over)
const parked = {};     // panel id -> messages that could not go anywhere (every panel out)
const retried = {};    // panel id -> a doubtful limit signal was retried once already
const keyOf = (pid) => (BLOCKS && byId(pid).type !== 'claude' ? `${byId(pid).vendor}:${byId(pid).account}` : byId(pid).type === 'gemini' ? 'gemini' : byId(pid).type === 'free' ? 'free' : `claude:${accountOf[pid]}`);
const isOutAcct = (k) => (accountOut[k] || 0) > Date.now();
const acctName = (a) => (BLOCKS ? team.accounts.find((x) => x.id === a)?.label || a : `Claude ${a === 'max' ? 'Max' : a === 'pro' ? 'Pro' : a}`);
const failoverLog = []; // for the e2e test
function fNotice(pid, text) { failoverLog.push({ pid, text }); send({ panel: pid, type: 'notice', text }); }
function whenBack(ms) { return new Date(ms).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }); }

async function onLimit(ev) {
  const pid = ev.panel;
  const p = byId(pid);
  const b = backends[pid];
  const pending = (ev.pending || []).filter(Boolean);
  if (settings.failover === false) {
    fNotice(pid, `${p.label} is out of usage (${String(ev.reason || '').slice(0, 120)}). Auto-continue is OFF, so nothing was moved.`);
    alertUser('pause', `${p.label} is out of usage`, 'Auto-continue on next account is off.');
    return;
  }
  // A doubtful signal (e.g. a short "rate limited") is checked against the usage meter first.
  let usage = null;
  if (!ev.sure && !E2E) {
    usage = await refreshUsage(pid);
    if (usage?.windows?.length && !isFull(usage)) {
      if (!retried[pid]) {
        retried[pid] = true;
        fNotice(pid, `${p.label} was slowed down by its provider, but its allowance is not used up. Trying the same message again in 60 s.`);
        setTimeout(() => { for (const t of pending) b.send(t); }, 60000);
        return;
      }
    }
  }
  retried[pid] = false;
  const until = ev.resetsAt && ev.resetsAt > Date.now() ? ev.resetsAt : resetTime(usage);
  const key = keyOf(pid);
  accountOut[key] = until;
  setTimeout(() => { if (accountOut[key] <= Date.now()) delete accountOut[key]; }, Math.max(1000, until - Date.now() + 1000)).unref?.();

  if (BLOCKS) return blockLimit(pid, pending, until);
  if (p.type === 'claude') {
    // An account another live Claude panel is using does not count as free: with the Pro panel open, Max
    // moving onto the Pro account would drain it twice as fast (12-14), so the work is handed over instead.
    const inUse = (a) => PANELS.some((x) => x.id !== pid && x.type === 'claude' && !panelOut[x.id] && accountOf[x.id] === a);
    const next = await pickNextAccount(claudeAccounts(), accountOf[pid], (a) => isOutAcct(`claude:${a}`) || inUse(a),
      async (a) => E2E || !!claudeKey(a));
    if (next) return switchAccount(pid, next, pending, until);
  }
  return handOff(pid, pending, until);
}

/** Claude panel: same conversation, next account. */
function switchAccount(pid, acct, pending, until) {
  const b = backends[pid];
  const old = accountOf[pid];
  const to = path.join(PROFILES, acct);
  b.stop();
  if (!E2E) {
    linkPersonalSetup(to);
    if (b.sessionId && !copyClaudeSession(b.configDir, to, b.sessionId)) fNotice(pid, 'The conversation file was not found, so the next account starts a fresh conversation (with the handover note).');
  }
  b.configDir = to;
  accountOf[pid] = acct;
  send({ panel: pid, type: 'account', account: acct, label: acctName(acct), switched: acct !== (byId(pid).account || pid) });
  fNotice(pid, `${acctName(old)} is out of usage (back about ${whenBack(until)}). This panel goes on with the SAME conversation on ${acctName(acct)}.`);
  alertUser('pause', `${byId(pid).label}: ${acctName(old)} out of usage`, `Continuing on ${acctName(acct)} — nothing lost.`);
  b.start();
  const note = `[Note from Ensemble: the ${acctName(old)} account ran out of usage in the middle of your work. You are the same assistant, continuing the same conversation on the ${acctName(acct)} account. Continue exactly where you stopped; check what is already done (files, partner messages) before redoing anything.]`;
  if (!pending.length) return;
  b.send(`${note}\n\nThe message you were working on:\n${pending[0]}`);
  for (const t of pending.slice(1)) b.send(t);
}

/** No account left for this panel: its job (and a lead's role) goes to another panel. */
function handOff(pid, pending, until, pick) {
  const p = byId(pid);
  panelOut[pid] = until;
  send({ panel: pid, type: 'out', until });
  setTimeout(() => comeBack(pid), Math.max(1000, until - Date.now() + 1000)).unref?.();
  const others = BLOCKS ? (pick ? [byId(pick)] : []) : PANELS.filter((x) => x.id !== pid && !panelOut[x.id]);
  if (!others.length) {
    (parked[pid] ||= []).push(...pending);
    fNotice(pid, `${p.label} is out of usage and so is every other panel. The work is kept and continues when the first one is back (about ${whenBack(Math.min(...Object.values(panelOut)))}).`);
    relay.pause('Every panel is out of usage. Ensemble carries on by itself when one is back.');
    alertUser('red', 'Ensemble: every account is out of usage', `Work continues automatically about ${whenBack(Math.min(...Object.values(panelOut)))}.`);
    return;
  }
  const wasLead = p.role === 'lead';
  let target;
  if (wasLead) {
    target = (others.find((x) => x.type === 'claude') || others[0]).id;
    for (const x of PANELS) x.role = x.id === target ? 'lead' : 'helper';
    if (BLOCKS) stale(); // working blocks are not cut short; each gets its new prompt with its next message
    else for (const x of PANELS) if (x.id !== pid) backends[x.id].restart(rolePrompt(x));
    if (!BLOCKS) noteRoles(`${p.label} ran out of usage, so ${byId(target).label} took over as lead`);
    history.roles();
    send({ panel: '*', type: 'roles-changed', panels: PANELS });
  } else target = pick || (panelOut[leadId()] ? others[0].id : leadId());
  const brief = buildHandoff(history.s.entries, { fromId: pid, fromName: who(p), toName: who(byId(target)), wasLead, pending, until, texts: harness.texts(), ...(BLOCKS && wasLead ? { mine: (e) => e.role === 'lead' } : {}) });
  if (BLOCKS && !wasLead && target !== leadId()) fNotice(leadId(), `${p.label} is out of usage (back about ${whenBack(until)}). ${byId(target).label} carries on with its work.`);
  fNotice(pid, `${p.label} is out of usage (back about ${whenBack(until)}). Its work went to ${byId(target).label}${wasLead ? ', now the lead' : ''}.`);
  fNotice(target, `${p.label} ran out of usage: this panel takes over its work${wasLead ? ' and is now the LEAD' : ''}.`);
  alertUser('pause', `${p.label} out of usage`, `${byId(target).label} took over${wasLead ? ' as lead' : ''}.`);
  dispatch(target, brief);
}

function comeBack(pid) {
  if (!byId(pid) || !panelOut[pid] || panelOut[pid] > Date.now()) return;
  delete panelOut[pid];
  delete accountOut[keyOf(pid)];
  send({ panel: pid, type: 'out', until: null });
  // Planning modes: Max takes the lead back. The stand-in lead is not restarted (that would cut its turn short);
  // a "roles now" note comes with its next message instead.
  const standIn = PLAN_MODES.includes(settings.teamMode) && pid === 'max' && leadId() !== 'max' ? leadId() : null;
  if (standIn) {
    for (const x of PANELS) x.role = x.id === 'max' ? 'lead' : 'helper';
    noteRoles('Max has usage again and took the lead back');
    roleNotes.max = null;
    history.roles();
    send({ panel: '*', type: 'roles-changed', panels: PANELS });
  }
  if (BLOCKS) { stalePrompts.add(pid); if (panelOut[leadId()] && B.canLead(team, pid)) moveLead(pid, 'It has usage again before the others.'); }
  else backends[pid].restart(rolePrompt(byId(pid))); // its role may have changed while it was out
  if (standIn) {
    const note = `[Note from Ensemble: you (Max) have usage again and are the LEAD again. ${byId(standIn).label} led while you were out. Ask them for a short status with ${PANELS.length > 2 ? `send_to (to = "${standIn}")` : 'send_to_partner'} before you continue; don't redo finished work.]`;
    send({ panel: 'max', type: 'incoming', text: note });
    toEngine('max', note);
  }
  fNotice(pid, `${byId(pid).label} has usage again and is back in the team (as ${byId(pid).role}).`);
  const waiting = [];
  for (const k of Object.keys(parked)) waiting.push(...parked[k].splice(0));
  if (waiting.length) {
    relay.resume(labelOf);
    const brief = `[Note from Ensemble: every panel was out of usage; you are back first. Continue the unfinished work below, checking what is already done first.]\n\n${waiting.join('\n\n---\n\n')}`;
    dispatch(pid, brief);
  }
  if (BLOCKS) leadCheck();
}

// --- usage meters (session 4): each panel's plan allowance (5 h + week), shown in its head ---
// Read every 5 minutes and ~20 s after a panel finishes a turn. Reading it spends no tokens.
const usageState = {};
const usageTimers = {};
async function refreshUsage(id) {
  const b = backends[id];
  if (!b?.usage) return null;
  try {
    const u = await b.usage();
    if (u && byId(id)) { usageState[id] = u; send({ panel: id, type: 'usage', ...u }); if (BLOCKS) shareUsage(id, u); }
    return u;
  } catch (e) { console.error('usage', id, e.message); return null; }
}
function usageSoon(id, ms = 20000) {
  clearTimeout(usageTimers[id]);
  usageTimers[id] = setTimeout(() => refreshUsage(id), E2E ? 50 : ms);
}

// --- relay between the panels ---
const relay = new Relay({
  ids: PANELS.map((p) => p.id),
  lead: leadId,
  names: (id) => [byId(id).label, who(byId(id))],
  ...(BLOCKS ? { cap: 40, perPair: true } : {}),
  sendTo: (id, text) => {
    if (!byId(id)) id = leadId(); // the block was deleted meanwhile
    // A panel that is out of usage cannot answer: its messages go to the lead (or another panel) instead.
    if (panelOut[id]) {
      const alt = [leadId(), ...PANELS.map((x) => x.id)].find((x) => x !== id && !panelOut[x]);
      if (!alt) { (parked[id] ||= []).push(text); return; }
      text = `[Ensemble: this message was for ${byId(id).label}, which is out of usage until about ${whenBack(panelOut[id])}. Handle it yourself or give it to another helper.]\n${text}`;
      id = alt;
    }
    dispatch(id, text);
  },
  onEvent: (ev) => {
    send({ panel: '*', ...ev });
    if (ev.type === 'relay-paused' && ev.reason !== 'Paused by you' && !/^Red alert/.test(ev.reason)) alertUser('pause', 'Ensemble relay paused', ev.reason);
  },
});
relay.noLimit = !!settings.noTurnLimit; // "No turn limit" switch (12-15), saved

const pendingQuestions = new Map(); // id -> resolve
let questionSeq = 0;

/** ask_user: question card in the panel + alert; resolves with the answer ('' = skipped). */
function askQuestion(panelId, question) {
  const id = ++questionSeq;
  return new Promise((resolve) => {
    pendingQuestions.set(id, (a) => { history.answer(id, a); resolve(a); sendTeam(); });
    send({ panel: panelId, type: 'question', id, question });
    sendTeam();
    for (const fn of tuneListeners) { try { fn({ panel: panelId, type: 'question', id }); } catch {} } // 🧪 a tune run that asks you is marked "needs user"
    alertUser('question', `${byId(panelId).label} asks you`, question);
  });
}

// --- Google Flow window (session 2) ---
const policies = {}; // panel id -> its canUseTool (the Flow tools check uploads/downloads with the calling panel's rules)
const flow = new FlowBrowser({
  chrome: E2E ? null : findChrome(), // tests: no real Chrome
  profileDir: FLOW_PROFILE, downloads: DOWNLOADS, askUser,
  askCredits: () => !!settings.flowAskCredits,
  check: (panel, tool, input) => policies[panel](tool, input, { toolUseID: `flow-${Date.now()}` }),
  onEvent: (ev) => send({ panel: '*', ...ev }),
});
// Flow tool results for Claude: text, plus the screenshot for flow_look.
const flowContent = (r) => (typeof r === 'string' ? [{ type: 'text', text: r }]
  : [{ type: 'text', text: r.text }, ...(r.image ? [{ type: 'image', data: r.image, mimeType: 'image/jpeg' }] : [])]);
const zodOf = (schema) => Object.fromEntries(Object.entries(schema.properties || {}).map(([k, v]) => {
  let z1 = v.enum ? z.enum(v.enum) : v.type === 'number' ? z.number() : v.type === 'boolean' ? z.boolean() : z.string();
  if (v.description) z1 = z1.describe(v.description);
  return [k, (schema.required || []).includes(k) ? z1 : z1.optional()];
}));
const claudeFlowTools = (panelId) => flowTools(flow, panelId).map((t) => tool(t.name, t.description, zodOf(t.inputSchema),
  async (a) => { try { return { content: flowContent(await t.call(a)) }; } catch (e) { return { content: [{ type: 'text', text: 'Flow: ' + e.message }], isError: true }; } }));
// web_read (12-15): public pages as clean text through Obscura (tools\obscura). Full pages saved to Research\_web.
const WEB_TOOLS = webReadTools({ exe: path.join(ROOT, 'tools', 'obscura', 'obscura.exe'), saveDir: path.join(DOWNLOADS, 'Research', '_web') });
const claudeWebTools = () => WEB_TOOLS.map((t) => tool(t.name, t.description, zodOf(t.inputSchema),
  async (a) => { try { return { content: [{ type: 'text', text: await t.call(a) }] }; } catch (e) { return { content: [{ type: 'text', text: 'web_read: ' + e.message }], isError: true }; } },
  { alwaysLoad: true })); // live W 12-15: when deferred, Pro spent a whole ToolSearch step first; the schema is small

const PARTNER_DESC = many()
  ? 'Send a message to the LEAD of your Ensemble team (lead: use send_to and name the helper). They see nothing else you write. Their answer comes back later as a new message.'
  : 'Send a message to your partner panel (the other AI in Ensemble). Your partner sees nothing else you write. Their answer comes back later as a new message.';
// send_to (3+ panels): the panel names the team member. send_to_partner stays: helper -> lead (2 panels: the other one).
const SEND_TO_DESC = (id) => `Send a message to one member of your Ensemble team (${teamLine(byId(id))}). They see nothing else you write. Their answer comes back later as a new message.`;
const SEND_TO_ARG = (id) => BLOCKS ? (byId(id).role === 'lead' ? 'Who gets it: the name in quotes from your team list.' : 'Who gets it: "lead", or a team member the lead named.') : `Who gets it: ${PANELS.filter((x) => x.id !== id).map((x) => `"${x.id}"`).join(', ')} or "lead".`;

function tandemTools(panelId) {
  return {
    tandem: createSdkMcpServer({
      name: 'tandem',
      version: '1.0.0',
      tools: [
        ...claudeFlowTools(panelId),
        ...claudeWebTools(),
        tool('send_to_partner',
          PARTNER_DESC,
          { message: z.string().describe('What to tell or ask your partner. Short and concrete; file paths for long content.') },
          async ({ message }) => ({ content: [{ type: 'text', text: allClaudeBlock(panelId) || relay.deliver(panelId, message, labelOf) }] }),
          { alwaysLoad: true }),
        ...(BLOCKS ? [tool('team_plan', PLAN_DESC, { steps: z.array(z.object({ block: z.string().describe('The team member, as in send_to'), job: z.string().describe('Its job in a few words'), after: z.array(z.string()).optional().describe('Members whose result it needs first') })) },
          async ({ steps }) => ({ content: [{ type: 'text', text: setPlan(panelId, steps) }] }), { alwaysLoad: true })] : []),
        ...(many() ? [tool('send_to', SEND_TO_DESC(panelId),
          { to: z.string().describe(SEND_TO_ARG(panelId)), message: z.string().describe('What to tell or ask them. Short and concrete; file paths for long content.') },
          async ({ to, message }) => ({ content: [{ type: 'text', text: allClaudeBlock(panelId, to) || relay.deliver(panelId, message, labelOf, to) }] }),
          { alwaysLoad: true })] : []),
        tool('ask_user',
          'Ask the user a question and wait for their answer. Use for decisions only the user can make.',
          { question: z.string().describe('The question, self-contained.') },
          async ({ question }) => {
            const answer = await askQuestion(panelId, question);
            return { content: [{ type: 'text', text: answer ? `User answered: ${answer}` : 'The user gave no answer (dismissed). Use your best judgment or stop.' }] };
          },
          { alwaysLoad: true }),
      ],
    }),
  };
}

// The same two relay tools for Gemini, over a local HTTP tool server (127.0.0.1, secret token).
const relayToolsFor = (panelId) => byId(panelId) ? [
  { name: 'send_to_partner', description: PARTNER_DESC,
    inputSchema: { type: 'object', properties: { message: { type: 'string', description: 'What to tell or ask your partner. Short and concrete; file paths for long content.' } }, required: ['message'] },
    call: async ({ message }) => allClaudeBlock(panelId) || relay.deliver(panelId, String(message ?? ''), labelOf) },
  ...(BLOCKS ? [{ name: 'team_plan', description: PLAN_DESC, inputSchema: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object', properties: { block: { type: 'string', description: 'The team member, as in send_to' }, job: { type: 'string', description: 'Its job in a few words' }, after: { type: 'array', items: { type: 'string' }, description: 'Members whose result it needs first' } }, required: ['block', 'job'] } } }, required: ['steps'] },
    call: async ({ steps }) => setPlan(panelId, steps) }] : []),
  ...(many() ? [{ name: 'send_to', description: SEND_TO_DESC(panelId),
    inputSchema: { type: 'object', properties: { to: { type: 'string', description: SEND_TO_ARG(panelId) }, message: { type: 'string', description: 'What to tell or ask them. Short and concrete; file paths for long content.' } }, required: ['to', 'message'] },
    call: async ({ to, message }) => allClaudeBlock(panelId, String(to ?? '')) || relay.deliver(panelId, String(message ?? ''), labelOf, String(to ?? '')) }] : []),
  { name: 'ask_user', description: 'Ask the user a question and wait for their answer. Use for decisions only the user can make.',
    inputSchema: { type: 'object', properties: { question: { type: 'string', description: 'The question, self-contained.' } }, required: ['question'] },
    call: async ({ question }) => { const a = await askQuestion(panelId, String(question ?? '')); return a ? `User answered: ${a}` : 'The user gave no answer (dismissed). Use your best judgment or stop.'; } },
  ...(byId(panelId).type === 'free' ? [] : flowTools(flow, panelId)), // Free AI: research only, no Flow
  ...(byId(panelId).type === 'free' ? [] : WEB_TOOLS),
] : [];
// "All Claude" mode: Gemini is out of the team. to = '' means send_to_partner (with 2 panels, the partner of a Claude panel is Gemini).
function allClaudeBlock(from, to = '') {
  if (settings.teamMode !== 'claude') return null;
  const target = to ? (to === 'lead' ? leadId() : to) : (PANELS.length === 2 ? PANELS.find((x) => x.id !== from).id : (byId(from).role === 'lead' ? '' : leadId()));
  if (byId(from).type === 'gemini' || (target && byId(target)?.type === 'gemini'))
    return 'Not sent: the user set the team mode to "All Claude", so Gemini is not part of the team right now. Do the work yourself (Claude).';
  return null;
}
const toolServer = BLOCKS || PANELS.some((p) => p.type === 'gemini') ? await startToolServer(relayToolsFor) : null;
const geminiMcp = (panelId) => [{ type: 'http', name: 'ensemble', url: toolServer.url(panelId), headers: [{ name: 'Authorization', value: `Bearer ${toolServer.token}` }] }];

const Fake = E2E ? (await import('../test/fake-backend.mjs')).FakeBackend : null;
const backendClass = (p) => (E2E ? Fake : p.type === 'codex' ? CodexBackend : p.type === 'gemini' ? GeminiBackend : p.type === 'free' ? OpenAIBackend : ClaudeBackend);
const touchesProducts = (name, a) => touchesFolder(name, a, PRODUCTS); // Free AI privacy lock (providers.mjs)

function makeBackend(p) {
  if (!E2E && p.type === 'claude') linkPersonalSetup(configDirOf(p));
  const Backend = backendClass(p);
  backends[p.id] = new Backend({
    chrome: false, // Claude in Chrome needs a Claude.ai sign-in, which this version does not use
    ...(p.type === 'claude' ? { apiKey: () => claudeKey(accountOf[p.id] || p.account || p.id) } : {}),
    deliver: (text, to) => allClaudeBlock(p.id, to || '') || relay.deliver(p.id, text, labelOf, to), // used by the stand-in only; real panels call the tool
    id: p.id,
    configDir: configDirOf(p),
    cwd: DOWNLOADS,
    model: p.model,
    appendPrompt: rolePrompt(p),
    canUseTool: policies[p.id] = makePolicy({
      panel: p, downloads: DOWNLOADS, research: RESEARCH, askUser, locks, watch,
      autoApprove: () => autoApprove,
      appAllow: (kind) => settings.appAllow?.[kind] === true,
      onVersion: (v) => { versions.push({ ...v, via: 'write', time: Date.now() }); sendVersions(); },
      onLockBlocked: (e) => send({ panel: e.panel, type: 'lock-blocked', path: e.path, owner: byId(e.owner).label }),
    }),
    makeMcpServers: () => (p.type === 'gemini' ? geminiMcp(p.id) : tandemTools(p.id)),
    ...(p.type === 'claude' ? leanSetup() : {}),
    // Gemini runs on Google's Antigravity CLI (Gemini CLI stopped serving personal Google AI Pro accounts in June 2026).
    engine: p.type === 'gemini' ? 'agy' : undefined,
    // Free AI (OpenAIBackend): providers in the user's order, relay tools (no Flow), saved conversations, privacy lock.
    ...(BLOCKS ? { loginName: acctName(p.account), autoReply: (text) => { if (jobFromTeam.has(p.id)) relay.deliver(p.id, text, labelOf); } } : {}),
    ...(p.type === 'free' ? { chain: () => (p.vendor === 'api' ? apiChain(p) : providers.chain()), extraTools: () => relayToolsFor(p.id), convDir: path.join(configDirOf(p), 'conversations'), touchesPrivate: touchesProducts } : {}),
    onEvent: onBackendEvent,
  });
}
for (const p of PANELS) makeBackend(p);

// ===== Team map (12-22): one lead and any number of blocks (blocks.mjs has the rules) =====
// Everything here runs only in the team mode "Team map" (BLOCKS). PANELS, backends and the relay's ids change live.
const PLAN_DESC = 'Draw your plan on the map the user sees: which team member does what, and whose result it needs first. Call it once at the start of a job with two or more helpers, and again when the plan changes. It only draws: send the jobs with send_to.';
const queue = [];              // jobs waiting for a free place { id, text }
const stalePrompts = new Set(); // blocks whose role or team changed: they get the new prompt with their next message
const jobFromTeam = new Set(); // blocks whose current message came from the team (Codex answers the lead by itself)
const lastIn = {};             // block -> its newest message, to pass on if it is replaced
const done = {};               // block -> ms its last turn took
const acctUsage = {};          // account key -> newest usage reading (blocks on one account share it)
const idleStop = {};           // block -> timer that ends its idle engine (frees memory; the conversation is kept)
let plan = [], teamChanged = false, teamTimer = null;
const KEYS_FILE = E2E ? path.join(E2E_DIR, 'block-keys.json') : path.join(ENSEMBLE_HOME, 'block-keys.json');
const readKeys = () => { try { return JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')); } catch { return {}; } };
function saveKey(id, key) { // encrypted for this Windows user; never sent to the window
  const k = readKeys();
  if (key) k[id] = safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(key).toString('base64') : key; else delete k[id];
  fs.writeFileSync(KEYS_FILE, JSON.stringify(k, null, 2), { mode: 0o600 });
}
function keyFor(id) { const k = readKeys()[id] || ''; try { return k.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(k.slice(4), 'base64')) : k; } catch { return ''; } }
/** The Anthropic API key of a Claude account. The first account may also take it from the ANTHROPIC_API_KEY variable. */
function claudeKey(id) { return keyFor(id) || (id === 'max' ? process.env.ANTHROPIC_API_KEY || '' : ''); }
/** Save a pasted key; engines on that account start again with it (their conversation is kept). */
function setClaudeKey(id, key) {
  const k = String(key || '').trim();
  if (!claudeAccounts().includes(id)) return { ok: false, error: 'Unknown Claude account.' };
  if (!/^sk-ant-\S{10,}$/.test(k)) return { ok: false, error: 'An Anthropic API key starts with sk-ant-.' };
  saveKey(id, k);
  for (const p of PANELS) if (p.type === 'claude' && accountOf[p.id] === id && !backends[p.id].busy) backends[p.id].stop();
  return { ok: true };
}
ipcMain.handle('claude-key', (_e, id, key) => (byId(id)?.type === 'claude' ? setClaudeKey(accountOf[id] || id, key) : { ok: false, error: 'Not a Claude AI.' }));
function apiChain(p) {
  const a = team.accounts.find((x) => x.id === p.account);
  if (!a) return [];
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(a.baseUrl + '/');
  const apiKey = keyFor(a.id);
  if (!apiKey && !local) return [];
  return [{ id: a.id, name: a.label, baseUrl: a.baseUrl, apiKey, model: p.model || a.model, productsOk: local, extraBody: {} }]; // product files: only a model on this PC
}
const stale = () => PANELS.forEach((p) => stalePrompts.add(p.id));
const saveTeam = () => { settings.blocks = team; if (!E2E) saveSettings(); };
const working = () => PANELS.filter((p) => p.role !== 'lead' && phone.busy[p.id]).length;

function blockLines(p) {
  const about = (b) => `- "${b.id}": ${byId(b.id)?.label}, on ${B.accountOfBlock(team, b.id).label}${b.job ? `. Good at: ${b.job}` : ''}`;
  if (p.role !== 'lead') return ['', `TEAM MAP: the user put you in this team as a block.${blockOf(p.id)?.job ? ` You are here for: ${blockOf(p.id).job}.` : ''} The lead gives you jobs and gets your results.`];
  return ['', `TEAM MAP: you are the only one who talks to the user and gives instructions. The user set up this team (use the name in quotes with send_to):`,
    ...team.blocks.filter((b) => b.id !== p.id).map(about),
    `Small job: do it yourself and answer. Bigger job: first call team_plan to show who does what, then send each job with send_to, matching the job to what that member is good at. Members work at the same time (at most ${team.max} at once; Ensemble queues the rest). A member that needs another one's result gets its job after that result has come in. Members see only what you send them, so put everything they need in the message.`,
    `If a member runs out of usage, Ensemble passes its work on by itself and tells you.`];
}
/** Called with every message to a block: brings its prompt up to date and starts its bookkeeping. */
function blockReady(id, text) {
  if (stalePrompts.has(id) && !backends[id].busy) { stalePrompts.delete(id); backends[id].restart(rolePrompt(byId(id))); }
  if (teamChanged && id === leadId()) { teamChanged = false; text = `[Note from Ensemble: the user changed the team. The team now: ${teamLine(byId(id)) || 'only you'}.]\n\n${text}`; }
  clearTimeout(idleStop[id]); delete done[id];
  lastIn[id] = text;
  return text;
}
/** A message from the team to a block. Over the "working at once" number it waits for a free place. */
function dispatch(id, text) {
  if (BLOCKS && id !== leadId() && !phone.busy[id] && working() >= team.max) { queue.push({ id, text }); sendTeam(); return; }
  if (BLOCKS) jobFromTeam.add(id);
  send({ panel: id, type: 'incoming', text }); toEngine(id, text);
}
function drain() {
  while (queue.length && !relay.paused && (queue[0].id === leadId() || phone.busy[queue[0].id] || working() < team.max)) { const q = queue.shift(); if (byId(q.id)) dispatch(q.id, q.text); }
}
function blockSeen(ev) {
  const p = byId(ev.panel);
  if (ev.type === 'init' && ev.model && p.vendor === 'claude' && p.model) {
    const t = B.niceModel(ev.model);
    if (t && titles[p.model] !== t) { titles[p.model] = t; settings.modelTitles = titles; relabel(); if (!E2E) saveSettings(); }
  }
  if (ev.type === 'info' && p.vendor === 'claude' && ev.models?.length) claudeModels = ev.models.slice(0, 20).map((m) => [String(m.value), String(m.displayName || m.value)]);
  if (ev.type === 'info' && p.vendor === 'claude') { let n = 0; for (const [v, t] of claudeModels || []) if (/^[A-Z][a-z]+ \d+(\.\d+)?$/.test(t) && !titles[v]) { titles[v] = t; n++; } if (n) relabel(); }
  if (ev.type === 'result') done[p.id] = ev.isError ? undefined : ev.ms || 1;
  if (ev.type === 'busy' && !ev.busy) {
    setTimeout(() => { drain(); leadCheck(); sendTeam(); }, 60);
    clearTimeout(idleStop[p.id]);
    if (p.type === 'claude' && !E2E) idleStop[p.id] = setTimeout(() => { if (byId(p.id)?.role === 'helper' && !backends[p.id].busy) backends[p.id].stop(); }, 10 * 60 * 1000);
  }
  if (['busy', 'result', 'init', 'limit', 'info'].includes(ev.type)) sendTeam();
}
let claudeModels = null;
/** Blocks on one account share its meter. */
function shareUsage(id, u) {
  const k = keyOf(id);
  if ((acctUsage[k]?.at || 0) > (u.at || 0)) return;
  acctUsage[k] = u;
  for (const x of PANELS) if (x.id !== id && keyOf(x.id) === k) { usageState[x.id] = u; send({ panel: x.id, type: 'usage', windows: u.windows, at: u.at }); }
  leadCheck(); sendTeam();
}
function setPlan(from, steps) {
  if (byId(from)?.role !== 'lead') return 'Only the lead can change the plan.';
  plan = B.cleanPlan(steps, (n) => { const t = relay.target(from, String(n ?? '')); return t.to && byId(t.to)?.role !== 'lead' ? t.to : ''; });
  sendTeam();
  return plan.length ? `The map shows it: ${plan.map((s) => `${s.block}${s.after.length ? ` after ${s.after.join(', ')}` : ''}`).join('; ')}. Now send the jobs with send_to.` : `Nothing drawn: no step named a team member. The team: ${teamLine(byId(from)) || 'only you'}.`;
}
function blockReset() { queue.length = 0; plan = []; for (const k of Object.keys(done)) delete done[k]; for (const k of Object.keys(lastIn)) delete lastIn[k]; sendTeam(); }

// --- who takes over ---
const usable = (id) => !!byId(id) && !panelOut[id] && !isOutAcct(keyOf(id));
const fresh = (id) => usable(id) && !B.nearlyOut(acctUsage[keyOf(id)]);
/** A block's account is used up. As before: the same conversation goes on with the next Claude account (Max <-> Pro).
 *  First comes what the user chose on the map: the backup lead, or "If its limit is reached". */
async function blockLimit(pid, pending, until) {
  const p = byId(pid), isLead = p.role === 'lead';
  const free = (id) => id !== pid && usable(id);
  const own = isLead ? [team.lead, team.backup].find((id) => id && free(id)) : blockOf(pid)?.next;
  if (own && free(own)) return handOff(pid, pending, until, own);
  if (p.type === 'claude') {
    const next = await pickNextAccount(claudeAccounts(), accountOf[pid], (a) => isOutAcct(`claude:${a}`), async (a) => E2E || !!claudeKey(a));
    if (!byId(pid)) return;
    if (next) { switchAccount(pid, next, pending, until); return sendTeam(); }
  }
  const can = PANELS.filter((x) => free(x.id) && (!isLead || B.canLead(team, x.id)));
  handOff(pid, pending, until, isLead ? (can.find((x) => x.type === 'claude') || can[0])?.id : can.find((x) => x.role === 'lead')?.id || can[0]?.id);
  sendTeam();
}
/** Early takeover: at 90% the backup lead steps in, between two steps, so nothing is cut off. The chosen lead takes over
 *  again when its allowance is back. */
function leadCheck() {
  if (!BLOCKS || settings.failover === false) return;
  const cur = leadId();
  if (phone.busy[cur]) return;
  const ok = (id) => id && id !== cur && fresh(id) && !phone.busy[id];
  if (cur !== team.lead && ok(team.lead)) return moveLead(team.lead, `${byId(team.lead).label} has usage again.`);
  if (!fresh(cur) && ok(team.backup)) return moveLead(team.backup, usable(cur) ? `${byId(cur).label} has used 90% of its limit.` : `${byId(cur).label}'s account has reached its limit.`);
}
/** Another block leads from now on. now = false: it reads the handover with its next message. */
function moveLead(to, why, { pending = [], now = false } = {}) {
  const from = byId(leadId()), next = byId(to);
  if (from.id === to) return;
  const brief = buildHandoff(history.s.entries, { fromId: from.id, fromName: who(from), toName: who(next), wasLead: true, pending, mine: (e) => e.role === 'lead',
    texts: { ...harness.texts(), 'handover.head': `[Handover from Ensemble: ${why} You are the LEAD now, in place of {fromName}.]`, 'handover.carry': 'Carry on from that point. First check what is already done (files on disk, messages above) so you do not redo it. {roleEnd}' } });
  for (const x of PANELS) x.role = x.id === to ? 'lead' : 'helper';
  stale(); history.roles();
  send({ panel: '*', type: 'roles-changed', panels: PANELS });
  sendTeam(true);
  fNotice(to, `${why} ${next.label} leads now.`);
  if (now) dispatch(to, brief); else roleNotes[to] = brief;
}

// --- changes the user makes on the map ---
function relabel() {
  const names = B.blockNames(team, titles);
  for (const p of PANELS) if (names[p.id]) { p.label = names[p.id]; if (history.s.panels[p.id]) history.s.panels[p.id].label = p.label; }
}
function changed() { teamChanged = true; stalePrompts.add(leadId()); relabel(); saveTeam(); sendTeam(true); }
function forget(id) { // everything that belonged to the AI that was in this block
  clearTimeout(idleStop[id]); clearTimeout(usageTimers[id]);
  try { backends[id].stop(); } catch {}
  for (const ev of [...phone.cards.values()].filter((c) => c.panel === id)) {
    if (ev.type === 'approval' && pendingApprovals.has(ev.id)) handlers['approval-reply'](null, ev.id, false, 'This AI was removed from the team.');
    else if (ev.type === 'question' && pendingQuestions.has(ev.id)) handlers['question-reply'](null, ev.id, '');
    else continue;
    send({ panel: '*', type: 'card-answered', id: ev.id, card: ev.type, text: 'Closed: this AI was removed or changed' });
  }
  locks.releaseAll(id);
  for (const m of [panelOut, usageState, roleNotes, retried, done, lastIn, phone.busy, phone.live, phone.models]) delete m[id];
  jobFromTeam.delete(id); stalePrompts.delete(id);
}
const TEAM = {
  state: () => (BLOCKS ? teamState() : null),
  add(a) {
    const r = B.addBlock(team, a); if (!r.ok) return r;
    const p = blockPanel(r.block);
    if (p.type === 'claude') accountOf[p.id] = p.account;
    PANELS.push(p); history.panel(p); relay.ids.push(p.id); flowTold[p.id] = !!settings.flowAskCredits;
    relabel(); makeBackend(p); changed();
    return { ok: true, id: p.id };
  },
  update({ id, ...c }) {
    const p = byId(id), had = p && { name: who(p), label: p.label, busy: !!phone.busy[id], job: lastIn[id], waiting: queue.filter((q) => q.id === id).length };
    const r = B.updateBlock(team, id, c); if (!r.ok) return r;
    if (!r.rebuild && !r.model && !r.words && c.next === undefined) { saveTeam(); sendTeam(); return r; } // only moved on the map
    if (r.rebuild) {
      const brief = history.s.entries.some((e) => e.panel === id) ? buildHandoff(history.s.entries, { fromId: id, fromName: had.name, wasLead: p.role === 'lead', pending: had.busy && had.job ? [had.job] : [],
        texts: { ...harness.texts(), 'handover.head': '[Handover from Ensemble: the user put you in this place of the team instead of {fromName}. You take over its work.]', 'handover.carry': 'Carry on from that point. First check what is already done (files on disk, messages above) so you do not redo it. {roleEnd}' } }) : '';
      forget(id);
      Object.assign(p, blockPanel(r.block), { role: p.role });
      delete accountOf[id]; if (p.type === 'claude') accountOf[id] = p.account;
      relabel(); history.panel(p); if (history.s.panels[id]) history.s.panels[id].engineSessionId = null;
      makeBackend(p); changed();
      if (brief && had.busy) dispatch(id, brief); else if (brief) roleNotes[id] = brief;
    } else {
      if (r.model) { p.model = r.block.model; history.model(id, p.model); backends[id].setModel(p.vendor === 'api' ? `${p.account}|${p.model || team.accounts.find((a) => a.id === p.account).model}` : p.model); }
      stalePrompts.add(id); changed();
    }
    return { ok: true };
  },
  remove({ id }) {
    const p = byId(id), busy = !!phone.busy[id], job = lastIn[id], isLead = p?.role === 'lead';
    const r = B.removeBlock(team, id); if (!r.ok) return r;
    const open = [...(busy && job ? [job] : []), ...queue.filter((q) => q.id === id).map((q) => q.text), ...(parked[id] || [])];
    for (let i = queue.length; i--;) if (queue[i].id === id) queue.splice(i, 1);
    delete parked[id];
    if (isLead) moveLead(team.lead, `The user removed ${p.label}.`, { pending: open, now: open.length > 0 });
    forget(id);
    PANELS.splice(PANELS.indexOf(p), 1); relay.ids.splice(relay.ids.indexOf(id), 1);
    delete backends[id]; delete policies[id]; delete accountOf[id];
    plan = plan.filter((s) => s.block !== id).map((s) => ({ ...s, after: s.after.filter((x) => x !== id) }));
    changed();
    if (!isLead && open.length) dispatch(leadId(), `[Note from Ensemble: the user removed ${p.label} while it still had work. Give this to another team member or do it yourself:]\n\n${open.join('\n\n---\n\n')}`);
    setTimeout(drain, 60);
    return { ok: true };
  },
  async lead({ id }) {
    const cur = leadId(), busy = !!phone.busy[cur], job = lastIn[cur];
    const r = B.setLead(team, id); if (!r.ok) return r;
    if (cur !== id) {
      if (busy) await backends[cur].interrupt();
      if (!byId(id)) return { ok: false, error: 'This block is gone.' };
      moveLead(id, 'The user changed the lead.', { pending: busy && job ? [job] : [], now: busy });
    }
    changed(); return { ok: true };
  },
  backup({ id }) { const r = B.setBackup(team, id); if (r.ok) { saveTeam(); sendTeam(); leadCheck(); } return r; },
  max({ n }) { team.max = Math.max(1, Math.min(12, Math.round(+n) || 4)); saveTeam(); stalePrompts.add(leadId()); drain(); sendTeam(); return { ok: true }; },
  key({ id, key }) { return setClaudeKey(id, key); },
  connect(a) {
    if (a.vendor === 'claude' && !/^sk-ant-\S{10,}$/.test(String(a.key || '').trim())) return { ok: false, error: 'Paste an Anthropic API key (it starts with sk-ant-).' };
    const r = B.addAccount(team, a); if (!r.ok) return r;
    if (['api', 'claude'].includes(r.account.vendor)) saveKey(r.account.id, String(a.key || '').trim());
    saveTeam(); sendTeam();
    return r;
  },
  // Takes the account off the list. A Claude or Codex login folder stays on disk: nothing is deleted here.
  disconnect({ id }) { const r = B.removeAccount(team, id); if (r.ok) { saveKey(id, ''); saveTeam(); sendTeam(); } return r; },
  async auth({ id }) { const b = acctBackend(id); if (!b) return { loggedIn: false }; const s = await b.authStatus(); return { loggedIn: !!s.loggedIn, email: s.email || '', error: s.error || '' }; },
  login({ id }) { const b = acctBackend(id); if (!b) return { ok: false, error: 'Unknown account.' }; Promise.resolve(b.openLoginWindow?.()).catch(() => {}); return { ok: true }; },
};
/** An engine for an account, also when no block uses it yet: only for its sign-in. */
function acctBackend(id) {
  const a = team.accounts.find((x) => x.id === id); if (!a) return null;
  const used = PANELS.find((p) => p.account === id && (p.type !== 'claude' || accountOf[p.id] === id));
  if (used) return backends[used.id];
  const p = { id: leadId(), type: a.vendor === 'api' ? 'free' : a.vendor, vendor: a.vendor, account: a.id, model: '' };
  if (p.type === 'claude' && !E2E) fs.mkdirSync(configDirOf(p), { recursive: true });
  return new (backendClass(p))({ id: p.id, configDir: configDirOf(p), cwd: DOWNLOADS, loginName: a.label, apiKey: () => claudeKey(a.id), engine: p.type === 'gemini' ? 'agy' : undefined, makeMcpServers: () => [], chain: () => (p.vendor === 'api' ? apiChain(p) : providers.chain()), convDir: path.join(configDirOf(p), 'conversations'), onEvent: (ev) => { if (['login-link', 'open-providers', 'error'].includes(ev.type)) send(ev); } });
}
/** The model box in a chat (same as "Change" on the map). */
function blockModel(id, model) {
  const b = blockOf(id), p = byId(id); if (!b || p.vendor === 'free') return;
  B.updateBlock(team, id, { model: p.vendor === 'api' ? String(model).split('|').slice(1).join('|') : model });
  p.model = b.model; changed();
}
/** What the phone's list shows of a block (the phone cannot change the team). */
function phoneBlock(p) {
  const b = blockOf(p.id), a = B.accountOfBlock(team, p.id), claudes = team.accounts.filter((x) => x.vendor === 'claude');
  return { on: a.label, tag: p.role === 'lead' ? 'lead' : p.id === team.backup ? 'backup lead' : 'helper', job: b.job, queued: queue.some((q) => q.id === p.id), tint: a.vendor === 'claude' ? (claudes.indexOf(a) ? 'pro' : 'max') : a.vendor };
}
function teamState() {
  const waiting = new Set([...phone.cards.values()].filter((c) => (c.type === 'approval' ? pendingApprovals : pendingQuestions).has(c.id)).map((c) => c.panel));
  const claudes = team.accounts.filter((a) => a.vendor === 'claude').map((a) => a.id);
  return { lead: leadId(), chosenLead: team.lead, backup: team.backup, max: team.max, plan, claudeModels: claudeModels || B.VENDORS.claude.models, vendors: Object.fromEntries(Object.entries(B.VENDORS).map(([k, v]) => [k, { name: v.name, lead: v.lead, many: v.many, how: v.how }])), presets: B.API_PRESETS,
    accounts: team.accounts.map((a) => ({ ...a, builtin: B.defaultTeam().accounts.some((x) => x.id === a.id), used: team.blocks.filter((b) => b.account === a.id).length })),
    blocks: team.blocks.map((b) => { const p = byId(b.id), a = B.accountOfBlock(team, b.id), w = acctUsage[keyOf(b.id)]?.windows || [];
      return { ...b, name: p.label, role: p.role, vendor: a.vendor, accountName: a.label, on: p.type === 'claude' && accountOf[b.id] !== a.id ? acctName(accountOf[b.id]) : '', tint: a.vendor === 'claude' ? (claudes.indexOf(a.id) ? 'pro' : 'max') : a.vendor === 'gemini' || a.vendor === 'free' ? a.vendor : '',
        canLead: B.canLead(team, b.id), busy: !!phone.busy[b.id], ask: waiting.has(b.id), queued: queue.some((q) => q.id === b.id), out: panelOut[b.id] || 0, ms: done[b.id] || 0, used: w.length ? Math.round(Math.max(...w.map((x) => x.used || 0))) : null }; }) };
}
function sendTeam(at) { // at = at once (blocks were added or removed); else a few changes go together
  if (!BLOCKS) return;
  if (!at && teamTimer) return; // one is on its way; it reads the newest state
  clearTimeout(teamTimer); teamTimer = null;
  const go = () => { teamTimer = null; send({ panel: '*', type: 'team', state: teamState(), panels: PANELS.map((p) => ({ ...p })) }); };
  if (at) go(); else teamTimer = setTimeout(go, 80);
}
ipcMain.handle('team', (_e, what, a) => { // the window only: the phone has no way to change the team
  if (!Object.hasOwn(TEAM, what)) return { ok: false, error: 'Unknown.' };
  if (!BLOCKS && what !== 'state') return { ok: false, error: 'Switch to the team map first.' };
  return TEAM[what](a || {});
});

ipcMain.handle('panels', () => PANELS);
// Free AI providers (from Open Ensemble). Keys never go to the window, only "has a key".
ipcMain.handle('providers', () => providers.publicView());
ipcMain.handle('provider-update', (_e, id, change) => { const v = providers.update(id, change || {}); for (const b of Object.values(backends)) b.emitInfo?.(); return v; });
ipcMain.handle('provider-order', (_e, order) => { const v = providers.setOrder(order || []); for (const b of Object.values(backends)) b.emitInfo?.(); return v; });
ipcMain.handle('provider-test', async (_e, id) => {
  const e = providers.endpoint(id);
  const t0 = Date.now();
  try {
    const r = await fetch(`${e.baseUrl}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(120000),
      headers: { 'content-type': 'application/json', ...(e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : {}) },
      body: JSON.stringify({ model: e.model, messages: [{ role: 'user', content: 'Reply with the single word OK.' }], max_tokens: 5, ...e.extraBody }) });
    const txt = await r.text();
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}: ${txt.slice(0, 200)}` };
    let a = ''; try { a = JSON.parse(txt).choices?.[0]?.message?.content || ''; } catch {}
    return { ok: true, text: `answered "${String(a).trim().slice(0, 40)}" in ${((Date.now() - t0) / 1000).toFixed(1)} s` };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('provider-models', async (_e, id) => {
  const e = providers.endpoint(id);
  try {
    const r = await fetch(`${e.baseUrl}/models`, { headers: e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : {}, signal: AbortSignal.timeout(20000) });
    const j = await r.json();
    const list = (j.data || j.models || []).map((m) => String(m.id || m.name || '').replace(/^models\//, '')).filter(Boolean);
    return { ok: true, models: list.slice(0, 300) };
  } catch (err) { return { ok: false, error: err.message }; }
});
// Only the providers' own sign-up pages may be opened from the Providers dialog.
ipcMain.handle('open-signup', (_e, url) => { if (SIGNUP_URLS.has(url)) shell.openExternal(url); });
// The three work modes (12-16, modes.mjs) replace the built-in presets. Your own presets still work:
// C:\Users\<you>\.ensemble\presets.json = [{ "name": "...", "text": "..." }]; they show under the modes.
const PRESETS_FILE = E2E ? path.join(E2E_DIR, 'presets.json') : path.join(ENSEMBLE_HOME, 'presets.json');
ipcMain.handle('presets', () => {
  let own = [];
  try { own = JSON.parse(fs.readFileSync(PRESETS_FILE, 'utf8')).filter((x) => x && typeof x.name === 'string' && typeof x.text === 'string').map((x) => ({ ...x, own: true })); } catch {}
  return own;
});
function workState() {
  // Production and New product need a base workflow in PRODUCTS\_BASE_WORKFLOW (see README); without one they are not offered.
  const flows = E2E || fs.existsSync(path.join(PRODUCTS, '_BASE_WORKFLOW', 'CLAUDE.md'));
  return { modes: MODES.filter((m) => flows || m.id === 'general' || m.id === 'research'), products: listProducts(PRODUCTS).filter((p) => p.state !== 'closed'), last: { mode: settings.workMode || (E2E ? 'research' : 'general'), product: settings.workProduct || '' } };
}
ipcMain.handle('work-modes', () => workState());
ipcMain.handle('usage', async (_e, id) => (id ? refreshUsage(id) : Object.fromEntries(await Promise.all(PANELS.map(async (p) => [p.id, await refreshUsage(p.id)])))));
if (!E2E) setInterval(() => PANELS.forEach((p) => refreshUsage(p.id)), 5 * 60 * 1000).unref();
// Usage log window: range 'session' (this history session) | 'today' | 'week'.
ipcMain.handle('usage-log', (_e, range = 'session') => {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const recs = range === 'session' ? usageLog.read({ session: history.s?.id || '-' })
    : usageLog.read({ sinceMs: range === 'week' ? Date.now() - 7 * 864e5 : day.getTime() });
  return { range, records: recs.length, panels: summarize(recs).map((s) => ({ ...s, label: byId(s.panel)?.label || s.panel })) };
});
ipcMain.handle('usage-log-folder', () => shell.openPath(USAGE_LOG));
// 📚 Trend library (12-15): tools\trend-library\library.py rebuilds page.html from the database, then it opens in the browser.
const TREND_PAGE = path.join(RESEARCH, '_trend_library', 'page.html');
async function buildTrendPage() { // '' = built, else the error
  const script = path.join(app.getAppPath(), 'tools', 'trend-library', 'library.py');
  const { execFile } = await import('node:child_process');
  return new Promise((done) => execFile('python', [script, 'page', '--dir', path.dirname(TREND_PAGE)], { windowsHide: true, timeout: 30000 }, (e, _out, err) => done(e ? String(err || e.message).trim().split('\n').pop() : '')));
}
ipcMain.handle('trend-library', async () => {
  const error = await buildTrendPage();
  if (error) return { error };
  const page = TREND_PAGE;
  if (!E2E) { const e = await shell.openPath(page); if (e) return { error: e }; }
  return { page };
});

// --- 📱 Ensemble on your phone (12-15) — see phone.mjs for the safety rules ---
const PHONE_FILE = E2E ? path.join(E2E_DIR, 'phone.json') : path.join(ENSEMBLE_HOME, 'phone.json');
const phone = { server: null, cfg: null, busy: {}, live: {}, cards: new Map(), error: '', work: null, workAt: 0, models: {}, red: null, ts: null, host: '' };
function phoneSeen(ev) {
  directSeen(ev);
  if (ev.type === 'busy') { phone.busy[ev.panel] = !!ev.busy; if (!ev.busy) delete phone.live[ev.panel]; }
  if (ev.type === 'delta') phone.live[ev.panel] = ((phone.live[ev.panel] || '') + ev.text).slice(-1500);
  if (ev.type === 'assistant' || ev.type === 'result') delete phone.live[ev.panel];
  if (ev.type === 'approval' || ev.type === 'question') phone.cards.set(`${ev.type}:${ev.id}`, ev);
  if (ev.type === 'info' && ev.models?.length) phone.models[ev.panel] = ev.models.slice(0, 40).map((m) => ({ value: String(m.value ?? m), label: String(m.displayName || m.value || m) }));
  if (ev.type === 'red-alert' && ev.panel === '*') phone.red = { lines: (ev.lines || []).slice(0, 30), from: ev.from, at: Date.now() };
}
// Away from home: Tailscale (12-16). Read-only probe of `tailscale status --json` (nothing is changed or signed in).
const TAILSCALE_EXE = ['C:\\Program Files\\Tailscale\\tailscale.exe', 'C:\\Program Files (x86)\\Tailscale\\tailscale.exe'].find((f) => fs.existsSync(f)) || '';
async function tailscaleProbe() {
  if (E2E || !TAILSCALE_EXE) return (phone.ts = { installed: !!TAILSCALE_EXE });
  const { execFile } = await import('node:child_process');
  const out = await new Promise((done) => execFile(TAILSCALE_EXE, ['status', '--json'], { windowsHide: true, timeout: 6000 }, (e, so) => done(e ? '' : so)));
  return (phone.ts = { installed: true, ...(tailscaleSelf(out) || { running: false }) });
}
const phoneServe = () => ({ on: !!settings.phoneServe, only: !!(settings.phoneServe && settings.phoneServeOnly), login: settings.phoneServeLogin || phone.ts?.login || '' });
const phoneSettings = () => ({ autoApprove, flowAsk: !!settings.flowAskCredits, failover: settings.failover !== false, proPanel: !!settings.proPanel,
  noLimit: !!settings.noTurnLimit, teamMode: settings.teamMode, proLocked: PRO_MODES.includes(settings.teamMode) });
const FRONT_TEAMS = ['blocks', 'claude', 'split', 'team']; // 12-22: the other team modes sit under "More" (nothing removed)
const phoneTeams = () => Object.entries(TEAM_MODES).map(([id, label]) => ({ id, label, more: !FRONT_TEAMS.includes(id), restart: !sameTeam(id), fixedLead: id === 'blocks' || PLAN_MODES.includes(id) }));
// A session for the phone's read-only History view: the last 300 entries, no engine details.
const phoneSession = (s) => s && { id: s.id, title: s.title || '', started: s.started || s.created || '', updated: s.updated || '', current: s.id === history.s.id,
  entries: (s.entries || []).slice(-300).map((e, i, a) => ({ n: (s.entries.length - a.length) + i, ...e })) };
function phoneState(since, looking) {
  if (looking) direct.lookedAt = Date.now();
  const s = history.s;
  const pending = [...phone.cards.entries()].filter(([k, ev]) => (ev.type === 'approval' ? pendingApprovals.has(ev.id) : pendingQuestions.has(ev.id)))
    .map(([k, ev]) => ({ key: k, id: ev.id, type: ev.type, panel: ev.panel, kind: ev.kind, tool: ev.tool, path: ev.path, question: ev.question,
      command: ev.input?.command || ev.input?.file_path || '', prompt: ev.input?.prompt || '', destroy: !!ev.input?.destroy }));
  for (const [k] of phone.cards) if (!pending.some((p) => p.key === k)) phone.cards.delete(k);
  const panels = PANELS.map((p) => ({ id: p.id, label: p.label, role: p.role, type: p.type, busy: !!phone.busy[p.id], out: panelOut[p.id] || 0,
    ...(BLOCKS ? phoneBlock(p) : {}), account: p.type === 'claude' && accountOf[p.id] && accountOf[p.id] !== (p.account || p.id) ? BLOCKS ? acctName(accountOf[p.id]) : byId(accountOf[p.id])?.label || accountOf[p.id] : '',
    model: backends[p.id]?.model || '', models: phone.models[p.id] || [],
    usage: (usageState[p.id]?.windows || []).map((w) => ({ label: w.label, pct: w.pct ?? w.used ?? null, resets: w.resetsAt || w.resets || null })) }));
  if (Date.now() - phone.workAt > 5000) { phone.work = workState(); phone.workAt = Date.now(); }
  const extra = { settings: phoneSettings(), teams: phoneTeams(), flow: { ...flow.status(), shotAt: flow.lastShot?.at || 0 }, versions: versions.slice(-20), red: phone.red,
    library: fs.existsSync(TREND_PAGE) };
  const key = createHash('sha1').update(JSON.stringify([phone.work, s.id, s.updated, s.entries.length, panels, pending.map((p) => p.key), phone.live, extra, relay.state()])).digest('hex').slice(0, 16);
  if (since && since === key) return { key, same: true };
  const from = Math.max(0, s.entries.length - 150);
  return { key, map: BLOCKS, mode: TEAM_MODES[settings.teamMode] || settings.teamMode, lead: leadId(), session: { id: s.id, title: s.title }, relay: relay.state(),
    work: phone.work, panels, pending, live: phone.live, entries: s.entries.slice(from).map((e, i) => ({ n: from + i, ...e })), ...extra };
}
// Switches that skip a card or a limit need { sure: true } from the phone to be turned ON (the page asks first).
const RISKY = { autoApprove: 'set-auto-approve', noLimit: 'set-no-limit' };
const SWITCHES = { ...RISKY, flowAsk: 'set-flow-ask', failover: 'set-failover', proPanel: 'set-pro-panel' };
// The ONLY things the phone may do: the same handlers as the window's Task box, message boxes, cards, STOP, pause/continue.
async function phoneAct(a = {}) {
  const panelOk = (id) => PANELS.some((p) => p.id === id);
  const text = String(a.text || '').slice(0, 20000);
  if (/^provider-/.test(a.action) && a.action !== 'provider-order' && !providers.publicView().providers.some((p) => p.id === a.id)) return { ok: false, error: 'Unknown provider.' };
  switch (a.action) {
    case 'task': phone.workAt = 0; return handlers.task(null, { mode: String(a.mode || ''), product: String(a.product || ''), name: String(a.name || ''), text, attachments: a.attachments });
    case 'send': if (!(panelOk(a.panel) || (BLOCKS && a.panel === 'lead')) || (!text.trim() && !a.attachments?.length)) return { ok: false, error: 'bad panel or empty' }; return handlers.send(null, a.panel, text, a.attachments);
    case 'approval':
      if (!pendingApprovals.has(+a.id)) return { ok: false, error: 'already answered' };
      await handlers['approval-reply'](null, +a.id, !!a.allow, String(a.note || '').slice(0, 2000));
      send({ panel: '*', type: 'card-answered', id: +a.id, card: 'approval', text: (a.allow ? 'Allowed' : 'Denied') + ' on the phone' });
      return { ok: true };
    case 'question':
      if (!pendingQuestions.has(+a.id)) return { ok: false, error: 'already answered' };
      await handlers['question-reply'](null, +a.id, text);
      send({ panel: '*', type: 'card-answered', id: +a.id, card: 'question', text: text ? 'You (phone): ' + text : 'Skipped on the phone' });
      return { ok: true };
    case 'interrupt': if (!panelOk(a.panel)) return { ok: false }; await handlers.interrupt(null, a.panel); return { ok: true };
    case 'stop': await handlers['stop-all'](); return { ok: true };
    case 'pause': await handlers['relay-pause'](); return { ok: true };
    case 'resume': await handlers['relay-resume'](); return { ok: true };
    // --- 12-16: everything else the window does (same handlers, same refusals) ---
    case 'redirect': if (!text.trim()) return { ok: false, error: 'Write what the lead should do instead.' }; await handlers['relay-redirect'](null, text); return { ok: true };
    case 'swap': return handlers['swap-roles']();
    // Team map: who leads and who is the backup. Adding, changing and deleting blocks or accounts stays on the PC.
    case 'team-role': return BLOCKS && panelOk(a.panel) && ['lead', 'backup'].includes(a.what) ? TEAM[a.what]({ id: a.panel }) : { ok: false, error: 'Not possible here.' };
    // 🧪 Tune (12-17): the same handlers as the window; the budget and Approve cards are ordinary cards
    case 'tune': return { ok: true, tune: tuneView() };
    case 'tune-start': return tuneStart(String(a.id || '').slice(0, 80));
    case 'tune-stop': tune.round?.stop(); return { ok: true };
    case 'tune-rollback': return handlers['tune-rollback'](null, +a.v);
    case 'team': {
      if (!TEAM_MODES[a.mode]) return { ok: false, error: 'Unknown team mode.' };
      const r = await handlers['set-team-mode'](null, a.mode);
      return { ok: !!r.ok, error: r.error, restart: !!r.restart, mode: r.mode };
    }
    case 'model': {
      if (!panelOk(a.panel)) return { ok: false, error: 'bad panel' };
      const list = phone.models[a.panel] || [];
      if (!list.some((m) => m.value === a.model)) return { ok: false, error: 'That model is not offered for this panel.' };
      await handlers['set-model'](null, a.panel, String(a.model)); return { ok: true };
    }
    case 'switch': {
      const ch = SWITCHES[a.name];
      if (!ch) return { ok: false, error: 'not allowed from the phone' };
      const on = !!a.on;
      if (on && RISKY[a.name] && a.sure !== true) return { ok: false, error: 'Confirm first: this switch skips a card or a limit.' };
      const r = await handlers[ch](null, on);
      if (r && typeof r === 'object' && 'ok' in r) return { ok: !!r.ok, error: r.error, restart: !!r.restart };
      if (a.name === 'autoApprove' || a.name === 'noLimit') history.push({ panel: '*', kind: 'system', text: `Phone: ${a.name === 'autoApprove' ? 'Auto-approve workflow versions' : 'No turn limit'} switched ${on ? 'ON' : 'off'}` });
      return { ok: true };
    }
    case 'history': { const r = handlers['history-list'](); return { ok: true, current: r.current, list: r.list.slice(0, 80) }; }
    case 'history-search': return { ok: true, hits: (handlers['history-search'](null, text.slice(0, 200)) || []).slice(0, 50) };
    case 'history-load': {
      if (!isSessionId(a.id)) return { ok: false, error: 'Unknown session.' };
      try { return { ok: true, session: phoneSession(handlers['history-load'](null, a.id)) }; } catch { return { ok: false, error: 'Unknown session.' }; }
    }
    case 'history-continue': { const r = await handlers['history-continue'](null, a.id); return r.ok ? { ok: true } : { ok: false, error: r.error }; }
    case 'history-new': return handlers['history-new']();
    case 'history-export': { // the Markdown goes to the phone (no save dialog on the PC)
      if (!isSessionId(a.id)) return { ok: false, error: 'Unknown session.' };
      try { const s = handlers['history-load'](null, a.id); return { ok: true, name: `Ensemble ${s.id.slice(0, 8)}.md`, markdown: toMarkdown(s).slice(0, 2_000_000) }; } catch { return { ok: false, error: 'Unknown session.' }; }
    }
    case 'usage-log': return { ok: true, ...handlers['usage-log'](null, ['session', 'today', 'week'].includes(a.range) ? a.range : 'session') };
    case 'library-build': { const error = await buildTrendPage(); return error ? { ok: false, error } : { ok: true }; }
    case 'providers': return { ok: true, ...providers.publicView() };
    case 'provider-update': { // on/off and model; a key only as a NEW pasted one (a saved key is never sent to the phone, nor removed from it)
      const ch = {};
      if (a.enabled !== undefined) ch.enabled = !!a.enabled;
      if (typeof a.model === 'string' && a.model.trim()) ch.model = a.model.slice(0, 200);
      if (typeof a.key === 'string' && a.key.trim()) ch.apiKey = a.key.slice(0, 500);
      try { return { ok: true, ...handlers['provider-update'](null, String(a.id), ch) }; } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'provider-order': return Array.isArray(a.order) ? { ok: true, ...handlers['provider-order'](null, a.order.map(String).slice(0, 20)) } : { ok: false, error: 'bad order' };
    case 'provider-test': return handlers['provider-test'](null, String(a.id));
    case 'provider-models': return handlers['provider-models'](null, String(a.id));
    default: return { ok: false, error: 'not allowed from the phone' };
  }
}
const PHONE_DIR = path.join(__dirname, 'renderer', 'phone');
const PHONE_ASSETS = Object.fromEntries(['manifest.webmanifest', 'sw.js', 'icon-192.png', 'icon-512.png', 'icon.svg'].map((f) => [f, path.join(PHONE_DIR, f)]));
const phoneServerOptions = () => ({ page: path.join(__dirname, 'renderer', 'phone.html'), getState: phoneState, act: phoneAct, imageRoot: DOWNLOADS,
  assets: PHONE_ASSETS, library: () => TREND_PAGE, flowShot: () => flow.lastShot,
  upload: async (name, buf) => { try { return saveAttachment(ATTACH, name, buf); } catch (e) { return { ok: false, error: e.message }; } }, uploadMax: MAX_FILE });
async function phoneStart() {
  if (phone.server) return phoneInfo();
  phone.cfg = phoneConfig(PHONE_FILE);
  await tailscaleProbe().catch(() => {});
  // Serve only (12-16): listen on this PC alone, so the Wi-Fi port can be closed; Tailscale Serve brings the phone in.
  phone.host = E2E || phoneServe().only ? '127.0.0.1' : '0.0.0.0';
  try {
    phone.server = await startPhoneServer({ token: phone.cfg.token, port: E2E ? 0 : phone.cfg.port, host: phone.host, serve: phoneServe, ...phoneServerOptions() });
    if (E2E) phone.cfg.port = phone.server.address().port; // tests: any free port (not saved)
    phone.error = '';
  } catch (e) { phone.server = null; phone.error = e.code === 'EADDRINUSE' ? `Port ${phone.cfg.port} is in use by another program.` : e.message; }
  return phoneInfo();
}
// --- The direct entrance (12-22): scan once, then open from anywhere. The lock is in phone-direct.mjs. ---
// Tailscale Funnel gives the public address; it runs only while this switch is on and Ensemble is open.
const DIRECT_HTTPS = 8443; // not 443: that one may hold the older Tailscale Serve link
const direct = { server: null, door: null, port: 0, state: 'off', need: '', error: '', proc: null, lookedAt: 0, doneT: null, busySince: 0, awake: null };
const directOrigin = () => (E2E ? `http://localhost:${direct.port}` : `https://${phone.ts?.dns || 'unknown.invalid'}:${DIRECT_HTTPS}`);
function keepAwake() { // the phone can only reach a PC that is awake (the screen may still turn off)
  const want = !E2E && !!direct.server && settings.phoneAwake !== false;
  if (want && direct.awake === null) direct.awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!want && direct.awake !== null) { powerSaveBlocker.stop(direct.awake); direct.awake = null; }
}
function directInfo() {
  const p = direct.state === 'on' ? direct.door?.pairing() : null;
  return { on: !!settings.phoneDirect, state: direct.state, need: direct.need, error: direct.error, awake: settings.phoneAwake !== false, devices: direct.door?.devices() || [],
    qr: p ? qrSvg(p.url) : '', until: p?.until || 0, address: direct.state === 'on' ? directOrigin() : '' };
}
const directTell = () => send({ panel: '*', type: 'phone-direct', info: directInfo() });
function directNote() {
  const c = [...phone.cards.values()].filter((ev) => (ev.type === 'approval' ? pendingApprovals.has(ev.id) : pendingQuestions.has(ev.id))).at(-1);
  if (!c) return { title: 'Ensemble has finished', body: history.s.title || 'Tap to read the answer.' };
  const who = byId(c.panel)?.label || 'The team';
  return c.type === 'question' ? { title: `${who} has a question`, body: String(c.question || '').slice(0, 160) } : { title: 'Ensemble needs your OK', body: `${who} is waiting for you.` };
}
function directSeen(ev) { // nudge the phone when something waits, or when the team stops working; not while you are looking at it
  if (!direct.server || !direct.door) return;
  const nudge = () => { if (Date.now() - direct.lookedAt > 6000) direct.door.push().catch(() => {}); };
  if (ev.type === 'approval' || ev.type === 'question') setTimeout(nudge, 300);
  if (ev.type === 'busy') {
    clearTimeout(direct.doneT);
    const working = () => PANELS.some((p) => phone.busy[p.id]);
    if (ev.busy) direct.busySince ||= Date.now();
    else direct.doneT = setTimeout(() => { // a pause between two turns is not the end
      if (working()) return;
      const long = Date.now() - direct.busySince > 20000; direct.busySince = 0;
      if (long && !pendingApprovals.size && !pendingQuestions.size) nudge();
    }, 8000);
  }
}
async function directStart() {
  if (direct.server) return directInfo();
  direct.error = direct.need = ''; direct.state = 'starting';
  phone.cfg ||= phoneConfig(PHONE_FILE);
  await tailscaleProbe().catch(() => {});
  if (!E2E && (!phone.ts?.installed || !phone.ts.running || !phone.ts.dns)) { direct.state = 'tailscale'; return directInfo(); }
  direct.door ||= createDoor({ file: E2E ? path.join(E2E_DIR, 'phone-direct.json') : path.join(ENSEMBLE_HOME, 'phone-direct.json'), origin: directOrigin,
    lockPage: path.join(__dirname, 'renderer', 'phone-lock.html'), note: directNote, onChange: (w) => { if (w === 'paired') new Notification({ title: 'A phone was connected to Ensemble', body: 'Not you? Open Phone in Ensemble and remove it.' }).show(); directTell(); } });
  try {
    direct.server = await startPhoneServer({ ...phoneServerOptions(), port: E2E ? 0 : (phone.cfg.port || 8787) + 1, host: '127.0.0.1', door: direct.door });
    direct.port = direct.server.address().port;
  } catch (e) { direct.server = null; direct.state = 'error'; direct.error = e.code === 'EADDRINUSE' ? 'Another program uses the port Ensemble needs. Restart the PC and try again.' : e.message; return directInfo(); }
  keepAwake();
  if (E2E) { direct.state = 'on'; return directInfo(); }
  return new Promise((done) => {
    let out = '';
    const p = direct.proc = spawnTool(TAILSCALE_EXE, ['funnel', '--bg', `--https=${DIRECT_HTTPS}`, `http://127.0.0.1:${direct.port}`], { windowsHide: true });
    const slow = setTimeout(() => done(directInfo()), 20000);
    const read = (d) => {
      out = (out + d).slice(-4000);
      const m = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/.exec(out); // not allowed yet: Tailscale prints the page where the user allows it, and waits
      if (m && !direct.need) { direct.need = m[0]; direct.state = 'permission'; directTell(); done(directInfo()); }
    };
    p.stdout.on('data', read); p.stderr.on('data', read);
    const end = (code, why) => {
      clearTimeout(slow);
      if (direct.proc !== p) return done(directInfo()); // switched off meanwhile
      direct.proc = null;
      if (code === 0) { direct.state = 'on'; direct.need = ''; }
      else if (!direct.need) { direct.state = 'error'; direct.error = why || out.trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'Tailscale did not open the address.'; }
      directTell(); done(directInfo());
    };
    p.on('error', (e) => end(1, e.message)); p.on('close', (c) => end(c));
  });
}
async function directStop() {
  const p = direct.proc, was = !!direct.server; direct.proc = null; try { p?.kill(); } catch {}
  clearTimeout(direct.doneT); direct.door?.endPair();
  try { direct.server?.close(); direct.server?.closeAllConnections?.(); } catch {}
  direct.server = null; direct.state = 'off'; direct.need = direct.error = ''; keepAwake();
  if (was && !E2E && TAILSCALE_EXE) { // close the public address too (its own process, so it also finishes while Ensemble quits)
    try { spawnTool(TAILSCALE_EXE, ['funnel', `--https=${DIRECT_HTTPS}`, 'off'], { windowsHide: true, detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); } catch {}
  }
  return directInfo();
}
ipcMain.handle('direct-info', () => directInfo());
ipcMain.handle('direct-set', async (_e, on) => { settings.phoneDirect = !!on; if (!E2E) saveSettings(); return on ? directStart() : directStop(); });
ipcMain.handle('direct-retry', async () => { await directStop(); await new Promise((r) => setTimeout(r, E2E ? 0 : 1500)); return directStart(); });
ipcMain.handle('direct-code', () => { if (direct.state === 'on') direct.door.newPair(); return directInfo(); });
ipcMain.handle('direct-remove', (_e, id) => { direct.door?.remove(String(id)); return directInfo(); });
ipcMain.handle('direct-allow', () => { if (/^https:\/\/login\.tailscale\.com\//.test(direct.need)) shell.openExternal(direct.need); });
ipcMain.handle('direct-awake', (_e, on) => { settings.phoneAwake = !!on; if (!E2E) saveSettings(); keepAwake(); return directInfo(); });
if (settings.phoneDirect && !E2E) app.whenReady().then(() => directStart());
function phoneStop() { try { phone.server?.close(); phone.server?.closeAllConnections?.(); } catch {} phone.server = null; return phoneInfo(); }
function phoneInfo() {
  const cfg = phone.cfg || phoneConfig(PHONE_FILE);
  const sv = phoneServe();
  const hosts = E2E ? [{ name: 'test', address: '127.0.0.1' }] : sv.only ? [] : lanAddresses();
  const links = hosts.map((h) => ({ ...h, url: `http://${h.address}:${cfg.port}/${cfg.token}/` }));
  if (sv.on && phone.ts?.dns) links.unshift({ name: 'Tailscale Serve (anywhere)', address: phone.ts.dns, serve: true, url: `https://${phone.ts.dns}/${cfg.token}/` });
  return { on: !!phone.server, error: phone.error, links, serve: { ...sv, port: cfg.port, tailscale: phone.ts || { installed: !!TAILSCALE_EXE },
    command: `tailscale serve --bg --https=443 http://127.0.0.1:${cfg.port}` } };
}
ipcMain.handle('phone-info', async () => { if (!phone.ts) await tailscaleProbe().catch(() => {}); return phoneInfo(); });
// Away from home (12-16): accept Tailscale Serve, optionally only it. Ensemble never runs `tailscale serve` itself.
ipcMain.handle('set-phone-serve', async (_e, on, only) => {
  settings.phoneServe = !!on; settings.phoneServeOnly = !!(on && only); if (!E2E) saveSettings();
  const host = E2E || phoneServe().only ? '127.0.0.1' : '0.0.0.0';
  if (phone.server && host !== phone.host) { phoneStop(); return phoneStart(); }
  return phoneInfo();
});
ipcMain.handle('set-phone', async (_e, on) => {
  settings.phone = !!on; if (!E2E) saveSettings();
  return on ? phoneStart() : phoneStop();
});
ipcMain.handle('phone-new-link', async () => { // a new secret: old links stop working
  const was = !!phone.server; phoneStop();
  try { fs.rmSync(PHONE_FILE, { force: true }); } catch {}
  phone.cfg = null;
  return was ? phoneStart() : phoneInfo();
});
if (settings.phone && !E2E) app.whenReady().then(() => phoneStart());
ipcMain.handle('file-state', () => ({ autoApprove, versions, locks: locks.list() }));
ipcMain.handle('set-auto-approve', (_e, on) => { autoApprove = !!on; send({ panel: '*', type: 'auto-approve', on: autoApprove }); return autoApprove; });
ipcMain.handle('relay-state', () => relay.state());
// Claude Pro panel on/off: saved, then Ensemble restarts (engines, tools and role prompts are set up at start).
ipcMain.handle('settings', () => ({ ...settings, fixedLeadModes: PLAN_MODES, frontTeams: FRONT_TEAMS })); // fixedLeadModes: the window greys out Swap / Next lead
ipcMain.handle('set-failover', (_e, on) => { settings.failover = !!on; if (!E2E) saveSettings(); return settings.failover; });
// Connected apps without a card (12-22): one switch per kind, all off at first. Only here on the PC, not on the phone page.
ipcMain.handle('set-app-allow', (_e, kind, on) => {
  if (!['change', 'send', 'download'].includes(kind)) return false;
  settings.appAllow = { ...settings.appAllow, [kind]: on === true };
  if (!E2E) saveSettings();
  return settings.appAllow[kind];
});
ipcMain.handle('set-flow-ask', (_e, on) => {
  settings.flowAskCredits = !!on;
  if (!E2E) saveSettings();
  // One pending note per panel; none if the switch is back where that panel last heard it (toggling twice = no note).
  const note = `[Note from Ensemble: the user switched Flow generation cards ${on ? 'ON: every Generate/Create/Extend/Upscale now asks the user first; if they deny, do not retry' : 'OFF: Flow is free, generate without asking (deletes still ask)'}.]`;
  for (const p of PANELS) flowNote[p.id] = flowTold[p.id] === settings.flowAskCredits ? null : note;
  return settings.flowAskCredits;
});
ipcMain.handle('failover-state', () => ({ on: settings.failover !== false, accountOf, accountOut, panelOut }));
ipcMain.handle('set-pro-panel', (_e, on) => {
  if (!on && PRO_MODES.includes(settings.teamMode)) return { ok: false, error: `The "${TEAM_MODES[settings.teamMode]}" mode needs the Pro panel. Pick another team mode first.` };
  if (!!on === settings.proPanel) return { ok: true, restart: false };
  if (anyBusy()) return { ok: false, error: 'Wait until all panels are idle (or press STOP) first: Ensemble restarts to add or remove the Pro panel.' };
  settings.proPanel = !!on;
  if (sameTeam(settings.teamMode)) { if (!E2E) saveSettings(); return { ok: true, restart: false }; }
  if (E2E) return { ok: true, restart: false }; // tests: saved only
  saveSettings();
  history.flush();
  for (const b of Object.values(backends)) b.stop();
  flow.disconnect();
  setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
  return { ok: true, restart: true };
});
// req = { mode, product, name, text } from the window and the phone (checked in modes.mjs: mode 1 takes existing products
// only, mode 3 makes the new product's folder). A plain text has no mode: only the test scripts send that.
const kickoffLine = (mode) => (mode === 'general' ? harness.t('relay.kickoff0') : many() ? harness.t('relay.kickoff3', { helpers: PANELS.filter((x) => x.role === 'helper').map((x) => `"${x.id}"`).join(', ') }) : harness.t('relay.kickoff2'));
ipcMain.handle('task', (_e, req) => {
  let goal = req, started = null;
  const att = checkAttachments(ATTACH, typeof req === 'string' ? null : req?.attachments);
  if (!att.ok) return { ok: false, error: att.error };
  if (typeof req !== 'string') {
    started = startMode(req, { products: PRODUCTS, research: RESEARCH, texts: harness.texts() });
    if (!started.ok) return { ok: false, error: started.error };
    goal = started.goal;
    settings.workMode = started.mode; settings.workProduct = started.product;
    if (started.mode === 'general' && settings.failover === false) { // mode 0 is about carrying on when an account runs out
      settings.failover = true;
      send({ panel: '*', type: 'failover', on: true });
      for (const p of PANELS) send({ panel: p.id, type: 'notice', text: 'Mode 0 switched "Auto-continue on next account" back on, so the task goes on when an account runs out.' });
    }
    if (!E2E) saveSettings();
  }
  relay.reset();
  const lead = leadId();
  const text = [
    `[New task from the user]`,
    goal,
    ``,
    kickoffLine(started?.mode),
  ].join('\n');
  if (started && !history.s.title) history.s.title = started.title.split('\n')[0].slice(0, 80).trim(); // the list shows what was asked, not the mode's rules
  history.task(lead, goal, fileList(att.files));
  send({ panel: lead, type: 'incoming', text, task: true, files: fileList(att.files) });
  toEngine(lead, text, att.files);
  return { ok: true, mode: started?.mode, product: started?.product, created: !!started?.created };
});
ipcMain.handle('set-team-mode', (_e, mode) => {
  if (!TEAM_MODES[mode]) return { ok: false, error: 'Unknown mode.' };
  if (mode === settings.teamMode) return { ok: true, mode, panels: PANELS };
  if (anyBusy()) return { ok: false, mode: settings.teamMode, error: 'Wait until all panels are idle (or press STOP) before changing the team mode.' };
  settings.teamMode = mode;
  if (!E2E) saveSettings();
  // Another set of panels (Pro added, Gemini left out …): Ensemble restarts, like the Pro panel switch.
  if (!sameTeam(mode)) {
    send({ panel: '*', type: 'team-mode', mode, label: TEAM_MODES[mode], restart: true });
    if (E2E) return { ok: true, mode, restart: true }; // tests: saved only
    history.flush();
    for (const b of Object.values(backends)) b.stop();
    flow.disconnect();
    setTimeout(() => { app.relaunch(); app.exit(0); }, 300);
    return { ok: true, mode, restart: true };
  }
  // The planning modes need Claude Max as the lead.
  const moved = PLAN_MODES.includes(mode) && leadId() !== 'max';
  if (moved) for (const p of PANELS) p.role = p.id === 'max' ? 'lead' : 'helper';
  for (const p of PANELS) backends[p.id].restart(rolePrompt(p));
  noteRoles(`the user set the team mode to "${TEAM_MODES[mode]}"${moved ? ' and made Max the lead' : ''}`);
  if (moved) history.roles();
  send({ panel: '*', type: 'team-mode', mode, label: TEAM_MODES[mode], panels: PANELS.map(({ id, role }) => ({ id, role })) });
  return { ok: true, mode, panels: PANELS };
});

ipcMain.handle('swap-roles', () => {
  if (BLOCKS) return { ok: false, error: 'On the team map: click a block, then "Make lead".' };
  if (PLAN_MODES.includes(settings.teamMode)) return { ok: false, error: `In "${TEAM_MODES[settings.teamMode]}" mode Claude Max stays the lead. Switch the team mode to "Claude + Gemini" or "Tandem (Max + Pro)" to swap roles.` };
  if (Object.values(backends).some((b) => b.busy)) return { ok: false, error: 'Wait until all panels are idle (or press STOP) before changing roles.' };
  // Two panels: swap. More: the lead moves to the next panel (Max → Gemini → Pro → Max).
  const next = PANELS[(PANELS.findIndex((p) => p.role === 'lead') + 1) % PANELS.length].id;
  for (const p of PANELS) p.role = p.id === next ? 'lead' : 'helper';
  for (const p of PANELS) backends[p.id].restart(rolePrompt(p));
  noteRoles(PANELS.length > 2 ? 'the user changed the lead' : 'the user swapped the roles');
  history.roles();
  return { ok: true, panels: PANELS };
});

// --- saved history (session 4) ---
const anyBusy = () => Object.values(backends).some((b) => b.busy);
const canResume = (pid, sid) => !!backends[pid]?.canResume?.(sid);
const sessionById = (id) => (id === history.s.id ? history.s : loadSession(HISTORY, id));
/** Stop an engine and point it at another conversation (null = a fresh one); it starts again if it was running. */
function reseat(pid, sid) {
  const b = backends[pid];
  const was = !!(b.q || b.proc);
  b.stop();
  b.sessionId = sid;
  // Failover may have moved this conversation to another Claude account: use its newest copy.
  if (sid && byId(pid).type === 'claude' && !E2E) syncNewestSession(claudeAccounts().map((a) => path.join(PROFILES, a)), b.configDir, sid);
  b.appendPrompt = rolePrompt(byId(pid));
  if (was) b.start();
}
ipcMain.handle('history-list', () => { history.flush(); return { current: history.s.id, list: listSessions(HISTORY, canResume) }; });
ipcMain.handle('history-load', (_e, id) => sessionById(id));
ipcMain.handle('history-search', (_e, q) => { history.flush(); return searchSessions(HISTORY, q); });
ipcMain.handle('history-folder', () => shell.openPath(HISTORY));
ipcMain.handle('history-export', async (_e, id) => {
  const s = sessionById(id);
  let file;
  if (E2E) file = path.join(E2E_DIR, `export-${s.id}.md`); // tests: no save dialog
  else {
    const name = `Ensemble ${s.id.slice(0, 8)} ${(s.title || 'session').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').slice(0, 60).trim()}.md`;
    const r = await dialog.showSaveDialog(win, { title: 'Export session as Markdown', defaultPath: path.join(app.getPath('documents'), name), filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    file = r.filePath;
  }
  fs.writeFileSync(file, toMarkdown(s), 'utf8');
  return { ok: true, path: file };
});
ipcMain.handle('history-new', () => {
  if (anyBusy()) return { ok: false, error: 'Wait until all panels are idle (or press STOP) before starting a new session.' };
  history.newSession();
  if (BLOCKS) blockReset();
  for (const p of PANELS) { reseat(p.id, null); roleNotes[p.id] = null; }
  relay.reset();
  return { ok: true, id: history.s.id };
});
ipcMain.handle('history-continue', (_e, id) => {
  if (!isSessionId(id)) return { ok: false, error: 'Unknown session.' };
  if (id === history.s.id) return { ok: false, error: 'This is the session you are in now.' };
  if (anyBusy()) return { ok: false, error: 'Wait until all panels are idle (or press STOP) before continuing an old session.' };
  const s = loadSession(HISTORY, id);
  // Roles come back as they were at the end of that session, if it had exactly one lead among today's panels;
  // a panel that was not in that session (e.g. Pro switched on later) is a helper.
  const roles = PANELS.map((p) => s.panels?.[p.id]?.role || 'helper');
  if (BLOCKS) blockReset(); // the lead stays the one the user chose
  else if (roles.filter((r) => r === 'lead').length === 1 && roles.every((r) => r === 'lead' || r === 'helper')) PANELS.forEach((p, i) => { p.role = roles[i]; });
  const resumed = {};
  for (const p of PANELS) {
    const sid = s.panels?.[p.id]?.engineSessionId;
    resumed[p.id] = canResume(p.id, sid);
    reseat(p.id, resumed[p.id] ? sid : null);
  }
  relay.restore(s.relay || {});
  if (!BLOCKS) noteRoles('the user reopened this conversation from Ensemble\'s saved history; any task rules from before (like "no more partner messages") are over, follow new instructions');
  history.adopt(s);
  history.flush();
  return { ok: true, session: history.s, panels: PANELS, resumed };
});
ipcMain.handle('relay-pause', () => relay.pause());
ipcMain.handle('set-no-limit', (_e, on) => {
  settings.noTurnLimit = !!on; if (!E2E) saveSettings();
  relay.setNoLimit(settings.noTurnLimit);
  history.push({ panel: '*', kind: 'system', text: `Turn limit ${on ? 'OFF: the panels can relay without a cap (loops still pause; STOP any time)' : `ON again: ${relay.limit} turns`}` });
  return relay.state();
});
ipcMain.handle('relay-resume', () => relay.resume(labelOf));
ipcMain.handle('relay-redirect', (_e, note) => relay.redirect(leadId(), note));
ipcMain.handle('question-reply', (_e, id, answer) => {
  const r = pendingQuestions.get(id);
  if (r) { pendingQuestions.delete(id); r(answer); }
});
ipcMain.handle('auth-status', (_e, id) => backends[id]?.authStatus() || { loggedIn: false });
// Gemini's sign-in waits for you in the browser: don't hold the button's call open meanwhile.
ipcMain.handle('login', (_e, id) => { Promise.resolve(backends[id].openLoginWindow?.()).catch(() => {}); });
// Only Google's sign-in page may be opened from the window (the link shown if the browser did not open by itself).
ipcMain.handle('open-url', (_e, url) => { if (/^https:\/\/accounts\.google\.com\//.test(String(url))) shell.openExternal(url); });
ipcMain.handle('connect', async (_e, id) => { if (BLOCKS && id !== leadId()) return; /* a block starts with its first job */ try { await backends[id].start(); } catch {} });
ipcMain.handle('send', (_e, id, text, attachments) => {
  if (id === 'lead') id = leadId(); // the chat on the team map: whoever leads at this moment
  const a = checkAttachments(ATTACH, attachments);
  if (!a.ok) return { ok: false, error: a.error };
  if (!String(text || '').trim()) text = a.files.length ? 'Here are some files for you (see below).' : '';
  if (!text) return { ok: false, error: 'empty' };
  if (!byId(id)) return { ok: false, error: 'This AI was removed.' };
  if (BLOCKS) { jobFromTeam.delete(id); if (id === leadId()) relay.again(); }
  history.userMessage(id, text, fileList(a.files));
  toEngine(id, text, a.files);
  return { ok: true };
});
ipcMain.handle('interrupt', (_e, id) => backends[id].interrupt());
ipcMain.handle('set-model', (_e, id, model) => { history.model(id, model); if (BLOCKS) blockModel(id, model); return backends[id].setModel(model); });
// --- 🧪 Tune (12-17, tune.mjs): try one-change variants of the harness texts on a saved task, judged blind ---
// Runs only on the panels (the user's own accounts). Every round needs the user's OK on a budget card first; a new
// version is used only after the Approve card; STOP ends a round; it stops itself when an account passes the limit.
const TUNE_TASKS = path.join(TUNE_DIR, 'tasks');
const TUNE_LESSONS = path.join(TUNE_DIR, 'lessons.md');
// 12-18: prompt rules (NB3 kit) the editor bases its variants on and the judge scores stills with. Tests get a copy of the real file.
const TUNE_REFS = path.join(TUNE_DIR, 'refs', 'prompt-rules.md');
if (E2E) { try { fs.mkdirSync(path.dirname(TUNE_REFS), { recursive: true }); fs.copyFileSync(path.join(ROOT, 'tune', 'refs', 'prompt-rules.md'), TUNE_REFS); } catch {} }
const tuneLimits = () => ({ ...DEFAULT_LIMITS, ...(settings.tuneLimits || {}) });
const TUNE_RUNS = path.join(TUNE_DIR, 'runs.json'); // measured costs per task (for the next budget card)
const tune = { round: null, state: { phase: 'idle' }, listeners: tuneListeners };
if (E2E && (!fs.existsSync(TUNE_TASKS) || !fs.readdirSync(TUNE_TASKS).length)) { // the tests' example task; your own go in tune\tasks\*.json
  fs.mkdirSync(TUNE_TASKS, { recursive: true });
  fs.writeFileSync(path.join(TUNE_TASKS, 'flow-still-split.json'), JSON.stringify({
    id: 'flow-still-split', title: 'One Flow still for an existing product (team "Claude plans, Gemini does")',
    workMode: 'production', product: 'P4_Ready', teamMode: 'split',
    text: `Make ONE still in Google Flow for this product, following its own workflow, PRODUCT LOCK and QC: a real US kitchen, 9:16, the product on the kitchen wall. Save it as a new file in PRODUCTS\\P4_Ready\\02_stills\\tune and say its path. Do not ask the user anything: if something is missing, say so in your final reply.`,
    doneCheck: { files: ['*.png'], folder: 'PRODUCTS\\P4_Ready\\02_stills\\tune' }, maxMinutes: 30, flowPerRun: 1, minutesPerRun: 16,
    estimate: { perRun: { max: { tokens: 109000 }, gemini: { tokens: 1000000 } }, editor: { gemini: { tokens: 60000 } }, judge: { max: { tokens: 220000 } } },
  }, null, 1));
}
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
/** Use of each account's limits now, e.g. { 'max.5h': 42, 'max.week': 12, 'gemini.5h': 97 } (from the panel meters). */
function tuneUsageNow() {
  const out = {};
  for (const p of PANELS) {
    const acct = p.type === 'claude' ? accountOf[p.id] || p.id : p.type;
    for (const w of usageState[p.id]?.windows || []) {
      const v = w.pct ?? w.used; if (!Number.isFinite(+v)) continue;
      const k = `${acct}.${/week/i.test(w.key || w.label) ? 'week' : /5/.test(w.key || w.label) ? '5h' : w.key}`;
      out[k] = Math.max(out[k] || 0, +v);
    }
  }
  return out;
}
const tuneSend = () => send({ panel: '*', type: 'tune', state: tuneView() });
function tuneView() {
  return { ...tune.state, tasks: listTasks(TUNE_TASKS), harness: harness.summary(), problem: harness.problem, limits: tuneLimits(), team: settings.teamMode };
}
/** Wait for one panel's turn to end; returns its last text. */
function tuneAsk(pid, prompt, ms) {
  return new Promise((resolve, reject) => {
    let last = '';
    const off = () => { tune.listeners.delete(fn); clearTimeout(t); };
    const fn = (ev) => {
      if (ev.panel !== pid) return;
      if (ev.type === 'assistant') for (const b of ev.blocks || []) if (b.type === 'text' && b.text?.trim()) last = b.text;
      if (ev.type === 'result') { off(); resolve(last); }
    };
    const t = setTimeout(() => { off(); reject(new Error(`${byId(pid).label} did not answer in time`)); }, ms);
    tune.listeners.add(fn);
    toEngine(pid, prompt);
  });
}
function freshSession() {
  if (anyBusy()) throw new Error('A panel is still busy.');
  history.newSession();
  for (const p of PANELS) { reseat(p.id, null); roleNotes[p.id] = null; }
  relay.reset();
}
function newFiles(dir, since, depth = 4, out = []) {
  let list = [];
  try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) newFiles(f, since, depth - 1, out); }
    else { try { if (fs.statSync(f).mtimeMs >= since) out.push(f); } catch {} }
  }
  return out;
}
const tuneEngines = {
  usage: tuneUsageNow,
  async editor(prompt) {
    const pid = PANELS.some((p) => p.id === 'pro') ? 'pro' : 'gemini';
    const keep = backends[pid].model;
    freshSession();
    if (pid === 'pro') await backends.pro.setModel('sonnet');
    try { return await tuneAsk(pid, prompt, E2E ? 20000 : 15 * 60000); } finally { if (pid === 'pro' && keep) await backends.pro.setModel(keep); }
  },
  async judge(prompt) { freshSession(); return tuneAsk('max', prompt, E2E ? 20000 : 20 * 60000); },
  async run({ task, texts, shouldStop }) {
    harness.override = texts; // this run only; never saved
    const t0 = Date.now(), u0 = tuneUsageNow();
    const m = { steps: 0, refusals: 0, tokens: {}, needsUser: false };
    const count = (ev) => {
      if (ev.type === 'assistant') for (const b of ev.blocks || []) if (b.type === 'tool_use') m.steps++;
      if (ev.type === 'tool_result' && ev.isError && /refus|denied|not allowed|blocked/i.test(ev.text || '')) m.refusals++;
      if (ev.type === 'question') m.needsUser = true; // a question to the user: this run is not a fair sample (TuneRound ends the round)
      if (ev.type === 'result') { const p = byId(ev.panel); const a = p?.type === 'claude' ? accountOf[ev.panel] || ev.panel : p?.type; const u = ev.usage || {}; m.tokens[a] = (m.tokens[a] || 0) + (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0); }
    };
    tune.listeners.add(count);
    let stopped = false, error = '';
    try {
      freshSession();
      const r = await handlers.task(null, { mode: task.workMode, product: task.product, text: task.text });
      if (!r.ok) { error = r.error; stopped = true; }
      const until = t0 + (E2E ? 20000 : (task.maxMinutes || 30) * 60000);
      let idle = 0;
      while (!stopped) {
        await sleep(E2E ? 150 : 1000);
        if (shouldStop() || Date.now() > until) { error = shouldStop() || 'the run took longer than its time limit'; stopped = true; await stopPanels(); break; } // the round decides what comes next
        idle = anyBusy() || relay.state().held ? 0 : idle + 1;
        if (idle >= (E2E ? 4 : 5)) break;
      }
    } finally { tune.listeners.delete(count); harness.override = null; }
    await Promise.all(PANELS.map((p) => refreshUsage(p.id).catch(() => {})));
    const u1 = tuneUsageNow();
    const pct = {};
    for (const k of Object.keys(u1)) if (k.endsWith('.5h')) pct[k.slice(0, -3)] = Math.max(0, +(u1[k] - (u0[k] ?? u1[k])).toFixed(2));
    const entries = history.s.entries || [];
    const lead = leadId();
    const output = [...entries].reverse().find((e) => e.panel === lead && e.kind === 'assistant')?.text || '';
    const files = [...new Set([RESEARCH, task.product ? path.join(PRODUCTS, task.product) : null].filter(Boolean).flatMap((d) => newFiles(d, t0)))].slice(0, 40);
    // Tokens per account: the engines' result events, and the same from the saved session (whichever is larger: one
    // Gemini turn was missed on 12-17). An account whose meter moved but reported no tokens is marked "% only".
    const fromHistory = {};
    for (const e of entries) if (e.kind === 'result') { const p = byId(e.panel); const a = p?.type === 'claude' ? accountOf[e.panel] || e.panel : p?.type; if (a) fromHistory[a] = (fromHistory[a] || 0) + (e.tokens || 0); }
    for (const [a, n] of Object.entries(fromHistory)) m.tokens[a] = Math.max(m.tokens[a] || 0, n);
    const tokensMissing = Object.keys(pct).filter((a) => pct[a] > 0 && !m.tokens[a]);
    const transcript = entries.slice(-80).map((e) => `${e.panel} ${e.kind}: ${String(e.text || e.name || '').slice(0, 300)}`).join('\n');
    const runs = readJson(TUNE_RUNS, {});
    (runs[task.id] ||= []).push({ at: t0, pct, tokens: m.tokens, tokensMissing, ms: Date.now() - t0, stopped, needsUser: m.needsUser });
    runs[task.id] = runs[task.id].slice(-12);
    fs.writeFileSync(TUNE_RUNS, JSON.stringify(runs, null, 1));
    return { output, files, transcript, usage: { pct, tokens: m.tokens }, tokensMissing, needsUser: m.needsUser, steps: m.steps, refusals: m.refusals, turns: relay.state().turn, ms: Date.now() - t0, stopped, error };
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The budget card's numbers: measured runs of this task if there are any, else the task file's own estimate. */
function tuneEstimate(task) {
  const runs = (readJson(TUNE_RUNS, {})[task.id] || []).filter((r) => !r.stopped);
  if (runs.length) {
    const avg = {};
    for (const r of runs) for (const [a, v] of Object.entries(r.pct || {})) { (avg[a] ||= { pct5h: 0, tokens: 0 }); avg[a].pct5h += v / runs.length; }
    for (const r of runs) for (const [a, v] of Object.entries(r.tokens || {})) { (avg[a] ||= { pct5h: 0, tokens: 0 }); avg[a].tokens += v / runs.length; }
    const minutes = runs.reduce((s, r) => s + (r.ms || 0), 0) / runs.length / 60000 || task.minutesPerRun;
    return { ...estimateRound({ perRun: avg, editor: { [PANELS.some((p) => p.id === 'pro') ? 'pro' : 'gemini']: avg.pro || avg.gemini || {} }, judge: { max: avg.max || {} }, flowPerRun: task.flowPerRun || 0 }), minutes, from: `${runs.length} measured run${runs.length > 1 ? 's' : ''}` };
  }
  if (task.estimate) return { ...estimateRound({ ...task.estimate, flowPerRun: task.flowPerRun || 0 }), minutes: task.minutesPerRun, from: 'the estimate in the task file' };
  return { accounts: {}, flow: (task.flowPerRun || 0) * 3, runs: 3, minutes: task.minutesPerRun, from: 'no measured run yet' };
}
function budgetLines(task, est) {
  const acc = Object.entries(est.accounts).map(([a, v]) => `${a}: ${v.tokens ? `~${v.tokens.toLocaleString('en-US')} tokens` : v.pct5h ? 'tokens not reported (% only)' : '~0 tokens'}, ${v.pct5h ? `~${v.pct5h} % of the 5-hour limit` : '% of the limits not measured yet'}${v.pctWeek ? `, ~${v.pctWeek} % of the week` : ''}`);
  return [
    `Task: ${task.title || task.id} (${task.workMode}, team ${TEAM_MODES[task.teamMode] || task.teamMode})`,
    `A round = the editor proposes 2 one-change variants, then 3 runs (the current version + 2 variants) one after another, then Max judges blind.`,
    ...(acc.length ? acc : ['Use per account: not known yet (no measured run of this task).']),
    `Flow generations: ${est.flow} (${task.flowPerRun || 0} per run).`,
    ((t) => (t ? `Time: about ${t.low}–${t.high} min (about ${Math.round(est.minutes)} min a run).` : 'Time: not known yet.'))(roundMinutes(est.minutes)),
    `Based on ${est.from}. It stops by itself if ${Object.entries(tuneLimits()).map(([k, v]) => `${k.replace('.', ' ')} use passes ${v} %`).join(' or ')}; STOP ends it at any time.`,
  ];
}
async function tuneStart(taskId) {
  if (tune.round) return { ok: false, error: 'A tune round is already running.' };
  const task = listTasks(TUNE_TASKS).find((t) => t.id === taskId && !t.error);
  if (!task) return { ok: false, error: 'Unknown tune task.' };
  if (task.teamMode !== settings.teamMode) {
    if (!sameTeam(task.teamMode)) return { ok: false, error: `This task runs in the team "${TEAM_MODES[task.teamMode]}": switch the team mode to it first (Ensemble restarts), then start the round.` };
  }
  if (anyBusy()) return { ok: false, error: 'Wait until all panels are idle (or press STOP) before a tune round.' };
  const est = tuneEstimate(task);
  tune.state = { phase: 'budget', step: 'waiting for your OK', task: task.id };
  tuneSend();
  const lines = budgetLines(task, est);
  const ok = await askUser(leadId(), { kind: 'tune', tool: 'Tune round', input: { command: lines.slice(0, 2).join('\n'), prompt: lines.slice(2).join('\n') } });
  if (!ok.allow) { tune.state = { phase: 'idle', message: 'The tune round was not started (budget card denied).' }; tuneSend(); return { ok: false, error: 'Not started: the budget card was denied.' }; }
  if (task.teamMode !== settings.teamMode) { const r = await handlers['set-team-mode'](null, task.teamMode); if (!r.ok) { tune.state = { phase: 'idle', message: r.error }; tuneSend(); return r; } }
  const recent = listSessions(HISTORY, canResume).slice(0, 2).map((s) => { try { return toMarkdown(loadSession(HISTORY, s.id)).slice(-4000); } catch { return ''; } });
  const usageNote = JSON.stringify(handlers['usage-log'](null, 'week')).slice(0, 1500);
  const round = new TuneRound({ task, harness, engines: tuneEngines, lessonsFile: TUNE_LESSONS, refsFile: TUNE_REFS, root: DOWNLOADS, limits: tuneLimits(), context: { transcripts: recent, usageNote },
    onProgress: (s) => { tune.state = { ...s, task: task.id }; tuneSend(); } });
  tune.round = round;
  round.run().then(async (end) => {
    tune.round = null;
    tune.state = { ...end, task: task.id };
    tuneSend();
    if (harness.d.pending) {
      const p = harness.d.pending;
      const r = await askUser(leadId(), { kind: 'tune-approve', tool: 'Tune: new version', input: { command: `Use v${Math.max(...harness.d.versions.map((x) => x.v)) + 1} of the team's prompt texts? ${end.message}`, prompt: p.diff } });
      const out = r.allow ? harness.approve() : harness.reject();
      tune.state = { ...tune.state, phase: 'done', message: r.allow ? (out.ok ? `v${out.v} is in use. "Roll back" in 🧪 Tune goes back any time.` : out.error) : 'Rejected: the current version stays.' };
      if (r.allow && out.ok) for (const x of PANELS) backends[x.id].restart(rolePrompt(x));
      tuneSend();
    }
  });
  return { ok: true };
}
ipcMain.handle('tune-state', () => tuneView());
// Cards that still wait for an answer (the same list the phone shows), so a reloaded window gets them back.
ipcMain.handle('pending-cards', () => [...phone.cards.values()].filter((ev) => (ev.type === 'approval' ? pendingApprovals.has(ev.id) : pendingQuestions.has(ev.id))));
ipcMain.handle('tune-start', (_e, id) => tuneStart(String(id || '')));
ipcMain.handle('tune-stop', () => { tune.round?.stop(); return { ok: true }; });
ipcMain.handle('tune-rollback', (_e, v) => {
  if (tune.round) return { ok: false, error: 'Wait until the tune round has ended.' };
  if (anyBusy()) return { ok: false, error: 'Wait until all panels are idle (or press STOP).' };
  const r = harness.rollback(+v);
  if (r.ok) { for (const x of PANELS) backends[x.id].restart(rolePrompt(x)); tune.state = { phase: 'idle', message: `Rolled back to v${r.v}.` }; }
  tuneSend();
  return r;
});

async function stopPanels() {
  history.stopAll();
  relay.stop();
  for (const k of Object.keys(parked)) delete parked[k];
  if (BLOCKS) queue.length = 0;
  for (const [id, r] of pendingQuestions) { pendingQuestions.delete(id); r(''); }
  await Promise.all(Object.values(backends).map((b) => b.interrupt()));
}
ipcMain.handle('stop-all', async () => { tune.round?.stop(); await stopPanels(); }); // STOP also ends a tune round
ipcMain.handle('approval-reply', (_e, id, allow, note) => {
  const r = pendingApprovals.get(id);
  if (r) { pendingApprovals.delete(id); r({ allow, note }); }
});
ipcMain.handle('flow-status', () => flow.status());
// Sign-in: plain Chrome on the Flow profile with no DevTools connection (Google refuses sign-in in a controlled Chrome).
ipcMain.handle('flow-signin', async () => { try { await flow.signIn(); return await flow.open(); } catch (e) { return { ...flow.status(), error: e.message }; } });
ipcMain.handle('flow-open', async () => { try { return await flow.open(); } catch (e) { return { ...flow.status(), error: e.message }; } });
ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
ipcMain.handle('reveal', (_e, p) => shell.showItemInFolder(p)); // shows the file in Explorer, never runs it

// Windows only shows pop-ups for an app with an ID that has a Start-menu shortcut. Make one once (also handy to start Ensemble).
function ensureStartMenuShortcut() {
  if (process.platform !== 'win32') return;
  const AUMID = 'Ensemble.App';
  app.setAppUserModelId(AUMID);
  try {
    const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Ensemble.lnk');
    if (!fs.existsSync(lnk)) {
      shell.writeShortcutLink(lnk, 'create', { target: process.execPath, args: `"${ROOT}"`, cwd: ROOT, appUserModelId: AUMID, description: 'Ensemble — two Claude accounts side by side' });
    }
  } catch (e) { console.error('Start-menu shortcut not made (pop-ups may not show):', e.message); }
}

app.whenReady().then(() => {
  const selftest = process.argv.includes('--selftest');
  if (!E2E && !selftest) ensureStartMenuShortcut();
  win = new BrowserWindow({
    width: 1500, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#151615', title: 'Ensemble',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.on('focus', () => win.flashFrame(false));
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // `--live <dir>`: scripted test with the REAL accounts and the real Downloads (test/live.mjs).
  const li = process.argv.indexOf('--live');
  if (li > -1) {
    setTimeout(() => { console.log('LIVE TIMEOUT'); app.exit(2); }, 15 * 60 * 1000);
    win.webContents.once('did-finish-load', async () => {
      try {
        const { runLive } = await import(process.env.LIVE_BLOCKS ? '../test/live-blocks.mjs' : '../test/live.mjs');
        await watch.ready;
        const ok = await runLive(win, path.resolve(process.argv[li + 1] || 'live-out'), { alertLog, PRODUCTS, DOWNLOADS, backends, HISTORY, history, relay, flow, usageLog, team, PANELS });
        for (const b of Object.values(backends)) { try { b.stop(); } catch (e) { console.log('stop failed', e.message); } }
        try { flow.disconnect(); } catch {}
        history.flush(); // app.exit skips the quit events
        console.log('LIVE DONE');
        (await import('./hard-exit.mjs')).hardExitSoon(8); // app.exit + process.exit both hung once (12-14); this ends it from outside
        app.exit(ok ? 0 : 1);
      } catch (e) { console.log('LIVE ERROR', e); app.exit(3); }
    });
  }

  if (E2E) {
    setTimeout(() => { console.log('E2E TIMEOUT'); app.exit(2); }, 150000 + (+process.env.E2E_HOLD || 0));
    win.webContents.once('did-finish-load', async () => {
      try {
        const { runE2E } = await import('../test/e2e.mjs');
        await watch.ready;
        if (process.env.DUMP_PROMPTS) { // test aid (12-17): every role prompt in every team mode, to prove a refactor changed no text
          const out = {}, keepMode = settings.teamMode, keepRoles = PANELS.map((p) => p.role);
          for (const m of Object.keys(TEAM_MODES)) {
            settings.teamMode = m;
            for (const p of PANELS) for (const role of ['lead', 'helper']) {
              PANELS.forEach((x) => { x.role = x === p ? role : role === 'lead' ? 'helper' : x.id === 'max' ? 'lead' : 'helper'; });
              out[`${m}/${p.id}/${role}`] = rolePrompt(p);
            }
          }
          settings.teamMode = keepMode; PANELS.forEach((p, i) => { p.role = keepRoles[i]; });
          out.handover = buildHandoff([{ panel: 'max', kind: 'task', text: 'T' }, { panel: 'max', kind: 'assistant', text: 'A' }], { fromId: 'max', fromName: 'Claude Max', toName: 'Gemini', wasLead: true, pending: ['P'], until: 0, texts: harness.texts() });
          out.handover2 = buildHandoff([], { fromId: 'max', fromName: 'Claude Max', toName: 'Gemini', wasLead: false, pending: [], until: 0, texts: harness.texts() });
          for (const mode of ['general', 'production', 'research']) out['start/' + mode] = JSON.stringify(startMode({ mode, product: mode === 'research' ? 'general' : 'P4_Ready', text: 'X' }, { products: PRODUCTS, research: RESEARCH, texts: harness.texts() }));
          out.kickoff = kickoffLine();
          fs.writeFileSync(process.env.DUMP_PROMPTS, JSON.stringify(out, null, 1));
        }
        const ok = await runE2E(win, E2E_DIR, { directPairUrl: () => direct.door.pairing().url, backends, alertLog, askQuestion, PRODUCTS, RESEARCH, DOWNLOADS, HISTORY, history, relay, failoverLog, accountOf, panelOut, PANELS, comeBack, refreshUsage, team, stalePrompts, shareUsage, leadCheck, phoneState, phoneAct, tune: { harness, TUNE_DIR } });
        app.exit(ok ? 0 : 1);
      } catch (e) { console.log('E2E ERROR', e); app.exit(3); }
    });
  }

  // Self-test:`npm start -- --selftest <out.png>` loads the window, saves a screenshot, quits.
  const st = process.argv.indexOf('--selftest');
  if (st > -1) {
    win.webContents.on('console-message', (e) => console.log('[renderer]', e.level, e.message));
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.argv[st + 1], img.toPNG());
      console.log('SELFTEST OK');
      app.quit();
    }, +process.env.SELFTEST_MS || 9000);
  }
});

app.on('before-quit', () => { try { history.flush(); } catch (e) { console.error('history save at quit failed', e); } });
// Closing the window ends Ensemble for real (12-17): no copy may keep running without a window. The Flow Chrome window
// stays open (you may still be working in it). The watchdog ends the process if Electron hangs while quitting.
quitWhenAllClosed(app, {
  save: () => history.flush(),
  stopAll: () => { tune.round?.stop(); for (const b of Object.values(backends)) { try { b.stop(); } catch {} } try { flow.disconnect(); } catch {} try { phoneStop(); } catch {} directStop().catch(() => {}); },
  hardExit: ONE_COPY ? hardExitSoon : null,
});

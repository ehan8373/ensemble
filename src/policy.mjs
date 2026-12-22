// Tool permission policy (session 3):
//  - anything naming the login folders / credential files: refused, no card
//  - Ensemble relay tools (mcp__tandem__*): allowed
//  - read/search tools: allowed inside Downloads, blocked outside
//  - helper research shell (isHelperShell: yt-dlp, gallery-dl, ffmpeg, curl/Invoke-WebRequest, python scripts)
//    runs without a card when its saved files land in Research\ or PRODUCTS\<product>\05_competitor_ref\
//  - file write/edit: helper -> Research\ (any) + 05_competitor_ref\ (new files only) ; lead -> anywhere in Downloads, but existing files in PRODUCTS never
//    edited in place; a NEW VERSION of an existing workflow file (.md .json .ps1 .py) in PRODUCTS needs the
//    user's OK (version card) unless "Auto-approve workflow versions" is on
//  - file locks: a file one panel is writing is refused to the other panel until that panel's turn ends
//  - read-only shell inside Downloads (isReadOnlyShell): allowed, both panels
//  - lead shell that stays inside Downloads and does not delete/move/download/install (isLeadShell): allowed
//  - a new folder in PRODUCTS: refused for every panel (new products start in mode 3, where Ensemble makes the folder);
//    while a product is in mode 3 the lead may edit its CLAUDE.md, HANDOFF.md and 01_docs files in place (modes.mjs)
//  - moving / renaming inside Downloads, never touching PRODUCTS or overwriting (splitMoves, 12-22): allowed; helper: inside Research only
//  - Claude in Chrome: named, harmless clicks and typing run (chrome-guard.mjs, 12-22); send / post / buy / delete / unknown ask
//  - connected apps (mcp__claude_ai_*): reading runs (connectorRead, 12-22)
//  - other shell, other connector actions and anything else: approval card in the panel
//  - every shell command that is not read-only: PRODUCTS snapshot before, compared after (red alert in main)
import path from 'node:path';
import fs from 'node:fs';
import { isSetupDoc, newProductFolder, newProductInShell } from './modes.mjs';
import { ChromeGuard } from './chrome-guard.mjs';

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebSearch', 'WebFetch', 'TodoWrite', 'Task', 'Agent', 'Skill', 'ToolSearch']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['PowerShell', 'Bash']);

// Anything naming Ensemble's login folders or a credentials file is refused outright —
// except the linked skills/agents folders inside a profile (your own recipes, no secrets).
// Ensemble adds its own folder (.ensemble: Gemini login + history) and Gemini's login files.
export const SECRET_RE = /\.tandem|\.ensemble|(^|[^\w])\.gemini([\\/"'\s]|$)|oauth_creds|google_accounts\.json|\.credentials|[\\/]profiles[\\/]+(max|pro|gemini)\b/i;
const SHARED_IN_PROFILE = /[a-z]:[\\/]+users[\\/]+[^\\/"]+[\\/]+\.ensemble[\\/]+profiles[\\/]+(max|pro)[\\/]+(skills|agents)(?:[\\/]+(?![^"\s]*\.\.)(?![^"\s]*\.credentials)[^"\s]*)?(?=$|["\s])/gi;
export const mentionsSecret = (s) => SECRET_RE.test(String(s).replace(SHARED_IN_PROFILE, 'SHARED'));

// Your connected apps on claude.ai: actions that only READ run without a card. Judged by the action's name:
// its first word must be a reading word and no word may change, send or save something. Unclear = card.
const CONNECTOR_READ = new Set(['get', 'list', 'search', 'read', 'query', 'find', 'fetch', 'view', 'lookup', 'describe', 'guide']);
const CONNECTOR_CHANGE = /^(create|add|new|update|edit|set|write|delete|remove|trash|untrash|archive|send|reply|forward|post|publish|share|draft|upload|download|save|export|import|move|copy|rename|label|tag|mark|connect|run|execute|apply|batch|book|pay|buy|order|cancel|approve|invite|token|secret|password|key|credential)s?$/;
export function connectorRead(tool) {
  const m = /^mcp__claude_ai_.+?__([A-Za-z0-9_-]+)$/.exec(tool);
  if (!m) return false;
  const words = m[1].replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/).filter(Boolean);
  if (!CONNECTOR_READ.has(words[0])) return false;
  // "list_drafts", "get_draft", "list_labels", "list_tags", "list_saved_posts": a thing being read, not an action
  return !words.slice(1).some((w) => CONNECTOR_CHANGE.test(w) && !/^(draft|label|tag|post|order|share|key)s?$/.test(w)) && !/key|token|secret/.test(words.join(' '));
}

// The other actions of connected apps, for the three switches in Settings (user 12-22; all off = a card each time):
// 'change' = edits inside the app, 'send' = other people can see it, 'download' = a copy lands on this PC.
// null = always a card: deleting, paying, bulk jobs, sign-ins and keys, and any name that is not clear.
const APP_VERBS = {
  change: /^(create|add|new|update|edit|set|write|draft|label|unlabel|tag|untag|mark|unmark|move|copy|rename|archive|unarchive|untrash|upload|import)$/,
  send: /^(send|reply|forward|post|publish|share|invite|comment|submit)$/,
  download: /^(download|export)$/,
};
const APP_ALWAYS = /^(delete|remove|trash|purge|clear|empty|batch|bulk|run|execute|pay|payment|buy|purchase|order|book|refund|transfer|cancel|connect|approve|accept|token|secret|password|key|credential|filter|rule|webhook|forwarding)s?$/;
export function connectorKind(tool, input = {}) {
  const m = /^mcp__claude_ai_.+?__([A-Za-z0-9_-]+)$/.exec(tool);
  if (!m) return null;
  const [verb, ...rest] = m[1].replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[_-]+/).filter(Boolean);
  if (!verb || [verb, ...rest].some((x) => APP_ALWAYS.test(x))) return null;
  let raw = ''; try { raw = JSON.stringify(input) || ''; } catch { return null; }
  if (/"(TRASH|SPAM)"/i.test(raw)) return null; // a label change that throws mail away
  const kind = Object.keys(APP_VERBS).find((k) => APP_VERBS[k].test(verb));
  if (!kind) return null;
  if (rest.some((x) => /^(send|reply|forward|publish|share|sharing|invite|comment|permission|access|member|collaborator)s?$/.test(x))) return 'send';
  if (kind === 'change' && (/^(create|add|new|update|edit|write)$/.test(verb) && /^(post|message)s?$/.test(rest.at(-1) || ""))) return 'send'; // "create_post" is posting
  if (kind === 'change' && /"(attendees?|guests?|invitees?|recipients?|collaborators?|permissions?|visibility|utterance)"/i.test(raw) && !/^(create|update)_draft$/.test(m[1])) return 'send'; // invites, sharing, doc comments
  return kind;
}

// Read-only shell commands that run without a card (anything else still asks).
const SAFE_CMDS = new Set([
  'get-childitem', 'gci', 'ls', 'dir', 'get-content', 'gc', 'cat', 'type', 'test-path', 'get-item', 'gi',
  'get-itemproperty', 'gp', 'resolve-path', 'rvpa', 'split-path', 'join-path', 'get-filehash', 'get-location', 'gl', 'pwd',
  'select-object', 'select', 'where-object', 'where', '?', 'foreach-object', 'foreach', '%', 'sort-object', 'sort',
  'measure-object', 'measure', 'group-object', 'group', 'format-table', 'ft', 'format-list', 'fl', 'format-wide', 'fw',
  'out-string', 'out-null', 'out-host', 'select-string', 'sls', 'write-output', 'echo', 'write-host', 'get-date',
  'convertto-json', 'convertfrom-json', 'convertfrom-csv', 'convertto-csv', 'import-csv', 'compare-object', 'diff',
  'get-unique', 'get-member', 'gm', 'get-command', 'gcm', 'get-help', 'tree', 'findstr', 'measure-command',
  'ffprobe', 'ffprobe.exe', 'if', 'else', 'elseif', 'for', 'in', 'true', 'false', 'null', 'return', 'break', 'continue',
  'git', 'write-error', 'exit',
]);
// git: only these sub-commands count as read-only.
const GIT_READ = new Set(['status', 'log', 'diff', 'show', 'ls-files', 'rev-parse', 'blame', 'shortlog', 'describe']);
const WRITE_HINTS = /(>|\bout-file\b|\bset-|\badd-content\b|\bremove-|\bnew-item\b|\bmove-item\b|\bcopy-item\b|\brename-item\b|\bclear-|\binvoke-|\bstart-process\b|\biex\b|\bmkdir\b|\bmd\b|\brm\b|\bdel\b|\berase\b|\bcp\b|\bmv\b|\bren\b|\btee\b|\btee-object\b|\bexport-|\[io\.|\bsystem\.io\b|\.delete\(|\.write|--output\b)/i;

// Lead shell runs without a card unless it deletes, moves, renames, downloads, installs, starts other
// programs/shells, changes the system, or builds code at run time. (Those still show a card.)
const LEAD_DANGER = new RegExp('(?<![\\w-])(' + [
  'remove-item', 'rm', 'rmdir', 'rd', 'ri', 'del', 'erase', 'move-item', 'mv', 'move', 'mi', 'rename-item', 'ren', 'rni',
  'clear-content', 'clc', 'clear-item', 'cli', 'clear-recyclebin', 'robocopy', 'xcopy',
  'invoke-expression', 'iex', 'invoke-command', 'icm', 'start-process', 'saps', 'start', 'start-job', 'invoke-item', 'ii',
  'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'curl', 'wget', 'start-bitstransfer', 'bitsadmin',
  'stop-computer', 'restart-computer', 'shutdown', 'format-volume', 'diskpart', 'set-executionpolicy', 'reg', 'regedit',
  'stop-process', 'spps', 'kill', 'taskkill', 'schtasks', 'sc', 'net', 'netsh', 'runas', 'takeown', 'icacls', 'set-acl',
  'powershell', 'pwsh', 'cmd', 'wsl', 'bash', 'winget', 'choco', 'scoop', 'msiexec', 'install-module', 'install-package',
  'set-itemproperty', 'new-itemproperty', 'remove-itemproperty', 'set-service', 'new-service', 'add-type',
  'setx', 'new-psdrive', 'subst', 'mklink', 'new-alias', 'set-alias',
].join('|') + ')(?![\\w-])|\\bnpm\\s+(i|install|uninstall|ci|publish)\\b|\\bnpx\\b|\\bpip3?\\s+(install|uninstall)\\b|\\bgit\\s+(push|reset|clean|checkout|restore|rm|mv|stash|rebase|switch)\\b|-enc(odedcommand)?\\b|\\[io\\.|\\bsystem\\.io\\b|\\.delete\\(|\\.moveto\\(|::move\\(|::copy\\(|::delete\\(|\\bos\\.remove|\\bshutil\\.', 'i');

const norm = (p) => path.resolve(String(p || '')).toLowerCase();
const inside = (p, dir) => { const a = norm(p), b = norm(dir); return a === b || a.startsWith(b + path.sep); };

/** Pattern text after comparison operators is data, not a path: blank it. */
const blankPatterns = (cmd) => String(cmd || '').replace(/(-(?:not)?(?:match|like)|-c?(?:replace|split))\s+('[^']*'|"[^"]*")/gi, "$1 ''");
/** Quoted text is data, not commands — except double-quoted text with $( ), which PowerShell runs. */
const blankQuotes = (c) => c.replace(/'[^']*'|"[^"]*"/g, (s) => (s[0] === '"' && s.includes('$(') ? s : "''"));

/** Web addresses are not file paths ("https://…" must not read as drive "s:"). */
const blankUrls = (c) => c.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"]*/gi, 'URL');

/** True if the command cannot reach outside `root` by any path we can see. */
function staysInside(c, root) {
  c = blankUrls(c);
  // Relative escapes, home, environment, UNC, other drives' current folders, provider drives.
  if (/\.\.[\\/]|(^|[\s'"=(,])\.\.(?=$|[\s'";|),])|(^|[\s'"])~|\$env:|\\\\/i.test(c)) return false;
  if (/(^|[^\w])[A-Za-z]:(?=$|[\s'";|)}])/.test(c)) return false;                  // "D:" alone
  if (/(?<![\w-])(env|hklm|hkcu|hkcr|hku|cert|variable|function|alias|wsman|registry)::?/i.test(c)) return false;
  if (/(^|[\s'"(=,])[\\/](?=[\w.$])/.test(c)) return false;                          // rooted "\Windows" or "/etc"
  for (const m of c.matchAll(/[A-Za-z]:[\\/][^'"\s;|)}]*/g)) {
    const p = m[0].replace(/[\\/]+$/, '');
    if (!inside(p, root) && norm(m[0]) !== norm(root)) return false;
  }
  return true;
}

/** True if a shell command only reads, and every absolute path in it is inside `root`. */
export function isReadOnlyShell(cmd, root) {
  const c = blankPatterns(cmd);
  if (!c.trim() || !staysInside(c, root)) return false;
  if (WRITE_HINTS.test(c) || /[`&]/.test(c.replace(/&&/g, ''))) return false;
  const code = blankQuotes(c);
  // Each statement/pipeline stage must start with an allowed command (or be a value/assignment).
  for (let seg of code.split(/[;|{}()\n]|&&/)) {
    seg = seg.trim().replace(/^\$[\w:]+\s*=\s*/, '');
    if (!seg) continue;
    if (/^[$'"@\d\-.,\[+]/.test(seg)) continue; // variable, string, number, param/operator fragment
    const words = seg.split(/\s+/);
    const word = words[0].toLowerCase();
    if (!SAFE_CMDS.has(word)) return false;
    if (word === 'git') {
      // -c / --config / --exec-path can make git run other programs.
      if (words.some((w) => w === '-c' || /^--(config|exec|ext-diff|textconv|paginate)/i.test(w))) return false;
      const sub = words.slice(1).find((w) => !w.startsWith('-') && !/^[A-Za-z]:|''/.test(w));
      if (!sub || !GIT_READ.has(sub.toLowerCase())) return false;
    }
  }
  return true;
}

/** Lead only: shell that stays inside `root` and does nothing on the danger list runs without a card. */
export function isLeadShell(cmd, root) {
  const c = blankPatterns(cmd);
  if (!c.trim() || !staysInside(c, root)) return false;
  return !LEAD_DANGER.test(blankQuotes(c)) && !LEAD_DANGER_RAW.test(c);
}
// Checked on the full text (quotes included): inline code and deleting calls hidden in strings.
const LEAD_DANGER_RAW = /\b(python3?|py|node|ruby|perl)(\.exe)?\s+(-c|-e|--eval|-p)\b|\bshutil\.|\bos\.(remove|unlink|rmdir|rename|replace|system)|\brmtree\b|\bunlink(sync)?\(|\.delete\(|\bsubprocess\b|-enc(odedcommand)?\b/i;

// --- Moves and renames ---
const MOVE_CMDS = new Set(['move-item', 'mv', 'mi', 'move', 'rename-item', 'ren', 'rni']);
/** The command cut into statements, quotes respected: [{ sep (the character before it), text }]. null = too unusual to judge. */
function statements(cmd) {
  if (/[`]|@['"]|<#/.test(cmd)) return null;
  const out = []; let sep = '', text = '', q = '';
  for (const ch of cmd) {
    if (q) { text += ch; if (ch === q) q = ''; continue; }
    if (ch === '"' || ch === "'") { q = ch; text += ch; continue; }
    if (/[;|{}()\n&]/.test(ch)) { out.push({ sep, text }); sep = ch; text = ''; continue; }
    text += ch;
  }
  if (q) return null;
  out.push({ sep, text });
  return out;
}
/**
 * Takes the harmless moves / renames out of a command. Returns the rest of it (checked like any other command), or null
 * if there is no move or one of them needs a card. Harmless = full, literal paths (or a variable set once to one), source
 * and target inside `root`, nothing in PRODUCTS and no folder that holds it, no wildcard, no pipe, no -Force (so an
 * existing file is never overwritten).
 */
export function splitMoves(cmd, root, products) {
  const list = statements(String(cmd || ''));
  if (!list || /\b(set-variable|sv|new-variable)\b|-(outvariable|ov|pipelinevariable|pv)\b/i.test(cmd)) return null;
  const bare = (t) => t.replace(/^(["'])(.*)\1$/, '$2');
  const value = (tok) => {
    const v = /^"?\$(\w+)"?$/.exec(tok);
    if (!v) return /[$*?[\]]/.test(tok) ? null : bare(tok);
    const sets = [...cmd.matchAll(new RegExp('\\$' + v[1] + '\\s*(?:[-+*/%]?=|\\+\\+|--|in\\b)', 'gi'))];
    const lit = new RegExp('\\$' + v[1] + '\\s*=\\s*("[^"$]*"|\'[^\']*\')\\s*(?=[;\\n]|$)', 'i').exec(cmd);
    return sets.length === 1 && lit && !/[*?[\]]/.test(lit[1]) ? bare(lit[1]) : null;
  };
  const okPath = (p) => !!p && /^[A-Za-z]:[\\/]/.test(p) && !/[\\/]\.\.([\\/]|$)/.test(p) && inside(p, root) && norm(p) !== norm(root) && !inside(p, products) && !inside(products, p);
  let moves = 0;
  const rest = [];
  for (const s of list) {
    const toks = s.text.match(/"[^"]*"|'[^']*'|[^\s"']+/g) || [];
    if (!MOVE_CMDS.has((toks[0] || '').toLowerCase())) { rest.push(s.sep + s.text); continue; }
    if (s.sep === '|' || s.sep === '&' || s.sep === '(') return null;
    const rename = /^(ren|rni|rename-item)$/i.test(toks[0]);
    let src = null, dst = null;
    for (let i = 1; i < toks.length; i++) {
      const o = toks[i].toLowerCase();
      if (o === '-path' || o === '-literalpath') { if (src) return null; src = toks[++i]; }
      else if (o === (rename ? '-newname' : '-destination')) { if (dst) return null; dst = toks[++i]; }
      else if (o === '-erroraction') i++;
      else if (['-verbose', '-passthru', '-confirm:$false'].includes(o)) continue;
      else if (o.startsWith('-')) return null; // -Force and anything else
      else if (!src) src = toks[i]; else if (!dst) dst = toks[i]; else return null;
    }
    src = src && value(src); dst = dst && value(dst);
    if (!okPath(src)) return null;
    if (rename ? !dst || /[\\/:;|]/.test(dst) || !okPath(path.join(path.dirname(src), dst)) : !okPath(dst)) return null;
    moves++; rest.push(s.sep);
  }
  return moves ? rest.join('') : null;
}

// --- Helper research work: download + media + research scripts, saving only into its write area ---
const HELPER_CMDS = new Set([
  'yt-dlp', 'yt-dlp.exe', 'gallery-dl', 'gallery-dl.exe', 'ffmpeg', 'ffmpeg.exe', 'ffprobe', 'ffprobe.exe',
  'curl', 'curl.exe', 'invoke-webrequest', 'iwr', 'python', 'python.exe', 'python3', 'py',
  'cd', 'set-location', 'sl', 'push-location', 'pop-location', 'new-item', 'ni', 'mkdir', 'md', 'start-sleep',
]);
/** Folders the helper may create NEW files in: Research\ and every PRODUCTS\<product>\05_competitor_ref\. */
export function helperWriteOK(abs, downloads, research) {
  if (inside(abs, research)) return true;
  const rel = path.relative(path.join(downloads, 'PRODUCTS'), abs).toLowerCase().split(path.sep);
  return rel.length >= 3 && rel[0] !== '..' && rel[1] === '05_competitor_ref';
}

/** Helper only: research shell (yt-dlp, ffmpeg, curl, python scripts…) whose saved files land in its write area. */
export function isHelperShell(cmd, downloads, research) {
  const c = blankUrls(blankPatterns(cmd));
  if (!c.trim() || !staysInside(c, downloads) || LEAD_DANGER_RAW.test(c)) return false;
  if (/[`]/.test(c) || />/.test(blankQuotes(c))) return false;                       // no redirection into files
  const code = blankQuotes(c);
  // Downloads are the point here: take curl / Invoke-WebRequest off the danger list, keep everything else.
  if (LEAD_DANGER.test(code.replace(/(?<![\w-])(curl|curl\.exe|invoke-webrequest|iwr)(?![\w-])/gi, ''))) return false;
  // yt-dlp/gallery-dl options that run other programs, read configs or overwrite files.
  if (/--(exec|config-location|batch-file|force-overwrites|netrc|cookies-from-browser|plugin-dirs|downloader)\b|(^|\s)-a\s/i.test(c)) return false;
  for (let seg of code.split(/[;|{}()\n]|&&/)) {
    seg = seg.trim().replace(/^\$[\w:]+\s*=\s*/, '');
    if (!seg || /^[$'"@\d\-.,\[+]/.test(seg)) continue;
    const w = seg.split(/\s+/)[0].toLowerCase();
    if (!SAFE_CMDS.has(w) && !HELPER_CMDS.has(w)) return false;
    if (w === 'git') return false;
    if (/^(python|python\.exe|python3|py)$/.test(w) && !/\.py\b/i.test(c)) return false; // scripts only, no REPL
  }
  // ffmpeg -y overwrites: only if every path it names is in the write area.
  const paths = [...c.matchAll(/[A-Za-z]:[\\/][^'"\s;|)}]*/g)].map((m) => m[0]);
  const writable = (p) => helperWriteOK(path.resolve(p), downloads, research);
  if (/(^|\s)-y(\s|$)/.test(c) && /ffmpeg/i.test(c) && !paths.every(writable)) return false;
  // Downloaders must name where they save (absolute, in the write area); ffmpeg's output is its last path.
  if (/(?<![\w-])(yt-dlp|gallery-dl|curl|invoke-webrequest|iwr)(\.exe)?(?![\w-])/i.test(code)) {
    const outs = [...c.matchAll(/(?:^|\s)(?:-o|--output|-P|--paths|-OutFile|-D|--directory|--destination)\s+(?:"([^"]+)"|'([^']+)'|(\S+))/gi)].map((m) => m[1] || m[2] || m[3]);
    if (!outs.length || !outs.every((p) => /^[A-Za-z]:[\\/]/.test(p) && writable(p))) return false;
  }
  if (/(?<![\w-])ffmpeg(\.exe)?(?![\w-])/i.test(code) && !(paths.length && writable(paths[paths.length - 1]))) return false;
  // Explicit output targets must be in the write area.
  const outRe = /(?:^|\s)(?:-o|--output|-P|--paths|-OutFile|--output-dir|-D|--directory|-Path)\s+(?:"([^"]+)"|'([^']+)'|(\S+))/gi;
  for (const m of c.matchAll(outRe)) {
    const p = m[1] || m[2] || m[3];
    if (/^[A-Za-z]:[\\/]/.test(p) && !writable(p)) {
      // -Path is also a read argument (Get-ChildItem -Path): only check it for New-Item.
      if (/^-path$/i.test(m[0].trim().split(/\s+/)[0]) && !/new-item|\bni\b|mkdir|\bmd\b/i.test(c)) continue;
      return false;
    }
  }
  return true;
}

/**
 * @param {object} o
 * @param {{id:string, role:string}} o.panel
 * @param {string} o.downloads
 * @param {string} o.research
 * @param {(panelId:string, req:object)=>Promise<{allow:boolean, note?:string}>} o.askUser   approval card
 * @param {import('./locks.mjs').FileLocks} [o.locks]
 * @param {{previousVersion:(abs:string)=>string|null, before:(key:string)=>Promise<void>}} [o.watch]  PRODUCTS guard
 * @param {()=>boolean} [o.autoApprove]     "Auto-approve workflow versions" switch
 * @param {(v:{panel:string, path:string, prev:string, auto:boolean})=>void} [o.onVersion]
 * @param {(e:{panel:string, path:string, owner:string})=>void} [o.onLockBlocked]
 */
export function makePolicy({ panel, downloads, research, askUser, locks, watch, autoApprove = () => false, appAllow = () => false, onVersion = () => {}, onLockBlocked = () => {} }) {
  const products = path.join(downloads, 'PRODUCTS');
  const noNewProduct = (name) => `"${name}" is not an existing product. New products only start in mode 3 · New product, where Ensemble makes the folder from the latest base workflow. Do not make it another way: tell the user to start it there.`;
  let shellSeq = 0;
  const chrome = new ChromeGuard();
  const allow = (input) => ({ behavior: 'allow', updatedInput: input });
  const deny = (message) => ({ behavior: 'deny', message });

  const check = async (tool, input, opts = {}) => {
    input = input || {};
    // Login tokens: never, by any tool, and no approval card (a click must not be able to expose them).
    if (mentionsSecret(JSON.stringify(input).replace(/\\\\/g, '\\'))) return deny('Ensemble login folders and credential files are off limits.');

    // Ensemble's own relay tools (send_to_partner, ask_user) are always allowed.
    if (tool.startsWith('mcp__tandem__')) return allow(input);

    // Browser (Claude in Chrome): reading, and clicks / typing on named harmless elements, run freely.
    if (chrome.free(tool, input)) return allow(input);

    // Connected apps: reading only.
    if (connectorRead(tool)) return allow(input);

    const target = input.file_path || input.notebook_path || input.path;

    if (READ_TOOLS.has(tool)) {
      // Reading your linked skills/agents (inside a profile) is fine; nothing else outside Downloads.
      const shared = target && !/\.\./.test(target) && /[\\/]\.ensemble[\\/]+profiles[\\/]+(max|pro)[\\/]+(skills|agents)([\\/]|$)/i.test(path.resolve(target)) && !/\.credentials/i.test(target);
      if (target && !shared && !inside(target, downloads)) return deny(`Reading outside ${downloads} is not allowed in Ensemble.`);
      return allow(input);
    }

    if (WRITE_TOOLS.has(tool)) {
      if (!target) return deny('No file path given.');
      const abs = path.resolve(target);
      const fresh = inside(abs, products) && newProductFolder(abs, products);
      if (fresh) return deny(noNewProduct(fresh));
      const setupDoc = panel.role === 'lead' && isSetupDoc(abs, products);
      if (panel.role === 'helper') {
        if (!helperWriteOK(abs, downloads, research)) return deny(`Helper may only write inside ${research} or a product's 05_competitor_ref folder.`);
        if (!inside(abs, research) && fs.existsSync(abs)) return deny(`"${abs}" already exists. The helper only adds new files in 05_competitor_ref; never overwrite.`);
      } else {
        if (!inside(abs, downloads)) return deny(`Writes outside ${downloads} are not allowed.`);
        if (inside(abs, products) && fs.existsSync(abs) && !setupDoc) {
          return deny(`"${abs}" already exists. Never edit pipeline files in place: save the change as a new version file (next version number) instead.`);
        }
      }
      // File lock: the partner is writing this file during its current turn.
      const holder = locks?.holder(abs);
      if (holder && holder !== panel.id) {
        onLockBlocked({ panel: panel.id, path: abs, owner: holder });
        return deny(`Your partner is writing "${abs}" right now. Do not write it at the same time: wait for their message, or pick another file.`);
      }
      // New version of an existing workflow file in PRODUCTS: user's OK, unless auto-approve is on.
      const prev = panel.role === 'lead' && inside(abs, products) && !setupDoc ? watch?.previousVersion(abs) : null;
      if (prev) {
        const auto = autoApprove();
        if (!auto) {
          const r = await askUser(panel.id, { kind: 'version', tool, input, path: abs, prev: path.join(products, prev) });
          if (!r.allow) return deny(r.note ? `User did not approve this new version: ${r.note}` : 'User did not approve this new version.');
        }
        const again = locks?.holder(abs);
        if (again && again !== panel.id) return deny(`Your partner started writing "${abs}" meanwhile. Wait for their message.`);
        onVersion({ panel: panel.id, path: abs, prev: path.join(products, prev), auto });
      }
      locks?.acquire(abs, panel.id);
      return allow(input);
    }

    if (SHELL_TOOLS.has(tool)) {
      const cmd = input.command;
      if (isReadOnlyShell(cmd, downloads)) return allow(input);
      const fresh = newProductInShell(cmd, products);
      if (fresh) return deny(noNewProduct(fresh));
      const key = opts.toolUseID || `${panel.id}-shell-${++shellSeq}`;
      const rest = splitMoves(cmd, panel.role === 'lead' ? downloads : research, products); // moves / renames taken out, or null
      const free = panel.role === 'lead' ? isLeadShell(cmd, downloads) || (rest != null && (!rest.trim() || isLeadShell(rest, downloads)))
        : isHelperShell(cmd, downloads, research) || (rest != null && (!rest.trim() || isReadOnlyShell(rest, downloads)));
      if (!free) {
        const r = await askUser(panel.id, { tool, input });
        if (!r.allow) return deny(r.note ? `User denied: ${r.note}` : 'User denied this action.');
      }
      await watch?.before(key); // PRODUCTS snapshot; compared when the command's result comes back
      return allow(input);
    }

    // Connected apps: a kind of action the user switched to "without asking" (Settings > Connected apps).
    const kind = connectorKind(tool, input);
    if (kind && appAllow(kind) === true) return allow(input);

    // Other connector actions and anything unknown: ask the user.
    const r = await askUser(panel.id, { tool, input });
    return r.allow ? allow(input) : deny(r.note ? `User denied: ${r.note}` : 'User denied this action.');
  };
  check.sawResult = (tool, input, texts) => chrome.saw(tool, input, texts); // page listings: which reference is which button
  return check;
}

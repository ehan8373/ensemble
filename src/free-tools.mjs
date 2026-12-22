// The tools a panel's model can call (OpenAI "function" tools). Every call is checked by the policy first
// (policy.mjs: workspace-only reads, helper write area, protected PRODUCTS files, file locks, shell rules, cards).
// Each tool maps to the policy's tool names: read_file -> Read, write_file -> Write, run_shell -> PowerShell/Bash, ...
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MAX_OUT = 20000;
const cap = (s, n = MAX_OUT) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters cut)` : s; };
const fn = (name, description, properties, required = Object.keys(properties)) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });

export const TOOL_DEFS = [
  fn('read_file', 'Read a text file. Absolute path inside the workspace. Returns numbered lines.', { path: str('Absolute file path'), offset: num('First line (1 = start), optional'), limit: num('How many lines, optional (default 400)') }, ['path']),
  fn('list_dir', 'List a folder (files and subfolders, with sizes).', { path: str('Absolute folder path') }),
  fn('find_files', 'Find files by name pattern under a folder (e.g. "*.md", "report*").', { path: str('Absolute folder to search'), pattern: str('Name pattern with * and ?') }),
  fn('search_text', 'Search file contents for a text or regular expression under a folder. Returns file:line: text.', { path: str('Absolute folder or file'), pattern: str('Text or regular expression (case-insensitive)') }),
  fn('write_file', 'Create or overwrite a text file (absolute path). Creates missing folders.', { path: str('Absolute file path'), content: str('The whole file content') }),
  fn('edit_file', 'Replace one exact piece of text in a file (must occur exactly once).', { path: str('Absolute file path'), old_text: str('Exact text to replace'), new_text: str('Replacement text') }),
  fn('run_shell', 'Run a shell command in the workspace (PowerShell on Windows, sh elsewhere). Read-only commands run at once; others may need the user\'s OK.', { command: str('The command') }),
  fn('web_fetch', 'Fetch a web page (http/https) and return its text.', { url: str('Full URL') }),
  fn('web_search', 'Search the web (DuckDuckGo) and return the top results with links.', { query: str('What to search for') }),
];

/** policy tool name + input for each tool call */
export function policyView(name, a, isWin = process.platform === 'win32') {
  switch (name) {
    case 'read_file': return ['Read', { file_path: a.path }];
    case 'list_dir': return ['Glob', { path: a.path, pattern: '*' }];
    case 'find_files': return ['Glob', { path: a.path, pattern: a.pattern }];
    case 'search_text': return ['Grep', { path: a.path, pattern: a.pattern }];
    case 'write_file': return ['Write', { file_path: a.path, content: a.content }];
    case 'edit_file': return ['Edit', { file_path: a.path, old_string: a.old_text, new_string: a.new_text }];
    case 'run_shell': return [isWin ? 'PowerShell' : 'Bash', { command: a.command }];
    case 'web_fetch': return ['WebFetch', { url: a.url }];
    case 'web_search': return ['WebSearch', { query: a.query }];
    default: return [name, a];
  }
}

const globRe = (p) => new RegExp('^' + String(p || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
function* walk(dir, depth = 0) {
  if (depth > 8) return;
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of items) {
    if (d.name === 'node_modules' || d.name === '.git') continue;
    const f = path.join(dir, d.name);
    if (d.isDirectory()) yield* walk(f, depth + 1); else yield f;
  }
}

function htmlToText(h) {
  return String(h).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

function runShell(command, cwd, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const child = win
      ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd, windowsHide: true })
      : spawn('/bin/sh', ['-c', command], { cwd });
    let out = '';
    const add = (d) => { out += d; if (out.length > MAX_OUT * 2) out = out.slice(-MAX_OUT * 2); };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const t = setTimeout(() => { try { child.kill(); } catch {} add('\n(stopped: took longer than ' + timeoutMs / 1000 + ' s)'); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(t); resolve(`${cap(out.trim()) || '(no output)'}${code ? `\n(exit code ${code})` : ''}`); });
    child.on('error', (e) => { clearTimeout(t); resolve('Could not run: ' + e.message); });
  });
}

/** Run one tool (after the policy allowed it). Returns the text the model sees. */
export async function runTool(name, a, { cwd, fetchImpl = fetch } = {}) {
  switch (name) {
    case 'read_file': {
      const lines = fs.readFileSync(a.path, 'utf8').split(/\r?\n/);
      const from = Math.max(1, +a.offset || 1), n = Math.min(2000, +a.limit || 400);
      const part = lines.slice(from - 1, from - 1 + n).map((l, i) => `${from + i}\t${l}`).join('\n');
      return cap(part + (from - 1 + n < lines.length ? `\n… (${lines.length} lines in all; read on with offset ${from + n})` : ''));
    }
    case 'list_dir': {
      const items = fs.readdirSync(a.path, { withFileTypes: true }).slice(0, 500);
      return items.map((d) => d.isDirectory() ? `[dir]  ${d.name}` : `${String(fs.statSync(path.join(a.path, d.name)).size).padStart(10)}  ${d.name}`).join('\n') || '(empty folder)';
    }
    case 'find_files': {
      const re = globRe(a.pattern), out = [];
      for (const f of walk(a.path)) { if (re.test(path.basename(f))) out.push(f); if (out.length >= 300) break; }
      return out.join('\n') || 'No files found.';
    }
    case 'search_text': {
      let re; try { re = new RegExp(a.pattern, 'i'); } catch { re = new RegExp(String(a.pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
      const out = [];
      const files = fs.statSync(a.path).isDirectory() ? walk(a.path) : [a.path];
      for (const f of files) {
        let st; try { st = fs.statSync(f); } catch { continue; }
        if (st.size > 2e6) continue;
        let text; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
        if (text.includes('\u0000')) continue;
        text.split(/\r?\n/).forEach((l, i) => { if (out.length < 200 && re.test(l)) out.push(`${f}:${i + 1}: ${l.slice(0, 300)}`); });
        if (out.length >= 200) break;
      }
      return out.join('\n') || 'No matches.';
    }
    case 'write_file':
      fs.mkdirSync(path.dirname(a.path), { recursive: true });
      fs.writeFileSync(a.path, String(a.content ?? ''), 'utf8');
      return `Wrote ${a.path} (${Buffer.byteLength(String(a.content ?? ''))} bytes).`;
    case 'edit_file': {
      const t = fs.readFileSync(a.path, 'utf8');
      const n = t.split(String(a.old_text)).length - 1;
      if (n !== 1) return `Not changed: the text occurs ${n} times (must be exactly once).`;
      fs.writeFileSync(a.path, t.replace(String(a.old_text), () => String(a.new_text ?? '')), 'utf8');
      return `Edited ${a.path}.`;
    }
    case 'run_shell': return runShell(String(a.command || ''), cwd);
    case 'web_fetch': {
      if (!/^https?:\/\//i.test(String(a.url))) return 'Only http and https addresses.';
      const r = await fetchImpl(a.url, { headers: { 'user-agent': 'Mozilla/5.0 (Ensemble)' }, signal: AbortSignal.timeout(30000) });
      const body = await r.text();
      return cap(`HTTP ${r.status}\n` + (/html/i.test(r.headers.get('content-type') || '') ? htmlToText(body) : body));
    }
    case 'web_search': {
      const r = await fetchImpl('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(String(a.query || '')), { headers: { 'user-agent': 'Mozilla/5.0 (Ensemble)' }, signal: AbortSignal.timeout(30000) });
      const h = await r.text();
      const res = [...h.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g)].slice(0, 8).map((m, i) => {
        let url = m[1]; const u = /uddg=([^&]+)/.exec(url); if (u) url = decodeURIComponent(u[1]);
        return `${i + 1}. ${htmlToText(m[2])}\n   ${url}\n   ${htmlToText(m[3] || '')}`;
      });
      return res.join('\n') || 'No results (the search page may have refused the request; try web_fetch on a known site).';
    }
    default: throw new Error('Unknown tool ' + name);
  }
}

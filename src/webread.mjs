// web_read (12-15): read a PUBLIC web page as clean text through Obscura (tools\obscura, plain build: no stealth,
// no screenshots). Cuts usage: a page comes back as a few KB of main text instead of a screenshot or 150 KB of
// menus. The full cleaned page is saved under Downloads\Research\_web so the AI can search it instead of reading it.
// Not for signed-in sites (Instagram, Facebook, TikTok, Google sign-in, Flow): those stay in the user's Chrome.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SIGNED_IN = /(^|\.)(instagram\.com|facebook\.com|fb\.com|tiktok\.com|threads\.net|accounts\.google\.com|labs\.google|flow\.google\.com|x\.com|twitter\.com)$/i;
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1\]?$|0\.)/i;

/** Markdown from Obscura -> readable text: no link targets, no menus, no blank runs. */
export function cleanPage(md) {
  let lines = String(md || '').replace(/\r/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')                 // images
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1') // [text](url) -> text
    .split('\n').map((l) => l.replace(/[ \t ]+/g, ' ').trim());
  // menus: runs of 3+ short list items (nav bars, footers, sidebars)
  const shortItem = (l) => /^([-*+]|\d+\.)\s/.test(l) && l.length < 45;
  const keep = lines.map(() => true);
  for (let i = 0; i < lines.length; ) {
    if (!shortItem(lines[i]) && lines[i] !== '') { i++; continue; }
    let j = i, items = 0;
    while (j < lines.length && (shortItem(lines[j]) || lines[j] === '')) { if (lines[j]) items++; j++; }
    if (items >= 3) for (let k = i; k < j; k++) keep[k] = false;
    i = Math.max(j, i + 1);
  }
  lines = lines.filter((l, i) => keep[i] && !/^(skip to|jump to) (main )?content$/i.test(l) && !/^(move to sidebar|hide|show|toggle .*)$/i.test(l));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Only the paragraphs that mention one of the words (plus the line before, for context). */
export function findIn(text, find, max) {
  const words = String(find).toLowerCase().split(/[,;|]/).map((w) => w.trim()).filter(Boolean);
  if (!words.length) return '';
  const paras = text.split(/\n\n+/);
  const out = [];
  let size = 0;
  paras.forEach((p, i) => {
    if (size >= max || !words.some((w) => p.toLowerCase().includes(w))) return;
    const prev = paras[i - 1] || '';
    const piece = (/^#{1,6} /.test(prev) && prev.length < 200 ? prev + '\n' : '') + p; // its heading, for context
    out.push(piece); size += piece.length;
  });
  return out.join('\n\n…\n\n').slice(0, max);
}

export function checkUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return 'Not a web address. Give a full https:// link.'; }
  if (!/^https?:$/.test(u.protocol)) return 'Only http(s) pages.';
  if (PRIVATE_HOST.test(u.hostname)) return 'Only public internet pages (not this PC or the home network).';
  if (SIGNED_IN.test(u.hostname)) return `${u.hostname} needs the user's sign-in: use Claude in Chrome for it (the user's own Chrome), not web_read.`;
  return '';
}

const run = (exe, args, ms) => new Promise((resolve) => {
  execFile(exe, args, { timeout: ms, maxBuffer: 32 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
    (err, stdout, stderr) => resolve({ err, stdout: stdout || '', stderr: stderr || '' }));
});

/**
 * @param o.exe      obscura.exe path
 * @param o.saveDir  folder for full pages (Downloads\Research\_web)
 * @param o.runner   tests: (args) => {stdout, stderr, err}
 */
const PAGE_JS = fs.readFileSync(new URL('./webread-page.js', import.meta.url), 'utf8');

/** Main text + product facts from the page script's JSON (see webread-page.js). */
export function formatPage(json) {
  const p = JSON.parse(json);
  const prod = (p.product || []).filter((x) => x.name || x.prices?.length).slice(0, 3).map((x) => [
    "PRODUCT (from the shop's own data):",
    x.name && `name: ${x.name}`,
    x.brand && `brand: ${x.brand}`,
    x.prices?.length && `price: ${x.prices.join(', ')}`,
    x.availability?.length && `availability: ${x.availability.join(', ')}`,
    x.rating && `rating: ${x.rating}`,
    x.description && `description: ${x.description}`,
  ].filter(Boolean).join('\n')).join('\n\n');
  const text = String(p.text || '').replace(/^#{1,6}\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return [p.title ? `Title: ${p.title}` : '', prod, text].filter(Boolean).join('\n\n');
}

export function webReadTools({ exe, saveDir, runner } = {}) {
  const fetchPage = (url, dump) => (runner ? runner(['fetch', url, '--dump', dump]) : run(exe, ['fetch', url, '--dump', dump, '--timeout', '40'], 60000));
  const evalPage = (url) => (runner ? runner(['fetch', url, '--eval', 'PAGE_JS']) : run(exe, ['fetch', url, '--eval', PAGE_JS, '--quiet', '--timeout', '40'], 60000));
  return [{
    name: 'web_read',
    description: 'Read a PUBLIC web page as plain text (fast, cheap: no screenshot). Use it for research: competitor stores, product listings, articles, docs, prices. '
      + 'Returns the main text (default up to 6000 characters). find = words to look for (comma-separated): returns only the parts that mention them. '
      + 'links = true: the page\'s links instead. The whole page is also saved to a file you can Grep. Not for sites that need sign-in (Instagram, Facebook, TikTok, Flow): use Chrome for those.',
    inputSchema: { type: 'object', properties: {
      url: { type: 'string', description: 'Full https:// address' },
      find: { type: 'string', description: 'Optional: words to look for, comma-separated (e.g. "price, shipping, reviews")' },
      max: { type: 'number', description: 'Optional: most characters to return (default 6000, at most 20000)' },
      links: { type: 'boolean', description: 'Optional: true = list the page\'s links instead of its text' },
    }, required: ['url'] },
    call: async (a = {}) => {
      const bad = checkUrl(a.url);
      if (bad) return `web_read: ${bad}`;
      if (!runner && !fs.existsSync(exe)) return 'web_read: Obscura is not installed (Ensemble\\tools\\obscura\\obscura.exe).';
      const max = Math.min(20000, Math.max(500, +a.max || 6000));
      let r, text = '';
      if (!a.links) { // main content via the page script; plain markdown + cleanPage if that fails
        r = await evalPage(a.url);
        try { text = formatPage(r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() || ''); } catch { text = ''; }
      }
      if (!text) r = await fetchPage(a.url, a.links ? 'links' : 'markdown');
      if (r.err && !r.stdout.trim()) {
        const why = (r.stderr.match(/Error: (.*)/) || [])[1] || r.err.message || 'failed';
        return `web_read: could not open ${a.url}: ${why.slice(0, 300)}`;
      }
      if (a.links) {
        const links = [...new Set(r.stdout.split('\n').map((l) => l.trim()).filter((l) => /^https?:\/\//.test(l) || /\shttps?:\/\//.test(l)))];
        return `${links.length} links on ${a.url}:\n` + links.join('\n').slice(0, max);
      }
      if (!text) text = cleanPage(r.stdout);
      let file = '';
      try {
        fs.mkdirSync(saveDir, { recursive: true });
        const host = new URL(a.url).hostname.replace(/^www\./, '').replace(/[^a-z0-9.-]/gi, '_');
        file = path.join(saveDir, `${host}-${crypto.createHash('sha1').update(a.url).digest('hex').slice(0, 8)}.md`);
        fs.writeFileSync(file, `# ${a.url}\n\n${text}\n`);
      } catch { file = ''; }
      const head = `Page: ${a.url} (${text.length.toLocaleString()} characters of text${file ? `; full text saved: ${file}` : ''})`;
      if (a.find) {
        const hits = findIn(text, a.find, max);
        return `${head}\nParts mentioning "${a.find}":\n\n${hits || '(none found — try other words, or Grep the saved file)'}`;
      }
      return `${head}\n\n${text.slice(0, max)}${text.length > max ? `\n\n[… ${(text.length - max).toLocaleString()} more characters: use find = "…" or Grep the saved file]` : ''}`;
    },
  }];
}

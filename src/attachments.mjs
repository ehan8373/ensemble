// Attachments: files the user attaches to a task or a message, from the window or the phone.
// Ensemble itself (never a panel) saves each one into <Downloads>\_attachments\<YYYY-MM-DD>\ and the message gets a
// short note with the paths. Rules:
//  - the name is cleaned (no folders, no Windows-reserved characters or names), and a clash never overwrites: "name (2).ext"
//  - a file that would land outside that folder is refused, so are programs and scripts (a zip may hold anything)
//  - size cap: 25 MB a file, 100 MB a message
//  - nothing goes into PRODUCTS: the lead copies a file there under the normal file rules if the user wants that
import fs from 'node:fs';
import path from 'node:path';

export const MAX_FILE = 25 * 1024 * 1024;
export const MAX_MESSAGE = 100 * 1024 * 1024;
export const MAX_FILES = 20;
// Programs, scripts and shortcuts: refused (a .zip is allowed, whatever is inside).
export const BLOCKED = new Set(('exe com bat cmd ps1 psm1 psd1 ps1xml vbs vbe js jse mjs cjs wsf wsh wsc msi msp mst msc lnk url scr pif cpl dll sys drv ocx '
  + 'reg hta jar appx appxbundle msix msixbundle application gadget inf sct chm iso img vhd vhdx sh').split(' '));
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'heif']);
const TEXT = new Set(['txt', 'md', 'csv', 'json', 'tsv', 'log', 'yaml', 'yml', 'xml', 'html', 'htm', 'srt', 'vtt']);
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

export const extOf = (name) => (/\.([^.\\/]+)$/.exec(String(name || '')) || [])[1]?.toLowerCase() || '';
export function kindOf(name) {
  const e = extOf(name);
  return IMAGE.has(e) ? 'image' : e === 'pdf' ? 'pdf' : TEXT.has(e) ? 'text' : ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'].includes(e) ? 'video'
    : ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'].includes(e) ? 'audio' : e === 'zip' ? 'zip' : 'file';
}
export const sizeText = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');

/** A safe file name: last path part only, no reserved characters, no trailing dots/spaces, not a device name, ≤ 120 chars. */
export function cleanName(raw) {
  let n = String(raw ?? '').split(/[\\/]/).pop().normalize('NFC');
  n = n.replace(/[\x00-\x1f<>:"|?*‪-‮⁦-⁩]/g, '_').replace(/\s+/g, ' ').trim().replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!n) n = 'file';
  let base = n.replace(/\.[^.]*$/, ''), ext = extOf(n);
  if (!base) { base = ext || 'file'; ext = ''; }
  if (RESERVED.test(base)) base = '_' + base;
  base = base.slice(0, 110 - ext.length);
  return ext ? `${base}.${ext}` : base;
}

const day = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const inside = (root, p) => { const r = path.relative(path.resolve(root), path.resolve(p)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

/** Is this name allowed at all? (programs and scripts are not) */
export function refusedType(name) {
  // the last extension after cleaning counts ("evil.exe. " is "evil.exe"), so "photo.exe.jpg" is fine but "photo.jpg.exe" is not
  return BLOCKED.has(extOf(cleanName(name))) ? `"${cleanName(name)}" is a program or script, so it was not attached. Put it in a .zip if you really need to send it.` : '';
}

/**
 * Save one attachment. root = <Downloads>\_attachments. Returns { ok, path, name, size, kind } or { ok: false, error }.
 * Never overwrites: a clash becomes "name (2).ext", "name (3).ext" …
 */
export function saveAttachment(root, rawName, data, { now = new Date() } = {}) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  const name = cleanName(rawName);
  const bad = refusedType(name) || refusedType(rawName);
  if (bad) return { ok: false, error: bad };
  if (buf.length > MAX_FILE) return { ok: false, error: `"${name}" is ${sizeText(buf.length)}: the limit is ${sizeText(MAX_FILE)} a file.` };
  const dir = path.join(root, day(now));
  const base = name.replace(/\.[^.]*$/, ''), ext = name.slice(base.length);
  let f = path.join(dir, name);
  if (!inside(root, f)) return { ok: false, error: 'That name would land outside the attachments folder.' };
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 2; ; i++) {
    try { fs.writeFileSync(f, buf, { flag: 'wx' }); break; } // wx = fail if it exists: never overwrite
    catch (e) { if (e.code !== 'EEXIST' || i > 9999) throw e; f = path.join(dir, `${base} (${i})${ext}`); }
  }
  return { ok: true, path: f, name: path.basename(f), size: buf.length, kind: kindOf(f) };
}

/**
 * Check a list of attachments sent with a task or a message: only files that Ensemble saved (inside root), that exist,
 * at most MAX_FILES and MAX_MESSAGE in all. Returns { ok, files: [{ path, name, size, kind }] } or { ok: false, error }.
 */
export function checkAttachments(root, list) {
  if (list == null) return { ok: true, files: [] };
  if (!Array.isArray(list)) return { ok: false, error: 'bad attachments' };
  if (list.length > MAX_FILES) return { ok: false, error: `At most ${MAX_FILES} files in one message.` };
  const files = [];
  let total = 0;
  for (const x of list) {
    const p = typeof x === 'string' ? x : x?.path;
    if (typeof p !== 'string' || !inside(root, p)) return { ok: false, error: 'An attachment is not in the attachments folder.' };
    let st; try { st = fs.statSync(p); } catch { return { ok: false, error: `Attachment not found: ${path.basename(p)}` }; }
    if (!st.isFile() || refusedType(p)) return { ok: false, error: `Not allowed: ${path.basename(p)}` };
    total += st.size;
    files.push({ path: path.resolve(p), name: path.basename(p), size: st.size, kind: kindOf(p) });
  }
  if (total > MAX_MESSAGE) return { ok: false, error: `The files are ${sizeText(total)} together: the limit is ${sizeText(MAX_MESSAGE)} a message.` };
  return { ok: true, files };
}

/** The note added to the message the panel gets. */
export function attachmentNote(files, { free = false } = {}) {
  if (!files?.length) return '';
  const list = files.map((f) => `${f.path} (${f.kind}, ${sizeText(f.size)})`).join(', ');
  return free
    ? `[Attached by the user: ${list}. Text files are copied below; other files are only on disk, and this model may not be able to open them.]`
    : `[Attached by the user: ${list}. Open them with your Read tool (images and PDFs work).]`;
}

/** Free AI: the text of text-like attachments, inlined (capped), since those models can't open pictures or PDFs. */
export function inlineText(files, { perFile = 20000, total = 60000 } = {}) {
  let left = total;
  const out = [];
  for (const f of files || []) {
    if (f.kind !== 'text' || left <= 0) continue;
    let t = '';
    try { t = fs.readFileSync(f.path, 'utf8'); } catch { continue; }
    const cut = Math.min(perFile, left);
    out.push(`----- ${f.name} -----\n${t.slice(0, cut)}${t.length > cut ? `\n[… cut: ${t.length - cut} more characters on disk]` : ''}`);
    left -= Math.min(t.length, cut);
  }
  return out.join('\n\n');
}

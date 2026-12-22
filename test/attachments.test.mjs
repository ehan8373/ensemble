// node test/attachments.test.mjs — saving attachments: clean names, no overwrite, refused types, path escape, size caps.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveAttachment, checkAttachments, cleanName, refusedType, kindOf, attachmentNote, inlineText, MAX_FILE } from '../src/attachments.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail && !ok ? '  (' + detail + ')' : ''}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-att-'));
const root = path.join(tmp, '_attachments');
const now = new Date(2026, 11, 16, 12, 0, 0);
const dayDir = path.join(root, '2026-12-16');

// names
check('name: folders are dropped', cleanName('..\\..\\Windows\\win.ini') === 'win.ini' && cleanName('../../etc/passwd') === 'passwd');
check('name: reserved characters replaced', cleanName('a<b>c:d"e|f?g*.png') === 'a_b_c_d_e_f_g_.png');
check('name: device names made safe', cleanName('CON.txt') === '_CON.txt' && cleanName('nul') === '_nul');
check('name: trailing dots and spaces removed', cleanName('photo.jpg. . ') === 'photo.jpg' && cleanName('   ') === 'file' && cleanName('') === 'file');
check('name: long names cut, extension kept', cleanName('x'.repeat(300) + '.pdf').length <= 120 && cleanName('x'.repeat(300) + '.pdf').endsWith('.pdf'));
check('name: right-to-left trick characters removed', !/[\u202e]/.test(cleanName('invoice\u202egpj.exe')));
check('kind', kindOf('a.JPG') === 'image' && kindOf('b.pdf') === 'pdf' && kindOf('c.md') === 'text' && kindOf('d.zip') === 'zip' && kindOf('e.docx') === 'file');

// refused types
for (const n of ['setup.exe', 'run.bat', 'x.cmd', 'y.ps1', 'z.vbs', 'a.js', 'b.msi', 'c.lnk', 'd.scr', 'photo.jpg.exe', 'evil.exe.', 'evil.EXE ', 'h.hta', 'i.reg'])
  check(`refused: ${JSON.stringify(n)}`, !!refusedType(n) && saveAttachment(root, n, Buffer.from('x'), { now }).ok === false);
check('allowed: a zip, an image, a document', !refusedType('tools.zip') && !refusedType('photo.exe.jpg') && !refusedType('brief.docx'));

// save
const a = saveAttachment(root, 'photo.jpg', Buffer.from('one'), { now });
check('save: into _attachments\\<day>\\', a.ok && a.path === path.join(dayDir, 'photo.jpg') && fs.readFileSync(a.path, 'utf8') === 'one' && a.kind === 'image' && a.size === 3);
const b = saveAttachment(root, 'photo.jpg', Buffer.from('two'), { now });
const c = saveAttachment(root, 'photo.jpg', Buffer.from('three'), { now });
check('save: never overwrites, "name (2).ext"', b.ok && b.name === 'photo (2).jpg' && c.name === 'photo (3).jpg' && fs.readFileSync(a.path, 'utf8') === 'one');
const esc = saveAttachment(root, '..\\..\\..\\outside.txt', Buffer.from('x'), { now });
check('save: a path in the name stays inside the folder', esc.ok && esc.path === path.join(dayDir, 'outside.txt') && !fs.existsSync(path.join(tmp, 'outside.txt')));
check('save: too big refused', saveAttachment(root, 'big.bin', Buffer.alloc(MAX_FILE + 1), { now }).ok === false);
check('save: exactly at the cap is fine', saveAttachment(root, 'edge.bin', Buffer.alloc(MAX_FILE), { now }).ok === true);

// check a list sent with a message
check('list: saved files pass', checkAttachments(root, [a.path, { path: b.path }]).ok && checkAttachments(root, [a.path]).files[0].name === 'photo.jpg');
check('list: none = fine', checkAttachments(root, undefined).ok && checkAttachments(root, []).files.length === 0);
fs.writeFileSync(path.join(tmp, 'secret.txt'), 'no');
check('list: a file outside the folder refused', checkAttachments(root, [path.join(tmp, 'secret.txt')]).ok === false);
check('list: escape with .. refused', checkAttachments(root, [path.join(root, '..', 'secret.txt')]).ok === false);
check('list: the folder itself refused', checkAttachments(root, [root]).ok === false && checkAttachments(root, [dayDir]).ok === false);
check('list: missing file refused', checkAttachments(root, [path.join(dayDir, 'nope.png')]).ok === false);
check('list: too many refused', checkAttachments(root, Array(21).fill(a.path)).ok === false);
check('list: more than 100 MB together refused', checkAttachments(root, Array(5).fill(path.join(dayDir, 'edge.bin'))).ok === false);
check('list: bad shape refused', checkAttachments(root, 'C:\\x').ok === false && checkAttachments(root, [42]).ok === false);

// what the panel gets
const files = checkAttachments(root, [a.path]).files;
const note = attachmentNote(files);
check('note: path, kind, size, how to open', note.includes(a.path) && /image, 3 B/.test(note) && /Read tool/.test(note));
const t = saveAttachment(root, 'notes.md', Buffer.from('# Hello\nline two'), { now });
const pdf = saveAttachment(root, 'doc.pdf', Buffer.from('%PDF'), { now });
const both = checkAttachments(root, [t.path, pdf.path]).files;
check('free AI: text files inlined, others not', /# Hello/.test(inlineText(both)) && !/%PDF/.test(inlineText(both)) && /may not be able/.test(attachmentNote(both, { free: true })));
const long = saveAttachment(root, 'long.txt', Buffer.from('y'.repeat(50000)), { now });
check('free AI: inlined text is capped', inlineText(checkAttachments(root, [long.path]).files).length < 21000);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

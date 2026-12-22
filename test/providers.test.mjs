// Free AI provider store + product-file check: node test/providers.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderStore, CATALOG, PRODUCTS_OK, touchesFolder } from '../src/providers.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-prov-'));
const file = path.join(dir, 'providers.json');

check('no Pollinations, no keyless public service (user 12-14)', !CATALOG.some((p) => /pollinations|llm7|kilo|horde/i.test(p.id + p.name + p.baseUrl)) && CATALOG.every((p) => p.key || p.id === 'ollama'));
check('catalog: official sign-up page for each', CATALOG.every((p) => /^https:\/\//.test(p.signup)) && CATALOG.length === 6);
check('product files: only Ollama + Google AI Studio (user 12-14)', [...PRODUCTS_OK].sort().join() === 'gemini,ollama');
const s = new ProviderStore(file);
check('fresh: only Ollama (on this PC) is on', s.chain().map((e) => e.id).join() === 'ollama');
s.update('groq', { enabled: true });
check('key needed: switched on without a key = not used', !s.usable('groq') && s.chain().length === 1);
s.update('groq', { apiKey: '  gsk_test_123  ' });
check('key saved (trimmed), used in order, productsOk carried', s.chain().map((e) => e.id).join() === 'groq,ollama' && s.chain()[0].apiKey === 'gsk_test_123' && s.chain()[0].productsOk === false && s.chain()[1].productsOk === true);
const view = JSON.stringify(s.publicView());
check('window view never contains the key', !view.includes('gsk_test_123') && /"hasKey":true/.test(view));
s.setOrder(['ollama', 'groq']);
check('order changes', s.chain()[0].id === 'ollama');
const again = new ProviderStore(file);
check('saved to disk and read back', again.usable('groq') && again.chain()[0].id === 'ollama');
again.update('groq', { apiKey: '' });
check('key removed', !again.usable('groq'));
again.update('groq', { model: 'llama-3.1-8b-instant' });
check('model per provider', again.endpoint('groq').model === 'llama-3.1-8b-instant');
fs.writeFileSync(file, '\uFEFF' + fs.readFileSync(file, 'utf8'));
check('a file saved with a BOM still loads', new ProviderStore(file).endpoint('groq').model === 'llama-3.1-8b-instant');
const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
j.providers.pollinations = { enabled: true }; j.order.unshift('pollinations');
fs.writeFileSync(file, JSON.stringify(j));
check('an old Pollinations entry in the file is ignored', !new ProviderStore(file).chain().some((e) => e.id === 'pollinations') && !new ProviderStore(file).cfg.order.includes('pollinations'));
let threw = false; try { again.update('nope', {}); } catch { threw = true; }
check('unknown provider refused', threw);

// product-file check (the Free AI privacy lock)
const DL = path.join(dir, 'Downloads'), PR = path.join(DL, 'PRODUCTS');
const t = (name, a) => touchesFolder(name, a, PR);
check('read a product file -> yes', t('read_file', { path: path.join(PR, 'P9', 'PLAN.md') }));
check('relative / forward-slash / lower-case -> yes', t('read_file', { path: 'products/P9/x.md' }) && t('list_dir', { path: 'C:/x/Downloads/PRODUCTS' }));
check('shell command naming PRODUCTS -> yes', t('run_shell', { command: `Get-Content "${PR}\\P9\\a.md"` }));
check('search all of Downloads (walks into PRODUCTS) -> yes', t('search_text', { path: DL, pattern: 'x' }) && t('find_files', { path: DL + '\\', pattern: '*.md' }));
check('recursive shell command -> yes', t('run_shell', { command: 'Get-ChildItem -Recurse C:\\x' }));
check('Research file / web search / search inside Research -> no', !t('read_file', { path: path.join(DL, 'Research', 'a.md') }) && !t('web_search', { query: 'PRODUCTS' }) && !t('search_text', { path: path.join(DL, 'Research'), pattern: 'PRODUCTS' }));
check('similar names are not PRODUCTS -> no', !t('read_file', { path: path.join(DL, 'Research', 'products_list.md') }) && !t('read_file', { path: path.join(DL, 'MYPRODUCTS', 'a') }));

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

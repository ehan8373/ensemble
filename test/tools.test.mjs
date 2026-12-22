// Tools + policy mapping: node test/tools.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOL_DEFS, policyView, runTool } from '../src/free-tools.mjs';
import { makePolicy } from '../src/policy.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-tools-'));
fs.mkdirSync(path.join(ws, 'Research'));
fs.mkdirSync(path.join(ws, 'PRODUCTS', 'P1'), { recursive: true });
fs.writeFileSync(path.join(ws, 'PRODUCTS', 'P1', 'PLAN.md'), '# plan\n');
fs.writeFileSync(path.join(ws, 'a.txt'), Array.from({ length: 10 }, (_, i) => `line ${i + 1}${i === 6 ? ' NEEDLE' : ''}`).join('\n'));
const cards = [];
const pol = (role) => makePolicy({ panel: { id: role, role }, downloads: ws, research: path.join(ws, 'Research'), askUser: async (_p, req) => { cards.push(req); return { allow: false }; } });
const lead = pol('lead'), helper = pol('helper');
const via = async (p, name, args) => { const [t, i] = policyView(name, args); return (await p(t, i, { toolUseID: 'x' + Math.random() })).behavior; };

check('9 tools, valid schemas', TOOL_DEFS.length === 9 && TOOL_DEFS.every((t) => t.function.parameters.type === 'object'));
check('read_file: numbered lines, offset/limit', /^3\tline 3\n4\tline 4/.test(await runTool('read_file', { path: path.join(ws, 'a.txt'), offset: 3, limit: 2 })));
check('list_dir', /\[dir\]  Research/.test(await runTool('list_dir', { path: ws })));
check('find_files', (await runTool('find_files', { path: ws, pattern: '*.md' })).includes('PLAN.md'));
check('search_text', /a\.txt:7: line 7 NEEDLE/.test(await runTool('search_text', { path: ws, pattern: 'needle' })));
await runTool('write_file', { path: path.join(ws, 'Research', 'n', 'x.md'), content: 'hi there' });
check('write_file makes folders', fs.readFileSync(path.join(ws, 'Research', 'n', 'x.md'), 'utf8') === 'hi there');
check('edit_file once only', /Edited/.test(await runTool('edit_file', { path: path.join(ws, 'Research', 'n', 'x.md'), old_text: 'there', new_text: 'you' })) && /occurs 0 times/.test(await runTool('edit_file', { path: path.join(ws, 'Research', 'n', 'x.md'), old_text: 'zzz', new_text: 'y' })));
check('run_shell', /hello-shell/.test(await runTool('run_shell', { command: 'Write-Output hello-shell' }, { cwd: ws })));
check('web_fetch refuses non-http', /Only http/.test(await runTool('web_fetch', { url: 'file:///C:/Windows/win.ini' })));
const fake = async () => ({ status: 200, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '<html><script>x()</script><h1>Title</h1><p>Body &amp; more</p></html>' });
check('web_fetch: html -> text', /Title\s+Body & more/.test(await runTool('web_fetch', { url: 'https://example.com' }, { fetchImpl: fake })) );

// policy through the tool names
check('policy: read inside ok, outside refused', (await via(helper, 'read_file', { path: path.join(ws, 'a.txt') })) === 'allow' && (await via(helper, 'read_file', { path: 'C:\\Windows\\win.ini' })) === 'deny');
check('policy: keys folder refused even by name', (await via(lead, 'run_shell', { command: 'Get-Content ~\\.ensemble\\providers.json' })) === 'deny' && !cards.some((c) => /providers/.test(JSON.stringify(c))));
check('policy: helper writes only Research', (await via(helper, 'write_file', { path: path.join(ws, 'Research', 'ok.md'), content: '' })) === 'allow' && (await via(helper, 'write_file', { path: path.join(ws, 'b.md'), content: '' })) === 'deny');
check('policy: lead never overwrites PRODUCTS', (await via(lead, 'write_file', { path: path.join(ws, 'PRODUCTS', 'P1', 'PLAN.md'), content: 'x' })) === 'deny' && (await via(lead, 'edit_file', { path: path.join(ws, 'PRODUCTS', 'P1', 'PLAN.md'), old_text: 'a', new_text: 'b' })) === 'deny');
check('policy: read-only shell free, delete asks (card, denied)', (await via(lead, 'run_shell', { command: `Get-ChildItem "${ws}"` })) === 'allow' && (await via(lead, 'run_shell', { command: `Remove-Item "${path.join(ws, 'a.txt')}"` })) === 'deny' && cards.length >= 1);
check('policy: web search/fetch allowed', (await via(helper, 'web_search', { query: 'x' })) === 'allow' && (await via(helper, 'web_fetch', { url: 'https://example.com' })) === 'allow');

fs.rmSync(ws, { recursive: true, force: true });
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

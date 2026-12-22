// web_read (12-15): cleaning, find, URL rules, product facts, fallbacks. No network (stand-in runner).
// Run: node test/webread.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanPage, findIn, checkUrl, formatPage, webReadTools } from '../src/webread.mjs';

let pass = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ens-web-'));

t('URL rules: public http(s) only; signed-in sites go to Chrome', () => {
  assert.equal(checkUrl('https://shop.example.org/p/1'), '');
  assert.match(checkUrl('ftp://x.org'), /http/);
  assert.match(checkUrl('not a url'), /full https/);
  for (const u of ['http://localhost:3000', 'http://192.168.1.1/', 'http://10.0.0.2', 'http://127.0.0.1:8787/x']) assert.match(checkUrl(u), /public/, u);
  for (const u of ['https://www.instagram.com/x', 'https://m.facebook.com/p', 'https://www.tiktok.com/@a', 'https://labs.google/fx/tools/flow', 'https://accounts.google.com/']) assert.match(checkUrl(u), /sign-in.*Chrome/, u);
});

t('cleanPage: link targets, images and menu runs removed, text kept', () => {
  const md = '[Jump to content](#c)\n\n- [Home](/)\n- [Shop](/s)\n- [About](/a)\n- [Contact](/c)\n\n# Desk Lamp\n\n![pic](x.png)\nA [warm](https://x.org/w) light for your room.\n\n- Price: $29.99\n';
  const c = cleanPage(md);
  assert.ok(!/Home|Shop\b|About|Contact|Jump to content|x\.png|https?:/.test(c), c);
  assert.match(c, /# Desk Lamp/);
  assert.match(c, /A warm light for your room\./);
  assert.match(c, /\$29\.99/);
});

t('findIn: only matching paragraphs, capped', () => {
  const text = 'Intro about lamps.\n\nShipping takes 5 days to the US.\n\nNothing here.\n\nPrice is $20, shipping free over $50.';
  const f = findIn(text, 'shipping', 1000);
  assert.match(f, /5 days/); assert.match(f, /\$20/); assert.ok(!/Nothing here/.test(f));
  assert.ok(findIn(text, 'shipping', 20).length <= 20);
  assert.equal(findIn(text, 'zebra', 1000), '');
});

t('formatPage: shop product facts on top, empty headings dropped', () => {
  const out = formatPage(JSON.stringify({ title: 'Desk Lamp | Shop', product: [{ name: 'Desk Lamp', brand: 'Acme', prices: ['29.99 USD'], availability: ['InStock'], rating: '4.8 / 5 (210 reviews)', description: 'Warm LED' }], text: '#\n\n# Desk Lamp\n\nNice lamp.' }));
  assert.match(out, /^Title: Desk Lamp \| Shop/);
  assert.match(out, /PRODUCT \(from the shop's own data\):\nname: Desk Lamp\nbrand: Acme\nprice: 29\.99 USD\navailability: InStock\nrating: 4\.8 \/ 5 \(210 reviews\)/);
  assert.ok(!/^#\s*$/m.test(out));
});

const page = JSON.stringify({ title: 'Lamp', product: [], text: 'A'.repeat(9000) + '\n\nShipping is free.' });
const tool = (runner) => webReadTools({ exe: 'unused', saveDir: dir, runner })[0];

t('tool: page script result, capped at 6000 by default, full text saved to a file', async () => {
  const calls = [];
  const r = await tool((args) => { calls.push(args); return { stdout: 'log line\n' + page + '\n', stderr: '' }; }).call({ url: 'https://lamps.example.org/cross' });
  assert.equal(calls.length, 1); assert.equal(calls[0][2], '--eval');
  assert.match(r, /^Page: https:\/\/lamps\.example\.org\/cross \([\d,]+ characters of text; full text saved: .*lamps\.example\.org-[0-9a-f]{8}\.md\)/);
  assert.match(r, /more characters: use find/);
  assert.ok(r.length < 6600, String(r.length));
  const file = r.match(/full text saved: (.*?\.md)/)[1];
  assert.match(fs.readFileSync(file, 'utf8'), /Shipping is free/);
});

t('tool: find returns just the matching part', async () => {
  const r = await tool(() => ({ stdout: page, stderr: '' })).call({ url: 'https://lamps.example.org/cross', find: 'shipping' });
  assert.match(r, /Parts mentioning "shipping":\n\nShipping is free\./);
  assert.ok(r.length < 600);
});

t('tool: page script fails -> markdown fallback; links mode; errors are plain sentences', async () => {
  const seen = [];
  const r = await tool((args) => { seen.push(args[3]); return args[2] === '--eval' ? { stdout: 'not json', stderr: '' } : { stdout: '# Lamp\n\nGood light.', stderr: '' }; }).call({ url: 'https://lamps.example.org/x' });
  assert.deepEqual(seen, ['PAGE_JS', 'markdown']); assert.match(r, /Good light/);
  const l = await tool(() => ({ stdout: 'https://a.org/1\nhttps://a.org/2\nhttps://a.org/1\njunk', stderr: '' })).call({ url: 'https://a.org', links: true });
  assert.match(l, /^2 links on https:\/\/a\.org:\nhttps:\/\/a\.org\/1\nhttps:\/\/a\.org\/2$/);
  const e = await tool(() => ({ stdout: '', stderr: 'Error: Failed to navigate: dns error', err: new Error('exit 1') })).call({ url: 'https://nope.example.org' });
  assert.match(e, /^web_read: could not open https:\/\/nope\.example\.org: Failed to navigate: dns error/);
  assert.match(await tool(() => { throw new Error('should not run'); }).call({ url: 'https://instagram.com/x' }), /Chrome/);
});

if (fs.existsSync(new URL('../tools/obscura/obscura.exe', import.meta.url))) t('real Obscura present (tools\\obscura\\obscura.exe)', () => {
  assert.ok(fs.existsSync(new URL('../tools/obscura/obscura.exe', import.meta.url)));
});

for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log('ok - ' + name); } catch (e) { console.log('FAIL - ' + name + '\n   ' + e.message); }
}
console.log(`\n${pass}/${tests.length} passed`);
process.exit(pass === tests.length ? 0 : 1);

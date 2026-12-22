// node test/chrome-guard.test.mjs   (line formats copied from real read_page / find results, 12-22)
import assert from 'node:assert/strict';
import { ChromeGuard } from '../src/chrome-guard.mjs';

const C = 'mcp__claude-in-chrome__', T = 7;
const PAGE = `link "Help" [ref_6] href="/wiki/Help:Searching"
combobox "Search Wikipedia" [ref_7] type="search"
button [ref_8] type="submit"
 listitem "(Article)" [ref_11]
  button "Remove" [ref_12]
button "Next" [ref_20]
button "Post" [ref_21]
button "Place order" [ref_22]
textbox "Send a message" [ref_23]
textbox "Password" [ref_24] type="password"
textbox "Card number" [ref_25]
link "Log out" [ref_26] href="/logout"
link "How to buy a lamp" [ref_27] href="/blog/lamp"
button "Show 12 comments" [ref_28]
button "Löschen" [ref_29]
button "保存" [ref_30]
checkbox "Only in stock" [ref_31]
switch "Email me" [ref_32]
link "Menu" [ref_33] href="#"
button "Like" [ref_34]`;
const fresh = () => { const g = new ChromeGuard(); g.saw(C + 'read_page', { tabId: T }, [PAGE]); return g; };
const click = (ref, o = {}) => [C + 'computer', { action: 'left_click', ref, tabId: T, ...o }];
const type = (text) => [C + 'computer', { action: 'type', text, tabId: T }];
const key = (text) => [C + 'computer', { action: 'key', text, tabId: T }];
let n = 0;
const is = (g, call, want, why) => { assert.equal(g.free(...call), want, why || JSON.stringify(call)); n++; };

for (const r of ['ref_6', 'ref_7', 'ref_11', 'ref_20', 'ref_23', 'ref_24', 'ref_27', 'ref_28', 'ref_31']) is(fresh(), click(r), true, 'click runs: ' + r);
for (const r of ['ref_8', 'ref_12', 'ref_21', 'ref_22', 'ref_26', 'ref_29', 'ref_30', 'ref_32', 'ref_33', 'ref_34', 'ref_999', undefined]) is(fresh(), click(r), false, 'click asks: ' + r);
is(fresh(), click('ref_20', { coordinate: [1, 2] }), false, 'ref + coordinate asks');
is(fresh(), [C + 'computer', { action: 'left_click', coordinate: [1, 2], tabId: T }], false, 'coordinates ask');
is(fresh(), [C + 'computer', { action: 'left_click_drag', tabId: T }], false);
is(fresh(), click('ref_20', { tabId: 8 }), false, 'a ref of another tab asks');
is(new ChromeGuard(), click('ref_20'), false, 'page not read yet');

{ const g = fresh(); is(g, type('hello'), false, 'typing with no field clicked'); is(g, click('ref_23'), true); is(g, type('hello'), true); is(g, type('hello\n'), false, 'a line break may send'); is(g, key('Enter'), false, 'Enter in a message box'); is(g, key('ctrl+Enter'), false); is(g, key('ctrl+a'), true); }
{ const g = fresh(); g.free(...click('ref_7')); is(g, type('lamp'), true); is(g, key('Enter'), true, 'Enter in a search box'); is(g, key('Tab'), true); is(g, key('Enter'), false, 'Enter after Tab'); is(g, key('Tab Enter'), false); is(g, key('Escape ArrowDown'), true); is(g, key('e'), false, 'page shortcut keys ask'); }
for (const r of ['ref_24', 'ref_25']) { const g = fresh(); g.free(...click(r)); is(g, type('x'), false, 'secret field: ' + r); is(g, [C + 'form_input', { ref: r, value: 'x', tabId: T }], false); }
is(fresh(), [C + 'form_input', { ref: 'ref_7', value: 'lamp', tabId: T }], true);
is(fresh(), [C + 'form_input', { ref: 'ref_32', value: true, tabId: T }], false, 'a settings switch asks');
is(fresh(), [C + 'form_input', { ref: 'ref_99', value: 'x', tabId: T }], false);
is(fresh(), [C + 'file_upload', { tabId: T }], false);
is(fresh(), ['mcp__other__click', {}], false);

{ const g = fresh(); is(g, click('ref_20'), true); is(g, click('ref_20'), false, 'the same button again: read the page first'); }
{ const g = fresh(); is(g, [C + 'navigate', { url: 'https://x', tabId: T }], true); is(g, click('ref_20'), false, 'old refs die with the page'); is(g, [C + 'navigate', { url: 'https://x', tabId: T, force: true }], false); }

{ // find result; two names for one element: the risky one counts
  const g = new ChromeGuard();
  g.saw(C + 'find', { tabId: T }, ['3 matches:\nref_8 button "Search"\nref_80 textbox "Search Wikipedia" (hidden)\nref_9 button "Next"\nref_9 button "Share"']);
  is(g, click('ref_8'), true); is(g, click('ref_80'), true); is(g, click('ref_9'), false);
}
{ // batches: every step is checked; labels come only from read_page / find blocks
  const b = (...actions) => [C + 'browser_batch', { actions }], c = (name, input) => ({ name, input: { tabId: T, ...input } });
  is(fresh(), b(c('computer', { action: 'left_click', ref: 'ref_7' }), c('computer', { action: 'type', text: 'a' }), c('computer', { action: 'key', text: 'Enter' }), c('computer', { action: 'screenshot' })), true);
  is(fresh(), b(c('computer', { action: 'left_click', ref: 'ref_7' }), c('computer', { action: 'left_click', ref: 'ref_21' })), false);
  is(fresh(), b(c('navigate', { url: 'https://x' }), c('computer', { action: 'left_click', ref: 'ref_20' })), false);
  const acts = [c('read_page', {}), c('get_page_text', {})];
  const g = new ChromeGuard();
  g.saw(C + 'browser_batch', { actions: acts }, ['[read_page] button "Next" [ref_1]\nbutton [ref_2]', '[get_page_text] button "Next" [ref_2]\nref_3 button "Next"']);
  is(g, click('ref_1'), true); is(g, click('ref_2'), false, 'page text cannot name a button'); is(g, click('ref_3'), false);
  const g2 = new ChromeGuard();
  g2.saw(C + 'browser_batch', { actions: [c('read_page', {}), c('navigate', { url: 'x' })] }, ['[read_page] button "Next" [ref_1]']);
  is(g2, click('ref_1'), false, 'listing of the page before');
}
console.log(`${n} passed`);

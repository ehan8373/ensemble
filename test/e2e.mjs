// Scripted click-through of the relay controls, run inside the real window with stand-in engines.
// npx electron . --e2e <outDir>   -> prints PASS/FAIL per check, saves screenshots, exit code 0 = all pass
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { BrowserWindow } from 'electron';

/** Throw-away Downloads copy for the test (main.mjs points the app at it in --e2e mode). */
export function prepareSandbox(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  const w = (rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  w('PRODUCTS\\P1\\01_docs\\PLAN.md', '# Plan v1\n');
  w('PRODUCTS\\P1\\06_tools\\build_v2.py', 'print("v2")\n');
  w('PRODUCTS\\P1\\media\\clip.mp4', 'not really a video');
  w('Research\\.keep', '');
  // Work modes (12-16): a product that is ready, one that is closed, and a small base to copy from.
  w('PRODUCTS\\P4_Ready\\CLAUDE.md', '# P4 Ready\n');
  w('PRODUCTS\\P5_Done\\CLAUDE.md', '# P5 Done\n');
  w('PRODUCTS\\P5_Done\\HANDOFF\\STATE.md', '> **CLOSED 2026-12-16 (user)**\n');
  w('PRODUCTS\\_BASE_WORKFLOW\\CLAUDE.md', '# <product>: read before any work\n');
  w('PRODUCTS\\_BASE_WORKFLOW\\BASE_README.md', 'base only\n');
  w('PRODUCTS\\_BASE_WORKFLOW\\01_docs\\FIRST_BATCH.json', '{"mode":"supervised","batch":1}');
  w('PRODUCTS\\_BASE_WORKFLOW\\01_docs\\PRODUCT_LOCK.md', '# Lock\n');
  w('PRODUCTS\\_VERSIONING\\BASE\\BASE_v94_2026-12-15\\x.txt', '');
}

export async function runE2E(win, outDir, ctx = {}) {
  fs.mkdirSync(outDir, { recursive: true });
  const js = (code) => win.webContents.executeJavaScript(code);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };
  const waitFor = async (code, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await js(code)) return true; await sleep(50); }
    return false;
  };
  const shot = async (name) => fs.writeFileSync(path.join(outDir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  const turn = () => js(`+document.getElementById('turns').textContent.match(/Turn (\\d+)/)[1]`);
  const limit = () => js(`+document.getElementById('turns').textContent.match(/\\/ (\\d+)/)[1]`);
  const barShown = () => js(`!document.getElementById('relayBar').hidden`);
  const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click(); 0`);
  const submit = (inputId, formId, text) => js(`document.getElementById('${inputId}').value=${JSON.stringify(text)}; document.getElementById('${formId}').requestSubmit(); 0`);

  // E2E_HOLD=<ms>: no scripted checks; the window stays open that long with the stand-in engines and the sandbox,
  // for checks by hand (e.g. over --remote-debugging-port). Saves nothing to the real settings, like every e2e run.
  if (+process.env.E2E_HOLD > 0) { console.log(`E2E HOLD ${process.env.E2E_HOLD} ms`); await sleep(+process.env.E2E_HOLD); return true; }
  await js(`window.__alerts=[]; window.alert=(m)=>window.__alerts.push(m); window.confirm=()=>true; 0`);
let phoneAtt = '';
  if (process.argv[process.argv.indexOf('--mode') + 1] === 'blocks') return (await import('./e2e-blocks.mjs')).runBlocks({ win, js, sleep, results, check, waitFor, click, shot, ctx });
  if (process.argv.includes('--mode')) return runModes({ js, sleep, results, check, waitFor, click, submit, ctx });
  if (process.argv.includes('--pro')) return runThree({ win, js, sleep, results, check, waitFor, shot, turn, click, submit, ctx });
  await waitFor(`document.querySelectorAll('.panel').length===2`);

  // 0. Session 4 polish: usage meters, presets, guide
  check('Usage: Max meter shows 5 h 42% + week', await waitFor(`/5 h 42%/.test(document.querySelector('.panel[data-id="max"] .usage').textContent) && /week 12%/.test(document.querySelector('.panel[data-id="max"] .usage').textContent)`),
    await js(`document.querySelector('.panel[data-id="max"] .usage').textContent`));
  check('Usage: 97% shows red, 42% not', await js(`!!document.querySelector('.panel[data-id="gemini"] .usage .um.bad') && !document.querySelector('.panel[data-id="max"] .usage .um.bad, .panel[data-id="max"] .usage .um.warn')`));
  check('Usage: tooltip has reset time', await js(`/resets in/.test(document.querySelector('.panel[data-id="max"] .usage').title)`));
  await click('#guideBtn');
  check('Guide: opens with the first steps', await js(`!document.getElementById('guideView').hidden && /first team task/.test(document.getElementById('guideView').textContent)`));
  await shot('0-guide');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 0`);
  check('Guide: Esc closes it', await js(`document.getElementById('guideView').hidden`));
  await shot('0-usage-presets');
  // Usage log (12-15): two Max steps arrive the way the real engine reports them; the 📊 table shows them by cause.
  {
    const mx = ctx.backends.max;
    mx.emit('call', { msgId: 'e2e-1', model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: 20000, output_tokens: 80 }, tools: ['mcp__tandem__flow_look'], feed: [{ kind: 'user', chars: 40 }] });
    mx.emit('call', { msgId: 'e2e-2', model: 'claude-opus-5-5', usage: { input_tokens: 5, cache_creation_input_tokens: 1600, cache_read_input_tokens: 21000, output_tokens: 60 }, tools: ['mcp__tandem__flow_click'], feed: [{ tool: 'mcp__tandem__flow_look', chars: 900, images: 1 }] });
    mx.emit('result', { usage: {}, ms: 10 });
    await sleep(300);
    await click('#usageLogBtn');
    const ok = await waitFor(`!!document.querySelector('#ulogBody .ulog-panel[data-panel="max"]')`, 5000);
    const txt = ok ? await js(`document.querySelector('#ulogBody .ulog-panel[data-panel="max"]').innerText`) : '';
    check('Usage log: 📊 opens with a table for Max', ok, txt.replace(/\s+/g, ' ').slice(0, 160));
    check('Usage log: the step after the screenshot is charged to "Flow: look"', /Flow: look \(screenshot\)/.test(txt) && /User message \/ task/.test(txt));
    check('Usage log: the steps were written to the day file', fs.readdirSync(path.join(outDir, 'usage-log')).some((f) => /\.jsonl$/.test(f)));
    await shot('0-usage-log');
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 0`);
    check('Usage log: Esc closes it', await js(`document.getElementById('ulogView').hidden`));
    await click('#trendLibBtn');
    const libPage = path.join(outDir, 'sandbox', 'Research', '_trend_library', 'page.html');
    for (let i = 0; i < 50 && !fs.existsSync(libPage); i++) await sleep(200);
    check('Trend library: 📚 button builds the page', fs.existsSync(libPage) && /Trend library/.test(fs.readFileSync(libPage, 'utf8')));
  }

  // No turn limit switch (12-15)
  check('No turn limit: switch off by default, counter / 12', await js(`!document.getElementById('noLimit').checked && /\\/ 12$/.test(document.getElementById('turns').textContent)`));
  await js(`{ const c=document.getElementById('noLimit'); c.checked=true; c.dispatchEvent(new Event('change')); } 0`);
  check('No turn limit: ON shows Turn 0 / ∞', await waitFor(`/Turn 0 \\/ ∞/.test(document.getElementById('turns').textContent)`) && ctx.relay.noLimit === true, await js(`document.getElementById('turns').textContent`));
  await shot('0-no-limit');
  await js(`{ const c=document.getElementById('noLimit'); c.checked=false; c.dispatchEvent(new Event('change')); } 0`);
  check('No turn limit: OFF again = / 12', await waitFor(`/Turn 0 \\/ 12/.test(document.getElementById('turns').textContent)`) && ctx.relay.noLimit === false);

  // 1. Task starts the relay
  await submit('task', 'taskForm', 'E2E task: ping pong');
  check('Start: task card appears in lead panel', await waitFor(`!!document.querySelector('.panel[data-id="max"] .msg.incoming.task')`));
  check('Start: relay turns counting', await waitFor(`/Turn [3-9]/.test(document.getElementById('turns').textContent)`), `now ${await turn()}`);

  // 2. Pause holds messages
  await click('#pause');
  check('Pause: orange bar shown', await waitFor(`!document.getElementById('relayBar').hidden`, 2000));
  check('Pause: button says Resume', await js(`document.getElementById('pause').textContent.includes('Resume')`));
  const tPause = await turn();
  await sleep(800);
  check('Pause: turn counter frozen', (await turn()) === tPause, `${tPause} -> ${await turn()}`);
  check('Pause: a message is held', await js(`/held/.test(document.getElementById('relayHeld').textContent)`), await js(`document.getElementById('relayHeld').textContent`));
  await shot('1-paused');

  // 3. Continue delivers held + resumes
  await click('#resume');
  check('Continue: bar hidden', await waitFor(`document.getElementById('relayBar').hidden`, 2000));
  check('Continue: turns move again', await waitFor(`+document.getElementById('turns').textContent.match(/Turn (\\d+)/)[1] > ${tPause}`));

  // 4. Cap at 12
  check('Cap: relay stops at 12 with the bar', await waitFor(`!document.getElementById('relayBar').hidden && /limit/i.test(document.getElementById('relayReason').textContent)`), `turn ${await turn()}`);
  check('Cap: counter reads 12 / 12', (await turn()) === 12 && (await limit()) === 12);
  check('Cap: counter orange near limit', await js(`document.getElementById('turns').classList.contains('near')`));
  await sleep(600);
  check('Cap: nothing passes the limit', (await turn()) === 12);
  await shot('2-cap');
  await click('#resume');
  check('Cap Continue: limit becomes 24 and turns go on', await waitFor(`/Turn 1[3-9] \\/ 24/.test(document.getElementById('turns').textContent)`), await js(`document.getElementById('turns').textContent`));

  // 5. Redirect
  await click('#pause');
  await sleep(300);
  await submit('redirectNote', 'redirectForm', 'Stop the game and tell me how many questions you used');
  check('Redirect: bar hidden', await waitFor(`document.getElementById('relayBar').hidden`, 2000));
  check('Redirect: lead got the note', await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming')].some(d=>/User redirect/.test(d.textContent) && /how many questions/.test(d.textContent))`));
  await shot('3-redirect');

  // 6. STOP
  await click('#stopAll');
  await sleep(400);
  const tStop = await turn();
  await sleep(800);
  check('STOP: relay halted', (await turn()) === tStop, `${tStop} -> ${await turn()}`);
  check('STOP: both panels idle', await waitFor(`![...document.querySelectorAll('.dot')].some(d=>d.classList.contains('busy'))`, 3000));

  // 7. Swap roles
  await click('#swap');
  check('Swap: badges flipped', await waitFor(`document.querySelector('.panel[data-id="max"] .role-badge').textContent==='helper' && document.querySelector('.panel[data-id="gemini"] .role-badge').textContent==='lead'`, 3000),
    (await js(`JSON.stringify(window.__alerts)`)));
  // New task now goes to Gemini (the new lead)
  await submit('task', 'taskForm', 'E2E task after swap');
  check('Swap: new task goes to the new lead (Gemini)', await waitFor(`!!document.querySelector('.panel[data-id="gemini"] .msg.incoming.task')`));
  check('New task: counter reset', await waitFor(`/Turn [0-9] \\/ 12/.test(document.getElementById('turns').textContent)`), await js(`document.getElementById('turns').textContent`));
  await shot('4-swapped');
  await click('#stopAll');
  await sleep(400);
  await click('#swap'); // back to Max = lead
  await waitFor(`document.querySelector('.panel[data-id="max"] .role-badge').textContent==='lead'`, 3000);

  // 8. Repeat detector
  await submit('task', 'taskForm', 'E2E REPEAT task');
  check('Repeat: relay pauses on 3 near-identical messages', await waitFor(`!document.getElementById('relayBar').hidden && /repeating/i.test(document.getElementById('relayReason').textContent)`),
    await js(`document.getElementById('relayReason').textContent + ' @ ' + document.getElementById('turns').textContent`));
  await shot('5-repeat');
  await click('#stopAll');
  await sleep(300);

  // ---------- Session 3: file rules + alerts ----------
  const { backends, alertLog, askQuestion, PRODUCTS, RESEARCH } = ctx;
  const max = backends.max, gemini = backends.gemini;
  const P = (rel) => path.join(PRODUCTS, rel);
  const beeps = () => js(`JSON.stringify(window.__beeps)`).then(JSON.parse);
  const count = (sel) => js(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const cardsMax = `.panel[data-id="max"] .msg.approval.version`;

  // 9. Alerts for turn limit / repeat pauses happened above; a pause you click yourself makes no alert
  check('Alert: turn-limit pause alerted', alertLog.some((a) => a.kind === 'pause' && /limit/i.test(a.body)));
  check('Alert: repeat pause alerted', alertLog.some((a) => a.kind === 'pause' && /repeating/i.test(a.body)));
  check('Alert: own Pause click is silent', !alertLog.some((a) => a.kind === 'pause' && /Paused by you/.test(a.body)));
  check('Alert: pause sound played', (await beeps()).includes('pause'));

  // 10. Version card (switch OFF by default): Approve
  check('Switch: Auto-approve is OFF at start', await js(`!document.getElementById('autoApprove').checked`));
  let r = max.tool('Write', { file_path: P('P1\\01_docs\\PLAN_v2.md'), content: '# Plan v2\n' }, () => fs.writeFileSync(P('P1\\01_docs\\PLAN_v2.md'), '# Plan v2\n'));
  check('Version: card appears for PLAN_v2.md', await waitFor(`document.querySelectorAll('${cardsMax}').length===1 && /PLAN_v2\\.md/.test(document.querySelector('${cardsMax}').textContent) && /PLAN\\.md/.test(document.querySelector('${cardsMax}').textContent)`));
  check('Version: approval sound + pop-up alert', (await beeps()).includes('approval') && alertLog.some((a) => a.kind === 'approval' && /PLAN_v2/.test(a.body)));
  await shot('6-version-card');
  if (process.env.T3UI_SHOTS) { // 12-16 UI pass: the window at 1500 and 1150 px with tool steps and a card waiting
    fs.mkdirSync(process.env.T3UI_SHOTS, { recursive: true });
    const [w0, h0] = win.getSize();
    for (const w of [1500, 1150]) { win.setSize(w, 900); await sleep(450); fs.writeFileSync(path.join(process.env.T3UI_SHOTS, `desktop-${w}-${process.env.T3UI_LABEL || 'after'}.png`), (await win.webContents.capturePage()).toPNG()); }
    if ((process.env.T3UI_LABEL || 'after') === 'after') { // the right-side area open on Files, and one folded line opened
      win.setSize(1500, 900); await js(`document.querySelector('.panel[data-id="max"] .log > details.activity')?.setAttribute('open', ''); 0`);
      await js(`window.__openFile(${JSON.stringify(P('P1\\01_docs\\PLAN.md'))}); 0`); await sleep(700);
      fs.writeFileSync(path.join(process.env.T3UI_SHOTS, 'desktop-1500-side-after.png'), (await win.webContents.capturePage()).toPNG());
      await js(`document.getElementById('sideClose').click(); 0`);
    }
    win.setSize(w0, h0); await sleep(250);
  }
  await click(`${cardsMax} .btn-ok`);
  check('Version: Approve lets the write through', (await r).behavior === 'allow' && fs.existsSync(P('P1\\01_docs\\PLAN_v2.md')));
  check('Version: listed at the bottom (not orange)', await waitFor(`[...document.querySelectorAll('#versions .vfile')].some(b=>/PLAN_v2/.test(b.textContent) && !b.classList.contains('auto'))`));
  max.endTurn();

  // 11. Version card: Deny
  r = max.tool('Write', { file_path: P('P1\\01_docs\\PLAN_v3.md'), content: 'x' }, () => fs.writeFileSync(P('P1\\01_docs\\PLAN_v3.md'), 'x'));
  await waitFor(`document.querySelectorAll('${cardsMax}').length===2`);
  await js(`document.querySelectorAll('${cardsMax}')[1].querySelector('input').value='not now'; document.querySelectorAll('${cardsMax}')[1].querySelector('.btn-no').click(); 0`);
  const rd = await r;
  check('Version: Deny blocks the write and passes the note', rd.behavior === 'deny' && /not now/.test(rd.message) && !fs.existsSync(P('P1\\01_docs\\PLAN_v3.md')));
  max.endTurn();

  // 12. Switch ON: no card, listed orange
  await click('#autoApprove');
  check('Switch: turns ON', await waitFor(`document.getElementById('autoApprove').checked`));
  const cardsBefore = await count(cardsMax);
  r = await max.tool('Write', { file_path: P('P1\\06_tools\\build_v3.py'), content: 'print(3)' }, () => fs.writeFileSync(P('P1\\06_tools\\build_v3.py'), 'print(3)'));
  check('Switch ON: no card, write allowed', r.behavior === 'allow' && (await count(cardsMax)) === cardsBefore);
  check('Switch ON: new version listed in orange', await waitFor(`[...document.querySelectorAll('#versions .vfile.auto')].some(b=>/build_v3\\.py/.test(b.textContent))`));
  await shot('7-auto-approve-on');
  await click('#autoApprove');
  check('Switch: back OFF', await waitFor(`!document.getElementById('autoApprove').checked`));
  max.endTurn();

  // 13. Existing PRODUCTS file is never edited in place
  r = await max.tool('Edit', { file_path: P('P1\\01_docs\\PLAN.md'), old_string: 'v1', new_string: 'v9' });
  check('PRODUCTS: in-place edit refused', r.behavior === 'deny' && /new version/.test(r.message));
  max.endTurn();

  // 14. Shell check: a new file is fine, a changed / removed PRODUCTS file is a red alert
  r = await max.tool('PowerShell', { command: `Set-Content "${path.join(RESEARCH, 'shell-note.md')}" 'hi'` }, () => fs.writeFileSync(path.join(RESEARCH, 'shell-note.md'), 'hi'));
  await sleep(700);
  check('Shell: harmless lead command runs without card or alert', r.behavior === 'allow' && await js(`document.getElementById('redBar').hidden`));
  r = await max.tool('PowerShell', { command: `Add-Content "${P('P1\\01_docs\\PLAN.md')}" 'oops'` }, () => fs.appendFileSync(P('P1\\01_docs\\PLAN.md'), 'oops'));
  check('Red alert: bar shows the changed file', await waitFor(`!document.getElementById('redBar').hidden && /CHANGED: P1.01_docs.PLAN\\.md/.test(document.getElementById('redLines').textContent)`));
  check('Red alert: red card in the lead panel', await count(`.panel[data-id="max"] .msg.redalert`) === 1);
  check('Red alert: relay paused', await waitFor(`!document.getElementById('relayBar').hidden && /Red alert/.test(document.getElementById('relayReason').textContent)`));
  check('Red alert: sound + pop-up', (await beeps()).includes('red') && alertLog.some((a) => a.kind === 'red'));
  await shot('8-red-alert');
  await click('#redDismiss');
  check('Red alert: Dismiss hides the bar', await js(`document.getElementById('redBar').hidden`));
  max.endTurn();
  r = max.tool('PowerShell', { command: `Remove-Item "${P('P1\\media\\clip.mp4')}"` }, () => fs.unlinkSync(P('P1\\media\\clip.mp4')));
  check('Shell: delete asks first (card)', await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.approval:not(.version)')].some(d=>/Remove-Item/.test(d.textContent) && d.querySelector('.btn-ok'))`));
  await js(`[...document.querySelectorAll('.panel[data-id="max"] .msg.approval:not(.version)')].pop().querySelector('.btn-ok').click(); 0`);
  await r;
  check('Red alert: removed file reported as GONE', await waitFor(`!document.getElementById('redBar').hidden && /GONE: P1.media.clip\\.mp4/.test(document.getElementById('redLines').textContent)`));
  max.endTurn();
  await click('#stopAll');
  await click('#redDismiss');

  // 15. File locks
  const shared = path.join(RESEARCH, 'shared.md');
  r = await gemini.tool('Write', { file_path: shared, content: 'gemini' }, () => fs.writeFileSync(shared, 'gemini'));
  check('Lock: helper writes Research\\shared.md', r.behavior === 'allow');
  check('Lock: shown at the bottom', await waitFor(`!document.getElementById('locksRow').hidden && /shared\\.md \\(Gemini\\)/.test(document.getElementById('locks').textContent)`));
  r = await max.tool('Write', { file_path: shared, content: 'max' }, () => fs.writeFileSync(shared, 'max'));
  check('Lock: lead refused while helper writes it', r.behavior === 'deny' && fs.readFileSync(shared, 'utf8') === 'gemini');
  check('Lock: lead panel says why', await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.lock')].some(d=>/Gemini is writing/.test(d.textContent))`));
  await shot('9-lock');
  max.endTurn();
  gemini.endTurn();
  check('Lock: freed when the helper\'s turn ends', await waitFor(`document.getElementById('locksRow').hidden`));
  r = await max.tool('Write', { file_path: shared, content: 'max' }, () => fs.writeFileSync(shared, 'max'));
  check('Lock: lead can write it now', r.behavior === 'allow');
  max.endTurn();

  // 16. ask_user question alert
  const qa = askQuestion('gemini', 'E2E: which color?');
  check('Question: card + sound + pop-up', await waitFor(`!!document.querySelector('.panel[data-id="gemini"] .msg.question')`) && (await beeps()).includes('question') && alertLog.some((a) => a.kind === 'question'));
  await js(`const q=document.querySelector('.panel[data-id="gemini"] .msg.question'); q.querySelector('input').value='blue'; q.querySelector('.btn-ok').click(); 0`);
  check('Question: answer comes back', (await qa) === 'blue');
  await click('#stopAll');

  // 16b. 📱 Phone (12-15): switch on in the window, then use the page the way the phone does (HTTP on 127.0.0.1)
  {
    await click('#phoneBtn');
    check('Phone: dialog opens, access off by default', await waitFor(`!document.getElementById('phoneView').hidden && !document.getElementById('phoneOn').checked`));
    await js(`{ const c=document.getElementById('phoneOn'); c.checked=true; c.dispatchEvent(new Event('change')); } 0`);
    check('Phone: switched on, link shown with the secret', await waitFor(`/http:\\/\\/127\\.0\\.0\\.1:\\d+\\/[A-Za-z0-9_-]{32,}\\//.test(document.getElementById('phoneLinks').textContent) && document.getElementById('phoneDot').classList.contains('on')`));
    await shot('16b-phone-dialog');
    const url = await js(`document.querySelector('#phoneLinks .plink').textContent`);
    const page = await fetch(url);
    check('Phone: page loads from the link', page.status === 200 && /Ensemble/.test(await page.text()));
    check('Phone: wrong secret = 404', (await fetch(url.replace(/\/[^/]+\/$/, '/wrongtoken/'))).status === 404);
    const state = async () => (await fetch(url + 'state')).json();
    const act = async (a) => (await fetch(url + 'act', { method: 'POST', body: JSON.stringify(a) })).json();
    let s = await state();
    if (!s.panels) console.log('phone state:', JSON.stringify(s).slice(0, 300));
    check('Phone: state has both panels + the chat', s.panels.length === 2 && s.lead === 'max' && s.entries.some((e) => e.kind === 'question' && e.answer === 'blue'), `${s.panels.map((p) => p.id)} lead ${s.lead}`);
    check('Phone: unchanged state answers "same"', (await (await fetch(url + 'state?since=' + s.key)).json()).same === true);
    // a question answered on the phone
    const pq = askQuestion('gemini', 'E2E phone: which size?');
    await sleep(200);
    s = await state();
    const card = s.pending.find((c) => c.type === 'question');
    check('Phone: open question shows as a card', !!card && /which size/.test(card.question));
    check('Phone: answer reaches the panel', (await act({ action: 'question', id: card.id, text: 'large' })).ok && (await pq) === 'large');
    check('Phone: the window card stops waiting', await waitFor(`[...document.querySelectorAll('.panel[data-id="gemini"] .msg.question')].pop().textContent.includes('You (phone): large')`));
    check('Phone: answering twice is refused', (await act({ action: 'question', id: card.id, text: 'x' })).ok === false);
    // a delete card denied on the phone
    const pr = max.tool('PowerShell', { command: `Remove-Item "${P('P1\\media\\phone-test.mp4')}"` }, () => {});
    await sleep(300);
    s = await state();
    const ap = s.pending.find((c) => c.type === 'approval');
    check('Phone: OK card shows with the command', !!ap && /Remove-Item/.test(ap.command));
    await act({ action: 'approval', id: ap.id, allow: false, note: 'not from the phone test' });
    check('Phone: Deny on the phone denies it', (await pr).behavior === 'deny');
    check('Phone: no cards left', (await state()).pending.length === 0);
    max.endTurn();
    check('Phone: a task without a mode, or mode 1 for an unknown product, is refused', (await act({ action: 'task', text: 'x' })).ok === false && (await act({ action: 'task', mode: 'production', product: 'P99_New', text: 'x' })).ok === false);
  check('Phone: gets the modes and the open products', (await state()).work.modes.length === 4 && (await state()).work.products.map((p) => p.id).join() === 'P1,P4_Ready');
  check('Phone: other actions refused', (await act({ action: 'set-failover', on: true })).ok === false && (await act({ action: 'send', panel: 'nobody', text: 'x' })).ok === false);
    // --- 12-16: the phone does everything the window does (same handlers, same refusals) ---
    s = await state();
    check('Phone: state has settings, teams, Flow, versions', !!s.settings && s.teams.length >= 3 && s.teams.some((t) => t.id === s.settings.teamMode) && typeof s.flow.connected === 'boolean' && Array.isArray(s.versions) && 'noLimit' in s.relay);
    check('Phone: page is an installable app (manifest, icons, service worker)', await (async () => {
      const html = await (await fetch(url)).text();
      const man = await fetch(url + 'manifest.webmanifest'), sw = await fetch(url + 'sw.js'), ic = await fetch(url + 'icon-192.png');
      const m = await man.json();
      return /rel="manifest"/.test(html) && m.display === 'standalone' && m.icons.length >= 2 && /javascript/.test(sw.headers.get('content-type')) && ic.headers.get('content-type') === 'image/png';
    })());
    check('Phone: no other file is served (only the listed extras)', (await fetch(url + '../phone.mjs')).status === 404 && (await fetch(url + 'phone.html')).status === 404 && (await fetch(url + 'img?p=' + encodeURIComponent(path.join(os.homedir(), '.ensemble', 'phone.json')))).status === 404);
    const lib = await fetch(url + 'library');
    check('Phone: trend library page is read-only (or not built yet)', lib.status === 404 || /connect-src 'none'/.test(lib.headers.get('content-security-policy') || ''));
    check('Phone: no Flow screenshot yet = 404', (await fetch(url + 'flowshot')).status === 404);
    // risky switches: refused without the phone's confirm, then on and off again
    check('Phone: Auto-approve ON without confirm is refused', (await act({ action: 'switch', name: 'autoApprove', on: true })).ok === false && (await state()).settings.autoApprove === false);
    check('Phone: Auto-approve ON with confirm, window follows', (await act({ action: 'switch', name: 'autoApprove', on: true, sure: true })).ok && (await state()).settings.autoApprove === true && await waitFor(`document.getElementById('autoApprove').checked`));
    check('Phone: Auto-approve OFF needs no confirm', (await act({ action: 'switch', name: 'autoApprove', on: false })).ok && (await state()).settings.autoApprove === false && await waitFor(`!document.getElementById('autoApprove').checked`));
    check('Phone: No turn limit needs confirm, then on and off', (await act({ action: 'switch', name: 'noLimit', on: true })).ok === false
      && (await act({ action: 'switch', name: 'noLimit', on: true, sure: true })).ok && (await state()).relay.noLimit === true
      && (await act({ action: 'switch', name: 'noLimit', on: false })).ok && (await state()).relay.noLimit === false);
    { const was = (await state()).settings.flowAsk;
      check('Phone: Flow cards switch', (await act({ action: 'switch', name: 'flowAsk', on: !was })).ok && (await state()).settings.flowAsk === !was && (await act({ action: 'switch', name: 'flowAsk', on: was })).ok); }
    check('Phone: unknown switch, team, model are refused', (await act({ action: 'switch', name: 'phone', on: false })).ok === false
      && (await act({ action: 'team', mode: 'nope' })).ok === false && (await act({ action: 'model', panel: 'max', model: 'not-a-model' })).ok === false);
    check('Phone: same team mode = no restart', await (async () => { const r = await act({ action: 'team', mode: s.settings.teamMode }); return r.ok && !r.restart; })());
    { const t = s.teams.find((x) => x.id === s.settings.teamMode), r = await act({ action: 'swap' });
      if (t.fixedLead) check('Phone: Swap refused in a fixed-lead mode', r.ok === false && /stays the lead/.test(r.error));
      else { const lead2 = (await state()).lead; check('Phone: Swap roles, then back', r.ok !== false && lead2 !== s.lead && (await act({ action: 'swap' })).ok !== false && (await state()).lead === s.lead, `${s.lead} -> ${lead2}`); } }
    check('Phone: empty Redirect refused', (await act({ action: 'redirect', text: '  ' })).ok === false);
    // history
    const hl = await act({ action: 'history' });
    check('Phone: History list has the current session', hl.ok && hl.list.some((x) => x.id === hl.current));
    const hs = await act({ action: 'history-load', id: hl.current });
    check('Phone: History session reads back', hs.ok && hs.session.current && hs.session.entries.some((e) => e.kind === 'question'));
    check('Phone: bad session ids refused', (await act({ action: 'history-load', id: '../../.ensemble/phone' })).ok === false && (await act({ action: 'history-export', id: 'C:\\x' })).ok === false);
    check('Phone: History search finds the answer', (await act({ action: 'history-search', text: 'which size' })).hits.some((h) => h.id === hl.current));
    const ex = await act({ action: 'history-export', id: hl.current });
    check('Phone: Export gives the Markdown to the phone', ex.ok && /\.md$/.test(ex.name) && /which size/.test(ex.markdown));
    check('Phone: continuing the current session is refused', (await act({ action: 'history-continue', id: hl.current })).ok === false);
    // usage log
    const ul = await act({ action: 'usage-log', range: 'week' }), ub = await act({ action: 'usage-log', range: '../x' });
    check('Phone: Usage log (bad range = this session)', ul.ok && ul.range === 'week' && ub.ok && ub.range === 'session');
    // Free AI providers: no key ever goes out, a new one can be pasted
    const pv = await act({ action: 'providers' });
    check('Phone: providers listed without keys', pv.ok && pv.providers.length >= 3 && !/"apiKey"\s*:/.test(JSON.stringify(pv)));
    const pk = await act({ action: 'provider-update', id: 'groq', key: 'gsk_E2E_TEST_ONLY_KEY_123' });
    check('Phone: a pasted key is saved but never sent back', pk.ok && pk.providers.find((p) => p.id === 'groq').hasKey && !JSON.stringify(pk).includes('E2E_TEST_ONLY') && !JSON.stringify(await state()).includes('E2E_TEST_ONLY'));
    const pe = await act({ action: 'provider-update', id: 'groq', key: '' });
    check('Phone: an empty key does not remove the saved one', pe.ok && pe.providers.find((p) => p.id === 'groq').hasKey);
    check('Phone: provider on/off + order', (await act({ action: 'provider-update', id: 'groq', enabled: true })).providers.find((p) => p.id === 'groq').enabled
      && (await act({ action: 'provider-order', order: ['groq', 'ollama'] })).order[0] === 'groq' && (await act({ action: 'provider-update', id: 'groq', enabled: false })).ok);
    check('Phone: unknown provider refused', (await act({ action: 'provider-update', id: 'evil', enabled: true })).ok === false && (await act({ action: 'provider-test', id: '../x' })).ok === false);
    // Tailscale Serve: once on, a plain local request is refused; Serve's identity header lets it in; Funnel never
    const sv = await js(`window.tandem.setPhoneServe(true, false)`);
    check('Phone: Serve switch shows the serve command', sv.serve.on && /^tailscale serve --bg --https=443 http:\/\/127\.0\.0\.1:\d+$/.test(sv.serve.command));
    const tsH = { 'Tailscale-User-Login': 'owner@example.com', 'X-Forwarded-For': '100.101.102.103' };
    check('Phone: Serve on: plain 127.0.0.1 refused (403)', (await fetch(url + 'state')).status === 403);
    check('Phone: Serve on: Tailscale identity let in', (await fetch(url + 'state', { headers: tsH })).status === 200);
    check('Phone: Serve on: Funnel refused', (await fetch(url + 'state', { headers: { ...tsH, 'Tailscale-Funnel-Request': '?1' } })).status === 403);
    check('Phone: Serve on: a forwarded internet address refused', (await fetch(url + 'state', { headers: { ...tsH, 'X-Forwarded-For': '8.8.8.8' } })).status === 403);
    await js(`window.tandem.setPhoneServe(false, false)`);
    check('Phone: Serve off again: local request works', (await fetch(url + 'state')).status === 200);
    // 📎 attachments (12-16): upload from the phone (phoneAtt: kept for the task check after Failover), then a message and a task with the files
    {
      const ATT = path.join(path.dirname(PRODUCTS), '_attachments');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
      const up = async (name, body, headers = {}, u = url) => fetch(u + 'upload?name=' + encodeURIComponent(name), { method: 'POST', body, headers });
      const u1 = await (await up('box photo.png', png)).json();
      check('Phone 📎: upload saved into _attachments\\<day>\\', u1.ok && u1.path.startsWith(ATT + path.sep) && fs.readFileSync(u1.path).equals(png) && u1.kind === 'image', JSON.stringify(u1).slice(0, 200));
      const u2 = await (await up('box photo.png', png)).json();
      check('Phone 📎: same name again = "(2)", never overwritten', u2.ok && /box photo \(2\)\.png$/.test(u2.path));
      check('Phone 📎: a program is refused', (await (await up('setup.exe', Buffer.from('MZ'))).json()).ok === false);
      check('Phone 📎: over 25 MB refused (413)', (await up('big.bin', Buffer.alloc(25 * 1024 * 1024 + 1))).status === 413);
      check('Phone 📎: wrong secret = 404', (await up('x.png', png, {}, url.replace(/\/[^/]+\/$/, '/wrongtoken/'))).status === 404);
      await js(`window.tandem.setPhoneServe(true, false)`);
      check('Phone 📎: Serve on, no Tailscale header = 403', (await up('x.png', png)).status === 403);
      check('Phone 📎: Serve on, with the Tailscale header = saved', (await (await up('ts.png', png, tsH)).json()).ok === true);
      await js(`window.tandem.setPhoneServe(false, false)`);
      const n0 = max.received.length;
      const sr = await act({ action: 'send', panel: 'max', text: 'E2E: look at this photo', attachments: [u1.path] });
      const got = max.received[n0] || '', imgs = max.receivedImages[n0] || [];
      check('Phone 📎: the panel gets the path note', sr.ok && got.includes('E2E: look at this photo') && got.includes(`[Attached by the user: ${u1.path} (image,`) && /Read tool/.test(got), got.slice(-200));
      check('Phone 📎: a Claude panel also gets the picture itself', imgs.length === 1 && imgs[0].type === 'image' && imgs[0].source.media_type === 'image/png' && Buffer.from(imgs[0].source.data, 'base64').equals(png));
      check('Phone 📎: a file outside _attachments is refused', (await act({ action: 'send', panel: 'max', text: 'x', attachments: [P('P1\\01_docs\\PLAN.md')] })).ok === false
        && (await act({ action: 'send', panel: 'max', text: 'x', attachments: [path.join(ATT, '..', 'PRODUCTS', 'P1', '01_docs', 'PLAN.md')] })).ok === false);
      const g0 = gemini.received.length;
      check('Phone 📎: Gemini gets the path note only', (await act({ action: 'send', panel: 'gemini', text: 'E2E gemini file', attachments: [u2.path] })).ok && gemini.received[g0]?.includes(u2.path) && !(gemini.receivedImages[g0] || []).length);
      max.endTurn(); gemini.endTurn(); await sleep(300); await act({ action: 'stop' });
      phoneAtt = u1.path; // the task with a file runs after Failover (a task here would change the task those checks expect)
      const ss = await state();
      check('Phone 📎: History keeps the files with the message', ss.entries.some((e) => e.kind === 'user' && e.files?.[0]?.path === u1.path));
      check('Phone 📎: the picture preview is served', (await fetch(url + 'img?p=' + encodeURIComponent(u1.path))).status === 200);
      // the window: drop a file on a panel, and on the Task box
      const dropJs = (sel, name) => `(async () => { const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([137,80,78,71])], ${JSON.stringify(name)}, { type: 'text/plain' }));
        const el = document.querySelector(${JSON.stringify(sel)}); el.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true })); el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })); return true; })()`;
      await js(dropJs('.panel[data-id="gemini"]', 'notes for gemini.txt'));
      check('Window 📎: a dropped file shows as a chip in the panel', await waitFor(`!!document.querySelector('.panel[data-id="gemini"] .att-chips .att-chip.ok') && /notes for gemini\\.txt/.test(document.querySelector('.panel[data-id="gemini"] .att-chips').textContent)`));
      const g1 = gemini.received.length;
      await js(`{ const p = document.querySelector('.panel[data-id="gemini"]'); p.querySelector('.composer textarea').value = 'E2E window file'; p.querySelector('.composer').requestSubmit(); } 0`);
      check('Window 📎: sent with the message, chip in the chat, box emptied', await waitFor(`!!document.querySelector('.panel[data-id="gemini"] .msg.user .att-sent') && document.querySelector('.panel[data-id="gemini"] .att-chips').hidden`)
        && (gemini.received[g1] || '').includes('notes for gemini.txt') && (gemini.received[g1] || '').includes('_attachments'));
      await js(dropJs('#taskForm', 'brief.md'));
      check('Window 📎: a file dropped on the Task box shows as a chip', await waitFor(`!document.getElementById('taskAtt').hidden && /brief\\.md/.test(document.getElementById('taskAtt').textContent)`));
      await js(`{ const x = document.querySelector('#taskAtt .ax'); x.click(); } 0`);
      check('Window 📎: a chip can be removed before sending', await waitFor(`document.getElementById('taskAtt').hidden`));
      gemini.endTurn(); await act({ action: 'stop' });
    }
    // the page itself at phone size: every view opens, no errors
    {
      const pw = new BrowserWindow({ show: false, width: 375, height: 812, useContentSize: true, webPreferences: { partition: 'e2e-phone', offscreen: true } });
      const errs = [];
      pw.webContents.on('console-message', (_e, level, m) => { if (level >= 3) errs.push(m); });
      await pw.loadURL(url);
      const pjs = (c) => pw.webContents.executeJavaScript(c);
      const ready = async (c) => { for (let i = 0; i < 40; i++) { if (await pjs(c)) return true; await sleep(150); } return false; };
      check('Phone page: loads and shows the panels', await ready(`document.querySelectorAll('#chips .chip[data-f]').length === 3 && !!document.getElementById('relayChip') && document.getElementById('conn').classList.contains('on')`));
      check('Phone page: fits 375 px (no sideways scroll)', await pjs(`document.documentElement.scrollWidth <= 376 && document.getElementById('feed').scrollWidth <= document.getElementById('feed').clientWidth + 1`));
      const views = ['menu', 'team', 'settings', 'history', 'usage', 'providers', 'flow', 'tune', 'versions', 'panels', 'relay'];
      const okViews = [];
      for (const v of views) {
        await pjs(`document.getElementById('menuBtn').click(); ${v === 'menu' ? '' : `document.querySelector('[data-go="${v}"]').click();`} 0`);
        if (await ready(`!document.getElementById('sheet').hidden && document.getElementById('sbody').textContent.length > 20 && !/Loading…$/.test(document.getElementById('sbody').textContent.trim()) && document.documentElement.scrollWidth <= 376 && [...document.querySelectorAll('#sbody *')].every((x) => x.getBoundingClientRect().right <= 376)`)) okViews.push(v);
        if (process.env.PHONE_SHOTS) await sleep(400);
        if (process.env.PHONE_SHOTS) fs.writeFileSync(path.join(process.env.PHONE_SHOTS, `phone-${v}.png`), (await pw.webContents.capturePage()).toPNG());
        await pjs(`document.getElementById('sclose').click(); 0`);
      }
      check('Phone page: every view opens at 375 px', okViews.length === views.length, `opened: ${okViews.join(', ')}`);
      await pjs(`document.querySelector('#chips [data-f="max"]').click(); 0`);
      check('Phone page: a panel pill filters the chat to that panel', await ready(`document.querySelector('#chips [data-f="max"]').classList.contains('sel') && document.getElementById('sheet').hidden`));
      await pjs(`document.querySelector('#chips [data-f="max"]').click(); 0`);
      check('Phone page: a second tap shows its meters, model and its own Stop', await ready(`!document.getElementById('sheet').hidden && /Stop Max/.test(document.getElementById('sbody').textContent) && /5 h/.test(document.getElementById('sbody').textContent)`));
      if (process.env.PHONE_SHOTS) { await sleep(400); fs.writeFileSync(path.join(process.env.PHONE_SHOTS, 'phone-panel.png'), (await pw.webContents.capturePage()).toPNG()); }
      await pjs(`document.getElementById('sclose').click(); document.querySelector('#chips [data-f="all"]').click(); 0`);
      if (process.env.PHONE_SHOTS) { await sleep(400); fs.writeFileSync(path.join(process.env.PHONE_SHOTS, 'phone-chat.png'), (await pw.webContents.capturePage()).toPNG()); }
      // 12-16 UI pass: folded steps, sessions with chips in ☰, the big Allow / Answer cards, a long paste as a .txt
      {
        check('Phone page: tool steps fold into one "Worked for …" line', await ready(`document.querySelectorAll('#feed details.act').length > 0 && !document.querySelector('#feed > details.tool') && [...document.querySelectorAll('#feed details.act')].some((d) => /Worked for .* step/.test(d.textContent))`));
        await pjs(`document.getElementById('menuBtn').click(); 0`);
        check('Phone page: ☰ lists the sessions with a status chip', await ready(`!!document.querySelector('#msess .hitem .schip') && /Done|Running|Paused|Approval|Question/.test(document.querySelector('#msess .schip').textContent)`));
        await pjs(`document.getElementById('sclose').click(); 0`);
        const prC = max.tool('PowerShell', { command: `Remove-Item "${P('P1\\media\\phone-card.mp4')}"` }, () => {});
        check('Phone card: one big full-width Allow, Deny under it, the note behind "Add a note"', await ready(`(()=>{const c=document.querySelector('#cards .card:not(.q)'); if (!c) return false; const a=c.querySelector('[data-a="allow"]').getBoundingClientRect(), d=c.querySelector('[data-a="deny"]').getBoundingClientRect(), w=c.getBoundingClientRect();
          return a.width >= w.width - 34 && a.height >= 48 && d.top >= a.bottom && d.width >= w.width - 34 && c.querySelector('input').hidden && !!c.querySelector('[data-note]') && !/session/i.test(c.textContent.replace(/Remove-Item[^\\n]*/, ''))})()`));
        await pjs(`document.querySelector('#cards .card:not(.q) [data-note]').click(); 0`);
        check('Phone card: "Add a note" opens the note field', await pjs(`!document.querySelector('#cards .card:not(.q) input').hidden`));
        await pjs(`{ const c=document.querySelector('#cards .card:not(.q)'); c.querySelector('input').value='phone note'; c.querySelector('[data-a="deny"]').click(); } 0`);
        const rC = await prC;
        check('Phone card: Deny with the note reaches the panel', rC.behavior === 'deny' && /phone note/.test(rC.message));
        max.endTurn();
        const pqC = askQuestion('gemini', 'E2E phone: big answer button?');
        check('Phone question: a big Answer button, Skip under it', await ready(`(()=>{const c=document.querySelector('#cards .card.q'); if (!c) return false; const a=c.querySelector('[data-a="answer"]').getBoundingClientRect(), s=c.querySelector('[data-a="skip"]').getBoundingClientRect(); return a.height >= 48 && s.top >= a.bottom && a.width >= c.getBoundingClientRect().width - 34})()`));
        await pjs(`{ const c=document.querySelector('#cards .card.q'); c.querySelector('textarea').value='yes'; c.querySelector('[data-a="answer"]').click(); } 0`);
        check('Phone question: the answer comes back', (await pqC) === 'yes');
        const bigP = 'phone paste\n'.repeat(3000).slice(0, 34 * 1024);
        const prevented = await pjs(`(()=>{const m=document.getElementById('msg'); const dt=new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(bigP)}); const ev=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}); m.dispatchEvent(ev); return ev.defaultPrevented})()`);
        check('Phone paste: a long paste goes up as a .txt chip "Pasted text"', prevented === true && await ready(`(()=>{const c=document.querySelector('#att .achip'); return !!c && /Pasted text/.test(c.textContent) && !c.classList.contains('err') && !/%/.test(c.textContent)})()`));
        await pjs(`document.querySelector('#att .achip .ax').click(); 0`);
      }
      // 12-16 busy screen: a waiting question, the relay paused, No turn limit on, and a 2,000-character prompt,
      // at 360 and 375 px, with and without the on-screen keyboard (the page shrinks to the space above it)
      {
        await act({ action: 'switch', name: 'noLimit', on: true, sure: true });
        await act({ action: 'pause' });
        const pq2 = askQuestion('gemini', 'E2E phone: which colour for the box?');
        const long = ('Make three stills of the box on a kitchen table, morning light, then a 6 second video. ').repeat(23).slice(0, 2000);
        await ready(`document.querySelectorAll('#cards .card').length === 1`);
        const out = process.env.PHONE_SHOTS ? path.join(process.env.PHONE_SHOTS, 'declutter') : '';
        if (out) fs.mkdirSync(out, { recursive: true });
        const tag = process.env.PHONE_LABEL || 'after';
        const fits = [];
        for (const w of [360, 375]) for (const h of [780, 400]) {
          pw.setContentSize(w, h); await sleep(350);
          await pjs(`{ const m = document.getElementById('msg'); m.value = ${JSON.stringify(long)}; m.dispatchEvent(new Event('input')); m.focus(); } 0`);
          await sleep(250);
          fits.push([w, h, await pjs(`(() => { const W = innerWidth, H = innerHeight, r = (id) => document.getElementById(id)?.getBoundingClientRect();
            const s = r('sendBtn'), m = r('msg');
            return s.left >= 0 && s.right <= W + 0.5 && s.top >= 0 && s.bottom <= H + 0.5 && m.right <= s.left + 0.5 && m.height <= H * 0.42 + 2 && m.width >= 120
              && document.documentElement.scrollWidth <= W + 1; })()`)]);
          if (out) fs.writeFileSync(path.join(out, `${tag}-${w}${h < 500 ? '-keyboard' : ''}.png`), (await pw.webContents.capturePage()).toPNG());
        }
        check('Phone page: a 2,000-character prompt keeps Send in view, box ≤ 40 % high (360/375 px, keyboard open too)', fits.every((x) => x[2]), JSON.stringify(fits));
        if (process.env.T3UI_SHOTS) { // an OK card and a question waiting, at 360 px
          const prT = max.tool('PowerShell', { command: `Remove-Item "${P('P1\\media\\t3-shot.mp4')}"` }, () => {});
          await pjs(`{ const m = document.getElementById('msg'); m.value = ''; m.dispatchEvent(new Event('input')); m.blur(); } 0`);
          pw.setContentSize(360, 780); await ready(`document.querySelectorAll('#cards .card').length === 2`); await sleep(400);
          fs.writeFileSync(path.join(process.env.T3UI_SHOTS, `phone-360-${process.env.T3UI_LABEL || 'after'}.png`), (await pw.webContents.capturePage()).toPNG());
          const apT = (await state()).pending.find((c) => c.type === 'approval');
          await act({ action: 'approval', id: apT.id, allow: false }); await prT; max.endTurn();
        }
        pw.setContentSize(375, 812); await sleep(200);
        await pjs(`{ const m = document.getElementById('msg'); m.value = ''; m.dispatchEvent(new Event('input')); } 0`);
        const q2 = (await state()).pending.find((c) => c.type === 'question');
        await act({ action: 'question', id: q2.id, text: 'red' }); await pq2;
        await act({ action: 'resume' });
        await act({ action: 'switch', name: 'noLimit', on: false });
      }
      check('Phone page: no script errors', errs.length === 0, errs.join(' | ').slice(0, 300));
      pw.destroy();
    }
    await shot('16b-phone-window');
    // 12-22 the direct entrance, whole journey in a real browser: switch on, code, simulated fingerprint, app, lock, unlock, files, removal
    {
      await js("{ const c=document.getElementById('directOn'); c.checked=true; c.dispatchEvent(new Event('change')); } 0");
      check('Direct phone: one switch shows a code to scan', await waitFor("!!document.querySelector('#directBox .dqr svg')"));
      await shot('16c-phone-direct');
      const info = await js("window.tandem.direct('info')");
      const dw = new BrowserWindow({ show: false, width: 375, height: 812, useContentSize: true, webPreferences: { partition: 'e2e-direct', offscreen: true } });
      const derr = []; dw.webContents.on('console-message', (_e, level, m) => { if (level >= 3 && !/401|403/.test(m)) derr.push(m); });
      const djs = (c) => dw.webContents.executeJavaScript(c, true);
      const dready = async (c) => { for (let i = 0; i < 60; i++) { try { if (await djs(c)) return true; } catch {} await sleep(150); } return false; };
      const snap = async (n) => { if (process.env.PHONE_SHOTS) { await sleep(400); fs.writeFileSync(path.join(process.env.PHONE_SHOTS, n + '.png'), (await dw.webContents.capturePage()).toPNG()); } };
      await dw.loadURL(info.address + '/');
      check('Direct phone: an unknown phone sees only how to connect', await dready("/not connected/.test(document.body.textContent) && document.getElementById('go').hidden"));
      const dbg = dw.webContents.debugger; dbg.attach('1.3'); await dbg.sendCommand('WebAuthn.enable');
      await dbg.sendCommand('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
      const code = ctx.directPairUrl();
      await dw.loadURL('about:blank'); await dw.loadURL(code);
      check('Direct phone: scanning offers "Connect this phone", code gone from the address', await dready("document.getElementById('go').textContent === 'Connect this phone' && !location.hash"));
      await snap('direct-connect');
      await djs("document.getElementById('go').click(); 0");
      check('Direct phone: fingerprint opens Ensemble', await dready("document.getElementById('conn')?.classList.contains('on') && !document.getElementById('filesBtn').hidden"));
      check('Direct phone: the PC lists the phone', await waitFor("/Connected phones/.test(document.getElementById('directBox').textContent) && !document.querySelector('#directBox .dqr')"));
      check('Direct phone: simple screen (pills and lists folded, no sideways scroll)', await djs("getComputedStyle(document.getElementById('chips')).display==='none' && getComputedStyle(document.getElementById('cmeta')).display==='none' && document.documentElement.scrollWidth <= 376 && ['menuBtn','filesBtn','sendBtn'].every((i)=>document.getElementById(i).getBoundingClientRect().height>=48)"));
      await snap('direct-chat');
      await djs("document.getElementById('toBtn').click(); document.getElementById('modeBtn').click(); 0");
      check('Direct phone: the To line and the title open the rest', await dready("getComputedStyle(document.getElementById('chips')).display!=='none' && getComputedStyle(document.getElementById('cmeta')).display!=='none' && document.documentElement.scrollWidth <= 376"));
      await snap('direct-open'); await djs("document.getElementById('toBtn').click(); document.getElementById('modeBtn').click(); 0");
      await djs("document.getElementById('filesBtn').click(); 0");
      check('Direct phone: Files opens Downloads', await dready("document.getElementById('stitle').textContent==='Downloads' && document.querySelectorAll('#sbody .frow').length > 0"));
      await snap('direct-files');
      await djs("document.getElementById('sclose').click(); document.getElementById('menuBtn').click(); 0"); await dready("!!document.querySelector('[data-size-set=huge]')"); await djs("document.querySelector('[data-size-set=huge]').click(); 0");
      check('Direct phone: extra large text still fits', await dready("document.documentElement.dataset.size==='huge' && document.documentElement.scrollWidth <= 376 && document.getElementById('sbody').scrollWidth <= document.getElementById('sbody').clientWidth + 1"));
      await snap('direct-menu-huge');
      await djs("document.getElementById('sclose').click(); 0"); await snap('direct-chat-huge'); await djs("document.getElementById('menuBtn').click(); document.querySelector('[data-size-set=normal]').click(); window.__old = 1; document.getElementById('lockNow').click(); 0");
      check('Direct phone: Lock, then the fingerprint opens it again', await dready("!window.__old && document.getElementById('conn')?.classList.contains('on')"));
      await js("window.confirm=()=>true; document.querySelector('#directBox [data-rm]').click(); 0");
      check('Direct phone: Remove on the PC locks the phone out', await dready("!!document.getElementById('go') && !document.getElementById('feed')"));
      check('Direct phone: no script errors', derr.length === 0, derr.join(' | ').slice(0, 300));
      dw.destroy();
      await js("{ const c=document.getElementById('directOn'); c.checked=false; c.dispatchEvent(new Event('change')); } 0");
      check('Direct phone: switched off, the entrance is closed', await waitFor("/Nothing can be reached/.test(document.getElementById('directBox').textContent)") && !(await fetch(info.address + '/').then(() => true, () => false)));
    }
    await js(`{ const c=document.getElementById('phoneOn'); c.checked=false; c.dispatchEvent(new Event('change')); } 0`);
    await sleep(300);
    check('Phone: switched off = nothing listens', await fetch(url).then(() => false, () => true));
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 0`);
    await click('#stopAll');
  }

  // ---------- Session 4: saved history ----------
  const { HISTORY, history, relay } = ctx;
  const histFiles = () => fs.readdirSync(HISTORY).filter((f) => f.endsWith('.json'));
  const readS = (id) => JSON.parse(fs.readFileSync(path.join(HISTORY, id + '.json'), 'utf8'));
  const sendIn = (panel, text) => js(`(()=>{const p=document.querySelector('.panel[data-id="${panel}"]'); p.querySelector('textarea').value=${JSON.stringify(text)}; p.querySelector('.composer').requestSubmit(); return 0})()`);

  // 17. Everything so far was saved as one session file
  await sendIn('gemini', 'E2E direct note about a zebra');
  await sleep(500);
  await click('#stopAll');
  await sleep(300);
  history.flush();
  check('History: one JSON file for this session', histFiles().length === 1, histFiles().join(','));
  const id1 = history.s.id;
  const s1 = readS(id1);
  const kinds = new Set(s1.entries.map((e) => e.kind));
  check('History: title = first task', s1.title === 'Research: E2E task: ping pong', s1.title);
  check('History: tasks, roles, turn count saved', s1.tasks.length === 3 && kinds.has('roles') && s1.relay && s1.relay.turn > 0, `${s1.tasks.length} tasks, relay ${JSON.stringify(s1.relay)}`);
  check('History: messages, partner messages, relay, tool cards saved', ['task', 'assistant', 'incoming', 'relayed', 'tool', 'result', 'user'].every((k) => kinds.has(k)), [...kinds].join(','));
  check('History: engine session ids saved', /^fake-sess-max/.test(s1.panels.max.engineSessionId) && /^fake-sess-gemini/.test(s1.panels.gemini.engineSessionId));
  const appr = s1.entries.filter((e) => e.kind === 'approval');
  check('History: cards with their outcomes (approved / denied + note / allowed)',
    appr.some((e) => /PLAN_v2/.test(e.path) && e.outcome === 'allowed') && appr.some((e) => /PLAN_v3/.test(e.path) && e.outcome === 'denied' && e.note === 'not now') && appr.some((e) => e.tool === 'PowerShell' && e.outcome === 'allowed'));
  check('History: question + answer, red alert, lock saved', s1.entries.some((e) => e.kind === 'question' && e.answer === 'blue') && kinds.has('red-alert') && kinds.has('lock-blocked'));
  check('History: typed panel message saved', s1.entries.some((e) => e.kind === 'user' && e.panel === 'gemini' && /zebra/.test(e.text)));
  check('History: folder is outside the sandbox Downloads', !path.resolve(HISTORY).toLowerCase().startsWith(path.resolve(ctx.DOWNLOADS).toLowerCase() + path.sep));

  // 18. History window: list, New session
  await click('#historyBtn');
  check('History window opens with this session marked "now"', await waitFor(`!document.getElementById('historyView').hidden && document.querySelectorAll('#histItems .hitem').length===1 && /now/.test(document.querySelector('#histItems .hitem').textContent)`));
  await click('#histNew');
  check('New session: window closes, panels cleared with a note', await waitFor(`document.getElementById('historyView').hidden && [...document.querySelectorAll('.panel .log')].every(l=>l.children.length===1 && /New session started/.test(l.textContent))`));
  check('New session: engines start a fresh conversation', !max.sessionId && !gemini.sessionId && history.s.id !== id1);
  check('New session: turn counter reset', await waitFor(`/Turn 0 \\/ 12/.test(document.getElementById('turns').textContent)`));
  await submit('task', 'taskForm', 'Second session about giraffes');
  await waitFor(`/Turn [3-9]/.test(document.getElementById('turns').textContent)`);
  await click('#stopAll');
  await sleep(400);
  history.flush();
  const id2 = history.s.id;
  check('New session: saved as a second file', histFiles().length === 2 && readS(id2).title === 'Research: Second session about giraffes');
  check('New session: first file untouched', !JSON.stringify(readS(id1)).includes('giraffes'));

  // 18b. 12-16 UI pass (layout ideas from T3 Code): sidebar, folded activity, composer, right-side area, big pastes
  {
    const chip = `document.querySelector('#sbList .sbrow.now .schip')?.textContent`;
    const lastAct = (id) => `[...document.querySelectorAll('.panel[data-id="${id}"] .log > details.activity')].pop()`;
    const [w0, h0] = win.getSize();
    await js(`localStorage.removeItem('ensemble.sidebar'); 0`);
    win.setSize(1150, h0); await sleep(350);
    check('Sidebar: hidden by default under 1200 px', await js(`getComputedStyle(document.getElementById('sidebar')).display === 'none'`));
    win.setSize(1500, h0); await sleep(350);
    check('Sidebar: shown by default at 1500 px', await js(`getComputedStyle(document.getElementById('sidebar')).display !== 'none'`));
    await click('#sideToggle');
    check('Sidebar: the ☰ toggle hides it and remembers that', await js(`getComputedStyle(document.getElementById('sidebar')).display === 'none' && localStorage.getItem('ensemble.sidebar') === '0'`));
    await click('#sideToggle');
    await js(`window.tandem.relayResume()`); // STOP above left the relay paused (that shows as Paused)
    await js(`sbRefresh()`);
    check('Sidebar: both sessions, newest first, the current one marked, the old one Done', await waitFor(`(()=>{const r=[...document.querySelectorAll('#sbList .sbrow')]; return r.length===2 && r[0].classList.contains('now') && /giraffes/.test(r[0].textContent) && /ping pong/.test(r[1].textContent) && /Done/.test(r[1].textContent) && /now|min/.test(r[0].textContent)})()`));
    check('Sidebar chip: Done when idle', await waitFor(`${chip} === 'Done'`, 3000));
    // a running turn: one folded line with a live timer, Stop in place of Send
    const rd1 = await max.tool('Read', { file_path: P('P1\\01_docs\\PLAN.md') });
    check('Sidebar chip: Running while a panel works', rd1.behavior === 'allow' && await waitFor(`${chip} === 'Running'`, 3000));
    check('Activity: the step folds into ONE running line, closed', await waitFor(`(()=>{const g=${lastAct('max')}; return !!g && g.classList.contains('running') && /Working… 0:0\\d · 1 step/.test(g.querySelector('summary').textContent) && !g.open && !!g.querySelector('details.tool')})()`));
    const t1 = await js(`${lastAct('max')}.querySelector('summary').textContent`);
    await sleep(2200);
    const t2 = await js(`${lastAct('max')}.querySelector('summary').textContent`);
    check('Activity: the running timer ticks', t1 !== t2 && /Working… 0:0[1-9]/.test(t2), `${t1} → ${t2}`);
    check('Composer: Stop shows in place of Send while the panel works, inside the box', await js(`(()=>{const p=document.querySelector('.panel[data-id="max"]'), box=p.querySelector('.cbox').getBoundingClientRect(), s=p.querySelector('.interrupt'), r=s.getBoundingClientRect();
      return getComputedStyle(p.querySelector('.btn-send')).display==='none' && getComputedStyle(s).display!=='none' && r.width>0 && r.left>=box.left && r.right<=box.right && r.top>=box.top && r.bottom<=box.bottom})()`));
    await max.tool('Glob', { pattern: '*.md' });
    max.endTurn();
    check('Activity: turn over: "Worked for … · 2 steps", result line inside, still closed', await waitFor(`(()=>{const g=${lastAct('max')}; return !g.classList.contains('running') && /Worked for .+ · 2 steps/.test(g.querySelector('summary').textContent) && !!g.querySelector('.result-line') && !g.open})()`));
    check('Activity: no loose tool or result lines in the logs', await js(`!document.querySelector('#panels .log > details.tool, #panels .log > .result-line')`));
    await js(`${lastAct('max')}.querySelector('summary').click(); 0`);
    check('Activity: a click opens it to the steps', await waitFor(`(()=>{const g=${lastAct('max')}; return g.open && g.querySelector('details.tool').getBoundingClientRect().height > 0})()`, 2000));
    check('Sidebar chip: Done again after the turn', await waitFor(`${chip} === 'Done'`, 3000));
    check('Composer: 📎, the model chip and ↑ sit inside one box, Stop hidden (every panel)', await js(`[...document.querySelectorAll('#panels > .panel')].every((p)=>{const box=p.querySelector('.cbox').getBoundingClientRect();
      return ['textarea','.attbtn','.model','.btn-send'].every((s)=>{const r=p.querySelector(s).getBoundingClientRect(); return r.width>0 && r.left>=box.left-0.5 && r.right<=box.right+0.5 && r.top>=box.top-0.5 && r.bottom<=box.bottom+0.5}) && getComputedStyle(p.querySelector('.interrupt')).display==='none' && !p.querySelector('.panel-head .model')})`));
    check('Task box: mode and product chips, 📎 and ↑ inside it', await js(`(()=>{const box=document.getElementById('taskForm').getBoundingClientRect(); return ['workMode','workProduct','task','taskAttBtn'].map((id)=>document.getElementById(id)).concat(document.querySelector('#taskForm .btn-send')).every((e)=>{const r=e.getBoundingClientRect(); return r.width>0 && r.left>=box.left && r.right<=box.right && r.top>=box.top && r.bottom<=box.bottom}) && document.querySelector('#taskForm .btn-send').querySelector('use').getAttribute('href')==='#i-up'})()`));
    // cards keep the chip on Approval / Question; Paused
    const apc = max.tool('PowerShell', { command: `Remove-Item "${P('P1\\media\\sb-chip.mp4')}"` }, () => {});
    check('Sidebar chip: Approval while an OK card waits', await waitFor(`${chip} === 'Approval'`, 3000));
    check('Activity: the OK card stays visible (not folded)', await js(`!![...document.querySelectorAll('.panel[data-id="max"] .log > .msg.approval')].pop()?.querySelector('.btn-no')`));
    await js(`[...document.querySelectorAll('.panel[data-id="max"] .msg.approval:not(.version)')].pop().querySelector('.btn-no').click(); 0`);
    await apc; max.endTurn();
    const qq = askQuestion('gemini', 'E2E sidebar: which shape?');
    check('Sidebar chip: Question while a question waits', await waitFor(`${chip} === 'Question'`, 3000));
    await js(`{ const q=[...document.querySelectorAll('.panel[data-id="gemini"] .msg.question')].pop(); q.querySelector('input').value='round'; q.querySelector('.btn-ok').click(); } 0`);
    await qq;
    await click('#pause');
    check('Sidebar chip: Paused while the relay is paused', await waitFor(`${chip} === 'Paused'`, 3000));
    await click('#pause');
    check('Sidebar chip: Done after Resume', await waitFor(`${chip} === 'Done'`, 3000));
    // click-through to the old session: read-only view with Continue, steps folded the same way
    await js(`document.querySelector('#sbList .sbrow:not(.now)').click(); 0`);
    check('Sidebar: a past session opens read-only in History, with Continue', await waitFor(`!document.getElementById('historyView').hidden && /ping pong/.test(document.getElementById('histTitle').textContent) && !document.getElementById('histContinue').disabled`));
    check('History view: tool steps folded the same way ("Worked for …")', await js(`document.querySelectorAll('#histLog > details.activity').length > 0 && !document.querySelector('#histLog > details.tool, #histLog > .result-line') && [...document.querySelectorAll('#histLog > details.activity')].every((g)=>/Worked for/.test(g.textContent))`));
    await click('#histClose');
    // right-side area: claude.ai, Files (read-only, Downloads only), Attachments, resize
    await click('#webBtn');
    check('Right area: Files opens it; there is no claude.ai page', await waitFor(`!document.getElementById('side').hidden && document.querySelector('#side .stab.on')?.dataset.tab==='files' && !document.querySelector('webview')`));
    const note = path.join(RESEARCH, 'viewer-note.md');
    fs.writeFileSync(note, '# Viewer test\nhello from the viewer');
    max.emit('assistant', { blocks: [{ type: 'text', text: 'Saved to `' + note + '`' }] });
    await waitFor(`!!document.querySelector('.panel[data-id="max"] code.fpath')`, 2000);
    await js(`[...document.querySelectorAll('.panel[data-id="max"] code.fpath')].pop().click(); 0`);
    check('Right area: a file path clicked in a chat opens in the Files tab', await waitFor(`document.querySelector('#side .stab.on')?.dataset.tab==='files' && /hello from the viewer/.test(document.getElementById('fvBody').textContent)`));
    const out = await js(`window.__openFile('C:\\\\Windows\\\\win.ini').then((r)=>({ ok: r.ok, err: document.getElementById('fvBody').textContent }))`);
    check('Right area: the Files viewer refuses a file outside Downloads', out.ok === false && /outside/i.test(out.err) && !/\[fonts\]/i.test(out.err), out.err);
    fs.mkdirSync(path.join(ctx.DOWNLOADS, '.ensemble'), { recursive: true }); fs.writeFileSync(path.join(ctx.DOWNLOADS, '.ensemble', 'x.json'), '{"k":1}');
    check('Right area: …and a login-folder name even inside Downloads', (await js(`window.__openFile(${JSON.stringify(path.join(ctx.DOWNLOADS, '.ensemble', 'x.json'))}).then((r)=>r.ok)`)) === false);
    await click('#side .stab[data-tab="att"]');
    check("Right area: the Attachments tab lists today's files", await waitFor(`/box photo\\.png/.test(document.getElementById('attList').textContent)`, 3000));
    const wBefore = await js(`document.getElementById('side').offsetWidth`);
    await js(`(()=>{const g=document.querySelector('#side .sresize'), r=g.getBoundingClientRect(), y=r.top+50, x=r.left+4;
      g.dispatchEvent(new PointerEvent('pointerdown',{pointerId:1,clientX:x,clientY:y,bubbles:true})); g.dispatchEvent(new PointerEvent('pointermove',{pointerId:1,clientX:x-120,clientY:y,bubbles:true})); g.dispatchEvent(new PointerEvent('pointerup',{pointerId:1,clientX:x-120,clientY:y,bubbles:true}));})()`);
    const wAfter = await js(`document.getElementById('side').offsetWidth`);
    check('Right area: dragging its edge resizes it; the width is remembered', Math.abs(wAfter - wBefore - 120) <= 4 && Math.abs(+(await js(`localStorage.getItem('ensemble.sideW')`)) - parseInt(await js(`document.getElementById('side').style.width`), 10)) <= 1, `${wBefore} → ${wAfter}`);
    await click('#sideClose');
    check('Right area: ✕ closes it', await js(`document.getElementById('side').hidden && !document.getElementById('webBtn').classList.contains('on')`));
    // a huge paste becomes a .txt attachment; Ctrl+Shift+V keeps it as text
    const pasteJs = (text, shift) => `(()=>{const ta=document.querySelector('.panel[data-id="gemini"] .composer textarea'); ta.focus();
      ${shift ? `ta.dispatchEvent(new KeyboardEvent('keydown',{key:'V',ctrlKey:true,shiftKey:true,bubbles:true}));` : ''}
      const dt=new DataTransfer(); dt.setData('text/plain', ${JSON.stringify(text)}); const ev=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}); ta.dispatchEvent(ev); return ev.defaultPrevented})()`;
    const big = 'paste line\n'.repeat(3724).slice(0, 40 * 1024);
    check('Paste: 40 KB of text becomes a chip "Pasted text · 40 KB"', (await js(pasteJs(big))) === true && await waitFor(`(()=>{const c=document.querySelector('.panel[data-id="gemini"] .att-chips .att-chip.ok'); return !!c && /Pasted text/.test(c.textContent) && /40 KB/.test(c.textContent)})()`));
    const pPath = await js(`document.querySelector('.panel[data-id="gemini"] .att-chips .att-chip.ok').title`);
    check('Paste: saved as a .txt with the attachment rules (in _attachments, all of it)', /\\_attachments\\\d{4}-\d\d-\d\d\\pasted-text-[\d-]+\.txt$/.test(pPath) && fs.readFileSync(pPath, 'utf8') === big, pPath);
    check('Paste: Ctrl+Shift+V pastes it as text instead (no chip)', (await js(pasteJs(big, true))) === false && (await js(`document.querySelectorAll('.panel[data-id="gemini"] .att-chips .att-chip').length`)) === 1);
    check('Paste: a small paste stays text', (await js(pasteJs('just a line'))) === false);
    const g0 = gemini.received.length;
    await js(`{ const p=document.querySelector('.panel[data-id="gemini"]'); p.querySelector('.composer textarea').value='E2E long paste'; p.querySelector('.composer').requestSubmit(); } 0`);
    check('Paste: the .txt goes with the message (path note)', await waitFor(`document.querySelector('.panel[data-id="gemini"] .att-chips').hidden`) && (gemini.received[g0] || '').includes(pPath));
    gemini.endTurn(); await click('#stopAll'); await sleep(300);
    win.setSize(w0, h0); await sleep(250);
  }

  // 19. List + search
  await click('#historyBtn');
  check('History list: both sessions, newest first', await waitFor(`(()=>{const it=[...document.querySelectorAll('#histItems .hitem')]; return it.length===2 && /giraffes/.test(it[0].textContent) && /ping pong/.test(it[1].textContent)})()`));
  await js(`{const i=document.getElementById('histSearch'); i.value='ZEBRA'; i.dispatchEvent(new Event('input'));} 0`);
  check('Search: finds the one session with "zebra" (any case), with a snippet', await waitFor(`(()=>{const it=[...document.querySelectorAll('#histItems .hitem')]; return it.length===1 && it[0].dataset.id===${JSON.stringify(id1)} && /zebra/i.test(it[0].querySelector('.snip mark')?.textContent||'')})()`, 3000));
  await click('#histItems .snip');
  check('Search: clicking the snippet opens that session at the match', await waitFor(`!!document.querySelector('#histLog .hit') && /zebra/.test(document.querySelector('#histLog .hit').textContent)`));
  await js(`{const i=document.getElementById('histSearch'); i.value='not now'; i.dispatchEvent(new Event('input'));} 0`);
  check('Search: card notes are searchable too', await waitFor(`document.querySelectorAll('#histItems .hitem').length===1`, 3000));
  await js(`{const i=document.getElementById('histSearch'); i.value=''; i.dispatchEvent(new Event('input'));} 0`);
  await waitFor(`document.querySelectorAll('#histItems .hitem').length===2`, 3000);

  // 20. Read-only view
  await click(`#histItems .hitem[data-id="${id1}"]`);
  check('View: shows the saved chat (task, denied card with note, answer)', await waitFor(`(()=>{const t=document.getElementById('histLog').textContent; return /ping pong/.test(t) && /Denied — not now/.test(t) && /You: blue/.test(t) && /Red alert/.test(t)})()`));
  check('View: read-only (no inputs or buttons in the chat)', await js(`document.querySelectorAll('#histLog input, #histLog textarea, #histLog button').length===0`));
  check('View: Continue offered (both conversations can be picked up)', await js(`!document.getElementById('histContinue').disabled && (document.getElementById('histMeta').textContent.match(/can pick up/g)||[]).length===2`));
  await shot('10-history');

  // 21. Export to Markdown
  await click('#histExport');
  const mdFile = path.join(outDir, `export-${id1}.md`);
  check('Export: Markdown file written', await waitFor(`/Saved:/.test(document.getElementById('histMsg').textContent)`) && fs.existsSync(mdFile));
  const mdText = fs.existsSync(mdFile) ? fs.readFileSync(mdFile, 'utf8') : '';
  check('Export: has title, tasks, messages, card outcomes, answer', /^# Ensemble session — Research: E2E task: ping pong/.test(mdText) && /## Tasks/.test(mdText) && /❌ denied \(note: not now\)/.test(mdText) && /You: blue/.test(mdText) && /zebra/.test(mdText) && /relay turn \d+\/\d+/.test(mdText));

  // 22. Continue the first session
  await click('#histContinue');
  check('Continue: window closes, old chat back in the panels', await waitFor(`document.getElementById('historyView').hidden && /ping pong/.test(document.querySelector('.panel[data-id="max"] .log').textContent) && /zebra/.test(document.querySelector('.panel[data-id="gemini"] .log').textContent)`));
  check('Continue: panels say they remember the conversation', await js(`[...document.querySelectorAll('.panel .msg.divider')].filter(d=>/remembers that conversation/.test(d.textContent)).length===2`));
  check('Continue: engines resume the saved conversations', max.sessionId === s1.panels.max.engineSessionId && gemini.sessionId === s1.panels.gemini.engineSessionId, `${max.sessionId} / ${gemini.sessionId}`);
  const sr = s1.relay;
  check('Continue: turn counter comes back', relay.turn === sr.turn && await waitFor(`document.getElementById('turns').textContent.startsWith('Turn ${sr.turn} /')`), await js(`document.getElementById('turns').textContent`));
  await sendIn('max', 'after continue: kiwi');
  await sleep(400);
  await click('#stopAll');
  await sleep(300);
  history.flush();
  check('Continue: new messages go into the same saved file', history.s.id === id1 && JSON.stringify(readS(id1)).includes('kiwi') && !JSON.stringify(readS(id2)).includes('kiwi') && histFiles().length === 2);
  check('Continue: max got the message on the resumed conversation', max.received.some((t) => t.endsWith('after continue: kiwi')));
  check('Continue: first message carries the "roles now" note', max.received.some((t) => /^\[Note from Ensemble: the user reopened this conversation[\s\S]*you \(Max\) are the LEAD[\s\S]*after continue: kiwi$/.test(t)));
  await click('#historyBtn');
  await waitFor(`document.querySelectorAll('#histItems .hitem').length===2`, 3000);
  await click(`#histItems .hitem[data-id="${id1}"]`);
  check('Continue: not offered for the session you are in', await waitFor(`document.getElementById('histContinue').disabled && /Continued from the saved history/.test(document.getElementById('histLog').textContent)`));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); 0`);
  check('History window closes with Esc', await waitFor(`document.getElementById('historyView').hidden`, 2000));

  // 22b. Team mode (12-14): All Claude / Claude plans, Gemini does / Claude + Gemini.
  check('Team mode: "Claude + Gemini" by default', (await js(`document.getElementById('teamMode').value`)) === 'team');
  await click('#swap'); // Gemini = lead, so we can see a mode change hand the lead back to Max
  await waitFor(`document.querySelector('.panel[data-id="gemini"] .role-badge').textContent==='lead'`, 3000);
  let tmr = await js(`window.tandem.setTeamMode('split')`);
  check('Mode split: Max becomes lead again', tmr.ok && await waitFor(`document.querySelector('.panel[data-id="max"] .role-badge').textContent==='lead'`, 3000));
  check('Mode split: Max plans only, Gemini does the hands-on work', /Claude plans, Gemini does[\s\S]*no flow_\* tools/.test(backends.max.appendPrompt) && /do ALL the hands-on work/.test(backends.gemini.appendPrompt));
  check('Mode split: Swap roles is refused (Claude stays lead)', !(await js(`window.tandem.swapRoles()`)).ok);
  check('Mode split: Swap button greyed out', await waitFor(`document.getElementById('swap').classList.contains('unavail')`, 3000));
  tmr = await js(`window.tandem.setTeamMode('claude')`);
  check('Mode All Claude: prompts say so', tmr.ok && /"All Claude"[\s\S]*Do ALL the work yourself/.test(backends.max.appendPrompt) && /You are not used in this mode/.test(backends.gemini.appendPrompt));
  const gotBefore = backends.gemini.received?.length || 0;
  await sendIn('max', 'all claude check');
  for (let i = 0; i < 40 && !/Not sent/.test(String(backends.max.lastReply)); i++) await sleep(100);
  await sleep(300);
  check('Mode All Claude: a message to Gemini is not delivered', /Not sent: the user set the team mode to "All Claude"/.test(String(backends.max.lastReply)) && (backends.gemini.received?.length || 0) === gotBefore, String(backends.max.lastReply));
  check('Mode is saved in settings', (await js(`window.tandem.settings()`)).teamMode === 'claude');
  tmr = await js(`window.tandem.setTeamMode('team')`);
  check('Mode back to Claude + Gemini: no mode text in the prompts', tmr.ok && !/TEAM MODE NOW/.test(backends.max.appendPrompt + backends.gemini.appendPrompt));
  check('Mode back to Claude + Gemini: Swap button usable again', await waitFor(`!document.getElementById('swap').classList.contains('unavail')`, 3000));
  await sendIn('max', 'mode done'); // uses up the "roles now" notes so later tests see plain messages
  await sleep(500);
  await click('#stopAll');
  await sleep(300);

  // 23. Failover (session 5): Max's account runs out -> same conversation on Pro; Pro runs out too -> Gemini takes over as lead.
  const { failoverLog, accountOf, panelOut } = ctx;
  check('Failover: switch is on by default', await js(`document.getElementById('failover').checked`));
  check('Flow: "Ask before Flow generations" is off by default (Flow is free) and can be switched on',
    !(await js(`document.getElementById('flowAsk').checked`)) && (await js(`window.tandem.setFlowAsk(true)`)) === true && (await js(`window.tandem.setFlowAsk(false)`)) === false);
  const sid = max.sessionId;
  await sendIn('max', 'work step LIMITHIT one');
  check('Failover: Max panel moves to the Pro account', await waitFor(`/on Pro/.test(document.querySelector('.panel[data-id="max"] .acct-badge').textContent) && !document.querySelector('.panel[data-id="max"] .acct-badge').hidden`, 4000) && accountOf.max === 'pro' && /[\\/]pro$/.test(max.configDir));
  check('Failover: same conversation (session id kept)', max.sessionId === sid, `${sid} -> ${max.sessionId}`);
  check('Failover: interrupted message resent with the note', await waitFor(`true`) && max.received.some((t) => /^\[Note from Ensemble: the Claude Max account ran out of usage[\s\S]*same conversation[\s\S]*work step LIMITHIT one$/.test(t)), max.received.slice(-1)[0]?.slice(0, 120));
  check('Failover: panel notice + alert', failoverLog.some((f) => f.pid === 'max' && /goes on with the SAME conversation on Claude Pro/.test(f.text)) && ctx.alertLog.some((a) => /out of usage/.test(a.title)));
  await sleep(300);
  const nMax = max.received.length;
  await sendIn('max', 'second step LIMITHIT two');
  check('Failover: no Claude account left -> Gemini becomes lead', await waitFor(`/lead/i.test(document.querySelector('.panel[data-id="gemini"] .role-badge').textContent) && /helper/i.test(document.querySelector('.panel[data-id="max"] .role-badge').textContent)`, 4000));
  check('Failover: Max marked out of usage', await js(`document.querySelector('.panel[data-id="max"]').classList.contains('out') && /out of usage/.test(document.querySelector('.panel[data-id="max"] .acct-badge').textContent)`) && !!panelOut.max);
  const brief = gemini.received.find((t) => /\[Handover from Ensemble/.test(t)) || '';
  check('Failover: handover comes with the "roles now" note (Gemini = LEAD)', /^\[Note from Ensemble: Max ran out of usage, so Gemini took over as lead[\s\S]*you \(Gemini\) are the LEAD/.test(brief), brief.slice(0, 140));
  check('Failover: Gemini got the handover (task, unfinished message, lead role)', /you are now the LEAD/.test(brief) && /second step LIMITHIT two/.test(brief) && /ping pong/.test(brief) && /What Claude Max did so far/.test(brief),
    `lead:${/you are now the LEAD/.test(brief)} msg:${/second step LIMITHIT two/.test(brief)} task:${/ping pong/.test(brief)} log:${/What Claude Max did so far/.test(brief)} | ${brief.slice(0, 300).replace(/\n/g, ' ')}`);
  await shot('11-failover');
  const nMax2 = max.received.length;
  relay.reset();
  relay.deliver('gemini', 'question for max', (x) => x, 'max');
  await sleep(200);
  check('Failover: messages for the out panel do not reach it', max.received.length === nMax2 && nMax2 >= nMax);
  await click('#stopAll');
  await sleep(300);
  if (phoneAtt) { // 📎 a task with a file, from the phone and from the window: the lead gets the note, History keeps the file
    const leadId = await js(`[...document.querySelectorAll('.panel')].find((p) => /lead/i.test(p.querySelector('.role-badge').textContent)).dataset.id`), leadB = backends[leadId];
    const m0 = leadB.received.length;
    const tr = await js(`window.tandem.task({ mode: 'research', product: 'general', text: 'E2E task with a photo', attachments: [${JSON.stringify(phoneAtt)}] })`);
    check('📎 a task with a file: the lead gets the note', tr.ok && (leadB.received[m0] || '').includes('[Attached by the user: ' + phoneAtt) && (leadB.received[m0] || '').includes('E2E task with a photo'), JSON.stringify(tr));
    check('📎 a task with a file: chip in the chat', await waitFor(`!![...document.querySelectorAll('.panel[data-id="${leadId}"] .msg.incoming.task')].pop()?.querySelector('.att-sent .att-chip')`), leadId);
    history.flush();
    const hs = readS(history.s.id);
    check('📎 a task with a file: History keeps the file', hs.entries.some((e) => e.kind === 'task' && e.files?.[0]?.path === phoneAtt) && hs.tasks.some((x) => x.files?.[0]?.path === phoneAtt), JSON.stringify(hs.entries.filter((e) => e.kind === 'task').pop()).slice(0, 200));
    const bad = await js(`window.tandem.task({ mode: 'research', product: 'general', text: 'x', attachments: ['C:\\\\Windows\\\\win.ini'] })`);
    check('📎 a task with a file outside _attachments is refused, nothing sent', bad.ok === false && !leadB.received.slice(m0).some((x) => /win\.ini/.test(x)), JSON.stringify(bad));
    await click('#stopAll'); await sleep(300);
  }

  // The three work modes (12-16)
  {
    const list = (id) => js(`[...document.querySelectorAll('#${id} option')].map((o) => o.textContent).join('|')`);
    const pick = (id, v) => js(`{ const s=document.getElementById('${id}'); s.value=${JSON.stringify('')}+'${v}'; s.dispatchEvent(new Event('change')); } 0`);
    const tasks = () => js(`document.querySelectorAll('.msg.incoming.task').length`);
    { // minimise a panel (12-16): strip, stays working, last open panel can't be minimised, restore by clicking
      const min = (id) => js(`document.querySelector('.panel[data-id="${id}"]').classList.contains('min')`);
      await click('.panel[data-id="gemini"] .pmin');
      check('Minimise: Gemini becomes a strip, its log hidden', await min('gemini') && await js(`getComputedStyle(document.querySelector('.panel[data-id="gemini"] .log')).display==='none' && document.querySelector('.panel[data-id="gemini"]').offsetWidth < 60`));
      await click('.panel[data-id="max"] .pmin');
      check('Minimise: the last open panel stays open', !(await min('max')));
      await click('.panel[data-id="gemini"] .panel-head');
      check('Minimise: a click on the strip opens it again', !(await min('gemini')));
    }
        check('Modes: 0 to 3', (await list('workMode')) === '0 · General|1 · Production|2 · Research|3 · New product', await list('workMode'));
    { // 12-22: mode 0 runs in whichever team is on, no restart, and does not force a plan for a small job
      const n00 = await tasks();
      const r0 = await js(`window.tandem.task({ mode: 'general', text: 'E2E any team' })`);
      check('Mode 0: starts in the team that is on', r0.ok === true && r0.mode === 'general' && await waitFor(`document.querySelectorAll('.msg.incoming.task').length===${n00 + 1}`), JSON.stringify(r0));
      check('Mode 0: small job = no plan needed', await js(`/small job = just do it/.test([...document.querySelectorAll('.msg.incoming.task')].map((x) => x.textContent).join())`));
      await click('#stopAll'); await sleep(300);
      const teams = () => js(`[...document.getElementById('teamMode').options].filter((o) => !o.hidden).map((o) => o.value).join()`);
      check('Teams: the map and 3 teams in the list', (await teams()) === 'blocks,claude,split,team', await teams());
      await click('#allTeams');
      check('Teams: all 8 with the Advanced switch', (await teams()).split(',').length === 8, await teams());
      await click('#allTeams');
      await js(`document.getElementById('moreMenu').open = true; 0`); await sleep(200);
      check('More menu: 6 buttons, all inside the window', await js(`(() => { const b = [...document.querySelectorAll('#moreMenu .smenu button')]; return b.length === 6 && b.every((x) => { const r = x.getBoundingClientRect(); return r.width > 100 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }); })()`));
      await shot('0-more-menu');
      await js(`document.getElementById('moreMenu').open = false; 0`);
    }
    await pick('workMode', 'general');
    check('Mode 0: no product list', await js(`document.getElementById('workProduct').hidden && document.getElementById('newName').hidden`));
    await js(`window.__alerts.length = 0`);
    const n0 = await tasks();
    await pick('workMode', 'production');
    const prods = await list('workProduct');
    check('Mode 1: lists the ready product only (not the one without a workflow, not the closed one)', prods === 'Which product?|P4_Ready|Not here? Start it in mode 3', prods);
    await submit('task', 'taskForm', 'make a still');
    check('Mode 1: no product = refused, text kept', await waitFor(`window.__alerts.some((a) => /Pick the product first/.test(a))`) && (await js(`document.getElementById('task').value`)) === 'make a still' && (await tasks()) === n0);
    const r1 = await js(`window.tandem.task({ mode: 'production', product: 'P1', text: 'x' })`);
    check('Mode 1: a product without a workflow is refused and sent to mode 3', r1.ok === false && /mode 3/.test(r1.error), r1.error);
    await shot('0-mode1');
    await pick('workMode', 'newproduct');
    check('Mode 3: name box shown', await js(`!document.getElementById('newName').hidden`));
    await shot('0-mode3');
    const dup = await js(`window.tandem.task({ mode: 'newproduct', name: 'ready', text: 'x' })`);
    check('Mode 3: an existing product is refused and sent to mode 1', dup.ok === false && /mode 1/.test(dup.error), dup.error);
    await js(`document.getElementById('newName').value='Desk Lamp'; 0`);
    await submit('task', 'taskForm', 'a lamp, link https://example.com');
    const dir = path.join(ctx.PRODUCTS, 'P6_Desk_Lamp');
    check('Mode 3: task reaches the lead', await waitFor(`document.querySelectorAll('.msg.incoming.task').length===${n0 + 1} && [...document.querySelectorAll('.msg.incoming.task')].some((x) => /P6_Desk_Lamp/.test(x.textContent))`));
    check('Mode 3: folder made from the base, v1 logged, base-only file left out', /v1 .*BASE_v94_2026-12-15/.test(fs.readFileSync(path.join(dir, '01_docs', 'WORKFLOW_VERSIONS.md'), 'utf8')) && /^# P6_Desk_Lamp/.test(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')) && !fs.existsSync(path.join(dir, 'BASE_README.md')));
    check('Mode 3: now offers "Continue P6_Desk_Lamp"', await waitFor(`document.getElementById('workProduct').value==='P6_Desk_Lamp'`), await list('workProduct'));
    await pick('workMode', 'production');
    check('Mode 1: the new product is NOT in the list yet', !/P6_Desk_Lamp/.test(await list('workProduct')));
    fs.writeFileSync(path.join(dir, '01_docs', 'FIRST_BATCH.json'), '{"mode":"hands_off"}');
    await js(`window.dispatchEvent(new Event('focus')); 0`);
    check('Mode 1: listed once its first batch is finished', await waitFor(`[...document.querySelectorAll('#workProduct option')].some((o) => o.value==='P6_Desk_Lamp')`));
    await pick('workMode', 'research');
    check('Mode 2: general or any open product', (await list('workProduct')) === 'General (library)|P1|P4_Ready|P6_Desk_Lamp', await list('workProduct'));
    await js(`document.getElementById('task').value = ''; 0`);
  }
  await click('#stopAll');
  await sleep(300);

  // 🧪 Tune (12-17): the whole round with stand-in engines (FakeBackend.reply): budget card, editor, 3 runs, blind judge,
  // compose, the Approve card, Roll back, stop-at-limit and STOP. No account is used.
  if (ctx.tune) {
    const { harness, TUNE_DIR } = ctx.tune;
    const max = ctx.backends.max, ed = ctx.backends.pro || ctx.backends.gemini;
    const untilN = async (f, ms = 10000) => { for (let t = Date.now(); Date.now() - t < ms; await sleep(100)) if (await f()) return true; return false; };
    const state = () => js(`window.tandem.tuneState()`);
    // the newest tune card in any panel (the lead may change when the round sets the team mode)
    const lastCard = `[...document.querySelectorAll('.msg.approval')].filter((d) => /^\\s*Tune/.test(d.textContent)).sort((a, b) => a.dataset.card.split(':')[1] - b.dataset.card.split(':')[1]).pop()`;
    const answerCard = (ok) => js(`(${lastCard}).querySelector('${ok ? '.btn-ok' : '.btn-no'}').click(); 0`);
    const cardIs = (re) => waitFor(`${re}.test((${lastCard})?.textContent || '') && !!(${lastCard}).querySelector('.btn-ok')`);
    const MARK = 'ONE STILL AT A TIME (tune test)';
    const good = { variants: [{ kind: 'general', key: 'relay.short', text: 'Keep partner messages short; long results go in a file.', reason: 'fewer tokens' },
      { kind: 'job', key: 'mode.split.max', text: `TEAM MODE NOW: "Claude plans, Gemini does". {planner} ${MARK}.`, reason: 'one still per job' }] };
    const seen = { editor: 0, runs: [], judge: [] };
    let slow = 0, askAt = 0;
    // 12-18: a round also stops at Gemini / Pro 5-hour 60 %; the stand-ins show 97 % for them, so lower them for this block
    const usageKeep = {}, lowUse = async () => ({ windows: [{ key: '5h', label: '5 h', used: 20 }, { key: 'week', label: 'week', used: 12 }], at: Date.now() });
    for (const [id, b] of Object.entries(ctx.backends)) if (id !== 'max') { usageKeep[id] = b.usage; b.usage = lowUse; }
    await Promise.all(Object.keys(ctx.backends).map(async (id) => ctx.refreshUsage?.(id)));
    ed.reply = (text) => (/You are helping tune Ensemble/.test(text) ? (seen.editor++, seen.editorText = text, JSON.stringify(good)) : null);
    max.reply = (text, b) => {
      if (/^You are judging/.test(text)) { seen.judge.push(text); const ids = [...text.matchAll(/== Result (\w) ==\nFinal reply: still made by run (\w+)/g)]; return JSON.stringify({ scores: Object.fromEntries(ids.map(([, id, arm]) => [id, arm === 'job' ? 9 : 6])), best: 'A', why: 'stand-in judge' }); }
      if (/^\[New task from the user\]/.test(text)) {
        const arm = b.appendPrompt.includes(MARK) ? 'job' : b.appendPrompt.includes('Keep partner messages short; long') ? 'general' : 'base';
        seen.runs.push(arm);
        const dir = path.join(ctx.PRODUCTS, 'P4_Ready', '02_stills', 'tune'); // the folder the task's done-check names
        fs.mkdirSync(dir, { recursive: true });
        const f = path.join(dir, `tune_still_${seen.runs.length}.png`);
        fs.writeFileSync(f, 'png');
        if (askAt === seen.runs.length) ctx.askQuestion('max', 'Which kitchen do you want?'); // 12-17: a run that has to ask you
        return { text: `still made by run ${arm}: ${f}`, tokens: 5000, ms: slow || 60 };
      }
      return null;
    };
    await click('#tuneBtn');
    check('🧪 Tune: the dialog lists the saved task and v1 in use', await waitFor(`!document.getElementById('tuneView').hidden && /One Flow still/.test(document.getElementById('tuneTasks').textContent) && /v1[\\s\\S]*in use/.test(document.getElementById('tuneVersions').textContent)`));
    check('🧪 Tune: tune\\harness.json v1 = the built-in texts', JSON.parse(fs.readFileSync(path.join(TUNE_DIR, 'harness.json'), 'utf8')).versions[0].texts['relay.talk'] === harness.texts()['relay.talk'] && harness.d.active === 1);
    // budget card: Deny = nothing starts
    await js(`document.querySelector('[data-start="flow-still-split"]').click(); 0`);
    check('🧪 Tune: a budget card comes first (use + Flow generations + time)', await cardIs(/Tune round: start it\?/) && await js(`/Flow generations: 3/.test((${lastCard}).textContent) && /Time: about 46–55 min \\(about 16 min a run\\)/.test((${lastCard}).textContent) && /stops by itself if max 5h use passes 60 %/.test((${lastCard}).textContent)`), await js(`(${lastCard})?.textContent.slice(-500) || 'no card'`));
    // 12-17: the window reloads while the card waits → the card comes back and still works
    win.webContents.reload();
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    check('🧪 Tune: after a window reload the waiting budget card is back', await cardIs(/Tune round: start it\?/) && (await state()).phase === 'budget');
    await answerCard(false);
    check('🧪 Tune: budget card denied → nothing runs', await untilN(async () => (await state()).phase === 'idle') && seen.editor === 0 && seen.runs.length === 0, JSON.stringify(await state()).slice(0, 200));
    // a full round
    await js(`document.querySelector('[data-start="flow-still-split"]').click(); 0`);
    await cardIs(/Tune round: start it\?/); await answerCard(true);
    check('🧪 Tune: OK → editor, 3 runs in fresh sessions, blind judge', await untilN(() => seen.judge.length === 1, 20000) && seen.editor === 1 && seen.runs.join() === 'base,general,job', `${seen.editor} ${seen.runs.join()}`);
    check('🧪 Tune (12-18): the editor reads tune\\refs\\prompt-rules.md, the judge scores stills with the 14-point check', /BASE BOTH VARIANTS ON THE PROMPT RULES/.test(seen.editorText || '') && (seen.editorText || '').includes('Create a real photograph in vertical 9:16 format.') && /\(14\) at 100% zoom/.test(seen.judge[0]) && /"checks"/.test(seen.judge[0]));
    check('🧪 Tune: the judge sees letters only, no labels', !/baseline|variant|harness/i.test(seen.judge[0]) && /Result A[\s\S]*Result B[\s\S]*Result C/.test(seen.judge[0]));
    check('🧪 Tune: an Approve card with the diff', await cardIs(/use the new version of the prompt texts\?/) && await js(`(${lastCard}).textContent.includes('+ TEAM MODE NOW') && (${lastCard}).textContent.includes(${JSON.stringify(MARK)})`));
    check('🧪 Tune: progress and the result table (3 runs, the winner marked)', await waitFor(`document.querySelectorAll('#tuneResult .ttable tr').length === 4 && /variant 2/.test(document.querySelector('#tuneResult tr.win')?.textContent || '') && [...document.querySelectorAll('#tuneProgress .tstep.done')].length >= 5`));
    check('🧪 Tune: nothing changes before Approve', harness.d.active === 1 && !max.appendPrompt.includes(MARK));
    await answerCard(true);
    check('🧪 Tune: Approve → v2 in use, the lead\'s prompt has it', await untilN(() => harness.d.active === 2 && max.appendPrompt.includes(MARK)) && await waitFor(`/v2[\\s\\S]*in use/.test(document.getElementById('tuneVersions').textContent)`), `active v${harness.d.active}, pending ${!!harness.d.pending}, mark ${max.appendPrompt.includes(MARK)}, ${JSON.stringify((await state()).message)}`);
    check('🧪 Tune: lessons.md has the round', /Variant 2 wins/.test(fs.readFileSync(path.join(TUNE_DIR, 'lessons.md'), 'utf8')));
    await js(`document.querySelector('[data-roll="1"]').click(); 0`);
    check('🧪 Tune: Roll back to v1', await untilN(() => harness.d.active === 1 && !max.appendPrompt.includes(MARK)) && await waitFor(`/v1[\\s\\S]*in use/.test(document.getElementById('tuneVersions').textContent) && !!document.querySelector('[data-roll="2"]')`));
    // stop at the limit: Max's 5-hour use goes to 70 % during the first run. (The failover tests above left the Max panel
    // on the Pro account; the meter is per account, so for this check the Max panel is back on the Max account.)
    const acct0 = ctx.accountOf.max; ctx.accountOf.max = 'max';
    const usage0 = max.usage;
    seen.runs.length = 0;
    const r0 = max.reply;
    max.reply = (text, b) => { const out = r0(text, b); if (/^\[New task/.test(text)) max.usage = async () => ({ windows: [{ key: '5h', label: '5 h', used: 70 }, { key: 'week', label: 'week', used: 12 }], at: Date.now() }); return out; };
    await js(`document.querySelector('[data-start="flow-still-split"]').click(); 0`);
    await cardIs(/Tune round: start it\?/); await answerCard(true);
    check('🧪 Tune: stops by itself when Max passes 60 % of 5 hours', await untilN(async () => (await state()).phase === 'stopped', 20000) && seen.runs.length === 1 && /max 5h use is at 70 %/.test((await state()).message), `runs ${seen.runs.length}: ${(await state()).message}`);
    max.usage = usage0; max.reply = r0; ctx.accountOf.max = acct0;
    await Promise.all(Object.keys(ctx.backends).map(async (id) => ctx.refreshUsage?.(id)));
    // STOP during a run
    seen.runs.length = 0; slow = 3000;
    await js(`document.querySelector('[data-start="flow-still-split"]').click(); 0`);
    await cardIs(/Tune round: start it\?/); await answerCard(true);
    await untilN(() => seen.runs.length === 1, 10000);
    await click('#stopAll');
    check('🧪 Tune: STOP ends the round, no further run', await untilN(async () => (await state()).phase === 'stopped', 10000) && seen.runs.length === 1 && /stopped by the user/.test((await state()).message), JSON.stringify(await state()).slice(0, 240));
    check('🧪 Tune: nothing was proposed by the stopped rounds', !harness.d.pending && harness.d.active === 1);
    // a run that asks you a question: the round ends "needs you", nothing judged or proposed
    seen.runs.length = 0; seen.judge.length = 0; slow = 0; askAt = 1;
    await js(`document.querySelector('[data-start="flow-still-split"]').click(); 0`);
    await cardIs(/Tune round: start it\?/); await answerCard(true);
    check('🧪 Tune: a question during a run → the round ends "needs you", not judged', await untilN(async () => (await state()).phase === 'needs-user', 20000) && seen.runs.length === 1 && seen.judge.length === 0 && !harness.d.pending && /asked you a question/.test((await state()).message), `${(await state()).phase} runs ${seen.runs.length}`);
    await js(`[...document.querySelectorAll('.msg.question')].pop()?.querySelector('.btn-no')?.click(); 0`);
    askAt = 0;
    // the done-check counts only the named folder
    const runsFile = JSON.parse(fs.readFileSync(path.join(TUNE_DIR, 'runs.json'), 'utf8'))['flow-still-split'];
    check('🧪 Tune: runs.json keeps tokens per account and the "needs user" mark', runsFile.some((r) => r.needsUser) && runsFile.every((r) => r.tokens && Array.isArray(r.tokensMissing)));
    // Gemini back at its stand-in 97 % → the round stops before the editor is even asked
    const ed0 = seen.editor;
    if (usageKeep.gemini) { ctx.backends.gemini.usage = usageKeep.gemini; await ctx.refreshUsage?.('gemini'); }
    await js(`document.querySelector('[data-start="flow-still-split"]').click(); 0`);
    await cardIs(/Tune round: start it\?/); await answerCard(true);
    check('🧪 Tune (12-18): stops when Gemini passes 60 % of 5 hours, before proposing', await untilN(async () => (await state()).phase === 'stopped', 10000) && seen.editor === ed0 && /gemini 5h use is at 97 %/.test((await state()).message), (await state()).message);
    for (const [id, u] of Object.entries(usageKeep)) ctx.backends[id].usage = u;
    await Promise.all(Object.keys(ctx.backends).map(async (id) => ctx.refreshUsage?.(id)));
    slow = 0; max.reply = null; ed.reply = null;
    await click('#tuneClose'); await sleep(200);
  }

  { // 12-22: connected apps without asking: all off at first, each switch sets its own kind
    const get = () => js(`window.tandem?.settings ? window.tandem.settings().then((s) => JSON.stringify(s.appAllow || {})) : ''`);
    check('Connected apps: the three switches start off', await js(`['appChange','appSend','appDownload'].every((id) => document.getElementById(id).checked === false)`));
    await js(`document.getElementById('appChange').click(); 0`); await sleep(150);
    check('Connected apps: Change on, Send and Download stay off', /"change":true/.test(await get()) && !/send":true|download":true/.test(await get()), await get());
    await js(`document.getElementById('appChange').click(); 0`); await sleep(150);
    check('Connected apps: off again', /"change":false/.test(await get()));
  }

  // Colour theme (12-16): Settings > Colour sets html[data-theme] and is kept over a reload. Last, because it reloads the page.
  {
    const pick = (t) => js(`(()=>{const s=document.getElementById('themeSel'); s.value='${t}'; s.dispatchEvent(new Event('change')); return document.documentElement.dataset.theme || 'dark'})()`);
    const sheet = () => js(`document.getElementById('look').getAttribute('href')`);
    check('Colour: Dark by default (no data-theme)', await js(`!document.documentElement.dataset.theme && document.getElementById('themeSel').value==='dark'`) && await sheet() === 'style.css');
    await js(`document.getElementById('settingsMenu').open = true; 0`); await sleep(200); await shot('12-dark'); await js(`document.getElementById('settingsMenu').open = false; 0`);
    check('Colour: Light', (await pick('light')) === 'light' && await sheet() === 'style.css'); await sleep(300); await shot('12-light');
    check('Colour: Violet uses the glass sheet', (await pick('violet')) === 'violet' && await sheet() === 'style-glass.css'); await sleep(500); await shot('12-violet');
    check('Colour: no old text colour left on the buttons after a switch', await js(`[...document.querySelectorAll('#pause, .sbrow, .login')].every((b) => getComputedStyle(b).color.match(/\\d+/g).slice(0, 3).some((c) => +c > 90))`));
    check('Colour: Ember and Ocean set html[data-theme]', (await pick('ember')) === 'ember' && (await pick('ocean')) === 'ocean');
    await sleep(400);
    check('Colour: dropdown rows are solid dark', await js(`[...document.querySelectorAll('select option')].every((o)=>{const m=getComputedStyle(o).backgroundColor.match(/[\\d.]+/g).map(Number); const f=(c)=>{c/=255; return c<=.03928?c/12.92:((c+.055)/1.055)**2.4}; return (m[3]===undefined||m[3]===1) && .2126*f(m[0])+.7152*f(m[1])+.0722*f(m[2]) < .1})`),
      await js(`[...document.querySelectorAll('select option')].map((o)=>getComputedStyle(o).backgroundColor).filter((v,i,a)=>a.indexOf(v)===i).join(' ')`));
    win.webContents.reload();
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    check('Colour: kept after a reload', await waitFor(`document.documentElement.dataset.theme==='ocean' && document.getElementById('themeSel').value==='ocean'`, 5000));
    await pick('dark');
    check('Colour: back to Dark removes data-theme', await js(`!document.documentElement.dataset.theme`));
  }

  const pass = results.filter(Boolean).length;
  console.log(`\nE2E: ${pass}/${results.length} passed`);
  return pass === results.length;
}

// --- three panels (Max lead, Gemini + Pro helpers): npx electron . --e2e <dir> --pro ---
async function runThree({ win, js, sleep, results, check, waitFor, shot, turn, click, submit, ctx }) {
  const { backends, history, DOWNLOADS } = ctx;
  const badge = (id) => `document.querySelector('.panel[data-id="${id}"] .role-badge').textContent`;
  check('3 panels: Max, Gemini, Pro shown', await waitFor(`[...document.querySelectorAll('.panel')].map(p=>p.dataset.id).join()==='max,gemini,pro'`));
  check('3 panels: Pro switch on, button says Next lead', await waitFor(`document.getElementById('proPanel').checked && /Next lead/.test(document.getElementById('swap').textContent)`, 5000));
  check('3 panels: roles lead / helper / helper', await js(`[${badge('max')},${badge('gemini')},${badge('pro')}].join()==='lead,helper,helper'`));
  const pro = backends.pro.appendPrompt;
  check('Pro role prompt: team, send_to, helper', /CLAUDE PRO \("pro"\)/.test(pro) && /Claude Max = "max" \(lead\)/.test(pro) && /Gemini \(Google\) = "gemini" \(helper\)/.test(pro) && /send_to/.test(pro) && /As HELPER/.test(pro));
  check('Lead role prompt: name the helper', /to = "gemini" or "pro"/.test(backends.max.appendPrompt));

  // Lead -> Pro (named), Pro -> lead (default); lead's unnamed reply is refused (2 helpers)
  await submit('task', 'taskForm', 'E2E three: SENDTO:pro');
  check('Task: lead plan text names both helpers', /"gemini", "pro"/.test(backends.max.received.at(-1)));
  check('Lead -> Pro: Pro gets the message from Max', await waitFor(`[...document.querySelectorAll('.panel[data-id="pro"] .msg.incoming')].some(d=>/Max \\(lead\\)/.test(d.textContent) && /reply with send_to, to: "max"/.test(d.textContent))`));
  check('Pro -> lead: Max gets Pro\'s answer', await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming')].some(d=>/Pro \\(helper\\)/.test(d.textContent))`));
  check('Lead panel says "sent to Pro"', await js(`[...document.querySelectorAll('.panel[data-id="max"] .msg.relay-out')].some(d=>/sent to Pro/.test(d.textContent))`));
  await waitFor(`!document.querySelector('.panel[data-id="max"] .dot.busy')`, 3000); await sleep(400);
  check('Lead without a name: not sent (2 helpers), told who to pick', /^Not sent.*"gemini", "pro"/s.test(backends.max.lastReply || ''), String(backends.max.lastReply).slice(0, 90));
  check('Gemini got nothing in this task', await js(`document.querySelectorAll('.panel[data-id="gemini"] .msg.incoming').length===0`));
  check('One turn counter for all: 2', (await turn()) === 2);

  await submit('task', 'taskForm', 'E2E three: SENDTO:gemini');
  check('Lead -> Gemini: Gemini gets it', await waitFor(`[...document.querySelectorAll('.panel[data-id="gemini"] .msg.incoming')].some(d=>/Max \\(lead\\)/.test(d.textContent))`));
  check('Gemini -> lead by default', await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming')].some(d=>/Gemini \\(helper\\)/.test(d.textContent))`));
  await waitFor(`![...document.querySelectorAll('.dot')].some(d=>d.classList.contains('busy'))`, 3000); await sleep(300);
  await shot('3-panels');
  // 12-16: no message in a long log is squashed (the task card once shrank to a sliver: ".task { flex: 1 }" of the input box)
  check('3 panels: no message squashed in a long log', await js(`[...document.querySelectorAll('.log > .msg')].every((m) => m.offsetHeight >= m.scrollHeight - 2)`),
    await js(`[...document.querySelectorAll('.log > .msg')].filter((m) => m.offsetHeight < m.scrollHeight - 2).map((m) => m.className + ' ' + m.offsetHeight + '/' + m.scrollHeight).join(', ')`));
  // Header layout (12-15 user screenshot: meters + model menu were drawn over "Gemini HELPER"): at every width, nothing
  // in a header covers the name block and nothing sticks out of its panel.
  {
    const overlap = `[...document.querySelectorAll('.panel')].flatMap((p) => {
      const pr = p.getBoundingClientRect(), who = p.querySelector('.who').getBoundingClientRect();
      return [...p.querySelectorAll('.head-right > *')].filter((el) => el.offsetParent).map((el) => {
        const r = el.getBoundingClientRect();
        const hitsName = r.left < who.right - 1 && r.right > who.left && r.top < who.bottom && r.bottom > who.top;
        const out = r.left < pr.left - 1 || r.right > pr.right + 1;
        return hitsName || out ? p.dataset.id + ':' + el.className : null;
      }).filter(Boolean);
    })`;
    const [w0, h0] = win.getSize();
    const bad = [];
    for (const w of [1920, 1536, 1280, 1100]) {
      win.setSize(w, h0); await sleep(250);
      const o = await js(overlap);
      if (o.length) bad.push(`${w}px: ${o.join(', ')}`);
      if (w === 1536) await shot('3-panels-1536');
    }
    win.setSize(w0, h0); await sleep(200);
    check('3 panels: header text never overlaps (1920/1536/1280/1100 px)', !bad.length, bad.join(' | '));
    // 12-16: the same with the claude.ai panel open as a fourth (its head buttons once ran out of the panel)
    await click('#webBtn');
    check('3 panels: Files opens the right-side area', await waitFor(`!document.getElementById('side').hidden`, 3000));
    const bad4 = [];
    for (const w of [1920, 1280, 1100]) {
      win.setSize(w, h0); await sleep(250);
      const o = await js(overlap);
      if (o.length) bad4.push(`${w}px: ${o.join(', ')}`);
    }
    win.setSize(w0, h0); await sleep(200);
    check('3 panels + right-side area: header text never overlaps (1920/1280/1100 px)', !bad4.length, bad4.join(' | '));
    await click('#webBtn'); await sleep(200);
  }

  // Next lead: Max -> Gemini -> Pro -> Max
  await click('#swap');
  check('Next lead: Gemini', await waitFor(`${badge('gemini')}==='lead' && ${badge('max')}==='helper' && ${badge('pro')}==='helper'`, 3000));
  await click('#swap');
  check('Next lead: Pro', await waitFor(`${badge('pro')}==='lead' && ${badge('gemini')}==='helper'`, 3000));
  check('Pro now has the lead prompt', /Current role: LEAD/.test(backends.pro.appendPrompt) && /to = "max" or "gemini"/.test(backends.pro.appendPrompt));
  await submit('task', 'taskForm', 'E2E three: lead is pro SENDTO:max');
  check('Task goes to the new lead (Pro)', await waitFor(`!!document.querySelector('.panel[data-id="pro"] .msg.incoming.task')`));
  check('Pro (lead) -> Max works; role note told Max the new roles', await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming')].some(d=>/Pro \\(lead\\)/.test(d.textContent))`) && backends.max.received.some((t) => /Roles NOW: you \(Max\) are the HELPER, Gemini is the HELPER, Pro is the LEAD/.test(t)));
  await waitFor(`![...document.querySelectorAll('.dot')].some(d=>d.classList.contains('busy'))`, 3000); await sleep(300);
  await click('#swap');
  check('Next lead: back to Max', await waitFor(`${badge('max')}==='lead' && ${badge('pro')}==='helper'`, 3000));

  // Pro follows the helper file rules
  const prod = DOWNLOADS + '\\PRODUCTS\\P1\\01_docs\\PRO_NOTE.md';
  const r1 = await backends.pro.tool('Write', { file_path: prod, content: 'x' }); backends.pro.endTurn();
  check('Pro (helper) may not write in PRODUCTS docs', r1.behavior === 'deny', r1.message?.slice(0, 80));
  const r2 = await backends.pro.tool('Write', { file_path: DOWNLOADS + '\\Research\\pro_note.md', content: 'x' }); backends.pro.endTurn();
  check('Pro (helper) may write in Research', r2.behavior === 'allow');

  history.flush();
  check('History: Pro saved as a panel', !!history.s.panels.pro && history.s.panels.pro.label === 'Pro');
  const same = await js(`window.tandem.setProPanel(true)`);
  check('Switch: same value = no restart', same.ok && !same.restart);

  const pass = results.filter(Boolean).length;
  console.log(`\nE2E (3 panels): ${pass}/${results.length} passed`);
  return pass === results.length;
}

// --- team modes with Claude Pro (12-14): npx electron . --e2e <dir> --mode tandem|prosplit|trio ---
async function runModes({ js, sleep, results, check, waitFor, click, submit, ctx }) {
  const mode = process.argv[process.argv.indexOf('--mode') + 1];
  const { backends, accountOf, panelOut, comeBack } = ctx;
  const badge = (id) => `document.querySelector('.panel[data-id="${id}"] .role-badge').textContent`;
  const sendIn = (panel, text) => js(`(()=>{const p=document.querySelector('.panel[data-id="${panel}"]'); p.querySelector('textarea').value=${JSON.stringify(text)}; p.querySelector('.composer').requestSubmit(); return 0})()`);
  if (mode === 'freesplit') return runFreeMode({ js, sleep, results, check, waitFor, click, submit, ctx, badge, sendIn });
  const want = { tandem: 'max,pro', prosplit: 'max,pro', trio: 'max,gemini,pro' }[mode];
  check(`${mode}: panels ${want}`, await waitFor(`[...document.querySelectorAll('.panel')].map(p=>p.dataset.id).join()==='${want}'`));
  check(`${mode}: select shows the mode, Pro switch on and locked`, await waitFor(`document.getElementById('teamMode').value==='${mode}' && document.getElementById('proPanel').checked && document.getElementById('proPanel').disabled`, 4000));
  check(`${mode}: Max is lead`, await js(`${badge('max')}==='lead' && ${badge('pro')}==='helper'`));
  // 12-15: Swap / Next lead greyed out (with the reason on hover) where Max is always lead; a click does nothing, no pop-up
  if (mode === 'tandem') check('tandem: Swap button not greyed out', await js(`!document.getElementById('swap').classList.contains('unavail')`));
  else {
    check(`${mode}: Swap button greyed out, tooltip says why`, await waitFor(`document.getElementById('swap').classList.contains('unavail') && /Not available in .* Claude Max is always the lead/.test(document.getElementById('swap').title)`, 3000), await js(`document.getElementById('swap').title`));
    const n0 = await js(`window.__alerts.length`);
    await click('#swap'); await sleep(300);
    check(`${mode}: clicking it: no pop-up, Max still lead`, (await js(`window.__alerts.length`)) === n0 && await js(`${badge('max')}==='lead'`));
  }
  const mx = backends.max.appendPrompt, pr = backends.pro.appendPrompt;
  if (mode === 'tandem') {
    check('tandem: prompts say Tandem; Pro told it has a small limit', /as in the Tandem app\. You lead/.test(mx) && /smaller usage limit/.test(mx) && /as in the Tandem app/.test(pr) && /Your plan \(Claude Pro\)/.test(pr) && /Your partner is CLAUDE PRO|Your partner is Claude Pro/i.test(mx));
    await click('#swap');
    check('tandem: Swap roles works (like Tandem)', await waitFor(`${badge('pro')}==='lead'`, 3000), await js(`JSON.stringify(window.__alerts)`));
    await click('#swap');
    await waitFor(`${badge('max')}==='lead'`, 3000);
    { // mode 0 (12-16): Max + Pro on anything; Auto-continue is switched back on for it
      await js(`window.tandem.setFailover(false)`);
      const r0 = await js(`window.tandem.task({ mode: 'general', text: 'E2E mode 0 task' })`);
      const m0 = await waitFor(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming.task')].some((x) => /MODE 0 · GENERAL[\\s\\S]*E2E mode 0 task/.test(x.textContent))`); // \\s: this regex is inside a template string
      const box0 = await waitFor(`document.getElementById('failover').checked`, 3000);
      const st0 = (await js(`window.tandem.failoverState()`)).on === true;
      check('tandem: mode 0 starts, task reaches Max, Auto-continue back on', r0.ok === true && r0.mode === 'general' && m0 && box0 && st0,
        JSON.stringify({ r0, taskShown: m0, switchOn: box0, settingOn: st0 }) + (m0 ? '' : ' | tasks shown: ' + await js(`JSON.stringify([...document.querySelectorAll('.msg.incoming.task')].map((x) => x.closest('.panel').dataset.id + ': ' + x.textContent.slice(0, 400)))`)));
      await click('#stopAll'); await sleep(300);
    }
    await submit('task', 'taskForm', 'E2E tandem task');
    check('tandem: lead message reaches Pro', await waitFor(`[...document.querySelectorAll('.panel[data-id="pro"] .msg.incoming')].some(d=>/Max \\(lead\\)/.test(d.textContent))`));
  }
  if (mode === 'prosplit') {
    check('prosplit: Max plans only (no flow_*), Pro does the hands-on work', /Max plans, Pro does[\s\S]*no flow_\* tools[\s\S]*Claude Pro/.test(mx) && /do ALL the hands-on work[\s\S]*Claude in Chrome/.test(pr));
    check('prosplit: Swap roles refused', !(await js(`window.tandem.swapRoles()`)).ok);
  }
  if (mode === 'trio') {
    const gm = backends.gemini.appendPrompt;
    check('trio: Max gets the routing guide', /Who gets which job[\s\S]*Gemini \("gemini"\): driving Flow[\s\S]*Claude Pro \("pro"\): what only Claude can do/.test(mx) && /no flow_\* tools/.test(mx));
    check('trio: Gemini = bulk/Flow, Pro = Chrome/skills', /bulk hands-on work[\s\S]*flow_\*/.test(gm) && /only Claude can do[\s\S]*don't drive Flow/.test(pr));
    check('trio: Swap roles refused', !(await js(`window.tandem.swapRoles()`)).ok);
    await submit('task', 'taskForm', 'E2E trio SENDTO:gemini');
    check('trio: lead job reaches Gemini', await waitFor(`[...document.querySelectorAll('.panel[data-id="gemini"] .msg.incoming')].some(d=>/Max \\(lead\\)/.test(d.textContent))`));
  }
  check(`${mode}: the Pro panel cannot be switched off here`, !(await js(`window.tandem.setProPanel(false)`)).ok);
  await click('#stopAll');
  await sleep(400);

  // Account clash: Max runs out while Pro's panel is open -> NOT onto the Pro account; Pro takes over as lead.
  await sendIn('max', 'mode work LIMITHIT');
  check(`${mode}: Max out -> Pro takes over as lead`, await waitFor(`${badge('pro')}==='lead' && ${badge('max')}==='helper'`, 4000));
  check(`${mode}: Max did not move onto the Pro account`, accountOf.max === 'max' && accountOf.pro === 'pro' && !!panelOut.max, `max on ${accountOf.max}`);
  check(`${mode}: Pro got the handover`, backends.pro.received.some((t) => /\[Handover from Ensemble/.test(t) && /mode work LIMITHIT/.test(t)));
  await click('#stopAll');
  await sleep(300);
  if (mode !== 'tandem') {
    panelOut.max = Date.now() - 1;
    comeBack('max');
    check(`${mode}: Max back -> lead again, asked to get a status`, await waitFor(`${badge('max')}==='lead' && ${badge('pro')}==='helper'`, 3000) && backends.max.received.some((t) => /you \(Max\) have usage again and are the LEAD again[\s\S]*Pro led/.test(t)));
  }
  await click('#stopAll');
  await sleep(300);
  // A mode that needs other panels restarts Ensemble (saved only in tests).
  const r = await js(`window.tandem.setTeamMode('team')`);
  check(`${mode}: switching to Claude + Gemini needs a restart`, r.ok && r.restart === true);

  const pass = results.filter(Boolean).length;
  console.log(`\nE2E (mode ${mode}): ${pass}/${results.length} passed`);
  return pass === results.length;
}

// --- "Claude plans, free AIs do" (12-14): npx electron . --e2e <dir> --mode freesplit ---
async function runFreeMode({ js, sleep, results, check, waitFor, click, submit, ctx, badge, sendIn }) {
  const { backends } = ctx;
  check('freesplit: panels max,free (no Gemini)', await waitFor(`[...document.querySelectorAll('.panel')].map(p=>p.dataset.id).join()==='max,free'`));
  check('freesplit: select shows the mode; Providers button shown; Pro switch free to use', await waitFor(`document.getElementById('teamMode').value==='freesplit' && !document.getElementById('providersBtn').hidden && !document.getElementById('proPanel').disabled`, 4000));
  check('freesplit: Max lead, Free AI helper', await js(`${badge('max')}==='lead' && ${badge('free')}==='helper'`));
  const mx = backends.max.appendPrompt, fr = backends.free.appendPrompt;
  check('freesplit: Max plans, gives SMALL jobs, keeps Flow/Chrome/skills, privacy rule', /Claude plans, free AIs do[\s\S]*SMALL jobs[\s\S]*do Flow \(flow_\* tools\), Claude in Chrome, skills and QC yourself[\s\S]*never paste the CONTENTS of product files/.test(mx));
  check('freesplit: Free AI = research jobs, sources, no Flow / browser', /You \(Free AI\) do the research and reading jobs/.test(fr) && /no browser and no Flow tools/.test(fr) && /source URL/.test(fr) && !/flow_look/.test(fr) && /FREE AI \(FREE MODELS\)/.test(fr));
  check('freesplit: Swap roles refused', !(await js(`window.tandem.swapRoles()`)).ok);
  check('freesplit: Free panel button says Providers', await waitFor(`document.querySelector('.panel[data-id="free"] .login').textContent==='Providers'`, 3000));
  // Providers dialog
  await click('#providersBtn');
  check('providers: dialog opens with the 6 official providers, no Pollinations', await waitFor(`!document.getElementById('provView').hidden && document.querySelectorAll('#provList .prov').length===6`, 3000) && !(await js(`/pollinations/i.test(document.getElementById('provList').innerHTML)`)));
  check('providers: only Ollama + Google AI Studio marked "product files OK"', await js(`[...document.querySelectorAll('#provList .prov')].filter(r=>r.querySelector('.pok')).map(r=>r.dataset.id).sort().join()==='gemini,ollama'`));
  await js(`(()=>{const r=document.querySelector('#provList .prov[data-id="groq"]'); r.querySelector('.pkey').value='gsk_E2E_SECRET_1'; r.querySelector('.psave').click(); return 0})()`);
  await waitFor(`/key saved/.test(document.querySelector('#provList .prov[data-id="groq"]').textContent)`, 3000);
  const pv = await js(`window.tandem.providers()`);
  check('providers: key saved via the window, never shown back', pv.providers.find((p) => p.id === 'groq').hasKey && !JSON.stringify(pv).includes('gsk_E2E_SECRET_1') && !(await js(`document.body.innerHTML.includes('gsk_E2E_SECRET_1')`)));
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))`);
  check('providers: Esc closes the dialog', await waitFor(`document.getElementById('provView').hidden`, 2000));
  await click('.panel[data-id="free"] .login');
  check('providers: the Free panel\'s Providers button opens it too', await waitFor(`!document.getElementById('provView').hidden`, 2000));
  await js(`document.getElementById('provClose').click()`);
  // team work
  await submit('task', 'taskForm', 'E2E free SENDTO:free');
  check('freesplit: lead job reaches Free AI', await waitFor(`[...document.querySelectorAll('.panel[data-id="free"] .msg.incoming')].some(d=>/Max \\(lead\\)/.test(d.textContent))`));
  await click('#stopAll');
  await sleep(400);
  await sendIn('free', 'free work LIMITHIT');
  check('freesplit: every free provider out -> Max gets the handover, stays lead', await waitFor(`${badge('max')}==='lead'`, 3000) && await (async () => { for (let i = 0; i < 40; i++) { if (backends.max.received.some((t) => /\[Handover from Ensemble/.test(t) && /free work LIMITHIT/.test(t))) return true; await sleep(100); } return false; })());
  await click('#stopAll');
  await sleep(300);
  const r = await js(`window.tandem.setTeamMode('split')`);
  check('freesplit: switching to "Claude plans, Gemini does" needs a restart', r.ok && r.restart === true);
  const pass = results.filter(Boolean).length;
  console.log(`\nE2E (mode freesplit): ${pass}/${results.length} passed`);
  return pass === results.length;
}

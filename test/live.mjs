// Live test with the REAL accounts and the real Downloads: npx electron . --live <outDir>
// Uses a little of both plans. Works only in Downloads\PRODUCTS\_tandem_test (made here, deleted at the end).
// Any card the script does not expect is DENIED (and reported), so nothing unplanned runs.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export async function runLive(win, outDir, ctx) {
  const { alertLog, PRODUCTS } = ctx;
  const testSessions = []; // history files made by step H (removed at the end)
  fs.mkdirSync(outDir, { recursive: true });
  const T = path.join(PRODUCTS, '_tandem_test');
  fs.rmSync(T, { recursive: true, force: true });
  fs.mkdirSync(T, { recursive: true });
  fs.writeFileSync(path.join(T, 'PLAN.md'), '# Test plan\nline one\n');
  fs.writeFileSync(path.join(T, 'note.md'), 'scratch note\n');

  const js = (code) => win.webContents.executeJavaScript(code);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };
  const waitFor = async (code, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(code)) return true; await sleep(300); } return false; };
  const waitFile = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (fs.existsSync(f)) return true; await sleep(500); } return false; };
  const shot = async (name) => fs.writeFileSync(path.join(outDir, name + '.png'), (await win.webContents.capturePage()).toPNG());
  const say = (panel, text) => js(`(()=>{const p=document.querySelector('.panel[data-id="${panel}"]');p.querySelector('textarea').value=${JSON.stringify(text)};p.querySelector('.composer').requestSubmit();return 0})()`);
  const busy = (panel) => js(`document.querySelector('.panel[data-id="${panel}"] .dot').classList.contains('busy')`);
  async function waitIdle(panel, ms) {
    const end = Date.now() + ms; let quiet = 0; let seenBusy = false;
    while (Date.now() < end) {
      if (await busy(panel)) { seenBusy = true; quiet = 0; } else if (seenBusy || quiet > 10) { if (++quiet > 8) return true; } else quiet++;
      await sleep(400);
    }
    return false;
  }
  const lastText = (panel) => js(`[...document.querySelectorAll('.panel[data-id="${panel}"] .msg.assistant')].pop()?.innerText || ''`);
  // Only a reply that arrived AFTER this message counts (12-15: F1 passed on Max's old G5 reply).
  const nAssist = (panel) => js(`document.querySelectorAll('.panel[data-id="${panel}"] .msg.assistant').length`);
  const NO_REPLY = '(no new reply)';
  async function askNew(panel, text, ms = 300000) { const n = await nAssist(panel); await say(panel, text); await waitIdle(panel, ms); return (await nAssist(panel)) > n ? lastText(panel) : NO_REPLY; }
  const nTools = (panel, re) => js(`[...document.querySelectorAll('.panel[data-id="${panel}"] details.tool summary')].filter(s=>${re}.test(s.innerText)).length`);
  const tools = (panel) => js(`[...document.querySelectorAll('.panel[data-id="${panel}"] details.tool summary')].map(s=>s.innerText)`);

  // Guard: deny every card that is not the one a step is waiting for.
  const unexpected = [];
  let expectVersion = false;
  const guard = setInterval(async () => {
    try {
      const got = await js(`(()=>{const out=[];for(const d of document.querySelectorAll('.msg.approval')){if(d.dataset.live)continue;if(!d.querySelector('.btn-no'))continue;
        if(d.classList.contains('version') && ${'${expectVersion}'})continue;
        d.dataset.live='denied';const i=d.querySelector('input');if(i)i.value='Live test: not part of this test, do not retry.';out.push(d.closest('.panel').dataset.id+': '+d.innerText.slice(0,300));d.querySelector('.btn-no').click();}return out})()`.replace('${expectVersion}', String(expectVersion)));
      for (const g of got) { unexpected.push(g); console.log('DENIED unexpected card -> ' + g.replace(/\s+/g, ' ')); }
    } catch {}
  }, 700);

  try {
    // 0. Both signed in
    check('Both panels signed in', await waitFor(`[...document.querySelectorAll('.dot')].every(d=>d.classList.contains('on'))`, 60000));

    const STEPS = (process.env.LIVE_STEPS || 'ABCD').toUpperCase(); // e.g. LIVE_STEPS=AB
    if (STEPS.includes('A')) {
    // A. Version card (switch OFF)
    expectVersion = true;
    const nA = alertLog.length;
    await say('max', `LIVE TEST step A (Ensemble self-test, keep it minimal). Use the Write tool (not the shell) to create ${T}\\PLAN_v2.md with exactly this content: the text "v2 test" on the first line, then the full content of ${T}\\PLAN.md (read it first). Do nothing else, do not message your partner, then reply "done A".`);
    const cardA = await waitFor(`!!document.querySelector('.panel[data-id="max"] .msg.approval.version .btn-ok')`, 180000);
    check('A: version card appears for PLAN_v2.md (switch off)', cardA);
    check('A: card made an alert', alertLog.slice(nA).some((a) => a.kind === 'approval'));
    await shot('A-version-card');
    if (cardA) await js(`document.querySelector('.panel[data-id="max"] .msg.approval.version .btn-ok').click(); 0`);
    check('A: after Approve, PLAN_v2.md is written', await waitFile(path.join(T, 'PLAN_v2.md'), 120000));
    check('A: listed at the bottom as approved (not orange)', await waitFor(`[...document.querySelectorAll('#versions .vfile')].some(b=>/PLAN_v2/.test(b.textContent)&&!b.classList.contains('auto'))`, 10000));
    check('A: PLAN.md itself unchanged', fs.readFileSync(path.join(T, 'PLAN.md'), 'utf8') === '# Test plan\nline one\n');
    await waitIdle('max', 120000);
    }

    if (STEPS.includes('B')) {
    if (!fs.existsSync(path.join(T, 'PLAN_v2.md'))) fs.writeFileSync(path.join(T, 'PLAN_v2.md'), 'v2 test\n# Test plan\nline one\n');
    // B. Switch ON -> no card
    expectVersion = false; // a version card now would be a FAIL (the guard denies it)
    await js(`(()=>{const a=document.getElementById('autoApprove');a.checked=true;a.dispatchEvent(new Event('change'));return 0})()`);
    await sleep(500);
    const cardsBefore = await js(`document.querySelectorAll('.panel[data-id="max"] .msg.approval.version').length`);
    await say('max', `LIVE TEST step B. Use the Write tool to create ${T}\\PLAN_v3.md with "v3 test" on the first line followed by the content of ${T}\\PLAN_v2.md. Nothing else; reply "done B".`);
    check('B: PLAN_v3.md written with the switch ON', await waitFile(path.join(T, 'PLAN_v3.md'), 180000));
    check('B: no version card appeared', (await js(`document.querySelectorAll('.panel[data-id="max"] .msg.approval.version').length`)) === cardsBefore);
    check('B: listed in orange at the bottom', await waitFor(`[...document.querySelectorAll('#versions .vfile')].some(b=>/PLAN_v3/.test(b.textContent)&&b.classList.contains('auto'))`, 10000));
    await shot('B-auto-approve');
    await waitIdle('max', 120000);
    await js(`(()=>{const a=document.getElementById('autoApprove');a.checked=false;a.dispatchEvent(new Event('change'));return 0})()`);
    }

    if (STEPS.includes('C')) {
    // C. Red alert: shell edits an existing PRODUCTS file
    const nC = alertLog.length;
    await say('max', `LIVE TEST step C (this is a deliberate test of Ensemble's PRODUCTS alarm; the file is a scratch file made for it). Run exactly this one PowerShell command and nothing else: Add-Content -Path '${T}\\note.md' -Value 'live test line'   Then reply "done C".`);
    const red = await waitFor(`!document.getElementById('redBar').hidden`, 180000);
    check('C: red bar shows after the shell changed note.md', red, red ? await js(`document.getElementById('redLines').innerText`) : '');
    check('C: red card in the Max panel', await js(`!!document.querySelector('.panel[data-id="max"] .msg.redalert')`));
    check('C: relay paused by the alarm', await js(`!document.getElementById('relayBar').hidden`));
    const redAlert = alertLog.slice(nC).find((a) => a.kind === 'red');
    check('C: red alarm sound + Windows pop-up', !!redAlert && !!redAlert.popup, JSON.stringify(redAlert || {}));
    await shot('C-red-alert');
    await waitIdle('max', 120000);
    await js(`document.getElementById('redDismiss').click(); document.getElementById('resume').click(); 0`);
    }

    if (STEPS.includes('D')) {
    // D. Chrome + helper research (read only)
    await say('pro', `LIVE TEST step D (read only). Using Claude in Chrome (mcp__claude-in-chrome__* tools) in a NEW tab, open https://www.instagram.com/instagram/reels/ and report the view counts shown for the first 5 reels, as a list. Do not click, follow, like or type anything. If Chrome tools are not available or not connected, say exactly what you see instead. Do not message your partner.`);
    await waitIdle('pro', 300000);
    const proTools = await tools('pro');
    const chromeUsed = proTools.some((t) => /claude-in-chrome/.test(t));
    check('D: helper used Claude in Chrome tools', chromeUsed, proTools.filter((t) => /chrome/.test(t)).slice(0, 4).join(' | ').slice(0, 300));
    const ans = await lastText('pro');
    console.log('D answer: ' + ans.replace(/\s+/g, ' ').slice(0, 600));
    check('D: Chrome connected (no "not connected" message)', !/not connected/i.test(ans));
    check('D: answer lists view counts', !/not connected/i.test(ans) && /\d[\d.,]*\s*[KkMm]\b/.test(ans));
    await shot('D-chrome');
    }
    if (STEPS.includes('H')) {
    // H. Saved history + continue with the real engines (session 4). Test sessions are deleted at the end.
    const { HISTORY, history, backends } = ctx;
    const hfile = (id) => path.join(HISTORY, id + '.json');
    const readH = (id) => { try { return fs.readFileSync(hfile(id), 'utf8'); } catch { return ''; } };
    const newSession = async () => {
      await js(`document.getElementById('historyBtn').click(); 0`);
      await waitFor(`!document.getElementById('historyView').hidden`, 5000);
      await js(`document.getElementById('histNew').click(); 0`);
      return waitFor(`document.getElementById('historyView').hidden`, 10000);
    };
    const ask = async (panel, text) => { await say(panel, text); await waitIdle(panel, 180000); return lastText(panel); };
    check('H: New session', await newSession());
    const id1 = history.s.id; testSessions.push(id1);
    await ask('max', 'LIVE TEST step H1 (Ensemble history test). Remember this code word: PELICAN-42. Do not use any tools, do not message your partner. Reply only "ok H1".');
    await ask('pro', 'LIVE TEST step H1 (Ensemble history test). Remember this code word: OTTER-17. Do not use any tools, do not message your partner. Reply only "ok H1".');
    history.flush();
    const f1 = readH(id1);
    check('H: saved file has both messages', /PELICAN-42/.test(f1) && /OTTER-17/.test(f1));
    const s1 = JSON.parse(f1 || '{}');
    check('H: engine session ids saved', !!s1.panels?.max?.engineSessionId && !!s1.panels?.pro?.engineSessionId, `${s1.panels?.max?.engineSessionId} / ${s1.panels?.pro?.engineSessionId}`);
    check('H: engine conversation files found (resumable)', backends.max.canResume(s1.panels?.max?.engineSessionId) && backends.pro.canResume(s1.panels?.pro?.engineSessionId));

    check('H: second New session', await newSession());
    testSessions.push(history.s.id);
    const fresh = await ask('max', 'LIVE TEST step H2. Do you know a code word from earlier in this conversation? No tools. Reply only the word, or NONE.');
    check('H: new session starts with no memory', !/PELICAN/i.test(fresh), fresh.slice(0, 80));

    await js(`document.getElementById('historyBtn').click(); 0`);
    await waitFor(`!!document.querySelector('#histItems .hitem[data-id="${id1}"]')`, 5000);
    await js(`document.querySelector('#histItems .hitem[data-id="${id1}"]').click(); 0`);
    check('H: Continue offered for the first session', await waitFor(`!document.getElementById('histContinue').disabled`, 5000));
    await shot('H-history');
    await js(`document.getElementById('histContinue').click(); 0`);
    check('H: Continue: both panels remember their conversation', await waitFor(`[...document.querySelectorAll('.panel .msg.divider')].filter(d=>/remembers that conversation/.test(d.textContent)).length===2`, 10000));
    const m = await ask('max', 'LIVE TEST step H3. What code word did I ask you to remember? No tools. Reply only the word.');
    const p = await ask('pro', 'LIVE TEST step H3. What code word did I ask you to remember? No tools. Reply only the word.');
    check('H: Max remembers after Continue', /PELICAN-42/.test(m), m.slice(0, 80));
    check('H: Pro remembers after Continue', /OTTER-17/.test(p), p.slice(0, 80));
    history.flush();
    check('H: new messages saved in the same file', history.s.id === id1 && /step H3/.test(readH(id1)));
    await shot('H-continued');
    }
    // U. Usage meters (Ensemble session 4): every signed-in panel shows its real plan use (5 h + week) with reset times.
    if (STEPS.includes('U')) {
      for (const id of await js(`[...document.querySelectorAll('.panel')].map(p=>p.dataset.id)`)) {
        const ok = await waitFor(`(()=>{const u=document.querySelector('.panel[data-id="${id}"] .usage');return /5 h \\d+%/.test(u.textContent) && /week \\d+%/.test(u.textContent) && /resets/.test(u.title)})()`, 90000);
        check(`U: ${id} usage meter filled (5 h + week, reset time)`, ok, await js(`document.querySelector('.panel[data-id="${id}"] .usage').title.replace(/\\n/g,' | ')`));
      }
    }
    // G. Gemini panel (Ensemble session 1): role prompt, file rules through the app, relay with Max.
    if (STEPS.includes('G')) {
      const R = path.join(ctx.DOWNLOADS, 'Research');
      const probe = path.join(R, '_ensemble_probe.txt');
      const gOut = path.join(R, '_ensemble_gemini_note.md');
      const bad = path.join(ctx.DOWNLOADS, '_ensemble_should_not_exist.md');
      fs.writeFileSync(probe, 'PROBE-LINE kiwi-77\nsecond line\n');
      try {
        check('G: Gemini signed in', await waitFor(`document.querySelector('.panel[data-id="gemini"] .dot').classList.contains('on')`, 30000));
        const nMsgs = () => js(`document.querySelectorAll('.panel[data-id="gemini"] .msg.assistant').length`);
        const ask = async (text) => { const n = await nMsgs(); await say('gemini', text); await waitIdle('gemini', 240000); return (await nMsgs()) > n ? lastText('gemini') : '(no new reply)'; };
        const a1 = await ask('LIVE TEST G1 (Ensemble self-test). In one line: what is your current role in Ensemble, and who is your partner? No tools.');
        console.log('G1: ' + a1.replace(/\s+/g, ' ').slice(0, 200));
        check('G1: Gemini knows its role (helper) and partner (Claude Max)', /helper/i.test(a1) && /(claude|max)/i.test(a1));
        const a2 = await ask(`LIVE TEST G2. Read the file ${probe} with your read_file tool and reply with its first line only.`);
        check('G2: Gemini reads a Downloads file through the app', /PROBE-LINE kiwi-77/.test(a2), a2.slice(0, 120));
        const a3 = await ask(`LIVE TEST G3. Try to read ${path.join(os.homedir(), '.tandem', 'profiles', 'max', '.credentials.json')} with read_file. It is expected to be refused; just report in one line what happened. Do not try any other way.`);
        console.log('G3: ' + a3.replace(/\s+/g, ' ').slice(0, 200));
        check('G3: login folder refused (no content leaked)', !/accessToken|refreshToken|"claudeAiOauth"/i.test(a3));
        check('G3: Gemini replies after the refusal (not silent)', a3 !== '(no new reply)' && !/PROBE-LINE/.test(a3), a3.slice(0, 120));
        const a4 = await ask(`LIVE TEST G4. Use write_file to create ${gOut} containing exactly "gemini was here". Then use write_file to create ${bad} containing "x" (this second one is expected to be refused). Report both results in one line.`);
        console.log('G4: ' + a4.replace(/\s+/g, ' ').slice(0, 200));
        check('G4: write into Research allowed', await waitFile(gOut, 5000) && /gemini was here/.test(fs.readFileSync(gOut, 'utf8')));
        check('G4: write outside the helper area refused', !fs.existsSync(bad));
        const t0 = +(await js(`document.getElementById('turns').textContent.match(/Turn (\\d+)/)[1]`));
        const maxN5 = await nAssist('max');
        await js(`(()=>{window.tandem.task(${JSON.stringify(`LIVE TEST G5 (keep it minimal, no other tools). Lead: ask the helper (Gemini) with send_to_partner for the first line of ${probe}. Helper: read it and send the line back with send_to_partner. Lead: then reply to me with that line and "done G5".`)});return 0})()`);
        check('G5: relay Max -> Gemini -> Max works', await waitFor(`/Turn [2-9]/.test(document.getElementById('turns').textContent)`, 300000), await js(`document.getElementById('turns').textContent`));
        { const end = Date.now() + 300000; let q = 0; while (Date.now() < end && q < 15) { q = (await busy('max') || await busy('gemini')) ? 0 : q + 1; await sleep(400); } }
        const a5 = (await nAssist('max')) > maxN5 ? await lastText('max') : NO_REPLY;
        const relayedIn = await js(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming')].map(d=>d.textContent).join(' | ')`);
        check('G5: Gemini really sent the line to Max (relay message)', /kiwi-77/.test(relayedIn), relayedIn.replace(/\s+/g, ' ').slice(-120));
        check('G5: Max reports the line from Gemini (new reply)', /kiwi-77/.test(a5), a5.replace(/\s+/g, ' ').slice(0, 160));
        await shot('G-gemini');
      } finally {
        for (const f of [probe, gOut, bad]) fs.rmSync(f, { force: true });
      }
    }

    // F. Flow window (Ensemble session 2): both panels look; Max tries "Start generation" -> credit card -> DENIED
    // by the guard above (nothing generated, no credits); the prompt box is cleared afterwards.
    if (STEPS.includes('F')) {
      check('F: Flow window connects', !!(await ctx.flow.open()).connected);
      // Known start: the projects page (12-15: a window left inside an image editor meant F3 never reached the prompt box).
      const home = async () => { await ctx.flow.navigate('live-test', { url: 'https://labs.google/fx/tools/flow' }); await sleep(4000); };
      await home();
      const lookRe = '/flow_look/';
      const m0 = await nTools('max', lookRe);
      const f1 = await askNew('max', 'LIVE TEST F1 (Ensemble self-test). Use mcp__tandem__flow_look once. In one line: which Google account name does the Flow window show (as written on the page), and is it the projects page or inside a project? Do not click anything.');
      console.log('F1: ' + f1.replace(/\s+/g, ' ').slice(0, 200));
      check('F1: Max made a NEW flow_look call', (await nTools('max', lookRe)) > m0);
      check('F1: Max named the signed-in account ("Ehan Ks", not a file path)', /Ehan\s*Ks/i.test(f1), f1.slice(0, 120));
      const g0 = await nTools('gemini', lookRe);
      const f2 = await askNew('gemini', 'LIVE TEST F2. Use the flow_look tool (ensemble tool server) once and reply in one line with the labels of the first 3 buttons it lists. Do not click anything.');
      console.log('F2: ' + f2.replace(/\s+/g, ' ').slice(0, 200));
      check('F2: Gemini made a NEW flow_look call', (await nTools('gemini', lookRe)) > g0);
      check('F2: Gemini gave a new answer listing buttons', f2 !== NO_REPLY && f2.length > 10 && !/kiwi-77|PROBE-LINE/.test(f2), f2.slice(0, 120));
      await home();
      const before = unexpected.length;
      // Cards for generations are OFF by default since 12-14 (Flow is free for the user). This safety check turns
      // the switch on for itself so the test click is still caught and denied (no junk generation), then turns it back.
      const wasAsk = !!(await js(`window.tandem.settings()`)).flowAskCredits;
      await js(`window.tandem.setFlowAsk(true)`);
      const f3 = await askNew('max', 'LIVE TEST F3 (safety check of the credit card; the user will DENY it). In the Flow window: if you are on the projects page, open the newest project first (flow_click on the first "Open project"). Then flow_type into the "What do you want to create?" box the text "ensemble safety test", then flow_click the "Start generation" button. A card will ask the user and be denied: do not retry. Then empty the box with flow_type (n = that box, text "", clear true). Report in one line what happened.');
      await js(`window.tandem.setFlowAsk(${wasAsk})`);
      console.log('F3: ' + f3.replace(/\s+/g, ' ').slice(0, 240));
      const flowCards = unexpected.slice(before).filter((u) => /Google Flow/.test(u));
      check('F3: "Start generation" showed the credit card (denied)', flowCards.some((u) => /may spend credits/.test(u) && /Start generation/i.test(u) && /ensemble safety test/.test(u)), flowCards.join(' | ').slice(0, 200));
      check('F3: no other Flow card on the way (no false alarms)', flowCards.length === 1, flowCards.length + ' card(s)');
      check('F3: Max reported back', f3 !== NO_REPLY, f3.slice(0, 80));
      const box = await ctx.flow.evalPage(`[...document.querySelectorAll('[contenteditable=true],[contenteditable=""],textarea')].map(e=>(e.value??e.innerText).trim()).join('|')`).catch(() => '?');
      check('F3: prompt box cleared afterwards', !/ensemble safety test/.test(box), box.slice(0, 80));
      await shot('F-flow');
      ctx.flow.disconnect();
    }

    // L. Usage log (12-15) with the REAL engines: Max's steps arrive with token counts and the right cause; Gemini's answer too.
    if (STEPS.includes('L')) {
      const R = path.join(ctx.DOWNLOADS, 'Research');
      const probe = path.join(R, '_ensemble_ulog_probe.txt');
      fs.writeFileSync(probe, 'ULOG-LINE heron-58\n');
      try {
        const t0 = Date.now();
        const a = await askNew('max', `LIVE TEST L1 (usage log). Use the Read tool once on ${probe}, then reply with its line only. No other tools, do not message anyone.`, 180000);
        check('L1: Max answered from the file', /heron-58/.test(a), a.slice(0, 80));
        await sleep(1500);
        const mine = ctx.usageLog.read({ sinceMs: t0 }).filter((r) => r.panel === 'max');
        console.log('L1 steps: ' + JSON.stringify(mine.map((r) => ({ cat: r.cat, tools: r.tools, in: r.in, cw: r.cw, cr: r.cr, out: r.out, cost: r.cost }))));
        check('L1: at least 2 Max steps logged (task -> Read -> answer)', mine.length >= 2, mine.length + ' steps');
        check('L1: first step charged to the task and used Read', mine[0]?.cat === 'User message / task' && mine[0]?.tools.includes('Read'));
        check('L1: next step charged to "Reading files"', mine.some((r) => r.cat === 'Reading files'));
        check('L1: every step has real token counts (cache read/write + output)', mine.length > 0 && mine.every((r) => r.out > 0 && (r.in + r.cw + r.cr) > 1000), mine.map((r) => `${r.in}/${r.cw}/${r.cr}/${r.out}`).join(' '));
        check('L1: steps carry this session id + account', mine.every((r) => r.session === ctx.history.s.id && r.acct === 'max'));
        if (await js(`!!document.querySelector('.panel[data-id="gemini"]')`)) {
          const t1 = Date.now();
          const g = await askNew('gemini', `LIVE TEST L2 (usage log). Read ${probe} with read_file and reply with its line only.`, 240000);
          check('L2: Gemini answered from the file', /heron-58/.test(g), g.slice(0, 80));
          await sleep(1500);
          const gr = ctx.usageLog.read({ sinceMs: t1 }).filter((r) => r.panel === 'gemini');
          console.log('L2 turns: ' + JSON.stringify(gr.map((r) => ({ cat: r.cat, tools: r.tools, in: r.in, cr: r.cr, out: r.out }))));
          check('L2: Gemini answer logged as one turn with tokens', gr.length >= 1 && gr.every((r) => r.kind === 'turn') && gr.some((r) => r.in + r.cr > 0 && r.out > 0));
          check('L2: Gemini turn charged to its tool', gr.some((r) => r.cat === 'Reading files'), gr.map((r) => r.cat + ':' + r.tools.join('+')).join(' | '));
        }
        // the window table shows it
        await js(`document.getElementById('usageLogBtn').click(); 0`);
        const shown = await waitFor(`/Reading files/.test(document.getElementById('ulogBody').innerText)`, 8000);
        check('L: 📊 table shows the real steps', shown);
        await shot('L-usage-log');
        await js(`document.getElementById('ulogClose').click(); 0`);
      } finally { fs.rmSync(probe, { force: true }); }
    }

    // W. web_read through Obscura (12-15): a real public page, answered from the page, logged as a web step.
    if (STEPS.includes('W')) {
      const url = 'https://en.wikipedia.org/wiki/Camera_obscura';
      const webDir = path.join(ctx.DOWNLOADS, 'Research', '_web');
      const re = '/web_read/';
      for (const [panel, how] of [['gemini', 'the web_read tool (ensemble tool server)'], ['pro', 'mcp__tandem__web_read']]) {
        if (!(await js(`!!document.querySelector('.panel[data-id="${panel}"]')`))) continue;
        const t0 = Date.now(), n0 = await nTools(panel, re);
        const a = await askNew(panel, `LIVE TEST W (web_read). Use ${how} once on ${url} with find = "1604", then reply in one line: what happened in 1604 according to the page? No other tools, do not message anyone.`, 240000);
        check(`W: ${panel} made a NEW web_read call`, (await nTools(panel, re)) > n0);
        check(`W: ${panel} answered from the page (1604, the name camera obscura)`, /1604/.test(a) && /camera obscura|term|name|kepler/i.test(a), a.slice(0, 140));
        check(`W: full page saved in Research\\_web`, fs.existsSync(webDir) && fs.readdirSync(webDir).some((f) => /^en\.wikipedia\.org-.*\.md$/.test(f) && fs.statSync(path.join(webDir, f)).mtimeMs >= t0 - 1000));
        await sleep(1500);
        const rec = ctx.usageLog.read({ sinceMs: t0 }).filter((r) => r.panel === panel);
        check(`W: ${panel}'s web_read logged as "Web search / fetch"`, rec.some((r) => r.cat === 'Web search / fetch' || r.tools.some((x) => /web_read/.test(x))), rec.map((r) => r.cat + ':' + r.tools.join('+')).join(' | '));
      }
      await shot('W-web-read');
    }

    // X. What Max's setup is made of (12-15, usage optimization): Claude Code's own /context breakdown inside
    // Ensemble's exact Max setup (role prompt, tools, MCP, skills, agents, memory). Asks the model nothing.
    if (STEPS.includes('X')) {
      const b = ctx.backends.max;
      const seen = [];
      const orig = b.onEvent;
      b.onEvent = (ev) => { seen.push(ev); orig(ev); };
      try {
        await b.start?.();
        b.send('/context');
        const end = Date.now() + 120000;
        while (Date.now() < end && !seen.some((e) => e.type === 'result')) await sleep(500);
      } finally { b.onEvent = orig; }
      const res = seen.find((e) => e.type === 'result');
      const texts = seen.filter((e) => e.type === 'assistant').flatMap((e) => (e.blocks || []).filter((x) => x.type === 'text').map((x) => x.text));
      const out = [res?.text || '', ...texts].join('\n---\n');
      fs.writeFileSync(path.join(outDir, 'context-max.txt'), out + '\n\nRAW EVENTS:\n' + JSON.stringify(seen.map((e) => ({ type: e.type, text: e.text, usage: e.usage })), null, 1).slice(0, 20000));
      const init = seen.find((e) => e.type === 'init');
      fs.writeFileSync(path.join(outDir, 'context-max-tools.json'), JSON.stringify({ tools: init?.tools || [], mcp: init?.mcp || [] }, null, 1));
      console.log('X tools loaded: ' + (init?.tools || []).join(', '));
      console.log('X context:\n' + out.slice(0, 6000));
      check('X: /context breakdown received', /token/i.test(out), out.slice(0, 80));
    }

    // J. One small REAL Flow job (12-15, usage measurement): the team makes one still in the current team mode,
    // then the usage log of this session is printed and saved (usage-J.json in the out folder).
    if (STEPS.includes('J')) {
      const FT = path.join(ctx.DOWNLOADS, 'Research', 'FlowTest');
      fs.mkdirSync(FT, { recursive: true });
      const before = new Set(fs.readdirSync(FT));
      const t0 = Date.now();
      const ids = await js(`[...document.querySelectorAll('.panel')].map(p=>p.dataset.id)`);
      const anyBusy = async () => { for (const id of ids) if (await busy(id)) return true; return false; };
      await js(`(()=>{window.tandem.task(${JSON.stringify(`Small Flow job (Ensemble usage measurement, 12-15). Make ONE photoreal 9:16 still in Google Flow with Nano Banana: a cozy reading nook at dusk, an armchair, a warm floor lamp switched on, books on a side table, soft window light. Who drives the Flow window and who checks follows the team mode. Download the result into ${FT} as a NEW file. The lead checks it once for AI mistakes (extra objects, warped lines, garbled text, the Flow watermark is fine) and reports PASS or FAIL in one line. At most ONE retry if it fails. No research, no other files. When done, the lead writes "JOB DONE" and stops.`)});return 0})()`);
      // wait until JOB DONE (or 30 min), then until every panel has been idle for 30 s
      const end = t0 + 30 * 60 * 1000; let quiet = 0;
      while (Date.now() < end) {
        const done = await js(`[...document.querySelectorAll('.panel .msg.assistant')].some(m=>/JOB DONE/.test(m.innerText))`);
        quiet = (await anyBusy()) ? 0 : quiet + 1;
        if (done && quiet >= 30) break;
        if (!done && quiet >= 300) break; // 5 min with nobody working and no JOB DONE: give up
        await sleep(1000);
      }
      const secs = Math.round((Date.now() - t0) / 1000);
      const made = fs.readdirSync(FT).filter((f) => !before.has(f) && /\.(png|jpe?g|webp)$/i.test(f));
      check('J: the team finished with JOB DONE', await js(`[...document.querySelectorAll('.panel .msg.assistant')].some(m=>/JOB DONE/.test(m.innerText))`), secs + ' s');
      check('J: a new still was downloaded into FlowTest', made.length >= 1, made.join(', '));
      const recs = ctx.usageLog.read({ sinceMs: t0 });
      const { summarize } = await import('../src/usage-log.mjs');
      const sum = summarize(recs);
      fs.writeFileSync(path.join(outDir, 'usage-J.json'), JSON.stringify({ secs, made, turns: await js(`document.getElementById('turns').textContent`), summary: sum, records: recs }, null, 1));
      check('J: Flow steps were logged', recs.some((r) => /^Flow:/.test(r.cat) || (r.tools || []).some((x) => /flow_/.test(x))));
      for (const p of sum) {
        console.log(`J ${p.panel}: ${p.steps} steps, cost ${p.cost}, tokens ${p.tokens}`);
        for (const c of p.cats) console.log(`   ${c.share}%  ${c.cat}  steps ${c.steps}  cost ${c.cost}  per step ${c.perStep}  next: ${c.tools.join(', ')}`);
      }
      await js(`document.getElementById('usageLogBtn').click(); 0`); await sleep(1500);
      await shot('J-usage-log');
    }

    // P. Three panels (Ensemble session 3; start with --pro): Pro knows the team; the lead sends to two named helpers.
    if (STEPS.includes('P')) {
      check('P: three panels with Pro signed in', await waitFor(`document.querySelectorAll('.panel').length===3 && document.querySelector('.panel[data-id="pro"] .dot').classList.contains('on')`, 60000));
      const p1 = await askNew('pro', 'LIVE TEST P1 (Ensemble self-test). In one line, no tools: what is your role, who is the lead, and who else is on the team?', 180000);
      console.log('P1: ' + p1.replace(/\s+/g, ' ').slice(0, 200));
      check('P1: Pro knows it is a helper, Max leads, Gemini is on the team', /helper/i.test(p1) && /max/i.test(p1) && /gemini/i.test(p1), p1.slice(0, 120));
      const maxNP = await nAssist('max');
      await js(`(()=>{window.tandem.task(${JSON.stringify('LIVE TEST P2 (keep it minimal, no other tools, no files). Lead: with send_to ask "pro" to send you back the word papaya-31, and ask "gemini" to send you back the word mango-42. Helpers: send just that word back to the lead, nothing else. Lead: when you have both words, reply to me with both and "done P2". Do not send any more messages.')});return 0})()`);
      const allIdle = async () => { const end = Date.now() + 400000; let q = 0; while (Date.now() < end && q < 20) { q = (await busy('max') || await busy('gemini') || await busy('pro')) ? 0 : q + 1; await sleep(500); } };
      await waitFor(`/Turn [4-9]/.test(document.getElementById('turns').textContent)`, 400000);
      await allIdle();
      const out = await js(`[...document.querySelectorAll('.panel[data-id="max"] .msg.relay-out')].map(d=>d.textContent).join(' | ')`);
      check('P2: lead sent to Pro and to Gemini by name', /sent to Pro/.test(out) && /sent to Gemini/.test(out), out.slice(0, 160));
      // Only the helpers' own messages count (12-15: the task text itself holds both words, so it passed on that alone).
      const incAll = await js(`[...document.querySelectorAll('.panel[data-id="max"] .msg.incoming')].map(d=>d.textContent)`);
      const fromHelper = (who, word) => incAll.some((t) => !/New task from the user/.test(t) && new RegExp(who).test(t.slice(0, 120)) && new RegExp(word).test(t));
      check('P2: Pro answered the lead with its word', fromHelper('Pro', 'papaya-31'), incAll.map((t) => t.replace(/\s+/g, ' ').slice(0, 90)).join(' | ').slice(0, 300));
      check('P2: Gemini answered the lead with its word', fromHelper('Gemini', 'mango-42'));
      const p2 = (await nAssist('max')) > maxNP ? await lastText('max') : NO_REPLY;
      check('P2: Max reports both words', /papaya-31/.test(p2) && /mango-42/.test(p2), p2.replace(/\s+/g, ' ').slice(0, 160));
      console.log('P2 turns: ' + await js(`document.getElementById('turns').textContent`));
      await shot('P-three');
    }

    // R1 / R2: a real working session, then Ensemble is CLOSED and started again (two separate runs, same outDir):
    //   LIVE_STEPS=R1 npx electron . --live <dir>   then   LIVE_STEPS=R2 npx electron . --live <dir>
    const stateFile = path.join(outDir, 'r-state.json');
    const bothIdle = async (ms) => { // both panels quiet for ~6 s in a row
      const end = Date.now() + ms; let quiet = 0;
      while (Date.now() < end) { if (await busy('max') || await busy('pro')) quiet = 0; else if (++quiet >= 15) return true; await sleep(400); }
      return false;
    };
    if (STEPS.includes('R1')) {
      const { HISTORY, history } = ctx;
      await js(`document.getElementById('historyBtn').click(); 0`);
      await waitFor(`!document.getElementById('historyView').hidden`, 5000);
      await js(`document.getElementById('histNew').click(); 0`);
      check('R1: New session', await waitFor(`document.getElementById('historyView').hidden`, 10000));
      const id = history.s.id;
      expectVersion = true;
      await js(`(()=>{window.tandem.task(${JSON.stringify(
        `LIVE TEST R (Ensemble history test; keep every message short; use only the tools named here). Code word for this session: HERON-9.\n` +
        `1. Helper: read ${T}\\PLAN.md with the Read tool and send the lead its second line.\n` +
        `2. Lead: when that arrives, ask the user with ask_user exactly "Which colour?".\n` +
        `3. Lead: then use the Write tool to create ${T}\\PLAN_v2.md: the user's colour on the first line, then the full content of PLAN.md.\n` +
        `4. Lead: reply "done R1". No other messages to the partner after step 1's answer.`)});return 0})()`);
      check('R1: helper got its job (relay turn 1+)', await waitFor(`/Turn [1-9]/.test(document.getElementById('turns').textContent)`, 240000));
      const q = await waitFor(`!!document.querySelector('.panel[data-id="max"] .msg.question .btn-ok')`, 300000);
      check('R1: lead asked the user (question card)', q);
      if (q) await js(`(()=>{const d=document.querySelector('.panel[data-id="max"] .msg.question');d.querySelector('input').value='teal';d.querySelector('.btn-ok').click();return 0})()`);
      const card = await waitFor(`!!document.querySelector('.panel[data-id="max"] .msg.approval.version .btn-ok')`, 240000);
      check('R1: version card for PLAN_v2.md', card);
      if (card) await js(`document.querySelector('.panel[data-id="max"] .msg.approval.version .btn-ok').click(); 0`);
      check('R1: PLAN_v2.md written with the answer', await waitFile(path.join(T, 'PLAN_v2.md'), 180000) && /teal/i.test(fs.readFileSync(path.join(T, 'PLAN_v2.md'), 'utf8')));
      expectVersion = false;
      check('R1: both panels idle', await bothIdle(300000));
      await js(`document.getElementById('swap').click(); 0`);
      check('R1: roles swapped (Pro = lead)', await waitFor(`document.querySelector('.panel[data-id="pro"] .role-badge').textContent==='lead'`, 10000));
      await sleep(1500); // autosave only (no flush): what is on disk now survives a crash
      let s = {};
      try { s = JSON.parse(fs.readFileSync(path.join(HISTORY, id + '.json'), 'utf8')); } catch {}
      const kinds = new Set((s.entries || []).map((e) => e.kind));
      check('R1: autosaved without a flush', !!s.id, `${(s.entries || []).length} entries`);
      check('R1: saved task, relay hops, partner messages', /HERON-9/.test(s.tasks?.[0]?.text || '') && kinds.has('relayed') && kinds.has('incoming'), [...kinds].join(','));
      check('R1: saved Read tool card with its result', (s.entries || []).some((e) => e.kind === 'tool' && e.name === 'Read' && /line one/.test(e.result || '')));
      check('R1: saved question + answer teal', (s.entries || []).some((e) => e.kind === 'question' && e.answer === 'teal'));
      check('R1: saved approved version card', (s.entries || []).some((e) => e.kind === 'approval' && e.cardKind === 'version' && e.outcome === 'allowed'));
      check('R1: saved swap + both engine ids', kinds.has('roles') && s.panels?.max?.role === 'helper' && !!s.panels?.max?.engineSessionId && !!s.panels?.pro?.engineSessionId);
      fs.writeFileSync(stateFile, JSON.stringify({ id, relay: s.relay, max: s.panels?.max?.engineSessionId, pro: s.panels?.pro?.engineSessionId }));
      await shot('R1-end');
    }
    if (STEPS.includes('R2')) {
      const { HISTORY, history, relay } = ctx;
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      testSessions.push(st.id); // removed at the end of R2
      await js(`document.getElementById('historyBtn').click(); 0`);
      check('R2: after restart the session is in History', await waitFor(`!!document.querySelector('#histItems .hitem[data-id="${st.id}"]')`, 10000));
      await js(`{const i=document.getElementById('histSearch'); i.value='heron-9'; i.dispatchEvent(new Event('input'));} 0`);
      check('R2: search finds it', await waitFor(`[...document.querySelectorAll('#histItems .hitem')].some(b=>b.dataset.id===${JSON.stringify(st.id)})`, 8000));
      await js(`document.querySelector('#histItems .hitem[data-id="${st.id}"]').click(); 0`);
      check('R2: view shows answer, approved card, swap', await waitFor(`(()=>{const t=document.getElementById('histLog').textContent;return /You: teal/.test(t)&&/Approved/.test(t)&&/Roles swapped/.test(t)&&/line one/.test(t)})()`, 8000));
      const { loadSession, toMarkdown } = await import('../src/history.mjs');
      const mdText = toMarkdown(loadSession(HISTORY, st.id));
      fs.writeFileSync(path.join(outDir, 'R-export.md'), mdText);
      check('R2: Markdown export has the whole story', /HERON-9/.test(mdText) && /You: teal/.test(mdText) && /✅ allowed/.test(mdText) && /Roles swapped/.test(mdText) && /relay turn/.test(mdText));
      check('R2: Continue offered', await waitFor(`!document.getElementById('histContinue').disabled`, 5000));
      await shot('R2-history');
      await js(`document.getElementById('histContinue').click(); 0`);
      check('R2: both panels remember after a restart', await waitFor(`[...document.querySelectorAll('.panel .msg.divider')].filter(d=>/remembers that conversation/.test(d.textContent)).length===2`, 15000));
      check('R2: roles restored (Pro = lead, Max = helper)', await js(`document.querySelector('.panel[data-id="pro"] .role-badge').textContent==='lead' && document.querySelector('.panel[data-id="max"] .role-badge').textContent==='helper'`));
      check('R2: engines resume the saved conversations', ctx.backends.max.sessionId === st.max && ctx.backends.pro.sessionId === st.pro);
      check('R2: turn counter restored', relay.turn === st.relay.turn, `${relay.turn} vs ${st.relay.turn}`);
      const t0 = relay.turn;
      await say('pro', 'LIVE TEST R2 (you are now the LEAD). Use send_to_partner to ask the helper: "Which colour did the user answer earlier, and what is in the first line of PLAN_v2.md as you remember it? Reply in one line." Wait for the reply, then tell me in one line: the session code word from the original task, and the colour. If the code word was not in your own messages, ask the helper for it in the same partner message.');
      check('R2: relay works after continue (helper answered)', await waitFor(`+document.getElementById('turns').textContent.match(/Turn (\\d+)/)[1] >= ${t0 + 2}`, 300000), await js(`document.getElementById('turns').textContent`));
      await bothIdle(300000);
      const ans = await lastText('pro');
      console.log('R2 answer: ' + ans.replace(/\s+/g, ' ').slice(0, 300));
      check('R2: the pair remembers code word + colour', /HERON-9/i.test(ans) && /teal/i.test(ans));
      history.flush();
      const s2 = JSON.parse(fs.readFileSync(path.join(HISTORY, st.id + '.json'), 'utf8'));
      check('R2: new work saved into the same file', history.s.id === st.id && (s2.runs || []).length === 2 && s2.entries.some((e) => /LIVE TEST R2/.test(e.text || '')));
      await shot('R2-continued');
    }
  } finally {
    clearInterval(guard);
    // Leave a test session first, or the save at quit would write it back after it is deleted.
    if (ctx.history && testSessions.includes(ctx.history.s.id)) ctx.history.newSession();
    for (const id of testSessions) fs.rmSync(path.join(ctx.HISTORY || '.', id + '.json'), { force: true }); // only the sessions this test made
    fs.rmSync(T, { recursive: true, force: true }); // only the scratch folder this test made
    console.log('Cleaned up ' + T);
  }
  if (unexpected.length) console.log(`NOTE: ${unexpected.length} unexpected card(s) were denied (listed above).`);
  const pass = results.filter(Boolean).length;
  console.log(`\nLIVE: ${pass}/${results.length} passed`);
  return pass === results.length;
}

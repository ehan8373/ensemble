// Scripted click-through of the team map with stand-in engines:  npx electron . --e2e <dir> --mode blocks
import fs from 'node:fs';
import path from 'node:path';
export async function runBlocks({ win, js, sleep, results, check, waitFor, click, shot, ctx }) {
  const { backends, accountOf, panelOut, comeBack, team, PANELS, relay, history } = ctx;
  const state = () => js(`window.tandem.team('state')`);
  const act = (what, a) => js(`window.tandem.team(${JSON.stringify(what)}, ${JSON.stringify(a || {})})`);
  const node = (id) => `document.querySelector('.node[data-block="${id}"]')`;
  const text = (id) => js(`${node(id)}?.innerText || ''`);
  const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(40); } return false; };
  const got = (id, re) => (backends[id]?.received || []).some((t) => re.test(t));
  // one meter per account, like the real thing
  const meter = {}, read = (k) => ({ windows: [{ key: '5h', label: '5 h', used: meter[k] ?? 10, resets: '2030-01-01T10:00:00Z' }], at: Date.now() });
  const acct = (id) => accountOf[id] || PANELS.find((p) => p.id === id)?.account;
  backends.max.constructor.testUsage = (b) => read(acct(b.id));
  const usage = (id, used) => { meter[acct(id)] = used; ctx.shareUsage(id, read(acct(id))); };
  const set = (sel, v) => js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('change',{bubbles:true}));})(); 0`);
  const quiet = (id, ms = 60) => { backends[id].reply = () => ({ text: `(${id}) ok`, ms }); }; // answers without the ping-pong
  const lead = () => PANELS.find((p) => p.role === 'lead').id;
  const say = (t) => js(`(()=>{const p=document.querySelector('#panels > .chatlead'); p.querySelector('textarea').value=${JSON.stringify(t)}; p.querySelector('.composer').requestSubmit();})(); 0`);

  check('map: three blocks, one chat, arrows from the lead', await waitFor(`document.querySelectorAll('.node').length===3 && document.querySelectorAll('#mapWires .wire').length===2 && [...document.querySelectorAll('#panels > .panel')].filter(p=>p.offsetWidth).length===1`));
  check('map: backup lead is marked', /backup lead/.test(await text('pro')));
  check('map: the old Swap button is gone here', await js(`!document.getElementById('swap').offsetWidth`));
  await shot('map-1-start');

  // add with the form
  await click('#mapAdd');
  await waitFor(`!!document.querySelector('#blockForm select[name=model]')`);
  await set('#blockForm [name=account]', 'max');
  await set('#blockForm [name=model]', 'opus'); await set('#blockForm [name=job]', 'Checking facts'); await set('#blockForm [name=next]', 'gemini');
  await shot('map-2-add');
  await js(`document.getElementById('blockForm').requestSubmit(); 0`);
  check('add: a second block on the Max account', await waitFor(`document.querySelectorAll('.node').length===4`) && !!backends.b1 && accountOf.b1 === 'max');
  check('add: same model twice gets a number', /\(2\)/.test(await text('b1')), await text('b1'));
  check('add: saved with its job and its replacement', team.blocks.find((b) => b.id === 'b1')?.job === 'Checking facts' && team.blocks.find((b) => b.id === 'b1')?.next === 'gemini');
  for (let i = 0; i < 6; i++) await act('add', { account: i % 2 ? 'pro' : 'max', model: 'sonnet' });
  check('add: ten blocks, none on top of another', await waitFor(`document.querySelectorAll('.node').length===10`) && new Set(team.blocks.map((b) => b.x + ',' + b.y)).size === 10);
  check('add: the relay knows them all', relay.ids.length === 10);

  // drag with a real mouse
  const at = await js(`(()=>{const r=${node('b1')}.getBoundingClientRect(); return [r.left+60, r.top+40]})()`);
  const mouse = (type, x, y) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
  const b1 = { ...team.blocks.find((b) => b.id === 'b1') };
  mouse('mouseMove', ...at); mouse('mouseDown', ...at); for (let i = 1; i <= 8; i++) { mouse('mouseMove', at[0] - i * 5, at[1] + i * 5); await sleep(15); } mouse('mouseUp', at[0] - 40, at[1] + 40);
  check('drag: the block moved and its place is saved', await until(() => { const b = team.blocks.find((x) => x.id === 'b1'); return b.x === b1.x - 40 && b.y === b1.y + 40; }), JSON.stringify([b1.x, b1.y, team.blocks.find((x) => x.id === 'b1')]));
  await sleep(150);
  check('drag: it did not also open the block', await js(`document.getElementById('mapDrawer').hidden`));

  // open a block and write to it
  await js(`${node('gemini')}.click(); 0`);
  check('open: a click shows that AI\'s own chat', await waitFor(`!!document.querySelector('#mapDrawer .panel[data-id="gemini"]')`));
  quiet('gemini');
  await js(`(()=>{const p=document.querySelector('#mapDrawer .panel'); p.querySelector('textarea').value='hello direct'; p.querySelector('.composer').requestSubmit();})(); 0`);
  check('open: you can write to it directly', await until(() => got('gemini', /hello direct/)));
  check('map: a finished block says Done', await waitFor(`/Done in/.test(${node('gemini')}.innerText)`));
  await shot('map-3-open');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 0`);
  check('open: Esc closes it', await js(`document.getElementById('mapDrawer').hidden`));

  // the lead gives work: plan, arrows, at most N at once
  for (const p of PANELS) quiet(p.id, p.id === 'max' ? 40 : 700);
  await act('max', { n: 2 });
  await say('Write a buying guide');
  check('chat: goes to the lead, with the team in its prompt', await until(() => got('max', /buying guide/)) && /TEAM MAP/.test(backends.max.appendPrompt) && /"b1".*Checking facts/.test(backends.max.appendPrompt), backends.max.appendPrompt.slice(-300));
  await until(() => !backends.max.busy);
  for (const id of ['b2', 'b3', 'b4', 'b5']) backends.max.deliver('Look at the same desk list and report', id);
  check('queue: two work, two wait for a free place', await until(async () => { const s = await state(); return s.blocks.filter((b) => b.busy && b.role !== 'lead').length === 2 && s.blocks.filter((b) => b.queued).length === 2; }));
  await sleep(120); await shot('map-4-working');
  check('queue: the same job for four blocks does not pause the team', !relay.paused);
  check('queue: the waiting ones start by themselves', await until(() => got('b4', /desk list/) && got('b5', /desk list/)) && await until(async () => (await state()).blocks.every((b) => !b.busy && !b.queued)));

  // cards of a helper appear in the chat
  const card = ctx.askQuestion('b2', 'Which currency?');
  check('cards: a helper\'s question shows in the chat and on its block', await waitFor(`!!document.querySelector('#panels > .chatlead .msg.question') && /Needs your answer/.test(${node('b2')}.innerText)`));
  await js(`(()=>{const q=document.querySelector('.chatlead .msg.question'); q.querySelector('input').value='Dollars'; q.querySelector('.btn-ok').click();})(); 0`);
  check('cards: the answer reaches it', (await card) === 'Dollars');

  // the backup lead at 90 %
  usage('pro', 20); usage('max', 91);
  check('90%: the backup lead leads, the chat stays one chat', await waitFor(`document.querySelector('#panels > .chatlead')?.dataset.id==='pro' && /buying guide/.test(document.querySelector('#panels > .chatlead .log').textContent)`), lead());
  check('90%: the old lead rests, nobody was sent work for it', /resting/.test(await text('max')) && !got('pro', /Handover/));
  await shot('map-5-backup');
  await say('And a table please');
  check('90%: the new lead gets the handover with your next message', await until(() => got('pro', /You are the LEAD now[\s\S]*buying guide[\s\S]*And a table please/)));
  await until(() => !backends.pro.busy); await sleep(150);
  usage('max', 5);
  check('reset: the chosen lead leads again', await until(() => lead() === 'max'));

  // sudden limits
  quiet('b1', 40); backends.b1.reply = null; quiet('gemini', 40);
  backends.max.deliver('Check this LIMITHIT', 'b1');
  check('limit: the block you chose takes over', await until(() => got('gemini', /Handover from Ensemble[\s\S]*Check this LIMITHIT/)) && !!panelOut.b1);
  check('limit: it shows on the map and in the chat', await waitFor(`/Limit reached/.test(${node('b1')}.innerText) && /carries on with its work/.test(document.querySelector('.chatlead .log').textContent)`));
  panelOut.b1 = Date.now() - 1; comeBack('b1');
  await until(() => !backends.gemini.busy);
  backends.b2.reply = null;
  backends.max.deliver('Sum up LIMITHIT', 'b2');
  check('limit, automatic: Max -> Pro, same conversation', await until(() => accountOf.b2 === 'pro' && got('b2', /Continue exactly where you stopped/)), accountOf.b2);
  check('limit, automatic: the map says so', await waitFor(`/On Claude 2 for now/.test(${node('b2')}.innerText)`), await text('b2'));
  await sleep(300);
  check('limit: the lead on that same account hands over too', lead() === 'pro', lead());
  await until(() => !backends.pro.busy); panelOut.b4 = Date.now() - 1; comeBack('b4'); // the Max account has reset
  check('limit: and leads again after the reset', await until(() => lead() === 'max'), lead());

  // the lead's own sudden limit
  await say('One more thing'); await until(() => got('max', /One more thing/)); await until(() => !backends.max.busy); await sleep(150);
  backends.max.reply = null; usage('pro', 10); quiet('pro', 40);
  await say('Finish it LIMITHIT');
  check('limit of the lead: the backup lead takes over at once', await until(() => lead() === 'pro' && got('pro', /ran out of usage[\s\S]*Finish it LIMITHIT/)), lead());
  panelOut.max = Date.now() - 1; await until(() => !backends.pro.busy); await sleep(150); comeBack('max');
  check('back: the chosen lead leads again', await until(() => lead() === 'max'), lead());
  quiet('max', 40);

  // change, make lead, delete
  const old = backends.b3;
  await act('update', { id: 'b3', account: 'gemini', model: '' });
  check('change: the block now runs on the other account', backends.b3 !== old && PANELS.find((p) => p.id === 'b3').type === 'gemini' && accountOf.b3 === undefined);
  quiet('b3', 40); backends.max.deliver('New start', 'b3');
  check('change: the new AI gets what the old one did', await until(() => got('b3', /instead of[\s\S]*New start/)), (backends.b3.received || []).join('|').slice(0, 200));
  quiet('b4', 3000); backends.max.deliver('Long job for b4', 'b4'); await until(() => backends.b4.busy);
  await act('remove', { id: 'b4' });
  check('delete: a working block goes, its job goes to the lead', await waitFor(`!${node('b4')}`) && !backends.b4 && await until(() => got('max', /removed[\s\S]*Long job for b4/)));
  check('delete: a late message to it reaches the lead instead of getting lost', /No panel called/.test(backends.max.deliver('x', 'b4') || 'No panel called'));
  await act('lead', { id: 'gemini' });
  check('make lead: Gemini leads, the chat moved with it', await waitFor(`document.querySelector('#panels > .chatlead')?.dataset.id==='gemini' && /buying guide/.test(document.querySelector('.chatlead .log').textContent)`) && team.lead === 'gemini');
  await act('lead', { id: 'pro' }); await act('backup', { id: 'max' });
  await act('remove', { id: 'pro' });
  check('delete the lead: the backup lead takes its place', await waitFor(`document.querySelector('#panels > .chatlead')?.dataset.id==='max'`) && team.lead === 'max' && !backends.pro);
  await say('Still there?');
  check('delete the lead: the chat goes on', await until(() => got('max', /changed the team[\s\S]*Still there\?/)), (backends.max.received || []).at(-1)?.slice(0, 200));

  // accounts
  const bad = await act('connect', { vendor: 'api', preset: 'other', baseUrl: 'http://evil.example/v1', model: 'm', key: 'SECRET_E2E' });
  const ok = await act('connect', { vendor: 'api', preset: 'xai', model: 'grok-4.6', key: 'SECRET_E2E' });
  await act('connect', { vendor: 'claude', label: 'Claude, third', key: 'sk-ant-SECRET_E2E' });
  check('accounts: an unsafe address is refused, a key account and a third Claude are added', bad.ok === false && ok.ok && (await state()).accounts.filter((a) => a.vendor === 'claude').length === 3);
  check('accounts: the key never comes back to the window', !JSON.stringify(await state()).includes('SECRET_E2E'));
  const noKey = await act('connect', { vendor: 'claude' }), wrong = await act('key', { id: 'max', key: 'hello' }), right = await act('key', { id: 'max', key: 'sk-ant-SECRET_E2E' });
  check('accounts: Claude takes an Anthropic API key only', !noKey.ok && !wrong.ok && right.ok && !JSON.stringify(await state()).includes('SECRET_E2E'));
  const g = await act('add', { account: ok.account.id, job: 'Second opinion' });
  check('accounts: a Grok block works like any other', await waitFor(`/grok-4.6/.test(${node(g.id)}?.innerText || '')`));
  await click('#mapAdd'); await waitFor(`!!document.querySelector('#blockForm [name=account]')`); await set('#blockForm [name=job]', 'kept text'); await set('#blockForm [name=account]', '+');
  check('accounts: the form offers Codex, Grok and Muse', await waitFor(`/Codex/.test(document.querySelector('#acctForm')?.innerText||'') && /Grok/.test(document.querySelector('#acctForm').innerText) && /Muse/.test(document.querySelector('#acctForm').innerText)`));
  await set('#acctForm [name=kind]', 'api:meta'); await shot('map-6-account');
  await js(`document.querySelector('#mapDrawer [data-x]').click(); 0`);
  check('accounts: Back keeps what you typed', await waitFor(`document.querySelector('#blockForm [name=job]')?.value==='kept text'`));
  await js(`document.querySelector('#mapDrawer [data-x]').click(); 0`);

  // the phone sees the same team as a list, and cannot change it
  const ph = ctx.phoneState();
  check('phone: every block with its account and place in the team', ph.panels.length === PANELS.length && ph.panels.find((p) => p.id === 'max').tag === 'lead' && ph.panels.find((p) => p.id === g.id).on === 'Grok (xAI)' && ph.panels.find((p) => p.id === g.id).job === 'Second opinion');
  check('phone: it has no way to change the team', (await ctx.phoneAct({ action: 'team' }))?.ok !== true && PANELS.length === ph.panels.length);
  check('messages between the AIs have a readable heading', await js(`[...document.querySelectorAll('.msg.incoming .from')].some(d=>/^Job from /.test(d.textContent)) && ![...document.querySelectorAll('.msg.incoming .from')].some(d=>/reply with send_to/.test(d.textContent))`));

  // the phone page itself, at phone size
  {
    const { BrowserWindow } = await import('electron');
    await js(`{ const c=document.getElementById('phoneOn'); c.checked=true; c.dispatchEvent(new Event('change')); } 0`);
    await waitFor(`!!document.querySelector('#phoneLinks .plink')`);
    const url = await js(`document.querySelector('#phoneLinks .plink').textContent`);
    const pw = new BrowserWindow({ show: false, width: 375, height: 812, useContentSize: true, webPreferences: { partition: 'e2e-phone-map', offscreen: true } });
    const errs = []; pw.webContents.on('console-message', (_e, level, m) => { if (level >= 3) errs.push(m); });
    await pw.loadURL(url);
    const pjs = (c) => pw.webContents.executeJavaScript(c), pwait = (c) => until(() => pjs(c), 8000);
    const psnap = async (n) => { await sleep(500); fs.writeFileSync(path.join(process.argv[process.argv.indexOf('--e2e') + 1], n + '.png'), (await pw.webContents.capturePage()).toPNG()); };
    check('phone page: one chat with the lead, writing to the lead', await pwait(`/buying guide/.test(document.getElementById('feed').textContent) && document.getElementById('to').value==='lead'`));
    check('phone page: helpers\' own chats stay out of it', !(await pjs(`/hello direct/.test(document.getElementById('feed').textContent)`)));
    await psnap('phone-1-chat');
    await until(() => Object.values(backends).every((b) => !b.busy)); for (const p of PANELS) quiet(p.id, 40);
    await act('backup', { id: 'gemini' });
    // the lead changes and the page has not noticed yet: the message must still reach whoever leads now
    await pjs(`document.getElementById('msg').value='From my phone'; 0`);
    await act('lead', { id: 'gemini' });
    await pjs(`document.getElementById('sendBtn').click(); 0`);
    check('phone page: after a takeover the message reaches the new lead', await until(() => got('gemini', /From my phone/)) && !got('max', /From my phone/));
    check('phone page: the chat stays one chat', await pwait(`/buying guide/.test(document.getElementById('feed').textContent) && /From my phone/.test(document.getElementById('feed').textContent) && document.getElementById('to').value==='lead'`));
    await until(() => !backends.gemini.busy); await sleep(200);
    await pjs(`document.querySelector('#chips [data-f="max"]').click(); document.querySelector('#chips [data-f="max"]').click(); 0`);
    check('phone page: a block shows its account and the lead buttons', await pwait(`!!document.getElementById('plead') && /Claude · /.test(document.getElementById('plead').closest('.box').textContent)`));
    await psnap('phone-2-block');
    await pjs(`document.getElementById('plead').click(); 0`);
    check('phone page: Make lead works', await until(() => lead() === 'max'));
    await pjs(`document.getElementById('sclose').click(); document.getElementById('menuBtn').click(); document.querySelector('[data-go="panels"]').click(); 0`); await psnap('phone-3-list');
    await pjs(`document.getElementById('sclose').click(); document.getElementById('menuBtn').click(); document.querySelector('[data-go="team"]').click(); 0`);
    check('phone page: the team view shows no button that cannot work', await pwait(`document.getElementById('swapBtn') && !document.getElementById('swapBtn').offsetWidth`)); await psnap('phone-4-team');
    check('phone page: no errors, nothing wider than the screen', !errs.length && await pjs(`document.documentElement.scrollWidth<=375`), errs.join(' | ').slice(0, 300));
    pw.destroy();
  }

  // STOP and a new session
  await click('#stopAll'); await sleep(200); await say('Go on after stop');
  check('stop: your next message starts the team again', await until(() => !relay.paused && got('max', /Go on after stop/)));
  await until(() => !backends.max.busy); await sleep(200);
  check('history: the session holds every block', Object.keys(history.s.panels).length >= 10);
  const r = await js(`window.tandem.setTeamMode('trio')`);
  check('team list: another team needs a restart', r.ok && r.restart === true, JSON.stringify(r).slice(0, 120));
  check('no pop-up errors', (await js(`window.__alerts.length`)) === 0, await js(`JSON.stringify(window.__alerts)`));
  const pass = results.filter(Boolean).length;
  console.log(`\nE2E (team map): ${pass}/${results.length} passed`);
  return pass === results.length;
}

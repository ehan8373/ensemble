// Team map (12-22): one chat with the lead on the left, the team as blocks and arrows on the right.
// The blocks reuse the normal AI panels (app.js): the lead's panel is the chat, a clicked block shows its own in the drawer.
const TMAP = { s: null, open: null, form: null, drag: null };
const mapOn = () => !!TMAP.s;
const TW = 200, TH = 92;
const leadPanel = () => panels[TMAP.s?.lead];
/** Cards of a helper show in the chat, so nothing waits unseen behind a block. */
const cardHost = (p) => (mapOn() && TMAP.open !== p.id && leadPanel()) || p;
const blk = (id) => TMAP.s.blocks.find((b) => b.id === id);
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function blockState(b) {
  const used = b.used != null ? `, ${b.used}% used` : '';
  if (b.out) return ['out', `Limit reached, back ${hhmm(b.out)}`];
  if (b.ask) return ['ask', 'Needs your answer'];
  if (b.busy) return ['work', 'Working' + used];
  if (b.queued) return ['idle', 'Waiting for a free place'];
  if (b.ms) return ['done', `Done in ${durTxt(b.ms)}${used}`];
  return ['idle', b.id === TMAP.s.backup && b.role !== 'lead' ? 'Ready to take over' : 'Ready' + used];
}
const roleName = (b) => (b.role === 'lead' ? 'lead' : b.id === TMAP.s.backup ? 'backup lead' : b.id === TMAP.s.chosenLead ? 'lead, resting' : '');

function drawWires() {
  const s = TMAP.s, at = Object.fromEntries(s.blocks.map((b) => [b.id, b]));
  const lines = [];
  for (const b of s.blocks) {
    if (b.role === 'lead') continue;
    const step = s.plan.find((x) => x.block === b.id);
    const from = step?.after?.filter((x) => at[x]) || [];
    for (const f of from.length ? from : [s.lead]) lines.push([at[f], b, b.busy ? 'live' : from.length || b.queued ? 'wait' : '']);
    if (b.next && at[b.next] && b.out) lines.push([b, at[b.next], 'live']);
  }
  const path = (a, b) => {
    if (b.x >= a.x + TW - 20) { const x1 = a.x + TW, y1 = a.y + TH / 2, x2 = b.x - 3, y2 = b.y + TH / 2, m = (x1 + x2) / 2; return `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${x2} ${y2}`; }
    const down = b.y >= a.y, x1 = a.x + TW / 2, y1 = a.y + (down ? TH : 0), x2 = b.x + TW / 2, y2 = b.y + (down ? -3 : TH + 3), m = (y1 + y2) / 2;
    return `M${x1} ${y1}C${x1} ${m} ${x2} ${m} ${x2} ${y2}`;
  };
  H('mapWires').innerHTML = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z"/></marker></defs>'
    + lines.map(([a, b, c]) => `<path class="wire ${c}" d="${path(a, b)}" marker-end="url(#arrow)"/>`).join('');
}
function drawMap() {
  const s = TMAP.s, box = H('mapBlocks');
  const w = Math.max(...s.blocks.map((b) => b.x + TW + 60)), h = Math.max(...s.blocks.map((b) => b.y + TH + 60)) + (H('mapDrawer').hidden ? 0 : H('mapDrawer').offsetHeight + 16);
  Object.assign(H('mapCanvas').style, { width: w + 'px', height: h + 'px' });
  for (const el of [...box.children]) if (!blk(el.dataset.block)) el.remove();
  for (const b of s.blocks) {
    let el = box.querySelector(`[data-block="${b.id}"]`);
    if (!el) { el = document.createElement('button'); el.type = 'button'; el.dataset.block = b.id; el.innerHTML = '<b><i></i><span></span><em></em></b><p></p><small></small>'; box.appendChild(el); }
    const [cls, text] = blockState(b), job = s.plan.find((x) => x.block === b.id)?.job;
    el.className = `node ${cls}${TMAP.open === b.id ? ' sel' : ''}`;
    if (TMAP.drag?.id !== b.id) Object.assign(el.style, { left: b.x + 'px', top: b.y + 'px' });
    el.style.setProperty('--c', b.tint ? `var(--${b.tint})` : 'var(--muted)');
    el.querySelector('span').textContent = b.name;
    el.querySelector('em').textContent = roleName(b);
    el.querySelector('p').textContent = b.on ? `On ${b.on} for now` : ((b.busy || b.queued || b.ms) && job) || b.accountName;
    el.querySelector('small').textContent = text;
    el.title = `${b.name} on ${b.accountName}${b.on ? `, working on ${b.on} for now` : ''}${b.job ? `\nGood at: ${b.job}` : ''}\nClick to open, drag to move`;
    if (panels[b.id]) panels[b.id].el.style.setProperty('--accent', b.tint ? `var(--${b.tint})` : 'var(--muted)');
  }
  drawWires();
  const n = s.blocks.filter((b) => b.busy).length;
  H('mapCount').textContent = `${s.blocks.length} ${s.blocks.length === 1 ? 'AI' : 'AIs'}${n ? `, ${n} working` : ''}`;
  if (document.activeElement !== H('mapMax')) H('mapMax').value = s.max;
}

/** The chat stays one chat when the lead changes: it moves into the new lead's panel; what that AI did as a helper is folded. */
function moveChat(from, to) {
  if (!from || !to || from === to) return;
  const old = [...to.log.childNodes];
  to.act.finishAll(); from.act.finishAll(); to.live = null; from.live = null;
  if (old.length) {
    const d = document.createElement('details'); d.className = 'activity';
    d.innerHTML = '<summary class="asum"></summary><div class="asteps"></div>';
    d.firstElementChild.textContent = `What ${blk(to.id)?.name || 'this AI'} did as a helper`;
    d.lastElementChild.append(...old); to.log.append(d);
  }
  to.log.prepend(...from.log.childNodes);
  const a = from.el.querySelector('textarea'), b = to.el.querySelector('textarea');
  if (a.value && !b.value) { b.value = a.value; a.value = ''; } // a message being typed moves along
  to.log.scrollTop = to.log.scrollHeight;
}

window.__team = (state, cfgs) => {
  if (!state) return;
  const was = TMAP.s?.lead;
  TMAP.s = state;
  document.body.classList.add('mapmode');
  H('map').hidden = false;
  for (const c of cfgs || []) {
    const p = panels[c.id];
    if (!p) { buildPanel(c); panels[c.id].el.dataset.account = c.account; continue; }
    p.el.querySelector('.name').textContent = c.label;
    if (p.el.dataset.account && p.el.dataset.account !== c.account) { // another AI in this block now
      p.el.dataset.type = c.type; p.el.querySelector('.usage').innerHTML = ''; p.el.querySelector('.acct-badge').hidden = true; p.el.classList.remove('out');
      setModels(p, firstModels(c), c.model); refreshAuth(p);
    }
    p.el.dataset.account = c.account;
  }
  if (was && was !== state.lead) moveChat(panels[was], panels[state.lead]);
  for (const id of Object.keys(panels)) if (!blk(id)) { if (TMAP.open === id) closeDrawer(); panels[id].el.remove(); delete panels[id]; }
  if (TMAP.open === state.lead && was !== state.lead && !TMAP.form) closeDrawer();
  for (const [id, p] of Object.entries(panels)) {
    const lead = id === state.lead;
    p.el.classList.toggle('chatlead', lead); p.el.classList.remove('min');
    p.el.querySelector('.role-badge').textContent = roleName(blk(id)) || 'helper';
    p.el.querySelector('textarea').placeholder = lead ? 'Message the lead (Enter = send)' : 'Message this AI directly (Enter = send)';
    if (lead && p.el.parentElement !== H('panels')) H('panels').appendChild(p.el);
  }
  if (TMAP.open && !TMAP.form) drawerHead();
  drawMap();
};
async function teamDo(what, a) {
  const r = await T.team(what, a).catch((e) => ({ ok: false, error: e.message }));
  H('mapSay').textContent = r?.ok === false ? r.error || 'That did not work.' : '';
  H('mapSay').hidden = !H('mapSay').textContent;
  return r;
}

// --- drawer: a block's own chat, or a form ---
function closeDrawer() {
  if (TMAP.open && panels[TMAP.open]) H('panels').appendChild(panels[TMAP.open].el);
  TMAP.open = null; TMAP.form = null;
  H('mapDrawer').hidden = true; H('mapDrawer').className = 'mdrawer'; H('mapDrawer').innerHTML = '';
  drawMap();
}
function drawerHead() {
  const b = blk(TMAP.open), s = TMAP.s; if (!b) return;
  const only = s.blocks.filter((x) => x.canLead).length < 2, head = H('mapDrawer').querySelector('header');
  const html = `<b>${esc(b.name)}</b><span class="muted">${esc(b.accountName)}${b.job ? ' · ' + esc(b.job) : ''}</span><span class="cgrow"></span>
    ${b.id !== s.chosenLead && b.canLead ? '<button class="btn-ghost" data-do="lead">Make lead</button>' : ''}
    ${b.id !== s.chosenLead && b.canLead ? `<button class="btn-ghost" data-do="backup">${b.id === s.backup ? 'Not backup' : 'Make backup'}</button>` : ''}
    <button class="btn-ghost" data-do="edit">Change</button><button class="btn-ghost" data-do="remove"${b.canLead && only ? ' disabled title="This is the only AI that can lead. Add another one first."' : ''}>Delete</button><button class="btn-ghost" data-do="close" aria-label="Close">${ic('x')}</button>`;
  if (head.__html === html) return; // nothing new: a button under the mouse stays the same button
  head.innerHTML = html; head.__html = html;
  head.querySelectorAll('[data-do]').forEach((el) => { el.onclick = async () => {
    const what = el.dataset.do, now = blk(b.id);
    if (what === 'close' || !now) return closeDrawer();
    if (what === 'edit') return blockForm(now);
    if (what === 'remove') {
      if (now.busy && !confirm(`${now.name} is working. Delete it anyway? Its job goes to ${now.role === 'lead' ? 'the new lead' : 'the lead'}.`)) return;
      const r = await teamDo('remove', { id: b.id }); if (r.ok && TMAP.open === b.id) closeDrawer(); return;
    }
    if (what === 'lead') { const r = await teamDo('lead', { id: b.id }); if (r.ok) closeDrawer(); return; }
    if (what === 'backup') await teamDo('backup', { id: b.id === TMAP.s.backup ? '' : b.id });
  }; });
}
function openBlock(id) {
  if (TMAP.open === id && !TMAP.form) return closeDrawer();
  closeDrawer();
  TMAP.open = id;
  const d = H('mapDrawer'), isLead = id === TMAP.s.lead;
  d.hidden = false; d.innerHTML = '<header></header>'; d.classList.toggle('headonly', isLead);
  if (!isLead) { d.appendChild(panels[id].el); panels[id].el.classList.remove('unread'); panels[id].log.scrollTop = panels[id].log.scrollHeight; }
  drawerHead(); drawMap();
}
const firstModels = (c) => (c.type === 'claude' ? (TMAP.s?.claudeModels || []).map(([value, displayName]) => ({ value, displayName })) : [{ value: c.model || '', displayName: c.model || { gemini: 'Gemini (auto)', free: 'First free provider', codex: 'Codex default' }[c.type] || 'Default' }]);
const optsOf = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');

/** Add a block (b = null) or change one. keep = values typed before a detour to "Connect another account". */
function blockForm(b, keep = {}, spot = null) {
  closeDrawer();
  TMAP.form = 'block';
  const s = TMAP.s, d = H('mapDrawer'), v = { account: 'max', model: b ? '' : 'sonnet', label: '', job: '', next: '', ...b, ...keep };
  d.hidden = false; d.classList.add('form');
  const others = s.blocks.filter((x) => x.id !== b?.id);
  d.innerHTML = `<header><b>${b ? 'Change ' + esc(b.name) : 'Add an AI'}</b><span class="cgrow"></span><button type="button" class="btn-ghost" data-x>Cancel</button><button type="submit" form="blockForm" class="btn-ok">${b ? 'Save' : 'Add block'}</button></header>
    <form id="blockForm"><div class="flds"><label>Account<select name="account">${optsOf(s.accounts.map((a) => [a.id, a.label]), v.account)}<option value="+">Connect another account…</option></select></label>
    <label>Model<span class="mslot"></span></label>
    <label>Good at<input name="job" maxlength="200" placeholder="Research, writing, checking…" value="${esc(v.job)}"></label>
    <label>If its limit is reached<select name="next">${optsOf([['', 'Automatic'], ...others.map((x) => [x.id, `${x.name} takes over`])], v.next)}</select></label>
    <label>Name (optional)<input name="label" maxlength="40" placeholder="The model's name" value="${esc(v.label)}"></label></div>
    <p class="muted"><span id="formAuth"></span> <span id="formMsg" class="fmsg"></span></p></form>`;
  const f = H('blockForm'), acc = f.elements.account;
  const here = (a) => f.isConnected && acc.value === a.id;
  const vals = () => ({ account: acc.value, model: f.elements.model?.value.trim() || '', job: f.elements.job.value, next: f.elements.next.value, label: f.elements.label.value });
  async function account(model) {
    const a = s.accounts.find((x) => x.id === acc.value), slot = d.querySelector('.mslot'), note = H('formAuth');
    const known = a.vendor === 'claude' ? s.claudeModels.map(([x, t]) => [x, t]) : null;
    if (known && model && !known.some(([x]) => x === model)) known.unshift([model, model]);
    slot.innerHTML = known ? `<select name="model">${optsOf(known, model)}</select>`
      : `<input name="model" maxlength="120" value="${esc(model)}" placeholder="${esc({ gemini: 'Automatic', free: 'Set under Free AI', codex: 'Codex default', api: a.model }[a.vendor] || '')}"${a.vendor === 'free' ? ' disabled' : ''}>`;
    note.textContent = 'Checking the sign-in…';
    const r = await T.team('auth', { id: a.id });
    if (!here(a)) return;
    note.innerHTML = r.loggedIn ? (['api', 'claude'].includes(a.vendor) ? 'Key saved.' : `Signed in${r.email ? ` as ${esc(r.email)}` : ''}.`) : `${esc(a.vendor === 'api' ? 'The key is missing. Remove this account and connect it again.' : r.error || 'Not signed in yet.')}${a.vendor === 'api' ? '' : ` <button type="button" class="linkbtn" data-in>${a.vendor === 'free' ? 'Set up' : a.vendor === 'claude' ? 'Add key' : 'Sign in'}</button>`}`;
    note.querySelector('[data-in]')?.addEventListener('click', async () => {
      if (a.vendor === 'free') return openProviders();
      if (a.vendor === 'claude') {
        note.innerHTML = '<input type="password" autocomplete="off" placeholder="sk-ant-..." data-key> <button type="button" class="linkbtn" data-save>Save key</button> <span class="fmsg"></span>';
        note.querySelector('[data-save]').onclick = async () => {
          const box = note.querySelector('[data-key]'), k = await T.team('key', { id: a.id, key: box.value });
          if (!k.ok) { note.querySelector('.fmsg').textContent = k.error; return; }
          box.value = ''; note.textContent = 'Key saved.';
          for (const q of Object.values(panels)) if (q.el.dataset.type === 'claude') refreshAuth(q);
        };
        return note.querySelector('[data-key]').focus();
      }
      await teamDo('login', { id: a.id });
      note.textContent = 'The sign-in opened in another window. Come back here when it is done.';
      for (let i = 0; i < 60 && here(a); i++) {
        await new Promise((ok) => setTimeout(ok, 4000));
        if (here(a) && (await T.team('auth', { id: a.id })).loggedIn) { note.textContent = 'Signed in.'; if (panels[b?.id]) refreshAuth(panels[b.id]); break; }
      }
    });
    if (a.vendor === 'codex') note.insertAdjacentText('beforeend', ' Codex can read files on this PC and answers the lead; it cannot change files. This connection is new and untested with a real account.');
    if (!a.builtin && !a.used) {
      note.insertAdjacentHTML('beforeend', ' <button type="button" class="linkbtn" data-off>Remove this account</button>');
      note.querySelector('[data-off]').onclick = async () => { const x = await teamDo('disconnect', { id: a.id }); if (x.ok) { TMAP.s = await T.team('state'); blockForm(b, { ...vals(), account: 'max', model: 'sonnet' }, spot); } };
    }
  }
  let cur = v.account;
  acc.onchange = () => {
    if (acc.value === '+') { acc.value = cur; return accountForm((id) => blockForm(b, { ...vals(), account: id, model: TMAP.s.accounts.find((a) => a.id === id).vendor === 'claude' ? 'sonnet' : '' }, spot), () => blockForm(b, vals(), spot), vals()); }
    cur = acc.value; account(s.accounts.find((a) => a.id === cur).vendor === 'claude' ? 'sonnet' : '');
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const r = await T.team(b ? 'update' : 'add', { ...(b ? { id: b.id } : spot || {}), ...vals() });
    if (!r.ok) { H('formMsg').textContent = r.error; return; }
    closeDrawer();
  };
  d.querySelector('[data-x]').onclick = closeDrawer;
  account(v.model); f.elements.job.focus(); drawMap();
}
function accountForm(use, back) {
  const s = TMAP.s, d = H('mapDrawer');
  const kinds = [['claude', 'Claude, with an API key'], ['codex', 'Codex (your ChatGPT plan)'], ...Object.entries(s.presets).map(([k, p]) => ['api:' + k, p.name + (k === 'other' ? ' service, with an API key' : ', with an API key')])];
  const blockFormEl = H('blockForm'); blockFormEl.remove(); // kept in memory: its values are read when we go back
  d.innerHTML = `<header><b>Connect another account</b><span class="cgrow"></span><button type="button" class="btn-ghost" data-x>Back</button><button type="submit" form="acctForm" class="btn-ok">Connect</button></header>
    <form id="acctForm"><div class="flds"><label>Which AI<select name="kind">${optsOf(kinds, 'claude')}</select></label><label>Name<input name="label" maxlength="40" placeholder="For example: Claude, work"></label>
    <label class="api">Web address<input name="baseUrl"></label><label class="api">Model<input name="model" placeholder="As the service writes it"></label><label class="api key">API key<input name="key" type="password" autocomplete="off"></label></div><p class="muted"><span id="acctNote"></span> <span id="formMsg" class="fmsg"></span></p></form>`;
  const f = H('acctForm');
  const kind = () => {
    const [vendor, preset] = f.elements.kind.value.split(':');
    f.querySelectorAll('.api').forEach((x) => { x.hidden = vendor !== 'api' && !(vendor === 'claude' && x.classList.contains('key')); });
    if (preset) { f.elements.baseUrl.value = s.presets[preset].baseUrl; f.elements.model.value = s.presets[preset].model; }
    H('acctNote').textContent = vendor === 'api' || vendor === 'claude' ? 'An API key is billed per use by that company, apart from any subscription. It is kept encrypted on this PC.' : vendor === 'codex' ? "Needs OpenAI's Codex program on this PC. It signs in with your ChatGPT account in the browser." : '';
  };
  f.elements.kind.onchange = kind; kind();
  d.querySelector('[data-x]').onclick = back;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const [vendor, preset] = f.elements.kind.value.split(':');
    const r = await T.team('connect', { vendor, preset, label: f.elements.label.value, baseUrl: f.elements.baseUrl.value, model: f.elements.model.value, key: f.elements.key.value });
    if (!r.ok) { H('formMsg').textContent = r.error; return; }
    f.elements.key.value = '';
    TMAP.s = await T.team('state');
    if (vendor === 'codex') await teamDo('login', { id: r.account.id });
    use(r.account.id);
  };
}

// --- mouse: click opens, drag moves, a double click on free ground adds a block there ---
(() => {
  const box = H('mapBlocks');
  let dragged = false;
  box.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.node'); if (!el || e.button) return;
    const b = blk(el.dataset.block);
    dragged = false; TMAP.drag = { id: b.id, el, x: e.clientX, y: e.clientY, bx: b.x, by: b.y, on: false };
  });
  window.addEventListener('pointermove', (e) => {
    const g = TMAP.drag; if (!g) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.on && Math.hypot(dx, dy) < 5) return;
    const b = blk(g.id); if (!b) { TMAP.drag = null; return; }
    g.on = dragged = true; g.el.classList.add('moving');
    g.nx = b.x = Math.max(0, g.bx + dx); g.ny = b.y = Math.max(0, g.by + dy);
    Object.assign(g.el.style, { left: b.x + 'px', top: b.y + 'px' });
    drawWires();
  });
  const drop = () => {
    const g = TMAP.drag; TMAP.drag = null; if (!g) return;
    g.el.classList.remove('moving');
    const b = blk(g.id); if (!g.on || !b) return;
    b.x = g.nx; b.y = g.ny; teamDo('update', { id: b.id, x: b.x, y: b.y }); drawMap();
  };
  window.addEventListener('pointerup', drop); window.addEventListener('pointercancel', drop);
  box.addEventListener('click', (e) => { const el = e.target.closest('.node'); if (!el) return; if (dragged) { dragged = false; return; } openBlock(el.dataset.block); });
  H('mapScroll').addEventListener('dblclick', (e) => { if (e.target.closest('.node')) return; const r = H('mapCanvas').getBoundingClientRect(); blockForm(null, {}, { x: Math.max(0, e.clientX - r.left - TW / 2), y: Math.max(0, e.clientY - r.top - TH / 2) }); });
  H('mapAdd').addEventListener('click', () => blockForm(null));
  H('mapMax').addEventListener('change', () => teamDo('max', { n: H('mapMax').value }));
  H('mapTasks').addEventListener('click', () => { const on = document.body.classList.toggle('showtask'); H('mapTasks').setAttribute('aria-pressed', on); if (on) H('task').focus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && mapOn() && !H('mapDrawer').hidden) closeDrawer(); });
})();

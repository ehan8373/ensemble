// Ensemble renderer: builds one panel per registry entry and renders backend events.
const T = window.tandem;
const panels = {}; // id -> { el, log, live, tools: Map }

const FALLBACK_MODELS = [
  { value: 'opus', displayName: 'Opus' },
  { value: 'sonnet', displayName: 'Sonnet' },
  { value: 'haiku', displayName: 'Haiku' },
];

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// Small, safe markdown: code fences, inline code, bold, paragraphs.
function md(text) {
  const parts = String(text).split(/```[\w-]*\n?/);
  return parts.map((chunk, i) => {
    if (i % 2) return `<pre><code>${esc(chunk.replace(/\n$/, ''))}</code></pre>`;
    return esc(chunk)
      .replace(/`([^`]+)`/g, (m, c) => `<code${/^[A-Za-z]:\\[^<>|?*]+$/.test(c) ? ' class="fpath" title="Open in the Files tab"' : ''}>${c}</code>`)
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .split(/\n{2,}/).map((p) => p.trim() ? `<p>${p.replace(/\n/g, '<br>')}</p>` : '').join('');
  }).join('');
}

function add(p, cls, html) {
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.innerHTML = html;
  p.log.appendChild(d);
  p.act?.visible(p.id); // anything shown ends the folded activity line above it
  scroll(p);
  if (p.el.classList.contains('min') && cls !== 'user') p.el.classList.add('unread'); // minimised: the strip shows there is something new
  return d;
}
function scroll(p) {
  const l = p.log;
  if (l.scrollHeight - l.scrollTop - l.clientHeight < 200) l.scrollTop = l.scrollHeight;
}

// Collapsed activity (12-16, idea from T3 Code, MIT; patterns only, no code copied): the tool lines, tool results and
// the result line of a turn fold into ONE line, "Worked for 2m 14s · 7 steps ›", that opens to show the steps. Text
// replies, cards, partner messages, notices and errors stay visible. A running turn shows "Working… 0:42 · 3 steps".
// The same class groups the History view and a continued session (live = false: times come from the entries).
const durTxt = (ms) => { ms = Math.max(0, ms); const s = Math.round(ms / 1000); return s < 60 ? (ms < 10000 ? (ms / 1000).toFixed(1) : s) + ' s' : `${Math.floor(s / 60)}m ${s % 60}s`; };
const clockTxt = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function actLabel(g) {
  const st = g.steps ? ` · ${g.steps} step${g.steps === 1 ? '' : 's'}` : '', bad = g.errs ? ` · ${g.errs} failed` : '';
  g.el.classList.toggle('running', !g.done); g.el.classList.toggle('bad', !!g.errs);
  g.el.firstElementChild.innerHTML = g.done ? `<span class="at">Worked for ${durTxt(g.end - g.start)}${st}${bad}</span><i class="ai">›</i>`
    : `<span class="spin"></span><span class="at">Working… ${clockTxt(Date.now() - g.start)}${st}${bad}</span><i class="ai">›</i>`;
}
class Activity {
  constructor(container, live) { this.c = container; this.live = live; this.open = {}; this.turn = {}; this.groups = {}; this.lastDone = {}; this.lastStart = {}; }
  begin(panel, t) { this.turn[panel] = t; this.lastStart[panel] = t; this.groups[panel] = []; this.lastDone[panel] = null; }
  group(panel, t) {
    const g0 = this.open[panel];
    if (g0 && !g0.done && g0.el === this.c.lastElementChild) return g0;
    if (g0) this.close(g0, t);
    const el = document.createElement('details');
    el.className = 'activity';
    el.dataset.p = panel;
    el.innerHTML = '<summary class="asum"></summary><div class="asteps"></div>';
    this.c.appendChild(el);
    const g = { el, body: el.lastElementChild, start: this.turn[panel] ?? t, end: t, steps: 0, errs: 0, done: false };
    this.turn[panel] = undefined; // only the turn's first group starts at the turn's start
    el.__g = g;
    (this.groups[panel] ||= []).push(g);
    this.open[panel] = g;
    actLabel(g);
    return g;
  }
  step(panel, el, t, isError) { const g = this.group(panel, t); g.body.appendChild(el); g.steps++; if (isError) g.errs++; g.end = t; el.__g = g; actLabel(g); return g; }
  close(g, t) { if (g.done) return; g.done = true; g.end = Math.max(g.end, t); actLabel(g); }
  visible(panel, t = Date.now()) { const g = this.open[panel]; if (g) { if (this.live) this.close(g, t); else g.closedBy = true; } this.open[panel] = null; }
  /** The turn's result line goes into its last group (or a small one of its own), then every group of the turn is done. */
  result(panel, el, t, ms = 0) {
    let g = (this.groups[panel] || []).at(-1) || this.lastDone[panel];
    if (!g || !g.el.isConnected) { this.turn[panel] = this.live ? (this.lastStart[panel] ?? t - ms) : t - ms; g = this.group(panel, t); }
    g.body.appendChild(el); g.end = Math.max(g.end, t);
    this.finish(panel, t); this.lastDone[panel] = null;
  }
  finish(panel, t) {
    const list = this.groups[panel] || [];
    for (const g of list) this.close(g, list.at(-1) === g ? t : g.end);
    if (list.length) this.lastDone[panel] = list.at(-1);
    this.groups[panel] = []; this.open[panel] = null; this.turn[panel] = undefined;
  }
  finishAll() { for (const p of Object.keys(this.groups)) { const list = this.groups[p]; for (const g of list) this.close(g, g.end); } }
}
setInterval(() => document.querySelectorAll('details.activity.running').forEach((el) => el.__g && actLabel(el.__g)), 1000);

function setModels(p, models, current) {
  const sel = p.el.querySelector('.model');
  sel.innerHTML = models.map((m) => `<option value="${esc(m.value)}">${esc(m.displayName || m.value)}</option>`).join('');
  if (current && ![...sel.options].some((o) => o.value === current)) sel.insertAdjacentHTML('afterbegin', `<option value="${esc(current)}">${esc(current)}</option>`);
  if (current) sel.value = current;
}

function toolSummary(name, input) {
  name = name.replace(/^mcp__tandem__/, '');
  const v = input.message || input.question || input.file_path ||input.path || input.pattern || input.command || input.url || input.query || input.description || '';
  return `<span class="tname">${esc(name)}</span> ${esc(String(v).slice(0, 140))}`;
}

/** Claude: paste an Anthropic API key. It goes straight to the main process, which keeps it encrypted. */
function askKey(p) {
  p.log.querySelector('.keyform')?.closest('.msg')?.remove();
  const d = add(p, 'system', '<form class="keyform">Anthropic API key (from the Claude Console; billed per use): <input type="password" autocomplete="off" placeholder="sk-ant-..."> <button class="btn-ok">Save</button> <span class="fmsg"></span></form>');
  const f = d.querySelector('form'), box = f.querySelector('input'); box.focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const r = await T.claudeKey(p.id, box.value);
    if (!r.ok) { f.querySelector('.fmsg').textContent = r.error; return; }
    box.value = ''; f.textContent = 'API key saved.'; refreshAuth(p);
  };
}
async function refreshAuth(p) {
  const s = await T.authStatus(p.id);
  const dot = p.el.querySelector('.dot');
  const acct = p.el.querySelector('.acct');
  const btn = p.el.querySelector('.login');
  const free = p.el.dataset.type === 'free';
  if (s.loggedIn) {
    dot.classList.add('on');
    acct.textContent = s.email || s.authMethod || 'signed in';
    p.el.querySelector('.who').title = acct.textContent;
    btn.textContent = free ? 'Providers' : p.el.dataset.type === 'claude' ? 'Change key' : 'Switch account';
    T.connect(p.id);
  } else {
    dot.classList.remove('on');
    acct.textContent = free ? 'no AI provider' : p.el.dataset.type === 'claude' ? 'no API key' : 'not signed in';
    btn.textContent = free ? 'Providers' : p.el.dataset.type === 'claude' ? 'Add key' : 'Sign in';
  }
  return s.loggedIn;
}

// Minimise: the panel shrinks to a thin strip and keeps working; a click on the strip opens it again.
// One shown panel always stays open. Remembered per panel over restarts (localStorage ensemble.min.<id>).
function minimisable(el, id, label) {
  const head = el.querySelector('.panel-head'), pmin = el.querySelector('.pmin');
  const setMin = (on) => {
    el.classList.toggle('min', on); if (!on) el.classList.remove('unread');
    pmin.textContent = on ? '+' : '–';
    pmin.title = on ? 'Open this panel again' : 'Minimise this panel (it keeps working; click the strip to open it again)';
    head.title = on ? `${label} (minimised): click to open` : '';
    localStorage.setItem('ensemble.min.' + id, on ? '1' : '');
  };
  pmin.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!el.classList.contains('min') && ![...document.querySelectorAll('#panels > .panel:not([hidden])')].some((x) => x !== el && !x.classList.contains('min'))) return; // the last open one
    setMin(!el.classList.contains('min'));
  });
  head.addEventListener('click', () => { if (el.classList.contains('min')) setMin(false); });
  return setMin;
}

// 📎 Attachments: a button, drag and drop, and Ctrl+V of a picture or a file. Each file goes to Ensemble,
// which saves it into Downloads\_attachments\<day>\ (attachments.mjs); the chips can be removed before sending.
const lastThumbs = {}; // path -> preview of a file just attached to a task (the incoming task bubble shows it)
const ATT_MAX = 25 * 1024 * 1024, ATT_MSG = 100 * 1024 * 1024, PASTE_MAX = 32 * 1024;
const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
const ic = (n) => `<svg class="ic" aria-hidden="true"><use href="#i-${n}"/></svg>`; // icons: the sprite in index.html
const fileIcon = (k) => ic({ image: 'image', pdf: 'file', text: 'text', video: 'film', audio: 'music', zip: 'zip' }[k] || 'clip');
// an approval card shows "name: value" lines, not JSON; every field stays visible (a lone field shows just its value)
const inputText = (o) => { const e = Object.entries(o || {}); const v = (x) => (typeof x === 'string' ? x : JSON.stringify(x, null, 2)); return e.length === 1 ? v(e[0][1]) : e.map(([k, x]) => `${k}: ${v(x)}`).join('\n'); };
function chipsHtml(files) {
  if (!files?.length) return '';
  return `<div class="att-sent">${files.map((f) => `<span class="att-chip" title="${esc(f.path || f.name)}">${f.thumb ? `<img src="${f.thumb}" alt="">` : `<i>${fileIcon(f.kind)}</i>`}<span class="an">${esc(f.name)}</span><span class="as">${fmtSize(f.size || 0)}</span></span>`).join('')}</div>`;
}
// a file dropped anywhere else must not open in the window (it would replace Ensemble's screen)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
function attacher({ button, chips, drop, paste }) {
  let list = []; // { id, name, size, kind, path, thumb, state: 'up' | 'ok' | 'err', error }
  const input = Object.assign(document.createElement('input'), { type: 'file', multiple: true, hidden: true });
  button.after(input);
  const draw = () => {
    chips.hidden = !list.length;
    chips.innerHTML = list.map((f) => `<span class="att-chip ${f.state}" data-id="${f.id}" title="${esc(f.error || f.path || f.name)}">${f.thumb ? `<img src="${f.thumb}" alt="">` : `<i>${fileIcon(f.kind)}</i>`}<span class="an">${esc(f.label || f.name)}</span><span class="as">${f.state === 'up' ? 'attaching…' : f.state === 'err' ? esc(f.error) : fmtSize(f.size)}</span><button type="button" class="ax" title="Remove">✕</button></span>`).join('');
    chips.querySelectorAll('.ax').forEach((b) => { b.onclick = () => { const id = +b.parentElement.dataset.id; const f = list.find((x) => x.id === id); if (f?.thumb) URL.revokeObjectURL(f.thumb); list = list.filter((x) => x.id !== id); draw(); }; });
  };
  let seq = 0;
  async function addFiles(files, label = '') {
    for (const file of files) {
      const kind = /^image\//.test(file.type) ? 'image' : '';
      const name = file.name || (kind ? `pasted-${Date.now()}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}` : 'file');
      const f = { id: ++seq, name, label, size: file.size, kind: label ? 'text' : kind, state: 'up', thumb: kind ? URL.createObjectURL(file) : '' };
      const total = list.reduce((s, x) => s + (x.state !== 'err' ? x.size : 0), 0) + file.size;
      if (file.size > ATT_MAX) Object.assign(f, { state: 'err', error: `too big (limit ${fmtSize(ATT_MAX)})` });
      else if (total > ATT_MSG) Object.assign(f, { state: 'err', error: `over ${fmtSize(ATT_MSG)} in this message` });
      list.push(f); draw();
      if (f.state === 'err') continue;
      const r = await T.attach(name, new Uint8Array(await file.arrayBuffer())).catch((e) => ({ ok: false, error: e.message }));
      Object.assign(f, r.ok ? { state: 'ok', path: r.path, name: r.name, size: r.size, kind: r.kind } : { state: 'err', error: r.error || 'not attached' });
      draw();
    }
  }
  button.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  drop.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); drop.classList.add('dropping'); } });
  drop.addEventListener('dragleave', (e) => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('dropping'); });
  drop.addEventListener('drop', (e) => { drop.classList.remove('dropping'); if (e.dataTransfer?.files?.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } });
  // A huge paste (over 32 KB of text) becomes a .txt attachment, saved with the same rules; Ctrl+Shift+V pastes it inline.
  let plainNext = false;
  paste.addEventListener('keydown', (e) => { if (e.ctrlKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) { plainNext = true; setTimeout(() => { plainNext = false; }, 400); } });
  paste.addEventListener('paste', (e) => {
    const fs = [...(e.clipboardData?.files || [])];
    if (fs.length) { e.preventDefault(); addFiles(fs); return; }
    const text = e.clipboardData?.getData('text/plain') || '';
    if (plainNext) { plainNext = false; return; }
    const size = new Blob([text]).size;
    if (size > PASTE_MAX) {
      e.preventDefault();
      const d = new Date(), stamp = `pasted-text-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}.txt`;
      addFiles([new File([text], stamp, { type: 'text/plain' })], 'Pasted text');
    }
  });
  return {
    files: () => list.filter((f) => f.state === 'ok'),
    busy: () => list.some((f) => f.state === 'up'),
    clear: () => { list = []; draw(); }, // thumbs stay alive: the sent bubble shows them
    add: addFiles,
  };
}

function buildPanel(cfg) {
  const el = document.getElementById('panelTpl').content.firstElementChild.cloneNode(true);
  el.dataset.id = cfg.id;
  el.querySelector('.name').textContent = cfg.label;
  el.querySelector('.role-badge').textContent = cfg.role;
  document.getElementById('panels').appendChild(el);
  const p = { id: cfg.id, el, log: el.querySelector('.log'), live: null, tools: new Map(), signedIn: false };
  p.act = new Activity(p.log, true);
  // narrow panels (three panels plus the sidebar and the right-side area) drop the less important head items
  new ResizeObserver(([e]) => { const w = e.contentRect.width; el.classList.toggle('narrow', w < 380); el.classList.toggle('tiny', w < 290); }).observe(el);
  panels[cfg.id] = p;

  setModels(p, mapOn() ? firstModels(cfg) : cfg.type === 'gemini' ? [{ value: '', displayName: 'Gemini (auto)' }] : cfg.type === 'free' ? [{ value: '', displayName: 'first free provider' }] : FALLBACK_MODELS, cfg.model);
  el.dataset.type = cfg.type || 'claude';
  el.querySelector('.model').addEventListener('change', (e) => T.setModel(p.id, e.target.value));

  p.setMin = minimisable(el, cfg.id, cfg.label);

  el.querySelector('.login').addEventListener('click', async () => {
    if (el.dataset.type === 'free') return openProviders();
    if (el.dataset.type === 'claude') return askKey(p);
    await T.login(p.id);
    add(p, 'system', 'A sign-in window opened. Sign in with the <b>' + esc(cfg.label) + '</b> account in the browser. This panel checks again every few seconds.');
    const t = setInterval(async () => { if (await refreshAuth(p)) { clearInterval(t); add(p, 'system', 'Signed in.'); } }, 4000);
    setTimeout(() => clearInterval(t), 5 * 60 * 1000);
  });

  const ta = el.querySelector('textarea');
  const att = attacher({ button: el.querySelector('.attbtn'), chips: el.querySelector('.att-chips'), drop: el, paste: ta });
  const submit = async () => {
    const text = ta.value.trim();
    if (!text && !att.files().length) return;
    if (att.busy()) { alert('Wait until the files are attached.'); return; }
    const files = att.files();
    const chat = mapOn() && el.classList.contains('chatlead'); // the lead may change while this is on its way
    const r = await T.send(chat ? 'lead' : p.id, text, files.map((f) => f.path));
    if (r && r.ok === false) { alert(r.error || 'Not sent'); return; } // text and files stay
    add((chat && leadPanel()) || p, 'user', md(text) + chipsHtml(files));
    ta.value = ''; att.clear();
    p.live = null;
  };
  el.querySelector('.composer').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
  el.querySelector('.interrupt').addEventListener('click', () => T.interrupt(p.id));
  el.querySelector('.usage').addEventListener('click', async () => usageUI(p, await T.usage(p.id)));

  refreshAuth(p);
}

// --- relay (session 2) ---
let relayPaused = false;
function relayUI(s) {
  const t = document.getElementById('turns');
  t.textContent = `Turn ${s.turn} / ${s.noLimit ? '∞' : s.limit}`;
  t.classList.toggle('near', !s.noLimit && s.turn >= s.limit - 2);
  const nl = document.getElementById('noLimit');
  if (nl && s.noLimit != null) nl.checked = !!s.noLimit;
  relayPaused = s.paused;
  const pb = document.getElementById('pause');
  pb.innerHTML = s.paused ? ic('play') + ' Resume' : ic('pause') + ' Pause';
  pb.classList.toggle('on', s.paused);
  const bar = document.getElementById('relayBar');
  bar.hidden = !s.paused;
  document.getElementById('relayReason').textContent = s.reason || 'Paused';
  document.getElementById('relayHeld').textContent = s.held ? `${s.held} message(s) held` : '';
}

function setRoles(cfgs) {
  for (const c of cfgs) if (panels[c.id]) panels[c.id].el.querySelector('.role-badge').textContent = c.role;
}

// --- alerts (session 3): a short tone per kind, made in the page (no sound files) ---
window.__beeps = [];
let audio;
function beep(kind) {
  window.__beeps.push(kind);
  try {
    audio = audio || new AudioContext();
    const tones = {
      red: [[880, 'square'], [660, 'square'], [880, 'square'], [660, 'square']],
      approval: [[660, 'sine'], [880, 'sine']],
      question: [[523, 'sine'], [784, 'sine']],
      pause: [[440, 'triangle'], [330, 'triangle']],
    }[kind] || [[600, 'sine']];
    const len = kind === 'red' ? 0.16 : 0.13;
    tones.forEach(([f, type], i) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + i * (len + 0.04);
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(kind === 'red' ? 0.25 : 0.18, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + len + 0.02);
    });
  } catch {}
}

function fileName(p) { return String(p).split(/[\\/]/).pop(); }
function versionsUI(list) {
  const row = document.getElementById('versionsRow');
  row.hidden = !list.length;
  document.getElementById('versions').innerHTML = list.map((v, i) =>
    `<button class="vfile${v.auto ? ' auto' : ''}" data-i="${i}" title="${esc(v.path)}\nearlier: ${esc(v.prev)}\n${v.auto ? (v.via === 'shell' ? 'made by a shell command (no card possible)' : 'auto-approved') : 'approved by you'} · click = show in Explorer">${esc(fileName(v.path))}${v.via === 'shell' ? ' (shell)' : ''}</button>`).join('');
  document.querySelectorAll('#versions .vfile').forEach((b) => { b.onclick = () => T.reveal(list[+b.dataset.i].path); });
  document.getElementById('footHint').hidden = !document.getElementById('versionsRow').hidden || !document.getElementById('locksRow').hidden;
}
function locksUI(list) {
  const row = document.getElementById('locksRow');
  row.hidden = !list.length;
  const label = (id) => panels[id]?.el.querySelector('.name').textContent || id;
  document.getElementById('locks').innerHTML = list.map((l) => `<span title="${esc(l.path)}">${esc(fileName(l.path))} (${esc(label(l.owner))})</span>`).join(', ');
  document.getElementById('footHint').hidden = !document.getElementById('versionsRow').hidden || !row.hidden;
}

// --- saved history (session 4) ---
// One saved entry -> a static (read-only) element, used by the history view and when a session is continued.
const nameOf = (s, id) => s?.panels?.[id]?.label || panels[id]?.el.querySelector('.name').textContent || id;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const fromHead = (head) => { const h = head.replace(/^\[|\]$/g, ''), m = mapOn() && /^Message from your partner — (.+) \((lead|helper)\) panel/.exec(h); return m ? (m[2] === 'lead' ? `Job from ${m[1]}` : `${m[1]} reported`) : h; };
function entryEl(e, s) {
  let el = document.createElement('div');
  let cls = '', html = '';
  switch (e.kind) {
    case 'task': cls = 'incoming task'; html = `<div class="from">Task from you</div>${md(e.text)}${chipsHtml(e.files)}`; break;
    case 'user': cls = 'user'; html = md(e.text) + chipsHtml(e.files); break;
    case 'assistant': cls = 'assistant'; html = md(e.text); break;
    case 'incoming': {
      const [head, ...rest] = String(e.text).split('\n');
      cls = 'incoming'; html = `<div class="from">${esc(fromHead(head))}</div>${md(rest.join('\n'))}`;
      break;
    }
    case 'relayed': cls = 'relay-out'; html = `→ sent to ${esc(nameOf(s, e.to))} · turn ${e.turn}/${e.limit}`; break;
    case 'tool':
      el = document.createElement('details');
      el.className = 'tool' + (e.isError ? ' err' : '');
      el.innerHTML = `<summary>${toolSummary(e.name, e.input || {})}</summary><pre>${esc(JSON.stringify(e.input, null, 2))}</pre>${e.result != null ? `<pre>${esc(e.result || '(no output)')}</pre>` : ''}`;
      break;
    case 'result': cls = 'result-line'; html = `${e.isError ? esc(e.subtype || 'error') + ' · ' : ''}${(e.tokens || 0).toLocaleString()} tokens · ${((e.ms || 0) / 1000).toFixed(1)} s`; break;
    case 'approval': {
      cls = 'approval' + (e.cardKind === 'version' ? ' version' : '');
      const out = e.outcome === 'allowed' ? `<div class="outcome ok">✓ ${e.cardKind === 'version' ? 'Approved' : 'Allowed'}${e.note ? ' — ' + esc(e.note) : ''}</div>`
        : e.outcome === 'denied' ? `<div class="outcome no">✕ Denied${e.note ? ' — ' + esc(e.note) : ''}</div>` : `<div class="outcome none">No answer (the session ended first)</div>`;
      html = e.cardKind === 'version'
        ? `<div class="t">New version of a workflow file. OK to save it?</div><div class="paths">New: <code>${esc(e.path)}</code><br>Earlier version: <code>${esc(e.prev)}</code></div>${out}`
        : `<div class="t">Needs your OK: ${esc(e.tool)}</div><pre>${esc(inputText(e.input))}</pre>${out}`;
      break;
    }
    case 'question':
      cls = 'question';
      html = `<div class="t">${esc(nameOf(s, e.panel))} asked you</div>${md(e.question)}<div class="outcome ${e.answer ? 'ok' : 'none'}">${e.answer ? 'You: ' + esc(e.answer) : e.skipped ? 'Skipped' : 'No answer (the session ended first)'}</div>`;
      break;
    case 'red-alert': cls = 'redalert'; html = `<div class="t">Red alert: a shell command changed PRODUCTS</div><pre>${esc((e.lines || []).join('\n'))}</pre>`; break;
    case 'lock-blocked': cls = 'lock'; html = `${esc(e.owner)} was writing <code>${esc(e.path)}</code> — this panel was told to wait.`; break;
    case 'error': cls = 'error'; html = esc(e.text); break;
    case 'relay-paused': cls = 'system'; html = `Relay paused: ${esc(e.reason)}`; break;
    case 'relay-resumed': cls = 'system'; html = 'Relay resumed'; break;
    case 'roles': cls = 'system'; html = 'Roles swapped: ' + Object.entries(e.roles).map(([k, r]) => `${esc(nameOf(s, k))} = <b>${esc(r)}</b>`).join(', '); break;
    case 'system': cls = 'system'; html = esc(e.text); break;
    default: return null;
  }
  if (cls) { el.className = 'msg ' + cls; el.innerHTML = html; }
  return el;
}

/** Saved entries into a log, with each turn's tool lines and result line folded into one activity line. */
function renderEntries(container, entries, s, decorate) {
  const act = new Activity(container, false);
  entries.forEach((e, i) => {
    const el = entryEl(e, s);
    if (!el) return;
    decorate?.(el, e, i);
    if (e.kind === 'tool') act.step(e.panel, el, e.t, e.isError);
    else if (e.kind === 'result') act.result(e.panel, el, e.t, e.ms || 0);
    else { container.appendChild(el); act.visible(e.panel); }
  });
  act.finishAll();
}

let histSel = null, histCurrent = null, histSearchT = null;
const H = (id) => document.getElementById(id);

async function openHistory() {
  H('historyView').hidden = false;
  H('histMsg').textContent = '';
  await refreshHistoryList();
  H('histSearch').focus();
}
function closeHistory() { H('historyView').hidden = true; }

function itemHTML(m, hits) {
  const turns = m.relay ? ` · turn ${m.relay.turn}/${m.relay.limit}` : '';
  const snips = (hits || []).map((h) => `<span class="snip" data-i="${h.i}">${esc(nameOf(m, h.panel))}: ${markWords(h.snippet)}</span>`).join('');
  return `<button class="hitem${m.id === histSel ? ' sel' : ''}" data-id="${esc(m.id)}">
    <span class="ht">${esc(m.title)}${m.id === histCurrent ? '<span class="now">now</span>' : ''}</span>
    <span class="hs">${esc(day(m.started))} · ${m.tasks} task${m.tasks === 1 ? '' : 's'} · ${m.messages} messages${turns}${m.total > (hits || []).length ? ` · ${m.total} matches` : ''}</span>${snips}</button>`;
}
function markWords(text) {
  let h = esc(text);
  for (const w of H('histSearch').value.trim().split(/\s+/).filter(Boolean)) {
    const re = new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    h = h.replace(re, (x) => `<mark>${x}</mark>`);
  }
  return h;
}

async function refreshHistoryList() {
  const q = H('histSearch').value.trim();
  const box = H('histItems');
  let items;
  if (q) {
    const r = await T.historySearch(q);
    items = r.map((m) => itemHTML(m, m.hits));
    box.innerHTML = items.length ? items.join('') : `<div class="msg system">Nothing found for “${esc(q)}”.</div>`;
  } else {
    const r = await T.historyList();
    histCurrent = r.current;
    box.innerHTML = r.list.length ? r.list.map((m) => itemHTML(m)).join('') : `<div class="msg system">No saved sessions yet. Chats are saved here automatically as soon as you type something.</div>`;
  }
  box.querySelectorAll('.hitem').forEach((b) => { b.onclick = () => showSession(b.dataset.id); });
  box.querySelectorAll('.snip').forEach((sn) => { sn.onclick = (ev) => { ev.stopPropagation(); showSession(sn.closest('.hitem').dataset.id, +sn.dataset.i); }; });
}

async function showSession(id, hitIndex) {
  histSel = id;
  H('histItems').querySelectorAll('.hitem').forEach((b) => b.classList.toggle('sel', b.dataset.id === id));
  H('histMsg').textContent = '';
  const s = await T.historyLoad(id);
  const list = (await T.historyList()).list;
  const meta = list.find((m) => m.id === id);
  H('histTitle').textContent = s.title || 'Untitled';
  const who = Object.entries(s.panels || {}).map(([k, p]) => `${esc(p.label)} = ${esc(p.role)}${p.account ? ` (${esc(p.account)})` : ''}`).join(' · ');
  const resum = meta ? Object.entries(meta.panels).map(([k, p]) => `${esc(p.label)} ${p.resumable ? '✓ can pick up its conversation' : '✕ conversation not found (starts fresh)'}`).join(' · ') : '';
  H('histMeta').innerHTML = `${esc(day(s.started))} → ${esc(day(s.updated))} · ${(s.tasks || []).length} task(s) · relay turn ${s.relay?.turn ?? 0}/${s.relay?.limit ?? 12}<br>${who}${resum ? '<br>' + resum : ''}`;
  H('histExport').disabled = false;
  const canGo = id !== histCurrent && meta && Object.values(meta.panels).some((p) => p.resumable);
  const c = H('histContinue');
  c.disabled = !canGo;
  c.title = id === histCurrent ? 'This is the session you are in now.' : canGo ? 'Load this session into the panels and keep working where it stopped' : 'Neither panel\'s conversation can be found any more, so it can only be read.';
  const log = H('histLog');
  log.innerHTML = '';
  renderEntries(log, s.entries || [], s, (el, e, i) => {
    el.dataset.i = i;
    el.dataset.p = e.panel;
    if (['relayed', 'result', 'lock-blocked'].includes(e.kind)) el.insertAdjacentText('afterbegin', `${nameOf(s, e.panel)} · ${clock(e.t)} · `);
    else if (e.panel !== '*' && e.kind !== 'tool') el.insertAdjacentHTML('afterbegin', `<span class="hwho">${esc(nameOf(s, e.panel))}${e.role ? ' · ' + esc(e.role) : ''} · ${clock(e.t)}</span>`);
  });
  if (!log.children.length) log.innerHTML = '<div class="msg system">This session has no messages.</div>';
  if (hitIndex != null) {
    const el = log.querySelector(`[data-i="${hitIndex}"]`);
    if (el) { el.classList.add('hit'); if (el.tagName === 'DETAILS') el.open = true; const g = el.closest('details.activity'); if (g) g.open = true; el.scrollIntoView({ block: 'center' }); }
  } else log.scrollTop = 0;
}

/** Put a saved session's messages back into the panels (read-only copies), then a divider. */
function replayIntoPanels(s, resumed) {
  for (const p of Object.values(panels)) { p.log.innerHTML = ''; p.tools.clear(); p.live = null; }
  for (const p of Object.values(panels)) renderEntries(p.log, (s.entries || []).filter((e) => (!mapOn() ? e.panel === p.id : p.id === TMAP.s.lead ? e.role === 'lead' : e.panel === p.id && e.role !== 'lead')), s);
  for (const p of Object.values(panels)) {
    add(p, 'divider', `Continued from the saved session “${esc(s.title || 'Untitled')}” — the messages above are from the history. ${resumed[p.id] ? 'This panel remembers that conversation.' : 'This panel starts a fresh conversation (its old one was not found).'}`);
    p.log.scrollTop = p.log.scrollHeight;
  }
}

// --- Free AI providers dialog (from Open Ensemble, 12-14): switch on, own free key, model, order, test ---
async function openProviders() {
  H('provView').hidden = false;
  renderProviders(await T.providers());
}
function renderProviders(v) {
  const order = v.order;
  const list = [...v.providers].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  H('provList').innerHTML = list.map((p, i) => `
    <div class="prov${p.usable ? ' on' : ''}" data-id="${esc(p.id)}">
      <div class="prow">
        <label class="switch"><input type="checkbox" class="pon"${p.enabled ? ' checked' : ''}><span class="knob"></span></label>
        <b>${esc(p.name)}</b>
        <span class="muted">${p.key ? (p.hasKey ? 'key saved' : 'needs your free key') : 'no key needed'}</span>
        ${p.productsOk ? '<span class="pok" title="May see product files (your choice, 12-14)">product files OK</span>' : ''}
        <span style="flex:1"></span>
        <button class="btn-ghost pup" title="Try earlier"${i === 0 ? ' disabled' : ''}>↑</button>
        <button class="btn-ghost pdown" title="Try later"${i === list.length - 1 ? ' disabled' : ''}>↓</button>
        <button class="btn-ghost ptest">Test</button>
        <button class="linkbtn psign" title="${esc(p.signup)}">${p.key ? 'Get a free key' : 'Website'}</button>
      </div>
      <div class="muted pnote">${esc(p.note)}</div>
      <div class="prow">
        ${p.key ? `<input type="password" class="pkey" placeholder="${p.hasKey ? 'key saved — paste a new one to replace' : 'paste your own free API key'}" autocomplete="off"><button class="btn-ghost psave">Save key</button>${p.hasKey ? '<button class="btn-ghost pdel">Remove key</button>' : ''}` : ''}
        <span class="muted">Model</span><input class="pmodel" list="pm-${esc(p.id)}" value="${esc(p.model)}"><datalist id="pm-${esc(p.id)}">${p.models.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
        <button class="btn-ghost plist" title="Ask the provider which models it has">list models</button>
        <span class="pmsg muted"></span>
      </div>
    </div>`).join('');
  const refreshFree = () => Object.values(panels).filter((p) => p.el.dataset.type === 'free').forEach((p) => refreshAuth(p));
  H('provList').querySelectorAll('.prov').forEach((row) => {
    const id = row.dataset.id;
    const msg = (t) => { row.querySelector('.pmsg').textContent = t; };
    const upd = async (change) => { renderProviders(await T.providerUpdate(id, change)); refreshFree(); };
    row.querySelector('.pon').onchange = (e) => upd({ enabled: e.target.checked });
    row.querySelector('.pmodel').onchange = (e) => upd({ model: e.target.value });
    row.querySelector('.psave')?.addEventListener('click', () => { const k = row.querySelector('.pkey').value.trim(); if (k) upd({ apiKey: k, enabled: true }); });
    row.querySelector('.pdel')?.addEventListener('click', () => { if (confirm('Remove the saved key for this provider?')) upd({ apiKey: '' }); });
    row.querySelector('.psign').onclick = () => T.openSignup(list.find((x) => x.id === id).signup);
    row.querySelector('.ptest').onclick = async () => { msg('testing…'); const r = await T.providerTest(id); msg(r.ok ? '✓ ' + r.text : '✕ ' + r.error); };
    row.querySelector('.plist').onclick = async () => {
      msg('asking…');
      const r = await T.providerModels(id);
      if (!r.ok) return msg('✕ ' + r.error);
      row.querySelector('datalist').innerHTML = r.models.map((m) => `<option value="${esc(m)}">`).join('');
      msg(`${r.models.length} models — click the Model box to pick one`);
    };
    const move = async (d) => { const ids = list.map((x) => x.id); const i = ids.indexOf(id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; renderProviders(await T.providerOrder(ids)); refreshFree(); };
    row.querySelector('.pup').onclick = () => move(-1);
    row.querySelector('.pdown').onclick = () => move(1);
  });
}

// --- usage meters (session 4): plan allowance used, per window (5 h, week, …) ---
const untilText = (iso) => {
  if (!iso) return '';
  const ms = new Date(iso) - Date.now();
  if (!(ms > 0)) return 'resets soon';
  const h = Math.floor(ms / 3600000), m = Math.round((ms % 3600000) / 60000);
  return `resets in ${h >= 48 ? Math.round(h / 24) + ' days' : h ? `${h} h ${m} min` : `${m} min`} (${new Date(iso).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })})`;
};
function usageUI(p, u) {
  const box = p.el.querySelector('.usage');
  const w = (u && u.windows) || [];
  if (!w.length) { box.innerHTML = ''; box.title = u?.error ? `Plan usage: ${u.error}` : 'Plan usage: not read yet'; return; }
  box.innerHTML = w.map((x) => {
    const lvl = x.used >= 95 ? ' bad' : x.used >= 80 ? ' warn' : '';
    return `<span class="um${lvl}" data-key="${esc(x.key)}"><span class="ubar"><i style="width:${Math.max(2, Math.min(100, x.used))}%"></i></span>${esc(x.label)} ${Math.round(x.used)}%</span>`;
  }).join('');
  box.title = 'Plan usage (share of the allowance used):\n' + w.map((x) => `${x.label}: ${x.used}% used${x.resets ? ' — ' + untilText(x.resets) : ''}`).join('\n')
    + `\nRead ${new Date(u.at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · click to refresh`;
}

function flowUI(s) {
  const dot = document.getElementById('flowDot');
  dot.classList.toggle('on', !!s.connected);
  document.getElementById('flowBtn').title = s.connected
    ? 'Flow window connected: the panels can use it. Click to bring it to the front.'
    : s.chrome === false ? 'Google Chrome is not installed: the Flow window needs it.'
    : 'Google Flow runs in its own Chrome window (Google does not allow sign-in inside apps). Click to open it; sign in there once.';
}

function onGlobal(ev) {
  switch (ev.type) {
    case 'flow-status': flowUI(ev); break;
    case 'alert': beep(ev.kind); break;
    case 'versions': versionsUI(ev.list); break;
    case 'tune': window.__tuneUI?.(ev.state); break;
    case 'locks': locksUI(ev.list); break;
    case 'failover': document.getElementById('failover').checked = ev.on; break;
    case 'auto-approve': document.getElementById('autoApprove').checked = ev.on; break;
    case 'team-mode': document.getElementById('teamMode').value = ev.mode; window.__swapUI?.(ev.mode); if (ev.panels) setRoles(ev.panels); break;
    case 'red-alert':
      document.getElementById('redBar').hidden = false;
      document.getElementById('redLines').textContent = ev.lines.join('\n');
      break;
    case 'team': window.__team(ev.state, ev.panels); break;
    case 'relay-state': relayUI(ev); break;
    case 'roles-changed': setRoles(ev.panels); break;
    case 'relayed': {
      const p = panels[ev.from];
      if (p) { p.live = null; add(p, 'relay-out', `→ sent to ${esc(panels[ev.to]?.el.querySelector('.name').textContent || 'partner')} · turn ${ev.turn}/${ev.limit}`); }
      break;
    }
  }
}

function onEvent(ev) {
  if (ev.panel === '*' && ev.type === 'card-answered') { // answered on the phone: the card here stops waiting
    const d = document.querySelector(`.msg[data-card="${ev.card}:${ev.id}"] .row`);
    if (d) d.innerHTML = `<span class="muted">${esc(ev.text)}</span>`;
    return;
  }
  if (ev.panel === '*' && ev.type === 'usage-log') { if (!H('ulogView').hidden && window.__showUsageLog) window.__showUsageLog(); return; }
  if (ev.panel === '*') return onGlobal(ev);
  const p = panels[ev.panel];
  if (!p) return;
  switch (ev.type) {
    case 'info':
      if (ev.models?.length) setModels(p, ev.models, p.el.querySelector('.model').value);
      if (ev.account?.email) p.el.querySelector('.acct').textContent = p.el.querySelector('.who').title = `${ev.account.email}${ev.account.subscriptionType ? ' · ' + ev.account.subscriptionType : ''}`;
      break;
    case 'init':
      break;
    case 'busy':
      p.el.querySelector('.dot').classList.toggle('busy', ev.busy);
      p.el.classList.toggle('working', !!ev.busy); // the composer shows Stop in place of Send
      if (ev.busy) p.act.begin(p.id, Date.now()); else p.act.finish(p.id, Date.now());
      sbSoon();
      break;
    case 'delta':
      if (!p.live) { p.live = add(p, 'assistant', ''); p.live.raw = ''; }
      p.live.raw += ev.text;
      p.live.innerHTML = md(p.live.raw);
      scroll(p);
      break;
    case 'assistant': {
      if (ev.sub) break;
      for (const b of ev.blocks) {
        if (b.type === 'text') {
          if (p.live) { p.live.innerHTML = md(b.text); p.live = null; } else add(p, 'assistant', md(b.text));
        } else if (b.type === 'tool_use') {
          p.live = null;
          const d = document.createElement('details');
          d.className = 'tool';
          d.innerHTML = `<summary>${toolSummary(b.name, b.input || {})}</summary><pre>${esc(JSON.stringify(b.input, null, 2))}</pre>`;
          p.act.step(p.id, d, Date.now());
          p.tools.set(b.id, d);
          scroll(p);
        }
      }
      break;
    }
    case 'tool_result': {
      const d = p.tools.get(ev.id);
      if (d) {
        if (ev.isError) { d.classList.add('err'); if (d.__g) { d.__g.errs++; actLabel(d.__g); } }
        d.insertAdjacentHTML('beforeend', `<pre>${esc(ev.text || '(no output)')}</pre>`);
      }
      break;
    }
    case 'result': {
      p.live = null;
      const u = ev.usage || {};
      const tok = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      const rl = document.createElement('div');
      rl.className = 'msg result-line';
      rl.innerHTML = `${ev.isError ? esc(ev.subtype) + ' · ' : ''}${tok.toLocaleString()} tokens · ${(ev.ms / 1000).toFixed(1)} s`;
      p.act.result(p.id, rl, Date.now(), ev.ms || 0);
      scroll(p);
      break;
    }
    case 'approval': {
      p.live = null;
      const body = ev.kind === 'version'
        ? `<div class="t">New version of a workflow file. OK to save it?</div>
           <div class="paths">New: <code>${esc(ev.path)}</code><br>Earlier version: <code>${esc(ev.prev)}</code></div>
           <details><summary class="muted">show content</summary><pre>${esc(String(ev.input?.content ?? JSON.stringify(ev.input, null, 2)).slice(0, 6000))}</pre></details>`
        : ev.kind === 'flow'
        ? ev.input?.destroy
          ? `<div class="t">Google Flow: this DELETES something. OK?</div><div>${esc(ev.input?.command || '')}</div>`
          : `<div class="t">Google Flow: this may spend credits. OK?</div>
           <div>${esc(ev.input?.command || '')}</div>
           <div class="muted">Prompt on the page:</div><pre>${esc(ev.input?.prompt || '')}</pre>`
        : ev.kind === 'tune' || ev.kind === 'tune-approve' // 🧪 Tune (12-17): the budget card before a round, the Approve card after it
        ? `<div class="t">${ev.kind === 'tune' ? 'Tune round: start it?' : 'Tune: use the new version of the prompt texts?'}</div>
           <div>${esc(ev.input?.command || '')}</div><pre>${esc(ev.input?.prompt || '')}</pre>`
        : `<div class="t">Needs your OK: ${esc(ev.tool)}</div><pre>${esc(inputText(ev.input))}</pre>`;
      const okWord = ev.kind === 'version' || ev.kind === 'tune-approve' ? 'Approve' : ev.kind === 'tune' ? 'Start round' : 'Allow';
      const d = add(cardHost(p), 'approval' + (ev.kind === 'version' || ev.kind === 'tune-approve' ? ' version' : ''), `${cardHost(p) !== p ? `<div class="from">${esc(p.el.querySelector('.name').textContent)}</div>` : ''}${body}
        <div class="row"><input placeholder="optional note (why not / what instead)"><button class="btn-ok">${okWord}</button><button class="btn-no">${ev.kind === 'tune-approve' ? 'Reject' : 'Deny'}</button></div>`);
      d.scrollIntoView({ block: 'end' }); // cards that need you are always brought into view
      d.dataset.card = `approval:${ev.id}`;
      const note = d.querySelector('input');
      const done = (allow) => { T.approvalReply(ev.id, allow, note.value); d.querySelector('.row').innerHTML = `<span class="muted">${allow ? 'Allowed' : 'Denied'}</span>`; };
      d.querySelector('.btn-ok').onclick = () => done(true);
      d.querySelector('.btn-no').onclick = () => done(false);
      break;
    }
    case 'incoming': {
      p.live = null;
      const [head, ...rest] = String(ev.text).split('\n');
      add(p, 'incoming' + (ev.task ? ' task' : ''), `<div class="from">${esc(fromHead(head))}</div>${md(rest.join('\n'))}${chipsHtml(ev.files?.map((f) => ({ ...f, thumb: lastThumbs[f.path] || '' })))}`);
      break;
    }
    case 'question': {
      p.live = null;
      const d = add(cardHost(p), 'question', `<div class="t">${esc(p.el.querySelector('.name').textContent)} asks you</div>${md(ev.question)}
        <div class="row"><input placeholder="Your answer… (Enter)"><button class="btn-ok">Answer</button><button class="btn-no">Skip</button></div>`);
      d.scrollIntoView({ block: 'end' });
      d.dataset.card = `question:${ev.id}`;
      const inp = d.querySelector('input');
      const done = (answer) => { T.questionReply(ev.id, answer); d.querySelector('.row').innerHTML = `<span class="muted">${answer ? 'You: ' + esc(answer) : 'Skipped'}</span>`; };
      d.querySelector('.btn-ok').onclick = () => done(inp.value.trim());
      d.querySelector('.btn-no').onclick = () => done('');
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(inp.value.trim()); });
      inp.focus();
      break;
    }
    case 'error':
      add(p, 'error', esc(ev.text));
      break;
    case 'open-providers': openProviders(); break;
    case 'notice':
      p.live = null;
      add(p, 'system', esc(ev.text));
      break;
    case 'login-link': {
      const d = add(p, 'system', 'If your browser did not open by itself: <button class="linkbtn">open the Google sign-in page</button>');
      d.querySelector('button').onclick = () => T.openUrl(ev.url);
      break;
    }
    case 'red-alert':
      p.live = null;
      add(p, 'redalert', `<div class="t">Red alert: this panel's shell command changed PRODUCTS</div><pre>${esc(ev.lines.join('\n'))}</pre>The relay is paused. Check the files, then Continue, Redirect or STOP.`).scrollIntoView({ block: 'end' });
      break;
    case 'lock-blocked':
      add(p, 'lock', `${esc(ev.owner)} is writing <code>${esc(ev.path)}</code> right now — this panel was told to wait.`);
      break;
    case 'usage':
      usageUI(p, ev);
      break;
    case 'account': { // failover: this Claude panel now runs on another account
      const bdg = p.el.querySelector('.acct-badge');
      bdg.hidden = !ev.switched;
      bdg.className = 'acct-badge';
      bdg.textContent = `on ${ev.label.replace(/^Claude /, '')}`;
      bdg.title = p.el.dataset.type === 'free' ? `Running on ${ev.label} now (the provider before could not answer). Same conversation.` : `Running on the ${ev.label} account (the other one is out of usage). Same conversation.`;
      refreshAuth(p);
      break;
    }
    case 'out': { // failover: no account left for this panel; its work went to another panel
      p.el.classList.toggle('out', !!ev.until);
      const bdg = p.el.querySelector('.acct-badge');
      if (ev.until) {
        bdg.hidden = false; bdg.className = 'acct-badge out';
        bdg.textContent = `out of usage · back ${new Date(ev.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
        bdg.title = `Back about ${new Date(ev.until).toLocaleString()}. Its work was handed to another panel.`;
      } else if (bdg.classList.contains('out')) bdg.hidden = true;
      break;
    }
  }
}

(async () => {
  if (document.readyState === 'loading') await new Promise((ok) => document.addEventListener('DOMContentLoaded', ok, { once: true })); // map.js is loaded after this file
  T.onEvent(onEvent);
  const cfgs = await T.panels();
  const team0 = await T.team('state');
  if (team0) TMAP.s = team0; // before the panels: their model lists come from it
  cfgs.forEach(buildPanel);
  if (team0) window.__team(team0, cfgs);
  // Panels minimised last time stay minimised, but one panel always stays open.
  const wasMin = cfgs.filter((c) => !team0 && localStorage.getItem('ensemble.min.' + c.id));
  for (const c of wasMin.slice(0, cfgs.length - 1)) panels[c.id].setMin(true);
  if (wasMin.length && wasMin.length === cfgs.length) localStorage.setItem('ensemble.min.' + wasMin.at(-1).id, '');
  document.getElementById('stopAll').addEventListener('click', () => T.stopAll());
  // 12-17: cards still waiting (e.g. after a reload of this window) come back, answerable; a running tune round too
  for (const ev of await T.pendingCards()) if (!document.querySelector(`.msg[data-card="${ev.type}:${ev.id}"]`)) onEvent(ev);
  T.tuneState().then((s) => window.__tuneUI?.(s));

  relayUI(await T.relayState());
  const fsState = await T.fileState();
  const auto = document.getElementById('autoApprove');
  auto.checked = fsState.autoApprove;
  auto.addEventListener('change', () => T.setAutoApprove(auto.checked));
  versionsUI(fsState.versions);
  locksUI(fsState.locks);
  document.getElementById('redDismiss').addEventListener('click', () => { document.getElementById('redBar').hidden = true; });
  const taskBox = H('task');
  const taskAtt = attacher({ button: H('taskAttBtn'), chips: H('taskAtt'), drop: H('taskForm'), paste: taskBox });
  // Grows with the text (up to ~5 lines); empty = one line (an empty box would measure its placeholder).
  const fitTask = () => { taskBox.style.height = ''; if (taskBox.value) taskBox.style.height = Math.min(taskBox.scrollHeight + 2, 140) + 'px'; };
  // The three work modes (12-16): what gets done. The check itself is in modes.mjs (main process).
  const wm = H('workMode'), wp = H('workProduct'), nn = H('newName');
  let work = await T.workModes(), presets = await T.presets(), curWork = work.last.mode;
  wm.innerHTML = work.modes.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')
    + (presets.length ? `<optgroup label="Your presets">${presets.map((x, i) => `<option value="preset:${i}">${esc(x.name)}</option>`).join('')}</optgroup>` : '');
  function workUI(pick = wp.value) {
    wm.value = curWork;
    const of = (...st) => work.products.filter((p) => st.includes(p.state));
    const opt = (v, t) => `<option value="${esc(v)}">${esc(t)}</option>`;
    wp.hidden = curWork === 'general'; // mode 0 is not about one product
    wp.innerHTML = curWork === 'general' ? opt('', '') : curWork === 'production'
      ? opt('', 'Which product?') + of('ready').map((p) => opt(p.id, p.id)).join('') + '<option disabled>Not here? Start it in mode 3</option>'
      : curWork === 'research' ? opt('general', 'General (library)') + of('ready', 'setup', 'none').map((p) => opt(p.id, p.id)).join('')
        : opt('', '+ New product') + of('setup').map((p) => opt(p.id, `Continue ${p.id}`)).join('');
    wp.value = [...wp.options].some((o) => o.value === pick && !o.disabled) ? pick : wp.options[0].value;
    nn.hidden = !(curWork === 'newproduct' && !wp.value);
    taskBox.placeholder = work.modes.find((x) => x.id === curWork).hint + ' (Enter = start)';
  }
  workUI(work.last.product);
  wm.addEventListener('change', () => {
    const own = /^preset:(\d+)$/.exec(wm.value);
    if (!own) { curWork = wm.value; workUI(); return; }
    wm.value = curWork; // your own preset: fills the Task box, the mode stays
    if (taskBox.value.trim() && !confirm('Replace the text in the Task box with this preset?')) return;
    taskBox.value = presets[+own[1]].text; fitTask(); taskBox.focus();
    const m = /<[^<>]+>/.exec(taskBox.value);
    if (m) taskBox.setSelectionRange(m.index, m.index + m[0].length);
  });
  wp.addEventListener('change', () => workUI());
  // Products can change while the window is open (a first batch finished, a folder added): read the list again.
  window.addEventListener('focus', async () => { work = await T.workModes(); workUI(); });
  document.getElementById('taskForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = taskBox.value.trim();
    if (!text) return;
    if (/<[A-Z][^<>]*>/.test(text) && !confirm('The task still has <…> parts that were not filled in. Start anyway?')) return;
    const btn = H('taskForm').querySelector('.btn-send');
    if (btn.disabled) return; // a second Enter while the first one is starting
    btn.disabled = true;
    let r;
    if (taskAtt.busy()) { btn.disabled = false; alert('Wait until the files are attached.'); return; }
    const tfiles = taskAtt.files();
    for (const f of tfiles) if (f.thumb) lastThumbs[f.path] = f.thumb;
    try { r = await T.task({ mode: curWork, product: wp.value, name: nn.hidden ? '' : nn.value, text, attachments: tfiles.map((f) => f.path) }); } catch (err) { r = { ok: false, error: err.message }; }
    btn.disabled = false;
    if (!r.ok) { alert(r.error); return; } // the text stays, so nothing has to be typed again
    taskBox.value = ''; nn.value = ''; taskAtt.clear();
    fitTask();
    work = await T.workModes(); workUI(r.product);
  });
  taskBox.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); H('taskForm').requestSubmit(); } });
  taskBox.addEventListener('input', fitTask);
  // What-to-try guide (session 4)
  H('guideBtn').addEventListener('click', () => { H('guideView').hidden = false; });
  H('guideClose').addEventListener('click', () => { H('guideView').hidden = true; });
  H('guideView').addEventListener('click', (e) => { if (e.target === H('guideView')) H('guideView').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') H('guideView').hidden = true; });
  // No turn limit (12-15)
  H('noLimit').addEventListener('change', async () => relayUI(await T.setNoLimit(H('noLimit').checked)));
  // 📱 Phone access (12-15)
  const phoneUI = (r) => {
    H('phoneOn').checked = !!r.on; H('phoneDot').classList.toggle('on', !!r.on || H('directOn').checked);
    H('phoneErr').hidden = !r.error; H('phoneErr').textContent = r.error || '';
    H('phoneLinks').innerHTML = !r.on ? '<p class="muted">Off: nothing is listening.</p>'
      : r.links.length ? r.links.map((l) => `<p><b>${l.serve ? 'Anywhere (Tailscale Serve)' : l.tailscale ? 'Tailscale' : 'Home Wi-Fi'}</b> (${esc(l.name)}):<br><code class="plink">${esc(l.url)}</code> <button class="btn-ghost pcopy" data-u="${esc(l.url)}">Copy</button></p>`).join('')
      : '<p class="muted">No home-network address found on this PC (is it connected to Wi-Fi / LAN?).</p>';
    H('phoneLinks').querySelectorAll('.pcopy').forEach((b) => { b.onclick = () => { navigator.clipboard.writeText(b.dataset.u); b.textContent = 'Copied'; }; });
    const sv = r.serve || {}, ts = sv.tailscale || {};
    H('phoneServe').checked = !!sv.on; H('phoneServeOnly').checked = !!sv.only; H('phoneServeOnly').disabled = !sv.on;
    H('phoneServeInfo').innerHTML = !ts.installed ? 'Tailscale is not installed on this PC yet (free: tailscale.com/download). Install it here and on the phone, sign in to both with the same account.'
      : !ts.running ? 'Tailscale is installed but not connected: open it and sign in.'
      : `Tailscale: ${esc(ts.dns || '')}${ts.login ? ' · ' + esc(ts.login) : ''}${ts.https ? '' : ' · HTTPS certificates are off (admin console → DNS → HTTPS Certificates)'}${sv.on ? `<br>Serve must be running on this PC: <code>${esc(sv.command)}</code>` : ''}`;
  };
  H('phoneServe').addEventListener('change', async () => phoneUI(await T.setPhoneServe(H('phoneServe').checked, H('phoneServeOnly').checked)));
  H('phoneServeOnly').addEventListener('change', async () => phoneUI(await T.setPhoneServe(H('phoneServe').checked, H('phoneServeOnly').checked)));
  H('phoneBtn').addEventListener('click', async () => { H('phoneView').hidden = false; phoneUI(await T.phoneInfo()); });
  H('phoneOn').addEventListener('change', async () => phoneUI(await T.setPhone(H('phoneOn').checked)));
  H('phoneNew').addEventListener('click', async () => { if (confirm('Make a new link? The old link stops working.')) phoneUI(await T.phoneNewLink()); });
  H('phoneClose').addEventListener('click', () => { H('phoneView').hidden = true; });
  H('phoneView').addEventListener('click', (e) => { if (e.target === H('phoneView')) H('phoneView').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') H('phoneView').hidden = true; });
  // The direct entrance (12-22): one switch, one code to scan
  let directTick = 0;
  function directUI(d) {
    H('directOn').checked = d.on; H('directAwake').checked = d.awake;
    H('phoneDot').classList.toggle('on', d.state === 'on' || H('phoneOn').checked);
    clearInterval(directTick);
    const say = { off: '<p class="muted">Off. Nothing can be reached from outside.</p>', starting: '<p class="muted">Opening the connection…</p>',
      tailscale: '<p>Open the <b>Tailscale</b> app on this PC and sign in, then try again. Your phone does not need it.</p><button class="btn-ghost" data-d="retry">Try again</button>',
      permission: '<p><b>One permission is needed, once.</b> Tailscale asks if this PC may have a public address. The page opens in your browser; this window continues by itself after you allow it.</p><button class="btn-ghost" data-d="allow">Open the Tailscale page</button> <button class="btn-ghost" data-d="retry">Try again</button>',
      error: `<div class="pwarn">${esc(d.error)}</div><button class="btn-ghost" data-d="retry">Try again</button>` };
    const day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
    H('directBox').innerHTML = (d.state !== 'on' ? say[d.state] || '' : d.qr
      ? `<div class="dqr">${d.qr}</div><ol><li>Open the phone's camera and point it at this code.</li><li>Tap <b>Connect this phone</b> and use your fingerprint or PIN.</li><li>In Chrome's menu, tap <b>Add to Home screen</b>.</li></ol><p class="muted">The code works for one phone, for <span id="directLeft"></span>. Show it to nobody else.</p>`
      : `<p>${d.devices.length ? 'Ready. Tap the Ensemble icon on your phone.' : 'Ready to connect your phone.'}</p><button class="btn-ghost" data-d="code">${d.devices.length ? 'Connect another phone' : 'Show the code to scan'}</button>`)
      + (d.devices.length ? '<h4>Connected phones</h4>' + d.devices.map((x) => `<p class="ddev"><span><b>${esc(x.name)}</b> <span class="muted">connected ${day(x.added)}, last unlocked ${day(x.seen)} · alerts ${x.push ? 'on' : 'off'}</span></span> <button class="btn-ghost" data-rm="${esc(x.id)}">Remove</button></p>`).join('') : '');
    H('directBox').querySelectorAll('[data-d]').forEach((b) => { b.onclick = async () => { b.disabled = true; const r = await T.direct(b.dataset.d); r ? directUI(r) : (b.disabled = false); }; });
    H('directBox').querySelectorAll('[data-rm]').forEach((b) => { b.onclick = async () => { if (confirm('Remove this phone? It is locked out at once.')) directUI(await T.direct('remove', b.dataset.rm)); }; });
    if (d.qr) {
      const tick = () => { const s = Math.ceil((d.until - Date.now()) / 1000); if (s <= 0) { clearInterval(directTick); T.direct('info').then(directUI); return; } H('directLeft').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
      tick(); directTick = setInterval(tick, 1000);
    }
  }
  H('directOn').addEventListener('change', async () => {
    const on = H('directOn').checked;
    if (on) H('directBox').innerHTML = '<p class="muted">Opening the connection…</p>';
    const r = await T.direct('set', on);
    directUI(on && r.state === 'on' && !r.devices.length ? await T.direct('code') : r);
  });
  H('directAwake').addEventListener('change', async () => directUI(await T.direct('awake', H('directAwake').checked)));
  T.onEvent((e) => { if (e.type === 'phone-direct') directUI(e.info); });
  H('phoneBtn').addEventListener('click', async () => directUI(await T.direct('info')));
  T.phoneInfo().then((r) => { H('phoneOn').checked = !!r.on; return T.direct('info'); }).then(directUI);
  // Usage log (12-15): which kind of step spends each panel's allowance.
  const fmtK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n));
  async function showUsageLog() {
    const r = await T.usageLog(H('ulogRange').value);
    if (!r.panels.length) { H('ulogBody').innerHTML = '<p class="muted">Nothing logged yet for this range. Steps are logged as the panels work.</p>'; return; }
    H('ulogBody').innerHTML = r.panels.map((p) => `
      <div class="ulog-panel" data-panel="${esc(p.panel)}">
        <h3>${esc(p.label)} · ${p.steps} ${p.steps === 1 ? 'step' : 'steps'} · cost ${fmtK(p.cost)} · ${fmtK(p.tokens)} tokens</h3>
        <table class="ulog"><tr><th>What caused the step</th><th>Steps</th><th>Cost</th><th>Share</th><th>Per step</th><th>Tools it then used</th></tr>
        ${p.cats.map((c) => `<tr><td>${esc(c.cat)}</td><td>${c.steps}</td><td>${fmtK(c.cost)}</td>
          <td><span class="ushare"><i style="width:${Math.min(100, c.share)}%"></i></span> ${c.share}%</td><td>${fmtK(c.perStep)}</td>
          <td class="muted">${esc(c.tools.join(', '))}</td></tr>`).join('')}
        </table></div>`).join('');
  }
  H('trendLibBtn').addEventListener('click', async () => {
    const b = H('trendLibBtn'); b.disabled = true;
    const r = await T.trendLibrary().catch((e) => ({ error: e.message }));
    b.disabled = false;
    if (r.error) alert('The trend library could not be opened: ' + r.error);
  });
  H('usageLogBtn').addEventListener('click', () => { H('ulogView').hidden = false; showUsageLog(); });
  H('ulogRange').addEventListener('change', showUsageLog);
  H('ulogFolder').addEventListener('click', () => T.usageLogFolder());
  H('ulogClose').addEventListener('click', () => { H('ulogView').hidden = true; });
  H('ulogView').addEventListener('click', (e) => { if (e.target === H('ulogView')) H('ulogView').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') H('ulogView').hidden = true; });
  window.__showUsageLog = showUsageLog; // refreshed when a panel finishes an answer (see onEvent)
  // Usage meters: first read now (engines start as panels sign in, so Claude's is read again a bit later).
  const readUsage = async () => { const all = await T.usage(); for (const [id, u] of Object.entries(all || {})) if (panels[id] && u) usageUI(panels[id], u); };
  readUsage();
  setTimeout(readUsage, 15000);
  // Two panels: swap lead/helper. Three: the lead moves to the next panel.
  if (cfgs.length > 2 && !team0) {
    H('swap').innerHTML = ic('swap') + ' Next lead';
    H('swap').title = 'Move the lead role to the next panel (Max → Gemini → Pro → Max). All panels must be idle.';
    H('task').title = 'Type the goal once: the lead plans it and hands parts to the helpers. Enter = start, Shift+Enter = new line.';
  }
  document.getElementById('swap').addEventListener('click', async () => {
    if (H('swap').classList.contains('unavail')) return; // greyed out: the tooltip says why
    const r = await T.swapRoles();
    if (!r.ok) { alert(r.error); return; }
    setRoles(r.panels);
    const lead = r.panels.find((c) => c.role === 'lead');
    for (const p of Object.values(panels)) add(p, 'system', cfgs.length > 2
      ? `Lead is now <b>${esc(lead.label)}</b>; this panel is <b>${esc(r.panels.find((c) => c.id === p.id).role)}</b>.`
      : `Roles swapped: this panel is now <b>${esc(r.panels.find((c) => c.id === p.id).role)}</b>.`);
  });
  // Team mode (12-14): All Claude / Claude plans, Gemini does / Claude + Gemini. Saved; panels must be idle.
  const tm = H('teamMode');
  const st0 = await T.settings();
  tm.value = st0.teamMode || 'team';
  let curMode = tm.value;
  // Swap / Next lead only works where the lead may change; elsewhere it is greyed out with the reason (12-15).
  const swapTitle = H('swap').title;
  // 12-22: 3 main teams in the list; the others with Settings > "Show all 7 team modes" (the one in use always shows).
  const allTeams = H('allTeams');
  allTeams.checked = localStorage.getItem('ensemble.allTeams') === '1';
  const teamList = (mode) => { for (const o of tm.options) o.hidden = !(allTeams.checked || st0.frontTeams.includes(o.value) || o.value === mode); };
  allTeams.addEventListener('change', () => { localStorage.setItem('ensemble.allTeams', allTeams.checked ? '1' : '0'); teamList(tm.value); });
  window.__swapUI = (mode) => {
    teamList(mode);
    const fixed = (st0.fixedLeadModes || []).includes(mode);
    const name = [...tm.options].find((o) => o.value === mode)?.text.replace(/^Team: /, '') || mode;
    H('swap').classList.toggle('unavail', fixed); H('swap').setAttribute('aria-disabled', String(fixed));
    H('swap').title = fixed ? `Not available in "${name}" mode: Claude Max is always the lead here. Switch the mode to "Claude + Gemini" or "Tandem (Max + Pro)" to change the lead.` : swapTitle;
  };
  window.__swapUI(curMode);
  async function applyTeam(want) {
    tm.value = want;
    const need = ['max', ...(['tandem', 'prosplit', 'freesplit'].includes(want) ? [] : ['gemini']), ...(want === 'freesplit' ? ['free'] : []), ...((await T.settings()).proPanel || ['tandem', 'prosplit', 'trio'].includes(want) ? ['pro'] : [])];
    if (want === 'blocks' || curMode === 'blocks') { if (!confirm(`${want === 'blocks' ? 'The team map' : 'This team'} opens in its own layout. Ensemble restarts now; your chats are saved in History. Go on?`)) { tm.value = curMode; return null; } }
    else if (need.join() !== cfgs.map((c) => c.id).join()
      && !confirm(`This mode uses other panels (${need.map((x) => x === 'free' ? 'Free AI' : x[0].toUpperCase() + x.slice(1)).join(' + ')}). Ensemble restarts now; your chats are saved in History (Continue picks them up). Go on?`)) { tm.value = curMode; return null; }
    const r = await T.setTeamMode(want);
    if (!r.ok) { alert(r.error); tm.value = r.mode || (await T.settings()).teamMode; return r; }
    if (r.restart) return r;
    curMode = want;
    window.__swapUI(want);
    setRoles(r.panels);
    const text = tm.options[tm.selectedIndex].text.replace(/^Team: /, '');
    for (const p of Object.values(panels)) add(p, 'system', `Team mode is now <b>${esc(text)}</b>; this panel is <b>${esc(r.panels.find((c) => c.id === p.id).role)}</b>.`);
    return r;
  }
  tm.addEventListener("change", () => applyTeam(tm.value));
  // Free AI providers (mode "Claude plans, free AIs do"): the button shows when the Free AI panel is open.
  H('providersBtn').hidden = !cfgs.some((c) => c.type === 'free');
  H('providersBtn').addEventListener('click', openProviders);
  H('provClose').addEventListener('click', () => { H('provView').hidden = true; });
  H('provView').addEventListener('click', (e) => { if (e.target === H('provView')) H('provView').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') H('provView').hidden = true; });
  // Failover switch (session 5): saved, on by default.
  const fo = H('failover');
  fo.checked = (await T.failoverState()).on;
  fo.addEventListener('change', () => T.setFailover(fo.checked));
  // Flow generation cards: off by default (Flow is free for the user); saved.
  const fa = H('flowAsk');
  fa.checked = !!(await T.settings()).flowAskCredits;
  fa.addEventListener('change', () => T.setFlowAsk(fa.checked));
  // Connected apps without a card (12-22): three switches, off by default; saved.
  const apps = (await T.settings()).appAllow || {};
  for (const [id, kind] of [['appChange', 'change'], ['appSend', 'send'], ['appDownload', 'download']]) {
    H(id).checked = apps[kind] === true;
    H(id).addEventListener('change', () => T.setAppAllow(kind, H(id).checked));
  }
  // Claude Pro panel switch (session 3): saved; Ensemble restarts to apply it.
  const pro = H('proPanel');
  pro.checked = cfgs.some((c) => c.id === 'pro');
  if (['tandem', 'prosplit', 'trio'].includes(tm.value)) { pro.disabled = true; pro.parentElement.title = 'This team mode needs the Pro panel. Pick another team mode to remove it.'; }
  pro.addEventListener('change', async () => {
    const on = pro.checked;
    if (!confirm(`${on ? 'Add' : 'Remove'} the Claude Pro panel? Ensemble restarts now (chats are saved in History; use Continue there to pick them up).`)) { pro.checked = !on; return; }
    const r = await T.setProPanel(on);
    if (!r.ok) { pro.checked = !on; alert(r.error); }
  });
  // Google Flow window (session 2)
  flowUI(await T.flowStatus());
  H('flowBtn').addEventListener('click', async () => {
    H('flowBtn').disabled = true;
    const s = await T.flowOpen();
    H('flowBtn').disabled = false;
    flowUI(s);
    if (s.error) alert('Flow window: ' + s.error);
  });
  H('flowSignIn').addEventListener('click', async () => {
    H('flowSignIn').disabled = true; H('flowSignIn').textContent = 'Signing in… close that Chrome window when done';
    const s = await T.flowSignIn();
    H('flowSignIn').disabled = false; H('flowSignIn').textContent = 'Flow sign-in';
    flowUI(s);
    if (s.error) alert('Flow sign-in: ' + s.error);
  });
  // saved history (session 4)
  H('historyBtn').addEventListener('click', openHistory);
  H('histClose').addEventListener('click', closeHistory);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !H('historyView').hidden) closeHistory(); });
  H('histSearch').addEventListener('input', () => { clearTimeout(histSearchT); histSearchT = setTimeout(refreshHistoryList, 250); });
  H('histFolder').addEventListener('click', () => T.historyFolder());
  H('histExport').addEventListener('click', async () => {
    if (!histSel) return;
    const r = await T.historyExport(histSel);
    const m = H('histMsg');
    if (r.ok) { m.innerHTML = `Saved: <button class="linkbtn" id="histReveal">${esc(r.path)}</button>`; H('histReveal').onclick = () => T.reveal(r.path); }
    else m.textContent = r.canceled ? '' : 'Export failed.';
  });
  H('histContinue').addEventListener('click', async () => {
    if (!histSel) return;
    const r = await T.historyContinue(histSel);
    if (!r.ok) { H('histMsg').textContent = r.error; return; }
    histCurrent = r.session.id;
    setRoles(r.panels);
    replayIntoPanels(r.session, r.resumed);
    closeHistory();
  });
  H('histNew').addEventListener('click', async () => {
    const r = await T.historyNew();
    if (!r.ok) { H('histMsg').textContent = r.error; return; }
    histCurrent = r.id; histSel = null;
    for (const p of Object.values(panels)) { p.log.innerHTML = ''; p.tools.clear(); p.live = null; add(p, 'divider', 'New session started. The previous one is saved in History.'); }
    closeHistory();
  });

  document.getElementById('pause').addEventListener('click', () => (relayPaused ? T.relayResume() : T.relayPause()));
  document.getElementById('resume').addEventListener('click', () => T.relayResume());
  document.getElementById('redirectForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const inp = document.getElementById('redirectNote');
    const note = inp.value.trim();
    if (!note) return;
    inp.value = '';
    T.relayRedirect(note);
  });
})();

// Settings menu (12-16 look): the switches live in ⚙ Settings. The button shows how many are on that skip a card
// or a limit (Auto-approve, No turn limit), so they are never on unseen. A click outside closes the menu.
(() => {
  const menu = document.getElementById('settingsMenu'), on = document.getElementById('settingsOn');
  if (!menu) return;
  const risky = ['autoApprove', 'noLimit', 'appChange', 'appSend', 'appDownload'];
  const show = () => {
    const n = risky.filter((id) => document.getElementById(id)?.checked);
    on.textContent = n.length ? String(n.length) : '';
    on.title = n.length ? 'On: ' + n.map((id) => document.getElementById(id).parentElement.textContent.trim()).join(', ') : '';
  };
  setInterval(show, 1000); show(); // also catches switches set by Ensemble itself
  menu.addEventListener('change', show);
  document.addEventListener('click', (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.open = false; });
})();

// More menu (12-22): the rarely used buttons. A pick or a click outside closes it.
(() => {
  const menu = document.getElementById('moreMenu');
  menu.querySelector('.smenu').addEventListener('click', () => { menu.open = false; });
  document.addEventListener('click', (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') menu.open = false; });
})();

// Colour (12-16, new looks 12-22): Settings > Colour. look.js (loaded in the page head) sets it before the first paint.
(() => {
  const sel = document.getElementById('themeSel');
  if (!sel) return;
  sel.value = window.look.now();
  sel.addEventListener('change', () => window.look.set(sel.value));
})();

// ---------- Sessions sidebar (12-16; layout idea from T3 Code, MIT: patterns only, no code copied) ----------
// Saved sessions, newest first, each with a status chip. The session you are in shows its live state: Approval or
// Question (a card waits), Running (a panel is busy), Paused (relay), else Done. Past sessions open read-only in History.
let sbT = 0, sbRows = [];
function sbSoon() { clearTimeout(sbT); sbT = setTimeout(() => sbRefresh(), 600); }
function curStatus() {
  const waiting = [...document.querySelectorAll('#panels .msg.approval, #panels .msg.question')].filter((d) => d.querySelector('.row .btn-ok'));
  if (waiting.some((d) => d.classList.contains('approval'))) return ['approval', 'Approval'];
  if (waiting.length) return ['question', 'Question'];
  if (document.querySelector('#panels > .panel.working')) return ['running', 'Running'];
  if (relayPaused) return ['paused', 'Paused'];
  return ['done', 'Done'];
}
const agoTxt = (t) => { const s = (Date.now() - (t || Date.now())) / 1000; return s < 60 ? 'now' : s < 3600 ? Math.round(s / 60) + ' min' : s < 86400 ? Math.round(s / 3600) + ' h' : Math.round(s / 86400) + ' d'; };
async function sbRefresh() {
  if (!H('sbList')) return;
  const q = H('sbSearch').value.trim();
  if (q) sbRows = await T.historySearch(q);
  else { const r = await T.historyList(); histCurrent = r.current; sbRows = r.list; if (!sbRows.some((m) => m.id === r.current)) sbRows = [{ id: r.current, title: 'This session', updated: Date.now() }, ...sbRows]; }
  sbDraw();
}
function sbDraw() {
  const box = H('sbList');
  box.innerHTML = sbRows.map((m) => {
    const now = m.id === histCurrent, [k, t] = now ? curStatus() : ['done', 'Done'];
    return `<button class="sbrow${now ? ' now' : ''}" data-id="${esc(m.id)}" title="${esc(m.title || 'Untitled')}"><span class="sbt">${esc(m.title || 'Untitled')}</span><span class="sbm"><span class="sbago">${agoTxt(m.updated || m.started)}</span><span class="schip ${k}">${t}</span></span></button>`;
  }).join('') || '<div class="muted sbempty">Nothing found.</div>';
  box.querySelectorAll('.sbrow').forEach((b) => { b.onclick = async () => { if (b.dataset.id === histCurrent) { closeHistory(); return; } await openHistory(); await showSession(b.dataset.id); }; });
}
function sbApply() {
  const s = localStorage.getItem('ensemble.sidebar'), open = s ? s === '1' : innerWidth >= 1200; // hidden by default under 1200 px
  document.body.classList.toggle('sb-open', open);
  H('sideToggle')?.classList.toggle('on', open);
}
(() => {
  if (!H('sidebar')) return;
  sbApply();
  window.addEventListener('resize', sbApply);
  H('sideToggle').addEventListener('click', () => { localStorage.setItem('ensemble.sidebar', document.body.classList.contains('sb-open') ? '0' : '1'); sbApply(); });
  let qT = 0;
  H('sbSearch').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(sbRefresh, 250); });
  H('sbNew').addEventListener('click', () => { H('histNew').click(); sbSoon(); });
  H('sbSettings').addEventListener('click', (e) => { e.stopPropagation(); H('settingsMenu').open = true; });
  H('sbUsage').addEventListener('click', () => H('usageLogBtn').click());
  H('sbHistory').addEventListener('click', () => openHistory());
  H('sbExport').addEventListener('click', async () => {
    const r = await T.historyExport(histCurrent);
    H('sbMsg').innerHTML = r.ok ? `Saved: <button class="linkbtn" id="sbReveal">${esc(fileName(r.path))}</button>` : r.canceled ? '' : 'Export failed.';
    if (r.ok) H('sbReveal').onclick = () => T.reveal(r.path);
  });
  setInterval(() => { const c = document.querySelector('#sbList .sbrow.now .schip'); if (c) { const [k, t] = curStatus(); if (c.textContent !== t) { c.className = 'schip ' + k; c.textContent = t; } } }, 700);
  setInterval(() => { if (!H('sbSearch').value.trim()) sbRefresh(); }, 20000);
  setTimeout(sbRefresh, 300);
})();

// ---------- Right-side area (12-16): a read-only file viewer, today's attachments ----------
let sideTab = localStorage.getItem('ensemble.sideTab') === 'att' ? 'att' : 'files';
function sideShow(open, tab) {
  const side = H('side');
  if (tab) { sideTab = tab; localStorage.setItem('ensemble.sideTab', tab); }
  side.hidden = !open;
  if (open) {
    side.style.width = Math.min(+localStorage.getItem('ensemble.sideW') || 460, Math.round(innerWidth * 0.7)) + 'px';
    side.querySelectorAll('.stab').forEach((b) => b.classList.toggle('on', b.dataset.tab === sideTab));
    side.querySelectorAll('.spane').forEach((p) => { p.hidden = p.dataset.pane !== sideTab; });
    if (sideTab === 'att') attRefresh();
  }
  H('webBtn').classList.toggle('on', open);
  localStorage.setItem('ensemble.web', open ? '1' : '');
}
async function openFile(p) {
  sideShow(true, 'files');
  H('fvPath').textContent = p; H('fvReveal').hidden = true;
  H('fvBody').innerHTML = '<div class="muted">Loading…</div>';
  const r = await T.fileView(p);
  if (!r.ok) { H('fvBody').innerHTML = `<div class="fverr">✕ ${esc(r.error)}</div>`; return r; }
  H('fvPath').textContent = r.path; H('fvReveal').hidden = false; H('fvReveal').onclick = () => T.reveal(r.path);
  H('fvBody').innerHTML = r.kind === 'image' ? `<img src="${r.src}" alt="">`
    : r.kind === 'text' ? `<pre>${esc(r.text)}</pre>${r.cut ? '<div class="muted">Only the first 400 KB are shown.</div>' : ''}`
      : r.kind === 'folder' ? `<ul class="fvdir">${r.list.map((n) => `<li><code>${esc(r.path.replace(/\\$/, '') + '\\' + n)}</code></li>`).join('')}</ul>`
        : `<div class="muted">This kind of file cannot be shown here (${fmtSize(r.size || 0)}). The folder button shows it in Explorer.</div>`;
  return r;
}
window.__openFile = openFile;
async function attRefresh() {
  const l = await T.attachList();
  H('attList').innerHTML = l.length ? l.map((f) => `<button class="att-chip ok" data-path="${esc(f.path)}" title="${esc(f.path)}"><i>${fileIcon(f.kind)}</i><span class="an">${esc(f.name)}</span><span class="as">${fmtSize(f.size)}</span></button>`).join('')
    : '<div class="muted">No files attached today.</div>';
  H('attList').querySelectorAll('[data-path]').forEach((b) => { b.onclick = () => openFile(b.dataset.path); });
}
(() => {
  const side = H('side');
  if (!side) return;
  H('webBtn').addEventListener('click', () => sideShow(side.hidden));
  H('sideClose').addEventListener('click', () => sideShow(false));
  side.querySelectorAll('.stab').forEach((b) => { b.onclick = () => sideShow(true, b.dataset.tab); });
  H('attRefresh').onclick = attRefresh;
  // resize by dragging the left edge; the width is remembered
  const grip = side.querySelector('.sresize');
  grip.addEventListener('pointerdown', (e) => {
    try { grip.setPointerCapture(e.pointerId); } catch {} document.body.classList.add('resizing');
    const x0 = e.clientX, w0 = side.offsetWidth;
    const move = (ev) => { side.style.width = Math.round(Math.max(320, Math.min(innerWidth * 0.7, w0 + x0 - ev.clientX))) + 'px'; };
    const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); document.body.classList.remove('resizing'); localStorage.setItem('ensemble.sideW', parseInt(side.style.width, 10)); };
    grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up);
  });
  if (localStorage.getItem('ensemble.web')) sideShow(true);
  // a file path in a chat (C:\…) or an attachment chip opens in the Files tab
  const PATH_RE = /^[A-Za-z]:\\[^<>"|?*\r\n]+$/;
  document.addEventListener('click', (e) => {
    const c = e.target.closest('#panels code, #histLog code, #fvBody code, .att-sent .att-chip');
    if (!c) return;
    const p = (c.classList.contains('att-chip') ? c.title : c.textContent).trim();
    if (PATH_RE.test(p)) { e.preventDefault(); if (!H('historyView').hidden && !c.closest('#fvBody')) closeHistory(); openFile(p); }
  });
})();

// --- 🧪 Tune (12-17): saved tasks, round progress, the result table with the diff, versions + Roll back ---
(() => {
  const view = H('tuneView');
  let last = null;
  const pctTxt = (c) => (c ? `${c.pct ? c.pct.toFixed(1) + ' %' : '0 %'} · ${(c.tokens || 0).toLocaleString('en-US')} tok` : '–');
  const STEPS = ['propose', 'probe 1/3', 'probe 2/3', 'probe 3/3', 'judge', 'result'];
  function draw(s) {
    last = s || last; if (!last) return;
    const st = last;
    const running = !['idle', 'result', 'done', 'stopped', 'failed', 'needs-user'].includes(st.phase);
    H('tuneStop').hidden = !running || st.phase === 'budget';
    H('tuneBtn').classList.toggle('on', running);
    H('tuneWarn').hidden = !st.problem; H('tuneWarn').textContent = st.problem || '';
    H('tuneTasks').innerHTML = (st.tasks || []).map((t) => t.error
      ? `<div class="ttask bad"><b>${esc(t.id)}</b> <span class="muted">${esc(t.error)}</span></div>`
      : `<div class="ttask"><div><b>${esc(t.title || t.id)}</b><div class="muted">${esc(t.workMode)} · team ${esc(t.teamMode)}${t.product ? ' · ' + esc(t.product) : ''} · done when: ${esc([].concat(t.doneCheck.files || []).join(', ') || t.doneCheck.reply)}</div></div>
         <button class="btn-ghost" data-start="${esc(t.id)}" ${running ? 'disabled' : ''}>Start round…</button></div>`).join('') || '<p class="muted">No tasks yet.</p>';
    const pg = H('tuneProgress');
    pg.hidden = st.phase === 'idle';
    const at = STEPS.indexOf(st.step);
    pg.innerHTML = st.phase === 'budget' ? '<span class="tstep now">Waiting for your OK on the budget card…</span>'
      : STEPS.map((x, i) => `<span class="tstep ${at > i || ['result', 'done'].includes(st.phase) ? 'done' : at === i ? 'now' : ''}">${x}</span>`).join('<span class="muted">→</span>')
        + (st.message ? `<div class="tmsg ${st.phase}">${esc(st.message)}</div>` : '');
    const arms = st.arms || [];
    H('tuneResult').innerHTML = arms.length ? `<table class="ttable"><tr><th>run</th><th>blind id</th><th>score</th><th>done</th><th>cost (% of 5 h · tokens)</th><th>steps</th><th>turns</th><th>refusals</th><th>time</th></tr>
      ${arms.map((a, i) => `<tr class="${st.winner === i && ['result', 'done'].includes(st.phase) ? 'win' : ''}"><td>${esc(a.name)}${a.reason ? `<div class="muted">${esc(a.reason)}</div>` : ''}</td><td>${esc(a.id || '–')}</td><td>${a.score ?? '–'}</td><td>${a.done == null ? '–' : a.done ? '✓' : '✕'}</td><td>${pctTxt(a.cost)}</td><td>${a.steps ?? '–'}</td><td>${a.turns ?? '–'}</td><td>${a.refusals ?? '–'}</td><td>${a.ms != null ? Math.round(a.ms / 1000) + ' s' : '–'}</td></tr>`).join('')}</table>
      ${st.diff ? `<details open class="tdiff"><summary>The change</summary><pre>${esc(st.diff)}</pre></details>` : ''}
      ${st.harness?.pending ? '<p class="muted">The Approve card is in the lead panel (and on the phone).</p>' : ''}` : '';
    const h = st.harness || { versions: [] };
    H('tuneVersions').innerHTML = h.versions.slice().reverse().map((v) => `<div class="tver ${v.v === h.active ? 'cur' : ''}"><b>v${v.v}</b> <span class="muted">${new Date(v.at).toLocaleString()}</span> ${esc(v.note || '')}
      ${v.v === h.active ? '<span class="schip done">in use</span>' : `<button class="btn-ghost" data-roll="${v.v}" ${running ? 'disabled' : ''}>Roll back to v${v.v}</button>`}
      ${v.diff ? `<details><summary class="muted">diff</summary><pre>${esc(v.diff)}</pre></details>` : ''}</div>`).join('');
  }
  window.__tuneUI = draw;
  H('tuneBtn').addEventListener('click', async () => { view.hidden = false; draw(await T.tuneState()); });
  H('tuneClose').addEventListener('click', () => { view.hidden = true; });
  H('tuneStop').addEventListener('click', () => T.tuneStop());
  view.addEventListener('click', async (e) => {
    const s = e.target.closest('[data-start]'), r = e.target.closest('[data-roll]');
    if (s) { const res = await T.tuneStart(s.dataset.start); if (!res.ok) draw({ ...last, phase: last.phase === 'budget' ? 'idle' : last.phase, message: res.error }); }
    if (r) { const res = await T.tuneRollback(+r.dataset.roll); if (!res.ok) draw({ ...last, message: res.error }); }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !view.hidden) view.hidden = true; });
})();
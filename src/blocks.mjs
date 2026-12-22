// The team map: a lead plus any number of blocks. A block = one AI: an account + a model + what it is good
// at. The same account can sit in many blocks (they share its limit). Pure logic, no Electron: node test/blocks.test.mjs
export const VENDORS = {
  claude: { name: 'Claude', how: 'login', lead: true, many: true, models: [['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']] },
  gemini: { name: 'Gemini', how: 'login', lead: true, many: false, models: [['', 'Gemini (auto)']] },
  free: { name: 'Free AI', how: 'providers', lead: true, many: false, models: [['', 'First free provider']] },
  api: { name: 'API key', how: 'key', lead: true, many: true, models: [] },
  codex: { name: 'Codex', how: 'cli', lead: false, many: true, models: [['', 'Codex default']] }, // no team tools: it answers the lead only
};
// Any service that speaks the OpenAI chat format works with "Other".
export const API_PRESETS = {
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: '' },
  xai: { name: 'Grok (xAI)', baseUrl: 'https://api.x.ai/v1', model: '' },
  meta: { name: 'Muse (Meta)', baseUrl: 'https://api.meta.ai/v1', model: 'muse-spark-1.1' },
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: '' },
  other: { name: 'Other', baseUrl: '', model: '' },
};
export const EARLY = 90;
const txt = (s, n) => String(s ?? '').replace(/[\x00-\x1f]+/g, ' ').trim().slice(0, n);
const num = (v, d) => (Number.isFinite(+v) ? Math.max(0, Math.min(20000, Math.round(+v))) : d);

export function defaultTeam() {
  return { accounts: [{ id: 'max', vendor: 'claude', label: 'Claude' }, { id: 'pro', vendor: 'claude', label: 'Claude 2' }, { id: 'gemini', vendor: 'gemini', label: 'Gemini' }, { id: 'free', vendor: 'free', label: 'Free AI' }],
    blocks: [{ id: 'max', account: 'max', model: 'opus', label: '', job: 'Planning, writing and checking', next: '', x: 24, y: 130 },
      { id: 'pro', account: 'pro', model: 'sonnet', label: '', job: 'Second opinion and careful work', next: '', x: 310, y: 60 },
      { id: 'gemini', account: 'gemini', model: '', label: '', job: 'Research and bulk work', next: '', x: 310, y: 200 }],
    lead: 'max', backup: 'pro', seq: 1, max: 4 };
}
/** Saved settings can be old or edited by hand: keep what is sound, always exactly one lead that can lead. */
export function cleanTeam(t) {
  const d = defaultTeam();
  if (!t || !Array.isArray(t.blocks) || !Array.isArray(t.accounts)) return d;
  const seen = new Set();
  const accounts = [...t.accounts, ...d.accounts.filter((a) => !t.accounts.some((x) => x?.id === a.id))]
    .filter((a) => a && VENDORS[a.vendor] && /^[a-z][a-z0-9-]{0,30}$/.test(a.id) && !seen.has(a.id) && seen.add(a.id)).map((a) => ({ id: a.id, vendor: a.vendor, label: txt(a.label, 40) || VENDORS[a.vendor].name, ...(a.baseUrl ? { baseUrl: String(a.baseUrl), model: txt(a.model, 120) } : {}) }));
  const ids = new Set();
  const blocks = t.blocks.filter((b) => b && /^[a-z][a-z0-9]{0,20}$/.test(b.id) && !['lead', 'user'].includes(b.id) && accounts.some((a) => a.id === b.account) && !ids.has(b.id) && ids.add(b.id))
    .map((b) => ({ id: b.id, account: b.account, model: txt(b.model, 120), label: txt(b.label, 40), job: txt(b.job, 200), next: txt(b.next, 30), x: num(b.x, 24), y: num(b.y, 24) }));
  const out = { accounts, blocks, lead: t.lead, backup: t.backup || '', seq: Math.max(+t.seq || 1, ...blocks.map((b) => +(/^b(\d+)$/.exec(b.id)?.[1] || 0) + 1)), max: Math.max(1, Math.min(12, +t.max || 4)) };
  const can = blocks.filter((b) => canLead(out, b.id));
  if (!can.length) return d;
  if (!can.some((b) => b.id === out.lead)) out.lead = can[0].id;
  fixLinks(out);
  return out;
}
const fixLinks = (t) => {
  const has = (id) => t.blocks.some((b) => b.id === id);
  for (const b of t.blocks) if (b.next && (!has(b.next) || b.next === b.id)) b.next = '';
  if (!has(t.backup) || t.backup === t.lead || !canLead(t, t.backup)) t.backup = '';
};
export const accountOfBlock = (t, id) => t.accounts.find((a) => a.id === t.blocks.find((b) => b.id === id)?.account);
export const canLead = (t, id) => !!VENDORS[accountOfBlock(t, id)?.vendor]?.lead;

/** 'claude-opus-5-6' -> 'Opus 5.6' */
export const niceModel = (m) => String(m || '').replace(/^claude-/, '').replace(/\[.*$/, '').replace(/-(\d+)-(\d{1,2})(-.*)?$/, ' $1.$2').replace(/^\w/, (c) => c.toUpperCase());
const nice = (v, m, a) => (v === 'claude' ? niceModel(m) || 'Claude' : v === 'api' ? m || a.model || a.label : a.label);
/** The name shown and used between the AIs: your own name, else the model; doubles get a number. */
export function blockNames(t, titles = {}) {
  const out = {}, used = {};
  for (const b of t.blocks) {
    const a = accountOfBlock(t, b.id), base = b.label || titles[b.model] || nice(a.vendor, b.model, a);
    const n = (used[base.toLowerCase()] = (used[base.toLowerCase()] || 0) + 1);
    out[b.id] = n > 1 ? `${base} (${n})` : base;
  }
  return out;
}
/** First free place in the helper columns, top to bottom. */
export function freeSpot(t) {
  for (let i = 0; i < 400; i++) { const x = 310 + 260 * Math.floor(i / 5), y = 60 + 140 * (i % 5); if (!t.blocks.some((b) => Math.abs(b.x - x) < 215 && Math.abs(b.y - y) < 105)) return { x, y }; }
  return { x: 24, y: 24 };
}
export function addBlock(t, o = {}) {
  if (!t.accounts.some((a) => a.id === o.account)) return { ok: false, error: 'Pick an account first.' };
  const spot = o.x == null ? freeSpot(t) : { x: num(o.x, 24), y: num(o.y, 24) };
  const b = { id: `b${t.seq++}`, account: o.account, model: txt(o.model, 120), label: txt(o.label, 40), job: txt(o.job, 200), next: txt(o.next, 30), ...spot };
  t.blocks.push(b); fixLinks(t);
  return { ok: true, block: b };
}
/** Returns rebuild: true when it is a different AI now (other account). */
export function updateBlock(t, id, c = {}) {
  const b = t.blocks.find((x) => x.id === id);
  if (!b) return { ok: false, error: 'This block is gone.' };
  const was = { ...b };
  if (c.account !== undefined) {
    const a = t.accounts.find((x) => x.id === c.account);
    if (!a) return { ok: false, error: 'Pick an account first.' };
    if (id === t.lead && !VENDORS[a.vendor].lead) return { ok: false, error: `${VENDORS[a.vendor].name} cannot be the lead: it has no way to give work to the others.` };
    b.account = a.id;
  }
  for (const [k, n] of [['model', 120], ['label', 40], ['job', 200], ['next', 30]]) if (c[k] !== undefined) b[k] = txt(c[k], n);
  if (c.x !== undefined) b.x = num(c.x, b.x);
  if (c.y !== undefined) b.y = num(c.y, b.y);
  fixLinks(t);
  return { ok: true, block: b, rebuild: was.account !== b.account, model: was.model !== b.model, words: was.job !== b.job || was.label !== b.label };
}
/** Any block can go, the lead too: then the backup lead (or the first that can lead) takes its place. */
export function removeBlock(t, id) {
  if (!t.blocks.some((b) => b.id === id)) return { ok: false, error: 'This block is gone.' };
  let lead = t.lead;
  if (id === t.lead) {
    lead = t.backup || t.blocks.find((b) => b.id !== id && canLead(t, b.id))?.id;
    if (!lead) return { ok: false, error: 'This is the only AI that can lead. Add another one first, or change this one.' };
  }
  const gone = t.blocks.find((b) => b.id === id);
  t.blocks = t.blocks.filter((b) => b.id !== id);
  const newLead = lead !== t.lead ? lead : '';
  if (newLead) Object.assign(t.blocks.find((b) => b.id === lead), { x: gone.x, y: gone.y }); // it sits where the lead sat
  t.lead = lead; fixLinks(t);
  return { ok: true, newLead };
}
export function setLead(t, id) {
  if (!canLead(t, id)) return { ok: false, error: 'This AI cannot lead: it has no way to give work to the others.' };
  const old = t.lead; t.lead = id;
  const a = t.blocks.find((b) => b.id === old), b = t.blocks.find((x) => x.id === id);
  if (a !== b) [a.x, a.y, b.x, b.y] = [b.x, b.y, a.x, a.y]; // the lead keeps its place on the map
  if (t.backup === id) t.backup = old; // the two change places
  fixLinks(t);
  return { ok: true, old };
}
export function setBackup(t, id) {
  if (id && (!canLead(t, id) || id === t.lead)) return { ok: false, error: 'This AI cannot be the backup lead.' };
  t.backup = id || ''; return { ok: true };
}
export function addAccount(t, o = {}) {
  const v = VENDORS[o.vendor];
  if (!v) return { ok: false, error: 'Pick a company first.' };
  if (!v.many && t.accounts.some((a) => a.vendor === o.vendor)) return { ok: false, error: `Only one ${v.name} account can be connected: its program keeps one login on this PC.` };
  let extra = {};
  if (o.vendor === 'api') {
    const p = API_PRESETS[o.preset] || API_PRESETS.other;
    let u; try { u = new URL(String(o.baseUrl || p.baseUrl)); } catch { return { ok: false, error: 'Fill in the web address of the service.' }; }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.username || (u.protocol !== 'https:' && !(local && u.protocol === 'http:'))) return { ok: false, error: 'The address must start with https:// (http only for this PC).' };
    if (!txt(o.model || p.model, 120)) return { ok: false, error: 'Fill in the model name, as the service writes it.' };
    if (!local && !String(o.key || '').trim()) return { ok: false, error: 'Paste your API key.' };
    extra = { baseUrl: u.href.replace(/\/+$/, ''), model: txt(o.model || p.model, 120) };
  }
  let n = 2; while (t.accounts.some((a) => a.id === `${o.vendor}-${n}`)) n++;
  const same = t.accounts.filter((a) => a.vendor === o.vendor).length;
  const a = { id: `${o.vendor}-${n}`, vendor: o.vendor, label: txt(o.label, 40) || `${o.vendor === 'api' ? (API_PRESETS[o.preset] || API_PRESETS.other).name : v.name}${same ? ` ${same + 1}` : ''}`, ...extra };
  t.accounts.push(a);
  return { ok: true, account: a };
}
export function removeAccount(t, id) {
  if (defaultTeam().accounts.some((a) => a.id === id)) return { ok: false, error: 'This one is built in. Leave it unused if you do not need it.' };
  if (t.blocks.some((b) => b.account === id)) return { ok: false, error: 'A block still uses this account. Change or delete that block first.' };
  t.accounts = t.accounts.filter((a) => a.id !== id);
  return { ok: true };
}
/** The lead's plan for the map: known blocks only, no circles. */
export function cleanPlan(steps, find) {
  const out = [];
  for (const s of (Array.isArray(steps) ? steps : []).slice(0, 60)) { const id = find(s?.block); if (id && !out.some((x) => x.block === id)) out.push({ block: id, job: txt(s.job, 120), after: (Array.isArray(s.after) ? s.after : []).map(find).filter((x) => x && x !== id) }); }
  const reach = (from, to, seen = new Set()) => from === to || (!seen.has(from) && !!seen.add(from) && (out.find((s) => s.block === from)?.after || []).some((x) => reach(x, to, seen)));
  for (const s of out) s.after = [...new Set(s.after)].filter((a) => { const rest = s.after; s.after = rest.filter((x) => x !== a); const bad = reach(a, s.block); s.after = rest; return !bad; });
  return out;
}
/** Is an allowance nearly used up? Returns when it is back, or 0. */
export function nearlyOut(usage, now = Date.now()) {
  const w = (usage?.windows || []).filter((x) => x.used >= EARLY && !(x.resets && +new Date(x.resets) <= now)); // a window that has reset since is free again
  if (!w.length) return 0;
  return Math.max(...w.map((x) => +new Date(x.resets || 0) || 0), now + 60000);
}

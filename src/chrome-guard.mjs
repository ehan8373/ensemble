// Claude in Chrome without a card for every click ("Chrome clicks and typing" run freely; sending, posting,
// buying and deleting still ask).
// A click names its target only by reference (ref_12) or by coordinates. The REAL label of a reference is known from the
// page listing the panel read before (read_page / find results), so:
//   - a click by reference on a known, harmless element runs; a risky or unnamed one asks
//   - a click by coordinates asks: Ensemble cannot know what is under it
//   - typing into a text field that was just clicked runs; a line break (= Enter, may send), a password / card field asks
//   - Enter runs only in a search field
// Not sure = ask. Pure Node: node test/chrome-guard.test.mjs
const P = 'mcp__claude-in-chrome__';
const FREE = new Set(['tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp', 'navigate', 'read_page', 'get_page_text',
  'find', 'javascript_tool', 'read_console_messages', 'read_network_requests', 'list_connected_browsers', 'resize_window']);
const LOOK = new Set(['screenshot', 'scroll', 'zoom', 'wait', 'scroll_to', 'hover']);
const CLICKS = new Set(['left_click', 'right_click', 'double_click', 'triple_click']);
const TEXT_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'textarea', 'spinbutton']);
const PLAIN_ROLES = new Set(['button', 'tab', 'menuitem', 'option', 'checkbox', 'radio', 'treeitem', 'gridcell', 'row', 'listitem', 'heading', 'generic', 'image', 'img', 'label', 'link', 'summary']);

const w = (list) => new RegExp(`(?<![a-z])(${list})(?![a-z])`, 'i');
// Sends, posts, reacts, buys, deletes, signs in/out, grants access, or confirms something we cannot see.
const RISKY = w(['send', 'post', 'publish', 'tweet', 'repost', 'retweet', 'reply', 'comment', 'share', 'message', 'like', 'unlike', 'love', 'react', 'follow', 'unfollow', 'subscribe', 'unsubscribe', 'invite', 'forward', 'call',
  'buy', 'order', 'pay', 'payment', 'purchase', 'checkout', 'check out', 'donate', 'tip', 'bid', 'book', 'reserve', 'transfer', 'withdraw', 'deposit', 'upgrade', 'renew', 'start (?:free )?trial',
  'delete', 'remove', 'erase', 'trash', 'bin', 'discard', 'clear', 'archive', 'reset', 'block', 'report', 'leave', 'deactivate', 'close account', 'cancel',
  'log ?in', 'log ?out', 'sign ?in', 'sign ?out', 'sign ?up', 'register', 'create account', 'join', 'connect', 'disconnect', 'install', 'upload', 'import',
  'allow', 'accept', 'agree', 'authori[sz]e', 'grant', 'enable', 'disable', 'submit', 'confirm', 'approve', 'save', 'apply', 'update', 'schedule', 'launch', 'generate', 'ok', 'okay', 'yes', 'done', 'finish', 'continue', 'proceed'].join('|'));
// A link only opens a page (navigate runs freely too), unless its address itself does something.
const RISKY_HREF = /log-?_?out|sign-?_?out|delete|remove|unsubscribe|unfollow|checkout|\bbuy\b|purchase|confirm|^\s*(javascript|mailto|tel|sms|data|blob):|^#/i;
const SENSITIVE = /password|passcode|passphrase|type="password"|\bcard\b|cvv|cvc|expir|security code|one.?time|\botp\b|verification|\bpin\b|\bssn\b|social security|passport|iban|routing|account number|sort code|api.?key|secret|token|seed phrase|recovery/i;
const SEARCH = /type="search"|(?<![a-z])(search|find|filter)(?![a-z])/i;
const SAFE_KEYS = /^(escape|esc|arrow(up|down|left|right)|up|down|left|right|pageup|pagedown|page_up|page_down|home|end)$/i;
const FIELD_KEYS = /^(backspace|delete|(ctrl|cmd)\+(a|c|v|x|z)|shift\+(arrow)?(left|right|up|down|home|end))$/i;

/** One element line of a read_page ( button "Save" [ref_3] type="submit" ) or find ( ref_3 button "Save" ) result. */
function parseLine(line, kind) {
  const m = kind === 'find' ? /^\s*(ref_\d+)\s+([\w-]+)(?:\s+"(.*?)")?(?=\s|$)(.*)$/.exec(line) : /^\s*([\w-]+)(?: "(.*)")? \[(ref_\d+)\](.*)$/.exec(line);
  if (!m) return null;
  const [ref, role, label] = kind === 'find' ? [m[1], m[2], m[3]] : [m[3], m[1], m[2]];
  const attrs = kind === 'find' ? '' : m[4];
  return { ref, role: role.toLowerCase(), label: (label || '').trim(), attrs, href: /href="([^"]*)"/.exec(attrs)?.[1] || '' };
}

export class ChromeGuard {
  constructor() { this.tabs = new Map(); }
  tab(id) { const k = String(id ?? ''); if (!this.tabs.has(k)) this.tabs.set(k, { refs: new Map(), focus: null }); return this.tabs.get(k); }

  /** The result of a Chrome tool: remember what each reference is. texts = the result's text blocks. */
  saw(tool, input, texts) {
    if (!tool?.startsWith(P)) return;
    const name = tool.slice(P.length);
    if (name === 'read_page' || name === 'find') return this.learn(input?.tabId, name, texts.join('\n'));
    if (name !== 'browser_batch') return;
    const acts = input?.actions || [];
    const reads = acts.map((a, i) => (a.name === 'read_page' || a.name === 'find' ? i : -1)).filter((i) => i >= 0);
    const tabs = new Set(acts.map((a) => a.input?.tabId).filter((x) => x != null));
    // One tab only, and no page change after the first listing: otherwise the listing may be of another page.
    if (!reads.length || tabs.size !== 1 || acts.some((a, i) => i > reads[0] && a.name === 'navigate')) return;
    for (const t of texts) { // page text and script results are never taken for a listing
      const m = /^\[(read_page|find)\] ?/.exec(t);
      if (m) this.learn([...tabs][0], m[1], t.slice(m[0].length));
    }
  }
  learn(tabId, kind, text) {
    const refs = this.tab(tabId).refs;
    for (const line of String(text).split('\n')) {
      const e = parseLine(line, kind);
      if (!e) continue;
      const old = refs.get(e.ref);
      // Seen twice under different names: keep both, so a risky name always counts.
      if (old) refs.set(e.ref, { ...old, role: old.role, label: [...new Set([old.label, e.label].filter(Boolean))].join(' | '), attrs: old.attrs || e.attrs, href: old.href || e.href });
      else refs.set(e.ref, e);
    }
    if (refs.size > 5000) this.tab(tabId).refs = new Map([...refs].slice(-2500));
  }

  /** May this call run without a card? Remembers the focused field; call it once per tool request. */
  free(tool, input) {
    if (!tool?.startsWith(P)) return false;
    const name = tool.slice(P.length);
    if (name !== 'browser_batch') return this.step(name, input || {});
    let ok = true;
    for (const a of input?.actions || []) if (!this.step(a?.name, a?.input || {})) ok = false; // go through all: keeps the focus right
    return ok;
  }
  step(name, input) {
    const t = this.tab(input.tabId);
    if (name === 'navigate' || name === 'tabs_close_mcp') { t.refs = new Map(); t.focus = null; return name === 'navigate' ? !input.force : true; }
    if (name === 'form_input') {
      const e = t.refs.get(input.ref);
      t.focus = null;
      return !!e && (TEXT_ROLES.has(e.role) || ['checkbox', 'radio', 'select', 'listbox'].includes(e.role)) && !SENSITIVE.test(`${e.label} ${e.attrs}`)
        && (TEXT_ROLES.has(e.role) || !RISKY.test(e.label)) && !/[\r\n]/.test(String(input.value ?? ''));
    }
    if (name !== 'computer') return FREE.has(name);
    const a = input.action;
    if (LOOK.has(a)) return true;
    if (CLICKS.has(a)) {
      const e = input.ref && !input.coordinate ? t.refs.get(input.ref) : null;
      t.focus = null;
      if (!e) return false;
      if (TEXT_ROLES.has(e.role)) { t.focus = e; return true; }
      t.refs.delete(input.ref); // a button can change its meaning after a click (Next -> Share): read the page again first
      if (e.role === 'link' && e.href) return !RISKY_HREF.test(e.href);
      return PLAIN_ROLES.has(e.role) && /[a-z0-9]/i.test(e.label) && !/(?![\x00-\x7F])\p{L}/u.test(e.label) && // not English: the risky-word list cannot judge it
        !RISKY.test(e.label);
    }
    const f = t.focus;
    if (a === 'type') return !!f && !SENSITIVE.test(`${f.label} ${f.attrs}`) && !/[\r\n]/.test(String(input.text ?? ''));
    if (a === 'key') {
      const keys = String(input.text ?? '').trim().split(/\s+/).filter(Boolean);
      if (!keys.length) return false;
      return keys.every((k) => {
        if (/^tab$/i.test(k)) { t.focus = null; return true; }
        if (SAFE_KEYS.test(k)) return true;
        if (!t.focus) return false;
        if (/^(enter|return)$/i.test(k)) return SEARCH.test(`${f.label} ${f.attrs}`) || f.role === 'searchbox';
        return FIELD_KEYS.test(k);
      });
    }
    return false; // drags and anything new
  }
}

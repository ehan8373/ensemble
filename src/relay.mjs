// Relay between the panels (2 in Tandem; N in Ensemble session 3: send_to names the panel, one turn counter for all).
// Pure logic, no Electron: main.mjs wires it to the backends and the window.
//  - deliver(from, text): one panel's send_to_partner call -> the other panel's input
//  - turn counter + cap (default 12): on reaching the cap the message is held and the relay pauses
//  - repeat detector: 3 near-identical relayed messages in a row -> pause
//  - pause / resume / redirect (user note to the lead; held messages dropped)

export function similarity(a, b) {
  const words = (s) => new Set(String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean));
  const A = words(a), B = words(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

export class Relay {
  /**
   * @param {object} o
   * @param {string[]} o.ids              panel ids, exactly two (the partner of one is the other)
   * @param {(id:string, text:string)=>void} o.sendTo   push a message into a panel
   * @param {(ev:object)=>void} o.onEvent  state/notice events for the window
   * @param {number} [o.cap=12]
   * @param {number} [o.repeatThreshold=0.85]
   */
  constructor({ ids, sendTo, onEvent, cap = 12, repeatThreshold = 0.85, lead = null, names = null, perPair = false }) {
    this.perPair = perPair; // team map (12-22): one job sent to three blocks is not a loop, so repeats count per pair
    this.pairs = {};
    this.ids = ids;
    this.lead = lead;    // () => id of the lead (N panels: helpers' default target)
    this.names = names;  // id -> extra names a panel may be called by (label, "Claude Pro", …)
    this.sendTo = sendTo;
    this.onEvent = onEvent;
    this.cap = cap;
    this.limit = cap;
    this.noLimit = false; // user switch (12-15): no turn cap; the repeat detector still pauses loops
    this.repeatThreshold = repeatThreshold;
    this.turn = 0;
    this.paused = false;
    this.pauseReason = '';
    this.held = [];      // messages waiting while paused: { from, to, text }
    this.recent = [];    // last relayed texts for the repeat detector
  }

  partnerOf(id) { return this.ids.find((x) => x !== id); }

  /**
   * Who a message goes to. `to` empty = the default: two panels -> the other one; more -> a helper's
   * messages go to the lead, the lead must name a helper. Returns { to } or { error }.
   */
  target(from, to) {
    const others = this.ids.filter((x) => x !== from);
    const want = String(to ?? '').trim().toLowerCase().replace(/^claude\s+/, '').replace(/\s*\((lead|helper)\)$/, '').replace(/\s+panel$/, '');
    if (!want) {
      if (others.length === 1) return { to: others[0] };
      const lead = this.lead?.();
      if (lead && lead !== from) return { to: lead };
      return { error: `There are ${others.length} other panels (${others.join(', ')}). Say which one: send_to with to = one of ${others.map((x) => `"${x}"`).join(', ')}.` };
    }
    if (want === 'lead' && this.lead?.() && this.lead() !== from) return { to: this.lead() };
    const hit = this.ids.find((x) => x.toLowerCase() === want || (this.names?.(x) || []).some((n) => String(n).toLowerCase() === want));
    if (!hit) return { error: `No panel called "${to}". The others are: ${others.join(', ')}.` };
    if (hit === from) return { error: 'That is you. Send to one of: ' + others.join(', ') + '.' };
    return { to: hit };
  }

  state() {
    return { turn: this.turn, limit: this.limit, noLimit: this.noLimit, cap: this.cap, paused: this.paused, reason: this.pauseReason, held: this.held.length };
  }
  emitState() { this.onEvent({ type: 'relay-state', ...this.state() }); }
  shownLimit() { return this.noLimit ? '∞' : this.limit; }

  /** The user's "No turn limit" switch. Back on: the panels get another cap of turns from here (no instant pause). */
  setNoLimit(on) {
    this.noLimit = !!on;
    if (!this.noLimit) this.limit = Math.max(this.limit, this.turn + this.cap);
    this.emitState();
  }

  /** New task: fresh counter, nothing held. */
  reset() {
    this.turn = 0; this.limit = this.cap; this.paused = false; this.pauseReason = '';
    this.held = []; this.recent = []; this.pairs = {};
    this.emitState();
  }

  /** The user wrote to the lead (team map): another cap of turns from here; a STOP is over. */
  again() {
    if (this.paused && this.pauseReason === 'Stopped') return this.reset();
    this.limit = this.turn + this.cap; this.pairs = {};
    this.emitState();
  }

  /** Continue a saved session: its counter and limit come back, nothing held, not paused. */
  restore({ turn = 0, limit } = {}) {
    this.reset();
    this.turn = Math.max(0, +turn || 0);
    this.limit = +limit || this.cap;
    if (this.turn >= this.limit) this.limit = this.turn + this.cap; // it stopped at the cap: continuing = Continue
    this.emitState();
  }

  pause(reason = 'Paused by you') {
    this.paused = true; this.pauseReason = reason;
    this.onEvent({ type: 'relay-paused', reason });
    this.emitState();
  }

  /** Called by a panel's send_to_partner tool. Returns the text the tool hands back to the model. */
  deliver(from, text, labelOf = (id) => id, toName) {
    const t = this.target(from, toName);
    if (t.error) return `Not sent. ${t.error}`;
    const to = t.to;
    const msg = { from, to, text: String(text) };

    if (this.paused) {
      this.held.push(msg);
      this.emitState();
      return 'The user has paused the relay. Your message is held and will be delivered when they resume. Stop and wait now; do not resend it.';
    }

    if (!this.noLimit && this.turn >= this.limit) {
      this.held.push(msg);
      this.pause(`Turn limit reached (${this.limit}). Continue or stop?`);
      return `The turn limit (${this.limit}) is reached. Your message is held until the user chooses to continue. Stop and wait now.`;
    }

    if (this.perPair) this.recent = (this.pairs[[from, to].sort().join('>')] ||= []);
    this.recent.push(msg.text);
    if (this.recent.length > 3) this.recent.shift();
    if (this.recent.length === 3 &&
        similarity(this.recent[0], this.recent[1]) >= this.repeatThreshold &&
        similarity(this.recent[1], this.recent[2]) >= this.repeatThreshold) {
      this.held.push(msg);
      this.recent = []; this.pairs = {};
      this.pause('The two sides are repeating themselves (3 near-identical messages). Redirect, continue or stop?');
      return 'The relay paused: the conversation is going in circles. The user will step in. Stop and wait now.';
    }

    this.forward(msg, labelOf);
    return `Delivered to ${labelOf(to)} (relay turn ${this.turn}/${this.shownLimit()}). Their answer will arrive as a new message. End your turn now unless you have independent work to do.`;
  }

  forward(msg, labelOf) {
    this.turn++;
    this.onEvent({ type: 'relayed', from: msg.from, to: msg.to, text: msg.text, turn: this.turn, limit: this.shownLimit() });
    const others = this.ids.length > 2 ? ` · reply with send_to, to: "${msg.from}"` : '';
    this.sendTo(msg.to, `[Message from your partner — ${labelOf(msg.from)} panel${others}]\n${msg.text}`);
    this.emitState();
  }

  /** Resume after a pause. If paused by the cap, grant another `cap` turns. */
  resume(labelOf = (id) => id) {
    if (!this.paused) return;
    if (this.turn >= this.limit) this.limit = this.turn + this.cap;
    this.paused = false; this.pauseReason = '';
    this.recent = [];
    const held = this.held.splice(0);
    this.onEvent({ type: 'relay-resumed' });
    for (const m of held) this.forward(m, labelOf);
    this.emitState();
  }

  /** User steers: held messages are dropped, the note goes to the lead, relay runs again. */
  redirect(leadId, note) {
    const dropped = this.held.length;
    this.held = []; this.recent = [];
    if (this.turn >= this.limit) this.limit = this.turn + this.cap;
    this.paused = false; this.pauseReason = '';
    this.onEvent({ type: 'relay-resumed' });
    this.sendTo(leadId, `[User redirect]${dropped ? ` (${dropped} held partner message(s) were discarded)` : ''}\n${note}`);
    this.emitState();
  }

  /** Stop: drop everything held and stay paused. */
  stop() {
    this.held = [];
    this.paused = true; this.pauseReason = 'Stopped';
    this.emitState();
  }
}

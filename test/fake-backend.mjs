// Stand-in for ClaudeBackend used by `--e2e`: no account, no tokens.
// Lead gets a task -> sends a question to the partner; anyone who gets a partner message answers back.
// A task containing "REPEAT" makes both sides send the same text every time (for the repeat detector).
export class FakeBackend {
  static seq = 0;
  constructor(o) { Object.assign(this, o); this.busy = false; this.n = 0; this.repeat = false; }
  authStatus() { return Promise.resolve({ loggedIn: true, email: `${this.id}@test`, authMethod: 'fake' }); }
  openLoginWindow() {}
  // Session 4 usage meter: fixed stand-in numbers (Max 42 % of 5 h, others 97 % so the "nearly used up" colour shows).
  async usage() { if (FakeBackend.testUsage) return FakeBackend.testUsage(this); return { windows: [{ key: '5h', label: '5 h', used: this.id === 'max' ? 42 : 97, resets: '2030-01-01T10:00:00Z' }, { key: 'week', label: 'week', used: 12, resets: '2030-01-05T10:00:00Z' }], at: Date.now() }; }
  start() {}
  stop() { clearTimeout(this.t); this.setBusy(false); }
  restart(appendPrompt) { this.appendPrompt = appendPrompt; this.stop(); }
  async setModel(m) { this.model = m; }
  async interrupt() { this.stop(); }
  // Session 4: a stand-in engine conversation id (like the real init message), so history can resume it.
  canResume(sid) { return /^fake-sess-/.test(sid || ''); }
  ensureSession() {
    if (this.sessionId) return;
    this.sessionId = `fake-sess-${this.id}-${++FakeBackend.seq}`;
    this.emit('init', { model: this.model, sessionId: this.sessionId });
  }
  send(text, images = []) {
    this.ensureSession();
    (this.received ||= []).push(text);
    (this.receivedImages ||= []).push(images);
    this.setBusy(true);
    if (text.includes('REPEAT') || text.includes('same file again')) this.repeat = true;
    // 12-17 Tune tests: a scripted answer (string or { text, tokens, ms }) instead of the ping-pong; null = the usual behaviour.
    const custom = this.reply?.(text, this);
    if (custom != null) {
      const c = typeof custom === 'string' ? { text: custom } : custom;
      clearTimeout(this.t);
      this.t = setTimeout(() => {
        this.emit('assistant', { blocks: [{ type: 'text', text: c.text }] });
        this.setBusy(false);
        this.emit('result', { usage: { input_tokens: c.tokens ?? 1000, output_tokens: 100 }, ms: c.ms ?? 60 });
      }, c.ms ?? 60);
      return;
    }
    // Session 5: "LIMITHIT" = this account runs out of usage mid-turn (like the real engines report it).
    if (text.includes('LIMITHIT') && !text.includes('[Note from Ensemble') && !text.includes('[Handover from Ensemble')) {
      clearTimeout(this.t);
      this.t = setTimeout(() => {
        this.emit('assistant', { blocks: [{ type: 'text', text: "You've hit your usage limit" }] });
        this.setBusy(false);
        this.emit('limit', { reason: "You've hit your usage limit", sure: true, resetsAt: Date.now() + 3600000, pending: [text] });
        this.emit('result', { isError: true, usage: {}, ms: 60 });
      }, 80);
      return;
    }
    const to = /SENDTO:(\w+)/.exec(text)?.[1]; // 3-panel test: the task names who the lead writes to
    clearTimeout(this.t);
    this.t = setTimeout(() => {
      this.n++;
      const out = this.repeat ? 'Please check the same file again' : `${this.id} message ${this.n}`;
      this.emit('assistant', { blocks: [{ type: 'text', text: `(fake ${this.id}) sending: ${out}` }] });
      this.lastReply = this.deliver(out, to);
      this.setBusy(false);
      this.emit('result', { usage: {}, ms: 120 });
    }, 120);
  }
  // Session 3: a scripted tool call that goes through the real policy (canUseTool), like the engine does.
  // `effect` runs only if allowed (stands in for what the tool would do on disk).
  async tool(name, input, effect) {
    this.ensureSession();
    this.setBusy(true);
    const id = `fake-${this.id}-${++FakeBackend.seq}`;
    this.emit('assistant', { blocks: [{ type: 'tool_use', id, name, input }] });
    const r = await this.canUseTool(name, input, { toolUseID: id });
    if (r.behavior === 'allow') { effect?.(); this.emit('tool_result', { id, text: 'done' }); }
    else this.emit('tool_result', { id, text: r.message, isError: true });
    return r;
  }
  endTurn() { this.setBusy(false); this.emit('result', { usage: {}, ms: 50 }); }
  setBusy(b) { if (this.busy !== b) { this.busy = b; this.emit('busy', { busy: b }); } }
  emit(type, data) { this.onEvent({ panel: this.id, type, ...data }); }
}

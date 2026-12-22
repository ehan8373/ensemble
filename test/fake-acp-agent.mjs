// Stand-in for `gemini --acp`: speaks ACP (newline JSON-RPC on stdio) with scripted behaviour per prompt.
//   READ <path>   -> asks the client to read the file (fs/read_text_file) and reports the first line
//   WRITE <path>  -> asks permission (edit diff), then fs/write_text_file
//   SHELL <cmd>   -> asks permission (execute)
//   MCP <message> -> asks permission for the "ensemble" MCP server, then calls its send_to_partner over HTTP
//   WAIT          -> runs until session/cancel
//   anything else -> echoes the prompt text
let seq = 0, buf = '';
const pending = new Map();
let mcp = null, cancel = null;
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const request = (method, params) => new Promise((resolve, reject) => { const id = 'a' + (++seq); pending.set(id, { resolve, reject }); out({ jsonrpc: '2.0', id, method, params }); });
const update = (sessionId, u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
const say = (sid, text) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});

async function handle(m) {
  if (!m.method && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(m.error) : p.resolve(m.result); return; }
  const reply = (result) => out({ jsonrpc: '2.0', id: m.id, result });
  const fail = (message, code = -32000) => out({ jsonrpc: '2.0', id: m.id, error: { code, message } });
  const p = m.params || {};
  switch (m.method) {
    case 'initialize': return reply({ protocolVersion: 1, authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }], agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } }, gotFs: p.clientCapabilities?.fs });
    case 'session/new': mcp = p.mcpServers?.[0]; return reply({ sessionId: 'fake-gem-1', models: { availableModels: [{ modelId: 'gemini-x', name: 'Gemini X' }, { modelId: 'gemini-y', name: 'Gemini Y' }], currentModelId: 'gemini-x' } });
    case 'session/load':
      if (p.sessionId !== 'fake-gem-1') return fail('session not found');
      mcp = p.mcpServers?.[0];
      say(p.sessionId, 'REPLAYED OLD MESSAGE'); // must not show up as a new message
      return reply({ models: { availableModels: [], currentModelId: 'gemini-x' } });
    case 'session/set_model': return reply({});
    case 'authenticate': // like Gemini: shows the Google link, "you sign in", the login is saved in GEMINI_CLI_HOME
      process.stderr.write('Otherwise navigate to:\n\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=x\n');
      if (process.env.FAKE_HOME) {
        const fs = await import('node:fs');
        fs.mkdirSync(process.env.FAKE_HOME + '/.gemini', { recursive: true });
        fs.writeFileSync(process.env.FAKE_HOME + '/.gemini/oauth_creds.json', '{}');
        fs.writeFileSync(process.env.FAKE_HOME + '/.gemini/google_accounts.json', '{"active":"me@gmail.com"}');
      }
      await new Promise((r) => setTimeout(r, 200));
      return reply({});
    case 'session/cancel': cancel?.(); return;
    case 'session/prompt': return reply(await prompt(p));
    default: return m.id != null ? fail('nope', -32601) : undefined;
  }
}

const allowId = (opts, r) => r?.outcome?.optionId && opts.find((o) => o.optionId === r.outcome.optionId)?.kind.startsWith('allow');
const OPTS = [{ optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }];

async function prompt({ sessionId: sid, prompt }) {
  const text = prompt.map((x) => x.text).join('');
  const last = text.split('\n').pop();
  const [cmd, ...rest] = last.split(' ');
  const arg = rest.join(' ');
  const done = (extra = {}) => ({ stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 3 }, ...extra });
  if (cmd === 'READ') {
    update(sid, { sessionUpdate: 'tool_call', toolCallId: 'r1', title: 'ReadFile ' + arg, kind: 'read', status: 'in_progress', locations: [{ path: arg }] });
    try {
      const r = await request('fs/read_text_file', { sessionId: sid, path: arg });
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: r.content } }] });
      say(sid, 'first line: ' + r.content.split('\n')[0]);
    } catch (e) {
      update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: e.message } }] });
      say(sid, 'read failed: ' + e.message);
    }
    return done();
  }
  if (cmd === 'WRITE') {
    const tc = { toolCallId: 'w' + (++seq), title: 'WriteFile ' + arg, kind: 'edit', status: 'pending', content: [{ type: 'diff', path: arg, oldText: null, newText: 'written by fake gemini' }], locations: [{ path: arg }] };
    update(sid, { sessionUpdate: 'tool_call', ...tc });
    const r = await request('session/request_permission', { sessionId: sid, toolCall: tc, options: OPTS });
    if (!allowId(OPTS, r)) { update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: 'failed', content: [] }); say(sid, 'write rejected'); return done(); }
    try { await request('fs/write_text_file', { sessionId: sid, path: arg, content: 'written by fake gemini' }); say(sid, 'write ok'); update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: 'completed', content: [{ type: 'diff', path: arg }] }); }
    catch (e) { say(sid, 'write failed: ' + e.message); }
    return done();
  }
  if (cmd === 'SHELL') {
    const tc = { toolCallId: 's' + (++seq), title: arg, kind: 'execute', status: 'pending' };
    update(sid, { sessionUpdate: 'tool_call', ...tc });
    const r = await request('session/request_permission', { sessionId: sid, toolCall: tc, options: OPTS });
    const ok = allowId(OPTS, r);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ok ? 'ran' : 'canceled by the user' } }] });
    say(sid, ok ? 'shell allowed' : 'shell rejected');
    return done();
  }
  if (cmd === 'MCP') {
    const tc = { toolCallId: 'm' + (++seq), title: 'send_to_partner (ensemble MCP Server)', kind: 'other', status: 'pending', _meta: { 'gemini-cli': { mcp: { server_name: 'ensemble', tool_name: 'send_to_partner' } } } };
    const r = await request('session/request_permission', { sessionId: sid, toolCall: tc, options: OPTS });
    if (!allowId(OPTS, r)) { say(sid, 'mcp rejected'); return done(); }
    const headers = Object.fromEntries((mcp.headers || []).map((h) => [h.name, h.value]));
    const post = (body) => fetch(mcp.url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) });
    await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '1' } } });
    const list = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    const call = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'send_to_partner', arguments: { message: arg } } })).json();
    say(sid, `tools: ${list.result.tools.map((t) => t.name).join(',')} | ${call.result.content[0].text}`);
    return done();
  }
  // Antigravity (agy) shapes, as seen from the real agy 1.5.30: no fs proxy; permission requests carry rawInput.
  if (cmd === 'AGYWRITE' || cmd === 'AGYSHELL' || cmd === 'AGYREAD' || cmd === 'AGYRELAY' || cmd === 'AGYMCP' || cmd === 'AGYSTOP') {
    const id = 'g' + (++seq);
    // AGYMCP: the shape the real agy sent for an MCP tool in the live run (kind execute, title "MCP Tool <name>", no CommandLine).
    // AGYSTOP: a write the real way — on Deny, agy cancels the whole turn and says nothing.
    const tc = cmd === 'AGYMCP' ? { toolCallId: id, kind: 'execute', title: 'MCP Tool ' + arg, status: 'pending', rawInput: {} }
      : cmd === 'AGYSTOP' ? { toolCallId: id, name: 'write_file', kind: 'edit', title: 'File ' + arg, status: 'pending', locations: [{ path: arg }], rawInput: { Content: 'hello', Overwrite: true, Path: arg } }
      : cmd === 'AGYWRITE' ?{ toolCallId: id, name: 'write_file', kind: 'edit', title: 'File ' + arg, status: 'pending', locations: [{ path: arg }], rawInput: { Content: 'hello', Overwrite: true, Path: arg }, content: [{ type: 'diff', path: arg, newText: 'hello' }] }
      : cmd === 'AGYSHELL' ? { toolCallId: id, name: 'run_command', kind: 'execute', title: arg, status: 'pending', rawInput: { CommandLine: arg, WaitMsBeforeAsync: 5000 } }
      : cmd === 'AGYREAD' ? { toolCallId: id, name: 'read_file', kind: 'read', title: 'File ' + arg, status: 'pending', locations: [{ path: arg }], rawInput: { Path: arg } }
      : { toolCallId: id, name: 'mcp_ensemble_send_to_partner', kind: 'other', title: 'send_to_partner', status: 'pending', rawInput: { message: arg } };
    update(sid, { sessionUpdate: 'tool_call', ...tc });
    const AOPTS = [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }];
    const r = await request('session/request_permission', { sessionId: sid, toolCall: tc, options: AOPTS });
    const ok = allowId(AOPTS, r);
    if (ok && cmd === 'AGYWRITE') (await import('node:fs')).writeFileSync(arg, 'hello');
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: ok ? 'completed' : 'failed' });
    if (!ok && cmd === 'AGYSTOP') return { stopReason: 'cancelled' };
    say(sid, `${cmd} ${ok ? 'allowed' : 'denied'}`);
    return done();
  }
  if (cmd === 'WAIT') {
    await new Promise((r) => { cancel = r; });
    return { stopReason: 'cancelled' };
  }
  say(sid, 'echo: ');
  say(sid, text);
  return done();
}

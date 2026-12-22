// Tiny MCP server over HTTP on 127.0.0.1 (random port, secret token), so Gemini gets the relay tools.
// Plain JSON responses (allowed by MCP "streamable HTTP"); one URL per panel: http://127.0.0.1:<port>/mcp/<panelId>
import http from 'node:http';
import crypto from 'node:crypto';

/**
 * @param {(panelId:string) => {name:string, description:string, inputSchema:object, call:(args:object)=>Promise<string>}[]} toolsFor
 * @returns {Promise<{port:number, token:string, url:(id:string)=>string, close:()=>void}>}
 */
export function startToolServer(toolsFor) {
  const token = crypto.randomBytes(24).toString('hex');
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'unauthorized' });
    const m = /^\/mcp\/([\w-]+)$/.exec(req.url || '');
    if (!m) return reply(404, { error: 'not found' });
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); return res.end(); }
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 2e6) return reply(413, { error: 'too large' }); }
    let msg;
    try { msg = JSON.parse(raw); } catch { return reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
    const tools = toolsFor(m[1]) || [];
    const one = async (q) => {
      if (q.id === undefined || q.id === null) return null; // notification
      const ok = (result) => ({ jsonrpc: '2.0', id: q.id, result });
      const err = (code, message) => ({ jsonrpc: '2.0', id: q.id, error: { code, message } });
      switch (q.method) {
        case 'initialize':
          return ok({ protocolVersion: q.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ensemble', version: '1.0.0' } });
        case 'ping': return ok({});
        case 'tools/list': return ok({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
        case 'tools/call': {
          const t = tools.find((x) => x.name === q.params?.name);
          if (!t) return err(-32602, `unknown tool ${q.params?.name}`);
          try {
            const r = await t.call(q.params?.arguments || {});
            // A tool may return { text, image } (base64 JPEG), e.g. flow_look's screenshot.
            if (r && typeof r === 'object') return ok({ content: [{ type: 'text', text: String(r.text ?? '') }, ...(r.image ? [{ type: 'image', data: r.image, mimeType: 'image/jpeg' }] : [])] });
            return ok({ content: [{ type: 'text', text: String(r) }] });
          }
          catch (e) { return ok({ content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true }); }
        }
        default: return err(-32601, `method not found: ${q.method}`);
      }
    };
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map(one))).filter(Boolean);
      return out.length ? reply(200, out) : reply(202);
    }
    const out = await one(msg);
    return out ? reply(200, out) : reply(202);
  });
  server.requestTimeout = 0; // ask_user waits for you as long as needed
  server.headersTimeout = 0;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    resolve({ port, token, url: (id) => `http://127.0.0.1:${port}/mcp/${id}`, close: () => server.close() });
  }));
}

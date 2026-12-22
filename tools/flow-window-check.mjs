// Opens the real Flow window (own Chrome, Ensemble's Flow profile) and waits up to 15 min for you to sign in.
// Then prints what the panels would see (flow_look text) and saves the screenshot. Clicks nothing.
// Run: node tools/flow-window-check.mjs <outDir>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlowBrowser } from '../src/flow.mjs';

const out = path.resolve(process.argv[2] || 'flow-check-out');
fs.mkdirSync(out, { recursive: true });
const flow = new FlowBrowser({
  profileDir: path.join(os.homedir(), '.ensemble', 'profiles', 'flow-chrome'), downloads: path.join(os.homedir(), 'Downloads'),
  askUser: async () => ({ allow: false }), check: async () => ({ behavior: 'deny' }),
});
await flow.open();
console.log('Flow window open');
const end = Date.now() + 15 * 60 * 1000;
let look;
while (Date.now() < end) {
  try {
    look = await flow.look();
    // Signed in = on Flow itself, past the public start page (flow.google.com/about) and Google sign-in.
    if (!/NOT SIGNED IN|START PAGE/.test(look.text) && !/^ERR/.test(look.text)) break;
  } catch (e) { look = { text: 'ERR ' + e.message }; }
  await new Promise((r) => setTimeout(r, 5000));
}
fs.writeFileSync(path.join(out, 'flow-look.txt'), look.text);
if (look.image) fs.writeFileSync(path.join(out, 'flow-look.jpg'), Buffer.from(look.image, 'base64'));
console.log(look.text.slice(0, 6000));
flow.disconnect();
process.exit(0);

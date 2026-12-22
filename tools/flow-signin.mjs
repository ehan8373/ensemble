// Sign in to Google Flow for Ensemble: plain Chrome on the Flow profile, no DevTools connection.
// Run: node tools/flow-signin.mjs   — returns when you close that Chrome window.
import os from 'node:os';
import path from 'node:path';
import { FlowBrowser } from '../src/flow.mjs';

const flow = new FlowBrowser({ profileDir: path.join(os.homedir(), '.ensemble', 'profiles', 'flow-chrome'), downloads: path.join(os.homedir(), 'Downloads'), askUser: async () => ({ allow: false }), check: async () => ({ behavior: 'deny' }) });
console.log('Sign-in window open: sign in to Flow, then close the window.');
await flow.signIn();
console.log('Sign-in window closed.');

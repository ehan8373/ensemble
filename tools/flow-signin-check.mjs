// Check: can you sign in to Google Flow inside Ensemble's embedded browser?
// Run: npx electron tools/flow-signin-check.mjs   (or double-click "tools\Check Flow sign-in.cmd")
// Opens Flow in the same saved browser storage the Flow panel will use (persist:flow in Ensemble's app data),
// so a sign-in that works here is kept for the panel. Close the window when done; the result is printed.
import { app, BrowserWindow, session } from 'electron';
import path from 'node:path';

app.setPath('userData', path.join(app.getPath('appData'), 'ensemble')); // = Ensemble's own app data
const FLOW = 'https://labs.google/fx/tools/flow';

// Look like normal Chrome (Google refuses sign-in in browsers that name themselves Electron).
const major = process.versions.chrome.split('.')[0];
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
const BRANDS = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not_A Brand";v="24"`;

app.whenReady().then(() => {
  const ses = session.fromPartition('persist:flow');
  ses.setUserAgent(UA);
  ses.webRequest.onBeforeSendHeaders((d, cb) => {
    const h = d.requestHeaders;
    for (const k of Object.keys(h)) {
      const l = k.toLowerCase();
      if (l === 'sec-ch-ua') h[k] = BRANDS;
      if (l === 'sec-ch-ua-full-version-list') h[k] = BRANDS;
    }
    cb({ requestHeaders: h });
  });
  const win = new BrowserWindow({
    width: 1300, height: 900, title: 'Ensemble — Flow sign-in check',
    autoHideMenuBar: true,
    webPreferences: { partition: 'persist:flow', contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const seen = new Set();
  const log = (u) => { try { const h = new URL(u).host; if (!seen.has(h)) { seen.add(h); console.log('visited', h); } } catch {} };
  win.webContents.on('did-navigate', (_e, u) => log(u));
  win.webContents.on('did-navigate-in-page', (_e, u) => log(u));
  win.webContents.setWindowOpenHandler(({ url }) => { win.loadURL(url); return { action: 'deny' }; }); // pop-up sign-in -> same window
  win.loadURL(FLOW);
  let reported = false;
  win.on('close', async (e) => {
    if (reported) return;
    e.preventDefault(); reported = true;
    const url = win.webContents.getURL();
    let text = '';
    try { text = await win.webContents.executeJavaScript('document.body.innerText.slice(0, 400)'); } catch {}
    const cookies = await ses.cookies.get({ domain: 'google.com' });
    const signedIn = cookies.some((c) => ['SID', '__Secure-1PSID', 'SAPISID'].includes(c.name));
    console.log('LAST PAGE', url);
    console.log('GOOGLE LOGIN COOKIE', signedIn ? 'yes' : 'no');
    if (/not be secure|browser or app may not be secure/i.test(text)) console.log('REFUSED: Google said the browser may not be secure');
    win.destroy();
  });
});
app.on('window-all-closed', () => app.quit());

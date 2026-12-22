// Team map with the REAL accounts, a few short messages:  LIVE_BLOCKS=1 npx electron . --live <dir>
// Puts the user's saved team back at the end.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
export async function runLive(win, out, { backends, team, PANELS, history }) {
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(os.homedir(), '.ensemble', 'settings.json'), keep = fs.readFileSync(file, 'utf8');
  const js = (c) => win.webContents.executeJavaScript(c), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const act = (w, a) => js(`window.tandem.team(${JSON.stringify(w)}, ${JSON.stringify(a)})`);
  const until = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return true; await sleep(300); } return false; };
  const res = []; const check = (n, ok, d = '') => { res.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} - ${n}${d ? `  (${d})` : ''}`); };
  const say = (t) => js(`(()=>{const p=document.querySelector('#panels > .chatlead'); p.querySelector('textarea').value=${JSON.stringify(t)}; p.querySelector('.composer').requestSubmit();})(); 0`);
  const said = (id, re, from = 0) => history.s.entries.slice(from).some((e) => e.panel === id && e.kind === 'assistant' && re.test(e.text));
  const idle = () => Object.values(backends).every((b) => !b.busy);
  const shot = async (n) => fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG());
  try {
    await sleep(9000);
    const a = await act('add', { account: 'pro', model: 'haiku', job: 'Very short answers' });
    await sleep(500);
    await say(`Connection test, keep it tiny, read no files. 1) call team_plan with one step for "${a.id}". 2) send_to "${a.id}": "Reply to the lead with only the word BLUE." 3) when its answer comes, tell me only: The word is <word>.`);
    check('the lead drew the plan', await until(async () => (await act('state')).plan.some((s) => s.block === a.id), 90000));
    await shot('live-1');
    check('the added block on the other account answered the lead', await until(() => history.s.entries.some((e) => e.kind === 'relayed' && e.panel === a.id), 90000));
    check('the lead told the user', await until(() => said('max', /word is \W*BLUE/i), 90000));
    await until(idle, 60000); await sleep(800);
    const n = history.s.entries.length;
    const r = await act('lead', { id: a.id }); check('another lead chosen', r.ok);
    await say('Without using any tool: which word was it? Answer with the word only.');
    check('the new lead (other account) knows what happened', await until(() => said(a.id, /BLUE/i, n), 90000), history.s.entries.slice(n).filter((e) => e.kind === 'assistant').map((e) => e.text).join(' | ').slice(0, 200));
    await until(idle, 60000); await shot('live-2');
    await act('lead', { id: 'max' }); check('the first lead is back, the block is deleted', (await act('remove', { id: a.id })).ok && PANELS.length === 3);
  } finally { fs.writeFileSync(file, keep); }
  console.log(`LIVE (team map): ${res.filter(Boolean).length}/${res.length}`);
  return res.every(Boolean);
}

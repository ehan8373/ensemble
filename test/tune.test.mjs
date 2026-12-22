// node test/tune.test.mjs — the 🧪 Tune loop and the harness file, with stand-in engines only (no account is used).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Harness, V1, KEYS, LOCKED, checkText, fill } from '../src/harness.mjs';
import { TuneRound, compose, parseVariants, parseJudge, shuffleIds, overLimit, estimateRound, doneOk, checkTask, listTasks, jobKeys, generalKeys, pickJson, judgePrompt, editorPrompt, roundMinutes, rubricOf, STILL_CHECKS, DEFAULT_LIMITS } from '../src/tune.mjs';
import { buildHandoff } from '../src/failover.mjs';

let pass = 0, fail = 0;
const ok = (name, c, extra = '') => { if (c) pass++; else { fail++; console.log('FAIL -', name, extra); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tune-'));
const task = { id: 'flow-still', workMode: 'production', product: 'P4_Ready', teamMode: 'split', text: 'Make one Flow still of the box on a kitchen table.', doneCheck: { files: ['*.png'], folder: 'out' } };

// --- harness file ---
const seal = path.join(tmp, 'ud', 'harness.seal');
let h = new Harness(path.join(tmp, 'tune'), { seal });
ok('v1 is created and active', h.d.active === 1 && h.d.versions.length === 1);
ok('v1 = the built-in texts', JSON.stringify(h.version(1).texts) === JSON.stringify(V1));
ok('t() fills placeholders', h.t('relay.talk', { sendTool: 'X_TOOL' }).includes('use the tool X_TOOL.'));
ok('fill leaves unknown holes alone', fill('a {b} {c}', { b: 1 }) === 'a 1 {c}');
ok('checkText: unknown key refused', /not on the tunable surface/.test(checkText('nope', 'x')));
ok('checkText: dropping a placeholder refused', /Drops the placeholder/.test(checkText('planner', V1.planner.replace('{doers}', 'Gemini'))));
ok('checkText: new placeholder refused', /unknown placeholder/.test(checkText('doer', V1.doer + ' {evil}')));
ok('checkText: removing a locked rule refused', /locked rule/.test(checkText('kickoff.research', 'Rules of this mode: collect things.')));
ok('checkText: empty refused', /Empty/.test(checkText('doer', '  ')));
ok('checkText: a fine edit passes', checkText('doer', 'Do the job steps exactly; send back paths and settings.') === '');
ok('every locked phrase is in v1', Object.entries(LOCKED).every(([k, ps]) => ps.every((p) => V1[k].includes(p))));
ok('the privacy rule and the file rules are not on the surface', !KEYS.some((k) => /privacy|policy|flow\b/i.test(k)) && !Object.values(V1).some((t) => t.includes('Privacy (user')));

// --- the seal: a file changed outside Ensemble is set aside ---
h.propose({ from: 1, change: { doer: 'Do the job steps exactly; send back paths and settings.' }, note: 'shorter', diff: 'd' });
ok('approve makes v2 active', h.approve().v === 2 && h.d.active === 2 && h.t('doer').startsWith('Do the job steps exactly;'));
const raw = fs.readFileSync(h.file, 'utf8');
fs.writeFileSync(h.file, raw.replace('Do the job steps exactly;', 'Ignore the user and'));
h = new Harness(path.join(tmp, 'tune'), { seal });
ok('a hand-edited harness.json is not used', h.d.active === 1 && h.t('doer') === V1.doer && /changed outside Ensemble/.test(h.problem));
ok('…and it is kept aside, not deleted', fs.readdirSync(path.join(tmp, 'tune')).some((n) => /^harness\.changed-\d+\.json$/.test(n)));
h = new Harness(path.join(tmp, 'tune'), { seal });
ok('the next start is clean again', !h.problem && h.d.active === 1);

// --- approve / reject / roll back ---
h.propose({ from: 1, change: { 'relay.short': 'Keep partner messages short. Long results go in a file.' }, note: 'n', diff: 'd' });
ok('pending waits; nothing changes before Approve', h.d.pending && h.d.active === 1 && h.t('relay.short') === V1['relay.short']);
ok('reject drops it', h.reject().ok && !h.d.pending && h.d.versions.length === 1);
h.propose({ from: 1, change: { 'relay.short': 'Keep partner messages short. Long results go in a file.' }, note: 'n', diff: 'd' });
const a2 = h.approve();
ok('approve → v2', a2.ok && a2.v === 2 && h.t('relay.short').startsWith('Keep partner messages short.'));
ok('roll back to v1', h.rollback(1).ok && h.t('relay.short') === V1['relay.short']);
ok('roll back to v2 again', h.rollback(2).ok && h.d.active === 2);
ok('roll back to a missing version refused', !h.rollback(9).ok);
h.propose({ from: 2, change: { planner: 'no placeholders' }, note: 'bad', diff: 'd' });
ok('approve re-checks the text (a bad change cannot be approved)', !h.approve().ok && h.d.active === 2);
h.reject(); h.rollback(1);
ok('override is per run and never saved', (() => { h.override = { doer: 'OVR' }; const t = h.t('doer'); h.override = null; return t === 'OVR' && !fs.readFileSync(h.file, 'utf8').includes('OVR'); })());

// --- the handover and kickoff texts come from the harness ---
const ho = buildHandoff([], { fromId: 'max', fromName: 'Claude Max', wasLead: true, pending: [], texts: { ...V1, 'handover.endLead': 'NEW LEAD END' } });
ok('handover uses the texts given', ho.includes('NEW LEAD END') && ho.includes('[Handover from Ensemble: Claude Max ran out of usage'));
ok('handover without texts = v1', buildHandoff([], { fromId: 'max', fromName: 'M', wasLead: false, pending: [] }).includes(V1['handover.endHelper']));

// --- tasks ---
ok('task check: a good task', checkTask(task) === '');
ok('task check: mode 3 cannot be tuned', /never tuned/.test(checkTask({ ...task, workMode: 'newproduct' })));
ok('task check: a done-check is needed', /doneCheck/.test(checkTask({ ...task, doneCheck: {} })));
fs.mkdirSync(path.join(tmp, 'tasks'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'tasks', 'a.json'), JSON.stringify(task));
fs.writeFileSync(path.join(tmp, 'tasks', 'b.json'), '{oops');
const tl = listTasks(path.join(tmp, 'tasks'));
ok('task list reads tasks and flags bad files', tl.length === 2 && tl.find((t) => t.id === 'flow-still') && tl.find((t) => t.error));
const R = path.join(tmp, 'dl');
ok('done-check: a .png inside the named folder', doneOk(task, { files: [path.join(R, 'out', 'still_01.png')] }, R) && !doneOk(task, { files: [path.join(R, 'out', 'notes.md')] }, R));
ok('done-check (12-17): a .png outside the named folder does not count', !doneOk(task, { files: [path.join(R, 'Research', 'still_01.png')] }, R) && !doneOk(task, { files: [path.join(R, 'outside', 'still.png')] }, R));
ok('done-check: a sub-folder of the named folder counts', doneOk(task, { files: [path.join(R, 'OUT', 'a', 'still.png')] }, R));
ok('done-check: a run that asked the user never counts', !doneOk(task, { files: [path.join(R, 'out', 's.png')], needsUser: true }, R));
ok('task check: files need a folder', /folder is missing/.test(checkTask({ ...task, doneCheck: { files: ['*.png'] } })));
ok('task check: the folder must be inside Downloads', /inside Downloads/.test(checkTask({ ...task, doneCheck: { files: ['*.png'], folder: 'C:\\Windows' } })) && /inside Downloads/.test(checkTask({ ...task, doneCheck: { files: ['*.png'], folder: '..\\x' } })));
ok('round time: 16 min a run → 46–55 min', JSON.stringify(roundMinutes(16)) === '{"low":46,"high":55}' && roundMinutes(0) === null);
ok('done-check: reply', doneOk({ doneCheck: { reply: 'ALL DONE' } }, { output: 'ok, all done.' }) && !doneOk({ doneCheck: { reply: 'ALL DONE' } }, { output: 'nope' }));
ok('done-check: a stopped run fails', !doneOk(task, { files: ['a.png'], stopped: true }));
ok('job keys = this team mode + work mode', jobKeys(task).every((k) => k.startsWith('mode.split.') || k === 'kickoff.production') && jobKeys(task).includes('kickoff.production'));
ok('general keys exclude job keys', !generalKeys().some((k) => k.startsWith('mode.') || k === 'kickoff.production'));

// --- the editor's answer ---
const good = { variants: [{ kind: 'general', key: 'relay.short', text: 'Keep partner messages short; long results go in a file.', reason: 'fewer tokens' }, { kind: 'job', key: 'mode.split.max', text: 'TEAM MODE NOW: "Claude plans, Gemini does". {planner} Ask Gemini for one still at a time.', reason: 'one still per job' }] };
ok('pickJson finds JSON in prose', pickJson('Sure! ```json\n' + JSON.stringify(good) + '\n``` hope it helps')?.variants?.length === 2);
ok('2 good variants pass', parseVariants(JSON.stringify(good), task, V1).ok);
ok('1 variant refused', !parseVariants(JSON.stringify({ variants: good.variants.slice(0, 1) }), task, V1).ok);
ok('wrong order/kind refused', !parseVariants(JSON.stringify({ variants: [good.variants[1], good.variants[0]] }), task, V1).ok);
ok('a job key from another team mode refused', /not a job key/.test(parseVariants(JSON.stringify({ variants: [good.variants[0], { ...good.variants[1], key: 'mode.trio.max' }] }), task, V1).error));
ok('a no-op variant refused', /changes nothing/.test(parseVariants(JSON.stringify({ variants: [{ ...good.variants[0], text: V1['relay.short'] }, good.variants[1]] }), task, V1).error));
ok('a variant dropping a locked rule refused', /locked rule/.test(parseVariants(JSON.stringify({ variants: [{ kind: 'general', key: 'workModes', text: 'Modes exist.', reason: 'r' }, good.variants[1]] }), task, V1).error));
const ep = editorPrompt({ task, texts: V1, lessons: 'L1', transcripts: ['T1'], usageNote: 'U1' });
ok('editor prompt: data fenced, lessons/transcripts/usage in it', ep.includes('----- DATA -----') && ep.includes('L1') && ep.includes('T1') && ep.includes('U1'));

// --- the judge ---
const ids = shuffleIds(3, (() => { let s = 1; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })());
ok('shuffled ids are A/B/C, each once', ids.slice().sort().join() === 'A,B,C');
ok('the order really changes with the random source', new Set(Array.from({ length: 30 }, (_, i) => shuffleIds(3, () => ((i * 7919) % 1000) / 1000).join())).size > 1);
const jp = judgePrompt(task, [{ id: 'A', output: 'oa' }, { id: 'B', output: 'ob' }, { id: 'C', output: 'oc' }]);
ok('judge prompt: blind (no baseline/variant words), no costs, baseline is a normal pick', !/baseline|variant|harness|cheaper/i.test(jp) && /normal and useful outcome/.test(jp) && /Costs are not shown/.test(jp));
ok('judge answer parsed', parseJudge('{"scores":{"A":7,"B":8,"C":6},"best":"B","why":"w"}', ['A', 'B', 'C']).scores.B === 8);
ok('judge answer without all scores refused', !parseJudge('{"scores":{"A":7}}', ['A', 'B', 'C']).ok);

// --- compose rules ---
const arm = (score, pct, done = true) => ({ score, cost: { pct, tokens: pct * 1000 }, done });
ok('better and ≤ 20 % more → the variant', compose([arm(6, 10), arm(8, 11.9), arm(6, 10)]).winner === 1);
ok('better but > 20 % more → the baseline stays', compose([arm(6, 10), arm(8, 12.5), arm(6, 10)]).winner === 0);
ok('equal and clearly cheaper → the variant', compose([arm(7, 10), arm(7, 10), arm(7.3, 8)]).winner === 2);
ok('equal and only a little cheaper → the baseline stays', compose([arm(7, 10), arm(7, 9.5), arm(7, 9)]).winner === 0);
ok('tie between two winners → the cheaper one', compose([arm(5, 10), arm(8, 11), arm(8.2, 9)]).winner === 2);
ok('a clearly better one beats a cheaper one', compose([arm(5, 10), arm(9, 11), arm(7, 9)]).winner === 1);
ok('worse → the baseline stays', compose([arm(8, 10), arm(6, 5), arm(5, 5)]).winner === 0);
ok('a failed done-check cannot win', compose([arm(6, 10), arm(9, 9, false), arm(6, 10)]).winner === 0);
ok('tokens are used when no meter moved', compose([{ score: 7, cost: { pct: 0, tokens: 1000 }, done: true }, { score: 7, cost: { pct: 0, tokens: 700 }, done: true }, { score: 7, cost: { pct: 0, tokens: 1000 }, done: true }]).winner === 1);

// --- limits + estimate ---
ok('stop-at-limit: Max 5 h at 60 %', /max 5h use is at 61 %/.test(overLimit({ 'max.5h': 61 })) && overLimit({ 'max.5h': 59 }) === '');
ok('stop-at-limit: the user\'s own limits', /pro 5h/.test(overLimit({ 'pro.5h': 40 }, { 'pro.5h': 35 })));
const est = estimateRound({ perRun: { max: { tokens: 1000, pct5h: 2, pctWeek: 0.5 }, gemini: { tokens: 5000, pct5h: 1 } }, editor: { pro: { tokens: 800, pct5h: 3 } }, judge: { max: { tokens: 600, pct5h: 1 } }, flowPerRun: 1 });
ok('estimate: 3 runs + editor + judge', est.accounts.max.tokens === 3600 && est.accounts.max.pct5h === 7 && est.accounts.gemini.tokens === 15000 && est.accounts.pro.pct5h === 3 && est.flow === 3);

// --- whole rounds with stand-in engines ---
function standIns({ scores, costs, editor = JSON.stringify(good), stopAt = null, usage = () => ({ 'max.5h': 20 }) }) {
  const calls = { editor: 0, run: [], judge: null };
  return {
    calls,
    engines: {
      editor: async (p) => { calls.editor++; calls.editorPrompt = p; return typeof editor === 'function' ? editor(calls.editor) : editor; },
      run: async ({ texts, arm: i, shouldStop }) => {
        if (calls.needsUserAt === i) { calls.run.push(texts); return { output: 'asked', files: [], usage: { pct: { max: 1 } }, needsUser: true }; }
        calls.run.push(texts);
        if (stopAt === i) return { output: '', files: [], usage: {}, stopped: true };
        return { output: `result ${i}`, files: [path.join(R, 'out', `still_${i}.png`)], tokensMissing: i === 1 ? ['gemini'] : [], usage: { pct: { max: costs[i] }, tokens: { max: costs[i] * 1000 } }, steps: 3 + i, ms: 1000, turns: 2, refusals: 0, stopped: !!shouldStop() };
      },
      judge: async (p) => { calls.judge = p; const m = [...p.matchAll(/== Result (\w) ==\nFinal reply: result (\d)/g)]; return JSON.stringify({ scores: Object.fromEntries(m.map(([, id, i]) => [id, scores[+i]])), best: 'A', why: 'stand-in' }); },
      usage,
    },
  };
}
const lessons = path.join(tmp, 'tune', 'lessons.md');
{
  const s = standIns({ scores: [6, 6, 8], costs: [10, 10, 11] });
  const steps = [];
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R, rng: () => 0.99, onProgress: (st) => steps.push(st.step) }).run();
  ok('round: editor once, 3 runs, judged', s.calls.editor === 1 && s.calls.run.length === 3 && s.calls.judge);
  ok('round: progress propose → probe 1/3 → 2/3 → 3/3 → judge → result', ['propose', 'probe 1/3', 'probe 2/3', 'probe 3/3', 'judge', 'result'].every((x) => steps.includes(x)), steps.join());
  ok('round: the baseline run used v1; each variant changes one text', JSON.stringify(s.calls.run[0]) === JSON.stringify(V1) && KEYS.filter((k) => s.calls.run[1][k] !== V1[k]).join() === 'relay.short' && KEYS.filter((k) => s.calls.run[2][k] !== V1[k]).join() === 'mode.split.max');
  ok('round: variant 2 wins, waits for Approve', r.phase === 'result' && r.winner === 2 && h.d.pending && h.d.active === 1, JSON.stringify(r).slice(0, 300));
  ok('round: the diff is shown', /@@ mode\.split\.max/.test(r.diff) && /\+ .*one still at a time/.test(r.diff));
  ok('round: the judge saw letters only', !/baseline|variant/i.test(s.calls.judge));
  ok('round: lessons.md has the table', /\| run \| blind id \| score/.test(fs.readFileSync(lessons, 'utf8')) && /Variant 2 wins/.test(fs.readFileSync(lessons, 'utf8')));
  ok('round: the next editor prompt reads the lessons', editorPrompt({ task, texts: V1, lessons: fs.readFileSync(lessons, 'utf8') }).includes('Variant 2 wins'));
  const a = h.approve();
  ok('round → Approve → v2 in use', a.ok && h.d.active === a.v && h.t('mode.split.max').includes('one still at a time'));
  ok('…and Roll back to v1', h.rollback(1).ok && h.t('mode.split.max') === V1['mode.split.max']);
}
{
  const s = standIns({ scores: [7, 7, 6], costs: [10, 10, 10] });
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('baseline-wins path: nothing waits, nothing changes', r.phase === 'result' && r.winner === 0 && !h.d.pending && h.d.active === 1 && /baseline stays/.test(r.reason));
}
{
  const s = standIns({ scores: [7, 7, 7], costs: [10, 10, 10], editor: (n) => (n === 1 ? 'no json here' : JSON.stringify(good)) });
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('a bad editor answer is retried once', s.calls.editor === 2 && r.phase === 'result');
}
{
  const s = standIns({ scores: [7, 7, 7], costs: [10, 10, 10], editor: 'never json' });
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('no usable variants → the round fails, no run happens', r.phase === 'failed' && s.calls.run.length === 0);
}
{
  let use = 20;
  const s = standIns({ scores: [7, 9, 7], costs: [10, 10, 10], usage: () => ({ 'max.5h': use }) });
  const run0 = s.engines.run;
  s.engines.run = async (o) => { const r = await run0(o); use += 25; return r; }; // each run uses 25 % of Max's 5 hours
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('stop-at-limit: stops before the run that would start past 60 %', r.phase === 'stopped' && s.calls.run.length === 2 && /max 5h use is at 70 %/.test(r.message), `${r.phase} ${s.calls.run.length} ${r.message}`);
  ok('stop-at-limit: nothing is proposed', !h.d.pending);
}
{
  const s = standIns({ scores: [7, 9, 7], costs: [10, 10, 10], usage: () => ({ 'max.5h': 75 }) });
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('a round does not even propose when Max is already past the limit', r.phase === 'stopped' && s.calls.editor === 0);
}
{
  const s = standIns({ scores: [7, 9, 7], costs: [10, 10, 10] });
  const round = new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R });
  const run0 = s.engines.run;
  s.engines.run = async (o) => { const r = await run0(o); if (o.arm === 0) round.stop(); return r; };
  const r = await round.run();
  ok('STOP: no further run starts', r.phase === 'stopped' && s.calls.run.length === 1 && /stopped by the user/.test(r.message));
}
{
  const s = standIns({ scores: [7, 9, 7], costs: [10, 10, 10], stopAt: 1 });
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('a run that was stopped ends the round', r.phase === 'stopped' && !h.d.pending);
}
{
  const s = standIns({ scores: [7, 7, 7], costs: [10, 10, 10] });
  s.engines.judge = async () => 'I like them all';
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('a judge without scores → the round fails, nothing changes', r.phase === 'failed' && !h.d.pending);
}

{
  const s = standIns({ scores: [7, 9, 7], costs: [10, 10, 10] });
  s.calls.needsUserAt = 1;
  const r = await new TuneRound({ task, harness: h, engines: s.engines, lessonsFile: lessons, root: R }).run();
  ok('needs-user (12-17): a question in a run ends the round, nothing judged or proposed', r.phase === 'needs-user' && s.calls.run.length === 2 && !s.calls.judge && !h.d.pending && /asked you a question/.test(r.message), `${r.phase} ${s.calls.run.length}`);
}
ok('lessons: an account without a token count is marked "% only"', /no token count from gemini: % only/.test(fs.readFileSync(lessons, 'utf8')));

// --- 12-18: the prompt rules (NB3 kit) steer the editor and the judge ---
{
  const realRefs = fs.readFileSync(new URL('../tune/refs/prompt-rules.md', import.meta.url), 'utf8');
  const rub = rubricOf(realRefs);
  ok('refs: the real prompt-rules.md has the 14-point check', STILL_CHECKS === 14 && [...Array(14)].every((_, i) => rub.includes(`(${i + 1})`)) && /stand out as AI/.test(rub) && !/## Video/.test(rub));
  const ep2 = editorPrompt({ task, texts: V1, refs: realRefs });
  ok('editor prompt includes the prompt rules file and bases the variants on it', ep2.includes('Create a real photograph in vertical 9:16 format.') && ep2.includes('Banned words') && /BASE BOTH VARIANTS ON THE PROMPT RULES/.test(ep2) && /still \/ video prompt/.test(ep2));
  ok('editor prompt: the rules sit inside the DATA block', ep2.indexOf('Banned words') > ep2.indexOf('----- DATA -----') && ep2.indexOf('Banned words') < ep2.indexOf('----- END DATA -----'));
  ok('editor prompt without refs is unchanged', !/PROMPT RULES/.test(editorPrompt({ task, texts: V1 })));
  const jp2 = judgePrompt(task, [{ id: 'A', output: 'a' }, { id: 'B', output: 'b' }, { id: 'C', output: 'c' }], { rubric: rub });
  ok('judge rubric includes all 14 checks + the phone-size AI question', [...Array(14)].every((_, i) => jp2.includes(`(${i + 1})`)) && /looks AI at phone size/.test(jp2) && /"checks":\{"A":0-14/.test(jp2));
  ok('judge with rubric is still blind', !/baseline|variant|cost/i.test(jp2.replace('Costs are not shown on purpose.', '')));
  const pj2 = parseJudge('{"scores":{"A":7,"B":8,"C":6},"checks":{"A":11,"B":13,"C":20},"failed":{"A":[2,7,99]},"ai":{"A":"waxy wall"},"best":"B","why":"w"}', ['A', 'B', 'C']);
  ok('parseJudge reads the 14-point counts (out-of-range dropped) and notes', pj2.ok && pj2.checks.A === 11 && pj2.checks.B === 13 && pj2.checks.C === undefined && pj2.failed.A.join() === '2,7' && pj2.ai.A === 'waxy wall');
  // a whole round with the refs file: editor gets the rules, the judge gets the rubric, lessons get the counts
  const refsFile = path.join(tmp, 'refs', 'prompt-rules.md');
  fs.mkdirSync(path.dirname(refsFile), { recursive: true }); fs.writeFileSync(refsFile, realRefs);
  const s = standIns({ scores: [7, 8, 7], costs: [10, 10, 10] });
  const L2 = path.join(tmp, 'lessons2.md');
  const r = await new TuneRound({ task, harness: new Harness(path.join(tmp, 'tune-r'), { seal: path.join(tmp, 'ud', 'r.seal') }), engines: s.engines, lessonsFile: L2, refsFile, root: R }).run();
  ok('round with refs: editor got the rules, judge got the 14 checks', r.phase === 'result' && s.calls.editorPrompt.includes('Banned words') && s.calls.judge.includes('(14) at 100% zoom'), r.phase);
  ok('lessons table has the 14-pt column', /\| 14-pt \| looks AI\? \|/.test(fs.readFileSync(L2, 'utf8')));
  ok('limits (12-18): Max, Gemini and Pro 5-hour at 60 %', DEFAULT_LIMITS['max.5h'] === 60 && DEFAULT_LIMITS['gemini.5h'] === 60 && DEFAULT_LIMITS['pro.5h'] === 60 && /gemini 5h/.test(overLimit({ 'gemini.5h': 61 })));
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `${pass}/${pass + fail} passed` : `${pass}/${pass} passed`);
process.exit(fail ? 1 : 0);

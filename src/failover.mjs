import { V1, fill } from './harness.mjs';
// Failover (Ensemble session 5): when a panel's account runs out of usage, the work goes on without losing progress.
//  - Claude panel: the SAME conversation moves to the next Claude account (Max <-> Pro). Claude Code keeps a
//    conversation as <profile>\projects\<folder>\<session id>.jsonl (+ a <session id>\ folder for subagents), so
//    copying it into the other profile and resuming there continues it exactly; the interrupted message is sent again.
//  - No Claude account left, or the Gemini panel ran out: the panel's job is handed to another panel with a brief
//    made from the saved history (task, what it did, the message it was working on). A lead's role moves too.
// Pure helpers here; main.mjs does the wiring.
import fs from 'node:fs';
import path from 'node:path';

/** Text that says an account's allowance is used up (Claude and Antigravity wordings). */
export function isLimitText(t) {
  return /usage limit|hit your (usage )?limit|limit (has been )?reached|reached your .{0,20}limit|out of (usage|quota)|quota (exceeded|exhausted)|exceeded your .{0,20}quota|resource[_ ]exhausted|weekly limit|5-hour limit|five[- ]hour limit|rate[_ -]?limit(ed)?\b|\b429\b|too many requests/i.test(String(t || ''));
}

/** Copy a Claude conversation (and its subagent folder) from one profile to another. Returns the copied file or null. */
export function copyClaudeSession(fromDir, toDir, sid) {
  if (!sid || !/^[\w-]{8,80}$/.test(sid)) return null;
  const root = path.join(fromDir, 'projects');
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return null; }
  for (const d of dirs) {
    const f = path.join(root, d, sid + '.jsonl');
    if (!fs.existsSync(f)) continue;
    const dest = path.join(toDir, 'projects', d);
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(f, path.join(dest, sid + '.jsonl'));
    const sub = path.join(root, d, sid);
    if (fs.existsSync(sub)) fs.cpSync(sub, path.join(dest, sid), { recursive: true, force: true });
    return path.join(dest, sid + '.jsonl');
  }
  return null;
}

/** Make sure `targetDir` has the NEWEST copy of a conversation that may have moved between profiles (failover). */
export function syncNewestSession(profileDirs, targetDir, sid) {
  if (!sid || !/^[\w-]{8,80}$/.test(sid)) return false;
  const mtime = (dir) => {
    try {
      for (const d of fs.readdirSync(path.join(dir, 'projects'))) {
        const f = path.join(dir, 'projects', d, sid + '.jsonl');
        if (fs.existsSync(f)) return fs.statSync(f).mtimeMs;
      }
    } catch {}
    return 0;
  };
  const mine = mtime(targetDir);
  let best = null, bestT = mine;
  for (const dir of profileDirs) if (dir !== targetDir) { const t = mtime(dir); if (t > bestT) { best = dir; bestT = t; } }
  return best ? !!copyClaudeSession(best, targetDir, sid) : false;
}

/** Next Claude account after `current` (in `order`) that is not out of usage and is signed in. */
export async function pickNextAccount(order, current, isOut, isSignedIn) {
  const i = order.indexOf(current);
  for (let k = 1; k < order.length; k++) {
    const a = order[(i + k) % order.length];
    if (!isOut(a) && (await isSignedIn(a))) return a;
  }
  return null;
}

/** When the limit resets: from a usage reading (window that is full) or a fallback. */
export function resetTime(usage, fallbackMs = 60 * 60 * 1000, now = Date.now()) {
  const full = (usage?.windows || []).filter((w) => w.used >= 99 && w.resets).map((w) => +new Date(w.resets)).filter((t) => t > now);
  return full.length ? Math.max(...full) : now + fallbackMs;
}
export const isFull = (usage) => (usage?.windows || []).some((w) => w.used >= 99);

const clip = (s, n) => { s = String(s ?? '').replace(/\s+\n/g, '\n').trim(); return s.length > n ? s.slice(0, n) + ' …' : s; };

/**
 * Brief for the panel that takes over. entries = saved history entries (history.s.entries).
 * o: { fromId, fromName, toName, wasLead, pending: [texts], until (ms), maxChars }
 */
export function buildHandoff(entries, o) {
  const T = (k, v) => fill((o.texts || V1)[k] ?? V1[k], v); // the tunable texts (harness.mjs)
  const max = o.maxChars || 9000;
  const mine = (entries || []).filter(o.mine || ((e) => e.panel === o.fromId)); // o.mine: team map, everything any lead did
  const tasks = (entries || []).filter((e) => e.kind === 'task').map((e) => e.text);
  const lines = [];
  for (const e of mine.slice(-60)) {
    if (e.kind === 'assistant') lines.push(`- it said: ${clip(e.text, 500)}`);
    else if (e.kind === 'incoming' || e.kind === 'task') lines.push(`- it received: ${clip(e.text, 400)}`);
    else if (e.kind === 'user') lines.push(`- the user told it: ${clip(e.text, 400)}`);
    else if (e.kind === 'tool') lines.push(`- tool ${e.name}: ${clip(JSON.stringify(e.input || {}), 200)}${e.result != null ? ` → ${clip(e.result, 160)}` : ''}${e.isError ? ' (failed)' : ''}`);
    else if (e.kind === 'relayed') lines.push(`- it sent a message to ${e.to}`);
  }
  let log = lines.join('\n');
  if (log.length > max) log = '… (earlier steps left out)\n' + log.slice(log.length - max);
  const until = o.until ? new Date(o.until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'later';
  return [
    T('handover.head', { fromName: o.fromName, until, leadPart: o.wasLead ? T('handover.leadPart') : '' }),
    tasks.length ? `The user's task${tasks.length > 1 ? 's' : ''}:\n${tasks.slice(-3).map((t) => '> ' + clip(t, 1200)).join('\n')}` : '',
    o.pending?.length ? `What ${o.fromName} was working on when it stopped (not finished):\n${o.pending.map((t) => '> ' + clip(t, 2500)).join('\n')}` : `${o.fromName} had finished its last message; nothing was cut off.`,
    log ? `What ${o.fromName} did so far (newest last):\n${log}` : '',
    T('handover.carry', { fromName: o.fromName, roleEnd: T(o.wasLead ? 'handover.endLead' : 'handover.endHelper') }),
  ].filter(Boolean).join('\n\n');
}

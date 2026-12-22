// Usage meter parsing (session 4): node test/usage.test.mjs
import { fromClaudeRateLimits, mergeClaudeRateEvent, fromAgyUsage } from '../src/usage.mjs';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? '  (' + detail + ')' : ''}`); };

// Real `agy usage --json` answer (2026-12-14).
const agy = { status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini Models', buckets: [
  { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9949853420257568, reset_time: '2026-12-20T21:44:04Z' },
  { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '2026-12-14T15:54:07Z' },
] }] } } };
const a = fromAgyUsage(agy);
check('agy: two windows, 5 h first', a.windows.length === 2 && a.windows[0].label === '5 h' && a.windows[1].label === 'week', JSON.stringify(a.windows.map((w) => w.label)));
check('agy: used = 1 - remaining', a.windows[0].used === 0 && a.windows[1].used === 0.5, JSON.stringify(a.windows.map((w) => w.used)));
check('agy: reset times kept', a.windows[1].resets === '2026-12-20T21:44:04Z');
check('agy: junk -> error, no windows', fromAgyUsage({}).windows.length === 0 && !!fromAgyUsage({}).error);

const c = fromClaudeRateLimits({ five_hour: { utilization: 37, utilization_precise: 36.84, resets_at: '2026-12-14T18:00:00Z' }, seven_day: { utilization: 61, resets_at: '2026-12-18T00:00:00Z' }, seven_day_opus: null, model_scoped: [{ display_name: 'Fable', utilization: 5, resets_at: null }] });
check('Claude: 5 h, week, per-model week', c.windows.map((w) => w.label).join('|') === '5 h|week|Fable week', c.windows.map((w) => w.label).join('|'));
check('Claude: precise value used', c.windows[0].used === 36.8, String(c.windows[0].used));
check('Claude: null rate_limits -> error', !!fromClaudeRateLimits(null).error);

const m = mergeClaudeRateEvent(c, { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.91, resetsAt: 1797000000 });
check('Claude event: replaces the 5 h window, stays first', m.windows[0].key === '5h' && m.windows[0].used === 91 && m.windows.length === 3, JSON.stringify(m.windows[0]));
check('Claude event: seconds -> ISO reset', /^20\d\d-/.test(m.windows[0].resets), m.windows[0].resets);
check('Claude event without utilization: unchanged', mergeClaudeRateEvent(c, { status: 'allowed', rateLimitType: 'five_hour' }) === c);
check('Claude event on empty state', mergeClaudeRateEvent(null, { rateLimitType: 'seven_day', utilization: 80 }).windows[0].used === 80);

console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);

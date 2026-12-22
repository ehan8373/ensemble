// Usage meters (session 4): one shape for every panel's plan allowance.
//   { windows: [{ key, label, used (0-100, % of the window used), resets (ISO or null) }], at: ms, error? }
// Claude: the Agent SDK's /usage data (rate_limits: five_hour, seven_day, per-model weeks), and rate_limit_event.
// Gemini (Antigravity CLI): `agy usage --json` -> command.data.groups[].buckets[] with remaining_fraction.

const pct = (x) => (x == null || Number.isNaN(+x) ? null : Math.max(0, Math.min(100, Math.round(+x * 10) / 10)));

/** Claude /usage `rate_limits` -> meter windows (5 h first, then the week, then per-model weeks). */
export function fromClaudeRateLimits(rl) {
  if (!rl) return { windows: [], at: Date.now(), error: 'plan limits not available' };
  const w = [];
  const add = (key, label, v) => { if (v && v.utilization != null) w.push({ key, label, used: pct(v.utilization_precise ?? v.utilization), resets: v.resets_at || null }); };
  add('5h', '5 h', rl.five_hour);
  add('week', 'week', rl.seven_day);
  add('week-opus', 'Opus week', rl.seven_day_opus);
  add('week-sonnet', 'Sonnet week', rl.seven_day_sonnet);
  for (const m of rl.model_scoped || []) add(`week-${m.display_name}`, `${m.display_name} week`, m);
  return { windows: w, at: Date.now() };
}

/** A rate_limit_event (sent by the engine when a limit gets close) updates one window. */
export function mergeClaudeRateEvent(prev, info) {
  if (!info || info.utilization == null) return prev;
  const map = { five_hour: ['5h', '5 h'], seven_day: ['week', 'week'], seven_day_opus: ['week-opus', 'Opus week'], seven_day_sonnet: ['week-sonnet', 'Sonnet week'] };
  const [key, label] = map[info.rateLimitType] || [];
  if (!key) return prev;
  const used = pct(info.utilization <= 1 ? info.utilization * 100 : info.utilization);
  const resets = info.resetsAt ? new Date(info.resetsAt * (info.resetsAt < 1e12 ? 1000 : 1)).toISOString() : null;
  const windows = [...(prev?.windows || []).filter((x) => x.key !== key), { key, label, used, resets }];
  const order = ['5h', 'week'];
  windows.sort((a, b) => ((order.indexOf(a.key) + 1 || 9) - (order.indexOf(b.key) + 1 || 9)));
  return { windows, at: Date.now(), status: info.status };
}

/** `agy usage --json` output -> meter windows. */
export function fromAgyUsage(json) {
  const groups = json?.command?.data?.groups;
  if (!Array.isArray(groups)) return { windows: [], at: Date.now(), error: 'no usage data from Antigravity' };
  const w = [];
  const many = groups.length > 1;
  for (const g of groups) {
    for (const b of g.buckets || []) {
      if (b.remaining_fraction == null) continue;
      const win = b.window === '5h' ? '5 h' : b.window === 'weekly' ? 'week' : b.window || b.name;
      w.push({ key: `${many ? g.name + ':' : ''}${b.window || b.id}`, label: many ? `${g.name} ${win}` : win, used: pct((1 - b.remaining_fraction) * 100), resets: b.reset_time || null });
    }
  }
  const order = ['5 h', 'week'];
  w.sort((a, b) => ((order.indexOf(a.label) + 1 || 9) - (order.indexOf(b.label) + 1 || 9)));
  return { windows: w, at: Date.now() };
}

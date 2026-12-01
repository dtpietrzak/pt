// Missed strength sessions (pure): when to ask "what got in the way?" and how the answer is stored.
// The answer is optional, per Monday-Sunday week, and saved in kv as `missed:<monday>` = { reasons: [ids], ts } or { skipped: true }.
import { addDays, weekStart } from "./util.js";

export const MISSED_REASONS = [["not_scheduled", "Not scheduled"], ["symptoms", "Symptoms"], ["time", "Time constraints"], ["forgot", "Forgot"], ["other", "Other"]];
export const MISSED_IDS = MISSED_REASONS.map(([k]) => k);
export const missedKey = (monday) => `missed:${monday}`;
export const missedLabel = (id) => MISSED_REASONS.find(([k]) => k === id)?.[1] ?? id;
export const cleanMissed = (list) => MISSED_IDS.filter((k) => (list || []).includes(k));

/** Strength sessions planned per week from a level's frequency (a number, or a range like "2-3" -> the lower end). Null when none. */
export function plannedPerWeek(level) {
  const v = level?.frequency?.strength_sessions_per_week;
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const isStrength = (s) => s.template === "strength_A" || s.template === "strength_B";
export function strengthDoneInWeek(sessions, monday) {
  const end = addDays(monday, 6), seen = new Set();
  for (const s of sessions || []) if (isStrength(s) && s.local_date >= monday && s.local_date <= end) seen.add(s.id || `${s.local_date}:${s.template}:${s.started_at}`);
  return seen.size;
}

/**
 * Whether to show the "what got in the way?" card today. Returns { week_start, week_end, planned, done, missed, last } or null.
 * Asks about last week until answered or skipped, and about this week only from Saturday on. Never for a week with no data at all.
 * saved: { [monday]: record }, hasData(monday) -> bool.
 */
export function missedPrompt({ today, sessions, level, saved = {}, hasData = () => true }) {
  const planned = plannedPerWeek(level);
  if (!planned) return null;
  const cur = weekStart(today), prev = addDays(cur, -7);
  const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  for (const [monday, last] of [[prev, true], [cur, false]]) {
    if (saved[monday]) continue;
    if (!last && dow < 5) continue;
    const done = strengthDoneInWeek(sessions, monday);
    if (done >= planned || !hasData(monday)) continue;
    return { week_start: monday, week_end: addDays(monday, 6), planned, done, missed: planned - done, last };
  }
  return null;
}

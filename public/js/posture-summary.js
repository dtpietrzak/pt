// Weekly Work-timer summary (pure): prescribed vs actual minutes per phase, how blocks ended
// (alarm / early by hand / sore early / work end) and which ones ran well over. Used by the export.

export const OVERRUN_PCT = 150;               // a block is a "substantial overrun" above 150% of its prescribed minutes (more than 50% over)
const PHASE_ORDER = ["stand", "walk", "sit", "decompress"];
const r1 = (n) => Math.round(n * 10) / 10;

/** How one block ended: alarm | manual_early | manual_late | sore_early | work_end. */
export function endKind(b) {
  const how = b.ended_how, ratio = blockPct(b);
  if (how === "sore_early") return "sore_early";
  if (how === "work_end") return "work_end";
  if (how === "alarm" || how === "snooze_then_switch") return "alarm";
  if (how === "manual") return ratio !== null && ratio < 100 ? "manual_early" : "manual_late";
  return "alarm";
}
/** actual / prescribed as a whole percent, or null when either is missing. */
export function blockPct(b) {
  const p = Number(b?.prescribed_min), a = b?.actual_min;
  if (!(p > 0) || a === null || a === undefined || !Number.isFinite(Number(a))) return null;
  return Math.round((100 * Number(a)) / p);
}
export const isOverrun = (b, pct = OVERRUN_PCT) => { const x = blockPct(b); return x !== null && x > pct; };

/**
 * blocksByDate: { "YYYY-MM-DD": [block, ...] }. Blocks need phase, prescribed_min, actual_min, ended_how (+ optional end_reason).
 * Returns null when no block was logged.
 */
export function summarizePostureWeek(blocksByDate, { overrunPct = OVERRUN_PCT } = {}) {
  const by = {}, overruns = [];
  let total = 0;
  for (const date of Object.keys(blocksByDate || {}).sort()) {
    for (const b of blocksByDate[date] || []) {
      if (!b?.phase) continue;
      total++;
      const ph = (by[b.phase] ||= { blocks: 0, measured_blocks: 0, prescribed_min_total: 0, actual_min_total: 0, ended: { alarm: 0, manual_early: 0, manual_late: 0, sore_early: 0, work_end: 0 }, snoozed_blocks: 0, overruns: 0, longest_overrun_min: 0, early_reasons: {} });
      ph.blocks++;
      ph.ended[endKind(b)]++;
      if ((b.snoozes || 0) > 0) ph.snoozed_blocks++;
      if (endKind(b) === "manual_early") ph.early_reasons[b.end_reason || "not_given"] = (ph.early_reasons[b.end_reason || "not_given"] || 0) + 1;
      const pct = blockPct(b);
      if (pct === null) continue;
      ph.measured_blocks++;
      ph.prescribed_min_total += Number(b.prescribed_min);
      ph.actual_min_total += Number(b.actual_min);
      if (pct > overrunPct) {
        const over = r1(Number(b.actual_min) - Number(b.prescribed_min));
        ph.overruns++;
        ph.longest_overrun_min = Math.max(ph.longest_overrun_min, over);
        overruns.push({ local_date: date, phase: b.phase, prescribed_min: Number(b.prescribed_min), actual_min: r1(Number(b.actual_min)), pct });
      }
    }
  }
  if (!total) return null;
  const phases = {};
  for (const k of [...PHASE_ORDER, ...Object.keys(by).filter((x) => !PHASE_ORDER.includes(x))]) {
    const p = by[k];
    if (!p) continue;
    phases[k] = {
      ...p, prescribed_min_total: r1(p.prescribed_min_total), actual_min_total: r1(p.actual_min_total),
      actual_vs_prescribed_pct: p.prescribed_min_total > 0 ? Math.round((100 * p.actual_min_total) / p.prescribed_min_total) : null,
    };
    if (!Object.keys(phases[k].early_reasons).length) delete phases[k].early_reasons;
  }
  return { overrun_threshold_pct: overrunPct, blocks: total, by_phase: phases, overruns };
}

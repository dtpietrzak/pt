// Weekly export for agents (data-model.md section 6): JSON + markdown. Pure.
import { addDays, isoWeek, weekStart, dayDiff, clone } from "./util.js";
import { exportState, standingRatio, levelById } from "./engine.js";
import { formatDose } from "./dose.js";
import { reliefRangeSummary, reliefLabel } from "./relief.js";
import { summarizePostureWeek } from "./posture-summary.js";
import { painContextLabel } from "./checkins.js";

const SESSION_MODS = new Set(["poor_sleep", "illness", "unusual_load", "missing_morning_checkin", "pause_mode", "easy_dose"]);
const SESSION_KEYS = ["id", "local_date", "started_at", "ended_at", "template", "level_id", "items", "gate_test_ids", "gate_results", "post_workout_checkin_id", "status", "tests", "modifiers", "probation"];
const PROFILE_KEYS = ["name", "timezone", "body_weight_lb", "sports", "equipment", "baselines", "notify", "settings"];
/** A weekly frequency as a whole count: a number, or the low end of a range string like "2-3" or "5-6". */
export function weeklyCount(v, fallback = 0) {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.round(v));
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
/** One copy per session id (a session synced twice must count once); the latest-ended copy wins. */
function dedupeSessions(sessions) {
  const byId = new Map();
  for (const s of sessions || []) {
    const key = s.id || `${s.local_date || ""}:${s.template || ""}:${s.started_at || ""}`;
    const prev = byId.get(key);
    if (!prev || String(s.ended_at || "") >= String(prev.ended_at || "")) byId.set(key, s);
  }
  return [...byId.values()];
}
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

export function weekRange(anyDate) {
  const start = weekStart(anyDate);
  return { start, end: addDays(start, 6) };
}
export function exportStem(start) {
  const { year, week } = isoWeek(start);
  return `pt-export-${year}-W${String(week).padStart(2, "0")}`;
}

/**
 * buildExport(input) -> { json, markdown, stem }
 * input: { start, end, now, appVersion, config, levels, hashes:{levels_sha256, exercises_sha256}, profile, sport,
 *          stateStart, stateEnd, checkins, evals, sessions, days, daily, decisionLog, patchLog, userNotes, agentBrief }
 */
export function buildExport(i) {
  const inWeek = (d) => d >= i.start && d <= i.end;
  const lastDay = i.end < i.today ? i.end : i.today;
  const checkins = i.checkins.filter((c) => inWeek(c.local_date)).sort((a, b) => (a.ts < b.ts ? -1 : 1));
  const sessions = dedupeSessions(i.sessions).filter((s) => inWeek(s.local_date)).sort((a, b) => (a.local_date < b.local_date ? -1 : 1)).map((s) => {
    const d = pick(clone(s), SESSION_KEYS);
    if (d.modifiers) d.modifiers = d.modifiers.filter((m) => SESSION_MODS.has(m));
    if (d.status === "pending") d.status = "provisional";
    // Spell out what was prescribed for each item (the rung stored on the session), so the log is self-contained.
    const lv = levelById(i.levels, s.level_id);
    d.items = (d.items || []).map((it) => {
      const def = lv?.items.find((x) => x.item_key === it.item_key);
      const dose = def?.rungs?.[it.prescribed_rung];
      const ex = i.exercises?.exercises?.find((e) => e.id === def?.exercise_id);
      return {
        ...it,
        ...(ex?.name ? { name: ex.name } : {}),
        ...(def?.block ? { block: def.block } : {}),
        ...(dose ? { prescribed: dose, prescribed_text: formatDose(dose, def, i.profile) } : {}),
        ...(def?.rest_s ? { rest_s: def.rest_s } : {}),
      };
    });
    return d;
  });
  const days = [];
  for (let d = i.start; d <= lastDay; d = addDays(d, 1)) {
    const log = i.days[d] || {};
    const st = i.daily[d];
    const ev = checkins.filter((c) => c.type === "evening" && c.local_date === d).pop();
    const doc = { local_date: d, level_id: log.level_id || i.stateEnd.level_id, checklist: log.checklist || [] };
    const walk = Math.max(log.walk_min ?? 0, ev?.data?.walk_min ?? 0);
    if (walk) doc.walk_min = walk;
    days.push(doc);
  }
  const mornings = checkins.filter((c) => c.type === "morning"), evenings = checkins.filter((c) => c.type === "evening");
  const gateRows = sessions.filter((s) => s.template === "gate_test").flatMap((s) => (s.gate_results || []).map((g) => ({ date: s.local_date, ...g, status: i.stateEnd.gate_tests?.[g.test_id]?.status || null })));
  const blocksByDate = {};
  for (let d = i.start; d <= lastDay; d = addDays(d, 1)) {
    const fromLog = i.postureBlocks?.[d];
    const ev = checkins.filter((c) => c.type === "evening" && c.local_date === d && c.data?.posture_cycle?.actual_blocks?.length).pop();
    const bl = fromLog?.length ? fromLog : ev?.data.posture_cycle.actual_blocks;
    if (bl?.length) blocksByDate[d] = bl;
  }
  for (const d of days) if (blocksByDate[d.local_date]) d.posture_blocks = blocksByDate[d.local_date];
  const posture = summarizePostureWeek(blocksByDate);
  const summary = {
    level_start: i.stateStart.level_id, level_end: i.stateEnd.level_id,
    trend: {
      morning_stiffness_min: mornings.filter((c) => typeof c.data.stiffness_min === "number").map((c) => c.data.stiffness_min),
      morning_pain: mornings.map((c) => c.data.pain_on_waking),
      woke_from_pain_count: mornings.filter((c) => typeof c.data.woke_from_pain_count === "number").map((c) => c.data.woke_from_pain_count),
      evening_pain_peak: evenings.map((c) => c.data.pain_peak_today),
      first_pressure_h: evenings.map((c) => c.data.standing?.first_pressure_h ?? null),
      first_sitting_pressure_min: evenings.map((c) => c.data.sitting?.first_pressure_min ?? null),
      stand_block_min: evenings.map((c) => c.data.posture_cycle?.stand_prescribed_min).filter((v) => typeof v === "number"),
      sit_block_min: evenings.map((c) => c.data.posture_cycle?.sit_prescribed_min).filter((v) => typeof v === "number"),
      sleep_hours: mornings.filter((c) => typeof c.data.sleep_hours === "number").map((c) => c.data.sleep_hours),
    },
    observations: observationCounts({ mornings, evenings }),
    trend_status: {
      first_pressure_h: evenings.map((c) => pressureStatus(c.data.standing?.first_pressure_h, c.data.standing)),
      first_sitting_pressure_min: evenings.map((c) => pressureStatus(c.data.sitting?.first_pressure_min, c.data.sitting)),
    },
    ...(posture ? { posture_cycle: posture } : {}),
    gate_tests: gateRows,
    relief: { kind: "unplanned_relief", ...reliefRangeSummary(i.days || {}, i.start, lastDay) },
  };
  const stem = exportStem(i.start);
  const profile = pick(clone(i.profile), PROFILE_KEYS);
  const notes = [i.sport ? `Sport: ${i.sport}.` : "", i.userNotes || ""].filter(Boolean).join("\n");
  const json = {
    schema_version: "1.0", kind: "pt-weekly-export",
    meta: {
      export_id: `${stem.replace("pt-export-", "")}-${i.now.slice(0, 19).replace(/[-:T]/g, "")}`,
      week_start: i.start, week_end: i.end, generated_at: i.now, timezone: "America/Chicago",
      app_version: i.appVersion, plan_version: i.levels.plan_version ?? 1,
      levels_sha256: i.hashes.levels_sha256, exercises_sha256: i.hashes.exercises_sha256, config_version: i.config.config_version,
      export_revision: 2,
      ...(i.hashes.tests_sha256 ? { tests_sha256: i.hashes.tests_sha256 } : {}),
      ...(i.hashes.profile_sha256 ? { profile_sha256: i.hashes.profile_sha256 } : {}),
      ...(i.hashes.posture_cycle_sha256 ? { posture_cycle_sha256: i.hashes.posture_cycle_sha256 } : {}),
    },
    profile,
    state_start: exportState(i.stateStart), state_end: exportState(i.stateEnd),
    summary, days, sessions, checkins: clone(checkins),
    user_notes: notes, markdown_summary_file: `${stem}.md`,
    agent_brief: i.agentBrief,
  };
  return { json, markdown: renderMarkdown(json, i), stem };
}

/**
 * How many readings sit behind each trend. `of` = check-ins of that type; `recorded` = ones with a real number;
 * `censored` = "no pressure all day" (a measurement, not a zero); `not_recorded` = nothing entered. Never counted as 0.
 */
export function observationCounts({ mornings, evenings }) {
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const plain = (list, get) => { const rec = list.filter((c) => num(get(c))).length; return { of: list.length, recorded: rec, not_recorded: list.length - rec }; };
  const pressure = (get) => {
    let recorded = 0, censored = 0;
    for (const c of evenings) { const m = get(c); if (num(m?.first)) recorded++; else if (m?.censored) censored++; }
    return { of: evenings.length, recorded, censored, not_recorded: evenings.length - recorded - censored };
  };
  return {
    morning_pain: plain(mornings, (c) => c.data.pain_on_waking),
    morning_stiffness_min: plain(mornings, (c) => c.data.stiffness_min),
    woke_from_pain_count: plain(mornings, (c) => c.data.woke_from_pain_count),
    sleep_hours: plain(mornings, (c) => c.data.sleep_hours),
    evening_pain_peak: plain(evenings, (c) => c.data.pain_peak_today),
    first_pressure_h: pressure((c) => (c.data.standing ? { first: c.data.standing.first_pressure_h, censored: c.data.standing.censored === true || c.data.standing.first_pressure_h === null } : null)),
    first_sitting_pressure_min: pressure((c) => (c.data.sitting ? { first: c.data.sitting.first_pressure_min, censored: c.data.sitting.censored === true || c.data.sitting.first_pressure_min === null } : null)),
  };
}
const pressureStatus = (v, o) => (typeof v === "number" && Number.isFinite(v) ? "recorded" : o && (o.censored === true || v === null) ? "no_pressure" : "not_recorded");
/** One trend entry as text: a number, "no pressure" for censored, "not recorded" for nothing. */
export const trendCell = (v, status) => (status === "censored" ? "no pressure" : v === null || v === undefined ? "not recorded" : String(v));

const NR = "not recorded";
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : NR);
const PHASE = { stand: "Stand", walk: "Walk", sit: "Sit", decompress: "Decompress" };
const pressure = (o, key, unit) => (typeof o?.[key] === "number" ? `${o[key]} ${unit}` : o && (o.censored === true || o[key] === null) ? "no pressure" : NR);

/** Plain per-day record. No targets, verdicts or status colours: only what was entered or measured. */
export function renderMarkdown(x, i) {
  const e = x.state_end;
  const L = [];
  L.push(`# PT log: ${x.meta.week_start} to ${x.meta.week_end}`, "");
  L.push("> Self-management log, not medical advice. Generated by pt.davidp.dev. Values are as entered; \"not recorded\" means nothing was entered (never 0).", "");
  L.push(`- Level: ${x.summary.level_start} at start, ${x.summary.level_end} at end · mode: ${e.mode} · plan v${x.meta.plan_version}`);
  L.push(`- Baselines: stiffness ${e.baselines.stiffness_min} min, standing ${e.baselines.standing_h} h, sitting ${e.baselines.sitting_min ?? "-"} min, rest pain ${e.baselines.pain_rest ?? "-"}`);
  if (i.sport) L.push(`- Sport goal: ${i.sport}`);
  const reliefByDay = Object.fromEntries((x.summary.relief?.by_day || []).map((d) => [d.local_date, d.total]));
  for (const d of x.days) {
    L.push("", `## ${d.local_date}`, "");
    const cks = x.checkins.filter((c) => c.local_date === d.local_date);
    if (!cks.length) L.push("- Check-ins: none");
    for (const c of cks.filter((c) => c.type === "morning")) {
      const m = c.data || {};
      L.push(`- Morning: pain on waking ${num(m.pain_on_waking)} · stiffness ${num(m.stiffness_min)} min · sleep ${num(m.sleep_hours)} h · sore flipping over at night ${num(m.woke_from_pain_count)}`);
    }
    for (const c of cks.filter((c) => c.type === "evening")) {
      const v = c.data || {};
      L.push(`- Evening: pain peak ${num(v.pain_peak_today)} · standing first pressure ${pressure(v.standing, "first_pressure_h", "h")} · sitting first pressure ${pressure(v.sitting, "first_pressure_min", "min")}`);
    }
    L.push(`- Walking: ${d.walk_min ?? NR} min`);
    for (const c of cks) if (c.data?.pain_context?.length) L.push(`- Pain increase possibly from (${c.type}): ${c.data.pain_context.map(painContextLabel).join(", ")}`);
    for (const s of x.sessions.filter((s) => s.local_date === d.local_date)) {
      const t = s.tests || {};
      const mins = s.started_at && s.ended_at ? Math.round((new Date(s.ended_at) - new Date(s.started_at)) / 60000) : null;
      L.push(`- Session: ${s.template} · level ${s.level_id} · ${s.started_at ? s.started_at.slice(11, 16) : "?"}–${s.ended_at ? s.ended_at.slice(11, 16) : "?"}${mins !== null ? ` (${mins} min)` : ""}${s.modifiers?.length ? ` · modifiers: ${s.modifiers.join(", ")}` : ""} · test results: exercise ${t.exercise || "-"}, recovery ${t.recovery || "-"}, functional ${t.functional || "-"}`);
      for (const it of s.items || []) {
        const act = it.actual ? ` · actual ${formatDose(it.actual, { per_side: false })}` : "";
        L.push(`  - ${it.name || it.item_key}${it.block ? ` [${it.block}]` : ""}: prescribed ${it.prescribed_text || `rung ${it.prescribed_rung}`}${it.rest_s ? `, rest ${it.rest_s} s` : ""} · ${it.completed ? "completed as prescribed" : it.skipped ? "skipped" : "not completed"}${act}`);
      }
      for (const g of s.gate_results || []) L.push(`  - gate test ${g.test_id}: ${g.value}`);
    }
    const done = d.checklist.filter((c) => c.done).map((c) => c.item_key), notDone = d.checklist.filter((c) => !c.done).map((c) => c.item_key);
    L.push(d.checklist.length ? `- Checklist: done [${done.join(", ")}] · not done [${notDone.join(", ")}]` : "- Checklist: none");
    for (const f of (i.days?.[d.local_date]?.pain_flags || [])) L.push(`- Pain flagged: ${f.item_key || f.session_key || "workout"}`);
    if (d.posture_blocks?.length) {
      L.push("- Work timer blocks (planned → actual min, how it ended):");
      for (const b of d.posture_blocks) L.push(`  - ${PHASE[b.phase] || b.phase}: ${num(Number(b.prescribed_min))} → ${num(Number(b.actual_min))}, ${b.ended_how || NR}${b.end_reason ? ` (${String(b.end_reason).replace(/_/g, " ")})` : ""}`);
    }
    if (reliefByDay[d.local_date]) L.push(`- Unplanned relief logged: ${reliefByDay[d.local_date]}`);
    for (const c of cks) if (c.oddities || c.oddity_tags?.length) L.push(`- Note (${c.type}): ${c.oddities || ""}${c.oddity_tags?.length ? ` [${c.oddity_tags.join(", ")}]` : ""}`);
  }
  if (x.user_notes) L.push("", "## Export notes", "", x.user_notes.replace(/\n/g, " "));
  L.push("", "## Reply format", "");
  L.push("- May propose a structured patch against `levels.json`, `exercises.json`, `tests.json` and app change requests.");
  L.push("- May not touch safety thresholds, red-flag texts, the morning window, decision state, or add loaded flexion; red flags mean see a clinician.");
  L.push(`- Reply with ONE JSON document (kind \`pt-plan-patch\`) based on meta: plan_version ${x.meta.plan_version}, levels_sha256 \`${x.meta.levels_sha256}\`, exercises_sha256 \`${x.meta.exercises_sha256}\`.`);
  L.push("");
  return L.join("\n");
}

/** Pull a pt-plan-patch JSON document out of pasted text (plain JSON, or JSON plus trailing markdown, or a fenced block). */
export function extractPatch(text) {
  const raw = String(text || "").trim();
  if (!raw) return { ok: false, error: "Nothing to read." };
  const fences = [...raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1].trim());
  const candidates = [...fences];
  const brace = raw.indexOf("{");
  if (brace >= 0) candidates.push(raw.slice(brace));
  candidates.push(raw);
  let lastErr = "";
  for (const c of candidates) {
    const obj = parseJsonLoose(c);
    if (!obj) {
      try { JSON.parse(c); } catch (e) { lastErr = e.message; }
      continue;
    }
    if (obj.kind === "pt-plan-patch" || (obj.schema_version && obj.documents && obj.base)) return { ok: true, patch: obj };
    lastErr = "That JSON is not a plan patch (kind should be pt-plan-patch).";
  }
  return { ok: false, error: lastErr ? `Not valid JSON: ${lastErr}` : "Couldn't find a plan-patch JSON document." };
}
function parseJsonLoose(s) {
  try { return JSON.parse(s); } catch { /* fall through and take the first balanced object */ }
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{") { if (depth === 0) start = i; depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        try { return JSON.parse(s.slice(start, i + 1)); } catch { start = -1; }
      }
    }
  }
  return null;
}

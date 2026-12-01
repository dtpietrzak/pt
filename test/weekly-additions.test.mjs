// Pain context on check-ins, planned-vs-actual Work timer, "not recorded" in trends, missed-session reasons.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildCheckIn, formFromCheckIn, eveningTrend, cleanPainContext, PAIN_CONTEXT } from "../public/js/checkins.js";
import { blockPct, endKind, isOverrun, summarizePostureWeek } from "../public/js/posture-summary.js";
import { setPostureConfig, initPostureState, startTimer, switchPhase, postureCheckinData, timerSettings, MIN, chicagoInstant } from "../public/js/posture.js";
import { missedPrompt, plannedPerWeek, cleanMissed, strengthDoneInWeek } from "../public/js/adherence.js";
import { buildExport, observationCounts } from "../public/js/export.js";
import { initState } from "../public/js/engine.js";
import { validate } from "../public/js/schema.js";

const j = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const S = (n) => j(`../public/data/schemas/${n}.schema.json`);
const levels = j("../public/data/levels.json"), config = j("../public/data/decision-config.json"), cfg = j("../public/data/posture-cycle.json");
const profile = j("../public/data/profile.json"), brief = j("../public/data/agent-brief.json"), hashes = j("../public/data/hashes.json");
setPostureConfig(cfg);

const NOW = new Date("2026-12-01T09:00:00-06:00");
const morning = (f, extra = {}) => buildCheckIn("morning", { pain: 3, stiffness_min: 20, sleep_quality: 3, woke: 0, window_ok: true, ...f }, { now: NOW, id: "M1", ...extra });

// ---------------------------------------------------------------- 1. pain context
test("pain_context is saved only when ticked, in menu order, and validates against the check-in schema", () => {
  const rec = morning({ pain_context: ["lifting", "after_exercise", "bogus", "lifting"] });
  assert.deepEqual(rec.data.pain_context, ["after_exercise", "lifting"]);
  assert.deepEqual(validate(S("checkin"), rec).errors, []);
  for (const t of ["evening", "night"]) {
    const r = buildCheckIn(t, { pain: 4, pain_context: ["unsure"] }, { now: NOW, id: t });
    assert.deepEqual(r.data.pain_context, ["unsure"]);
    assert.deepEqual(validate(S("checkin"), r).errors, [], t);
  }
  assert.equal("pain_context" in morning({}).data, false, "untouched means absent");
  assert.equal("pain_context" in morning({ pain_context: [] }).data, false);
  assert.equal(PAIN_CONTEXT.length, 6);
  assert.deepEqual(cleanPainContext(undefined), []);
});

test("editing a check-in keeps its pain context, and older check-ins without it still load", () => {
  const rec = morning({ pain_context: ["poor_sleep", "unsure"] });
  const f = formFromCheckIn(rec);
  assert.deepEqual(f.pain_context, ["poor_sleep", "unsure"]);
  assert.deepEqual(morning({ ...f }, { existing: rec }).data.pain_context, ["poor_sleep", "unsure"]);
  const old = morning({});
  assert.equal(formFromCheckIn(old).pain_context, undefined);
  assert.deepEqual(validate(S("checkin"), old).errors, []);
});

// ---------------------------------------------------------------- 2. Work timer planned vs actual
const blk = (phase, prescribed_min, actual_min, ended_how, extra = {}) => ({ phase, prescribed_min, actual_min, ended_how, snoozes: 0, ...extra });

test("endKind separates alarm completions from early and late manual switches", () => {
  assert.equal(endKind(blk("stand", 40, 40.2, "alarm")), "alarm");
  assert.equal(endKind(blk("stand", 40, 44, "snooze_then_switch", { snoozes: 1 })), "alarm");
  assert.equal(endKind(blk("stand", 40, 25, "manual")), "manual_early");
  assert.equal(endKind(blk("stand", 40, 41, "manual")), "manual_late");
  assert.equal(endKind(blk("sit", 20, 5, "sore_early")), "sore_early");
  assert.equal(endKind(blk("sit", 20, 12, "work_end")), "work_end");
});

test("overruns are blocks above 150% of plan (more than 50% over)", () => {
  assert.equal(blockPct(blk("stand", 40, 49.5, "alarm")), 124);
  assert.equal(isOverrun(blk("stand", 40, 49.5, "alarm")), false);
  assert.equal(isOverrun(blk("stand", 40, 60, "alarm")), false, "exactly 150% is not over the line");
  assert.equal(isOverrun(blk("stand", 40, 103.5, "alarm")), true);
  assert.equal(isOverrun(blk("sit", 20, 54.7, "alarm")), true);
  assert.equal(blockPct({ phase: "sit", actual_min: 5 }), null, "no prescribed minutes means no percentage");
  assert.equal(blockPct({ phase: "sit", prescribed_min: 20, actual_min: null }), null);
});

test("summarizePostureWeek totals planned vs actual per phase and lists the overruns", () => {
  const nov30 = [blk("stand", 40, 49.5, "alarm"), blk("stand", 40, 103.5, "alarm"), blk("sit", 20, 54.7, "alarm"), blk("sit", 20, 12, "manual", { end_reason: "interrupted" }), blk("sit", 20, 10, "manual"), blk("decompress", 5, 5, "alarm")];
  const sum = summarizePostureWeek({ "2026-11-30": nov30, "2026-12-01": [blk("stand", 40, 20, "sore_early")] });
  assert.equal(sum.blocks, 7);
  const st = sum.by_phase.stand;
  assert.equal(st.blocks, 3);
  assert.equal(st.prescribed_min_total, 120);
  assert.equal(st.actual_min_total, 173);
  assert.equal(st.actual_vs_prescribed_pct, 144);
  assert.deepEqual(st.ended, { alarm: 2, manual_early: 0, manual_late: 0, sore_early: 1, work_end: 0 });
  assert.equal(st.overruns, 1);
  assert.equal(st.longest_overrun_min, 63.5);
  const sit = sum.by_phase.sit;
  assert.equal(sit.ended.manual_early, 2);
  assert.deepEqual(sit.early_reasons, { interrupted: 1, not_given: 1 });
  assert.deepEqual(sum.overruns.map((o) => [o.local_date, o.phase, o.actual_min, o.pct]), [["2026-11-30", "stand", 103.5, 259], ["2026-11-30", "sit", 54.7, 274]]);
  assert.deepEqual(Object.keys(sum.by_phase), ["stand", "sit", "decompress"], "phase order");
  assert.equal(summarizePostureWeek({}), null);
  assert.equal(summarizePostureWeek({ "2026-11-30": [] }), null);
});

test("ending a block early by hand can store a reason, and only a known one", () => {
  const settings = timerSettings({}, cfg);
  const doses = initPostureState(cfg, "L1");
  const t0 = chicagoInstant("2026-12-02", "10:00");
  const started = startTimer(doses, t0, { cfg, settings });
  const t1 = switchPhase(started, t0 + 10 * MIN, doses, "manual", cfg, null, "needed_to_move");
  assert.equal(t1.blocks[0].end_reason, "needed_to_move");
  assert.equal(t1.blocks[0].ended_how, "manual");
  assert.equal(switchPhase(started, t0 + 10 * MIN, doses, "manual", cfg, null, "made_up").blocks[0].end_reason, undefined);
  assert.equal(switchPhase(started, t0 + 10 * MIN, doses, "manual", cfg).blocks[0].end_reason, undefined, "skippable");
  const pc = postureCheckinData(t1.blocks, t1.early_switches, doses);
  assert.equal(pc.actual_blocks[0].end_reason, "needed_to_move");
  const ev = { type: "evening", id: "E1", ts: "2026-12-02T19:00:00-06:00", local_date: "2026-12-02", session_id: null, red_flags: {}, anything_new_or_scary: false,
    data: { pain_peak_today: 1, forced_rest_count: 0, activity_limited: false, hip_shift: false, symptoms: { pain_now: 1, sharp_electrical: false, leg_symptoms: "none", numbness_tingling: false }, posture_cycle: pc } };
  assert.deepEqual(validate(S("checkin"), ev).errors, []);
});

// ---------------------------------------------------------------- 3. not recorded
const ev = (date, data) => ({ type: "evening", id: `E${date}`, ts: `${date}T19:00:00-06:00`, local_date: date, session_id: null, data: { pain_peak_today: 2, forced_rest_count: 0, activity_limited: false, hip_shift: false, symptoms: { pain_now: 2, sharp_electrical: false, leg_symptoms: "none", numbness_tingling: false }, ...data } });

test("eveningTrend tells a number, 'none' (no pressure all day) and not recorded apart; never 0", () => {
  const rows = eveningTrend([
    ev("2026-11-30", { standing: { first_pressure_h: 4.5 }, sitting: { first_pressure_min: 25 } }),
    ev("2026-12-01", { standing: { first_pressure_h: null, censored: true } }),
    ev("2026-12-02", {}),
  ]);
  assert.deepEqual(rows.map((r) => r.standing_h), [4.5, "none", null]);
  assert.deepEqual(rows.map((r) => r.sitting_min), [25, null, null]);
});

test("observationCounts counts real readings, censored ones and missing ones separately", () => {
  const evenings = [ev("2026-11-30", { standing: { first_pressure_h: 4.5 } }), ev("2026-12-01", { standing: { first_pressure_h: null, censored: true } }), ev("2026-12-02", {})];
  const mornings = [{ type: "morning", data: { pain_on_waking: 0, stiffness_min: 0, woke_from_pain_count: 0 } }, { type: "morning", data: { pain_on_waking: 3 } }];
  const o = observationCounts({ mornings, evenings });
  assert.deepEqual(o.first_pressure_h, { of: 3, recorded: 1, censored: 1, not_recorded: 1 });
  assert.deepEqual(o.first_sitting_pressure_min, { of: 3, recorded: 0, censored: 0, not_recorded: 3 });
  assert.deepEqual(o.morning_pain, { of: 2, recorded: 2, not_recorded: 0 });
  assert.deepEqual(o.morning_stiffness_min, { of: 2, recorded: 1, not_recorded: 1 }, "a true 0 counts; a blank does not");
  assert.deepEqual(o.sleep_hours, { of: 2, recorded: 0, not_recorded: 2 });
});

// ---------------------------------------------------------------- export, end to end
function exportWith({ checkins, postureBlocks = {}, missedReasons = {}, sessions = [] }) {
  const start = "2026-11-30";
  const state = initState(levels, "L1", { now: "2026-11-30T07:00:00-06:00", baselines: profile.baselines });
  return buildExport({
    start, end: "2026-12-06", today: "2026-12-02", now: "2026-12-02T16:00:00-06:00", appVersion: "test", config, levels,
    hashes: { levels_sha256: hashes.levels_sha256, exercises_sha256: hashes.exercises_sha256, tests_sha256: hashes.tests_sha256, profile_sha256: hashes.profile_sha256, posture_cycle_sha256: hashes.posture_cycle_sha256 },
    profile, sport: "", stateStart: state, stateEnd: state, checkins, evals: {}, sessions, allSessions: sessions, days: {}, daily: {},
    postureBlocks, missedReasons, decisionLog: [], patchLog: [], userNotes: "", agentBrief: brief,
  });
}

test("the weekly export shows 'not recorded', n per trend, pain context, Work-timer planned vs actual and missed reasons", () => {
  const m = morning({ pain: 3, pain_context: ["after_exercise", "lifting"] }, { id: "M1" });
  m.local_date = "2026-12-01";
  const e1 = ev("2026-11-30", { standing: { first_pressure_h: 4.5 }, posture_cycle: { work_mode_used: true, stand_prescribed_min: 40, sit_prescribed_min: 20, actual_blocks: [{ phase: "stand", prescribed_min: 40, actual_min: 103.5, ended_how: "alarm" }] } });
  const e2 = ev("2026-12-01", {});
  const out = exportWith({ checkins: [m, e1, e2], missedReasons: { "2026-11-30": { reasons: ["symptoms", "time"] } } });
  assert.deepEqual(validate(S("weekly-export"), out.json).errors, []);
  const s = out.json.summary;
  assert.equal(out.json.meta.export_revision, 2);
  assert.deepEqual(s.pain_context_counts, { after_exercise: 1, lifting: 1 });
  assert.deepEqual(s.observations.first_pressure_h, { of: 2, recorded: 1, censored: 0, not_recorded: 1 });
  assert.deepEqual(s.trend_status.first_pressure_h, ["recorded", "not_recorded"]);
  assert.equal(s.posture_cycle.by_phase.stand.overruns, 1, "falls back to the evening check-in's actual_blocks");
  assert.equal(s.strength_sessions_missed, 1);
  assert.deepEqual(s.missed_session_reasons, ["symptoms", "time"]);
  const md = out.markdown;
  assert.match(md, /standing first pressure h \(n=1 of 2\): \[4\.5, not recorded\]/);
  assert.match(md, /## Work timer: planned vs actual/);
  assert.match(md, /2026-11-30 Stand: 103\.5 min of 40 planned \(259%\)/);
  assert.match(md, /missed 1: Symptoms, Time constraints/);
  assert.match(md, /What David said might have caused a pain increase/);
  assert.match(md, /After exercise, Lifting/);
  assert.doesNotMatch(md, /first pressure h[^\n]*\b0\b/, "a missing reading is never a 0");
});

test("posture blocks from the timer log win over the evening check-in, and an empty week leaves the section out", () => {
  const e1 = ev("2026-11-30", { posture_cycle: { work_mode_used: true, actual_blocks: [{ phase: "stand", prescribed_min: 40, actual_min: 30, ended_how: "alarm" }] } });
  const withLog = exportWith({ checkins: [e1], postureBlocks: { "2026-11-30": [blk("stand", 40, 41, "alarm"), blk("sit", 20, 9, "manual", { end_reason: "task_done" })] } });
  assert.equal(withLog.json.summary.posture_cycle.blocks, 2);
  assert.deepEqual(withLog.json.summary.posture_cycle.by_phase.sit.early_reasons, { task_done: 1 });
  assert.deepEqual(validate(S("weekly-export"), withLog.json).errors, []);
  const none = exportWith({ checkins: [] });
  assert.equal("posture_cycle" in none.json.summary, false);
  assert.match(none.markdown, /No Work-timer blocks recorded this week/);
  assert.equal("missed_session_reasons" in none.json.summary, false);
  assert.match(none.markdown, /reason not recorded/);
  assert.deepEqual(validate(S("weekly-export"), none.json).errors, []);
});

// ---------------------------------------------------------------- 4. missed sessions
const L = { frequency: { strength_sessions_per_week: 2 } };
const sess = (date, template = "strength_A") => ({ id: `S${date}${template}`, template, local_date: date });
const open = { hasData: () => true };

test("plannedPerWeek reads a number or the low end of a range, and nothing when absent", () => {
  assert.equal(plannedPerWeek(L), 2);
  assert.equal(plannedPerWeek({ frequency: { strength_sessions_per_week: "2-3" } }), 2);
  assert.equal(plannedPerWeek({ frequency: { strength_sessions_per_week: 0 } }), null);
  assert.equal(plannedPerWeek({}), null);
});

test("missedPrompt asks about a short last week, and about this week only from Saturday", () => {
  // 2026-12-02 is a Wednesday; last week is Mon 2026-11-23..Sun 11-29
  const p = missedPrompt({ today: "2026-12-02", sessions: [sess("2026-11-24")], level: L, ...open });
  assert.deepEqual([p.week_start, p.planned, p.done, p.missed, p.last], ["2026-11-23", 2, 1, 1, true]);
  assert.equal(missedPrompt({ today: "2026-12-02", sessions: [sess("2026-11-24"), sess("2026-11-26", "strength_B")], level: L, ...open }), null, "met the plan");
  assert.equal(missedPrompt({ today: "2026-12-02", sessions: [], level: L, hasData: () => false }), null, "no data that week");
  assert.equal(missedPrompt({ today: "2026-12-02", sessions: [], level: L, saved: { "2026-11-23": { skipped: true } }, ...open }), null, "answered or skipped");
  assert.equal(missedPrompt({ today: "2026-12-02", sessions: [], level: {}, ...open }), null, "no strength target");
  const sat = missedPrompt({ today: "2026-12-05", sessions: [], level: L, saved: { "2026-11-23": { reasons: ["forgot"] } }, ...open });
  assert.deepEqual([sat.week_start, sat.last], ["2026-11-30", false]);
  assert.equal(missedPrompt({ today: "2026-12-03", sessions: [], level: L, saved: { "2026-11-23": { reasons: ["forgot"] } }, ...open }), null, "this week isn't over yet");
});

test("missed reasons are the five agreed ones, and duplicate sessions count once", () => {
  assert.deepEqual(cleanMissed(["other", "forgot", "nope", "symptoms", "not_scheduled", "time"]), ["not_scheduled", "symptoms", "time", "forgot", "other"]);
  assert.equal(strengthDoneInWeek([sess("2026-11-24"), sess("2026-11-24"), { ...sess("2026-11-25", "conditioning") }], "2026-11-23"), 1);
});

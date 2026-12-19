// Tests for the simplified progression and phase-gating rules (Dec 2026):
// 1. Missing check-ins & low sleep quality never block credit; Relief stays tracking-only.
// 2. Independent 2-completion rung advances across strength, core, walking (checkbox), conditioning; no 3-item cap.
// 3. R17 pain-flag hold / 2-consecutive step-back and orange/red flare safety regressions kept, with plain hold reasons.
// 4. Always-visible self-paced gate tests with next-day confirmation (green/yellow morning OR manual next-day confirm).
// 5. Idempotent one-time retroactive re-score migration for legacy (v1) states.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initState, runEngine, levelById, RULES_VERSION } from "../public/js/engine.js";
import { evaluate, recordGate, confirmGates, buildSession } from "../public/js/pipeline.js";
import { levelStatus, gateEligibility, confirmableGates, gateResult, buildGateSession } from "../public/js/status.js";
import { buildCheckIn, eveningFromLogs, noFlags } from "../public/js/checkins.js";
import { newReliefEntry, forcedRestFromReliefLogs } from "../public/js/relief.js";

const j = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const levels = j("../public/data/levels.json");
const tests = j("../public/data/tests.json");
const config = j("../public/data/decision-config.json");
const profile = j("../public/data/profile.json");
const docs = { levels, tests, config };
const B = profile.baselines;
const at = (d, hm) => new Date(`${d}T${hm}:00-06:00`);
const T = (id) => tests.tests.find((t) => t.id === id);
const exitTest = (lv, id) => levelById(levels, lv).exit.tests.find((t) => t.test_id === id);
const f0 = { leg: "none", flags: noFlags() };
let seq = 0;
const ci = (type, f, when, x = {}) => buildCheckIn(type, { ...f0, ...f }, { now: when, id: `SP${++seq}`, ...x });

function memStore() {
  const m = { kv: new Map(), checkins: new Map(), sessions: new Map(), log: new Map(), days: new Map() };
  const keyOf = { checkins: "id", sessions: "id", log: "id", days: "local_date" };
  return {
    async get(s, k) { return m[s].get(k); },
    async all(s) { return [...m[s].values()]; },
    async put(s, v) { m[s].set(v[keyOf[s]], structuredClone(v)); return v; },
    async kvGet(k) { return m.kv.get(k); },
    async kvSet(k, v) { m.kv.set(k, structuredClone(v)); },
  };
}

test("missing check-ins and poor sleep never block strength or conditioning credit, and all 5 items advance with no 3-item cap", async () => {
  const store = memStore();
  const state = initState(levels, "L1", { now: "2026-12-01T07:00:00-06:00", baselines: B });
  await store.kvSet("state", state);
  const L1 = levelById(levels, "L1");
  const strengthA = L1.items.filter((i) => i.block === "strength_A");
  assert.equal(strengthA.length, 5);

  // Session 1: ZERO check-ins at all (no morning, no post-workout, no evening, no next-morning)
  const s1 = buildSession({
    id: "S1", template: "strength_A", state,
    items: strengthA.map((i) => ({ item_key: i.item_key, rung: 0, completed: true })),
    now: at("2026-12-01", "17:00"),
  });
  await store.put("sessions", s1);
  let r = await evaluate(store, docs, profile, { now: at("2026-12-01", "17:05") });
  for (const it of strengthA) {
    assert.equal(r.state.item_state[it.item_key].rung, 0);
    assert.equal(r.state.item_state[it.item_key].clean_exposures, 1);
  }
  const st1 = levelStatus(r.state, levels, config, tests);
  for (const it of strengthA) {
    const row = st1.rows.find((x) => x.key === it.item_key);
    assert.equal(row.exposures, 1);
    assert.equal(row.needed, 2);
  }

  // Session 2: poor sleep logged on morning (4 hours, quality 1), still no post-workout/evening/next-morning
  await store.put("checkins", ci("morning", { pain: 1, stiffness_min: 25, sleep_hours: 4, sleep_quality: 1 }, at("2026-12-03", "08:00")));
  const s2 = buildSession({
    id: "S2", template: "strength_A", state: r.state,
    items: strengthA.map((i) => ({ item_key: i.item_key, rung: 0, completed: true })),
    now: at("2026-12-03", "17:00"),
  });
  await store.put("sessions", s2);
  r = await evaluate(store, docs, profile, { now: at("2026-12-03", "17:05") });
  // ALL 5 items advance +1 rung (no 3-item cap!) and reset exposures to 0
  for (const it of strengthA) {
    assert.equal(r.state.item_state[it.item_key].rung, 1, `${it.item_key} should advance`);
    assert.equal(r.state.item_state[it.item_key].clean_exposures, 0);
  }
});

test("conditioning exercises advance independently after 2 clean completions without check-ins", async () => {
  const store = memStore();
  const state = initState(levels, "L4", { now: "2026-12-01T07:00:00-06:00", baselines: B });
  await store.kvSet("state", state);
  const L4 = levelById(levels, "L4");
  const cond = L4.items.filter((i) => i.block === "conditioning" && i.target_rung > i.start_rung);
  assert.ok(cond.length >= 1);

  for (const [idx, d] of ["2026-12-01", "2026-12-03"].entries()) {
    const s = buildSession({
      id: `C${idx + 1}`, template: "conditioning", state: await store.kvGet("state"),
      items: cond.map((i) => ({ item_key: i.item_key, rung: 0, completed: true })),
      now: at(d, "17:00"),
    });
    await store.put("sessions", s);
    await evaluate(store, docs, profile, { now: at(d, "17:10") });
  }
  const final = await store.kvGet("state");
  for (const it of cond) {
    assert.equal(final.item_state[it.item_key].rung, 1);
    assert.equal(final.item_state[it.item_key].clean_exposures, 0);
  }
});

test("daily core and walking (checkbox without minutes) advance independently after 2 clean days with zero check-ins", async () => {
  const store = memStore();
  const state = initState(levels, "L1", { now: "2026-12-01T07:00:00-06:00", baselines: B });
  await store.kvSet("state", state);
  const L1 = levelById(levels, "L1");
  const core = L1.items.filter((i) => i.block === "daily_core");
  const walk = L1.items.find((i) => i.block === "walking");
  assert.equal(core.length, 4);
  assert.ok(walk);

  // Day 1: check off 2 of 4 core items + walking checkbox (walk_min = 0!), NO check-ins at all
  await store.put("days", {
    local_date: "2026-12-01", level_id: "L1", walk_min: 0,
    checklist: [
      { item_key: core[0].item_key, done: true },
      { item_key: core[1].item_key, done: true },
      { item_key: walk.item_key, done: true },
    ],
  });
  let r = await evaluate(store, docs, profile, { now: at("2026-12-02", "09:00") });
  assert.equal(r.state.item_state[core[0].item_key].clean_exposures, 1);
  assert.equal(r.state.item_state[core[1].item_key].clean_exposures, 1);
  assert.equal(r.state.item_state[core[2].item_key].clean_exposures, 0);
  assert.equal(r.state.item_state[walk.item_key].clean_exposures, 1);

  // Status shows real 1/2 progress for core and walking
  const st1 = levelStatus(r.state, levels, config, tests);
  assert.equal(st1.rows.find((x) => x.key === core[0].item_key).exposures, 1);
  assert.equal(st1.rows.find((x) => x.key === walk.item_key).exposures, 1);

  // Day 2: check off ALL 4 core items + walking checkbox (still walk_min = 0), still NO check-ins
  await store.put("days", {
    local_date: "2026-12-02", level_id: "L1", walk_min: 0,
    checklist: [
      ...core.map((i) => ({ item_key: i.item_key, done: true })),
      { item_key: walk.item_key, done: true },
    ],
  });
  r = await evaluate(store, docs, profile, { now: at("2026-12-03", "09:00") });
  // core[0], core[1], and walk all reach 2/2 and advance +1 rung independently!
  assert.equal(r.state.item_state[core[0].item_key].rung, 1);
  assert.equal(r.state.item_state[core[0].item_key].clean_exposures, 0);
  assert.equal(r.state.item_state[core[1].item_key].rung, 1);
  assert.equal(r.state.item_state[core[1].item_key].clean_exposures, 0);
  assert.equal(r.state.item_state[core[2].item_key].rung, 0);
  assert.equal(r.state.item_state[core[2].item_key].clean_exposures, 1);
  assert.equal(r.state.item_state[walk.item_key].rung, 1);
  assert.equal(r.state.item_state[walk.item_key].clean_exposures, 0);
  assert.equal(r.state.walk.current_min, 25);
});

test("Relief logs stay tracking-only and do not create forced_rest or block progression", async () => {
  const store = memStore();
  const state = initState(levels, "L1", { now: "2026-12-01T07:00:00-06:00", baselines: B });
  await store.kvSet("state", state);
  const L1 = levelById(levels, "L1");
  const core0 = L1.items.find((i) => i.block === "daily_core");

  const day = {
    local_date: "2026-12-01", level_id: "L1",
    checklist: [{ item_key: core0.item_key, done: true }],
    relief_log: [
      newReliefEntry({ exercise_id: "EX_DECOMP_90_90", ts: "2026-12-01T10:00:00-06:00", id: "r1" }),
      newReliefEntry({ exercise_id: "EX_DOOR_HANG", ts: "2026-12-01T14:00:00-06:00", id: "r2" }),
      newReliefEntry({ exercise_id: "EX_INVERSION_TABLE", ts: "2026-12-01T18:00:00-06:00", id: "r3" }),
    ],
  };
  assert.equal(forcedRestFromReliefLogs(day), null);
  const form = eveningFromLogs({ day, blocks: [] }, { pain: 1, leg: "none" });
  assert.equal(form.forced_rest, 0);
  const evCi = ci("evening", { ...form, upright_h: 6, no_pressure: true }, at("2026-12-01", "19:30"));
  assert.equal(evCi.data.forced_rest_count, 0);

  await store.put("days", day);
  await store.put("checkins", evCi);
  const r = await evaluate(store, docs, profile, { now: at("2026-12-02", "09:00") });
  assert.equal(r.daily["2026-12-01"].color, "green");
  assert.equal(r.state.item_state[core0.item_key].clean_exposures, 1);
});

test("R17 pain-flag hold & 2-consecutive step-back (with plain hold reason) and orange flare safety regression", async () => {
  const store = memStore();
  const state = initState(levels, "L1", { now: "2026-12-01T07:00:00-06:00", baselines: B });
  const L1 = levelById(levels, "L1");
  const walk = L1.items.find((i) => i.block === "walking");
  const core0 = L1.items.find((i) => i.block === "daily_core");
  state.item_state[walk.item_key].rung = 1;
  state.walk.current_min = 25;
  state.item_state[core0.item_key].rung = 1;
  await store.kvSet("state", state);

  // Day 1: walk checked off + pain flag -> holds (1st flag), shows plain hold reason on Status
  await store.put("days", {
    local_date: "2026-12-01", level_id: "L1", walk_min: 0,
    checklist: [{ item_key: walk.item_key, done: true }, { item_key: core0.item_key, done: true }],
    pain_flags: [{ id: "pf1", item_key: walk.item_key, ts: "2026-12-01T12:00:00-06:00" }],
  });
  let r = await evaluate(store, docs, profile, { now: at("2026-12-02", "09:00") });
  assert.equal(r.state.item_state[walk.item_key].rung, 1);
  assert.equal(r.state.item_state[walk.item_key].clean_exposures, 0);
  assert.equal(r.state.item_state[core0.item_key].clean_exposures, 1); // unflagged item still got credit!
  const st1 = levelStatus(r.state, levels, config, tests);
  assert.match(st1.rows.find((x) => x.key === walk.item_key).holdReason, /unexpected pain flag/i);

  // Day 2: walk checked off + pain flag again (2nd in a row) -> steps back 1 rung
  await store.put("days", {
    local_date: "2026-12-02", level_id: "L1", walk_min: 0,
    checklist: [{ item_key: walk.item_key, done: true }],
    pain_flags: [{ id: "pf2", item_key: walk.item_key, ts: "2026-12-02T12:00:00-06:00" }],
  });
  r = await evaluate(store, docs, profile, { now: at("2026-12-03", "09:00") });
  assert.equal(r.state.item_state[walk.item_key].rung, 0);
  assert.equal(r.state.walk.current_min, 20);
  assert.match(levelStatus(r.state, levels, config, tests).rows.find((x) => x.key === walk.item_key).holdReason, /stepped back/i);

  // Day 3: orange flare day -> resets exposures & records orange event
  await store.put("checkins", ci("morning", { pain: 6, stiffness_min: 50, sleep_hours: 7, sleep_quality: 3 }, at("2026-12-03", "08:00")));
  await store.put("days", {
    local_date: "2026-12-03", level_id: "L1",
    checklist: [{ item_key: core0.item_key, done: true }],
  });
  r = await evaluate(store, docs, profile, { now: at("2026-12-04", "09:00") });
  assert.equal(r.state.orange_events.length, 1);
  assert.equal(r.state.item_state[core0.item_key].clean_exposures, 0);
  assert.match(levelStatus(r.state, levels, config, tests).rows.find((x) => x.key === core0.item_key).holdReason, /orange flare/i);
});

test("self-paced gate tests: yellow next morning auto-confirms, and missed morning check-in promotes via next-day confirm", async () => {
  const store = memStore();
  // Brand new L1 state (rungs at 0, streak at 0) — gate tests are immediately unlocked!
  const state = initState(levels, "L1", { now: "2026-12-01T07:00:00-06:00", baselines: B });
  await store.kvSet("state", state);
  const L1 = levelById(levels, "L1");
  const tIds = L1.exit.tests.map((t) => t.test_id);
  assert.equal(tIds.length, 3);

  const st0 = levelStatus(state, levels, config, tests);
  assert.equal(gateEligibility({ state, status: st0, daily: {}, today: "2026-12-01" }).ok, true);

  // Log test 1 on Dec 1; on Dec 2 log a YELLOW morning check-in -> still auto-confirms (no orange/red flare)!
  const thr0 = exitTest("L1", tIds[0]).threshold;
  const g0 = buildGateSession({
    id: "GS1", state, tests: [T(tIds[0])],
    results: [gateResult(T(tIds[0]), thr0, { value: thr0.value, met: true, form_ok: true, pain_peak: 1 })],
    startedAt: "2026-12-01T17:00:00-06:00", endedAt: "2026-12-01T17:20:00-06:00",
  });
  await store.put("sessions", g0);
  await recordGate(store, docs, profile, "GS1", { now: at("2026-12-01", "17:20") });
  await store.put("checkins", ci("morning", { pain: 3, stiffness_min: 35, sleep_hours: 7, sleep_quality: 3 }, at("2026-12-02", "08:30")));
  let r = await evaluate(store, docs, profile, { now: at("2026-12-02", "09:00") });
  assert.equal(r.state.gate_tests[tIds[0]].status, "pass_confirmed");
  assert.equal(r.state.level_id, "L1");

  // Log remaining tests on Dec 2; on Dec 3 NO morning check-in at all -> David confirms via confirmGates -> promotes to L2!
  const rem = tIds.slice(1);
  const g1 = buildGateSession({
    id: "GS2", state: r.state, tests: rem.map((id) => T(id)),
    results: rem.map((id) => {
      const thr = exitTest("L1", id).threshold;
      return gateResult(T(id), thr, { value: thr.value, met: true, form_ok: true, pain_peak: 0 });
    }),
    startedAt: "2026-12-02T17:00:00-06:00", endedAt: "2026-12-02T17:30:00-06:00",
  });
  await store.put("sessions", g1);
  await recordGate(store, docs, profile, "GS2", { now: at("2026-12-02", "17:30") });

  // Same day (Dec 2): cannot confirm yet (waitingToday = true)
  let stNow = levelStatus(await store.kvGet("state"), levels, config, tests);
  let conf = confirmableGates({ state: await store.kvGet("state"), status: stNow, daily: r.daily, sessions: await store.all("sessions"), today: "2026-12-02" });
  assert.equal(conf.canConfirm, false);
  assert.equal(conf.waitingToday, true);

  // Next day (Dec 3), no morning check-in logged, no flare -> confirmable!
  conf = confirmableGates({ state: await store.kvGet("state"), status: stNow, daily: r.daily, sessions: await store.all("sessions"), today: "2026-12-03" });
  assert.equal(conf.canConfirm, true);
  assert.equal(conf.count, rem.length);

  r = await confirmGates(store, docs, profile, { now: at("2026-12-03", "10:00") });
  assert.equal(r.state.level_id, "L2");
});

test("retroactive one-time re-score migration gives credit for previously unevaluated sessions and unchecked-in daily logs", async () => {
  const store = memStore();
  const L1 = levelById(levels, "L1");
  const strengthA = L1.items.filter((i) => i.block === "strength_A");
  const core0 = L1.items.find((i) => i.block === "daily_core");
  const walk = L1.items.find((i) => i.block === "walking");

  // Simulate an old v1 state where 2 strength sessions and 2 daily logs were already marked processed with 0 credit
  const legacyState = initState(levels, "L1", { now: "2026-12-01T07:00:00-06:00", baselines: { pain_rest: 1, stiffness_min: 22, standing_h: 5.5, sitting_min: 25 } });
  delete legacyState.x.rules_version; // v1 state had no rules_version
  legacyState.x.processed_sessions = ["OLD_S1", "OLD_S2"];
  legacyState.x.processed_days = ["2026-12-01", "2026-12-02"];
  legacyState.x.restarted_at = "2026-11-30T08:00:00-06:00";
  await store.kvSet("state", legacyState);

  // Raw logged sessions (no check-ins at all!)
  for (const [id, d] of [["OLD_S1", "2026-12-01"], ["OLD_S2", "2026-12-03"]]) {
    await store.put("sessions", buildSession({
      id, template: "strength_A", state: legacyState,
      items: strengthA.map((i) => ({ item_key: i.item_key, rung: 0, completed: true })),
      now: at(d, "17:00"),
    }));
  }
  // Raw logged days (core + walking checkbox, no walk minutes, no check-ins!)
  for (const d of ["2026-12-01", "2026-12-02"]) {
    await store.put("days", {
      local_date: d, level_id: "L1", walk_min: 0,
      checklist: [{ item_key: core0.item_key, done: true }, { item_key: walk.item_key, done: true }],
    });
  }

  // First evaluate runs the one-time migration
  const r1 = await evaluate(store, docs, profile, { now: at("2026-12-05", "09:00") });
  assert.equal(r1.changed, true);
  assert.equal(r1.state.x.rules_version, RULES_VERSION);
  assert.equal(r1.state.x.restarted_at, "2026-11-30T08:00:00-06:00");
  assert.equal(r1.state.baselines.stiffness_min, 22);
  // All 5 strength items, core0, and walk all retroactively advanced +1 rung!
  for (const it of strengthA) assert.equal(r1.state.item_state[it.item_key].rung, 1);
  assert.equal(r1.state.item_state[core0.item_key].rung, 1);
  assert.equal(r1.state.item_state[walk.item_key].rung, 1);
  assert.equal(r1.state.walk.current_min, 25);

  // Raw days and sessions were NOT deleted
  assert.equal((await store.all("days")).length, 2);
  assert.equal((await store.all("sessions")).length, 2);

  // Second evaluate is completely idempotent
  const logCountAfter1 = (await store.all("log")).length;
  const r2 = await evaluate(store, docs, profile, { now: at("2026-12-05", "09:05") });
  assert.equal(r2.changed, false);
  assert.equal((await store.all("log")).length, logCountAfter1);
  assert.equal(r2.state.item_state[core0.item_key].rung, 1);
});

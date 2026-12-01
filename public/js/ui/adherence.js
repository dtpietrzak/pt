// Today card: an optional "what got in the way?" for a week that's short of its strength sessions.
import { missedPrompt, MISSED_REASONS, missedKey, cleanMissed } from "../adherence.js";
import { esc, today, toast } from "./dom.js";
import { isoLocal, addDays } from "../util.js";

const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export async function missedCardHtml(ctx, v) {
  const level = ctx.level?.();
  if (!level) return "";
  const kv = await ctx.store.all("kv");
  const saved = Object.fromEntries(kv.filter((r) => typeof r.key === "string" && r.key.startsWith("missed:")).map((r) => [r.key.slice(7), r.value]));
  const hasData = (monday) => { const end = addDays(monday, 6); return v.checkins.some((c) => c.local_date >= monday && c.local_date <= end) || v.sessions.some((s) => s.local_date >= monday && s.local_date <= end); };
  const p = missedPrompt({ today: today(), sessions: v.sessions, level, saved, hasData });
  if (!p) return "";
  return `<section class="card missed-card" data-missed-week="${p.week_start}">
    <div class="card-head"><h3>Strength: ${p.done} of ${p.planned} ${p.last ? "last week" : "this week"}</h3></div>
    <div class="card-body">
      <p class="muted small">${esc(fmtDay(p.week_start))} – ${esc(fmtDay(p.week_end))}. What got in the way? Optional, tap any that fit.</p>
      <div class="chips">${MISSED_REASONS.map(([k, l]) => `<label class="chip-opt"><input type="checkbox" name="missed" value="${k}" /><span>${esc(l)}</span></label>`).join("")}</div>
      <div class="row-actions"><button class="btn primary" type="button" data-missed-save>Save</button><button class="btn" type="button" data-missed-skip>Not now</button></div>
    </div></section>`;
}

/** Click handler for the card above. Returns true when it handled the click. */
export async function onMissedClick(ctx, e) {
  const btn = e.target.closest("[data-missed-save], [data-missed-skip]");
  if (!btn) return false;
  const card = btn.closest("[data-missed-week]");
  const skip = btn.hasAttribute("data-missed-skip");
  const reasons = skip ? [] : cleanMissed([...card.querySelectorAll("input[name=missed]:checked")].map((i) => i.value));
  if (!skip && !reasons.length) { toast("Pick a reason, or tap Not now."); return true; }
  await ctx.store.kvSet(missedKey(card.dataset.missedWeek), skip ? { skipped: true, ts: isoLocal() } : { reasons, ts: isoLocal() });
  card.remove();
  if (!skip) toast("Saved.");
  return true;
}

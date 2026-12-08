import { newId, nowIso, clampText, QavError, round } from "./util.mjs";
import { proposalHash } from "./investigate.mjs";

/**
 * Recommendation lifecycle. QAV Community never changes your site: "implemented" is a record that
 * YOU made the change. Approval is bound to the exact proposal (hash) that was reviewed.
 *
 *   proposed → approved | rejected | deferred ;  deferred → approved | rejected
 *   approved → implemented → measured
 */
const TRANSITIONS = { proposed: ["approved", "rejected", "deferred"], deferred: ["approved", "rejected"], approved: ["implemented"], implemented: ["measured"] };

export async function decide(store, recId, { decision, actor, note, proposal_hash }) {
  const target = { approve: "approved", reject: "rejected", defer: "deferred" }[decision];
  if (!target) throw new QavError("decision must be approve, reject or defer");
  const who = clampText(String(actor ?? ""), 80);
  if (!who) throw new QavError("Who is deciding? An actor name is required");
  return store.transaction((data) => {
    const rec = data.recommendations[recId];
    if (!rec) throw new QavError("Unknown recommendation", 404, "not_found");
    if (!TRANSITIONS[rec.state]?.includes(target)) throw new QavError(`Cannot ${decision} a recommendation that is ${rec.state}`, 409, "bad_state");
    // The stored proposal must still hash to what was proposed (tamper-evident), and the reviewer must present that hash.
    if (proposalHash(rec) !== rec.proposal_hash) throw new QavError("This recommendation no longer matches its proposal hash; it was modified after it was proposed", 409, "hash_mismatch");
    if (proposal_hash !== rec.proposal_hash) throw new QavError("The proposal changed or the reviewed hash does not match; reload and review again", 409, "hash_mismatch");
    const entry = { id: newId("dec"), recommendation_id: recId, decision, from: rec.state, to: target, actor: who, note: clampText(String(note ?? ""), 500), at: nowIso(), proposal_hash };
    data.decisions.push(entry);
    rec.state = target;
    rec.decided_at = entry.at;
    return entry;
  });
}

export async function markImplemented(store, recId, { actor, note, implemented_on }) {
  const who = clampText(String(actor ?? ""), 80);
  if (!who) throw new QavError("An actor name is required");
  const day = implemented_on ?? nowIso().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)) || Date.parse(day) > Date.now() + 86400000) throw new QavError("implemented_on must be a valid past or current date (YYYY-MM-DD)");
  return store.transaction((data) => {
    const rec = data.recommendations[recId];
    if (!rec) throw new QavError("Unknown recommendation", 404, "not_found");
    if (!TRANSITIONS[rec.state]?.includes("implemented")) throw new QavError(`Only an approved recommendation can be marked implemented (currently ${rec.state})`, 409, "bad_state");
    const entry = { id: newId("dec"), recommendation_id: recId, decision: "implemented", from: rec.state, to: "implemented", actor: who, note: clampText(String(note ?? ""), 500), at: nowIso(), implemented_on: day, proposal_hash: rec.proposal_hash };
    data.decisions.push(entry);
    rec.state = "implemented";
    rec.implemented_on = day;
    return entry;
  });
}

const perDay = (w) => ({ clicks: w.clicks / w.days, impressions: w.impressions / w.days });

/**
 * Basic outcome comparison between two matched windows for the page. It reports movement and
 * states what it cannot know; it never claims the change caused the movement.
 */
export function compareWindows(before, after) {
  for (const w of [before, after]) {
    for (const k of ["clicks", "impressions", "days"]) if (!Number.isFinite(w[k]) || w[k] < 0) throw new QavError(`Window ${k} must be a non-negative number`);
    if (w.days < 1 || w.clicks > w.impressions) throw new QavError("Each window needs at least 1 day and clicks ≤ impressions");
  }
  const caveats = ["Association only: other changes, seasonality and algorithm updates can move the same numbers."];
  if (Math.abs(before.days - after.days) > 0) caveats.push("Windows differ in length; compared per day.");
  const b = perDay(before), a = perDay(after);
  if (before.impressions < 100 || after.impressions < 100) caveats.push("Low volume (<100 impressions in a window): the difference may be noise.");
  const ctrB = before.impressions ? before.clicks / before.impressions : 0;
  const ctrA = after.impressions ? after.clicks / after.impressions : 0;
  const pct = (x, y) => (x === 0 ? (y === 0 ? 0 : null) : round(((y - x) / x) * 100, 1));
  const result = {
    clicks_per_day: { before: round(b.clicks, 3), after: round(a.clicks, 3), change_pct: pct(b.clicks, a.clicks) },
    impressions_per_day: { before: round(b.impressions, 3), after: round(a.impressions, 3), change_pct: pct(b.impressions, a.impressions) },
    ctr: { before: round(ctrB, 5), after: round(ctrA, 5), change_pts: round((ctrA - ctrB) * 100, 2) },
    position: before.position != null && after.position != null ? { before: round(before.position, 2), after: round(after.position, 2), change: round(after.position - before.position, 2) } : null,
  };
  const direction = caveats.some((c) => c.startsWith("Low volume")) ? "inconclusive" : result.clicks_per_day.change_pct === null || result.clicks_per_day.change_pct > 10 ? "up" : result.clicks_per_day.change_pct < -10 ? "down" : "flat";
  return { ...result, direction, caveats };
}

export async function recordOutcome(store, recId, { before, after, actor, note }) {
  const comparison = compareWindows(before, after);
  const who = clampText(String(actor ?? ""), 80);
  if (!who) throw new QavError("An actor name is required");
  return store.transaction((data) => {
    const rec = data.recommendations[recId];
    if (!rec) throw new QavError("Unknown recommendation", 404, "not_found");
    if (!TRANSITIONS[rec.state]?.includes("measured")) throw new QavError(`Outcomes are recorded for implemented recommendations (currently ${rec.state})`, 409, "bad_state");
    const entry = { id: newId("out"), recommendation_id: recId, at: nowIso(), actor: who, note: clampText(String(note ?? ""), 500), before, after, comparison };
    data.outcomes.push(entry);
    data.decisions.push({ id: newId("dec"), recommendation_id: recId, decision: "measured", from: "implemented", to: "measured", actor: who, note: "", at: entry.at, proposal_hash: rec.proposal_hash });
    rec.state = "measured";
    return entry;
  });
}

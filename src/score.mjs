import { digest, round } from "./util.mjs";
import { usable } from "./evidence.mjs";

export const SCORE_VERSION = "qav-score-1";

/** Expected organic CTR by average position (conservative, public-industry-shaped; a model input, not a promise). */
export function expectedCtr(position) {
  const curve = [0.28, 0.15, 0.11, 0.08, 0.06, 0.045, 0.035, 0.03, 0.025, 0.02];
  if (position === null || !Number.isFinite(position) || position < 1) return null;
  if (position <= 10) return curve[Math.round(position) - 1];
  return position <= 20 ? 0.01 : 0.003;
}

export function pagePath(urlOrPath) {
  let p = String(urlOrPath);
  try { const u = new URL(p); p = u.pathname + u.search; } catch { /* already a path */ }
  p = p.replace(/index\.html?$/i, "");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p || "/";
}

const EFFORT = { metadata: 1.0, on_page: 0.9, technical: 0.7, content: 0.6 };
const MIN_IMPRESSIONS = 100;

function index(pack, now) {
  const byPage = new Map();
  for (const e of pack.evidence) {
    if (!usable(e, now) || !e.dimensions.page) continue;
    const path = pagePath(e.dimensions.page);
    const m = byPage.get(path) ?? {};
    m[e.metric] = e;
    byPage.set(path, m);
  }
  return byPage;
}

function ids(m, ...metrics) {
  return metrics.map((k) => m[k]?.id).filter(Boolean);
}

/** Derive and rank opportunities. Same evidence in, same ranked output out. */
export function deriveOpportunities(pack, now = new Date()) {
  const byPage = index(pack, now);
  const out = [];
  for (const [path, m] of byPage) {
    const v = (k) => m[k]?.value;
    const impressions = v("gsc_impressions");
    const clicks = v("gsc_clicks");
    const position = v("gsc_position");
    const ctr = v("gsc_ctr");
    const hasGsc = typeof impressions === "number" && impressions > 0;
    const hasCrawl = v("status_code") !== undefined;

    // 1. Technical blockers
    const blockers = [];
    if (hasCrawl && v("status_code") >= 400) blockers.push(`returns HTTP ${v("status_code")}`);
    if (hasCrawl && v("status_code") === 0) blockers.push("could not be fetched");
    if (v("noindex") === true) blockers.push("is marked noindex");
    if (v("canonical_state") === "other_internal" || v("canonical_state") === "external") blockers.push(`canonical points to another URL (${v("canonical_state")})`);
    if (blockers.length) {
      const base = hasGsc ? Math.min(100, 30 + 20 * Math.log10(1 + impressions)) : 35;
      out.push(make(path, "technical", "technical_blocker", `Fix indexing blocker on ${path}`, `This page ${blockers.join(" and ")}${hasGsc ? ` while it received ${impressions} impressions` : ""}.`, base, hasGsc ? confidence(impressions) : 0.9, ids(m, "status_code", "noindex", "canonical_state", "gsc_impressions"), { blockers, impressions: impressions ?? null }));
    }

    // 2. CTR gap on page one
    const exp = expectedCtr(position);
    if (hasGsc && impressions >= MIN_IMPRESSIONS && position <= 10 && exp !== null && ctr < 0.6 * exp) {
      const missed = (exp - ctr) * impressions;
      out.push(make(path, "metadata", "ctr_gap", `Improve title and description for ${path}`, `Average position ${round(position, 1)} normally earns ~${round(exp * 100, 1)}% CTR; this page earns ${round(ctr * 100, 2)}% on ${impressions} impressions (about ${Math.round(missed)} missed clicks in the window).`, 25 * Math.log10(1 + missed) * 2, confidence(impressions), ids(m, "gsc_impressions", "gsc_clicks", "gsc_ctr", "gsc_position", "title_length", "description_length", "gsc_top_query"), { position, ctr, expected_ctr: exp, missed_clicks: round(missed, 1), impressions }));
    }

    // 3. Striking distance
    if (hasGsc && impressions >= MIN_IMPRESSIONS && position > 10 && position <= 20) {
      const gain = (expectedCtr(8) - ctr) * impressions * 0.35;
      out.push(make(path, "content", "striking_distance", `Push ${path} from page two to page one`, `Average position ${round(position, 1)} with ${impressions} impressions. Reaching positions 6–10 could add roughly ${Math.max(1, Math.round(gain))} clicks per window (estimate, not a forecast).`, 25 * Math.log10(1 + Math.max(0, gain)) * 2, confidence(impressions) * 0.8, ids(m, "gsc_impressions", "gsc_position", "gsc_ctr", "word_count", "gsc_top_query"), { position, impressions, estimated_gain: round(gain, 1) }));
    }

    // 4. On-page hygiene (direct observations; no search data needed)
    if (hasCrawl && v("status_code") === 200 && v("noindex") !== true) {
      const issues = [];
      const add = (cond, label, weight, metric) => cond && issues.push({ label, weight, metric });
      add(v("title_length") === 0, "missing <title>", 25, "title_length");
      add(v("title_length") > 60, `title is ${v("title_length")} characters (over 60)`, 8, "title_length");
      add(v("title_length") > 0 && v("title_length") < 15, `title is only ${v("title_length")} characters`, 8, "title_length");
      add(v("description_length") === 0, "missing meta description", 12, "description_length");
      add(v("description_length") > 165, `meta description is ${v("description_length")} characters (over 165)`, 5, "description_length");
      add(v("h1_count") === 0, "no <h1>", 15, "h1_count");
      add(v("h1_count") > 1, `${v("h1_count")} <h1> elements`, 6, "h1_count");
      add(v("word_count") < 200, `thin content (${v("word_count")} words)`, 14, "word_count");
      add(v("duplicate_title_pages") > 1, `title shared with ${v("duplicate_title_pages") - 1} other page(s)`, 12, "duplicate_title_pages");
      add(v("images_missing_alt") >= 3 || (v("images") > 0 && v("images_missing_alt") / v("images") >= 0.5), `${v("images_missing_alt")} of ${v("images")} images lack alt text`, 6, "images_missing_alt");
      add(v("broken_internal_links") > 0, `${v("broken_internal_links")} broken internal link(s)`, 14, "broken_internal_links");
      add(v("canonical_state") === "missing", "no canonical URL", 6, "canonical_state");
      add(v("has_viewport") === false, "no viewport meta tag", 8, "has_viewport");
      add(v("response_ms") > 1500, `slow response (${v("response_ms")} ms)`, 6, "response_ms");
      if (issues.length) {
        const points = Math.min(60, issues.reduce((s, i) => s + i.weight, 0));
        out.push(make(path, "on_page", "on_page_hygiene", `Fix ${issues.length} on-page issue${issues.length > 1 ? "s" : ""} on ${path}`, issues.map((i) => i.label).join("; ") + ".", points * (hasGsc ? 1 + Math.min(0.5, Math.log10(1 + impressions) / 6) : 1), 0.9, ids(m, ...issues.map((i) => i.metric), "gsc_impressions"), { issues: issues.map((i) => i.label) }));
      }
    }
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

function confidence(impressions) {
  return Math.min(1, Math.sqrt(impressions / 1000));
}

function make(page, effortClass, kind, title, summary, impact, conf, evidenceIds, metrics) {
  const impactClamped = Math.max(0, Math.min(100, impact));
  const effort = EFFORT[effortClass];
  const score = Math.round(Math.max(0, Math.min(100, impactClamped * (0.5 + 0.5 * conf) * effort)));
  const id = "opp_" + digest({ page, kind, v: SCORE_VERSION }).slice(0, 12);
  return {
    id, page, kind, title, summary, score,
    components: { impact: round(impactClamped, 1), confidence: round(conf, 2), effort_factor: effort, formula: "impact × (0.5 + 0.5×confidence) × effort" },
    evidence_ids: [...new Set(evidenceIds)],
    metrics,
    score_version: SCORE_VERSION,
  };
}

export const ACTIONS = {
  technical_blocker: "Remove or correct the blocker (status, noindex or canonical) so the page can be indexed, then request re-indexing in Search Console.",
  ctr_gap: "Rewrite the title and meta description to match the top queries' intent; keep one primary promise, put the query terms first, stay under ~60 and ~155 characters.",
  striking_distance: "Strengthen the page for its top queries (answer them directly, add depth and internal links from related pages) and re-measure.",
  on_page_hygiene: "Fix the listed on-page issues; they are directly observable in the page source.",
};

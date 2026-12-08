import { citationCatalog } from "./evidence.mjs";
import { ACTIONS } from "./score.mjs";

const fmt = (c) => `${c.metric} = ${c.value}`;

/**
 * Deterministic diagnosis: needs no model and no network. It restates observed facts with
 * citations and offers competing, falsifiable hypotheses. It never asserts a cause.
 */
export function diagnose(opportunity, pack, now = new Date()) {
  const wanted = new Set(opportunity.evidence_ids);
  const sub = { ...pack, evidence: pack.evidence.filter((e) => wanted.has(e.id)) };
  const catalog = citationCatalog(sub, now);
  const has = (metric) => catalog.find((c) => c.metric === metric);
  const keys = (...metrics) => metrics.map((m) => has(m)?.citation_key).filter(Boolean);
  const limitations = [];
  const gscFamily = catalog.some((c) => c.source_type.startsWith("gsc"));
  const crawlFamily = catalog.some((c) => c.source_type === "crawl");
  if (!gscFamily) limitations.push("No Search Console data for this page: impact is not measured, only observed on the page.");
  if (!crawlFamily) limitations.push("No crawl observation for this page: on-page state is unknown.");
  if (pack.missing_evidence.length) limitations.push(...pack.missing_evidence);
  if (catalog.length === 0) {
    return { status: "insufficient_evidence", summary: "Available evidence cannot establish a finding for this opportunity.", observations: [], hypotheses: [], next_step: "gather_evidence", limitations: limitations.length ? limitations : ["No current evidence"], catalog };
  }
  const confidence = gscFamily && crawlFamily ? "medium" : "low";
  const H = [];
  const k = opportunity.kind;
  if (k === "technical_blocker") {
    H.push({ statement: "The page may be excluded or deprioritised by search engines because of the observed status, noindex or canonical state.", supporting_citation_keys: keys("status_code", "noindex", "canonical_state", "gsc_impressions"), confidence, discriminating_check: "Inspect the URL in Search Console's URL Inspection tool and compare the reported canonical and indexing state with the crawl." });
  } else if (k === "ctr_gap") {
    H.push({ statement: "The result snippet (title and description) may not match the intent of the queries that surface this page, which is associated with a click rate below the typical level for its position.", supporting_citation_keys: keys("gsc_ctr", "gsc_position", "gsc_impressions", "title_length", "description_length"), confidence, discriminating_check: "Compare the page title with the top queries; check whether a competing result shows richer or more specific snippets for the same queries." });
    H.push({ statement: "The query mix may include informational or branded queries that rarely click through regardless of snippet quality.", supporting_citation_keys: keys("gsc_top_query", "gsc_impressions"), confidence: "low", discriminating_check: "Filter the page's queries by intent in Search Console and recompute CTR for the non-branded subset." });
  } else if (k === "striking_distance") {
    H.push({ statement: "The page ranks on page two for queries it already attracts, so strengthening direct answers and internal links may move it up.", supporting_citation_keys: keys("gsc_position", "gsc_impressions", "word_count", "gsc_top_query"), confidence, discriminating_check: "Review the top-ranking pages for the main query and list what they cover that this page does not." });
  } else {
    H.push({ statement: "The listed on-page issues are directly observable in the page source and are commonly associated with weaker snippets and weaker relevance signals.", supporting_citation_keys: keys(...opportunity.evidence_ids.map((id) => pack.evidence.find((e) => e.id === id)?.metric).filter(Boolean)), confidence: crawlFamily ? "medium" : "low", discriminating_check: "Re-crawl after the fix and confirm each issue is gone; then watch clicks and impressions for this page over a matched window." });
  }
  const obs = catalog.filter((c) => typeof c.value !== "string" || String(c.value).length <= 120).slice(0, 8).map((c) => ({ citation_key: c.citation_key, metric: c.metric, value: c.value }));
  return {
    status: "diagnosis_supported",
    summary: opportunity.summary,
    observations: obs,
    observation_text: obs.map((o) => `${o.metric} = ${o.value} [${o.citation_key}]`).join("; "),
    hypotheses: H.filter((h) => h.supporting_citation_keys.length),
    next_step: "propose_intervention",
    action: ACTIONS[k],
    limitations: [...new Set([...limitations, "Associations only: this analysis cannot establish that a change will cause a ranking or traffic effect."])],
    catalog,
  };
}

export { fmt };

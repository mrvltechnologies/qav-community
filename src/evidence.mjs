import { digest, clampText, looksSensitive, QavError, nowIso } from "./util.mjs";

export const SOURCE_TYPES = ["crawl", "gsc", "gsc_import", "adapter", "operator"];
export const AUTHORITY = ["first_party", "user_supplied", "unverified"];
export const COMPLETENESS = ["complete", "partial", "unknown"];

/**
 * Build one evidence record. Evidence is an observation with provenance, never a conclusion.
 * Absence is not zero: a missing value is stored as null and flagged.
 */
export function makeEvidence(input, now = new Date()) {
  const e = {
    project_id: String(input.project_id),
    source_type: input.source_type,
    source_ref: clampText(String(input.source_ref ?? ""), 400),
    metric: clampText(String(input.metric ?? ""), 100),
    value: input.value === undefined ? null : input.value,
    dimensions: Object.fromEntries(Object.entries(input.dimensions ?? {}).slice(0, 12).map(([k, v]) => [clampText(k, 60), clampText(String(v), 400)])),
    observed_at: input.observed_at ?? now.toISOString(),
    valid_until: input.valid_until ?? new Date(now.getTime() + (input.ttl_days ?? 14) * 86400000).toISOString(),
    completeness: input.completeness ?? "complete",
    authority: input.authority ?? "first_party",
    sample_size: input.sample_size,
    limitations: [...new Set((input.limitations ?? []).map((l) => clampText(String(l), 200)))].sort(),
  };
  if (!SOURCE_TYPES.includes(e.source_type)) throw new QavError("Invalid evidence source_type");
  if (!AUTHORITY.includes(e.authority) || !COMPLETENESS.includes(e.completeness)) throw new QavError("Invalid evidence contract");
  if (!e.source_ref || !e.metric) throw new QavError("Evidence needs provenance (source_ref and metric)");
  if (e.value !== null && !["string", "number", "boolean"].includes(typeof e.value)) throw new QavError("Evidence value must be a scalar");
  if (typeof e.value === "number" && !Number.isFinite(e.value)) throw new QavError("Evidence value must be finite");
  if (typeof e.value === "string") {
    if (looksSensitive(e.value)) e.value = "[omitted: looks sensitive]";
    else e.value = clampText(e.value, 400);
  }
  const t = [Date.parse(e.observed_at), Date.parse(e.valid_until)];
  if (!t.every(Number.isFinite) || t[1] <= t[0]) throw new QavError("Invalid evidence timestamps");
  e.id = "ev_" + digest({ ...e, observed_at: undefined, valid_until: undefined }).slice(0, 16);
  return e;
}

export function usable(e, now = new Date()) {
  return e.value !== null && e.authority !== "unverified" && Date.parse(e.valid_until) > now.getTime();
}

/** Pack evidence for one investigation, with an input digest that ignores timestamps. */
export function assemblePack(projectId, items, missing = []) {
  const seen = new Set();
  const evidence = [];
  for (const e of items) {
    if (e.project_id !== projectId) throw new QavError("Evidence from another project", 500, "scope_violation");
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    evidence.push(e);
  }
  evidence.sort((a, b) => a.id.localeCompare(b.id));
  const missing_evidence = [...new Set(missing.map((m) => clampText(m, 300)))].sort();
  return {
    project_id: projectId,
    evidence,
    missing_evidence,
    input_digest: digest({ projectId, missing_evidence, evidence: evidence.map(({ observed_at, valid_until, ...rest }) => rest) }),
  };
}

/** Short citation keys the reasoning layer may use. The server resolves keys back to stored values. */
export function citationCatalog(pack, now = new Date()) {
  return pack.evidence
    .filter((e) => usable(e, now))
    .map((e, i) => ({ citation_key: `c${String(i).padStart(3, "0")}`, evidence_id: e.id, metric: e.metric, value: e.value, page: e.dimensions.page ?? null, source_type: e.source_type }));
}

export function resolveCitations(keys, catalog) {
  const map = new Map(catalog.map((c) => [c.citation_key, c]));
  const out = [];
  for (const k of keys) {
    const c = map.get(k);
    if (!c) throw new QavError(`Unknown citation key ${String(k).slice(0, 20)}`, 422, "bad_citation");
    out.push(c);
  }
  return out;
}

export { nowIso };

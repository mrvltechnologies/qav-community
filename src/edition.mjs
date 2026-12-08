import { QavError } from "./util.mjs";

export const EDITION = "community";

/**
 * Entitlement contract. The same functions enforce the Community plan locally and a hosted plan
 * server-side: a plan is a plain object of numeric limits and boolean features, and every limited
 * action goes through check() / requireFeature() BEFORE it runs.
 */
export const COMMUNITY_PLAN = Object.freeze({
  id: "community",
  limits: { projects: Infinity, pages_per_crawl: 200, investigations_per_day: Infinity, opportunities_per_investigation: 50, llm_calls_per_investigation: 3 },
  features: { local_dashboard: true, crawl: true, gsc_csv_import: true, gsc_api: true, deterministic_scoring: true, byok_llm: true, approval_workflow: true, outcome_comparison: true,
    managed_hosting: false, scheduled_observation: false, multi_user: false, team_approvals: false, experiment_tracking: false, managed_ai_allowance: false, rich_integrations: false, sso: false },
});

export class FeatureUnavailable extends QavError {
  constructor(feature) {
    super(`"${feature}" is part of QAV Cloud, not QAV Community. See docs/COMPARISON.md.`, 501, "feature_unavailable");
    this.feature = feature;
  }
}

export function requireFeature(plan, feature) {
  if (!plan.features[feature]) throw new FeatureUnavailable(feature);
}

/** check(plan, "projects", currentCount) throws when adding one more would exceed the limit. */
export function check(plan, limit, current, adding = 1) {
  const max = plan.limits[limit];
  if (max === undefined) throw new QavError(`Unknown limit ${limit}`, 500, "contract");
  if (current + adding > max) throw new QavError(`Plan "${plan.id}" allows at most ${max} for ${limit}`, 402, "limit_reached");
}

/**
 * Adapter registry. Community can load only adapters the operator lists in the local config. A name
 * in the reserved private namespace is refused, and nothing in this package imports private code.
 */
const RESERVED = /^(mrvl|marvel|private|internal)([-_.]|$)/i;
export function validateAdapterName(name) {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(String(name))) throw new QavError("Adapter names are lowercase letters, digits and dashes", 400, "adapter");
  if (RESERVED.test(name)) throw new QavError(`Adapter name "${name}" is reserved and cannot be loaded in QAV Community`, 403, "adapter_reserved");
}

export async function loadAdapters(paths = [], baseDir = process.cwd()) {
  const { resolve } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const out = [];
  for (const p of paths) {
    const mod = await import(pathToFileURL(resolve(baseDir, p)).href);
    const a = mod.default ?? mod;
    validateAdapterName(a.name);
    if (typeof a.collect !== "function") throw new QavError(`Adapter ${a.name} must export collect(project)`, 400, "adapter");
    out.push(a);
  }
  return out;
}

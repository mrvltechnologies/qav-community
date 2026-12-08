import { newId, nowIso, digest, parseHttpUrl, QavError, clampText, redactSecrets } from "./util.mjs";
import { makeEvidence, assemblePack } from "./evidence.mjs";
import { crawlSite } from "./crawler.mjs";
import { extractLinks, pagesToFacts } from "./inspect.mjs";
import { parseGscCsv, aggregateByPage, fetchSearchAnalytics } from "./gsc.mjs";
import { deriveOpportunities, pagePath } from "./score.mjs";
import { diagnose } from "./reason.mjs";
import { askModel, llmConfig } from "./ai.mjs";

/** The hash a reviewer approves: bound to the project, page, kind, action text and the exact evidence it was based on. */
export function proposalHash(rec) {
  return digest({ project: rec.project_id, opportunity: rec.opportunity_id, page: rec.page, kind: rec.kind, action: rec.action, evidence: rec.input_digest });
}

export async function registerProject(store, { name, url, gsc }, { allowPrivateHosts = [] } = {}) {
  const u = parseHttpUrl(url, "Site URL");
  const label = clampText(String(name ?? u.hostname), 80);
  if (!label) throw new QavError("Project name is required");
  const project = { id: newId("prj"), name: label, url: u.origin + "/", host: u.hostname, created_at: nowIso(), gsc: null };
  if (gsc?.site_url && gsc?.credentials_path) project.gsc = { site_url: String(gsc.site_url).slice(0, 300), credentials_path: String(gsc.credentials_path).slice(0, 500) };
  if (allowPrivateHosts.includes(u.hostname)) project.private_host_allowed = true;
  await store.transaction((data) => {
    if (Object.values(data.projects).some((p) => p.url === project.url)) throw new QavError("A project for this site already exists", 409, "duplicate");
    data.projects[project.id] = project;
  });
  return project;
}

function gscEvidence(projectId, rows, { source_type, source_ref, label, partial }) {
  const items = [];
  const base = { project_id: projectId, source_type, source_ref, completeness: partial ? "partial" : "complete", authority: source_type === "gsc" ? "first_party" : "user_supplied", ttl_days: 45 };
  for (const p of aggregateByPage(rows)) {
    const dim = { page: pagePath(p.page), window: label };
    const common = { ...base, dimensions: dim, sample_size: p.impressions, limitations: partial ? ["query rows are a sample (anonymised or capped rows are missing)"] : [] };
    items.push(makeEvidence({ ...common, metric: "gsc_clicks", value: p.clicks }), makeEvidence({ ...common, metric: "gsc_impressions", value: p.impressions }), makeEvidence({ ...common, metric: "gsc_ctr", value: Number(p.ctr.toFixed(5)) }));
    if (p.position !== null) items.push(makeEvidence({ ...common, metric: "gsc_position", value: Number(p.position.toFixed(2)) }));
    if (p.queries[0]) items.push(makeEvidence({ ...common, metric: "gsc_top_query", value: `${p.queries[0].query} (${p.queries[0].impressions} impressions)` }));
  }
  return items;
}

const dateDaysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

/**
 * Run one investigation: observe (crawl, Search Console), assemble a provenance-carrying evidence
 * pack, score opportunities deterministically, reason (deterministic first, optional BYOK model
 * second) and record proposed recommendations. Nothing is published or changed on the target site.
 */
export async function runInvestigation(store, projectId, opts = {}, ctx = {}) {
  const startedAt = nowIso();
  const data0 = await store.read();
  const project = data0.projects[projectId];
  if (!project) throw new QavError("Unknown project", 404, "not_found");
  const allowPrivateHosts = ctx.allowPrivateHosts ?? [];
  const health = [];
  let items = [];
  const missing = [];

  // 1. Crawl
  if (opts.crawl !== false) {
    const t0 = Date.now();
    try {
      const result = await crawlSite(project.url, { maxPages: opts.max_pages ?? 25, delayMs: opts.delay_ms ?? 250, allowPrivateHosts, extractLinks });
      const facts = pagesToFacts(result.pages, project.url);
      const runRef = `crawl:${new Date().toISOString().slice(0, 10)}`;
      for (const f of facts) {
        const { url, path, ...metrics } = f;
        for (const [metric, value] of Object.entries(metrics)) {
          if (value === undefined || value === null && !["description_length"].includes(metric)) continue;
          if (metric === "error" && !value) continue;
          items.push(makeEvidence({ project_id: projectId, source_type: "crawl", source_ref: `${runRef}:${path}`, metric, value: typeof value === "object" ? JSON.stringify(value) : value, dimensions: { page: path }, ttl_days: 14, limitations: result.truncated_by_limit ? ["crawl stopped at the page limit"] : [] }));
        }
      }
      const failed = result.pages.filter((p) => p.status === 0).length;
      health.push({ source: "crawl", status: failed && failed === result.pages.length ? "failed" : failed || result.truncated_by_limit || result.blocked_by_robots.length ? "partial" : "ok", pages: result.pages.length, blocked_by_robots: result.blocked_by_robots.length, truncated_by_limit: result.truncated_by_limit, failed_pages: failed, notes: result.notes, ms: Date.now() - t0 });
      if (failed === result.pages.length) missing.push("Crawl could not fetch any page");
    } catch (e) {
      health.push({ source: "crawl", status: "failed", error: redactSecrets(e.message), code: e.code ?? "error", ms: Date.now() - t0 });
      missing.push(`Crawl failed: ${redactSecrets(e.message)}`);
    }
  } else health.push({ source: "crawl", status: "skipped" });

  // 2. Search Console (API or imported CSV snapshot)
  const imported = Object.values(data0.gsc_snapshots ?? []).filter((s) => s.project_id === projectId).sort((a, b) => b.at.localeCompare(a.at))[0];
  let gscDone = false;
  if (opts.gsc !== false && project.gsc) {
    const t0 = Date.now();
    try {
      const days = Math.min(90, opts.gsc_days ?? 28);
      const end = dateDaysAgo(3), start = dateDaysAgo(3 + days);
      const { rows, partial } = await fetchSearchAnalytics({ credentialsPath: project.gsc.credentials_path, siteUrl: project.gsc.site_url, start, end, dimensions: ["page", "query"], maxRows: 5000 });
      items.push(...gscEvidence(projectId, rows, { source_type: "gsc", source_ref: `gsc:${project.gsc.site_url}`, label: `${start}..${end}`, partial: true }));
      health.push({ source: "gsc", status: rows.length ? (partial ? "partial" : "ok") : "partial", rows: rows.length, window: `${start}..${end}`, detail: rows.length ? undefined : "no rows returned for the window", ms: Date.now() - t0 });
      gscDone = rows.length > 0;
    } catch (e) {
      health.push({ source: "gsc", status: "failed", error: redactSecrets(e.message), code: e.code ?? "error", ms: Date.now() - t0 });
    }
  }
  if (!gscDone && imported) {
    items.push(...gscEvidence(projectId, imported.rows, { source_type: "gsc_import", source_ref: `gsc-csv:${imported.id}`, label: imported.label, partial: !imported.rows.some((r) => !r.query) }));
    health.push({ source: "gsc_import", status: "ok", rows: imported.rows.length, window: imported.label, imported_at: imported.at });
    gscDone = true;
  }
  if (!gscDone) {
    if (!health.some((h) => h.source === "gsc")) health.push({ source: "gsc", status: "skipped", detail: "not connected; import a CSV or add credentials" });
    missing.push("Search Console performance data (connect GSC or import an export): opportunity impact cannot be measured");
  }

  // 2b. Operator-listed adapters (generic evidence sources). Output is re-validated like any other evidence.
  for (const adapter of ctx.adapters ?? []) {
    const t0 = Date.now();
    try {
      const out = await Promise.race([adapter.collect({ id: project.id, name: project.name, url: project.url }), new Promise((_, rej) => setTimeout(() => rej(new Error("adapter timed out")), 30000))]);
      if (!Array.isArray(out) || out.length > 2000) throw new Error("adapter must return an array of at most 2000 evidence inputs");
      for (const e of out) items.push(makeEvidence({ ...e, project_id: projectId, source_type: "adapter", source_ref: `adapter:${adapter.name}:${e.source_ref ?? "ref"}`, authority: e.authority === "first_party" ? "first_party" : "user_supplied" }));
      health.push({ source: `adapter:${adapter.name}`, status: "ok", items: out.length, ms: Date.now() - t0 });
    } catch (e) {
      health.push({ source: `adapter:${adapter.name}`, status: "failed", error: clampText(redactSecrets(e.message), 200), ms: Date.now() - t0 });
    }
  }

  // 3. Pack, score, reason
  const pack = assemblePack(projectId, items, missing);
  const opportunities = deriveOpportunities(pack).slice(0, opts.max_opportunities ?? 20);
  const cfg = llmConfig();
  const wantModel = opts.use_llm === true;
  const findings = [];
  let modelCalls = 0;
  for (const opp of opportunities) {
    const d = diagnose(opp, pack);
    const finding = { opportunity_id: opp.id, deterministic: { status: d.status, summary: d.summary, observations: d.observations, hypotheses: d.hypotheses, next_step: d.next_step, action: d.action ?? null, limitations: d.limitations }, llm: null };
    if (wantModel && d.status === "diagnosis_supported" && modelCalls < (opts.max_llm_calls ?? 3) && opp.score >= 20) {
      modelCalls++;
      const r = await askModel({ store, cfg, opportunity: opp, deterministic: d, catalog: d.catalog });
      finding.llm = r.status === "ok" ? { status: "ok", model: r.model, cost_usd: r.cost_usd, ...r.output } : { status: r.status, detail: r.detail ?? null };
    } else if (wantModel && !cfg.enabled) finding.llm = { status: "not_configured", detail: "Set QAV_LLM_API_KEY to enable optional model reasoning." };
    findings.push(finding);
  }

  const investigation = {
    id: newId("inv"), project_id: projectId, started_at: startedAt, finished_at: nowIso(),
    options: { crawl: opts.crawl !== false, max_pages: opts.max_pages ?? 25, use_llm: wantModel },
    source_health: health, evidence_count: pack.evidence.length, input_digest: pack.input_digest, missing_evidence: pack.missing_evidence,
    opportunities, findings,
    status: health.every((h) => h.status === "failed") ? "failed" : health.some((h) => h.status === "failed" || h.status === "partial") ? "completed_with_gaps" : "completed",
  };
  const recs = [];
  await store.transaction((data) => {
    data.investigations[investigation.id] = { ...investigation, evidence: pack.evidence };
    for (const opp of opportunities) {
      const f = findings.find((x) => x.opportunity_id === opp.id);
      if (f.deterministic.status !== "diagnosis_supported") continue;
      const existing = Object.values(data.recommendations).find((r) => r.project_id === projectId && r.opportunity_id === opp.id && ["proposed", "deferred", "approved", "implemented"].includes(r.state));
      if (existing) { existing.last_seen_investigation = investigation.id; continue; }
      const rec = { id: newId("rec"), project_id: projectId, investigation_id: investigation.id, opportunity_id: opp.id, page: opp.page, kind: opp.kind, title: opp.title, summary: opp.summary, action: f.deterministic.action, score: opp.score, evidence_ids: opp.evidence_ids, state: "proposed", created_at: nowIso() };
      rec.input_digest = pack.input_digest;
      rec.proposal_hash = proposalHash(rec);
      data.recommendations[rec.id] = rec;
      recs.push(rec.id);
    }
  });
  return { ...investigation, evidence: pack.evidence, new_recommendations: recs };
}

export { pagePath, parseGscCsv };

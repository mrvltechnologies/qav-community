import http from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { Store } from "./store.mjs";
import { QavError, redactSecrets } from "./util.mjs";
import { registerProject, runInvestigation } from "./investigate.mjs";
import { parseGscCsv, aggregateByPage } from "./gsc.mjs";
import { decide, markImplemented, recordOutcome } from "./workflow.mjs";
import { COMMUNITY_PLAN, EDITION, check, requireFeature } from "./edition.mjs";
import { llmConfig, usageSummary } from "./ai.mjs";
import { newId, nowIso } from "./util.mjs";

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const STATIC = { "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["app.js", "text/javascript; charset=utf-8"], "/styles.css": ["styles.css", "text/css; charset=utf-8"] };
const MAX_BODY = 2_000_000;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** The project as the API may show it: never the credential file path. */
const publicProject = (p) => ({ ...p, gsc: p.gsc ? { site_url: p.gsc.site_url, connected: true } : null });

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return reject(new QavError("Content-Type must be application/json", 415, "unsupported"));
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new QavError("Request body too large", 413, "too_large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      try { const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); resolve(v && typeof v === "object" && !Array.isArray(v) ? v : (() => { throw 0; })()); } catch { reject(new QavError("Invalid JSON body")); }
    });
    req.on("error", reject);
  });
}

const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export async function createApp({ dataDir, host = "127.0.0.1", port = 3219, portFallback = false, allowPrivateHosts = [], adapters = [], plan = COMMUNITY_PLAN } = {}) {
  // There is no authentication, so the dashboard must never be reachable from another machine.
  if (!LOOPBACK.has(host)) throw new QavError(`Refusing to listen on ${host}: QAV Community has no authentication and binds to loopback only`, 400, "unsafe_bind");
  const running = new Set(); // one investigation per project at a time
  const store = await new Store(dataDir).init();
  const token = randomBytes(24).toString("hex");
  let allowedHosts = new Set();

  const send = (res, status, body, type = "application/json; charset=utf-8", extra = {}) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'", "x-frame-options": "DENY", "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin", "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()", ...extra });
    res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
  };

  const handler = async (req, res) => {
    try {
      // DNS-rebinding defence: only answer to the exact host:port we listen on.
      if (!allowedHosts.has(String(req.headers.host ?? "").toLowerCase())) return send(res, 421, { error: "Misdirected request: unexpected Host header" });
      const url = new URL(req.url, `http://${req.headers.host}`);
      const path = url.pathname;
      if (req.method === "GET" && STATIC[path]) {
        let html = await readFile(join(PUBLIC, STATIC[path][0]), "utf8");
        if (path === "/") html = html.replace("__QAV_TOKEN__", token);
        return send(res, 200, html, STATIC[path][1]);
      }
      if (!path.startsWith("/api/")) return send(res, 404, { error: "Not found" });
      if (req.method !== "GET") {
        // CSRF: mutating calls need the per-run token, and a browser Origin (if sent) must be this server.
        if (!safeEqual(req.headers["x-qav-token"] ?? "", token)) throw new QavError("Missing or invalid session token; reload the dashboard", 403, "csrf");
        if (req.headers["sec-fetch-site"] === "cross-site") throw new QavError("Cross-site request refused", 403, "csrf");
        const origin = req.headers.origin;
        if (origin && new URL(origin).host.toLowerCase() !== String(req.headers.host).toLowerCase()) throw new QavError("Cross-origin request refused", 403, "csrf");
      }
      const m = (rx) => path.match(rx);
      let r;

      if (req.method === "GET" && path === "/api/state") {
        const d = await store.read();
        return send(res, 200, {
          edition: EDITION, plan: plan.id, features: plan.features,
          projects: Object.values(d.projects).map((p) => ({ ...p, gsc: p.gsc ? { site_url: p.gsc.site_url, connected: true } : null, gsc_import: (() => { const x = d.gsc_snapshots.filter((g) => g.project_id === p.id).sort((a, b) => b.at.localeCompare(a.at))[0]; return x ? { label: x.label, at: x.at, rows: x.rows.length } : null; })(), investigations: Object.values(d.investigations).filter((i) => i.project_id === p.id).length, open_recommendations: Object.values(d.recommendations).filter((x) => x.project_id === p.id && ["proposed", "deferred", "approved", "implemented"].includes(x.state)).length })),
          ai: usageSummary(d, llmConfig()),
        });
      }
      if (req.method === "POST" && path === "/api/projects") {
        const b = await readJson(req);
        check(plan, "projects", Object.keys((await store.read()).projects).length);
        if (b.gsc?.credentials_path != null && (typeof b.gsc.credentials_path !== "string" || !isAbsolute(b.gsc.credentials_path) || !/\.json$/i.test(b.gsc.credentials_path))) throw new QavError("The service-account key path must be an absolute path to a .json file");
        const p = await registerProject(store, b, { allowPrivateHosts });
        return send(res, 201, publicProject(p));
      }
      if ((r = m(/^\/api\/projects\/(prj_[a-f0-9]+)\/gsc\/import$/)) && req.method === "POST") {
        const b = await readJson(req);
        const rows = parseGscCsv(String(b.csv ?? ""));
        const label = String(b.label ?? "import").slice(0, 60);
        let snap;
        await store.transaction((d) => {
          if (!d.projects[r[1]]) throw new QavError("Unknown project", 404, "not_found");
          snap = { id: newId("gsc"), project_id: r[1], at: nowIso(), label, rows };
          d.gsc_snapshots.push(snap);
        });
        return send(res, 201, { id: snap.id, rows: rows.length, pages: aggregateByPage(rows).length, label });
      }
      if ((r = m(/^\/api\/projects\/(prj_[a-f0-9]+)\/investigate$/)) && req.method === "POST") {
        const b = await readJson(req);
        const maxPages = Math.min(Number(b.max_pages ?? 25) || 25, plan.limits.pages_per_crawl);
        if (b.use_llm === true) requireFeature(plan, "byok_llm");
        if (running.has(r[1])) throw new QavError("An investigation is already running for this project", 409, "busy");
        running.add(r[1]);
        let inv;
        try { inv = await runInvestigation(store, r[1], { crawl: b.crawl, max_pages: maxPages, use_llm: b.use_llm === true, max_llm_calls: plan.limits.llm_calls_per_investigation, max_opportunities: plan.limits.opportunities_per_investigation }, { allowPrivateHosts: allowPrivateHosts.filter(Boolean), adapters }); } finally { running.delete(r[1]); }
        return send(res, 201, summariseInvestigation(inv));
      }
      if ((r = m(/^\/api\/projects\/(prj_[a-f0-9]+)\/investigations$/)) && req.method === "GET") {
        const d = await store.read();
        return send(res, 200, Object.values(d.investigations).filter((i) => i.project_id === r[1]).sort((a, b) => b.started_at.localeCompare(a.started_at)).map((i) => ({ id: i.id, started_at: i.started_at, status: i.status, evidence_count: i.evidence_count, opportunities: i.opportunities.length, source_health: i.source_health.map((h) => ({ source: h.source, status: h.status })) })));
      }
      if ((r = m(/^\/api\/investigations\/(inv_[a-f0-9]+)$/)) && req.method === "GET") {
        const d = await store.read();
        const inv = d.investigations[r[1]];
        if (!inv) throw new QavError("Unknown investigation", 404, "not_found");
        return send(res, 200, summariseInvestigation(inv));
      }
      if (req.method === "GET" && path === "/api/recommendations") {
        const d = await store.read();
        const pid = url.searchParams.get("project");
        return send(res, 200, Object.values(d.recommendations).filter((x) => !pid || x.project_id === pid).sort((a, b) => b.score - a.score).map((x) => ({ ...x, decisions: d.decisions.filter((e) => e.recommendation_id === x.id), outcome: d.outcomes.find((o) => o.recommendation_id === x.id) ?? null })));
      }
      if ((r = m(/^\/api\/recommendations\/(rec_[a-f0-9]+)\/(decision|implemented|outcome)$/)) && req.method === "POST") {
        const b = await readJson(req);
        if (r[2] === "decision") return send(res, 200, await decide(store, r[1], b));
        if (r[2] === "implemented") return send(res, 200, await markImplemented(store, r[1], b));
        return send(res, 200, await recordOutcome(store, r[1], b));
      }
      if (req.method === "GET" && path === "/api/usage") return send(res, 200, usageSummary(await store.read(), llmConfig()));
      if (path.startsWith("/api/schedules")) requireFeature(plan, "scheduled_observation");
      return send(res, 404, { error: "Not found" });
    } catch (e) {
      if (e instanceof QavError) return send(res, e.status, { error: redactSecrets(e.message), code: e.code });
      console.error("[qav] unexpected error:", redactSecrets(e?.stack ?? e?.message ?? e));
      return send(res, 500, { error: "Internal error", code: "internal" });
    }
  };

  const server = http.createServer(handler);
  // A busy port is reported plainly. With portFallback (the default port was not chosen explicitly) the next free port is used.
  const tryListen = (p) => new Promise((resolve, reject) => { const onError = (e) => { server.removeListener("listening", onOk); reject(e); }; const onOk = () => { server.removeListener("error", onError); resolve(); }; server.once("error", onError); server.once("listening", onOk); server.listen(p, host); });
  for (let p = port, tries = 0; ; p++, tries++) {
    try { await tryListen(p); break; } catch (e) {
      if (e.code !== "EADDRINUSE") throw e;
      if (!portFallback || port === 0 || tries >= 20) throw new QavError(`Port ${p} is already in use by another program. Choose a free port with --port, for example: --port ${p + 1}`, 400, "port_in_use");
    }
  }
  const actual = server.address().port;
  allowedHosts = new Set([`${host}:${actual}`, ...(host === "127.0.0.1" ? [`localhost:${actual}`] : [])].map((h) => h.toLowerCase()));
  return { server, store, token, port: actual, requestedPort: port, host, url: `http://${host}:${actual}/`, close: () => new Promise((r) => server.close(() => r())) };
}

/** The investigation as the dashboard needs it: findings joined to their cited evidence. */
function summariseInvestigation(inv) {
  const byId = new Map((inv.evidence ?? []).map((e) => [e.id, e]));
  return {
    id: inv.id, project_id: inv.project_id, started_at: inv.started_at, finished_at: inv.finished_at, status: inv.status, options: inv.options,
    source_health: inv.source_health, evidence_count: inv.evidence_count, input_digest: inv.input_digest, missing_evidence: inv.missing_evidence,
    new_recommendations: inv.new_recommendations ?? [],
    opportunities: inv.opportunities.map((o) => ({ ...o, finding: inv.findings.find((f) => f.opportunity_id === o.id) ?? null, evidence: o.evidence_ids.map((id) => byId.get(id)).filter(Boolean).map((e) => ({ id: e.id, source_type: e.source_type, source_ref: e.source_ref, metric: e.metric, value: e.value, observed_at: e.observed_at, completeness: e.completeness, limitations: e.limitations })) })),
  };
}

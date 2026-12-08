import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.mjs";
import { llmConfig, askModel, validateLlmOutput, spentThisMonth, worstCaseUsd } from "../src/ai.mjs";
import { withDemo } from "../tools/test-helpers.mjs";

const catalog = [
  { citation_key: "c000", metric: "gsc_ctr", value: 0.01, source_type: "gsc_import" },
  { citation_key: "c001", metric: "title_length", value: 80, source_type: "crawl" },
];
const opp = { kind: "ctr_gap", page: "/p", summary: "s", score: 50 };
const det = { hypotheses: [{ statement: "h" }] };

function provider(handler) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { calls.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) }); handler(res, calls.length); });
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({ srv, calls, base: "http://127.0.0.1:" + srv.address().port })));
}
const goodText = JSON.stringify({ summary_label: "Snippet may not match intent", hypotheses: [{ statement: "The title may be too long to display.", supporting_citation_keys: ["c000", "c001"], confidence: "medium", discriminating_check: "Check the SERP preview." }], suggested_wording: null });
const env = (base, over = {}) => ({ QAV_LLM_API_KEY: "test-key-not-real", QAV_LLM_BASE_URL: base, QAV_LLM_MODEL: "claude-haiku-5-5", ...over });
const newStore = async () => new Store(await mkdtemp(join(tmpdir(), "qav-ai-"))).init();

test("model output validation: strict fields, only catalogued citations, no causal claims, no secrets", () => {
  assert.equal(validateLlmOutput(goodText, catalog).hypotheses[0].confidence, "medium");
  const bad = (o) => assert.throws(() => validateLlmOutput(JSON.stringify(o), catalog), (e) => e.code === "llm_invalid");
  const h = (over) => ({ summary_label: "x", hypotheses: [{ statement: "ok", supporting_citation_keys: ["c000"], confidence: "low", discriminating_check: "c", ...over }], suggested_wording: null });
  bad(h({ supporting_citation_keys: ["c999"] }));
  bad(h({ statement: "This change will rank #1 and is guaranteed" }));
  bad(h({ statement: "email a@b.com" }));
  bad(h({ confidence: "high" }));
  bad({ ...h({}), extra: 1 });
  assert.throws(() => validateLlmOutput("not json", catalog), (e) => e.code === "llm_invalid");
  // medium confidence needs two independent source families, otherwise it is lowered
  assert.equal(validateLlmOutput(JSON.stringify(h({ confidence: "medium" })), catalog).hypotheses[0].confidence, "low");
});

test("no key configured: the model is simply off (no request, no error)", async () => {
  const r = await askModel({ store: await newStore(), cfg: llmConfig({}), opportunity: opp, deterministic: det, catalog });
  assert.equal(r.status, "not_configured");
});

test("successful request: cost is settled from reported usage, key sent only as a header, output validated", async () => {
  const p = await provider((res) => res.end(JSON.stringify({ content: [{ type: "text", text: goodText }], usage: { input_tokens: 1000, output_tokens: 200 } })));
  try {
    const store = await newStore();
    const cfg = llmConfig(env(p.base));
    const r = await askModel({ store, cfg, opportunity: opp, deterministic: det, catalog });
    assert.equal(r.status, "ok");
    assert.equal(p.calls.length, 1);
    assert.equal(p.calls[0].headers["x-api-key"], "test-key-not-real");
    assert.ok(!JSON.stringify(p.calls[0].body).includes("test-key-not-real"));
    assert.equal(p.calls[0].body.model, "claude-haiku-5-5");
    assert.ok(p.calls[0].body.max_tokens <= 1500);
    assert.ok(!("tools" in p.calls[0].body));
    // 1000 in × $0.10/M + 200 out × $0.50/M
    assert.ok(Math.abs(r.cost_usd - 0.0002) < 1e-9, String(r.cost_usd));
    const d = await store.read();
    assert.equal(d.ai_ledger.length, 1);
    assert.equal(d.ai_ledger[0].state, "settled");
    assert.ok(spentThisMonth(d) < 0.001);
  } finally { p.srv.close(); }
});

test("provider failure keeps the worst-case reservation, makes no retry, and the deterministic result is unaffected", async () => {
  const p = await provider((res) => { res.writeHead(400).end("{}"); });
  try {
    const store = await newStore();
    const r = await askModel({ store, cfg: llmConfig(env(p.base)), opportunity: opp, deterministic: det, catalog });
    assert.equal(r.status, "provider_unavailable");
    assert.equal(p.calls.length, 1); // no automatic retry
    const d = await store.read();
    assert.equal(d.ai_ledger[0].state, "held_uncertain");
    assert.ok(spentThisMonth(d) > 0); // the hold counts against the monthly limit
  } finally { p.srv.close(); }
});

test("budget guards refuse BEFORE any request: per-investigation cap, monthly cap, unknown model price", async () => {
  const p = await provider((res) => res.end("{}"));
  try {
    const store = await newStore();
    assert.equal((await askModel({ store, cfg: llmConfig(env(p.base, { QAV_LLM_MAX_USD_PER_INVESTIGATION: "0.000001" })), opportunity: opp, deterministic: det, catalog })).status, "budget_refused");
    assert.equal((await askModel({ store, cfg: llmConfig(env(p.base, { QAV_LLM_MODEL: "some-unpriced-model" })), opportunity: opp, deterministic: det, catalog })).status, "budget_refused");
    assert.equal((await askModel({ store, cfg: llmConfig(env(p.base, { QAV_LLM_MONTHLY_USD: "0.0000001" })), opportunity: opp, deterministic: det, catalog })).status, "budget_refused");
    assert.equal(p.calls.length, 0);
    assert.equal((await store.read()).ai_ledger.length, 0);
    assert.ok(worstCaseUsd(llmConfig(env(p.base)), 3000) < 0.01);
  } finally { p.srv.close(); }
});

test("monthly cap accumulates across requests and then stops spending", async () => {
  const p = await provider((res) => res.end(JSON.stringify({ content: [{ type: "text", text: goodText }], usage: { input_tokens: 100, output_tokens: 10000 } })));
  try {
    const store = await newStore();
    // each settled request costs $0.005 (10,000 output tokens at $0.50/M); a $0.012 month allows three
    const cfg = llmConfig(env(p.base, { QAV_LLM_MONTHLY_USD: "0.012", QAV_LLM_MAX_OUTPUT_TOKENS: "700" }));
    const results = [];
    for (let i = 0; i < 5; i++) results.push((await askModel({ store, cfg, opportunity: opp, deterministic: det, catalog })).status);
    assert.ok(results.includes("ok") && results.includes("budget_refused"), results.join(","));
    assert.ok(p.calls.length <= 3 && p.calls.length >= 2, String(p.calls.length));
  } finally { p.srv.close(); }
});

test("non-https provider URL is refused except loopback", async () => {
  const store = await newStore();
  await assert.rejects(askModel({ store, cfg: llmConfig(env("http://example.com")), opportunity: opp, deterministic: det, catalog }), (e) => e.code === "llm_config");
});

test("end to end: with a model enabled the dashboard result still stands if the provider fails", async () => {
  const p = await provider((res) => { res.writeHead(503).end("{}"); });
  const saved = { ...process.env };
  Object.assign(process.env, env(p.base));
  try {
    await withDemo(async ({ call, project }) => {
      const inv = (await call("/api/projects/" + project.id + "/investigate", { max_pages: 8, use_llm: true })).json;
      assert.ok(inv.opportunities.length > 0);
      const withLlm = inv.opportunities.filter((o) => o.finding.llm);
      assert.ok(withLlm.length >= 1 && withLlm.every((o) => o.finding.llm.status === "provider_unavailable"));
      assert.ok(inv.opportunities.every((o) => o.finding.deterministic.status === "diagnosis_supported"));
      assert.ok(withLlm.length <= 3); // bounded model calls per investigation
      const usage = (await call("/api/usage")).json;
      assert.ok(usage.uncertain_holds >= 1);
    });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    p.srv.close();
  }
});

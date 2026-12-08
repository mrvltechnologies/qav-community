import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withDemo } from "../tools/test-helpers.mjs";

test("full journey on the synthetic site: inspect → finding with cited evidence → decide → implement → outcome → survives restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qav-journey-"));
  try {
    let recId, hash;
    await withDemo(async ({ call, project }) => {
      const inv = await call(`/api/projects/${project.id}/investigate`, { max_pages: 10 });
      assert.equal(inv.status, 201);
      const body = inv.json;
      // source health is explicit
      const crawl = body.source_health.find((h) => h.source === "crawl");
      assert.ok(["ok", "partial"].includes(crawl.status));
      assert.ok(crawl.blocked_by_robots >= 1, "robots.txt Disallow:/private/ must be honoured");
      assert.equal(body.source_health.find((h) => h.source === "gsc_import").status, "ok");
      // opportunities found by deterministic rules, ranked by score
      const kinds = body.opportunities.map((o) => `${o.kind}:${o.page}`);
      assert.ok(kinds.includes("technical_blocker:/snake-plant-care.html"), kinds.join(","));
      assert.ok(kinds.includes("technical_blocker:/old-page.html"), kinds.join(","));
      assert.ok(kinds.includes("on_page_hygiene:/watering-guide.html"), kinds.join(","));
      assert.ok(kinds.includes("striking_distance:/repotting.html"), kinds.join(","));
      const scores = body.opportunities.map((o) => o.score);
      assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
      // every finding cites stored evidence with provenance, and states its limits
      const o = body.opportunities.find((x) => x.kind === "technical_blocker" && x.page === "/snake-plant-care.html");
      assert.equal(o.finding.deterministic.status, "diagnosis_supported");
      assert.ok(o.evidence.length >= 2 && o.evidence.every((e) => e.source_ref && e.metric && e.observed_at));
      assert.ok(o.evidence.some((e) => e.metric === "noindex" && e.value === true));
      assert.ok(o.finding.deterministic.limitations.some((l) => /Associations only/.test(l)));
      assert.equal(o.finding.llm, null);

      const recs = (await call(`/api/recommendations?project=${project.id}`)).json;
      assert.ok(recs.length >= 4 && recs.every((r) => r.state === "proposed"));
      const rec = recs[0];
      recId = rec.id;
      hash = rec.proposal_hash;
      // approval is bound to the reviewed hash and needs a named actor
      assert.equal((await call(`/api/recommendations/${rec.id}/decision`, { decision: "approve", actor: "Alex", proposal_hash: "bad" })).status, 409);
      assert.equal((await call(`/api/recommendations/${rec.id}/decision`, { decision: "approve", actor: "", proposal_hash: rec.proposal_hash })).status, 400);
      const ok = await call(`/api/recommendations/${rec.id}/decision`, { decision: "approve", actor: "Alex", note: "go", proposal_hash: rec.proposal_hash });
      assert.equal(ok.status, 200);
      // cannot skip steps
      assert.equal((await call(`/api/recommendations/${rec.id}/outcome`, { actor: "Alex", before: { clicks: 1, impressions: 100, days: 28 }, after: { clicks: 2, impressions: 100, days: 28 } })).status, 409);
      assert.equal((await call(`/api/recommendations/${rec.id}/implemented`, { actor: "Alex", implemented_on: "2999-01-01" })).status, 400);
      assert.equal((await call(`/api/recommendations/${rec.id}/implemented`, { actor: "Alex" })).status, 200);
      // a second investigation does not duplicate an open recommendation
      const again = await call(`/api/projects/${project.id}/investigate`, { max_pages: 10 });
      assert.equal(again.json.new_recommendations.length, 0);
      assert.equal((await call(`/api/projects/${project.id}/investigations`)).json.length, 2);
    }, dir);

    // restart: a new process opens the same data directory
    await withDemo(async ({ call }) => {
      const state = (await call("/api/state")).json;
      assert.equal(state.projects.length >= 1, true);
      const recs = (await call("/api/recommendations")).json;
      const rec = recs.find((r) => r.id === recId);
      assert.equal(rec.state, "implemented");
      assert.equal(rec.proposal_hash, hash);
      assert.deepEqual(rec.decisions.map((d) => d.decision), ["approve", "implemented"]);
      const out = await call(`/api/recommendations/${recId}/outcome`, { actor: "Alex", before: { clicks: 10, impressions: 1000, days: 28 }, after: { clicks: 30, impressions: 1100, days: 28 } });
      assert.equal(out.status, 200);
      assert.equal(out.json.comparison.direction, "up");
      assert.match(out.json.comparison.caveats.join(" "), /Association only/);
      assert.equal((await call("/api/recommendations")).json.find((r) => r.id === recId).state, "measured");
    }, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("insufficient evidence is a truthful result: no GSC data and no crawl yields no fabricated finding", async () => {
  await withDemo(async ({ call }) => {
    const p = (await call("/api/projects", { name: "Empty", url: "https://example.org/" })).json;
    const inv = (await call(`/api/projects/${p.id}/investigate`, { crawl: false })).json;
    assert.equal(inv.opportunities.length, 0);
    assert.ok(inv.missing_evidence.some((m) => /Search Console/.test(m)));
    assert.equal(inv.source_health.find((h) => h.source === "crawl").status, "skipped");
    assert.equal((await call("/api/recommendations?project=" + p.id)).json.length, 0);
  });
});

test("outcome comparison flags low volume and never claims causation", async () => {
  const { compareWindows } = await import("../src/workflow.mjs");
  const c = compareWindows({ clicks: 1, impressions: 40, days: 28 }, { clicks: 5, impressions: 60, days: 28 });
  assert.equal(c.direction, "inconclusive");
  assert.ok(c.caveats.some((x) => /Low volume/.test(x)));
  assert.throws(() => compareWindows({ clicks: 5, impressions: 1, days: 28 }, { clicks: 1, impressions: 10, days: 28 }));
});

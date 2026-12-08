import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import http from "node:http";
import { writeFile, mkdtemp, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseGscCsv, parseCsv, aggregateByPage, fetchSearchAnalytics } from "../src/gsc.mjs";
import { parsePage } from "../src/inspect.mjs";
import { makeEvidence, assemblePack, citationCatalog, resolveCitations } from "../src/evidence.mjs";
import { deriveOpportunities, expectedCtr, pagePath } from "../src/score.mjs";
import { Store } from "../src/store.mjs";

test("CSV: quotes, BOM, percent CTR; invalid rows are rejected with the row number", () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x,y","he said ""hi"""\r\n'), [["a", "b"], ["x,y", 'he said "hi"']]);
  const rows = parseGscCsv('Top queries,Clicks,Impressions,CTR,Position\n"a,b",3,100,3%,4.5\n');
  assert.equal(rows[0].query, "a,b");
  assert.equal(rows[0].position, 4.5);
  assert.throws(() => parseGscCsv("Page,Clicks,Impressions\n/x,abc,10\n"), /Row 2: invalid clicks/);
  assert.throws(() => parseGscCsv("Page,Clicks,Impressions\n/x,11,10\n"), /clicks exceed impressions/);
  assert.throws(() => parseGscCsv("Foo,Bar\n1,2\n"), /Clicks, Impressions/);
});

test("page parsing: title, meta, robots, canonical, h1s, alt text, JSON-LD", () => {
  const html = '<html lang="en"><head><title> A &amp; B </title><meta name="description" content="d"><meta name="robots" content="noindex,follow"><link rel="canonical" href="/x"><script type="application/ld+json">{"@type":"Article"}</script><script>var x="<h1>no</h1>"</script></head><body><h1>One</h1><h1>Two</h1><img src=a alt="ok"><img src=b><p>' + "word ".repeat(250) + "</p></body></html>";
  const p = parsePage(html, "https://e.com/p");
  assert.equal(p.title, "A & B");
  assert.equal(p.description, "d");
  assert.match(p.robots_meta, /noindex/);
  assert.equal(p.canonical, "/x");
  assert.equal(p.h1s.length, 2);
  assert.equal(p.images_missing_alt, 1);
  assert.deepEqual(p.json_ld_types, ["Article"]);
  assert.ok(p.word_count >= 250);
  assert.equal(p.lang, "en");
});

test("evidence: provenance is mandatory, secrets are never stored, citation keys resolve server-side", () => {
  assert.throws(() => makeEvidence({ project_id: "p", source_type: "crawl", source_ref: "", metric: "m", value: 1 }), /provenance/);
  assert.throws(() => makeEvidence({ project_id: "p", source_type: "nope", source_ref: "r", metric: "m", value: 1 }));
  const s = makeEvidence({ project_id: "p", source_type: "crawl", source_ref: "r", metric: "title", value: "mail me: a@b.com", dimensions: { page: "/x" } });
  assert.equal(s.value, "[omitted: looks sensitive]");
  const a = makeEvidence({ project_id: "p", source_type: "crawl", source_ref: "r", metric: "status_code", value: 200, dimensions: { page: "/x" } });
  const b = makeEvidence({ project_id: "p", source_type: "crawl", source_ref: "r", metric: "unknown_value", value: null });
  const pack = assemblePack("p", [a, b, a], []);
  assert.equal(pack.evidence.length, 2);
  const cat = citationCatalog(pack);
  assert.equal(cat.length, 1); // null values are not citable
  assert.equal(resolveCitations([cat[0].citation_key], cat)[0].value, 200);
  assert.throws(() => resolveCitations(["c999"], cat), /Unknown citation/);
  assert.throws(() => assemblePack("other", [a]), /another project/);
  const d1 = assemblePack("p", [a]).input_digest;
  const later = makeEvidence({ ...a, observed_at: new Date(Date.now() - 1000).toISOString(), valid_until: new Date(Date.now() + 9e9).toISOString() });
  assert.equal(assemblePack("p", [later]).input_digest, d1); // timestamps are excluded from the digest
});

const ev = (metric, value, page = "/p") =>
  makeEvidence({ project_id: "p", source_type: metric.startsWith("gsc") ? "gsc_import" : "crawl", source_ref: "t", metric, value, dimensions: { page }, authority: metric.startsWith("gsc") ? "user_supplied" : "first_party" });

test("scoring is deterministic and gated by minimum volume", () => {
  const items = [ev("gsc_impressions", 2000), ev("gsc_clicks", 20), ev("gsc_ctr", 0.01), ev("gsc_position", 3), ev("status_code", 200), ev("noindex", false), ev("title_length", 50), ev("description_length", 120), ev("h1_count", 1), ev("word_count", 500)];
  const a = deriveOpportunities(assemblePack("p", items));
  const b = deriveOpportunities(assemblePack("p", [...items].reverse()));
  assert.deepEqual(a, b);
  assert.equal(a[0].kind, "ctr_gap");
  assert.ok(expectedCtr(3) > 0.1 && a[0].metrics.missed_clicks > 100);
  const small = assemblePack("p", [ev("gsc_impressions", 20), ev("gsc_clicks", 0), ev("gsc_ctr", 0), ev("gsc_position", 3)]);
  assert.equal(deriveOpportunities(small).length, 0); // below 100 impressions: no verdict
  assert.equal(pagePath("https://x.com/a/index.html"), "/a");
  assert.equal(pagePath("/a/"), "/a");
  assert.equal(pagePath("https://x.com/"), "/");
});

test("Search Console API client: RS256 service-account JWT is signed correctly; pagination; 403 is explained", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const dir = await mkdtemp(join(tmpdir(), "qav-gsc-"));
  const keyFile = join(dir, "key.json");
  await writeFile(keyFile, JSON.stringify({ type: "service_account", client_email: "qav@test.iam", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));
  await chmod(keyFile, 0o600);
  let verified = false, calls = 0, mode = "ok";
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      if (req.url === "/token") {
        const [h, c, s] = new URLSearchParams(body).get("assertion").split(".");
        verified = createVerify("RSA-SHA256").update(h + "." + c).verify(publicKey, s, "base64url") && JSON.parse(Buffer.from(c, "base64url")).iss === "qav@test.iam";
        return res.end(JSON.stringify({ access_token: "tok" }));
      }
      assert.equal(req.headers.authorization, "Bearer tok");
      if (mode === "403") { res.writeHead(403); return res.end("{}"); }
      calls++;
      const start = JSON.parse(body).startRow;
      const rows = Array.from({ length: start === 0 ? 1000 : 5 }, (_, i) => ({ keys: ["https://e.com/p" + (start + i), "q"], clicks: 1, impressions: 10, position: 3 }));
      res.end(JSON.stringify({ rows }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  process.env.QAV_GSC_TEST_ENDPOINT = "http://127.0.0.1:" + srv.address().port;
  try {
    const out = await fetchSearchAnalytics({ credentialsPath: keyFile, siteUrl: "sc-domain:e.com", start: "2026-01-01", end: "2026-01-28" });
    assert.equal(verified, true);
    assert.equal(out.rows.length, 1005);
    assert.equal(calls, 2);
    assert.equal(aggregateByPage(out.rows).length, 1005);
    mode = "403";
    await assert.rejects(fetchSearchAnalytics({ credentialsPath: keyFile, siteUrl: "x", start: "a", end: "b" }), (e) => e.code === "gsc_forbidden" && /service account email/.test(e.message));
    await assert.rejects(fetchSearchAnalytics({ credentialsPath: join(dir, "missing.json"), siteUrl: "x", start: "a", end: "b" }), (e) => e.code === "gsc_credentials_missing");
  } finally {
    delete process.env.QAV_GSC_TEST_ENDPOINT;
    srv.close();
  }
});

test("store: concurrent transactions serialize, failures roll back, and a stale lock fails closed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qav-store-"));
  const store = await new Store(dir).init();
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.transaction((d) => { d.events.push(i); })));
  assert.equal((await store.read()).events.length, 20);
  await assert.rejects(store.transaction((d) => { d.events.push("x"); throw new Error("boom"); }), /boom/);
  assert.equal((await store.read()).events.length, 20); // nothing written
  await writeFile(join(dir, "data.lock"), "99999");
  const t = Date.now();
  await assert.rejects(store.transaction(() => {}), (e) => e.code === "store_locked");
  assert.ok(Date.now() - t >= 7000);
});

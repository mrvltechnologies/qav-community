import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { isPrivateAddress, assertHostAllowed, fetchSafe, parseRobots } from "../src/crawler.mjs";
import { looksSensitive, clampText, parseHttpUrl } from "../src/util.mjs";
import { validateAdapterName } from "../src/edition.mjs";
import { withDemo } from "../tools/test-helpers.mjs";

test("private/loopback/metadata addresses are classified as non-public", () => {
  for (const a of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"]) assert.equal(isPrivateAddress(a), false, a);
});

test("IP-literal hosts (incl. decimal forms) are refused unless operator-allowed", () => {
  for (const u of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://10.1.2.3/", "http://2130706433/"]) {
    assert.throws(() => assertHostAllowed(new URL(u), []), (e) => e.code === "ssrf_blocked", u);
  }
  assert.doesNotThrow(() => assertHostAllowed(new URL("http://127.0.0.1/"), ["127.0.0.1"]));
});

test("localhost by name is refused at connect time, and so is a redirect into a private range", async () => {
  await assert.rejects(fetchSafe("http://localhost:9/"), (e) => e.code === "ssrf_blocked");
  const srv = http.createServer((req, res) => { res.writeHead(302, { location: "http://169.254.169.254/latest" }).end(); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    // 127.0.0.1 is allowed by the operator, but the redirect target must be re-validated on its own.
    await assert.rejects(fetchSafe(`http://127.0.0.1:${srv.address().port}/`, { allowPrivateHosts: ["127.0.0.1"] }), (e) => e.code === "ssrf_blocked");
  } finally { srv.close(); }
});

test("only http(s) URLs without embedded credentials are accepted", () => {
  for (const u of ["file:///etc/passwd", "ftp://x/", "javascript:alert(1)", "http://user:pw@example.com/"]) assert.throws(() => parseHttpUrl(u));
});

test("robots.txt: longest match wins, wildcard and end anchors, specific agent beats *", () => {
  const r = parseRobots("User-agent: *\nDisallow: /private/\nAllow: /private/public.html\nDisallow: /*.pdf$\nCrawl-delay: 2\n");
  assert.equal(r.allowed("/private/x.html"), false);
  assert.equal(r.allowed("/private/public.html"), true);
  assert.equal(r.allowed("/a/b.pdf"), false);
  assert.equal(r.allowed("/a/b.pdfx"), true);
  assert.equal(r.delay, 2);
  assert.equal(parseRobots("User-agent: qav-community\nDisallow: /\n\nUser-agent: *\nDisallow:\n").allowed("/x"), false);
});

test("secret-looking text is dropped, not partially redacted", () => {
  assert.equal(looksSensitive("contact me at a.person@example.com"), true);
  assert.equal(looksSensitive("api_key = abcdef123456"), true);
  assert.equal(looksSensitive("Bearer abcdef12345678"), true);
  assert.equal(clampText("password: hunter2hunter2"), "[omitted: looks sensitive]");
  assert.equal(looksSensitive("How often to water houseplants"), false);
});

test("reserved (private-namespace) adapter names cannot be loaded in Community", () => {
  for (const n of ["mrvl-private", "mrvl", "marvel-internal", "private-x", "internal-db"]) assert.throws(() => validateAdapterName(n), (e) => e.code === "adapter_reserved", n);
  assert.doesNotThrow(() => validateAdapterName("my-analytics"));
});

test("server: Host-header and CSRF protections", async () => {
  await withDemo(async ({ app, call }) => {
    const bad = await fetch(app.url, { headers: { host: "evil.example" } }).catch(() => null);
    // fetch forbids overriding Host in some runtimes; use raw http for a precise check
    const status = await new Promise((resolve) => { const r = http.request({ host: "127.0.0.1", port: app.port, path: "/api/state", headers: { host: "evil.example" } }, (res) => { res.resume(); resolve(res.statusCode); }); r.end(); });
    assert.equal(status, 421); void bad;
    assert.equal((await call("/api/projects", { name: "x", url: "https://example.com/" }, { token: "wrong" })).status, 403);
    assert.equal((await call("/api/projects", { name: "x", url: "https://example.com/" }, { headers: { origin: "http://evil.example" } })).status, 403);
    const noJson = await fetch(app.url + "api/projects", { method: "POST", headers: { "x-qav-token": app.token, "content-type": "text/plain" }, body: "x" });
    assert.equal(noJson.status, 415);
    const big = await fetch(app.url + "api/projects", { method: "POST", headers: { "x-qav-token": app.token, "content-type": "application/json" }, body: JSON.stringify({ name: "x".repeat(2_100_000) }) }).catch(() => ({ status: 413 }));
    assert.ok([413, 0].includes(big.status) || big.status === 413);
  });
});

test("server: web API cannot register a private/metadata target that the operator did not allow", async () => {
  await withDemo(async ({ call, project }) => {
    const r = await call("/api/projects", { name: "metadata", url: "http://169.254.169.254/" });
    assert.equal(r.status, 201); // registration is just a record...
    const inv = await call(`/api/projects/${r.json.id}/investigate`, { max_pages: 3, crawl: true });
    assert.equal(inv.status, 201);
    const crawl = inv.json.source_health.find((h) => h.source === "crawl");
    assert.equal(crawl.status, "failed"); // ...but crawling it is refused
    assert.match(crawl.error, /non-public address/);
    assert.ok(project.id);
  });
});

test("paid features are enforced through the entitlement contract, not hidden UI", async () => {
  await withDemo(async ({ call }) => {
    const r = await call("/api/schedules", {});
    assert.equal(r.status, 501);
    assert.equal(r.json.code, "feature_unavailable");
  });
});

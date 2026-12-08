import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPrivateAddress, assertHostAllowed } from "../src/crawler.mjs";
import { redactSecrets } from "../src/util.mjs";
import { createApp } from "../src/server.mjs";
import { Store } from "../src/store.mjs";
import { proposalHash } from "../src/investigate.mjs";
import { decide } from "../src/workflow.mjs";
import { withDemo } from "../tools/test-helpers.mjs";

test("IPv6 forms that embed a private IPv4 or a non-global range are blocked; public addresses stay allowed", () => {
  for (const a of ["::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "::7f00:1", "::127.0.0.1", "2002:7f00:1::1", "2002:a9fe:a9fe::1", "fec0::1", "fe80::1%en0", "fc00::1", "2001:db8::1", "ff02::1", "::"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2a00:1450:4009:81f::200e"]) assert.equal(isPrivateAddress(a), false, a);
  for (const u of ["http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/", "http://[::ffff:7f00:1]/", "http://[2002:7f00:1::1]/"]) assert.throws(() => assertHostAllowed(new URL(u), []), (e) => e.code === "ssrf_blocked", u);
});

test("the server refuses to bind to a non-loopback address", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qav-bind-"));
  try {
    for (const host of ["0.0.0.0", "::", "192.168.1.5", "example.com"]) await assert.rejects(createApp({ dataDir: dir, host, port: 0 }), (e) => e.code === "unsafe_bind", host);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("responses carry a strict CSP and anti-framing headers; cross-site mutations are refused", async () => {
  await withDemo(async ({ app }) => {
    const res = await fetch(app.url);
    const csp = res.headers.get("content-security-policy");
    for (const d of ["default-src 'none'", "script-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'none'"]) assert.ok(csp.includes(d), d);
    assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    const bad = await fetch(app.url + "api/projects", { method: "POST", headers: { "content-type": "application/json", "x-qav-token": app.token, "sec-fetch-site": "cross-site" }, body: "{}" });
    assert.equal(bad.status, 403);
  });
});

test("redactSecrets removes keys, bearer tokens, JWTs, private keys and assignments", () => {
  process.env.QAV_LLM_API_KEY = "sk-ant-unit-test-key-123456";
  try {
    const out = redactSecrets("fail sk-ant-unit-test-key-123456 Bearer abcdefghijkl1234 eyJhbGciOiJIUzI1NiJ9.abc.def api_key=supersecret99 -----BEGIN PRIVATE KEY-----\nMIIB\n-----END PRIVATE KEY-----");
    for (const s of ["sk-ant", "abcdefghijkl1234", "eyJhbGci", "supersecret99", "MIIB"]) assert.ok(!out.includes(s), s);
  } finally { delete process.env.QAV_LLM_API_KEY; }
});

test("data directory and file are owner-only", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "qav-perm-"));
  try {
    const s = await new Store(join(dir, "d")).init();
    await s.transaction((d) => { d.events.push({ x: 1 }); });
    assert.equal((await stat(join(dir, "d"))).mode & 0o777, 0o700);
    assert.equal((await stat(join(dir, "d", "data.json"))).mode & 0o777, 0o600);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("approval is refused when the stored recommendation was altered after it was proposed", async () => {
  await withDemo(async ({ app, call, project }) => {
    assert.equal((await call(`/api/projects/${project.id}/investigate`, { max_pages: 10 })).status, 201);
    const rec = Object.values((await app.store.read()).recommendations)[0];
    assert.ok(rec, "an investigation must produce a recommendation");
    assert.equal(proposalHash(rec), rec.proposal_hash);
    await app.store.transaction((d) => { d.recommendations[rec.id].action = "Tampered action"; });
    await assert.rejects(decide(app.store, rec.id, { decision: "approve", actor: "t", proposal_hash: rec.proposal_hash }), (e) => e.code === "hash_mismatch");
  });
});

test("source has no dynamic code execution, shell access or inline handlers", async () => {
  const files = [];
  for (const d of ["src", "public", "bin"]) for (const f of await readdir(d)) files.push(join(d, f));
  for (const f of files) {
    const t = await readFile(f, "utf8");
    assert.ok(!/\beval\s*\(|new Function\s*\(|child_process|\bexecSync\b|\bspawn\s*\(/.test(t), `${f} uses dynamic execution`);
    if (f.endsWith(".html")) assert.ok(!/\son\w+\s*=|<script(?![^>]*\ssrc=)[^>]*>[^<]/i.test(t), `${f} has inline script`);
    if (f.endsWith("app.js")) assert.ok(!/innerHTML\s*=/.test(t) || /esc\(/.test(t), `${f} innerHTML without escaping`);
  }
});

test("a busy default port falls back to the next free one; a busy explicit port fails clearly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qav-port-"));
  const blocker = (await import("node:net")).createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  const busy = blocker.address().port;
  try {
    await assert.rejects(createApp({ dataDir: dir, port: busy }), (e) => e.code === "port_in_use" && /--port/.test(e.message));
    const app = await createApp({ dataDir: dir, port: busy, portFallback: true });
    try { assert.notEqual(app.port, busy); assert.equal(app.requestedPort, busy); } finally { await app.close(); }
  } finally { blocker.close(); await rm(dir, { recursive: true, force: true }); }
});

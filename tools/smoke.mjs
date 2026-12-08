// First-run smoke check: starts the real CLI as a separate process, adds nothing by hand, and walks
// the whole journey on the synthetic sample: inspect → evidence-backed finding → decision → restart → persisted.
// Usage: node tools/smoke.mjs [path-to-package-root]   (default: this package)
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
const dataDir = await mkdtemp(join(tmpdir(), "qav-smoke-"));
const checks = [];
const ok = (name, cond, detail = "") => { checks.push({ name, pass: Boolean(cond), detail }); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`); };

function start() {
  return new Promise((res, rej) => {
    // QAV_SMOKE_CMD (JSON array) lets release checks run the same journey against an installed package.
    const cmd = process.env.QAV_SMOKE_CMD ? JSON.parse(process.env.QAV_SMOKE_CMD) : [process.execPath, join(root, "bin/qav.mjs")];
    const child = spawn(cmd[0], [...cmd.slice(1), "demo", "--data", dataDir, "--port", "0"], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, QAV_LLM_API_KEY: "" } });
    let out = "";
    const timer = setTimeout(() => rej(new Error("server did not start: " + out)), 15000);
    child.stdout.on("data", (d) => { out += d; const m = out.match(/running at (http:\/\/127\.0\.0\.1:\d+\/)/); if (m) { clearTimeout(timer); res({ child, url: m[1] }); } });
    child.stderr.on("data", (d) => (out += d));
    child.on("exit", (c) => { if (c) rej(new Error("exited " + c + ": " + out)); });
  });
}
const session = async (url) => {
  const html = await (await fetch(url)).text();
  const token = html.match(/name="qav-token" content="([a-f0-9]+)"/)?.[1];
  const call = async (path, body) => { const r = await fetch(url.slice(0, -1) + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json", "x-qav-token": token }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  return { html, token, call };
};
const stop = (child) => new Promise((r) => { child.once("exit", r); child.kill("SIGINT"); });

try {
  let { child, url } = await start();
  let s = await session(url);
  ok("dashboard loads", s.html.includes("QAV") && s.token, url);
  const state = (await s.call("/api/state")).json;
  ok("edition is community, no account needed", state.edition === "community" && state.projects.length === 1);
  const project = state.projects[0];
  ok("sample project is registered (synthetic data)", /synthetic/i.test(project.name));
  const inv = await s.call(`/api/projects/${project.id}/investigate`, { max_pages: 10 });
  ok("investigation runs without any model or network", inv.status === 201 && inv.json.opportunities.length >= 4, `${inv.json.opportunities?.length} opportunities`);
  ok("source health is reported (crawl + imported GSC)", ["crawl", "gsc_import"].every((n) => inv.json.source_health.some((h) => h.source === n && h.status !== "failed")));
  const top = inv.json.opportunities[0];
  ok("top finding cites stored evidence with provenance", top.evidence.length >= 2 && top.evidence.every((e) => e.source_ref && e.metric), `${top.kind} ${top.page} score ${top.score}`);
  ok("no model was used (deterministic mode)", inv.json.opportunities.every((o) => o.finding.llm === null));
  const recs = (await s.call("/api/recommendations")).json;
  const dec = await s.call(`/api/recommendations/${recs[0].id}/decision`, { decision: "approve", actor: "smoke", note: "first-run check", proposal_hash: recs[0].proposal_hash });
  ok("decision recorded", dec.status === 200);
  await stop(child);

  ({ child, url } = await start());
  s = await session(url);
  const after = (await s.call("/api/recommendations")).json.find((r) => r.id === recs[0].id);
  ok("decision persists across restart", after?.state === "approved" && after.decisions[0].actor === "smoke");
  const history = (await s.call(`/api/projects/${project.id}/investigations`)).json;
  ok("investigation history persists across restart", history.length === 1);
  await stop(child);
} catch (e) {
  ok("smoke run completed", false, e.message);
} finally {
  await rm(dataDir, { recursive: true, force: true });
}
const failed = checks.filter((c) => !c.pass);
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);

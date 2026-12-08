import http from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./server.mjs";
import { registerProject } from "./investigate.mjs";
import { parseGscCsv } from "./gsc.mjs";
import { newId, nowIso } from "./util.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "examples");
const TYPES = { ".html": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8" };

/** Serve the synthetic sample site on loopback. Static, read-only, confined to examples/sample-site. */
export function startSampleSite(port = 0) {
  const base = join(ROOT, "sample-site");
  const server = http.createServer(async (req, res) => {
    const p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
    const file = join(base, p === "/" || p === "\\" ? "index.html" : p);
    if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      const ext = file.slice(file.lastIndexOf("."));
      res.writeHead(200, { "content-type": TYPES[ext] ?? "application/octet-stream" }).end(body);
    } catch { res.writeHead(404, { "content-type": "text/html" }).end("<h1>Not found</h1>"); }
  });
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", () => { server.removeListener("error", reject); resolve({ server, port: server.address().port }); }); });
}

/** Start the sample site on a preferred port, falling back to any free port. */
async function listenSample(preferred) {
  try { return await startSampleSite(preferred); } catch (e) { if (e.code === "EADDRINUSE") return startSampleSite(0); throw e; }
}

/**
 * Start the app plus the sample site. The sample project is a single, flagged record: if the sample
 * site comes up on a different port next time, that record follows it instead of a duplicate appearing.
 */
export async function startDemo({ dataDir, port = 3219, portFallback = false, samplePort = 3220 }) {
  const site = await listenSample(samplePort);
  const app = await createApp({ dataDir, port, portFallback, allowPrivateHosts: ["127.0.0.1"] }).catch(async (e) => { await new Promise((r) => site.server.close(r)); throw e; });
  const url = `http://127.0.0.1:${site.port}/`;
  const data = await app.store.read();
  let project = Object.values(data.projects).find((p) => p.sample);
  if (!project) {
    project = await registerProject(app.store, { name: "Greenleaf (synthetic sample)", url }, { allowPrivateHosts: ["127.0.0.1"] });
    const rows = parseGscCsv(await readFile(join(ROOT, "sample-gsc.csv"), "utf8"));
    await app.store.transaction((d) => {
      d.projects[project.id].sample = true;
      d.gsc_snapshots.push({ id: newId("gsc"), project_id: project.id, at: nowIso(), label: "synthetic sample (28 days)", rows });
    });
  } else if (project.url !== url) {
    await app.store.transaction((d) => { d.projects[project.id].url = url; });
  }
  return { app, site, project, close: async () => { await app.close(); await new Promise((r) => site.server.close(r)); } };
}

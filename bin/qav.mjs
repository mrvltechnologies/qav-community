#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createApp } from "../src/server.mjs";
import { startDemo } from "../src/demo.mjs";
import { Store } from "../src/store.mjs";
import { registerProject, runInvestigation } from "../src/investigate.mjs";
import { loadAdapters } from "../src/edition.mjs";
import { QavError, redactSecrets } from "../src/util.mjs";

const HELP = `QAV Community — self-hosted, evidence-backed SEO intelligence

Usage:
  qav serve   [--data DIR] [--port N] [--config FILE] [--adapter FILE]
  qav demo    [--data DIR] [--port N]      Sample site + synthetic data, no network needed
  qav inspect URL [--data DIR] [--pages 25]   Register (if new) and inspect a site from the terminal

Optional model reasoning (bring your own key): set QAV_LLM_API_KEY (see README).
The dashboard listens on 127.0.0.1 only, on the first free port from 3219 unless you pass --port.`;

function parseArgs(argv) {
  const out = { _: [], adapter: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; k === "adapter" ? out.adapter.push(v) : (out[k] = v); }
    else out._.push(a);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (args.version || cmd === "version") return console.log(createRequire(import.meta.url)("../package.json").version);
  if (!cmd || args.help) return console.log(HELP);
  let cfg = {};
  if (args.config) cfg = JSON.parse(await readFile(args.config, "utf8"));
  const dataDir = resolve(args.data ?? cfg.data_dir ?? "./data");
  const explicitPort = args.port !== undefined || cfg.port !== undefined;
  const port = Number(args.port ?? cfg.port ?? 3219);
  const portFallback = !explicitPort;
  const portNote = (app) => (app.port !== app.requestedPort ? `\nPort ${app.requestedPort} was busy, so QAV is using ${app.port}.` : "");
  if (cmd === "serve") {
    const adapters = await loadAdapters([...(cfg.adapters ?? []), ...args.adapter]);
    const app = await createApp({ dataDir, port, portFallback, host: "127.0.0.1", adapters, allowPrivateHosts: cfg.allow_private_hosts ?? [] });
    console.log(`QAV Community running at ${app.url}${portNote(app)}\nData: ${dataDir}\nStop with Ctrl-C.`);
    return;
  }
  if (cmd === "demo") {
    const d = await startDemo({ dataDir: resolve(args.data ?? "./data-demo"), port, portFallback });
    console.log(`QAV Community demo running at ${d.app.url}${portNote(d.app)}\nSample site (synthetic): http://127.0.0.1:${d.site.port}/\nOpen the dashboard, select "Greenleaf (synthetic sample)" and click Inspect site.\nStop with Ctrl-C.`);
    return;
  }
  if (cmd === "inspect") {
    const url = args._[1];
    if (!url) throw new QavError("Usage: qav inspect URL");
    const store = await new Store(dataDir).init();
    const data = await store.read();
    const origin = new URL(url).origin + "/";
    const project = Object.values(data.projects).find((p) => p.url === origin) ?? await registerProject(store, { name: new URL(url).hostname, url });
    const inv = await runInvestigation(store, project.id, { max_pages: Number(args.pages ?? 25) });
    console.log(`Investigation ${inv.id}: ${inv.status}`);
    for (const h of inv.source_health) console.log(`  source ${h.source}: ${h.status}${h.error ? " — " + h.error : ""}`);
    for (const o of inv.opportunities.slice(0, 10)) console.log(`  [${String(o.score).padStart(3)}] ${o.title}\n        ${o.summary}`);
    if (!inv.opportunities.length) console.log("  No opportunities found in the available evidence.");
    return;
  }
  console.log(HELP);
  process.exitCode = 1;
}

main().catch((e) => { console.error(redactSecrets(e instanceof QavError ? `Error: ${e.message}` : (e?.stack ?? e))); process.exit(1); });

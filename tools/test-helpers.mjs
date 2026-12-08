import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDemo } from "../src/demo.mjs";

export async function withDemo(fn, dataDir) {
  const dir = dataDir ?? (await mkdtemp(join(tmpdir(), "qav-test-")));
  const d = await startDemo({ dataDir: dir, port: 0 });
  const call = async (path, body, { token = d.app.token, headers = {} } = {}) => {
    const res = await fetch(d.app.url.slice(0, -1) + path, body === undefined ? { headers } : { method: "POST", headers: { "content-type": "application/json", "x-qav-token": token, ...headers }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try { return await fn({ ...d, call, dir }); } finally { await d.close(); if (!dataDir) await rm(dir, { recursive: true, force: true }); }
}

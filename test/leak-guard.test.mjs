import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", ".git", "data", "data-demo", "test", "dist", "build"]);

async function* walk(dir) {
  for (const name of await readdir(dir)) {
    if (SKIP.has(name)) continue;
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) yield* walk(p);
    else yield p;
  }
}

// Private MRVL names, infrastructure and credential shapes must never appear in the public package.
const FORBIDDEN = [
  /mrvl/i, /marvel[- ]?tech/i, /mrvltechnologies/i, /supabase/i, /taptrust/i, /attribr/i, /crashr/i, /cleanr/i, /imago/i,
  /ojxtyljuaivqbujlysem|pblzmoxcwpqywuyubdim/, /sk-ant-[a-z0-9_-]{10,}/i, /ghp_[a-z0-9]{20,}/i, /AKIA[0-9A-Z]{16}/, /eyJ[a-zA-Z0-9_-]{20,}\.[a-zA-Z0-9_-]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\/Users\/[A-Za-z0-9_-]+/,
];

const PUBLISHER_DOCS = new Set(["src/edition.mjs", "README.md", "SECURITY.md", "CONTRIBUTING.md", "docs/COMPARISON.md", "docs/ARCHITECTURE.md", "NOTICE.md", "CHANGELOG.md", "package.json", ".github/workflows/release.yml", "python/NOTICE.md", "python/README.md", "python/pyproject.toml", "python/src/qav_community/app/package.json", "python/src/qav_community/app/src/edition.mjs", ".github/PULL_REQUEST_TEMPLATE.md"]);
const COMPANY_NAME = [FORBIDDEN[0], FORBIDDEN[1], FORBIDDEN[2]];

test("the public package contains no private MRVL names, infrastructure ids, credential shapes or local paths", async () => {
  const hits = [];
  for await (const file of walk(ROOT)) {
    if (/\.(png|jpg|ico|zip|lock)$/.test(file) || file.endsWith("RELEASE_MANIFEST.json")) continue;
    const text = await readFile(file, "utf8");
    const rel = relative(ROOT, file);
    for (const rx of FORBIDDEN) {
      // The publisher's company name may appear in public documentation (attribution); nothing else private may.
      if (PUBLISHER_DOCS.has(rel) && COMPANY_NAME.includes(rx)) continue;
      if (rx.test(text)) hits.push(`${rel} ~ ${rx}`);
    }
  }
  assert.deepEqual(hits, []);
});

test("no runtime dependencies and no imports from outside the package", async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  for await (const file of walk(join(ROOT, "src"))) {
    const text = await readFile(file, "utf8");
    for (const m of text.matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
      const spec = m[1];
      assert.ok(spec.startsWith("node:") || spec.startsWith("./"), `${relative(ROOT, file)} imports ${spec}`);
    }
  }
});

test("community mode registers no hosted/paid capability", async () => {
  const { COMMUNITY_PLAN } = await import("../src/edition.mjs");
  for (const f of ["managed_hosting", "scheduled_observation", "multi_user", "team_approvals", "experiment_tracking", "managed_ai_allowance", "rich_integrations", "sso"]) assert.equal(COMMUNITY_PLAN.features[f], false, f);
});

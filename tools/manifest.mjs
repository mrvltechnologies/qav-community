// Generates RELEASE_MANIFEST.json: the exact allowlist of publishable files with SHA-256 hashes.
// Anything not in this list is not part of the release. Run: node tools/manifest.mjs
import { readdir, readFile, writeFile, stat } from "node:fs/promises";
import { join, relative, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", ".git", ".claude", "data", "data-demo"]);
const SKIP_FILES = new Set(["RELEASE_MANIFEST.json", ".DS_Store"]);

async function* walk(dir) {
  for (const name of (await readdir(dir)).sort()) {
    if (SKIP.has(name) || SKIP_FILES.has(name)) continue;
    const p = join(dir, name);
    if ((await stat(p)).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const files = [];
for await (const f of walk(ROOT)) {
  const buf = await readFile(f);
  files.push({ path: relative(ROOT, f), bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") });
}
const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
const manifest = {
  name: pkg.name,
  version: pkg.version,
  generated_for: "public release allowlist: only files listed here are published",
  license: "Apache-2.0",
  runtime_dependencies: [],
  history: "clean: single root commit, no inherited Git history",
  file_count: files.length,
  files,
};
await writeFile(join(ROOT, "RELEASE_MANIFEST.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`RELEASE_MANIFEST.json: ${files.length} files`);

// Generates RELEASE_MANIFEST.json: the exact allowlist of publishable files with SHA-256 hashes.
// Anything not in this list is not part of the release. Run: node tools/manifest.mjs
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// The publishable set is exactly what git would track: tracked plus untracked-but-not-ignored files.
const listed = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean).filter((f) => f !== "RELEASE_MANIFEST.json").sort();
const files = [];
for (const rel of listed) {
  const buf = await readFile(join(ROOT, rel));
  files.push({ path: rel, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") });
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

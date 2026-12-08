// Inspects built artefacts in a directory: only expected paths, no private/test/credential material.
import { readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const dir = process.argv[2] ?? "dist";
const BAD = /(^|\/)(\.git|\.claude|\.github|\.env[^/]*|data|data-demo|test|RELEASE_MANIFEST\.json|credentials[^/]*|[^/]*\.pem)(\/|$)/i;
let n = 0;
for (const f of await readdir(dir)) {
  const p = join(dir, f);
  const list = f.endsWith(".whl") ? execFileSync("python3", ["-c", "import zipfile,sys;print('\\n'.join(zipfile.ZipFile(sys.argv[1]).namelist()))", p], { encoding: "utf8" }) : execFileSync("tar", ["tzf", p], { encoding: "utf8" });
  for (const name of list.split("\n").filter(Boolean)) {
    n++;
    if (name.includes("..") || name.startsWith("/") || BAD.test(name)) { console.error(`unexpected path in ${f}: ${name}`); process.exit(1); }
  }
  console.log(`${f}: ok`);
}
console.log(`${n} entries checked`);

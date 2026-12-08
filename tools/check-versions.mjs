// Fails unless the npm package, the Python launcher and the changelog all carry the same version.
import { readFile } from "node:fs/promises";
const read = (p) => readFile(new URL(`../${p}`, import.meta.url), "utf8");
const npm = JSON.parse(await read("package.json")).version;
const pyproject = (await read("python/pyproject.toml")).match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const init = (await read("python/src/qav_community/__init__.py")).match(/__version__\s*=\s*"([^"]+)"/)?.[1];
const changelog = (await read("CHANGELOG.md")).match(/^## (\d+\.\d+\.\d+\S*)/m)?.[1];
const v = { npm, pyproject, python___version__: init, changelog_top: changelog };
if (new Set(Object.values(v)).size !== 1) { console.error("version mismatch", v); process.exit(1); }
console.log(`versions synchronised at ${npm}`);

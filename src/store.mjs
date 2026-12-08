import { mkdir, readFile, rename, open, unlink, copyFile, stat, chmod } from "node:fs/promises";
import { join } from "node:path";
import { QavError } from "./util.mjs";

const EMPTY = () => ({
  version: 1,
  projects: {},
  investigations: {},
  recommendations: {},
  decisions: [],
  outcomes: [],
  gsc_snapshots: [],
  ai_ledger: [],
  events: [],
});

/**
 * Single-host JSON store. All writes go through transaction(): an exclusive lock file,
 * a write to a temporary file, fsync, and an atomic rename. The previous generation is kept
 * as data.json.bak. It is a reference store for one machine, not a multi-user database.
 */
export class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, "data.json");
    this.lock = join(dir, "data.lock");
    this.queue = Promise.resolve();
  }

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // Tighten permissions even when the directory already existed (the user's data is theirs alone).
    if (process.platform !== "win32") await chmod(this.dir, 0o700).catch(() => {});
    try {
      await stat(this.file);
    } catch {
      await this.#write(EMPTY());
    }
    if (process.platform !== "win32") for (const f of [this.file, `${this.file}.bak`]) await chmod(f, 0o600).catch(() => {});
    return this;
  }

  async read() {
    const text = await readFile(this.file, "utf8");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new QavError("data.json is corrupt; restore data.json.bak", 500, "store_corrupt");
    }
    return { ...EMPTY(), ...data };
  }

  async #write(data) {
    const tmp = `${this.file}.${process.pid}.tmp`;
    const handle = await open(tmp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(data, null, 1));
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await copyFile(this.file, `${this.file}.bak`);
    } catch {
      /* first write */
    }
    await rename(tmp, this.file);
    if (process.platform !== "win32") await chmod(`${this.file}.bak`, 0o600).catch(() => {});
  }

  async #acquire() {
    const deadline = Date.now() + 8000;
    for (;;) {
      try {
        const h = await open(this.lock, "wx", 0o600);
        await h.writeFile(String(process.pid));
        await h.close();
        return;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        if (Date.now() > deadline) {
          throw new QavError(`Store is locked (${this.lock}). If no QAV process is running, delete that file.`, 503, "store_locked");
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  }

  /** Run fn(data) -> result under an exclusive lock; the mutated data is persisted atomically. */
  transaction(fn) {
    const run = async () => {
      await this.#acquire();
      try {
        const data = await this.read();
        const result = await fn(data);
        await this.#write(data);
        return result;
      } finally {
        await unlink(this.lock).catch(() => {});
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}

import { createHash, randomBytes } from "node:crypto";

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
export const digest = (value) => sha256(canonical(value));
export const newId = (prefix) => `${prefix}_${randomBytes(8).toString("hex")}`;
export const nowIso = () => new Date().toISOString();
export const round = (n, places = 4) => Math.round(n * 10 ** places) / 10 ** places;

/** Reject (never partially redact) text that looks like a secret or personal address. */
const SENSITIVE = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s+[a-z0-9._-]{8,}|sk-[a-z0-9_-]{16,}|eyJ[a-zA-Z0-9_-]{10,}\.|(?:api[_-]?key|password|secret|token)\s*[:=]\s*\S{6,}|-----BEGIN [A-Z ]*PRIVATE KEY/i;
export function looksSensitive(text) {
  return typeof text === "string" && SENSITIVE.test(text);
}

/** Crawled text is untrusted: clamp it and drop sensitive-looking values instead of storing them. */
export function clampText(text, max = 300) {
  if (typeof text !== "string") return "";
  const t = text.replace(/\s+/g, " ").trim();
  if (looksSensitive(t)) return "[omitted: looks sensitive]";
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

export class QavError extends Error {
  constructor(message, status = 400, code = "bad_request") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function parseHttpUrl(raw, label = "URL") {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new QavError(`${label} is not a valid URL`);
  }
  if (!["http:", "https:"].includes(u.protocol)) throw new QavError(`${label} must be http or https`);
  if (u.username || u.password) throw new QavError(`${label} must not contain credentials`);
  u.hash = "";
  return u;
}

/**
 * Scrub anything that looks like a credential from text before it is logged or returned. Known secret values
 * (for example the configured model key) are removed verbatim; common token shapes are removed by pattern.
 */
export function redactSecrets(text, extra = []) {
  let t = String(text ?? "");
  for (const secret of [...extra, process.env.QAV_LLM_API_KEY]) if (typeof secret === "string" && secret.length >= 8) t = t.split(secret).join("[redacted]");
  return t
    .replace(/(bearer\s+)[a-z0-9._~+/=-]{8,}/gi, "$1[redacted]")
    .replace(/sk-[a-z0-9_-]{12,}/gi, "[redacted]")
    .replace(/eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_.-]+/g, "[redacted]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[redacted key]")
    .replace(/(api[_-]?key|token|secret|password)(["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi, "$1$2[redacted]");
}

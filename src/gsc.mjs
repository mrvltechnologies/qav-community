import { createSign } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { QavError } from "./util.mjs";

/** RFC-4180-ish CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

const HEADER = {
  page: /^(page|top pages|url|landing page)$/i,
  query: /^(query|top queries|keyword)$/i,
  clicks: /^clicks$/i,
  impressions: /^impressions$/i,
  ctr: /^ctr$/i,
  position: /^(average )?position$/i,
  date: /^date$/i,
};

/**
 * Accepts a Search Console performance export (pages, queries, or both). Rows are validated:
 * non-numeric or negative values are rejected with the row number rather than guessed.
 */
export function parseGscCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new QavError("CSV has no data rows");
  const header = rows[0].map((h) => h.trim());
  const idx = {};
  for (const [key, rx] of Object.entries(HEADER)) {
    const i = header.findIndex((h) => rx.test(h));
    if (i >= 0) idx[key] = i;
  }
  if (idx.clicks === undefined || idx.impressions === undefined || (idx.page === undefined && idx.query === undefined)) {
    throw new QavError("CSV needs Clicks, Impressions and a Page and/or Query column (Search Console export)");
  }
  const out = [];
  rows.slice(1).forEach((r, n) => {
    const num = (v, label) => {
      const x = Number(String(v ?? "").replace(/,/g, "").replace(/%$/, ""));
      if (!Number.isFinite(x) || x < 0) throw new QavError(`Row ${n + 2}: invalid ${label}`);
      return x;
    };
    const impressions = num(r[idx.impressions], "impressions");
    const clicks = num(r[idx.clicks], "clicks");
    if (clicks > impressions) throw new QavError(`Row ${n + 2}: clicks exceed impressions`);
    out.push({
      page: idx.page !== undefined ? r[idx.page].trim() : null,
      query: idx.query !== undefined ? r[idx.query].trim() : null,
      date: idx.date !== undefined ? r[idx.date].trim() : null,
      clicks,
      impressions,
      position: idx.position !== undefined ? num(r[idx.position], "position") : null,
    });
  });
  if (out.length > 50000) throw new QavError("CSV too large (50,000 row limit)");
  return out;
}

const b64u = (b) => Buffer.from(b).toString("base64url");

export async function loadServiceAccount(path) {
  let st;
  try { st = await stat(path); } catch { throw new QavError("GSC credentials file not found", 400, "gsc_credentials_missing"); }
  const warn = process.platform !== "win32" && (st.mode & 0o077) !== 0 ? "Credentials file is readable by other users; run chmod 600" : null;
  let cred;
  try { cred = JSON.parse(await readFile(path, "utf8")); } catch { throw new QavError("GSC credentials file is not valid JSON"); }
  if (cred.type !== "service_account" || !cred.client_email || !cred.private_key) throw new QavError("Expected a Google service-account JSON key");
  return { cred, warn };
}

const TOKEN_URI = "https://oauth2.googleapis.com/token";
const API_BASE = "https://www.googleapis.com/webmasters/v3";

/** Endpoints are fixed to Google unless the operator explicitly opts in (used by the offline test). */
function endpoints() {
  if (process.env.QAV_GSC_TEST_ENDPOINT) return { token: process.env.QAV_GSC_TEST_ENDPOINT + "/token", api: process.env.QAV_GSC_TEST_ENDPOINT + "/webmasters/v3" };
  return { token: TOKEN_URI, api: API_BASE };
}

export async function accessToken(cred) {
  const ep = endpoints();
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64u(JSON.stringify({ iss: cred.client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly", aud: ep.token, iat: now, exp: now + 3000 }));
  const sig = createSign("RSA-SHA256").update(`${head}.${claim}`).sign(cred.private_key, "base64url");
  const res = await fetch(ep.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${sig}` }), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new QavError(`Google token request failed (HTTP ${res.status}). Check the key and that the service account is added to the Search Console property.`, 502, "gsc_auth_failed");
  const j = await res.json();
  if (!j.access_token) throw new QavError("Google returned no access token", 502, "gsc_auth_failed");
  return j.access_token;
}

/** Fetch up to maxRows rows of Search Analytics with the given dimensions over [start,end] (YYYY-MM-DD). */
export async function fetchSearchAnalytics({ credentialsPath, siteUrl, start, end, dimensions = ["page", "query"], maxRows = 5000 }) {
  const { cred } = await loadServiceAccount(credentialsPath);
  const token = await accessToken(cred);
  const ep = endpoints();
  const rows = [];
  let partial = false;
  for (let startRow = 0; rows.length < maxRows; startRow += 1000) {
    const res = await fetch(`${ep.api}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ startDate: start, endDate: end, dimensions, rowLimit: 1000, startRow }),
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 403) throw new QavError("Search Console refused access (403): add the service account email as a user on this property.", 502, "gsc_forbidden");
    if (!res.ok) throw new QavError(`Search Console request failed (HTTP ${res.status})`, 502, "gsc_failed");
    const j = await res.json();
    const batch = j.rows ?? [];
    for (const r of batch) rows.push({ page: dimensions.includes("page") ? r.keys[dimensions.indexOf("page")] : null, query: dimensions.includes("query") ? r.keys[dimensions.indexOf("query")] : null, date: dimensions.includes("date") ? r.keys[dimensions.indexOf("date")] : null, clicks: r.clicks, impressions: r.impressions, position: r.position });
    if (batch.length < 1000) break;
    if (rows.length >= maxRows) partial = true;
  }
  return { rows: rows.slice(0, maxRows), partial };
}

/** Aggregate rows by page. Position is impression-weighted. */
export function aggregateByPage(rows) {
  const map = new Map();
  for (const r of rows) {
    if (!r.page) continue;
    const a = map.get(r.page) ?? { page: r.page, clicks: 0, impressions: 0, posWeighted: 0, queries: [] };
    a.clicks += r.clicks;
    a.impressions += r.impressions;
    if (r.position !== null) a.posWeighted += r.position * r.impressions;
    if (r.query) a.queries.push({ query: r.query, clicks: r.clicks, impressions: r.impressions, position: r.position });
    map.set(r.page, a);
  }
  return [...map.values()].map((a) => ({ page: a.page, clicks: a.clicks, impressions: a.impressions, ctr: a.impressions ? a.clicks / a.impressions : 0, position: a.impressions ? a.posWeighted / a.impressions : null, queries: a.queries.sort((x, y) => y.impressions - x.impressions).slice(0, 5) }));
}

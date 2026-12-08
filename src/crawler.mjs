import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import zlib from "node:zlib";
import { QavError, parseHttpUrl } from "./util.mjs";

export const USER_AGENT = "QAV-Community/0.1 (+self-hosted SEO inspection; respects robots.txt)";
export const LIMITS = { maxPages: 200, maxBytes: 1_500_000, timeoutMs: 10_000, maxRedirects: 5 };

/** Expand any textual IPv6 address (incl. embedded dotted IPv4 and zone ids) into eight 16-bit groups, or null. */
function ipv6Groups(address) {
  let a = address.split("%")[0].toLowerCase();
  const v4 = a.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const o = v4[2].split(".").map(Number);
    if (o.some((n) => n > 255)) return null;
    a = v4[1] + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...head, ...(halves.length === 2 ? Array(missing).fill("0") : []), ...tail].map((g) => parseInt(g || "0", 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

function isPrivateIPv4Octets([a, b, c]) {
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224;
}

/**
 * True unless the address is a public, global-unicast address. Anything unparseable, loopback, private, link-local,
 * CGNAT, multicast, documentation, metadata, or an IPv6 form that embeds such an IPv4 address is refused.
 * IPv6 is allow-listed (2000::/3 only), with IPv4-mapped/6to4/Teredo/NAT64 forms resolved or refused explicitly.
 */
export function isPrivateAddress(address) {
  if (net.isIPv4(address)) return isPrivateIPv4Octets(address.split(".").map(Number));
  const g = net.isIPv6(address.split("%")[0]) ? ipv6Groups(address) : null;
  if (!g) return true;
  const v4 = (hi, lo) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return isPrivateIPv4Octets(v4(g[6], g[7])); // ::ffff:a.b.c.d and ::a.b.c.d (also ::, ::1)
  if ((g[0] & 0xe000) !== 0x2000) return true;                 // not global unicast: ULA, link-local, site-local, multicast, NAT64, loopback...
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0xdb8)) return true; // Teredo, documentation
  if (g[0] === 0x2002) return isPrivateIPv4Octets(v4(g[1], g[2])); // 6to4 embeds an IPv4 address
  return false;
}

/**
 * Connect-time DNS check: the address that is actually connected to is validated, which closes the
 * resolve-then-connect (DNS rebinding) gap. Private ranges are refused unless the host is on the
 * operator-controlled allowPrivateHosts list (set by the CLI, never by the web API).
 */
function guardedLookup(allowPrivateHosts) {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err);
      const allowed = allowPrivateHosts.includes(hostname);
      const ok = addresses.filter((a) => allowed || !isPrivateAddress(a.address));
      if (ok.length === 0) return callback(new QavError(`Refusing to connect to non-public address for ${hostname}`, 400, "ssrf_blocked"));
      if (options && options.all) return callback(null, ok);
      callback(null, ok[0].address, ok[0].family);
    });
  };
}

/** Node does not call the lookup hook for IP-literal hosts, so literals are checked here (every request and redirect hop). */
export function assertHostAllowed(url, allowPrivateHosts) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !allowPrivateHosts.includes(host) && isPrivateAddress(host)) {
    throw new QavError(`Refusing to connect to non-public address ${host}`, 400, "ssrf_blocked");
  }
}

function requestOnce(url, { allowPrivateHosts, timeoutMs, maxBytes, method = "GET" }) {
  assertHostAllowed(url, allowPrivateHosts);
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const started = Date.now();
    const total = setTimeout(() => req.destroy(new QavError("Request exceeded its total time limit", 504, "timeout")), timeoutMs * 2);
    const req = lib.request(
      url,
      { method, timeout: timeoutMs, lookup: guardedLookup(allowPrivateHosts), headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1", "Accept-Encoding": "gzip, deflate" } },
      (res) => {
        const type = String(res.headers["content-type"] ?? "").toLowerCase();
        const textual = /text\/|html|xml|json/.test(type) || type === "";
        const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
        let stream = res;
        if (enc === "gzip") stream = res.pipe(zlib.createGunzip());
        else if (enc === "deflate") stream = res.pipe(zlib.createInflate());
        const chunks = [];
        let size = 0;
        let truncated = false;
        if (method === "HEAD" || !textual) {
          res.resume();
          return resolve({ status: res.statusCode, headers: res.headers, body: "", truncated: false, ms: Date.now() - started, bytes: 0, contentType: type });
        }
        stream.on("data", (c) => {
          size += c.length;
          if (size > maxBytes) {
            truncated = true;
            res.destroy();
            stream.destroy();
            return;
          }
          chunks.push(c);
        });
        const done = () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), truncated, ms: Date.now() - started, bytes: size, contentType: type });
        stream.on("end", done);
        stream.on("close", () => { if (truncated) done(); });
        stream.on("error", (e) => (truncated ? done() : reject(e)));
      },
    );
    req.on("timeout", () => req.destroy(new QavError("Request timed out", 504, "timeout")));
    req.on("error", (e) => { clearTimeout(total); reject(e); });
    req.on("close", () => clearTimeout(total));
    req.end();
  });
}

/** GET with manual, re-validated redirects (every hop is checked again). */
export async function fetchSafe(rawUrl, opts = {}) {
  const o = { allowPrivateHosts: [], timeoutMs: LIMITS.timeoutMs, maxBytes: LIMITS.maxBytes, ...opts };
  let url = parseHttpUrl(rawUrl);
  const chain = [];
  for (let hop = 0; hop <= LIMITS.maxRedirects; hop++) {
    const res = await requestOnce(url, o);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      chain.push({ url: url.href, status: res.status });
      url = parseHttpUrl(new URL(res.headers.location, url).href, "Redirect target");
      continue;
    }
    return { ...res, finalUrl: url.href, redirects: chain };
  }
  throw new QavError("Too many redirects", 502, "redirect_loop");
}

export function parseRobots(text, agent = "qav-community") {
  const groups = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [], delay: 0 }; groups.push(cur); }
      cur.agents.push(m[2].trim().toLowerCase());
    } else if (cur && (key === "allow" || key === "disallow")) cur.rules.push({ allow: key === "allow", path: m[2].trim() });
    else if (cur && key === "crawl-delay") cur.delay = Math.min(5, Number(m[2]) || 0);
  }
  const specific = groups.find((g) => g.agents.some((a) => a !== "*" && agent.includes(a)));
  const group = specific ?? groups.find((g) => g.agents.includes("*")) ?? { rules: [], delay: 0 };
  return {
    delay: group.delay,
    allowed(path) {
      let best = null;
      for (const r of group.rules) {
        if (!r.path) continue;
        const rx = new RegExp("^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
        if (rx.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
      }
      return best ? best.allow : true;
    },
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Same-origin breadth-first crawl, bounded by pages, bytes and time. Returns raw page records;
 * parsing and issue detection live in inspect.mjs.
 */
export async function crawlSite(startUrl, { maxPages = 25, delayMs = 250, allowPrivateHosts = [], extractLinks, onPage, deadlineMs = 180_000 } = {}) {
  const deadline = Date.now() + deadlineMs;
  const start = parseHttpUrl(startUrl, "Start URL");
  maxPages = Math.max(1, Math.min(maxPages, LIMITS.maxPages));
  const origin = start.origin;
  const opts = { allowPrivateHosts };
  const notes = [];
  let robots = { delay: 0, allowed: () => true };
  try {
    const r = await fetchSafe(new URL("/robots.txt", origin).href, opts);
    if (r.status >= 500) { robots = { delay: 0, allowed: () => false }; notes.push("robots.txt returned a server error; crawl treated as disallowed"); }
    else if (r.status === 200) robots = parseRobots(r.body);
  } catch (e) {
    if (e.code === "ssrf_blocked") throw e;
    notes.push("robots.txt unreachable; proceeding");
  }
  const delay = Math.max(delayMs, robots.delay * 1000);
  const queue = [start.href];
  const seen = new Set(queue);
  const pages = [];
  const blocked = [];
  while (queue.length && pages.length < maxPages) {
    if (Date.now() > deadline) { notes.push("crawl stopped at its total time limit"); break; }
    const url = queue.shift();
    const u = new URL(url);
    if (!robots.allowed(u.pathname + u.search)) { blocked.push(url); continue; }
    try {
      const res = await fetchSafe(url, opts);
      const final = new URL(res.finalUrl);
      const page = { url, final_url: res.finalUrl, status: res.status, ms: res.ms, bytes: res.bytes, truncated: res.truncated, redirects: res.redirects, content_type: res.contentType, body: res.body, headers: { "x-robots-tag": String(res.headers["x-robots-tag"] ?? "") } };
      pages.push(page);
      if (onPage) onPage(page);
      if (final.origin === origin && /html/.test(res.contentType) && res.status === 200 && extractLinks) {
        for (const href of extractLinks(res.body, res.finalUrl)) {
          const l = new URL(href);
          if (l.origin !== origin || seen.has(l.href)) continue;
          seen.add(l.href);
          queue.push(l.href);
        }
      }
    } catch (e) {
      if (e.code === "ssrf_blocked") throw e;
      pages.push({ url, final_url: url, status: 0, ms: 0, bytes: 0, error: e.message, redirects: [], body: "", content_type: "", headers: {} });
    }
    if (queue.length) await sleep(delay);
  }
  return { pages, blocked_by_robots: blocked, notes, truncated_by_limit: queue.length > 0 };
}

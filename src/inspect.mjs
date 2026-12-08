import { clampText, digest } from "./util.mjs";

const decode = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? "");
  return out;
}

function metaContent(html, key, value) {
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if ((a[key] ?? "").toLowerCase() === value) return a.content ?? "";
  }
  return null;
}

/** Extract links to follow (anchors only, http/https, fragments removed). */
export function extractLinks(html, baseUrl) {
  const out = new Set();
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if (!a.href || /^(mailto:|tel:|javascript:|#)/i.test(a.href.trim())) continue;
    if (/\bnofollow\b/i.test(a.rel ?? "")) continue;
    try {
      const u = new URL(a.href, baseUrl);
      if (!["http:", "https:"].includes(u.protocol)) continue;
      u.hash = "";
      out.add(u.href);
    } catch { /* ignore */ }
  }
  return [...out];
}

/** Parse the SEO-relevant facts of one HTML page. Pure and deterministic. */
export function parsePage(html, url) {
  const noScript = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => (/application\/ld\+json/i.test(m) ? m : "")).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  const title = decode((noScript.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim());
  const description = metaContent(noScript, "name", "description");
  const robots = metaContent(noScript, "name", "robots");
  let canonical = null;
  let hreflang = 0;
  for (const m of noScript.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const rel = (a.rel ?? "").toLowerCase();
    if (rel === "canonical" && a.href) canonical = a.href;
    if (rel === "alternate" && a.hreflang) hreflang++;
  }
  const h1s = [...noScript.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => decode(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim());
  const h2 = (noScript.match(/<h2\b/gi) ?? []).length;
  const bodyText = decode(noScript.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const words = bodyText ? bodyText.split(" ").filter((w) => /\w/.test(w)).length : 0;
  const imgs = [...noScript.matchAll(/<img\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const imagesMissingAlt = imgs.filter((a) => a.alt === undefined || a.alt.trim() === "").length;
  const origin = (() => { try { return new URL(url).origin; } catch { return ""; } })();
  let internalLinks = 0;
  let externalLinks = 0;
  for (const l of extractLinks(noScript, url)) (new URL(l).origin === origin ? internalLinks++ : externalLinks++);
  const jsonLdTypes = [];
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]);
      for (const node of Array.isArray(j) ? j : j["@graph"] ?? [j]) if (node && node["@type"]) jsonLdTypes.push(String(Array.isArray(node["@type"]) ? node["@type"][0] : node["@type"]));
    } catch { jsonLdTypes.push("invalid_json_ld"); }
  }
  return {
    title,
    description: description === null ? null : decode(description).trim(),
    robots_meta: robots,
    canonical,
    h1s,
    h2_count: h2,
    word_count: words,
    images: imgs.length,
    images_missing_alt: imagesMissingAlt,
    internal_links: internalLinks,
    external_links: externalLinks,
    has_viewport: /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(noScript),
    lang: (noScript.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i)?.[1]) ?? null,
    hreflang_count: hreflang,
    json_ld_types: jsonLdTypes.slice(0, 10),
    og_title: metaContent(noScript, "property", "og:title"),
    content_hash: digest(bodyText.slice(0, 20000)),
  };
}

/**
 * Turn crawled pages into raw, factual evidence rows (no judgement). Issues are derived later
 * by deterministic rules over these facts, so every finding cites the numbers behind it.
 */
export function pagesToFacts(pages, baseUrl) {
  const byUrl = new Map(pages.map((p) => [p.final_url, p]));
  const titles = new Map();
  const parsed = pages.map((p) => {
    const isHtml = p.status === 200 && /html/.test(p.content_type ?? "");
    const facts = isHtml ? parsePage(p.body, p.final_url) : null;
    if (facts?.title) titles.set(facts.title, [...(titles.get(facts.title) ?? []), p.final_url]);
    return { page: p, facts };
  });
  const base = new URL(baseUrl).origin;
  return parsed.map(({ page, facts }) => {
    const path = (() => { const u = new URL(page.final_url); return u.pathname + u.search; })();
    const f = {
      url: page.final_url,
      path,
      status_code: page.status,
      response_ms: page.ms,
      bytes: page.bytes,
      redirect_hops: page.redirects.length,
      truncated: Boolean(page.truncated),
      error: page.error ?? null,
      noindex: false,
    };
    if (facts) {
      const xrobots = (page.headers["x-robots-tag"] ?? "").toLowerCase();
      f.noindex = /noindex/.test((facts.robots_meta ?? "").toLowerCase()) || /noindex/.test(xrobots);
      f.title = clampText(facts.title, 200);
      f.title_length = facts.title.length;
      f.description_length = facts.description === null ? 0 : facts.description.length;
      f.h1_count = facts.h1s.length;
      f.h1 = clampText(facts.h1s[0] ?? "", 200);
      f.word_count = facts.word_count;
      f.images = facts.images;
      f.images_missing_alt = facts.images_missing_alt;
      f.internal_links = facts.internal_links;
      f.has_viewport = facts.has_viewport;
      f.has_lang = Boolean(facts.lang);
      f.json_ld_types = facts.json_ld_types.join(",");
      f.canonical_state = !facts.canonical ? "missing" : (() => { try { const c = new URL(facts.canonical, page.final_url); return c.href.replace(/#.*$/, "") === page.final_url.replace(/#.*$/, "") ? "self" : c.origin === base ? "other_internal" : "external"; } catch { return "invalid"; } })();
      f.duplicate_title_pages = facts.title ? (titles.get(facts.title)?.length ?? 1) : 0;
      f.content_hash = facts.content_hash;
    }
    const broken = [];
    return { ...f, _links: facts ? extractLinks(page.body, page.final_url).filter((l) => new URL(l).origin === base) : [], _broken: broken };
  }).map((f, _i, all) => {
    const status = new Map(all.map((x) => [x.url, x.status]));
    f.broken_internal_links = f._links.filter((l) => status.has(l) && (status.get(l) >= 400 || status.get(l) === 0)).length;
    delete f._links; delete f._broken;
    return f;
  });
}

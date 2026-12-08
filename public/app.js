"use strict";
const TOKEN = document.querySelector('meta[name="qav-token"]').content;
const $ = (s) => document.querySelector(s);
const state = { projects: [], current: null, tab: "investigate", investigation: null, recs: [] };

// All page/crawl-derived text is rendered with textContent, never innerHTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json", "x-qav-token": TOKEN }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function toast(msg, bad) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ""), 5000);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
const pill = (status) => h("span", { class: `pill ${status}` }, status.replace(/_/g, " "));
const pct = (x) => (x == null ? "–" : (x * 100).toFixed(2) + "%");

async function refresh() {
  const s = await api("/api/state");
  state.projects = s.projects;
  $("#edition").textContent = s.edition;
  const ai = s.ai;
  $("#ai-usage").textContent = ai.enabled ? `Model: ${ai.model} · $${ai.spent_usd.toFixed(4)} of $${ai.monthly_limit_usd} this month` : "Model reasoning off (optional)";
  const list = $("#projects");
  list.replaceChildren(...state.projects.map((p) => h("li", {}, h("button", { "aria-current": String(state.current === p.id), onclick: () => select(p.id) }, h("div", {}, p.name), h("div", { class: "muted small" }, `${p.host} · ${p.investigations} runs`)))));
  if (state.current) await render();
}

async function select(id) {
  state.current = id;
  state.investigation = null;
  state.tab = "investigate";
  const invs = await api(`/api/projects/${id}/investigations`);
  if (invs[0]) state.investigation = await api(`/api/investigations/${invs[0].id}`);
  state.history = invs;
  await refresh();
}

async function render() {
  const p = state.projects.find((x) => x.id === state.current);
  const main = $("#main");
  if (!p) return main.replaceChildren(h("p", { class: "muted" }, "Select a project."));
  state.recs = await api(`/api/recommendations?project=${p.id}`);
  const tabBtn = (id, label) => h("button", { role: "tab", "aria-selected": String(state.tab === id), onclick: () => { state.tab = id; render(); } }, label);
  main.replaceChildren(
    h("div", { class: "row between" }, h("div", {}, h("h1", {}, p.name), h("div", { class: "muted small" }, p.url, p.gsc ? ` · Search Console: ${p.gsc.site_url}` : p.gsc_import ? ` · Search Console CSV: ${p.gsc_import.label} (${p.gsc_import.rows} rows)` : " · No Search Console data yet")), runControls(p)),
    h("div", { class: "tabs", role: "tablist" }, tabBtn("investigate", "Findings"), tabBtn("recs", `Recommendations (${state.recs.length})`), tabBtn("history", "History")),
    state.tab === "investigate" ? viewFindings() : state.tab === "recs" ? viewRecs() : viewHistory(),
  );
}

function runControls(p) {
  const llm = h("input", { type: "checkbox", id: "use-llm" });
  const run = h("button", { class: "primary", onclick: guard(async () => { run.disabled = true; run.textContent = "Inspecting…"; try { state.investigation = await api(`/api/projects/${p.id}/investigate`, { max_pages: 25, use_llm: llm.checked }); state.history = await api(`/api/projects/${p.id}/investigations`); toast(`Done: ${state.investigation.opportunities.length} opportunities`); } finally { await refresh(); } }) }, "Inspect site");
  const csv = h("button", { onclick: () => importCsv(p) }, "Import GSC CSV");
  return h("div", { class: "row" }, h("label", { class: "row small nomargin" }, llm, "use my model key"), csv, run);
}

function importCsv(p) {
  const ta = h("textarea", { rows: 8, placeholder: "Paste a Search Console performance export (Page/Query, Clicks, Impressions, CTR, Position)" });
  const label = h("input", { placeholder: "label, e.g. last 28 days", value: "last 28 days" });
  const box = h("div", { class: "card" }, h("h3", {}, "Import Search Console export"), label, ta, h("div", { class: "row" }, h("button", { class: "primary", onclick: guard(async () => { const r = await api(`/api/projects/${p.id}/gsc/import`, { csv: ta.value, label: label.value }); toast(`Imported ${r.rows} rows for ${r.pages} pages`); box.remove(); }) }, "Import"), h("button", { onclick: () => box.remove() }, "Cancel")));
  $("#main").prepend(box);
}

function viewFindings() {
  const inv = state.investigation;
  if (!inv) return h("p", { class: "muted" }, "No investigation yet. Click “Inspect site”.");
  return h("div", {},
    h("div", { class: "card" }, h("div", { class: "row between" }, h("h3", {}, "Source health"), pill(inv.status)),
      h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Source"), h("th", {}, "Status"), h("th", {}, "Detail"))),
        h("tbody", {}, inv.source_health.map((s) => h("tr", {}, h("td", {}, s.source), h("td", {}, pill(s.status)), h("td", { class: s.status === "failed" ? "err" : "" }, s.error || s.detail || (s.pages != null ? `${s.pages} pages${s.truncated_by_limit ? " (page limit reached)" : ""}${s.blocked_by_robots ? `, ${s.blocked_by_robots} blocked by robots.txt` : ""}` : s.rows != null ? `${s.rows} rows · ${s.window ?? ""}` : "")))))),
      inv.missing_evidence.length ? h("div", { class: "muted small" }, "Missing evidence: ", inv.missing_evidence.join(" · ")) : null),
    inv.opportunities.length ? inv.opportunities.map(oppCard) : h("p", { class: "muted" }, "No opportunities found in the available evidence. That is a result, not a failure: nothing observed warrants action."));
}

function oppCard(o) {
  const f = o.finding?.deterministic;
  const llm = o.finding?.llm;
  return h("div", { class: "card" },
    h("div", { class: "row between" }, h("div", {}, h("h3", {}, o.title), h("div", { class: "muted small" }, o.kind.replace(/_/g, " "), " · ", o.page)), h("div", { class: "score", title: o.components.formula }, o.score)),
    h("p", {}, o.summary),
    f?.hypotheses?.map((x) => h("div", { class: "hyp" }, h("div", {}, x.statement), h("div", { class: "muted small" }, `confidence: ${x.confidence} · check: ${x.discriminating_check}`))),
    f?.action ? h("p", {}, h("strong", {}, "Suggested action: "), f.action) : null,
    llm ? h("div", { class: "hyp" }, h("div", { class: "small muted" }, llm.status === "ok" ? `Model view (${llm.model}, $${(llm.cost_usd ?? 0).toFixed(5)})` : `Model reasoning: ${llm.status.replace(/_/g, " ")}${llm.detail ? " — " + llm.detail : ""}`), llm.status === "ok" ? [h("div", {}, llm.summary_label), ...llm.hypotheses.map((x) => h("div", { class: "small" }, "• ", x.statement)), llm.suggested_wording ? h("div", { class: "small" }, "Suggested wording: ", llm.suggested_wording) : null] : null) : null,
    h("details", {}, h("summary", {}, `Evidence (${o.evidence.length}) and score components`),
      h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Metric"), h("th", {}, "Value"), h("th", {}, "Source"), h("th", {}, "Limits"))),
        h("tbody", {}, o.evidence.map((e) => h("tr", {}, h("td", {}, e.metric), h("td", {}, String(e.value)), h("td", {}, `${e.source_type} · ${e.source_ref}`), h("td", { class: "small muted" }, e.limitations.join("; ") || e.completeness))))),
      h("p", { class: "muted small" }, `impact ${o.components.impact} · confidence ${o.components.confidence} · effort ${o.components.effort_factor} (${o.score_version})`),
      f?.limitations?.length ? h("p", { class: "muted small" }, "Limitations: ", f.limitations.join(" · ")) : null));
}

function viewRecs() {
  if (!state.recs.length) return h("p", { class: "muted" }, "No recommendations yet. Run an inspection.");
  return h("div", {}, state.recs.map(recCard));
}

function recCard(r) {
  const who = h("input", { placeholder: "your name", value: localStorage.getItem("qav-actor") || "", "aria-label": "Your name" });
  const note = h("input", { placeholder: "note (optional)", "aria-label": "Decision note" });
  const act = (decision) => guard(async () => { localStorage.setItem("qav-actor", who.value); await api(`/api/recommendations/${r.id}/decision`, { decision, actor: who.value, note: note.value, proposal_hash: r.proposal_hash }); toast(`Recorded: ${decision}`); await refresh(); });
  let controls;
  if (r.state === "proposed" || r.state === "deferred") controls = h("div", { class: "row" }, who, note, h("button", { class: "primary", onclick: act("approve") }, "Approve"), h("button", { onclick: act("defer") }, "Defer"), h("button", { onclick: act("reject") }, "Reject"));
  else if (r.state === "approved") controls = h("div", { class: "row" }, who, note, h("button", { class: "primary", onclick: guard(async () => { localStorage.setItem("qav-actor", who.value); await api(`/api/recommendations/${r.id}/implemented`, { actor: who.value, note: note.value }); await refresh(); }) }, "I made this change"));
  else if (r.state === "implemented") controls = outcomeForm(r, who);
  else if (r.state === "measured" && r.outcome) controls = outcomeView(r.outcome);
  return h("div", { class: "card" }, h("div", { class: "row between" }, h("div", {}, h("h3", {}, r.title), h("div", { class: "muted small" }, r.page, " · score ", r.score)), pill(r.state === "proposed" ? "partial" : r.state === "rejected" ? "failed" : "ok")), h("div", { class: "muted small" }, "state: ", r.state), h("p", {}, r.summary), h("p", {}, h("strong", {}, "Action: "), r.action), controls,
    r.decisions.length ? h("details", {}, h("summary", {}, `Decision log (${r.decisions.length})`), h("table", {}, h("tbody", {}, r.decisions.map((d) => h("tr", {}, h("td", {}, d.at.slice(0, 16).replace("T", " ")), h("td", {}, d.actor), h("td", {}, d.decision), h("td", {}, d.note))))), h("div", { class: "muted small" }, "proposal hash: ", r.proposal_hash.slice(0, 16), "…")) : null);
}

function outcomeForm(r, who) {
  const f = (id, label, v = "") => h("label", {}, label, h("input", { id: `${id}-${r.id}`, type: "number", min: "0", step: "any", value: v }));
  const g = (id) => Number(document.getElementById(`${id}-${r.id}`).value);
  return h("div", {}, h("p", { class: "muted small" }, "Enter matched windows for this page from Search Console (same length before and after; wait until the after window is complete)."),
    h("div", { class: "row" }, f("bc", "Before clicks"), f("bi", "Before impressions"), f("bd", "Before days", 28), f("ac", "After clicks"), f("ai", "After impressions"), f("ad", "After days", 28)),
    h("button", { class: "primary", onclick: guard(async () => { await api(`/api/recommendations/${r.id}/outcome`, { actor: who.value || localStorage.getItem("qav-actor") || "owner", before: { clicks: g("bc"), impressions: g("bi"), days: g("bd") }, after: { clicks: g("ac"), impressions: g("ai"), days: g("ad") } }); toast("Outcome recorded"); await refresh(); }) }, "Compare"));
}

function outcomeView(o) {
  const c = o.comparison;
  return h("div", { class: "hyp" }, h("div", {}, `Clicks/day ${c.clicks_per_day.before} → ${c.clicks_per_day.after} (${c.clicks_per_day.change_pct ?? "n/a"}%) · CTR ${pct(c.ctr.before)} → ${pct(c.ctr.after)} · direction: ${c.direction}`), h("div", { class: "muted small" }, c.caveats.join(" ")));
}

function viewHistory() {
  const hist = state.history || [];
  if (!hist.length) return h("p", { class: "muted" }, "No investigations yet.");
  return h("div", { class: "card" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "When"), h("th", {}, "Status"), h("th", {}, "Evidence"), h("th", {}, "Opportunities"), h("th", {}, ""))),
    h("tbody", {}, hist.map((i) => h("tr", {}, h("td", {}, i.started_at.slice(0, 16).replace("T", " ")), h("td", {}, pill(i.status)), h("td", {}, i.evidence_count), h("td", {}, i.opportunities), h("td", {}, h("button", { onclick: guard(async () => { state.investigation = await api(`/api/investigations/${i.id}`); state.tab = "investigate"; await render(); }) }, "Open")))))));
}

$("#project-form").addEventListener("submit", guard(async (e) => {
  e.preventDefault();
  const f = Object.fromEntries(new FormData(e.target));
  const body = { name: f.name, url: f.url };
  if (f.site_url && f.credentials_path) body.gsc = { site_url: f.site_url, credentials_path: f.credentials_path };
  const p = await api("/api/projects", body);
  e.target.reset();
  $("#add-project").open = false;
  toast("Project added");
  await refresh();
  await select(p.id);
}));

refresh().catch((e) => toast(e.message, true));

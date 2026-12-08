# Changelog

## 0.1.2 — 2026-12-08
- If the default port 3219 is busy, QAV now uses the next free port and says so; an explicit `--port` that is busy gives a clear error. The README no longer links a fixed address.

## 0.1.1 — 2026-12-08
Packaging release; the application is unchanged apart from `qav --version`.
- npm package `@mrvltechnologies/qav-community` (CLI `qav`) and Python launcher `qav-community` (bundles the same Node.js app; Node.js 20+ required).
- Protected release workflow with trusted publishing and build provenance; version-sync check.

## 0.1.0 — 2026-12-08
First public release.
- Local dashboard and CLI; project registration; safe crawler (SSRF guard incl. IPv6 forms and redirects, robots.txt, size/time limits).
- Search Console via CSV or your own service-account key.
- Evidence packs with provenance and citation keys; deterministic scoring and diagnosis.
- Optional bring-your-own-key model call with worst-case cost reservation and hard caps.
- Recommendations with hash-bound approval, implemented/measured states and matched-window outcome comparison.
- Never edits your website. JSON store with 0700/0600 permissions. Zero dependencies. Node 20+.

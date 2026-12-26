# QAV by MRVL — Community

**SEO intelligence that remembers what worked.** Understand your website, investigate opportunities, approve improvements and learn from the results. Open source, self-hostable and optionally AI-powered.

Website: [mrvltechnologies.com/qav](https://mrvltechnologies.com/qav)

QAV Community is a self-hosted SEO intelligence app from MRVL Technologies. It crawls your site, reads your Search Console data, scores opportunities with transparent deterministic rules, and shows each finding with the exact evidence behind it. You review, approve or reject, and record what you did. Later you compare matched before/after windows.

It runs on your machine. No account, no cloud service, no telemetry, no database to install, **no npm dependencies**.

> **Status: 0.1.2, public Community release.** Licensed under [Apache-2.0](LICENSE). It is early software: read [Limitations](#limitations-and-privacy) before relying on it.

## Install

Requires **Node.js 20 or newer**. Pick one:

```sh
npm install -g @mrvltechnologies/qav-community     # https://www.npmjs.com/package/@mrvltechnologies/qav-community
pip install qav-community                          # https://pypi.org/project/qav-community/ (launcher; still needs Node.js)
```

Both packages carry build provenance, install no dependencies and run the same Node.js application. Then:

```sh
qav demo        # quick start below
```

## Quick start (about two minutes, no network, no keys)

From source instead of a package manager (needs git; nothing to install):

```sh
git clone https://github.com/mrvltechnologies/qav-community.git
cd qav-community
npm run demo
```

Open the address it prints (the first free port from 3219, or the one you give with `--port`), select **Greenleaf (synthetic sample)** and click **Inspect site**. The demo starts a small synthetic website on your loopback interface and a synthetic Search Console export. You will see:

- **Source health**: crawl and imported Search Console data, each `ok`, `partial` or `failed`, with reasons.
- **Opportunities** ranked by a transparent score (`impact × (0.5 + 0.5×confidence) × effort`), such as a `noindex` page that still receives impressions, or a page two ranking with an easy title fix.
- **Evidence** for each finding: metric, value, source, observation time and known limits.
- **Recommendations** you can approve, defer or reject. Approval is bound to the exact proposal that was reviewed.

Prove persistence and the whole journey automatically:

```sh
npm run smoke   # starts the CLI, runs the journey, restarts it, checks your decision survived
npm test        # 38 tests: security boundaries, scoring, Search Console client, model guards, journey
```

## Use it on your own site

```sh
node bin/qav.mjs serve                      # dashboard on 127.0.0.1 only
node bin/qav.mjs inspect https://example.com --pages 25   # terminal one-shot
```

1. **Add a website** in the dashboard.
2. **Bring Search Console data** one of two ways:
   - *CSV import (simplest):* in Search Console choose Performance → Export, then use **Import GSC CSV**. Page and/or Query exports both work.
   - *API:* create a Google service-account key, add its email as a user on your Search Console property, and enter the property (`sc-domain:example.com` or `https://example.com/`) and the key file path when adding the project. The key file stays where you put it; QAV stores only its path. Keep it `chmod 600`.
3. **Inspect site.** QAV reads `robots.txt`, crawls same-origin pages up to your limit, and records facts about each page.
4. **Review** findings and evidence. Approve what you intend to do, make the change **yourself** on your site, then click *I made this change*.
5. **Measure** after a full matched window: enter before/after clicks and impressions for the page. QAV reports the movement and its caveats. It never claims your change caused it.

QAV Community **never edits your website**. There is no publisher in this edition.

## Optional model reasoning (bring your own key)

Everything above works without any model. If you want a second opinion on the top findings, export your own provider key:

```sh
export QAV_LLM_API_KEY=...            # your key; never stored in QAV's data files
export QAV_LLM_MODEL=claude-haiku-5-5 # default; a pricing table is built in (see docs/ARCHITECTURE.md)
export QAV_LLM_MONTHLY_USD=2          # hard monthly cap (default 2)
export QAV_LLM_MAX_USD_PER_INVESTIGATION=0.02
```

then tick **use my model key** before inspecting. Guardrails: worst-case cost is reserved *before* a request and refused if it would break either cap; no automatic retries; no tools; a failed or uncertain request keeps its reservation; the model can only cite evidence keys the server supplied, cannot lower the deterministic result, and its output is rejected if it asserts causation or leaks secrets. The usage and spend are shown in the dashboard header. With no key the model is simply off.

## What is and is not safe by default

- The dashboard listens on `127.0.0.1` only and answers only to its own host name (DNS-rebinding protection). Changes require a per-session token (CSRF protection).
- The crawler refuses private, loopback, link-local and cloud-metadata addresses **at connect time and on every redirect**, honours `robots.txt`, and bounds pages, bytes and time. Crawling an internal address needs an operator-side flag that the web API cannot set.
- Page text is untrusted: it is never rendered as HTML and anything that looks like a secret or email address is dropped, not stored.
- Data lives in `./data/data.json` (atomic writes, one backup generation). It is a single-machine store, not a multi-user database.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities and the full model.

## Community and hosted editions

QAV Community is a complete, useful product on its own. A hosted QAV Cloud edition is planned but **is not available yet**: there is no sign-up, checkout or hosted service, and nothing in this repository depends on one. See [docs/COMPARISON.md](docs/COMPARISON.md).

## Extending: generic adapters

Add your own evidence source as a small module exporting `{ name, collect(project) }` that returns evidence inputs, and list it in the config (`adapters`) or pass `--adapter file.mjs`. Adapter output is validated like every other source. Adapter names in the reserved private namespace are refused.

## Project layout

```
bin/qav.mjs        CLI (serve, demo, inspect)
src/               zero-dependency core: crawler, inspector, Search Console, scoring, reasoning, workflow, server
public/            the dashboard (plain HTML/JS/CSS, no CDN)
examples/          synthetic sample site and synthetic Search Console export
test/  tools/      tests and the first-run smoke script
docs/              architecture, comparison
```

## Limitations and privacy

- **Not a multi-user or internet-facing service.** Loopback only; no login. Anyone who can reach your loopback interface and holds the session token can use the dashboard.
- **Names are self-declared.** The "who approved" name is typed by the person using the dashboard; it is a record, not an identity check.
- **Community limits are not tamper-proof.** This is open source; a person editing their own copy can change any limit. Spend caps protect you from mistakes, not from yourself.
- **Adapters run with your user's privileges.** Only load adapter files you trust.
- **Association, not proof.** Outcome comparisons report movement between windows and list caveats. They do not prove that a change caused the result, and QAV makes no claim about guaranteed ranking or traffic.
- **No JavaScript-specific security audit beyond the tests in this repository.** The code is small and dependency-free, but it has not had an independent third-party review.
- **No encryption at rest.** `data/data.json` is created owner-only (0700/0600) but is plain JSON.
- **Privacy.** No telemetry, no accounts, no calls to MRVL. The only network traffic is: your crawl of the sites you add, Google Search Console API calls if you configure them, and the model provider you choose if you set your own key (which receives finding summaries and evidence excerpts).
- **Not a Docker or MCP product.** No container image or MCP server is provided.

## Contributing, security, licence

See [CONTRIBUTING.md](CONTRIBUTING.md) (Developer Certificate of Origin sign-off required), [SECURITY.md](SECURITY.md) (private vulnerability reporting) and [CHANGELOG.md](CHANGELOG.md).

Licensed under the [Apache License 2.0](LICENSE). Copyright 2026 MRVL TECHNOLOGIES LTD; see [NOTICE.md](NOTICE.md). "MRVL" and "QAV" are names used by MRVL TECHNOLOGIES LTD; the licence grants no trademark rights, and no trademark clearance for "QAV" has been performed.

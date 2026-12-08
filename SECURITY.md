# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** using GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability** (https://github.com/mrvltechnologies/qav-community/security/advisories/new). Do not open a public issue for an undisclosed vulnerability. Include the version, steps to reproduce, and the impact you observed. This is a small team: we aim to acknowledge reports within 5 working days, with no guaranteed fix time.

## Supported versions

Only the latest release (0.1.x) is supported.

## Security model

QAV Community is a **local, single-user** tool. It is not designed to be exposed to the internet or shared between users, and the dashboard refuses to bind anywhere except loopback (`127.0.0.1`, `::1`, `localhost`).

| Boundary | Control |
|---|---|
| Browser → dashboard | Loopback bind; exact `Host` match (DNS rebinding); per-run token on every change (CSRF); `Origin` check; JSON-only bodies, 2 MB limit; CSP with no inline script/style; all crawled text rendered with `textContent`. |
| Crawler → network | http/https only, no embedded credentials; private/loopback/link-local/metadata ranges refused at connect time and for IP literals and every redirect hop; `robots.txt` honoured; bounded pages, bytes, redirects and time. Internal targets need an operator flag in the config file, never the API. |
| Stored data | `data/` created `0700`, files `0600`; secret-looking and email-looking text is dropped, not redacted. Search Console key files are read from where you keep them and are never copied or returned by the API. |
| Optional model | Key from the environment only; worst-case cost reserved before sending; hard monthly and per-investigation caps; no retries, no tools; output validated (known citation keys only, no causal or secret content). |
| Extensibility | Adapters load only from paths you list; reserved private-namespace names are refused; adapter evidence is re-validated. |

## Known limits (be honest about them)

- The JSON store has no encryption at rest; protect the data directory with your OS permissions.
- A crawled site can influence what text appears in the dashboard and in the prompt sent to your own model provider. Treat model output as advice and verify it.
- DNS and TLS behaviour is delegated to the operating system and Node.js.
- No authentication: anyone with access to your loopback interface and the session token can use the dashboard.

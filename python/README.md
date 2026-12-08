# qav-community (Python launcher)

QAV by MRVL — SEO intelligence that remembers what worked. Self-hosted, open source (Apache-2.0).

This package is a **launcher**. The application is a Node.js program that is bundled inside this package; the launcher
finds your installed `node` and runs it. **Node.js 20 or newer must already be installed** (https://nodejs.org/).
Nothing is downloaded at install or run time, and there are no Python dependencies.

```sh
pip install qav-community        # or: pipx install qav-community
qav demo                         # synthetic sample site; open the address it prints
qav serve                        # dashboard for your own sites
qav --version
```

If Node.js is missing or too old, `qav` stops with a clear message instead of failing obscurely. Set `QAV_NODE` to
point at a specific `node` executable.

npm users: `npm install -g @mrvltechnologies/qav-community` installs the same app.

Full documentation, limits and security model: https://github.com/mrvltechnologies/qav-community
QAV Community never edits your website. Licensed under Apache-2.0.

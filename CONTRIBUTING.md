# Contributing

Thanks for helping. QAV Community is deliberately small: zero runtime dependencies, plain Node.js ESM, plain HTML/JS in the dashboard.

## Ground rules

- **No dependencies.** Use Node's standard library. A new dependency needs a written justification (maintenance, licence, attack surface).
- **Provenance first.** A finding must cite stored evidence. Never add a rule that asserts a cause; use "associated with" language and state limits.
- **Fail closed and say so.** An unavailable source is reported as `failed` or `partial`, never as an empty success.
- **Never touch the user's site.** Community has no publisher; keep it that way.
- **Untrusted text stays text.** Render crawled content with `textContent`; do not add `innerHTML`.
- **Tests prove behaviour.** Add a test with the change. `npm test` and `npm run smoke` must pass on Node 20 and a current release.

## Working locally

```sh
node --test          # all tests
npm run smoke        # CLI first-run journey with restart
npm run demo         # explore the sample project
```

## Contribution terms (DCO)

QAV Community is licensed under Apache-2.0, and contributions are accepted under the same licence. Every commit
must carry a Developer Certificate of Origin sign-off, which certifies that you wrote the change or otherwise have the
right to submit it under this licence (full text: https://developercertificate.org/). Add it with:

```sh
git commit -s -m "Your message"
```

This appends `Signed-off-by: Your Name <your-email>` using your own git identity. Commits without it cannot be merged.
Do not use another person's identity.

## Reporting security issues

Do not open a public issue. See [SECURITY.md](SECURITY.md).

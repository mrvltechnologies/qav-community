# Community vs QAV Cloud

QAV Community is complete for one person running it on their own machine. QAV Cloud is a *planned* hosted edition for people who would rather not run, schedule or share it themselves. **It does not exist yet: there is no service, sign-up, checkout or published pricing**, and the right-hand column is a statement of intent, not a feature list.

| Capability | Community (free, self-hosted) | QAV Cloud (planned, not available) |
|---|---|---|
| Dashboard, projects, investigation history | Yes (local) | Yes (managed) |
| Safe crawl and on-page inspection | Yes (up to 200 pages per run) | Yes, larger limits by plan |
| Search Console | CSV import and your own service-account key | Managed connection |
| Structured evidence with provenance | Yes | Yes |
| Deterministic opportunity scoring | Yes | Yes |
| Recommendations and approval log | Yes (single user) | Yes, plus team approvals |
| Outcome comparison | Basic matched-window comparison | Experiment tracking |
| Model reasoning | Bring your own key, local caps | Included monthly allowance, usage visible, optional BYOK |
| Scheduled observation and alerts | No (run it when you want) | Yes |
| Hosting, backups, updates | You | Managed |
| Multiple users, roles, SSO | No | Business and Enterprise |
| Richer integrations | Write a generic adapter | Managed integrations |
| Support | Community | Plan-based |

How the line is enforced: every limit and feature goes through one entitlement contract (`src/edition.mjs`). A hosted-only feature called in Community returns `501 feature_unavailable` with an explanation; it is never half-implemented behind a hidden button. The Community package contains no hosted code and cannot load adapters in the reserved private namespace.

Your data stays yours: Community stores everything in a local JSON file you can read, copy and delete.

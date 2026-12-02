# Decisions

Newest first. Platform-side decisions are in app-platform record 0186.

## 2026-12-02: v1 choices made while building the PRD

Made by Claude Code when building the first version; the owner asked for the
app to be built and deployed, not for each of these.

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| First host | Personal app platform only; Fabric adapter later | Both at once: Fabric Apps needs tenant enablement and capacity first (PRD risk), which nobody has confirmed |
| Platform data store (PRD open question) | The platform's CNPG Postgres, runtime role with only DML grants | PostgREST: needs `auth: oidc` and its own client; the rules are easier to keep in the TypeScript core |
| Platform identity (PRD open question) | `X-Auth-Request-User` (OIDC subject) and `-Preferred-Username` from the platform sign-in | Email as the key: it can change, and the PRD stores no emails |
| Where rules run | In the domain core, on the server, for every host; the SQL repeats the limits as check constraints | Only in SQL: a second host (Fabric) has no shared SQL |
| Balance | Points earned minus points received, from active favours | A stored balance column: the PRD says compute, and it avoids multi-row updates |
| Who may dispute (F6) | The member named as the helper | The beneficiary: they logged it, so they can simply not log it |
| Presenter | Members of `platform-admins` (`PRESENTER_GROUP`) | A setting in the app: one more thing to manage; the platform already has the group |
| Demo instance (D4) | A platform preview: seeded from the demo data, `--variant demo` turns on reset | A second always-on app: doubles the resources on a one-node cluster |
| Who can be named as the helper | Members who have opened the app once (or seeded ones) | Free-text names: they couldn't sign in to dispute, and names would need matching later |
| Frontend | Plain HTML/JS served by the server, no build step | React/Vite: more tooling than three cards need |

Open PRD questions left open: the final app name, helper-logged favours with
confirmation, and point seasons.

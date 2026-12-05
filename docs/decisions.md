# Decisions

Newest first. Platform-side decisions are in app-platform record 0186.

## 2026-12-05: GitHub sign-in (github.com, EMU, GHE.com)

The owner asked for OAuth/OIDC sign-in with GitHub and GitHub EMU.

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| Protocol | OAuth 2.0 code flow with PKCE, identity from `GET /user` | OIDC: GitHub has no OIDC provider for user sign-in (only for Actions workloads) |
| Where | A second identity adapter, `IDENTITY=github`; the platform headers stay the default | Replacing the platform adapter: the platform sign-in already decides who gets in there |
| Who gets in | Members of `GITHUB_ALLOWED_ORGS`, required | Anyone with a GitHub account: they'd join the ledger and be nameable as helpers |
| Member key | Numeric user id (`github:<id>`; host-prefixed off github.com) | The login: it can be renamed |
| Session | HMAC-signed cookie with id, name and groups; GitHub token discarded | A sessions table or stored token: a migration and a secret at rest for no gain |
| Presenter | `PRESENTER_GROUP` as an org or `org/team-slug`, from `/user/teams` at sign-in | A new setting: the existing one fits |
| GHE.com URLs | API `api.SUBDOMAIN.ghe.com` (documented); OAuth on `SUBDOMAIN.ghe.com` (assumed, undocumented) | |

## 2026-12-05: a public demo on GitHub Pages

The owner asked for a Pages demo like design-canvas's.

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| How the API runs without a server | The routes move to `src/api.ts` (no Node imports); `app.ts` wraps it for HTTP, and `src/demo/browser.ts` replaces `window.fetch` for `/api/*` in the tab | A mock API in the page: it would drift from the real rules. A service worker: more moving parts (registration, first-load race) for the same result |
| Storage | `MemoryLedger`, snapshot in `localStorage` after every write | PGlite (as design-canvas): Postgres in the browser is ~3.5 MB for a ledger of a few dozen rows, and the Postgres adapter is already tested in CI |
| Identity | Pick any member in a banner; a seeded colleague by default; always the presenter | A fixed presenter with no favours: history and Dispute would be empty |
| Build | `tsc` emits the modules `browser.ts` imports (`rewriteRelativeImportExtensions`) | A bundler: a new dependency for a handful of files |

## 2026-12-02: deleting favours and members

The owner asked for a way to delete (after the platform's E2E run left test
members and a favour in the live ledger).

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| Who can delete | The presenter only (`platform-admins`) | The member who logged a favour: a quiet way to undo a dispute, and colleagues could rewrite the ledger |
| How | A hard delete (`DELETE /api/favours/<id>`, `DELETE /api/members/<id>`), confirmed in the page | A `deleted` status: test data and mistakes should simply be gone, and the PRD keeps no audit trail |
| Removing a member | Also deletes every favour they gave or received (the foreign keys already cascade) | Refusing while they have favours: the presenter would delete them one by one first |
| A removed member who signs in again | Comes back as a new member with no history | Blocking them: the platform sign-in decides who may use the app, not the ledger |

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

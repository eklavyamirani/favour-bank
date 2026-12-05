# Favour Bank

A joke web app where colleagues log favours they do for each other and earn
play-money points. No real payments: a shared ledger, balances and a
leaderboard for bragging rights. It doubles as a small, relatable demo app
for showing new platform capabilities.

PRD: <https://claude.ai/artifact/PNtr41izz5U8RwRTg28bJd>

Live: <https://favour-bank.app.ekkylab.uk> (behind the platform sign-in)

Demo: <https://github.ekkylab.uk/favour-bank/> (GitHub Pages, public, no
sign-in). Everything runs in your browser: the same API, rules and
in-memory ledger as the server, seeded with the demo data and saved to
`localStorage` (key `favour-bank-demo:*`), so nothing is sent anywhere. Pick
who you are in the banner; everyone is the presenter, and *Reset to demo
data* starts over. Clearing site data for `github.ekkylab.uk` wipes it.

## How it works

- The person who **received** a favour logs it, naming the helper. You can't
  log a favour you did yourself.
- Points are whole numbers from 1 to 10.
- Balances are computed from the ledger, never stored: points earned minus
  points received. The leaderboard ranks by points earned.
- The helper can dispute a favour logged about them; disputed favours stop
  counting.
- Members are created on first sign-in. Only the display name and the
  sign-in subject are stored (no emails).
- The **presenter** (members of the `platform-admins` group) can flip
  feature flags at runtime. On a demo instance (`DEMO_MODE=true`) they can
  also reset everything to the demo data: 8 made-up colleagues and 40
  favours, the same every time.
- The presenter can also **delete** any favour, or remove a member along
  with every favour they gave or received ("Delete favours or members" in
  the presenter card). It can't be undone. A removed member who opens the
  app again comes back with an empty history.

## Architecture

One frontend and one domain core, with a thin adapter per host for identity
and data (`src/ports.ts`). Nothing above the adapters knows which host it
runs on.

```
public/            static frontend (plain JS, no build step)
src/core/          domain types and rules (F1-F8, D3)
src/ports.ts       IdentityPort, LedgerPort
src/adapters/      platform-identity (sign-in headers), github-identity, postgres, memory
src/api.ts         the JSON API, no transport (server and Pages demo)
src/app.ts         Node HTTP: the API + static files
src/demo/          the Pages demo: answers the app's fetch('/api/...') in the tab
src/seed.ts        deterministic demo data
migrations/        SQL, applied by --migrate as the database owner
```

Hosts:

| Host | Identity | Data | Status |
| --- | --- | --- | --- |
| Personal app platform | `X-Auth-Request-*` headers from the platform sign-in | CNPG Postgres | live |
| Anywhere else (`IDENTITY=github`) | The app's own GitHub sign-in (github.com, EMU, GHE.com) | Postgres or memory | built, not deployed |
| Microsoft Fabric Apps | Fabric SSO | Fabric SQL / GraphQL | not started |
| GitHub Pages (demo) | picked in the page; always presenter | memory, saved to `localStorage` | live |

## Running it

```bash
npm install
npm run dev          # http://localhost:8787, in memory, demo data, fake presenter
npm test             # in-memory ledger; Postgres too with TEST_OWNER_URL + TEST_DATABASE_URL
npm run build:pages  # the Pages demo in dist/; python3 -m http.server -d dist to try it
```

`npm run dev` sets `DEV_IDENTITY=true`: every request is a fake signed-in
presenter (`?as=<name>` picks another name). The server refuses that
setting when `NODE_ENV=production`, as in the image.

Environment: `PORT` (8080), `DATABASE_URL` (unset = in memory),
`ALLOWED_ORIGIN` (the only Origin accepted on writes), `DEMO_MODE`,
`PRESENTER_GROUP` (`platform-admins`).

## GitHub sign-in

`IDENTITY=github` makes the app sign people in with GitHub itself, for
running it without the platform sign-in in front. Don't set it behind the
platform: there the headers are the identity.

GitHub user sign-in is OAuth 2.0, not OIDC (no `id_token`), so the identity
comes from `GET /user`. The flow uses PKCE (S256) and asks for `read:org`
only, to check orgs and teams. The GitHub token is dropped after sign-in;
the session is an HMAC-signed cookie (12 hours). Members are keyed on the
numeric GitHub user id (`github:<id>`, or `github:<host>:<id>` off
github.com), so renames don't split anyone's history.

1. Register an OAuth app on the org (or enterprise) that owns it, with the
   callback `<ALLOWED_ORIGIN>/auth/callback`.
2. Set:

| Env | |
| --- | --- |
| `IDENTITY` | `github` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | from the OAuth app |
| `GITHUB_HOST` | `github.com` (default; also EMU on github.com) or `SUBDOMAIN.ghe.com` (EMU with data residency) |
| `GITHUB_ALLOWED_ORGS` | required, comma-separated: only members of these orgs get in |
| `SESSION_SECRET` | 32+ random characters; changing it signs everyone out |
| `ALLOWED_ORIGIN` | required: the app's public origin |
| `PRESENTER_GROUP` | an org login or `org/team-slug`, e.g. `acme/favour-admins` |
| `GITHUB_API_URL` | optional API override (GitHub Enterprise Server: `https://HOST/api/v3`) |

EMU notes: managed users on github.com use the same endpoints as everyone
else; `GITHUB_ALLOWED_ORGS` is what keeps it to your enterprise. On GHE.com
the API is `https://api.SUBDOMAIN.ghe.com` (GitHub docs); the authorize and
token URLs are assumed to be `https://SUBDOMAIN.ghe.com/login/oauth/...`,
which GitHub's docs don't spell out. If the org restricts OAuth app access,
an owner has to approve the app before its private memberships show up.

## Deploying

**Pages demo** (`.github/workflows/pages.yml`): every push to `main` builds
`dist/` and deploys it; pull requests only build. Pages must be set to
*GitHub Actions* in the repository settings. All paths are relative, so it
needs no base path.

**Platform:**

The app runs on [app-platform](https://github.com/eklavyamirani/app-platform)
(`gitops/apps/favour-bank/app.yaml`, record 0186). Every push to `main`
builds `ghcr.io/eklavyamirani/favour-bank:<sha>` with provenance
(`platform-images.yml`). The owner deploys a build with
`scripts/promote azure favour-bank <sha>` in app-platform.

Pull requests build images too. An approved preview
(`scripts/preview azure favour-bank <pr>`) starts from the demo data; add
`--variant demo` to turn on reset. Decisions: [docs/decisions.md](docs/decisions.md).

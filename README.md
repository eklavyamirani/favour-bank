# Favour Bank

A joke web app where colleagues log favours they do for each other and earn
play-money points. No real payments: a shared ledger, balances and a
leaderboard for bragging rights. It doubles as a small, relatable demo app
for showing new platform capabilities.

PRD: <https://claude.ai/artifact/PNtr41izz5U8RwRTg28bJd>

Live: <https://favour-bank.app.ekkylab.uk> (behind the platform sign-in)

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
src/adapters/      platform-identity (sign-in headers), postgres, memory
src/app.ts         HTTP API + static files
src/seed.ts        deterministic demo data
migrations/        SQL, applied by --migrate as the database owner
```

Hosts:

| Host | Identity | Data | Status |
| --- | --- | --- | --- |
| Personal app platform | `X-Auth-Request-*` headers from the platform sign-in | CNPG Postgres | live |
| Microsoft Fabric Apps | Fabric SSO | Fabric SQL / GraphQL | not started |

## Running it

```bash
npm install
npm run dev          # http://localhost:8787, in memory, demo data, fake presenter
npm test             # in-memory ledger; Postgres too with TEST_OWNER_URL + TEST_DATABASE_URL
```

`npm run dev` sets `DEV_IDENTITY=true`: every request is a fake signed-in
presenter (`?as=<name>` picks another name). The server refuses that
setting when `NODE_ENV=production`, as in the image.

Environment: `PORT` (8080), `DATABASE_URL` (unset = in memory),
`ALLOWED_ORIGIN` (the only Origin accepted on writes), `DEMO_MODE`,
`PRESENTER_GROUP` (`platform-admins`).

## Deploying

The app runs on [app-platform](https://github.com/eklavyamirani/app-platform)
(`gitops/apps/favour-bank/app.yaml`, record 0186). Every push to `main`
builds `ghcr.io/eklavyamirani/favour-bank:<sha>` with provenance
(`platform-images.yml`). The owner deploys a build with
`scripts/promote azure favour-bank <sha>` in app-platform.

Pull requests build images too. An approved preview
(`scripts/preview azure favour-bank <pr>`) starts from the demo data; add
`--variant demo` to turn on reset. Decisions: [docs/decisions.md](docs/decisions.md).

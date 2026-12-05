// Favour Bank on the personal app platform.
//
//   node src/index.ts            the server
//   node src/index.ts --migrate  migrations, as the database owner (platform migrate job)
//   node src/index.ts --seed     replace everything with the demo data (D1; preview seed fixture)
//
// Env: PORT (8080), DATABASE_URL (unset = in memory), DATABASE_RUNTIME_ROLE
// (--migrate), ALLOWED_ORIGIN (the only Origin accepted on writes),
// DEMO_MODE (true = reset allowed), PRESENTER_GROUP (platform-admins),
// DEV_IDENTITY (true = a fake signed-in user; local development only).
// IDENTITY=github signs people in with GitHub instead of trusting the
// platform's headers: GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, GITHUB_HOST
// (github.com, or SUBDOMAIN.ghe.com for EMU with data residency),
// GITHUB_ALLOWED_ORGS (comma-separated, required), SESSION_SECRET (32+
// chars), ALLOWED_ORIGIN (required: the callback is <origin>/auth/callback).
// PRESENTER_GROUP is then an org or "org/team-slug".
import { createServer, type IncomingMessage } from 'node:http';
import { fileURLToPath } from 'node:url';
import { GitHubIdentity } from './adapters/github-identity.ts';
import { MemoryLedger } from './adapters/memory.ts';
import { PlatformIdentity } from './adapters/platform-identity.ts';
import { PgLedger } from './adapters/postgres.ts';
import { createApp } from './app.ts';
import { cleanDisplayName } from './core/rules.ts';
import type { IdentityPort, LedgerPort } from './ports.ts';
import { migrate } from './migrate.ts';
import { seedData } from './seed.ts';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Local development without a sign-in in front: ?as=<name> picks the user. */
class DevIdentity implements IdentityPort {
  private presenterGroup: string;
  constructor(presenterGroup: string) {
    this.presenterGroup = presenterGroup;
  }
  async currentUser(req: IncomingMessage) {
    const as = new URL(req.headers.referer ?? req.url ?? '/', 'http://dev').searchParams.get('as') ?? 'Dev Presenter';
    const name = cleanDisplayName(as);
    return { externalId: `dev:${name.toLowerCase()}`, displayName: name, groups: [this.presenterGroup] };
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--migrate')) {
    await migrate(requiredEnv('DATABASE_URL'), requiredEnv('DATABASE_RUNTIME_ROLE'));
    return;
  }
  if (process.argv.includes('--seed')) {
    const ledger = new PgLedger(requiredEnv('DATABASE_URL'));
    const { members, favours } = seedData();
    await ledger.replaceAll(members, favours);
    console.log(`seeded ${members.length} members and ${favours.length} favours`);
    await ledger.close();
    return;
  }

  let presenterGroup = process.env.PRESENTER_GROUP || 'platform-admins';
  let identity: IdentityPort = new PlatformIdentity();
  if (process.env.IDENTITY === 'github') {
    identity = new GitHubIdentity({
      clientId: requiredEnv('GITHUB_CLIENT_ID'),
      clientSecret: requiredEnv('GITHUB_CLIENT_SECRET'),
      host: process.env.GITHUB_HOST || 'github.com',
      appOrigin: requiredEnv('ALLOWED_ORIGIN'),
      sessionSecret: requiredEnv('SESSION_SECRET'),
      allowedOrgs: requiredEnv('GITHUB_ALLOWED_ORGS').split(',').map((o) => o.trim()).filter(Boolean),
      apiUrl: process.env.GITHUB_API_URL || undefined,
    });
    // GitHub org and team slugs are case-insensitive; the adapter lower-cases them.
    presenterGroup = presenterGroup.toLowerCase();
    console.log(`identity: GitHub sign-in via ${process.env.GITHUB_HOST || 'github.com'}`);
  } else if (process.env.IDENTITY && process.env.IDENTITY !== 'platform') {
    throw new Error(`IDENTITY must be platform or github, not ${process.env.IDENTITY}`);
  }
  if (process.env.DEV_IDENTITY === 'true') {
    if (process.env.NODE_ENV === 'production') throw new Error('DEV_IDENTITY is for local development only');
    console.warn('DEV_IDENTITY: every request is a fake signed-in presenter');
    identity = new DevIdentity(presenterGroup);
  }

  let ledger: LedgerPort;
  if (process.env.DATABASE_URL) {
    ledger = new PgLedger(process.env.DATABASE_URL);
  } else {
    console.warn('DATABASE_URL is unset: the ledger is kept in memory and lost on restart');
    ledger = new MemoryLedger();
    if (process.env.DEMO_MODE === 'true') {
      const { members, favours } = seedData();
      await ledger.replaceAll(members, favours);
    }
  }
  console.log(`ledger: ${await ledger.describe()}`);

  const allowedOrigin = process.env.ALLOWED_ORIGIN || null;
  if (!allowedOrigin) console.warn('ALLOWED_ORIGIN is unset: writes are accepted from any origin');
  const demoMode = process.env.DEMO_MODE === 'true';
  const app = createApp(identity, ledger, {
    allowedOrigin,
    demoMode,
    presenterGroup,
    publicDir: fileURLToPath(new URL('../public/', import.meta.url)),
  });
  const port = Number(process.env.PORT ?? 8080);
  const server = createServer(app);
  server.listen(port, () => console.log(`favour-bank listening on :${port} (demo mode: ${demoMode})`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

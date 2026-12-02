// The API as a member uses it, against each ledger adapter: in memory
// always, and Postgres when TEST_OWNER_URL (owner role, for migrations) and
// TEST_DATABASE_URL (runtime role) are set. The same suite on every adapter
// keeps hosts from drifting apart (PRD, Risks).
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MemoryLedger } from '../src/adapters/memory.ts';
import { PlatformIdentity } from '../src/adapters/platform-identity.ts';
import { PgLedger } from '../src/adapters/postgres.ts';
import { createApp } from '../src/app.ts';
import { migrate } from '../src/migrate.ts';
import type { LedgerPort } from '../src/ports.ts';

const ORIGIN = 'https://favour-bank.test';
const OWNER_URL = process.env.TEST_OWNER_URL ?? '';
const RUNTIME_URL = process.env.TEST_DATABASE_URL ?? '';
const RUNTIME_ROLE = process.env.TEST_RUNTIME_ROLE ?? 'favour_bank_rt';

type Who = { sub: string; name?: string; email?: string; groups?: string };
const ANA: Who = { sub: 'sub-ana', name: 'Ana', email: 'ana@example.com' };
const BEN: Who = { sub: 'sub-ben', name: 'Ben' };
const PRESENTER: Who = { sub: 'sub-pat', name: 'Pat', groups: 'family,platform-admins' };

function suite(label: string, makeLedger: () => Promise<LedgerPort>, skip: string | false, demoMode: boolean) {
  describe(`${label} (demo mode ${demoMode ? 'on' : 'off'})`, { skip }, () => {
    let server: Server;
    let base = '';
    let ledger: LedgerPort;

    async function call(who: Who | null, method: string, path: string, body?: unknown, origin = ORIGIN) {
      const headers: Record<string, string> = { origin };
      if (who) {
        headers['x-auth-request-user'] = who.sub;
        if (who.name) headers['x-auth-request-preferred-username'] = who.name;
        if (who.email) headers['x-auth-request-email'] = who.email;
        if (who.groups) headers['x-auth-request-groups'] = who.groups;
      }
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
    }

    before(async () => {
      ledger = await makeLedger();
      await ledger.replaceAll([], []);
      const app = createApp(new PlatformIdentity(), ledger, {
        allowedOrigin: ORIGIN,
        demoMode,
        presenterGroup: 'platform-admins',
        publicDir: fileURLToPath(new URL('../public/', import.meta.url)),
      });
      server = createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    after(async () => {
      await new Promise((resolve) => server.close(resolve));
      await (ledger as { close?: () => Promise<void> }).close?.();
    });

    it('serves health and the page without a sign-in, the API only with one', async () => {
      assert.equal((await call(null, 'GET', '/health')).status, 200);
      const page = await fetch(base + '/');
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Favour Bank/);
      assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'self'/);
      assert.equal((await call(null, 'GET', '/api/me')).status, 401);
      assert.equal((await fetch(base + '/../package.json')).status, 404);
    });

    it('creates members on first sign-in, without their email (F7, privacy)', async () => {
      const me = await call(ANA, 'GET', '/api/me');
      assert.equal(me.status, 200);
      assert.equal(me.body.member.displayName, 'Ana');
      assert.equal(me.body.presenter, false);
      assert.equal(me.body.demoMode, demoMode);
      await call(BEN, 'GET', '/api/me');
      const members = (await call(ANA, 'GET', '/api/members')).body;
      assert.deepEqual(members.map((x: { displayName: string }) => x.displayName), ['Ana', 'Ben']);
      assert.doesNotMatch(JSON.stringify(members), /example\.com/);
    });

    it('logs favours the beneficiary received, and refuses the rest (F1, F2, F8)', async () => {
      const ana = (await call(ANA, 'GET', '/api/me')).body.member;
      const ben = (await call(BEN, 'GET', '/api/me')).body.member;
      const logged = await call(ANA, 'POST', '/api/favours', { helperId: ben.id, description: 'Covered my shift', points: 3 });
      assert.equal(logged.status, 201);
      assert.equal(logged.body.beneficiaryId, ana.id);
      assert.equal(logged.body.helperId, ben.id);
      // Trying to name someone else as the beneficiary changes nothing.
      const forged = await call(BEN, 'POST', '/api/favours', { helperId: ana.id, beneficiaryId: ben.id, description: 'x' });
      assert.equal(forged.body.beneficiaryId, ben.id);
      assert.equal((await call(ANA, 'POST', '/api/favours', { helperId: ana.id, description: 'Me' })).status, 400);
      assert.equal((await call(ANA, 'POST', '/api/favours', { helperId: ben.id, description: 'x', points: 11 })).status, 400);
      assert.equal((await call(ANA, 'POST', '/api/favours', { helperId: ben.id, description: '' })).status, 400);
    });

    it('refuses writes from another origin', async () => {
      const ben = (await call(BEN, 'GET', '/api/me')).body.member;
      const res = await call(ANA, 'POST', '/api/favours', { helperId: ben.id, description: 'x' }, 'https://evil.test');
      assert.equal(res.status, 403);
    });

    it('computes balances and the leaderboard from the ledger (F3, F4)', async () => {
      const board = (await call(ANA, 'GET', '/api/leaderboard')).body;
      const by = Object.fromEntries(board.leaders.map((r: { displayName: string }) => [r.displayName, r]));
      assert.deepEqual([by.Ben.earned, by.Ben.received, by.Ben.balance], [3, 1, 2]);
      assert.deepEqual([by.Ana.earned, by.Ana.received, by.Ana.balance], [1, 3, -2]);
      assert.equal(board.leaders[0].displayName, 'Ben');
      assert.equal(board.debtors, undefined);
    });

    it('shows each member their own history (F5)', async () => {
      const ana = (await call(ANA, 'GET', '/api/me')).body.member;
      const history = (await call(ANA, 'GET', `/api/favours?member=${ana.id}`)).body;
      assert.equal(history.length, 2);
      assert.ok(history.every((x: { helperId: string; beneficiaryId: string }) => x.helperId === ana.id || x.beneficiaryId === ana.id));
    });

    it('lets only the helper dispute; disputed favours stop counting (F6)', async () => {
      const ana = (await call(ANA, 'GET', '/api/me')).body.member;
      const [shift] = (await call(ANA, 'GET', `/api/favours?member=${ana.id}`)).body.filter(
        (x: { description: string }) => x.description === 'Covered my shift',
      );
      assert.equal((await call(ANA, 'POST', `/api/favours/${shift.id}/dispute`)).status, 403);
      assert.equal((await call(BEN, 'POST', `/api/favours/${shift.id}/dispute`)).status, 204);
      assert.equal((await call(BEN, 'POST', `/api/favours/${shift.id}/dispute`)).status, 409);
      assert.equal((await call(BEN, 'POST', '/api/favours/not-a-uuid/dispute')).status, 404);
      const board = (await call(ANA, 'GET', '/api/leaderboard')).body;
      const ben = board.leaders.find((r: { displayName: string }) => r.displayName === 'Ben');
      assert.equal(ben.earned, 0);
    });

    it('lets only the presenter flip a flag, which changes the leaderboard (D3)', async () => {
      assert.equal((await call(ANA, 'PUT', '/api/flags/debtors_view', { enabled: true })).status, 403);
      assert.equal((await call(PRESENTER, 'GET', '/api/me')).body.presenter, true);
      assert.equal((await call(PRESENTER, 'PUT', '/api/flags/nope', { enabled: true })).status, 404);
      const flags = await call(PRESENTER, 'PUT', '/api/flags/debtors_view', { enabled: true });
      assert.equal(flags.status, 200);
      assert.equal(flags.body[0].enabled, true);
      const board = (await call(ANA, 'GET', '/api/leaderboard')).body;
      assert.deepEqual(board.debtors.map((r: { displayName: string }) => r.displayName), ['Ben']);
    });

    it('lets only the presenter delete favours and members; a member takes their favours along', async () => {
      const [shift] = (await call(PRESENTER, 'GET', '/api/favours')).body.filter(
        (x: { description: string }) => x.description === 'Covered my shift',
      );
      assert.equal((await call(ANA, 'DELETE', `/api/favours/${shift.id}`)).status, 403);
      assert.equal((await call(BEN, 'DELETE', `/api/favours/${shift.id}`)).status, 403);
      assert.equal((await call(PRESENTER, 'DELETE', `/api/favours/${shift.id}`, undefined, 'https://evil.test')).status, 403);
      assert.equal((await call(PRESENTER, 'DELETE', `/api/favours/${shift.id}`)).status, 204);
      assert.equal((await call(PRESENTER, 'DELETE', `/api/favours/${shift.id}`)).status, 404);
      assert.equal((await call(PRESENTER, 'DELETE', '/api/favours/not-a-uuid')).status, 404);
      assert.equal((await call(PRESENTER, 'GET', '/api/favours')).body.length, 1);

      const ben = (await call(BEN, 'GET', '/api/me')).body.member;
      assert.equal((await call(ANA, 'DELETE', `/api/members/${ben.id}`)).status, 403);
      assert.equal((await call(PRESENTER, 'DELETE', `/api/members/${ben.id}`)).status, 204);
      assert.equal((await call(PRESENTER, 'DELETE', `/api/members/${ben.id}`)).status, 404);
      assert.equal((await call(PRESENTER, 'DELETE', '/api/members/not-a-uuid')).status, 404);
      assert.deepEqual((await call(PRESENTER, 'GET', '/api/members')).body.map((x: { displayName: string }) => x.displayName), ['Ana', 'Pat']);
      assert.equal((await call(PRESENTER, 'GET', '/api/favours')).body.length, 0);
      // Ben opens the app again: back, under a new id, with no history.
      const again = (await call(BEN, 'GET', '/api/me')).body.member;
      assert.notEqual(again.id, ben.id);
      assert.equal((await call(BEN, 'GET', `/api/favours?member=${again.id}`)).body.length, 0);
    });

    it(demoMode ? 'resets to the demo data, presenter only (D2)' : 'refuses reset outside demo mode (D2, D4)', async () => {
      assert.equal((await call(ANA, 'POST', '/api/demo/reset')).status, 403);
      const reset = await call(PRESENTER, 'POST', '/api/demo/reset');
      if (!demoMode) {
        assert.equal(reset.status, 403);
        assert.equal((await call(ANA, 'GET', '/api/members')).body.length, 3);
        return;
      }
      assert.equal(reset.status, 204);
      // The presenter's own request re-creates them, so 8 seeded + 1.
      const members = (await call(PRESENTER, 'GET', '/api/members')).body;
      assert.equal(members.length, 9);
      const favours = (await call(PRESENTER, 'GET', '/api/favours')).body;
      assert.equal(favours.length, 40);
      assert.equal((await call(PRESENTER, 'GET', '/api/flags')).body[0].enabled, false);
    });
  });
}

let pgReady: Promise<void> | null = null;
async function pgLedger(): Promise<LedgerPort> {
  pgReady ??= migrate(OWNER_URL, RUNTIME_ROLE);
  await pgReady;
  return new PgLedger(RUNTIME_URL);
}
const noPg = !(OWNER_URL && RUNTIME_URL) && 'needs TEST_OWNER_URL and TEST_DATABASE_URL';

for (const demoMode of [false, true]) {
  suite('memory ledger', async () => new MemoryLedger(), false, demoMode);
  suite('postgres ledger', pgLedger, noPg, demoMode);
}

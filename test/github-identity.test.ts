// GitHub sign-in end to end against a fake GitHub (authorize, token, /user,
// /user/orgs, /user/teams), with the in-memory ledger.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { apiUrlFor, GitHubIdentity } from '../src/adapters/github-identity.ts';
import { MemoryLedger } from '../src/adapters/memory.ts';
import { createApp } from '../src/app.ts';

type FakeUser = { id: number; login: string; name: string | null; orgs: string[]; teams: string[] };
const USERS: Record<string, FakeUser> = {
  ana: { id: 101, login: 'ana_acme', name: 'Ana', orgs: ['Acme'], teams: ['Acme/devs'] },
  pat: { id: 102, login: 'pat_acme', name: null, orgs: ['acme'], teams: ['acme/favour-admins'] },
  eve: { id: 103, login: 'eve', name: 'Eve', orgs: ['other'], teams: [] },
};

async function body(req: IncomingMessage): Promise<string> {
  let s = '';
  for await (const chunk of req) s += chunk;
  return s;
}

describe('GitHub identity', () => {
  let github: Server;
  let app: Server;
  let gh = '';
  let base = '';
  // code -> { user, challenge } as the fake authorize endpoint would record it
  const codes = new Map<string, { user: string; challenge: string; redirect: string }>();
  const tokens = new Map<string, string>();

  before(async () => {
    github = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://gh');
      if (url.pathname === '/login/oauth/access_token') {
        assert.equal(req.headers.accept, 'application/json');
        const form = new URLSearchParams(await body(req));
        const grant = codes.get(form.get('code') ?? '');
        const verifier = form.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (!grant || grant.challenge !== challenge || form.get('client_secret') !== 'secret' || form.get('redirect_uri') !== grant.redirect) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'bad_verification_code' }));
          return;
        }
        codes.delete(form.get('code')!);
        const token = `tok-${grant.user}`;
        tokens.set(token, grant.user);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: token, token_type: 'bearer' }));
        return;
      }
      const user = USERS[tokens.get((req.headers.authorization ?? '').replace('Bearer ', '')) ?? ''];
      if (!user) return void res.writeHead(401).end();
      const json = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
      if (url.pathname === '/user') return json({ id: user.id, login: user.login, name: user.name });
      if (url.pathname === '/user/orgs') return json(user.orgs.map((login) => ({ login })));
      if (url.pathname === '/user/teams') {
        return json(user.teams.map((t) => ({ slug: t.split('/')[1], organization: { login: t.split('/')[0] } })));
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => github.listen(0, '127.0.0.1', resolve));
    gh = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;

    app = createServer();
    await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const identity = new GitHubIdentity({
      clientId: 'client',
      clientSecret: 'secret',
      host: 'github.com',
      appOrigin: base,
      sessionSecret: 'x'.repeat(32),
      allowedOrgs: ['ACME'],
      webUrl: gh,
      apiUrl: gh,
    });
    app.on(
      'request',
      createApp(identity, new MemoryLedger(), {
        allowedOrigin: base,
        demoMode: false,
        presenterGroup: 'acme/favour-admins',
        publicDir: fileURLToPath(new URL('../public/', import.meta.url)),
      }),
    );
  });
  after(async () => {
    await new Promise((resolve) => app.close(resolve));
    await new Promise((resolve) => github.close(resolve));
  });

  const cookieOf = (res: Response) =>
    res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .filter((c) => !c.endsWith('='))
      .join('; ');

  /** Runs the whole redirect dance as `who`; returns the callback response. */
  async function signIn(who: string, tamper?: (state: string) => string) {
    const login = await fetch(base + '/auth/login', { redirect: 'manual' });
    assert.equal(login.status, 302);
    const authorize = new URL(login.headers.get('location')!);
    assert.equal(authorize.origin + authorize.pathname, gh + '/login/oauth/authorize');
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorize.searchParams.get('scope'), 'read:org');
    assert.equal(authorize.searchParams.get('redirect_uri'), base + '/auth/callback');
    const code = `code-${who}-${Math.random()}`;
    codes.set(code, {
      user: who,
      challenge: authorize.searchParams.get('code_challenge')!,
      redirect: authorize.searchParams.get('redirect_uri')!,
    });
    const state = authorize.searchParams.get('state')!;
    const back = new URL('/auth/callback', base);
    back.search = new URLSearchParams({ code, state: tamper ? tamper(state) : state }).toString();
    return fetch(back, { redirect: 'manual', headers: { cookie: cookieOf(login) } });
  }

  it('asks the page to sign in when there is no session', async () => {
    const res = await fetch(base + '/api/me');
    assert.equal(res.status, 401);
    assert.equal((await res.json()).signIn, '/auth/login');
  });

  it('signs a member in with PKCE and keeps them in a signed cookie', async () => {
    const res = await signIn('ana');
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/');
    const cookie = cookieOf(res);
    assert.match(cookie, /^fb_session=/);
    const me = await (await fetch(base + '/api/me', { headers: { cookie } })).json();
    assert.equal(me.member.displayName, 'Ana');
    assert.equal(me.member.externalId, 'github:101');
    assert.equal(me.presenter, false);
    assert.equal(me.signOutUrl, '/auth/logout');
  });

  it('makes members of the presenter team the presenter, and falls back to the login for a name', async () => {
    const cookie = cookieOf(await signIn('pat'));
    const me = await (await fetch(base + '/api/me', { headers: { cookie } })).json();
    assert.equal(me.member.displayName, 'pat_acme');
    assert.equal(me.presenter, true);
  });

  it('refuses users outside the allowed orgs', async () => {
    const res = await signIn('eve');
    assert.equal(res.status, 403);
    assert.equal(cookieOf(res), '');
  });

  it('refuses a callback whose state does not match', async () => {
    assert.equal((await signIn('ana', (s) => s + 'x')).status, 400);
  });

  it('ignores a tampered session cookie', async () => {
    const cookie = cookieOf(await signIn('ana'));
    const [name, value] = cookie.split('=');
    const [payload, mac] = value.split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'github:1', name: 'Mallory', groups: ['acme/favour-admins'], exp: 9e9 }));
    for (const bad of [`${forged.toString('base64url')}.${mac}`, `${payload}.${mac.slice(0, -2)}AA`]) {
      assert.equal((await fetch(base + '/api/me', { headers: { cookie: `${name}=${bad}` } })).status, 401);
    }
  });

  it('signs out from the app origin only', async () => {
    const cookie = cookieOf(await signIn('ana'));
    assert.equal((await fetch(base + '/auth/logout', { method: 'POST', headers: { cookie, origin: 'https://evil.test' } })).status, 403);
    const out = await fetch(base + '/auth/logout', { method: 'POST', headers: { cookie, origin: base } });
    assert.equal(out.status, 204);
    assert.match(out.headers.getSetCookie()[0], /^fb_session=; .*Max-Age=0/);
  });

  it('points GHE.com hosts at api.SUBDOMAIN.ghe.com', () => {
    assert.equal(apiUrlFor('github.com'), 'https://api.github.com');
    assert.equal(apiUrlFor('octocorp.ghe.com'), 'https://api.octocorp.ghe.com');
  });

  it('refuses to start without allowed orgs or with a short secret', () => {
    const ok = { clientId: 'c', clientSecret: 's', host: 'github.com', appOrigin: base, sessionSecret: 'x'.repeat(32), allowedOrgs: ['acme'] };
    assert.throws(() => new GitHubIdentity({ ...ok, allowedOrgs: [] }), /GITHUB_ALLOWED_ORGS/);
    assert.throws(() => new GitHubIdentity({ ...ok, sessionSecret: 'short' }), /SESSION_SECRET/);
  });
});

// Identity from GitHub sign-in, for running without the platform sign-in in
// front. GitHub user sign-in is OAuth 2.0 (no OIDC id_token), so the
// identity comes from GET /user after the code exchange, with PKCE (S256).
//
// Works for github.com (including Enterprise Managed Users, whose accounts
// live on github.com) and GHE.com data residency (EMU on SUBDOMAIN.ghe.com).
//
// No database table: after sign-in the server keeps who you are in an
// HMAC-signed cookie and drops the GitHub token. Groups (org logins and
// "org/team" slugs) are a snapshot from sign-in, so a team change takes
// effect at the next sign-in.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cleanDisplayName } from '../core/rules.ts';
import type { Identity } from '../core/types.ts';
import type { IdentityPort } from '../ports.ts';

export type GitHubOptions = {
  clientId: string;
  clientSecret: string;
  /** github.com, or SUBDOMAIN.ghe.com for EMU with data residency. */
  host: string;
  /** The app's own origin, e.g. https://favour-bank.example.com; the callback is <origin>/auth/callback. */
  appOrigin: string;
  /** At least 32 characters; signs the session cookie. */
  sessionSecret: string;
  /** Sign-in is refused unless the user belongs to one of these orgs (lower case). */
  allowedOrgs: string[];
  sessionHours?: number;
  /** Overrides, for tests and GitHub Enterprise Server. */
  webUrl?: string;
  apiUrl?: string;
};

const FLOW_TTL_S = 10 * 60;
const SCOPE = 'read:org'; // /user/orgs and /user/teams, private memberships included

type Session = { sub: string; name: string; groups: string[]; exp: number };
type Flow = { state: string; verifier: string; exp: number };

const b64url = (buf: Buffer) => buf.toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

/** api.github.com for github.com; api.SUBDOMAIN.ghe.com for GHE.com. */
export function apiUrlFor(host: string): string {
  return host === 'github.com' ? 'https://api.github.com' : `https://api.${host}`;
}

function readCookie(req: IncomingMessage, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export class GitHubIdentity implements IdentityPort {
  readonly signInUrl = '/auth/login';
  readonly signOutUrl = '/auth/logout';
  private opts: Required<GitHubOptions>;
  private secure: boolean;
  private sessionCookie: string;
  private flowCookie: string;
  private redirectUri: string;

  constructor(options: GitHubOptions) {
    if (options.sessionSecret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
    if (!options.allowedOrgs.length) throw new Error('GITHUB_ALLOWED_ORGS is empty: anyone with a GitHub account could sign in');
    const appOrigin = new URL(options.appOrigin).origin;
    this.opts = {
      sessionHours: 12,
      webUrl: `https://${options.host}`,
      apiUrl: apiUrlFor(options.host),
      ...options,
      appOrigin,
      allowedOrgs: options.allowedOrgs.map((o) => o.toLowerCase()),
    };
    this.secure = appOrigin.startsWith('https:');
    // __Host- pins the cookie to this host and path, but needs Secure (https).
    this.sessionCookie = this.secure ? '__Host-fb_session' : 'fb_session';
    this.flowCookie = this.secure ? '__Host-fb_oauth' : 'fb_oauth';
    this.redirectUri = `${appOrigin}/auth/callback`;
  }

  async currentUser(req: IncomingMessage): Promise<Identity | null> {
    const session = this.unseal<Session>(readCookie(req, this.sessionCookie));
    if (!session) return null;
    return { externalId: session.sub, displayName: session.name, groups: session.groups };
  }

  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (path === '/auth/login' && req.method === 'GET') {
      this.login(res);
      return true;
    }
    if (path === '/auth/callback' && req.method === 'GET') {
      await this.callback(req, res);
      return true;
    }
    if (path === '/auth/logout' && req.method === 'POST') {
      // Same-origin only, so another site can't sign you out.
      if (req.headers.origin !== this.opts.appOrigin) return this.fail(res, 403, 'Cross-origin request refused.');
      res.writeHead(204, { 'set-cookie': this.cookie(this.sessionCookie, '', 0), 'cache-control': 'no-store' }).end();
      return true;
    }
    return false;
  }

  private login(res: ServerResponse): void {
    const flow: Flow = { state: b64url(randomBytes(24)), verifier: b64url(randomBytes(48)), exp: now() + FLOW_TTL_S };
    const url = new URL('/login/oauth/authorize', this.opts.webUrl);
    url.search = new URLSearchParams({
      client_id: this.opts.clientId,
      redirect_uri: this.redirectUri,
      scope: SCOPE,
      state: flow.state,
      code_challenge: b64url(createHash('sha256').update(flow.verifier).digest()),
      code_challenge_method: 'S256',
      allow_signup: 'false',
    }).toString();
    res
      .writeHead(302, {
        location: url.toString(),
        'set-cookie': this.cookie(this.flowCookie, this.seal(flow), FLOW_TTL_S),
        'cache-control': 'no-store',
      })
      .end();
  }

  private async callback(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const params = new URL(req.url ?? '/', 'http://app').searchParams;
    const flow = this.unseal<Flow>(readCookie(req, this.flowCookie));
    const state = params.get('state') ?? '';
    const code = params.get('code');
    if (!flow || !code || !safeEqual(state, flow.state)) {
      return void this.fail(res, 400, 'Sign-in expired or was started elsewhere. Try again.');
    }

    const tokenRes = await fetch(new URL('/login/oauth/access_token', this.opts.webUrl), {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.opts.clientId,
        client_secret: this.opts.clientSecret,
        code,
        redirect_uri: this.redirectUri,
        code_verifier: flow.verifier,
      }),
    });
    const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (!tokenRes.ok || !token.access_token) {
      console.warn(`github sign-in: token exchange failed (${tokenRes.status} ${token.error ?? ''})`);
      return void this.fail(res, 502, 'GitHub sign-in failed. Try again.');
    }

    const gh = (path: string) => this.api(path, token.access_token!);
    const user = (await gh('/user')) as { id: number; login: string; name: string | null };
    const orgs = ((await gh('/user/orgs?per_page=100')) as { login: string }[]).map((o) => o.login.toLowerCase());
    if (!orgs.some((o) => this.opts.allowedOrgs.includes(o))) {
      return void this.fail(res, 403, `${user.login} isn't in an organization allowed to use Favour Bank.`);
    }
    const teams = ((await gh('/user/teams?per_page=100')) as { slug: string; organization: { login: string } }[]).map(
      (t) => `${t.organization.login}/${t.slug}`.toLowerCase(),
    );

    // The numeric id survives renames; the host keeps github.com and GHE.com users apart.
    const sub = this.opts.host === 'github.com' ? `github:${user.id}` : `github:${this.opts.host}:${user.id}`;
    const session: Session = {
      sub,
      name: cleanDisplayName(user.name || user.login),
      groups: [...orgs, ...teams],
      exp: now() + this.opts.sessionHours * 3600,
    };
    res
      .writeHead(302, {
        location: '/',
        'set-cookie': [
          this.cookie(this.sessionCookie, this.seal(session), this.opts.sessionHours * 3600),
          this.cookie(this.flowCookie, '', 0),
        ],
        'cache-control': 'no-store',
      })
      .end();
  }

  private async api(path: string, token: string): Promise<unknown> {
    const res = await fetch(this.opts.apiUrl + path, {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'favour-bank',
      },
    });
    if (!res.ok) throw new Error(`GitHub API ${path}: ${res.status}`);
    return res.json();
  }

  private fail(res: ServerResponse, status: number, message: string): true {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }).end(message);
    return true;
  }

  private cookie(name: string, value: string, maxAge: number): string {
    // Lax: the browser still sends it on the top-level redirect back from GitHub.
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${this.secure ? '; Secure' : ''}`;
  }

  private seal(value: object): string {
    const body = b64url(Buffer.from(JSON.stringify(value)));
    return `${body}.${this.mac(body)}`;
  }

  private unseal<T extends { exp: number }>(raw: string | null): T | null {
    if (!raw) return null;
    const [body, mac] = raw.split('.');
    if (!body || !mac || !safeEqual(mac, this.mac(body))) return null;
    try {
      const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
      return typeof value.exp === 'number' && value.exp > now() ? value : null;
    } catch {
      return null;
    }
  }

  private mac(body: string): string {
    return b64url(createHmac('sha256', this.opts.sessionSecret).update(body).digest());
  }
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

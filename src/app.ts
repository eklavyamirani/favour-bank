// The HTTP layer: the JSON API and the static frontend. It talks only to the
// ports and the domain core, so it is the same on every host.
//
//   GET  /health                       -> ok (no sign-in; for the probes)
//   GET  /auth/login, /auth/callback   -> sign-in, when the identity adapter runs its own (GitHub)
//   POST /auth/logout                  -> 204
//   GET  /api/me                       -> { member, presenter, demoMode, signOutUrl? }
//   GET  /api/members                  -> Member[]
//   GET  /api/favours[?member=<id>]    -> Favour[] newest first (F5)
//   POST /api/favours                  -> Favour  { helperId, description, points? } (F1, F2, F8)
//   POST /api/favours/<id>/dispute     -> 204 (F6)
//   DELETE /api/favours/<id>           -> 204                     presenter only
//   DELETE /api/members/<id>           -> 204 (and their favours) presenter only
//   GET  /api/leaderboard              -> { leaders, debtors? } (F3, F4)
//   GET  /api/flags                    -> Flag[] (D3)
//   PUT  /api/flags/<key>              -> Flag[] { enabled }      presenter only
//   POST /api/demo/reset               -> 204                     presenter, demo mode only (D2)
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import {
  RuleError,
  checkDispute,
  debtors,
  isKnownFlag,
  leaderboard,
  mergeFlags,
  standings,
  validateNewFavour,
} from './core/rules.ts';
import type { Identity, Member } from './core/types.ts';
import type { IdentityPort, LedgerPort } from './ports.ts';
import { seedData } from './seed.ts';

export type AppOptions = {
  /** The only Origin accepted on writes, e.g. https://favour-bank.app.ekkylab.uk. Unset = any. */
  allowedOrigin: string | null;
  /** D2/D4: reset is possible only on an instance started with DEMO_MODE=true. */
  demoMode: boolean;
  /** Members of this host group are the presenter. */
  presenterGroup: string;
  publicDir: string;
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const MAX_BODY = 8 * 1024;

class HttpError extends Error {
  readonly status: number;
  readonly signIn?: string;
  constructor(status: number, message: string, signIn?: string) {
    super(message);
    this.status = status;
    this.signIn = signIn;
  }
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  const headers: Record<string, string> = { ...SECURITY_HEADERS, 'cache-control': 'no-store' };
  if (body === undefined) {
    res.writeHead(status, headers).end();
    return;
  }
  headers['content-type'] = 'application/json; charset=utf-8';
  res.writeHead(status, headers).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large.');
    chunks.push(chunk as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Expected JSON.');
  }
}

export function createApp(identityPort: IdentityPort, ledger: LedgerPort, options: AppOptions) {
  const origin = options.allowedOrigin ? new URL(options.allowedOrigin).origin : null;
  const publicDir = normalize(options.publicDir);

  async function signedIn(req: IncomingMessage): Promise<{ identity: Identity; member: Member }> {
    const identity = await identityPort.currentUser(req);
    if (!identity) throw new HttpError(401, 'Not signed in.', identityPort.signInUrl);
    // F7: members are created on first sign-in from the host identity.
    const member = await ledger.upsertMember(identity.externalId, identity.displayName);
    return { identity, member };
  }

  const isPresenter = (identity: Identity) => identity.groups.includes(options.presenterGroup);

  async function staticFile(res: ServerResponse, path: string): Promise<void> {
    const file = normalize(join(publicDir, path === '/' ? 'index.html' : decodeURIComponent(path)));
    if (!file.startsWith(publicDir)) throw new HttpError(404, 'Not found.');
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      throw new HttpError(404, 'Not found.');
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(body);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://app');
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (path === '/health') return send(res, 200, { ok: true });
    if (path.startsWith('/auth/') && identityPort.handle && (await identityPort.handle(req, res, path))) return;
    if (!path.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      return staticFile(res, path);
    }

    // Cookies make every request from another site look signed in, so
    // writes must come from the app's own pages.
    if (method !== 'GET' && origin && req.headers.origin !== origin) {
      throw new HttpError(403, 'Cross-origin request refused.');
    }

    const { identity, member } = await signedIn(req);

    if (method === 'GET' && path === '/api/me') {
      const body = { member, presenter: isPresenter(identity), demoMode: options.demoMode, signOutUrl: identityPort.signOutUrl };
      return send(res, 200, body);
    }
    if (method === 'GET' && path === '/api/members') {
      return send(res, 200, await ledger.listMembers());
    }
    if (method === 'GET' && path === '/api/favours') {
      const memberId = url.searchParams.get('member') ?? undefined;
      return send(res, 200, await ledger.listFavours({ memberId, limit: 100 }));
    }
    if (method === 'POST' && path === '/api/favours') {
      const favour = validateNewFavour(await readJson(req), member, await ledger.listMembers());
      return send(res, 201, await ledger.logFavour(favour));
    }
    const dispute = /^\/api\/favours\/([^/]+)\/dispute$/.exec(path);
    if (method === 'POST' && dispute) {
      checkDispute(await ledger.getFavour(dispute[1]), member);
      await ledger.dispute(dispute[1]);
      return send(res, 204);
    }
    // Deleting is for the presenter: it rewrites what everyone sees. A
    // deleted member who opens the app again comes back with no history.
    const doomed = /^\/api\/(favours|members)\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && doomed) {
      if (!isPresenter(identity)) throw new HttpError(403, 'Only the presenter can delete.');
      const gone = doomed[1] === 'favours' ? await ledger.deleteFavour(doomed[2]) : await ledger.deleteMember(doomed[2]);
      if (!gone) throw new HttpError(404, 'Already gone.');
      return send(res, 204);
    }
    if (method === 'GET' && path === '/api/leaderboard') {
      const [members, favours, flags] = await Promise.all([ledger.listMembers(), ledger.listFavours({}), ledger.flags()]);
      const rows = standings(members, favours);
      const body: Record<string, unknown> = { leaders: leaderboard(rows) };
      if (flags.get('debtors_view')) body.debtors = debtors(rows);
      return send(res, 200, body);
    }
    if (method === 'GET' && path === '/api/flags') {
      return send(res, 200, mergeFlags(await ledger.flags()));
    }
    const flag = /^\/api\/flags\/([a-z0-9_]+)$/.exec(path);
    if (method === 'PUT' && flag) {
      if (!isPresenter(identity)) throw new HttpError(403, 'Only the presenter can change flags.');
      if (!isKnownFlag(flag[1])) throw new HttpError(404, 'No such flag.');
      const { enabled } = (await readJson(req)) as { enabled?: unknown };
      if (typeof enabled !== 'boolean') throw new HttpError(400, 'Send { "enabled": true | false }.');
      await ledger.setFlag(flag[1], enabled);
      return send(res, 200, mergeFlags(await ledger.flags()));
    }
    if (method === 'POST' && path === '/api/demo/reset') {
      if (!options.demoMode) throw new HttpError(403, 'Reset is off on this instance (not a demo instance).');
      if (!isPresenter(identity)) throw new HttpError(403, 'Only the presenter can reset.');
      const seed = seedData();
      await ledger.replaceAll(seed.members, seed.favours);
      return send(res, 204);
    }
    throw new HttpError(404, 'Not found.');
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof HttpError && error.signIn) {
        send(res, error.status, { error: error.message, signIn: error.signIn });
        return;
      }
      if (error instanceof HttpError || error instanceof RuleError) {
        send(res, error.status, { error: error.message });
        return;
      }
      console.error(error);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
    }
  };
}

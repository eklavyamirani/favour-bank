// The JSON API, free of any transport: it takes who is asking and what they
// asked for, and answers with a status and a body. The Node server
// (app.ts) and the in-browser demo (demo/browser.ts) both call it, so the
// demo runs the same routes and rules as the platform.
//
//   GET  /api/me                       -> { member, presenter, demoMode }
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
import type { LedgerPort } from './ports.ts';
import { seedData } from './seed.ts';

export type ApiOptions = {
  /** D2/D4: reset is possible only on an instance started with DEMO_MODE=true. */
  demoMode: boolean;
  /** Members of this host group are the presenter. */
  presenterGroup: string;
};

export type ApiRequest = {
  method: string;
  url: URL;
  /** Who sent it, as the host's identity adapter says; null = not signed in. */
  identity: Identity | null;
  /** The JSON body, read only by the routes that take one. */
  json(): Promise<unknown>;
};

export type ApiResponse = { status: number; body?: unknown };

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Rule and HTTP errors become answers; anything else is thrown (a 500 for the caller). */
export function createApi(ledger: LedgerPort, options: ApiOptions) {
  async function signedIn(identity: Identity | null): Promise<{ identity: Identity; member: Member }> {
    if (!identity) throw new HttpError(401, 'Not signed in.');
    // F7: members are created on first sign-in from the host identity.
    const member = await ledger.upsertMember(identity.externalId, identity.displayName);
    return { identity, member };
  }

  const isPresenter = (identity: Identity) => identity.groups.includes(options.presenterGroup);

  async function route(req: ApiRequest): Promise<ApiResponse> {
    const { method, url } = req;
    const path = url.pathname;
    const { identity, member } = await signedIn(req.identity);

    if (method === 'GET' && path === '/api/me') {
      return { status: 200, body: { member, presenter: isPresenter(identity), demoMode: options.demoMode } };
    }
    if (method === 'GET' && path === '/api/members') {
      return { status: 200, body: await ledger.listMembers() };
    }
    if (method === 'GET' && path === '/api/favours') {
      const memberId = url.searchParams.get('member') ?? undefined;
      return { status: 200, body: await ledger.listFavours({ memberId, limit: 100 }) };
    }
    if (method === 'POST' && path === '/api/favours') {
      const favour = validateNewFavour(await req.json(), member, await ledger.listMembers());
      return { status: 201, body: await ledger.logFavour(favour) };
    }
    const dispute = /^\/api\/favours\/([^/]+)\/dispute$/.exec(path);
    if (method === 'POST' && dispute) {
      checkDispute(await ledger.getFavour(dispute[1]), member);
      await ledger.dispute(dispute[1]);
      return { status: 204 };
    }
    // Deleting is for the presenter: it rewrites what everyone sees. A
    // deleted member who opens the app again comes back with no history.
    const doomed = /^\/api\/(favours|members)\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && doomed) {
      if (!isPresenter(identity)) throw new HttpError(403, 'Only the presenter can delete.');
      const gone = doomed[1] === 'favours' ? await ledger.deleteFavour(doomed[2]) : await ledger.deleteMember(doomed[2]);
      if (!gone) throw new HttpError(404, 'Already gone.');
      return { status: 204 };
    }
    if (method === 'GET' && path === '/api/leaderboard') {
      const [members, favours, flags] = await Promise.all([ledger.listMembers(), ledger.listFavours({}), ledger.flags()]);
      const rows = standings(members, favours);
      const body: Record<string, unknown> = { leaders: leaderboard(rows) };
      if (flags.get('debtors_view')) body.debtors = debtors(rows);
      return { status: 200, body };
    }
    if (method === 'GET' && path === '/api/flags') {
      return { status: 200, body: mergeFlags(await ledger.flags()) };
    }
    const flag = /^\/api\/flags\/([a-z0-9_]+)$/.exec(path);
    if (method === 'PUT' && flag) {
      if (!isPresenter(identity)) throw new HttpError(403, 'Only the presenter can change flags.');
      if (!isKnownFlag(flag[1])) throw new HttpError(404, 'No such flag.');
      const { enabled } = (await req.json()) as { enabled?: unknown };
      if (typeof enabled !== 'boolean') throw new HttpError(400, 'Send { "enabled": true | false }.');
      await ledger.setFlag(flag[1], enabled);
      return { status: 200, body: mergeFlags(await ledger.flags()) };
    }
    if (method === 'POST' && path === '/api/demo/reset') {
      if (!options.demoMode) throw new HttpError(403, 'Reset is off on this instance (not a demo instance).');
      if (!isPresenter(identity)) throw new HttpError(403, 'Only the presenter can reset.');
      const seed = seedData();
      await ledger.replaceAll(seed.members, seed.favours);
      return { status: 204 };
    }
    throw new HttpError(404, 'Not found.');
  }

  return async (req: ApiRequest): Promise<ApiResponse> => {
    try {
      return await route(req);
    } catch (error) {
      if (error instanceof HttpError || error instanceof RuleError) {
        return { status: error.status, body: { error: error.message } };
      }
      throw error;
    }
  };
}

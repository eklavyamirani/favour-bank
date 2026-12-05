// The Node HTTP layer: the JSON API (api.ts) and the static frontend. It
// talks only to the ports and the domain core, so it is the same on every
// host. Routes: see api.ts, plus
//
//   GET  /health                       -> ok (no sign-in; for the probes)
//   GET  /auth/login, /auth/callback   -> sign-in, when the identity adapter runs its own (GitHub)
//   POST /auth/logout                  -> 204
//   GET  /api/me also carries signOutUrl, and a 401 carries signIn, for such adapters
//   GET  /<file>                       -> public/<file>
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { HttpError, createApi } from './api.ts';
import type { IdentityPort, LedgerPort } from './ports.ts';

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
  const api = createApi(ledger, options);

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

    const identity = await identityPort.currentUser(req);
    // An adapter with its own sign-in tells the page where to send people.
    if (!identity && identityPort.signInUrl) return send(res, 401, { error: 'Not signed in.', signIn: identityPort.signInUrl });
    const answer = await api({ method, url, identity, json: () => readJson(req) });
    if (path === '/api/me' && answer.status === 200 && identityPort.signOutUrl) {
      return send(res, 200, { ...(answer.body as object), signOutUrl: identityPort.signOutUrl });
    }
    send(res, answer.status, answer.body);
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      await route(req, res);
    } catch (error) {
      if (error instanceof HttpError) {
        send(res, error.status, { error: error.message });
        return;
      }
      console.error(error);
      if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
    }
  };
}

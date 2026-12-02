// Identity on the personal app platform (auth: forward). Traefik asks the
// platform sign-in (oauth2-proxy) about every request and copies these
// headers from its answer, deleting any copy the client sent. So they can be
// trusted from behind Traefik; never expose this server another way.
import type { IncomingMessage } from 'node:http';
import { cleanDisplayName } from '../core/rules.ts';
import type { Identity } from '../core/types.ts';
import type { IdentityPort } from '../ports.ts';

const USER = 'x-auth-request-user'; // OIDC sub: stable, unlike the email
const NAME = 'x-auth-request-preferred-username';
const GROUPS = 'x-auth-request-groups'; // comma-separated

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : null;
}

export class PlatformIdentity implements IdentityPort {
  async currentUser(req: IncomingMessage): Promise<Identity | null> {
    const sub = header(req, USER);
    if (!sub) return null;
    const groups = (header(req, GROUPS) ?? '')
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
    // Privacy (PRD): the email header is never read or stored.
    return { externalId: sub.slice(0, 200), displayName: cleanDisplayName(header(req, NAME)), groups };
  }
}

// The adapter contract (PRD, Architecture). The frontend, the HTTP layer and
// the domain core use only these; each host supplies one adapter per port.
// Platform: identity from the sign-in headers, ledger in Postgres. Fabric
// Apps (later): Fabric SSO claims and its GraphQL API.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Favour, FavourQuery, Identity, Member, NewFavour } from './core/types.ts';

export interface IdentityPort {
  /** Who sent this request, or null when the host passed no identity. */
  currentUser(req: IncomingMessage): Promise<Identity | null>;
  /** Hosts that run their own sign-in (GitHub) serve its routes here; true = handled. */
  handle?(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean>;
  /** Where the page sends someone who isn't signed in; unset when the host signs them in itself. */
  readonly signInUrl?: string;
  /** POST here to sign out; unset when the host owns the session. */
  readonly signOutUrl?: string;
}

export interface LedgerPort {
  /** F7: create the member on first sign-in; refresh the display name after. */
  upsertMember(externalId: string, displayName: string): Promise<Member>;
  listMembers(): Promise<Member[]>;
  logFavour(favour: NewFavour): Promise<Favour>;
  getFavour(id: string): Promise<Favour | null>;
  /** Newest first. */
  listFavours(query: FavourQuery): Promise<Favour[]>;
  dispute(id: string): Promise<void>;
  /** Presenter only: remove one favour. False when there was none. */
  deleteFavour(id: string): Promise<boolean>;
  /** Presenter only: remove a member and every favour they gave or received. */
  deleteMember(id: string): Promise<boolean>;
  /** Stored flag state by key (D3). */
  flags(): Promise<Map<string, boolean>>;
  setFlag(key: string, enabled: boolean): Promise<void>;
  /** D2: wipe members, favours and flags, then load these, in one step. */
  replaceAll(members: ReadonlyArray<SeedMember>, favours: ReadonlyArray<SeedFavour>): Promise<void>;
  describe(): Promise<string>;
}

export type SeedMember = { externalId: string; displayName: string };
export type SeedFavour = {
  helper: string; // externalId
  beneficiary: string; // externalId
  description: string;
  points: number;
  status: Favour['status'];
  createdAt: string;
};

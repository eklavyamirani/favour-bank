// Domain types shared by every host. Nothing here knows where it runs.

export type Member = {
  id: string;
  /** The host's stable subject claim (OIDC sub). Seeded members use "seed:<name>". */
  externalId: string;
  displayName: string;
  createdAt: string;
};

export type FavourStatus = 'active' | 'disputed';

export type Favour = {
  id: string;
  helperId: string;
  beneficiaryId: string;
  description: string;
  points: number;
  status: FavourStatus;
  createdAt: string;
};

/** A favour as the core accepts it: already validated (see rules.ts). */
export type NewFavour = {
  helperId: string;
  beneficiaryId: string;
  description: string;
  points: number;
  createdAt?: string;
};

export type FavourQuery = {
  /** Favours given or received by this member (F5); unset = everyone's. */
  memberId?: string;
  limit?: number;
};

export type Identity = {
  externalId: string;
  displayName: string;
  /** Host groups, used only to recognise the presenter. */
  groups: string[];
};

export type Flag = { key: string; description: string; enabled: boolean };

export type Standing = {
  memberId: string;
  displayName: string;
  /** Points from favours this member did (active only). */
  earned: number;
  /** Points from favours done for this member (active only). */
  received: number;
  /** earned - received: below zero, the member owes the group. */
  balance: number;
};

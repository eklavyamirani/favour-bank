// The business rules (PRD F1-F8, D3). Every host runs these on the server,
// so a client can never skip them; the Postgres schema repeats the limits as
// check constraints for defence in depth.
import type { Favour, Flag, Member, NewFavour, Standing } from './types.ts';

export const POINTS_MIN = 1;
export const POINTS_MAX = 10;
export const DEFAULT_POINTS = 1;
export const DESCRIPTION_MAX = 140;
export const DISPLAY_NAME_MAX = 60;

/** Feature flags the app knows (D3). Stored state only says on or off. */
export const KNOWN_FLAGS: ReadonlyArray<Omit<Flag, 'enabled'>> = [
  { key: 'debtors_view', description: 'Leaderboard: a second view of the biggest debtors (F4)' },
];

export class RuleError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * F1, F2, F8: the signed-in member (the beneficiary) logs a favour someone
 * else did for them. Returns the favour to store or throws a RuleError.
 */
export function validateNewFavour(
  input: unknown,
  beneficiary: Member,
  members: ReadonlyArray<Member>,
): NewFavour {
  if (typeof input !== 'object' || input === null) throw new RuleError('Expected a JSON object.');
  const { helperId, description, points } = input as Record<string, unknown>;
  if (typeof helperId !== 'string' || !members.some((m) => m.id === helperId)) {
    throw new RuleError('Pick who did the favour.');
  }
  if (helperId === beneficiary.id) {
    throw new RuleError("You can't log a favour you did yourself: the person you helped logs it.");
  }
  if (typeof description !== 'string') throw new RuleError('Say what the favour was.');
  const text = description.replace(/\s+/g, ' ').trim();
  if (text.length < 1) throw new RuleError('Say what the favour was.');
  if (text.length > DESCRIPTION_MAX) throw new RuleError(`Keep it to ${DESCRIPTION_MAX} characters.`);
  const value = points === undefined || points === null || points === '' ? DEFAULT_POINTS : Number(points);
  if (!Number.isInteger(value) || value < POINTS_MIN || value > POINTS_MAX) {
    throw new RuleError(`Points are a whole number from ${POINTS_MIN} to ${POINTS_MAX}.`);
  }
  return { helperId, beneficiaryId: beneficiary.id, description: text, points: value };
}

/** F6: only the member named as the helper can dispute, and only once. */
export function checkDispute(favour: Favour | null, member: Member): void {
  if (!favour) throw new RuleError('No such favour.', 404);
  if (favour.helperId !== member.id) {
    throw new RuleError('Only the person named as the helper can dispute a favour.', 403);
  }
  if (favour.status === 'disputed') throw new RuleError('Already disputed.', 409);
}

/** F7: a display name from the host's claims, never an email address. */
export function cleanDisplayName(name: string | null | undefined): string {
  const text = (name ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.includes('@')) return 'Member';
  return text.slice(0, DISPLAY_NAME_MAX);
}

/** F3, F4: standings computed from the ledger; nothing is stored. */
export function standings(members: ReadonlyArray<Member>, favours: ReadonlyArray<Favour>): Standing[] {
  const rows = new Map<string, Standing>(
    members.map((m) => [m.id, { memberId: m.id, displayName: m.displayName, earned: 0, received: 0, balance: 0 }]),
  );
  for (const f of favours) {
    if (f.status !== 'active') continue;
    const helper = rows.get(f.helperId);
    const beneficiary = rows.get(f.beneficiaryId);
    if (helper) helper.earned += f.points;
    if (beneficiary) beneficiary.received += f.points;
  }
  for (const row of rows.values()) row.balance = row.earned - row.received;
  return [...rows.values()];
}

const byName = (a: Standing, b: Standing) => a.displayName.localeCompare(b.displayName);

/** F4: ranked by points earned. */
export function leaderboard(rows: ReadonlyArray<Standing>): Standing[] {
  return [...rows].sort((a, b) => b.earned - a.earned || byName(a, b));
}

/** F4, second view (flag debtors_view): most in debt first, only those who owe. */
export function debtors(rows: ReadonlyArray<Standing>): Standing[] {
  return rows.filter((r) => r.balance < 0).sort((a, b) => a.balance - b.balance || byName(a, b));
}

/** Known flags with their stored state; unknown stored keys are ignored. */
export function mergeFlags(stored: ReadonlyMap<string, boolean>): Flag[] {
  return KNOWN_FLAGS.map((f) => ({ ...f, enabled: stored.get(f.key) ?? false }));
}

export function isKnownFlag(key: string): boolean {
  return KNOWN_FLAGS.some((f) => f.key === key);
}

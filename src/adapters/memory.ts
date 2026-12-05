// In-memory ledger for local development, tests and the in-browser demo
// (demo/browser.ts, which saves a snapshot to localStorage). Node-free: it
// uses the Web Crypto UUIDs that Node and browsers both have.
import type { Favour, FavourQuery, Member, NewFavour } from '../core/types.ts';
import type { LedgerPort, SeedFavour, SeedMember } from '../ports.ts';

export type LedgerSnapshot = { members: Member[]; favours: Favour[]; flags: [string, boolean][] };

export class MemoryLedger implements LedgerPort {
  private members: Member[] = [];
  private favours: Favour[] = [];
  private flagState = new Map<string, boolean>();

  async upsertMember(externalId: string, displayName: string): Promise<Member> {
    const found = this.members.find((m) => m.externalId === externalId);
    if (found) {
      found.displayName = displayName;
      return { ...found };
    }
    const member = { id: crypto.randomUUID(), externalId, displayName, createdAt: new Date().toISOString() };
    this.members.push(member);
    return { ...member };
  }

  async listMembers(): Promise<Member[]> {
    return this.members.map((m) => ({ ...m })).sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async logFavour(f: NewFavour): Promise<Favour> {
    const favour: Favour = {
      id: crypto.randomUUID(),
      helperId: f.helperId,
      beneficiaryId: f.beneficiaryId,
      description: f.description,
      points: f.points,
      status: 'active',
      createdAt: f.createdAt ?? new Date().toISOString(),
    };
    this.favours.push(favour);
    return { ...favour };
  }

  async getFavour(id: string): Promise<Favour | null> {
    const f = this.favours.find((x) => x.id === id);
    return f ? { ...f } : null;
  }

  async listFavours(q: FavourQuery): Promise<Favour[]> {
    return this.favours
      .filter((f) => !q.memberId || f.helperId === q.memberId || f.beneficiaryId === q.memberId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, q.limit ?? Infinity)
      .map((f) => ({ ...f }));
  }

  async dispute(id: string): Promise<void> {
    const f = this.favours.find((x) => x.id === id);
    if (f) f.status = 'disputed';
  }

  async deleteFavour(id: string): Promise<boolean> {
    const before = this.favours.length;
    this.favours = this.favours.filter((f) => f.id !== id);
    return this.favours.length < before;
  }

  async deleteMember(id: string): Promise<boolean> {
    const before = this.members.length;
    this.members = this.members.filter((m) => m.id !== id);
    if (this.members.length === before) return false;
    // As the Postgres foreign keys do (on delete cascade).
    this.favours = this.favours.filter((f) => f.helperId !== id && f.beneficiaryId !== id);
    return true;
  }

  async flags(): Promise<Map<string, boolean>> {
    return new Map(this.flagState);
  }

  async setFlag(key: string, enabled: boolean): Promise<void> {
    this.flagState.set(key, enabled);
  }

  async replaceAll(members: ReadonlyArray<SeedMember>, favours: ReadonlyArray<SeedFavour>): Promise<void> {
    const now = new Date().toISOString();
    this.members = members.map((m) => ({ id: crypto.randomUUID(), externalId: m.externalId, displayName: m.displayName, createdAt: now }));
    const idOf = new Map(this.members.map((m) => [m.externalId, m.id]));
    this.favours = favours.map((f) => ({
      id: crypto.randomUUID(),
      helperId: idOf.get(f.helper)!,
      beneficiaryId: idOf.get(f.beneficiary)!,
      description: f.description,
      points: f.points,
      status: f.status,
      createdAt: f.createdAt,
    }));
    this.flagState.clear();
  }

  async describe(): Promise<string> {
    return 'memory (lost on restart)';
  }

  /** The whole ledger as plain JSON, for the demo to save. */
  snapshot(): LedgerSnapshot {
    return { members: this.members.map((m) => ({ ...m })), favours: this.favours.map((f) => ({ ...f })), flags: [...this.flagState] };
  }

  restore(snapshot: LedgerSnapshot): void {
    this.members = snapshot.members.map((m) => ({ ...m }));
    this.favours = snapshot.favours.map((f) => ({ ...f }));
    this.flagState = new Map(snapshot.flags);
  }
}

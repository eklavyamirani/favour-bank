// The ledger in Postgres: the platform's CNPG database for this app. The
// server connects as the runtime role, which may only read and write the
// tables migrate.ts grants. Balances are never stored (F3): favours are only
// added, disputed, or deleted by the presenter.
import pg from 'pg';
import type { Favour, FavourQuery, Member, NewFavour } from '../core/types.ts';
import type { LedgerPort, SeedFavour, SeedMember } from '../ports.ts';

type MemberRow = { id: string; external_id: string; display_name: string; created_at: Date };
type FavourRow = {
  id: string;
  helper_id: string;
  beneficiary_id: string;
  description: string;
  points: number;
  status: Favour['status'];
  created_at: Date;
};

const member = (r: MemberRow): Member => ({
  id: r.id,
  externalId: r.external_id,
  displayName: r.display_name,
  createdAt: r.created_at.toISOString(),
});

const favour = (r: FavourRow): Favour => ({
  id: r.id,
  helperId: r.helper_id,
  beneficiaryId: r.beneficiary_id,
  description: r.description,
  points: r.points,
  status: r.status,
  createdAt: r.created_at.toISOString(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PgLedger implements LedgerPort {
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString, max: 4 });
  }

  async upsertMember(externalId: string, displayName: string): Promise<Member> {
    const { rows } = await this.pool.query<MemberRow>(
      `insert into members (external_id, display_name) values ($1, $2)
       on conflict (external_id) do update set display_name = excluded.display_name
       returning *`,
      [externalId, displayName],
    );
    return member(rows[0]);
  }

  async listMembers(): Promise<Member[]> {
    const { rows } = await this.pool.query<MemberRow>('select * from members order by display_name, id');
    return rows.map(member);
  }

  async logFavour(f: NewFavour): Promise<Favour> {
    const { rows } = await this.pool.query<FavourRow>(
      `insert into favours (helper_id, beneficiary_id, description, points, created_at)
       values ($1, $2, $3, $4, coalesce($5::timestamptz, now())) returning *`,
      [f.helperId, f.beneficiaryId, f.description, f.points, f.createdAt ?? null],
    );
    return favour(rows[0]);
  }

  async getFavour(id: string): Promise<Favour | null> {
    if (!UUID.test(id)) return null;
    const { rows } = await this.pool.query<FavourRow>('select * from favours where id = $1', [id]);
    return rows[0] ? favour(rows[0]) : null;
  }

  async listFavours(q: FavourQuery): Promise<Favour[]> {
    const { rows } = await this.pool.query<FavourRow>(
      `select * from favours
       where $1::uuid is null or helper_id = $1 or beneficiary_id = $1
       order by created_at desc, id limit $2`,
      [q.memberId ?? null, q.limit ?? 10000],
    );
    return rows.map(favour);
  }

  async dispute(id: string): Promise<void> {
    await this.pool.query("update favours set status = 'disputed' where id = $1", [id]);
  }

  async deleteFavour(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const { rowCount } = await this.pool.query('delete from favours where id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async deleteMember(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    // Their favours go with them: the foreign keys cascade (001-ledger.sql).
    const { rowCount } = await this.pool.query('delete from members where id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async flags(): Promise<Map<string, boolean>> {
    const { rows } = await this.pool.query<{ key: string; enabled: boolean }>('select key, enabled from feature_flags');
    return new Map(rows.map((r) => [r.key, r.enabled]));
  }

  async setFlag(key: string, enabled: boolean): Promise<void> {
    await this.pool.query(
      `insert into feature_flags (key, enabled) values ($1, $2)
       on conflict (key) do update set enabled = excluded.enabled, updated_at = now()`,
      [key, enabled],
    );
  }

  async replaceAll(members: ReadonlyArray<SeedMember>, favours: ReadonlyArray<SeedFavour>): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      // delete, not truncate: the runtime role has no TRUNCATE grant.
      await client.query('delete from favours');
      await client.query('delete from members');
      await client.query('delete from feature_flags');
      const ids = new Map<string, string>();
      for (const m of members) {
        const { rows } = await client.query<{ id: string }>(
          'insert into members (external_id, display_name) values ($1, $2) returning id',
          [m.externalId, m.displayName],
        );
        ids.set(m.externalId, rows[0].id);
      }
      for (const f of favours) {
        await client.query(
          `insert into favours (helper_id, beneficiary_id, description, points, status, created_at)
           values ($1, $2, $3, $4, $5, $6)`,
          [ids.get(f.helper), ids.get(f.beneficiary), f.description, f.points, f.status, f.createdAt],
        );
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  async describe(): Promise<string> {
    const { rows } = await this.pool.query<{ db: string; user: string }>('select current_database() as db, current_user as user');
    return `postgres (${rows[0].db} as ${rows[0].user})`;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

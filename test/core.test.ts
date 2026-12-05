import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RuleError,
  checkDispute,
  cleanDisplayName,
  debtors,
  leaderboard,
  mergeFlags,
  standings,
  validateNewFavour,
} from '../src/core/rules.ts';
import type { Favour, Member } from '../src/core/types.ts';
import { seedData } from '../src/seed.ts';
import { MemoryLedger } from '../src/adapters/memory.ts';

const m = (id: string, name = id): Member => ({ id, externalId: `x:${id}`, displayName: name, createdAt: '' });
const ana = m('ana', 'Ana');
const ben = m('ben', 'Ben');
const cy = m('cy', 'Cy');
const members = [ana, ben, cy];
const f = (helperId: string, beneficiaryId: string, points: number, status: Favour['status'] = 'active'): Favour => ({
  id: `${helperId}-${beneficiaryId}-${points}`,
  helperId,
  beneficiaryId,
  description: 'x',
  points,
  status,
  createdAt: '',
});

describe('validateNewFavour', () => {
  it('makes the signed-in member the beneficiary and defaults points to 1 (F1)', () => {
    assert.deepEqual(validateNewFavour({ helperId: 'ben', description: '  Lent me   a pen ' }, ana, members), {
      helperId: 'ben',
      beneficiaryId: 'ana',
      description: 'Lent me a pen',
      points: 1,
    });
  });
  it('refuses a favour where you are the helper (F2)', () => {
    assert.throws(() => validateNewFavour({ helperId: 'ana', description: 'x' }, ana, members), /yourself/);
  });
  it('refuses unknown helpers, empty and long descriptions', () => {
    assert.throws(() => validateNewFavour({ helperId: 'zed', description: 'x' }, ana, members), RuleError);
    assert.throws(() => validateNewFavour({ helperId: 'ben', description: '   ' }, ana, members), RuleError);
    assert.throws(() => validateNewFavour({ helperId: 'ben', description: 'a'.repeat(141) }, ana, members), /140/);
    assert.throws(() => validateNewFavour(null, ana, members), RuleError);
  });
  it('keeps points to whole numbers from 1 to 10 (F8)', () => {
    for (const points of [0, 11, 2.5, -1, 'many']) {
      assert.throws(() => validateNewFavour({ helperId: 'ben', description: 'x', points }, ana, members), /1 to 10/);
    }
    assert.equal(validateNewFavour({ helperId: 'ben', description: 'x', points: 10 }, ana, members).points, 10);
  });
});

describe('standings', () => {
  const favours = [f('ben', 'ana', 3), f('ben', 'cy', 2), f('cy', 'ana', 4), f('ana', 'ben', 5, 'disputed')];
  const rows = standings(members, favours);
  it('computes earned, received and balance from active favours only (F3, F6)', () => {
    assert.deepEqual(
      rows.map((r) => [r.memberId, r.earned, r.received, r.balance]),
      [
        ['ana', 0, 7, -7],
        ['ben', 5, 0, 5],
        ['cy', 4, 2, 2],
      ],
    );
  });
  it('ranks the leaderboard by points earned, then name (F4)', () => {
    assert.deepEqual(leaderboard(rows).map((r) => r.memberId), ['ben', 'cy', 'ana']);
  });
  it('lists only debtors, most in debt first', () => {
    assert.deepEqual(debtors(rows).map((r) => r.memberId), ['ana']);
  });
});

describe('checkDispute (F6)', () => {
  it('lets only the helper dispute, once', () => {
    assert.doesNotThrow(() => checkDispute(f('ben', 'ana', 1), ben));
    assert.throws(() => checkDispute(f('ben', 'ana', 1), ana), /helper/);
    assert.throws(() => checkDispute(f('ben', 'ana', 1, 'disputed'), ben), /Already/);
    assert.throws(() => checkDispute(null, ben), /No such/);
  });
});

describe('cleanDisplayName (privacy)', () => {
  it('never keeps an email address', () => {
    assert.equal(cleanDisplayName('ana@example.com'), 'Member');
    assert.equal(cleanDisplayName(null), 'Member');
    assert.equal(cleanDisplayName('  Ana   Silva '), 'Ana Silva');
    assert.equal(cleanDisplayName('a'.repeat(80)).length, 60);
  });
});

describe('flags (D3)', () => {
  it('lists known flags, off unless stored on', () => {
    assert.deepEqual(mergeFlags(new Map([['debtors_view', true], ['unknown', true]])).map((x) => [x.key, x.enabled]), [
      ['debtors_view', true],
    ]);
    assert.equal(mergeFlags(new Map())[0].enabled, false);
  });
});

describe('seedData (D1)', () => {
  it('is deterministic: same seed, same data', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    assert.deepEqual(seedData(now), seedData(now));
    const { members: people, favours } = seedData(now);
    assert.equal(people.length, 8);
    assert.equal(favours.length, 40);
    for (const fav of favours) {
      assert.notEqual(fav.helper, fav.beneficiary);
      assert.ok(fav.points >= 1 && fav.points <= 10);
      const age = now.getTime() - Date.parse(fav.createdAt);
      assert.ok(age >= 0 && age <= 30 * 24 * 3600 * 1000);
    }
    assert.ok(people.every((p) => p.externalId.startsWith('seed:')));
  });
});

describe('MemoryLedger snapshot (Pages demo)', () => {
  it('restores exactly what it saved, through JSON', async () => {
    const a = new MemoryLedger();
    const { members, favours } = seedData(new Date('2026-12-01T12:00:00Z'));
    await a.replaceAll(members, favours);
    await a.setFlag('debtors_view', true);
    const b = new MemoryLedger();
    b.restore(JSON.parse(JSON.stringify(a.snapshot())));
    assert.deepEqual(await b.listMembers(), await a.listMembers());
    assert.deepEqual(await b.listFavours({}), await a.listFavours({}));
    assert.deepEqual(await b.flags(), await a.flags());
  });
});

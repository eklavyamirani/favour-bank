// D1: demo data. 8 made-up colleagues (no real names on screen) and 40
// favours spread over the 30 days before `now`. Deterministic: the same seed
// gives the same people, favours, points and order; only the dates move
// with `now`, so the data always looks recent.
import type { SeedFavour, SeedMember } from './ports.ts';

export const SEED = 20261202;

const PEOPLE = [
  'Basil Bramble',
  'Clem Cobble',
  'Dot Dumpling',
  'Fen Fiddlesticks',
  'Gus Gumdrop',
  'Hattie Hopscotch',
  'Ivy Inkwell',
  'Juno Jellybean',
];

const FAVOURS = [
  'Covered my on-call shift on a Friday',
  'Brought me coffee before standup',
  'Reviewed my 2,000-line pull request',
  'Explained the build system. Again.',
  'Lent me a phone charger',
  'Took notes in the very long meeting',
  'Fixed the flaky test I wrote',
  'Watered my desk plant all week',
  'Found me a free meeting room',
  'Walked me through Kubernetes',
  'Shared their umbrella in the rain',
  'Saved me the last croissant',
  'Proofread my slides',
  'Restarted the staging server at 2am',
  'Picked up my lunch order',
  'Pair-programmed through a nasty bug',
  'Translated a legal email for me',
  'Swapped desks so I could sit by the window',
  'Rescued my laptop from a coffee spill',
  'Gave the demo when I lost my voice',
];

/** mulberry32: a tiny seeded PRNG, enough for demo data. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedData(now = new Date(), seed = SEED): { members: SeedMember[]; favours: SeedFavour[] } {
  const random = rng(seed);
  const pick = <T>(list: ReadonlyArray<T>): T => list[Math.floor(random() * list.length)];
  const members = PEOPLE.map((name) => ({
    externalId: `seed:${name.split(' ')[0].toLowerCase()}`,
    displayName: name,
  }));
  const favours: SeedFavour[] = [];
  const day = 24 * 60 * 60 * 1000;
  for (let i = 0; i < 40; i++) {
    const helper = pick(members);
    let beneficiary = pick(members);
    while (beneficiary === helper) beneficiary = pick(members);
    // Mostly small favours, the odd big one.
    const points = random() < 0.8 ? 1 + Math.floor(random() * 3) : 4 + Math.floor(random() * 7);
    favours.push({
      helper: helper.externalId,
      beneficiary: beneficiary.externalId,
      description: pick(FAVOURS),
      points,
      status: i % 17 === 5 ? 'disputed' : 'active',
      createdAt: new Date(now.getTime() - random() * 30 * day).toISOString(),
    });
  }
  return { members, favours };
}

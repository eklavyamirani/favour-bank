// The public demo on GitHub Pages: no server, no sign-in. This module loads
// before public/app.js and answers its fetch('/api/...') calls in the tab,
// with the same API (api.ts), rules and in-memory ledger as the server. The
// ledger is saved to localStorage after every write, so it survives a
// reload and never leaves the browser.
//
// Identity: the visitor picks who they are from the members (a seeded
// colleague by default, so their history and Dispute have something to
// show). Everyone is the presenter, and demo mode is on, so the flags,
// deleting and "Reset to demo data" all work.
import { MemoryLedger, type LedgerSnapshot } from '../adapters/memory.ts';
import { HttpError, createApi } from '../api.ts';
import type { Identity } from '../core/types.ts';
import { seedData } from '../seed.ts';

const LEDGER_KEY = 'favour-bank-demo:ledger';
const WHO_KEY = 'favour-bank-demo:who';
const PRESENTER_GROUP = 'platform-admins';
const DEFAULT_WHO = { externalId: 'seed:basil', displayName: 'Basil Bramble' };

type Who = { externalId: string; displayName: string };

function load<T>(key: string): T | null {
  try {
    const text = localStorage.getItem(key);
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null; // storage blocked or corrupt: start fresh, in memory
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked (some private windows): the demo still works until reload.
  }
}

const ledger = new MemoryLedger();
const saved = load<LedgerSnapshot>(LEDGER_KEY);
const ready = (async () => {
  if (saved) {
    ledger.restore(saved);
  } else {
    const { members, favours } = seedData();
    await ledger.replaceAll(members, favours);
  }
})();

let who: Who = load<Who>(WHO_KEY) ?? DEFAULT_WHO;
const identity = (): Identity => ({ ...who, groups: [PRESENTER_GROUP] });

const api = createApi(ledger, { demoMode: true, presenterGroup: PRESENTER_GROUP });

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return realFetch(input, init);
  await ready;
  const method = (init?.method ?? 'GET').toUpperCase();
  const json = async () => {
    if (typeof init?.body !== 'string' || !init.body) return {};
    try {
      return JSON.parse(init.body) as unknown;
    } catch {
      throw new HttpError(400, 'Expected JSON.');
    }
  };
  let answer;
  try {
    answer = await api({ method, url: new URL(input, 'http://demo'), identity: identity(), json });
  } catch (error) {
    console.error(error);
    answer = { status: 500, body: { error: 'Something went wrong.' } };
  }
  if (method !== 'GET') {
    save(LEDGER_KEY, ledger.snapshot());
    void renderSwitcher();
  }
  const body = answer.body === undefined ? null : JSON.stringify(answer.body);
  return new Response(body, { status: answer.status, headers: { 'content-type': 'application/json' } });
};

// A banner under the header: what this is, and who you are.
const select = document.createElement('select');
select.setAttribute('aria-label', 'Use the demo as');
select.addEventListener('change', () => {
  const option = select.selectedOptions[0];
  save(WHO_KEY, { externalId: option.value, displayName: option.textContent });
  location.reload();
});

async function renderSwitcher(): Promise<void> {
  await ready;
  const members = await ledger.listMembers();
  // You may have removed yourself: you stay in the list until you switch.
  const options = members.some((m) => m.externalId === who.externalId) ? members : [who, ...members];
  select.replaceChildren(
    ...options.map((m) => Object.assign(document.createElement('option'), { value: m.externalId, textContent: m.displayName })),
  );
  select.value = who.externalId;
}

const banner = document.createElement('div');
banner.className = 'demo-banner';
const text = document.createElement('span');
text.textContent = 'Demo: everything runs in your browser and nothing is sent anywhere. You are';
banner.append(text, select);
document.querySelector('.tagline')?.after(banner);
void renderSwitcher();

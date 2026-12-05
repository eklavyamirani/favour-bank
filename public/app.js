// Favour Bank frontend: plain JavaScript, no build step. Everything a user
// typed is put on the page with textContent, never as HTML.

const $ = (id) => document.getElementById(id);
const state = { me: null, presenter: false, demoMode: false, members: [], view: 'leaders', board: null };

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (res.status === 401 && body.signIn) {
    // The app runs its own sign-in (GitHub): go there instead of showing an error.
    location.assign(body.signIn);
    throw new Error('Signing you in…');
  }
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

function showError(error) {
  const box = $('error');
  if (!error) {
    box.hidden = true;
    return;
  }
  box.textContent = error.message || String(error);
  box.hidden = false;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

const nameOf = (id) => state.members.find((m) => m.id === id)?.displayName ?? 'Someone';
const signed = (n) => (n > 0 ? `+${n}` : String(n));
const sign = (n) => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');
const when = (iso) =>
  new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

function renderHelpers() {
  const select = $('helper');
  const current = select.value;
  select.replaceChildren(el('option', { value: '', textContent: 'Choose a colleague' }));
  const others = state.members.filter((m) => m.id !== state.me.id);
  for (const m of others) select.append(el('option', { value: m.id, textContent: m.displayName }));
  select.value = others.some((m) => m.id === current) ? current : '';
  $('helper-hint').hidden = others.length > 3;
}

function renderBoard() {
  const board = state.board;
  if (!board) return;
  const hasDebtors = Array.isArray(board.debtors);
  $('board-tabs').hidden = !hasDebtors;
  if (!hasDebtors) state.view = 'leaders';
  for (const b of $('board-tabs').querySelectorAll('button')) {
    b.setAttribute('aria-selected', String(b.dataset.view === state.view));
  }
  const rows = state.view === 'debtors' ? board.debtors : board.leaders.filter((r) => r.earned > 0);
  const list = $('board');
  list.replaceChildren(
    ...rows.map((r) => {
      const value = state.view === 'debtors' ? r.balance : r.earned;
      return el(
        'li',
        { className: r.memberId === state.me.id ? 'you' : '' },
        el('span', { textContent: r.displayName }),
        el('span', {
          className: `pts ${state.view === 'debtors' ? 'neg' : ''}`,
          textContent: `${value} pts`,
        }),
      );
    }),
  );
  $('board-empty').hidden = rows.length > 0;
  $('board-empty').textContent =
    state.view === 'debtors' ? 'Nobody owes anything. Suspicious.' : 'No favours yet. Log the first one.';

  const mine = board.leaders.find((r) => r.memberId === state.me.id);
  const balance = mine ? mine.balance : 0;
  const chip = $('me-balance');
  chip.textContent = `${signed(balance)} pts`;
  chip.className = `balance ${sign(balance)}`;
}

function renderHistory(favours) {
  const list = $('history');
  list.replaceChildren(
    ...favours.map((f) => {
      const gave = f.helperId === state.me.id;
      const side = el('div', { className: 'side' });
      side.append(el('span', { className: `pts ${gave ? 'pos' : 'neg'}`, textContent: `${gave ? '+' : '-'}${f.points}` }));
      if (f.status === 'disputed') {
        side.append(el('span', { className: 'tag', textContent: 'disputed' }));
      } else if (gave) {
        const button = el('button', { type: 'button', className: 'link', textContent: 'Dispute' });
        button.addEventListener('click', () => dispute(f));
        side.append(button);
      }
      return el(
        'li',
        { className: f.status === 'disputed' ? 'disputed' : '' },
        el('span', { className: 'what', textContent: f.description }),
        side,
        el('span', {
          className: 'meta',
          textContent: gave ? `You helped ${nameOf(f.beneficiaryId)} · ${when(f.createdAt)}` : `${nameOf(f.helperId)} helped you · ${when(f.createdAt)}`,
        }),
      );
    }),
  );
  $('history-empty').hidden = favours.length > 0;
}

async function renderPresenter() {
  $('presenter').hidden = !state.presenter;
  if (!state.presenter) return;
  const flags = await api('/api/flags');
  $('flags').replaceChildren(
    ...flags.map((f) => {
      const box = el('input', { type: 'checkbox', checked: f.enabled, id: `flag-${f.key}` });
      box.addEventListener('change', async () => {
        box.disabled = true;
        try {
          await api(`/api/flags/${f.key}`, { method: 'PUT', body: JSON.stringify({ enabled: box.checked }) });
          showError(null);
          await refresh();
        } catch (error) {
          box.checked = !box.checked;
          showError(error);
        } finally {
          box.disabled = false;
        }
      });
      return el('label', { className: 'flag' }, box, el('span', { textContent: f.description }));
    }),
  );
  $('reset-box').hidden = !state.demoMode;
}

function deleteButton(label, onClick) {
  const button = el('button', { type: 'button', className: 'link danger', textContent: label });
  button.addEventListener('click', onClick);
  return el('div', { className: 'side' }, button);
}

// Presenter only: every favour and member, each with a delete button.
function renderManage(favours) {
  $('all-favours').replaceChildren(
    ...favours.map((f) =>
      el(
        'li',
        { className: f.status === 'disputed' ? 'disputed' : '' },
        el('span', { className: 'what', textContent: f.description }),
        deleteButton('Delete', () =>
          remove(`/api/favours/${f.id}`, `Delete "${f.description}" (${nameOf(f.helperId)} helped ${nameOf(f.beneficiaryId)})? This can't be undone.`),
        ),
        el('span', {
          className: 'meta',
          textContent: `${nameOf(f.helperId)} helped ${nameOf(f.beneficiaryId)} · ${f.points} pts · ${when(f.createdAt)}${f.status === 'disputed' ? ' · disputed' : ''}`,
        }),
      ),
    ),
  );
  $('all-favours-empty').hidden = favours.length > 0;
  $('all-members').replaceChildren(
    ...state.members.map((m) => {
      const you = m.id === state.me.id;
      return el(
        'li',
        {},
        el('span', { className: 'what', textContent: you ? `${m.displayName} (you)` : m.displayName }),
        deleteButton('Remove', () =>
          remove(
            `/api/members/${m.id}`,
            `Remove ${m.displayName} and every favour they gave or received? This can't be undone.` +
              (you ? ' You are added back, with no history, straight away.' : ''),
            you,
          ),
        ),
      );
    }),
  );
}

async function remove(path, question, self = false) {
  if (!confirm(question)) return;
  try {
    await api(path, { method: 'DELETE' });
    showError(null);
    // Removing yourself: the next request adds you back under a new id.
    await (self ? load() : refresh());
  } catch (error) {
    showError(error);
  }
}

async function refresh() {
  const [members, board, history, all] = await Promise.all([
    api('/api/members'),
    api('/api/leaderboard'),
    api(`/api/favours?member=${encodeURIComponent(state.me.id)}`),
    state.presenter ? api('/api/favours') : null,
  ]);
  state.members = members;
  state.board = board;
  renderHelpers();
  renderBoard();
  renderHistory(history);
  if (all) renderManage(all);
}

async function dispute(favour) {
  if (!confirm(`Dispute "${favour.description}"? It will stop counting for everyone.`)) return;
  try {
    await api(`/api/favours/${favour.id}/dispute`, { method: 'POST' });
    showError(null);
    await refresh();
  } catch (error) {
    showError(error);
  }
}

async function load() {
  const me = await api('/api/me');
  state.me = me.member;
  state.presenter = me.presenter;
  state.demoMode = me.demoMode;
  $('me-name').textContent = me.member.displayName;
  $('me').hidden = false;
  $('sign-out').hidden = !me.signOutUrl;
  $('sign-out').onclick = async () => {
    await fetch(me.signOutUrl, { method: 'POST', credentials: 'same-origin' });
    location.assign('/signed-out.html');
  };
  await refresh();
  await renderPresenter();
}

async function start() {
  try {
    await load();
  } catch (error) {
    showError(error);
    return;
  }

  $('points').addEventListener('input', (e) => {
    $('points-out').value = e.target.value;
  });

  $('log-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = $('log-submit');
    submit.disabled = true;
    try {
      await api('/api/favours', {
        method: 'POST',
        body: JSON.stringify({
          helperId: $('helper').value,
          description: $('description').value,
          points: Number($('points').value),
        }),
      });
      $('description').value = '';
      $('points').value = '1';
      $('points-out').value = '1';
      showError(null);
      await refresh();
    } catch (error) {
      showError(error);
    } finally {
      submit.disabled = false;
    }
  });

  $('board-tabs').addEventListener('click', (e) => {
    const view = e.target.closest('button')?.dataset.view;
    if (!view) return;
    state.view = view;
    renderBoard();
  });

  $('reset').addEventListener('click', async () => {
    if (!confirm('Wipe everything and load the demo data?')) return;
    try {
      await api('/api/demo/reset', { method: 'POST' });
      showError(null);
      await load();
    } catch (error) {
      showError(error);
    }
  });

  // Live enough for a shared ledger: refresh while the page is visible.
  setInterval(() => {
    if (document.visibilityState === 'visible') refresh().catch(showError);
  }, 15000);
}

start();

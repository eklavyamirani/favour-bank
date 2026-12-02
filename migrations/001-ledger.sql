-- The ledger (PRD, Data model). Balances and the leaderboard are queries over
-- favours, never tables. The checks repeat the domain rules (src/core/rules.ts)
-- so a bug in one host's adapter can't store a favour the rules forbid.
create table members (
  id uuid primary key default gen_random_uuid(),
  external_id text not null unique check (char_length(external_id) between 1 and 200),
  display_name text not null check (char_length(display_name) between 1 and 60),
  created_at timestamptz not null default now()
);

create table favours (
  id uuid primary key default gen_random_uuid(),
  helper_id uuid not null references members (id) on delete cascade,
  beneficiary_id uuid not null references members (id) on delete cascade,
  description text not null check (char_length(description) between 1 and 140),
  points integer not null default 1 check (points between 1 and 10),
  status text not null default 'active' check (status in ('active', 'disputed')),
  created_at timestamptz not null default now(),
  check (helper_id <> beneficiary_id)
);

create index favours_helper on favours (helper_id, created_at desc);
create index favours_beneficiary on favours (beneficiary_id, created_at desc);
create index favours_created on favours (created_at desc);

create table feature_flags (
  key text primary key,
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

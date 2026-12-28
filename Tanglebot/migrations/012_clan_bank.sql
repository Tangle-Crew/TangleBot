-- Temporary events that buy-ins, prizes and costs are tagged to.
create table event_pots (
  id            bigint generated always as identity primary key,
  name          text not null check (length(btrim(name)) between 1 and 100),
  status        text not null default 'open' check (status in ('open', 'closed')),
  reason        text not null check (length(btrim(reason)) between 1 and 200),
  close_reason  text check (close_reason is null or length(btrim(close_reason)) between 1 and 200),
  by_discord_id text not null,
  closed_by     text,
  created_at    timestamptz not null default now(),
  closed_at     timestamptz,
  check ((status = 'open') = (closed_at is null))
);
create unique index event_pots_open_name_idx on event_pots (lower(btrim(name))) where status = 'open';

-- The clan bank ledger: every GP movement in (positive) or out (negative). Append-only, except
-- checkbook_message_id, which is set once the entry is posted.
create table clan_transactions (
  id                   bigint generated always as identity primary key,
  kind                 text not null check (kind in
                         ('donation', 'buy_in', 'income', 'payout', 'expense', 'adjustment', 'void')),
  amount_gp            bigint not null check (amount_gp <> 0 and abs(amount_gp) <= 10000000000000),
  member_id            text references members(discord_id),
  pot_id               bigint references event_pots(id),
  wom_competition_id   integer,               -- no FK: WOM's competition ID
  paid_to              text check (paid_to is null or length(btrim(paid_to)) between 1 and 100),
  reason               text not null check (length(btrim(reason)) between 1 and 200),
  donation_log_id      bigint unique references donation_log(id),
  voids_id             bigint unique references clan_transactions(id),
  by_discord_id        text not null,
  occurred_at          timestamptz not null default now(),
  recorded_at          timestamptz not null default now(),
  checkbook_message_id text,
  check (kind <> 'void' or voids_id is not null),
  check (kind = 'void' or voids_id is null),
  check (kind not in ('donation', 'buy_in', 'payout') or member_id is not null),
  check (kind <> 'donation' or donation_log_id is not null),
  check (kind <> 'buy_in' or pot_id is not null),
  check (kind <> 'adjustment' or (member_id is null and pot_id is null)),
  check (kind not in ('donation', 'buy_in', 'income') or amount_gp > 0),
  check (kind not in ('payout', 'expense') or amount_gp < 0)
);
create index clan_transactions_occurred_idx on clan_transactions (occurred_at);
create index clan_transactions_member_idx on clan_transactions (member_id, occurred_at);
create index clan_transactions_pot_idx on clan_transactions (pot_id);

-- Proof images, stored as bytes so they outlive Discord links.
create table transaction_proofs (
  id             bigint generated always as identity primary key,
  transaction_id bigint not null references clan_transactions(id),
  filename       text not null,
  content_type   text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  size_bytes     integer not null check (size_bytes between 1 and 8388608),
  sha256         text not null,
  data           bytea not null,
  reason         text not null check (length(btrim(reason)) between 1 and 200),
  by_discord_id  text not null,
  created_at     timestamptz not null default now(),
  check (size_bytes = length(data)),
  unique (transaction_id, sha256)
);

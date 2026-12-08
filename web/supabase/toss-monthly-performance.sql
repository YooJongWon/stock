-- Run once in the Supabase SQL Editor to store private Toss account snapshots.
create table if not exists public.private_toss_monthly_performance (
  month_start date primary key check (extract(day from month_start) = 1),
  currency text not null default 'USD' check (currency = 'USD'),
  opening_value numeric(20, 4) not null check (opening_value >= 0),
  latest_value numeric(20, 4) not null check (latest_value >= 0),
  opening_checked_at timestamptz not null,
  latest_checked_at timestamptz not null
);

alter table public.private_toss_monthly_performance enable row level security;
revoke all on table public.private_toss_monthly_performance from anon, authenticated;
grant select, insert, update on table public.private_toss_monthly_performance to service_role;

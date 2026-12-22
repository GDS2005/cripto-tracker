create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  symbol text not null check (symbol = upper(trim(symbol)) and length(symbol) between 2 and 20),
  qty numeric not null check (qty > 0),
  buy numeric check (buy is null or buy >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  symbol text not null check (symbol = upper(trim(symbol)) and length(symbol) between 2 and 20),
  type text not null check (type in ('price', 'change24h', 'position')),
  dir text not null check (dir in ('below', 'above')),
  value numeric not null check (value > 0),
  cooldown_minutes integer not null default 60 check (cooldown_minutes >= 1),
  last_fired_at timestamptz,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  dollar_type text not null default 'blue' check (dollar_type in ('blue', 'bolsa', 'cripto')),
  updated_at timestamptz not null default now()
);

create index if not exists purchases_user_id_idx on public.purchases (user_id);
create index if not exists alerts_user_id_idx on public.alerts (user_id);

alter table public.purchases enable row level security;
alter table public.alerts enable row level security;
alter table public.user_settings enable row level security;

drop policy if exists "Users manage their purchases" on public.purchases;
create policy "Users manage their purchases"
  on public.purchases for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage their alerts" on public.alerts;
create policy "Users manage their alerts"
  on public.alerts for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage their settings" on public.user_settings;
create policy "Users manage their settings"
  on public.user_settings for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant usage on schema public to authenticated;
grant select, insert, update, delete
  on table public.purchases, public.alerts, public.user_settings
  to authenticated;

create or replace function public.replace_portfolio(p_purchases jsonb, p_alerts jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if jsonb_typeof(p_purchases) is distinct from 'array'
    or jsonb_typeof(p_alerts) is distinct from 'array' then
    raise exception 'Purchases and alerts must be JSON arrays';
  end if;

  delete from public.purchases where user_id = auth.uid();
  delete from public.alerts where user_id = auth.uid();

  insert into public.purchases (user_id, symbol, qty, buy)
  select
    auth.uid(),
    upper(trim(item ->> 'symbol')),
    (item ->> 'qty')::numeric,
    nullif(item ->> 'buy', '')::numeric
  from jsonb_array_elements(p_purchases) as item;

  insert into public.alerts (
    user_id, symbol, type, dir, value, cooldown_minutes, last_fired_at, done
  )
  select
    auth.uid(),
    upper(trim(item ->> 'symbol')),
    coalesce(item ->> 'type', 'price'),
    item ->> 'dir',
    coalesce((item ->> 'value')::numeric, (item ->> 'price')::numeric),
    coalesce(nullif(item ->> 'cooldownMinutes', '')::integer, 60),
    case
      when jsonb_typeof(item -> 'lastFiredAt') = 'number'
        then to_timestamp((item ->> 'lastFiredAt')::double precision / 1000)
      when jsonb_typeof(item -> 'lastFiredAt') = 'string'
        then (item ->> 'lastFiredAt')::timestamptz
      else null
    end,
    coalesce((item ->> 'done')::boolean, false)
  from jsonb_array_elements(p_alerts) as item;
end;
$$;

revoke all on function public.replace_portfolio(jsonb, jsonb) from public;
grant execute on function public.replace_portfolio(jsonb, jsonb) to authenticated;

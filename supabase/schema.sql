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
  browser_last_fired_at timestamptz,
  done boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.alerts
  add column if not exists browser_last_fired_at timestamptz;

create table if not exists public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  dollar_type text not null default 'blue' check (dollar_type in ('blue', 'bolsa', 'cripto')),
  updated_at timestamptz not null default now()
);

create table if not exists public.alert_notifications (
  id uuid primary key default gen_random_uuid(),
  alert_id uuid not null references public.alerts (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  triggered_at timestamptz not null,
  message text not null,
  email_status text not null default 'pending'
    check (email_status in ('pending', 'sending', 'sent')),
  email_claimed_at timestamptz,
  email_error text,
  discord_status text not null default 'pending'
    check (discord_status in ('pending', 'sending', 'sent')),
  discord_claimed_at timestamptz,
  discord_error text,
  created_at timestamptz not null default now(),
  unique (alert_id, triggered_at)
);

create index if not exists purchases_user_id_idx on public.purchases (user_id);
create index if not exists alerts_user_id_idx on public.alerts (user_id);
create index if not exists alert_notifications_pending_idx
  on public.alert_notifications (created_at)
  where email_status != 'sent' or discord_status != 'sent';

alter table public.purchases enable row level security;
alter table public.alerts enable row level security;
alter table public.user_settings enable row level security;
alter table public.alert_notifications enable row level security;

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
grant usage on schema public to service_role;
grant update on table public.alerts to service_role;
revoke all on table public.alert_notifications from public, anon, authenticated;
grant select, insert, update, delete on table public.alert_notifications to service_role;

create or replace function public.enqueue_alert_notification(
  p_alert_id uuid,
  p_message text,
  p_triggered_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_notification_id uuid;
begin
  update public.alerts
  set last_fired_at = p_triggered_at
  where id = p_alert_id
    and done = false
    and (
      last_fired_at is null
      or last_fired_at <= p_triggered_at - make_interval(mins => cooldown_minutes)
    )
  returning user_id into v_user_id;

  if not found then
    return null;
  end if;

  insert into public.alert_notifications (alert_id, user_id, triggered_at, message)
  values (p_alert_id, v_user_id, p_triggered_at, p_message)
  on conflict (alert_id, triggered_at) do nothing
  returning id into v_notification_id;

  return v_notification_id;
end;
$$;

revoke all on function public.enqueue_alert_notification(uuid, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.enqueue_alert_notification(uuid, text, timestamptz)
  to service_role;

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

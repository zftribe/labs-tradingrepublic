begin;

create table public.discord_links (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null unique references public.profiles(id) on delete cascade,
  discord_id text not null unique check (discord_id ~ '^[0-9]{17,20}$')
);

-- A reader has no link and can never acquire one through a session update.
create table public.discord_sessions (
  digest text primary key,
  link_id uuid references public.discord_links(id) on delete cascade,
  expires_at timestamptz not null
);
-- Keep the link but end all team sessions in the role-change transaction.
create function public.revoke_discord_on_role_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.discord_sessions s using public.discord_links l
    where s.link_id = l.id and l.profile_id = new.id;
  return new;
end;
$$;
revoke all on function public.revoke_discord_on_role_change() from public;
create trigger discord_role_change after update of role on public.profiles
  for each row when (old.role is distinct from new.role)
  execute function public.revoke_discord_on_role_change();

create index discord_expiry on public.discord_sessions(expires_at);
create index discord_link_sessions on public.discord_sessions(link_id);

create table public.discord_limits (
  bucket text primary key,
  hits integer not null default 1,
  expires_at timestamptz not null
);
create index discord_limit_expiry on public.discord_limits(expires_at);

alter table public.discord_links enable row level security;
alter table public.discord_sessions enable row level security;
alter table public.discord_limits enable row level security;
revoke all on public.discord_links, public.discord_sessions, public.discord_limits
  from public, anon, authenticated;
grant select, insert, delete on public.discord_links, public.discord_sessions to service_role;
grant select, insert, update, delete on public.discord_limits to service_role;

-- Single atomic counter across workers. A limit of one consumes a nonce or code.
create function public.discord_take(p_bucket text, p_limit integer)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare n integer;
begin
  delete from public.discord_limits where expires_at <= now();
  delete from public.discord_sessions where expires_at <= now();
  insert into public.discord_limits as l (bucket, expires_at)
    values (p_bucket, now() + interval '15 minutes')
    on conflict (bucket) do update set hits = l.hits + 1
    returning hits into n;
  return n <= p_limit;
end;
$$;
revoke all on function public.discord_take(text, integer) from public, anon, authenticated;
grant execute on function public.discord_take(text, integer) to service_role;
commit;

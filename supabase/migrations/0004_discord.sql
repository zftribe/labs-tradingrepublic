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

create table public.discord_post_confirmations (
  digest text references public.discord_sessions(digest) on delete cascade,
  post_id uuid not null,
  expires_at timestamptz not null,
  primary key (digest, post_id)
);
alter table public.discord_post_confirmations enable row level security;
revoke all on public.discord_post_confirmations from public, anon, authenticated;
grant select, insert, update on public.discord_post_confirmations to service_role;

create function public.discord_verified_at() returns timestamptz
language sql stable security invoker set search_path = '' as 'select now()';
revoke all on function public.discord_verified_at() from public, anon, authenticated;
grant execute on function public.discord_verified_at() to service_role;

-- Only the server may report a successful password check. Never slide an
-- active window, even if two confirmations arrive together.
create function public.discord_post_confirmed(p_digest text, p_post uuid, p_verified_at timestamptz)
returns boolean language plpgsql security invoker set search_path = '' as $fn$
begin
  if not exists (select from public.discord_sessions
    where digest = p_digest and link_id is not null and now() < expires_at) then
    return false;
  end if;
  if p_verified_at is not null then
    insert into public.discord_post_confirmations as c (digest, post_id, expires_at)
      values (p_digest, p_post, least(now(), p_verified_at) + interval '15 minutes')
      on conflict (digest, post_id) do update set expires_at = excluded.expires_at
      where c.expires_at <= now();
  end if;
  return exists (select from public.discord_post_confirmations
    where digest = p_digest and post_id = p_post and now() < expires_at);
end;
$fn$;
revoke all on function public.discord_post_confirmed(text, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.discord_post_confirmed(text, uuid, timestamptz) to service_role;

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

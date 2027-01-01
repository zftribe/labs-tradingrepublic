begin;

-- Only aggregates survive. Buckets are independent of posts so deleting a
-- post cannot subtract its traffic from the historical site rollup.
create schema labs_stats;
revoke all on schema labs_stats from public, anon, authenticated, service_role;
create table labs_stats.daily (
  day date not null,
  bucket text not null,
  views bigint not null default 0,
  visitors bigint not null default 0,
  -- A visitor whose view began yesterday may have no view today.
  carried bigint not null default 0 check (carried between 0 and visitors and (not imported or carried = 0)),
  finished bigint not null default 0,
  imported boolean not null default false,
  sources jsonb not null default '{}',
  countries jsonb not null default '{}',
  devices jsonb not null default '{}',
  primary key (bucket, day),
  check (visitors between 0 and views + carried and finished between 0 and views)
);

-- Claim the single import only after storing at least one row.
create table labs_stats.import_run (once boolean primary key check (once));
alter table labs_stats.import_run enable row level security;

create table labs_stats.salts (
  day date primary key,
  salt uuid not null default gen_random_uuid()
);
create table labs_stats.seen (
  day date references labs_stats.salts on delete cascade,
  bucket text,
  code bytea,
  minute timestamptz not null default date_trunc('minute', now()),
  hits int not null default 1,
  primary key (day, bucket, code)
);
create table labs_stats.receipts (
  id uuid primary key,
  day date not null references labs_stats.salts on delete cascade,
  finished boolean not null default false,
  created_at timestamptz not null default now(),
  post_id uuid not null,
  author_id uuid not null,
  code bytea not null
);
create index on labs_stats.receipts(created_at);
create index on labs_stats.receipts(post_id, code, created_at);

alter table labs_stats.daily enable row level security;
alter table labs_stats.salts enable row level security;
alter table labs_stats.seen enable row level security;
alter table labs_stats.receipts enable row level security;
revoke all on all tables in schema labs_stats from public, anon, authenticated, service_role;

create function public.stats_cleanup() returns void
language plpgsql security definer set search_path = '' as $$
begin
  delete from labs_stats.receipts where created_at <= now() - interval '2 hours';
  -- Allow an article opened just before midnight to finish the next day.
  delete from labs_stats.salts
    where day < ((now() at time zone 'Asia/Manila') - interval '2 hours')::date;
end;
$$;
revoke all on function public.stats_cleanup() from public, anon, authenticated;
grant execute on function public.stats_cleanup() to service_role;

-- Supabase schedules cleanup even if traffic stops. Embedded Postgres has
-- no background worker and exercises the same cleanup function directly.
do $$
begin
  if exists (select from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('labs-stats-expiry', '5 * * * *', 'select public.stats_cleanup()');
  elsif exists (select from pg_roles where rolname = 'supabase_admin') then
    raise exception 'Labs stats requires pg_cron';
  end if;
end;
$$;

create function labs_stats.bump(counts jsonb, k text) returns jsonb
language sql immutable strict set search_path = '' as $$
  select counts || jsonb_build_object(k, coalesce((counts->>k)::bigint, 0) + 1)
$$;

create function public.stats_write(p_event jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Manila')::date;
  kind text := p_event->>'kind';
  slug_value text := p_event->>'slug';
  visitor text := p_event->>'visitor';
  src text := p_event->>'source';
  country text := p_event->>'country';
  device text := p_event->>'device';
  pid uuid;
  aid uuid;
  ticket uuid := gen_random_uuid();
  receipt labs_stats.receipts%rowtype;
  digest bytea;
  scope_key text;
  scopes text[];
  first_hit int;
  item jsonb;
  cutoff date;
  skipped text[] := array[]::text[];
begin
  if kind = 'import' then
    -- Serialize even disjoint imports, and exclude simultaneous native writes.
    lock table labs_stats.daily in share row exclusive mode;
    if exists (select from labs_stats.import_run) then
      raise exception 'Stats already imported';
    end if;
    select least(today, min(day)) into cutoff from labs_stats.daily;
    if jsonb_typeof(p_event->'days') is distinct from 'array'
       or jsonb_array_length(p_event->'days') = 0 then
      raise exception 'Expected daily totals';
    end if;
    for item in select value from jsonb_array_elements(p_event->'days') loop
      if (item->>'day' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          and (item->>'day')::date >= date '2020-01-01'
          and (item->>'day')::date < cutoff
          and jsonb_typeof(item->'views') = 'number'
          and item->>'views' ~ '^[0-9]+$'
          and jsonb_typeof(item->'visitors') = 'number'
          and item->>'visitors' ~ '^[0-9]+$'
          and (item->>'visitors')::int <= (item->>'views')::int) is not true then
        raise exception 'Invalid imported day';
      end if;
      scope_key := 'site';
      if item ? 'slug' then
        if (jsonb_typeof(item->'slug') = 'string' and item->>'slug' ~ '^[a-zA-Z0-9_-]+$') is not true then
          raise exception 'Invalid imported slug';
        end if;
        select id, author_id into pid, aid from public.posts where slug = item->>'slug' for share;
        if not found then
          skipped := array_append(skipped, item->>'slug');
          continue;
        end if;
        scope_key := 'post:'||pid;
        -- Visitors across posts cannot be deduplicated from these totals.
        insert into labs_stats.daily as d(day,bucket,views,imported)
          values ((item->>'day')::date,'author:'||aid,(item->>'views')::int,true)
          on conflict (bucket,day) do update set views = d.views + excluded.views;
      end if;
      insert into labs_stats.daily(day,bucket,views,visitors,imported)
        values ((item->>'day')::date,scope_key,(item->>'views')::int,
                (item->>'visitors')::int,true);
    end loop;
    if cardinality(skipped) = jsonb_array_length(p_event->'days') then
      raise exception 'No matching rows to import';
    end if;
    insert into labs_stats.import_run values (true);
    if cardinality(skipped) > 0 then
      return 'imported:' || (select count(distinct slug) from unnest(skipped) slug);
    end if;
    return 'imported';
  end if;

  if visitor is null or visitor !~ '^[a-f0-9]{64}$' then return null; end if;
  if kind = 'end' then
    -- Consume atomically, bound to the original visitor and Manila date.
    update labs_stats.receipts r set finished = true from labs_stats.salts s
      where not r.finished and r.id = (p_event->>'id')::uuid and s.day = r.day
        and r.code = sha256(convert_to(s.salt::text || visitor, 'UTF8'))
        and r.created_at between now() - interval '2 hours' and now() - interval '5 seconds'
        and exists (select from public.posts p where p.id = r.post_id and p.status = 'published'
          and coalesce(to_jsonb(p)->>'access','public') =
            case when p_event->'members' = 'true'::jsonb then 'members' else 'public' end)
      returning r.* into receipt;
    if not found then return null; end if;
    foreach scope_key in array array['site','author:'||receipt.author_id,'post:'||receipt.post_id] loop
      update labs_stats.daily set finished = finished + 1
        where day = receipt.day and bucket = scope_key;
    end loop;
    return 'counted';
  end if;

  if (kind in ('post','tag','author','home','search')
      and src in ('discord','facebook','youtube','x','threads','search','other','hidden')
      and (country = 'unknown' or country ~ '^[A-Z]{2}$')
      and device in ('computer','phone')) is not true then return null; end if;

  if kind = 'post' then
    -- 0006 adds access. Before it (and after undo) every post is public.
    -- Match the server-verified route while locking the same published row.
    select id, author_id into pid, aid from public.posts p
      where slug = slug_value and status = 'published'
        and coalesce(to_jsonb(p)->>'access','public') =
          case when p_event->'members' = 'true'::jsonb then 'members' else 'public' end
      for share;
    if not found then return null; end if;
    scopes := array['site','author:'||aid,'post:'||pid];
  else
    if kind = 'tag' and not exists (select from public.tags where slug = slug_value)
       or kind = 'author' and not exists (select from public.profiles where id::text = slug_value)
       or kind in ('home','search') and slug_value is distinct from '' then return null; end if;
    scopes := array['site','page:'||kind];
  end if;

  perform public.stats_cleanup();
  insert into labs_stats.salts(day) values (today) on conflict do nothing;
  select sha256(convert_to(salt::text || visitor, 'UTF8')) into digest
    from labs_stats.salts where day = today;

  if pid is not null then
    -- Serialize this visitor/post pair, including across Manila midnight.
    -- Only the daily salted code is stored. A reload never extends the window.
    perform pg_advisory_xact_lock(hashtextextended(pid::text || visitor, 0));
    select r.* into receipt from labs_stats.salts s
      join labs_stats.receipts r on r.day = s.day
        and r.code = sha256(convert_to(s.salt::text || visitor, 'UTF8'))
      where r.post_id = pid and r.created_at > now() - interval '30 minutes'
      order by r.created_at desc limit 1;
    if found then
      if receipt.day <> today then
        foreach scope_key in array scopes loop
          -- A carried visitor has not consumed a view in this minute.
          insert into labs_stats.seen(day,bucket,code,hits) values (today,scope_key,digest,0)
            on conflict do nothing;
          if found then
            insert into labs_stats.daily as d(day,bucket,visitors,carried)
              values (today,scope_key,1,1)
              on conflict (bucket,day) do update set
                visitors = d.visitors + 1, carried = d.carried + 1;
          end if;
        end loop;
      end if;
      return case when not receipt.finished then receipt.id::text end;
    end if;
  end if;

  foreach scope_key in array scopes loop
    insert into labs_stats.seen(day,bucket,code) values (today,scope_key,digest)
      on conflict do nothing;
    get diagnostics first_hit = row_count;
    if scope_key = 'site' and first_hit = 0 then
      update labs_stats.seen set
        hits = case when minute = date_trunc('minute', now()) then hits + 1 else 1 end,
        minute = date_trunc('minute', now())
      where day = today and bucket = 'site' and code = digest
        and (minute <> date_trunc('minute', now()) or hits < 30);
      if not found then return null; end if;
    end if;
    insert into labs_stats.daily as d(day,bucket,views,visitors,sources,countries,devices)
      values (today,scope_key,1,first_hit,jsonb_build_object(src,1),
              jsonb_build_object(country,1),jsonb_build_object(device,1))
      on conflict (bucket,day) do update set
        views = d.views + 1, visitors = d.visitors + first_hit,
        sources = labs_stats.bump(d.sources,src),
        countries = labs_stats.bump(d.countries,country),
        devices = labs_stats.bump(d.devices,device);
  end loop;
  if pid is not null then
    insert into labs_stats.receipts(id,day,post_id,author_id,code)
      values (ticket,today,pid,aid,digest);
  end if;
  return ticket::text;
end;
$$;
revoke all on function public.stats_write(jsonb) from public, anon, authenticated;
grant execute on function public.stats_write(jsonb) to service_role;


create function public.stats_report(p_caller uuid, p_range text, p_scope text, p_post uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'Asia/Manila')::date;
  is_admin boolean;
  scope_key text;
  started date;
  first_day date;
  prior_day date;
  comparable boolean;
  result jsonb;
  rows_json jsonb;
  published int;
  previous_published int;
begin
  select role = 'admin' into is_admin from public.profiles where id = p_caller;
  if is_admin is null or (p_scope = 'site' and not is_admin) then
    raise insufficient_privilege;
  end if;
  if (p_range in ('30','60','all') and p_scope in ('site','mine','post')) is not true then
    raise invalid_parameter_value;
  end if;
  if p_scope = 'post' then
    if not exists (select from public.posts where id = p_post and (is_admin or author_id = p_caller))
      then return null; end if;
    scope_key := 'post:'||p_post;
  elsif p_scope = 'mine' then
    scope_key := 'author:'||p_caller;
  else
    scope_key := 'site';
  end if;

  select min(day) into started from labs_stats.daily where bucket = 'site' and not imported;
  if p_range = 'all' then
    select least(min(day),started,today) into first_day from labs_stats.daily where bucket = scope_key;
    prior_day := first_day;
    comparable := false;
  else
    first_day := today - p_range::int + 1;
    prior_day := first_day - p_range::int;
    comparable := started <= prior_day;
  end if;

  with history as (
    select * from labs_stats.daily where bucket = scope_key and day between prior_day and today
  ), current_days as (
    select * from history where day >= first_day
  ), breakdown as (
    select dim, kv.key, sum(kv.value::bigint) as n
    from current_days c
    cross join lateral (values ('sources',c.sources),('countries',c.countries),('devices',c.devices)) x(dim,counts)
    cross join lateral jsonb_each_text(x.counts) kv
    group by dim, kv.key
  ), shares as (
    select dim,jsonb_agg(jsonb_build_object('key',key,'views',n) order by n desc,key) parts
    from breakdown group by dim
  )
  select jsonb_build_object(
    'countingSince',started,
    -- Only post views can finish. Keep historical buckets even after deletion.
    'nativePostViews',case when p_scope = 'site' then (
      select coalesce(sum(views),0) from labs_stats.daily
      where bucket like 'post:%' and not imported and day between first_day and today
    ) end,
    'firstPostImport',(select min(day) from labs_stats.daily where imported and
      (case when p_scope = 'site' then bucket like 'post:%' else bucket = scope_key end)),
    -- Native writes update both scopes atomically. Compare imported dates too.
    'postsComparable',p_scope = 'site' and not exists (
      select day from labs_stats.daily
      where imported and day between first_day and today and (bucket = 'site' or bucket like 'post:%')
      group by day having not bool_or(bucket = 'site') or not bool_or(bucket like 'post:%')
    ),
    'days',(select jsonb_agg(jsonb_build_object('day',first_day+i,'views',coalesce(c.views,0),
                    'imported',coalesce(c.imported,false)) order by i)
            from generate_series(0,today-first_day) i left join current_days c on c.day = first_day+i),
    'totals',(select jsonb_build_object('views',coalesce(sum(views),0),
              'visitors',coalesce(sum(visitors),0),'readEnd',sum(finished) filter (where not imported))
              from current_days),
    'previous',case when comparable then
      (select jsonb_build_object('views',coalesce(sum(views),0),'visitors',coalesce(sum(visitors),0),
                                 'readEnd',sum(finished)) from history where day < first_day) end,
    'sources',coalesce((select parts from shares where dim='sources'),'[]'),
    'countries',coalesce((select parts from shares where dim='countries'),'[]'),
    'devices',coalesce((select parts from shares where dim='devices'),'[]')
  ) into result;

  with visible as (
    select p.*,coalesce(to_jsonb(p)->>'access','public') as audience,a.display_name,(p.published_at at time zone 'Asia/Manila')::date as pub_day
    from public.posts p left join public.profiles a on a.id = p.author_id
    where (p_scope = 'site' or p.author_id = p_caller or (p_scope = 'post' and is_admin))
      and (p_scope <> 'post' or p.id = p_post)
  ), ranked as (
    select p.*,t.* from visible p cross join lateral (
      select coalesce(sum(views),0) as lifetime,
        coalesce(sum(views) filter (where day >= first_day),0) as hits,
        coalesce(sum(visitors) filter (where day >= first_day),0) as uniques,
        sum(finished) filter (where day >= first_day and not imported) as ends
      from labs_stats.daily where bucket = 'post:'||p.id
    ) t
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'title',title,'slug',slug,'access',audience,'status',status,'publishedAt',published_at,
    'authorId',author_id,'authorName',display_name,'views',hits,'visitors',uniques,
    'viewsAll',lifetime,'readEnd',ends
  ) order by hits desc,published_at desc nulls last,id),'[]'),
    count(*) filter (where status='published' and pub_day <= today and (p_range='all' or pub_day >= first_day)),
    count(*) filter (where status='published' and pub_day >= prior_day and pub_day < first_day)
  into rows_json,published,previous_published from ranked;

  if p_scope = 'post' then return result || jsonb_build_object('post',rows_json->0); end if;
  return result || jsonb_build_object('posts',rows_json,'newPosts',published,'previousNewPosts',previous_published);
end;
$$;
revoke all on function public.stats_report(uuid,text,text,uuid) from public, anon, authenticated;
grant execute on function public.stats_report(uuid,text,text,uuid) to service_role;

create function public.stats_authors(p_caller uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select from public.profiles where id = p_caller and role = 'admin') then
    raise insufficient_privilege;
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'name',a.display_name,'role',a.role,'published',p.published,'drafts',p.drafts,
    'views',coalesce((select sum(views) from labs_stats.daily where bucket = 'author:'||a.id
      and day between (now() at time zone 'Asia/Manila')::date - 29 and (now() at time zone 'Asia/Manila')::date),0)
  ) order by a.display_name,a.id),'[]')
  from public.profiles a cross join lateral (
    select count(*) filter (where status='published') published,
           count(*) filter (where status='draft') drafts
    from public.posts where author_id = a.id
  ) p);
end;
$$;
revoke all on function public.stats_authors(uuid) from public, anon, authenticated;
grant execute on function public.stats_authors(uuid) to service_role;
commit;

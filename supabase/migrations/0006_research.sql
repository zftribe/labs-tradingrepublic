begin;

alter table public.posts add column access text not null default 'public'
  check (access in ('public', 'members'));

alter policy "post_tags are public" on public.post_tags
  using (exists (select 1 from public.posts p where p.id = post_tags.post_id));

alter policy "read published or own or admin" on public.posts
  using (
    (status = 'published' and access = 'public')
    or author_id = auth.uid()
    or public.is_admin()
  );

-- Deliberately owner-read so a visitor can see exactly these five teaser
-- fields despite posts RLS. Remove Supabase's default write grants as well.
create view public.research_listing with (security_barrier = true) as
  select slug, title, excerpt, cover_image_url, published_at
  from public.posts
  where access = 'members' and status = 'published';
revoke all on public.research_listing from public, anon, authenticated, service_role;
grant select on public.research_listing to anon, authenticated, service_role;

-- Only the server can upload or retrieve body pictures. The public cover is
-- separate. Retain an existing private bucket on reapplication after undo.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('research-media', 'research-media', false, 5242880,
        array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
on conflict (id) do update set public = false;

drop policy if exists "research media server only" on storage.objects;
create policy "research media server only" on storage.objects
  as restrictive for all to anon, authenticated
  using (bucket_id <> 'research-media')
  with check (bucket_id <> 'research-media');

-- Only ASCII characters participate in these paths. Decode URL escapes and
-- HTML numeric references together so mixed encodings use one path check.
create function public.research_url(value text, include_drafts boolean default false) returns boolean
language plpgsql immutable strict set search_path = '' as $fn$
declare
  token text;
  code integer;
  previous text;
  parts text[] := '{}';
  path text;
begin
  value := lower(value);
  loop
    previous := value;
    value := replace(replace(replace(value, '&amp;', '&'), '&sol;', '/'), '&period;', '.');
    value := replace(replace(value, '&tab;', ''), '&newline;', '');
    value := replace(replace(replace(value, '&percnt;', '%'), '&bsol;', '/'), '&colon;', ':');
    for token in select distinct m[1] from regexp_matches(value,
      '(%[0-9a-f]{2}|&#x0*[0-9a-f]{1,2};?|&#0*[0-9]{1,3};?)', 'g') m
    loop
      code := case
        when left(token, 1) = '%' then get_byte(decode(substr(token, 2), 'hex'), 0)
        when left(token, 3) = '&#x' then ('x' || right('00' || rtrim(substr(token, 4), ';'), 2))::bit(8)::integer
        else rtrim(substr(token, 3), ';')::integer end;
      if code between 1 and 127 then
        value := replace(value, token, lower(chr(code)));
      end if;
    end loop;
    exit when previous = value;
  end loop;
  value := replace(translate(value, E'\t\n\r', ''), E'\\', '/');
  value := regexp_replace(trim(value), '^(?:[a-z][a-z0-9+.-]*:)?//[^/?#]+', '');
  -- Empty segments collapse and a parent at the root stays at the root.
  foreach token in array string_to_array(split_part(split_part(value,'?',1),'#',1), '/') loop
    if token = '..' then
      parts := parts[1:cardinality(parts)-1];
    elsif token not in ('', '.') then
      parts := array_append(parts, token);
    end if;
  end loop;
  path := '/' || array_to_string(parts, '/');
  return path ~ '/api/research-media/[^/]+'
    or path ~ '/storage/v1/([^/]+/)+research-media(/|$)'
    or (include_drafts and path ~ '/draft-media/');
end;
$fn$;

-- Check both saved editor state and the last published HTML, including
-- direct writes from an author's Supabase client. Never relabel an old
-- public picture as private by changing the access flag.
create function public.check_research_media() returns trigger
language plpgsql set search_path = '' as $fn$
declare
  uuid_re constant text := '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
  file_re constant text := '/' || uuid_re || '\.(png|jpe?g|webp|gif)';
  src_pattern text := '/api/research-media/' || new.id::text || file_re;
  hiding boolean := tg_op = 'UPDATE' and old.status = 'published' and new.status = 'draft';
  tightening boolean := tg_op = 'UPDATE' and old.access = 'public' and new.access = 'members';
  same_body boolean := tg_op = 'UPDATE' and row(new.content_html,new.content_json)
    is not distinct from row(old.content_html,old.content_json);
  url text;
begin
  -- A status-only takedown must work even on legacy rows. A simultaneous
  -- content edit still gets the same checks as an edit while published.
  if hiding and same_body and row(new.slug,new.title,new.excerpt,new.cover_image_url)
    is not distinct from row(old.slug,old.title,old.excerpt,old.cover_image_url)
  then return new; end if;

  if new.access = 'public' and not hiding and new.status = 'draft' and new.published_at is null then
    return new;
  end if;
  if exists (select from regexp_split_to_table(concat_ws(' ', new.slug, new.title, new.excerpt), '\s+') word
             where public.research_url(word))
     or public.research_url(new.cover_image_url, new.access = 'members') then
    raise exception 'Use a public cover and keep private image links out of the teaser.';
  end if;

  -- A legacy body link must not prevent removing public access. The
  -- teaser remains public, so it was checked above even for this change.
  if same_body and (hiding or (tightening and old.status = new.status
    and (old.status = 'published' or old.published_at is not null or new.published_at is null)))
  then return new; end if;

  -- Inspect HTML attributes and nested Tiptap attrs (including marks),
  -- never paragraph text or JSON text nodes.
  for url in
    with attrs(key, val) as (
      select lower(a[1]), coalesce(a[2], a[3], a[4])
      from regexp_matches(new.content_html, $tag$<[a-z](?:[^>"']|"[^"]*"|'[^']*')*>$tag$, 'gi') tag,
        -- Leave the closing quote for the next match when attributes touch.
        lateral regexp_matches(tag[1], $re$(?:[[:space:]/]|["'])([\w:-]+)\s*=\s*(?:"([^"]*)(?=")|'([^']*)(?=')|([^\s>"']+))$re$, 'gi') a
      union all
      select lower(attr.key), attr.value
      from jsonb_path_query(new.content_json, '$.**.attrs.** ? (@.type() == "object")') obj,
        lateral jsonb_each_text(obj) attr
    )
    -- A whole address can use any key. Do not search prose for URL fragments.
    select address from attrs,
      lateral (select btrim(translate(val, E'\t\n\r', ''), E' \f') as address) trimmed
      where address !~ '[[:space:]]'
    union all
    select candidate[1] from attrs, lateral regexp_matches(val, '([^,[:space:]]+)', 'g') candidate
      where key = 'srcset'
    union all
    select css[1] from attrs, lateral regexp_matches(val, $css$url\s*\(\s*["']?([^"')]+)$css$, 'gi') css
      where key = 'style'
  loop
    if public.research_url(url) then
      if new.access = 'public' then
        raise exception 'Remove members pictures before making this post public.';
      elsif url !~ ('^' || src_pattern || '$') then
        raise exception 'Upload body pictures privately in this members post.';
      end if;
    end if;
  end loop;
  if new.access = 'public' then return new; end if;

  if tg_op = 'UPDATE' and old.access = 'public' and (
    old.content_html ~* '<img\M' or old.content_json @? '$.** ? (@.type == "image")'
  ) then
    raise exception 'This post has public pictures. Create a members draft and upload the pictures privately.';
  end if;

  if exists (
    select from jsonb_path_query(new.content_json, '$.** ? (@.type == "image")') node
    where coalesce(node #>> '{attrs,src}', '') !~ ('^' || src_pattern || '$')
  ) or exists (
    -- The publish renderer emits sanitized, double-quoted attributes.
    select from regexp_matches(new.content_html, '<img\M[^>]*>', 'gi') tag
    where tag[1] !~ ('[[:space:]]src="' || src_pattern || '"')
  ) then
    raise exception 'Upload body pictures privately in this members post.';
  end if;
  return new;
end;
$fn$;

create trigger posts_check_research_media
  before insert or update on public.posts
  for each row execute function public.check_research_media();

commit;

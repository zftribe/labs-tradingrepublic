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

-- Check both saved editor state and the last published HTML, including
-- direct writes from an author's Supabase client. Never relabel an old
-- public picture as private by changing the access flag.
create function public.check_research_media() returns trigger
language plpgsql set search_path = '' as $$
declare
  src_pattern text := '/api/research-media/' || new.id::text ||
    '/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(png|jpe?g|webp|gif)';
begin
  if concat_ws(' ', new.slug, new.title, new.excerpt, new.cover_image_url) ~* '/research-media/'
     or (new.access = 'members' and new.cover_image_url ~* '/draft-media/') then
    raise exception 'Use a public cover and keep private image links out of the teaser.';
  end if;

  if new.access = 'public' then
    if new.content_html ~* '/research-media/' or new.content_json::text ~* '/research-media/' then
      raise exception 'Remove members pictures before making this post public.';
    end if;
    return new;
  end if;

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
$$;

create trigger posts_check_research_media
  before insert or update on public.posts
  for each row execute function public.check_research_media();

commit;

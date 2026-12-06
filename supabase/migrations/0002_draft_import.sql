-- Scope: unattended creation of private, editable TR Labs drafts only.
-- No grants to browser roles and no changes to existing post write policies.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('draft-import-media','draft-import-media',false,2850000,array['image/png','image/gif']);

create table public.draft_import_receipts (
  post_id uuid primary key references public.posts(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  package_digest text not null check (package_digest ~ '^[0-9a-f]{64}$')
);
alter table public.draft_import_receipts enable row level security;
revoke all on public.draft_import_receipts from public, anon, authenticated;

create function public.save_imported_draft(
  p_id uuid, p_author uuid, p_digest text, p_title text, p_slug text,
  p_excerpt text, p_cover text, p_doc jsonb, p_tags text[], p_bound boolean
) returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  current_post public.posts%rowtype;
  receipt public.draft_import_receipts%rowtype;
  tag_text text;
  tag_slug text;
  tag_id_found uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_id::text, 0));
  select * into current_post from public.posts where id = p_id for update;
  if found then
    if current_post.author_id <> p_author or current_post.status <> 'draft'
       or current_post.published_at is not null then
      return 'conflict';
    end if;
    select * into receipt from public.draft_import_receipts where post_id = p_id;
    if found then
      if receipt.author_id = p_author and receipt.package_digest = p_digest
         and current_post.content_json = p_doc and current_post.title = p_title
         and current_post.excerpt is not distinct from p_excerpt
         and current_post.cover_image_url = p_cover then return 'already_saved'; end if;
      return 'conflict';
    end if;
    -- An existing draft is eligible only with a server-side job/ID binding and
    -- if it is still the blank, never-published shell bearing this exact title.
    if not p_bound or current_post.title <> p_title or current_post.cover_image_url is not null
       or current_post.content_html is not null
       or current_post.content_json not in ('{"type":"doc","content":[]}'::jsonb,
         '{"type":"doc","content":[{"type":"paragraph"}]}'::jsonb) then
      return 'conflict';
    end if;
    update public.posts set excerpt=p_excerpt, cover_image_url=p_cover, content_json=p_doc where id=p_id;
  else
    if p_bound then return 'conflict'; end if;
    insert into public.posts(id,author_id,title,slug,excerpt,cover_image_url,content_json,status)
    values (p_id,p_author,p_title,p_slug,p_excerpt,p_cover,p_doc,'draft');
  end if;

  -- Add requested tags, never remove existing tags on a bound shell.
  foreach tag_text in array p_tags loop
    tag_slug := pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.lower(tag_text), '[^a-z0-9]+', '-', 'g'), '-');
    continue when tag_slug = '';
    insert into public.tags(name,slug) values(tag_text,tag_slug) on conflict (slug) do nothing;
    select id into tag_id_found from public.tags where slug=tag_slug;
    insert into public.post_tags(post_id,tag_id) values(p_id,tag_id_found) on conflict do nothing;
  end loop;
  insert into public.draft_import_receipts(post_id,author_id,package_digest) values(p_id,p_author,p_digest);
  return 'saved';
end
$$;
revoke all on function public.save_imported_draft(uuid,uuid,text,text,text,text,text,jsonb,text[],boolean) from public, anon, authenticated;
grant execute on function public.save_imported_draft(uuid,uuid,text,text,text,text,text,jsonb,text[],boolean) to service_role;
grant select, insert on public.draft_import_receipts to service_role;

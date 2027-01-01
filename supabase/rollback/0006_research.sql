begin;

-- Refuse the entire undo, including for drafts. Hold the lock until the
-- old policy is restored so no concurrent members write can slip through.
lock table public.posts in access exclusive mode;
do $$
begin
  if exists (select from public.posts where access = 'members') then
    raise exception 'Undo refused. Members posts still exist. Preserve them privately before rollback.';
  end if;
end;
$$;

drop view public.research_listing;
drop trigger posts_check_research_media on public.posts;
drop function public.check_research_media();
drop function public.research_url(text, boolean);
alter policy "post_tags are public" on public.post_tags
  using (true);

alter policy "read published or own or admin" on public.posts
  using (status = 'published' or author_id = auth.uid() or public.is_admin());
alter table public.posts drop column access;

-- Leave the private bucket, its files and its restrictive policy intact.

commit;

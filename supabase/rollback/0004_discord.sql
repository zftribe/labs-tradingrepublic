begin;
drop trigger discord_role_change on public.profiles;
drop function public.revoke_discord_on_role_change();
drop function public.discord_take(text, integer);
drop table public.discord_limits;
drop table public.discord_sessions;
drop table public.discord_links;
commit;

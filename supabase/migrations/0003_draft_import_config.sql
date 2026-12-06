-- One revocable automation credential; only its verifier is stored.
-- No row means the endpoint is disabled.
create table public.draft_import_config (
  singleton boolean primary key default true check (singleton),
  verifier_sha256 text not null check (verifier_sha256 ~ '^[0-9a-f]{64}$'),
  author_id uuid not null references public.profiles(id) on delete restrict,
  bound_job text,
  bound_id uuid,
  check ((bound_job is null) = (bound_id is null)),
  check (bound_job is null or bound_job ~ '^[a-z0-9][a-z0-9-]{2,79}$')
);
alter table public.draft_import_config enable row level security;
revoke all on public.draft_import_config from public, anon, authenticated;
grant select on public.draft_import_config to service_role;

begin;
do $$
begin
  if exists (select from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'labs-stats-expiry';
  end if;
end;
$$;
drop function public.stats_authors(uuid);
drop function public.stats_report(uuid,text,text,uuid);
drop function public.stats_write(jsonb);
drop function public.stats_cleanup();
drop function labs_stats.bump(jsonb,text);
drop table labs_stats.import_run, labs_stats.receipts, labs_stats.seen, labs_stats.salts, labs_stats.daily;
drop schema labs_stats;
-- Leave the shared pg_cron extension available to other jobs.
commit;

import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { createDraft } from "../dashboard/actions";
import { DailyChart } from "@/components/stats/chart";
import {
  Audience, counted, format, getAuthors, getReport, headline, period, PostList, RankingRange, ReadEnd, Tile,
} from "@/components/stats/parts";
import { Failed } from "@/components/stats/states";
import s from "@/components/stats/stats.module.css";

export const metadata = { title: "Overview" };

function change(now: number, before: number) {
  if (now === before) return <>No change</>;
  const difference = Math.round(Math.abs(now - before) * 100 / before);
  return <span className={now < before ? s.down : undefined}>
    {difference || "<1"}% {now < before ? "fewer" : "more"}
  </span>;
}

export default async function AdminHome({ searchParams }: {
  searchParams: Promise<{ days?: string | string[]; rank?: string | string[]; history?: string }>;
}) {
  const profile = await requireAdmin();
  const params = await searchParams;
  const previewHistory = process.env.NODE_ENV === "development" && params.history === "prior";
  const long = params.days === "60";
  const all = params.rank === "all";
  const base = long ? "/admin?days=60" : "/admin";
  const retry = base + (all ? (long ? "&rank=all" : "?rank=all") : "");
  // Only the daily chart changes range. The tiles and audience stay at 30 days.
  const [report, extended, authors] = await Promise.all([
    getReport(profile.id, 30, "site", previewHistory).catch(() => null),
    long ? getReport(profile.id, 60, "site", previewHistory).catch(() => null) : null,
    getAuthors(profile.id).catch(() => null),
  ]);
  const heading = <div className={s.head}>
    <div>
      <h1>{report ? headline(report) : "Overview"}</h1>
      {report?.days.length ? <p className={s.mut}>{period(report.days)}. Without your own editing visits.</p> : null}
    </div>
    <form action={createDraft}>
      <button className={`${s.btn} ${s.gold}`} type="submit">New post</button>
    </form>
  </div>;
  const manage = <div className={s.acts}>
    <Link className={s.btn} href="/admin/authors">
      {authors && `${format(authors.length)} · `}Authors &amp; admins
    </Link>
    <Link className={s.btn} href="/admin/posts">
      {report && `${format(report.posts.length)} · `}Posts across all authors
    </Link>
  </div>;
  if (!report) return <main className={s.page}>{heading}<Failed href={retry} />{manage}</main>;

  const { totals, newPosts, previousNewPosts, sources } = report;
  const previous = report.days.some(d => d.imported) ? null : report.previous;
  const chart = long ? extended : report;
  const published = report.posts.filter(p => p.status === "published");
  const manila = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila" });
  const releases = published.flatMap(p => p.publishedAt ? [manila.format(new Date(p.publishedAt))] : []);
  const rank = all ? "viewsAll" : "views";
  const top = published.sort((a, b) => b[rank] - a[rank]).slice(0, 5);
  const native = counted(report);
  const hidden = sources.find(row => row.key === "hidden")?.views;
  return (
    <main className={s.page}>
      {heading}
      <div className={s.tiles}>
        <Tile label="Views" value={format(totals.views)}
          note={previous?.views ? totals.views === previous.views ? "Same as the 30 days before" :
            <>{change(totals.views, previous.views)} than the 30 days before</> : "In the last 30 days"} />
        <Tile label="Visitors" value={format(totals.visitors)}
          note={<>{previous?.visitors ? <>{change(totals.visitors, previous.visitors)}. </> : null}Counted once per day</>} />
        <Tile label="New posts" value={format(newPosts)}
          note={previous ? `${format(previousNewPosts)} in the 30 days before` : "In the last 30 days"} />
        <ReadEnd {...report} />
      </div>

      <section className={s.card}>
        <div className={s.row}>
          <h2>Views per day</h2>
          <div className={s.seg} role="group" aria-label="Chart range">
            <Link href={all ? "/admin?rank=all" : "/admin"} scroll={false}
              aria-current={!long ? "page" : undefined}>30 days</Link>
            <Link href={all ? "/admin?days=60&rank=all" : "/admin?days=60"} scroll={false}
              aria-current={long ? "page" : undefined}>60 days</Link>
          </div>
        </div>
        {chart ? <DailyChart days={chart.days} countingSince={chart.countingSince} releases={releases} key={long ? 60 : 30} /> : <Failed href={retry} />}
      </section>

      <section className={s.card}>
        <div className={s.row}>
          <h2>Most viewed posts</h2>
          <RankingRange hasPostImports={report.hasPostImports} base={base} all={all} />
        </div>
        <PostList posts={top} base="/admin" all={all} />
        <Link className={`${s.btn} mt-3`} href={all ? "/admin/posts?rank=all" : "/admin/posts"}>
          See all {format(report.posts.length)} posts
        </Link>
      </section>
      <Audience report={report} />
      {hidden && native.views ? <p className={s.note}>
        <b>{format(hidden)} of {format(native.views)} views{native.since} hide their source.</b>{" "}
        Some apps don’t pass it on. Use the links on each post to see where readers come from.
      </p> : null}
      {manage}
    </main>
  );
}

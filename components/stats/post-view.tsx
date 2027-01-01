import Link from "next/link";
import { notFound } from "next/navigation";
import { PREVIEW, previewPostById } from "@/lib/preview";
import type { Profile } from "@/lib/database.types";
import { CopyLinks } from "./copy-links";
import { Audience, counted, format, importedMonth, getPostReport, getReport, period, ReadEnd, postDate, Tile } from "./parts";
import { Empty, Failed } from "./states";
import s from "./stats.module.css";

export async function PostView({ base, profile, id, all = false }: {
  base: "/admin" | "/dashboard";
  profile: Profile;
  id: string;
  all?: boolean;
}) {
  const admin = base === "/admin";
  const suffix = all ? "?rank=all" : "";
  const path = `${base}/posts/${encodeURIComponent(id)}`;
  const back = <div><Link className={s.btn} href={admin ? `/admin/posts${suffix}` : "/dashboard"}>Back</Link></div>;
  const report = await getPostReport(profile.id, id, 30).catch(() => undefined);
  if (report === undefined) {
    return <main className={s.page}>{back}<Failed href={path + suffix} /></main>;
  }
  // Even an admin using the Author workspace should only see their own posts.
  if (!report || (!admin && report.post.authorId !== profile.id)) notFound();

  const { post, totals, days } = report;
  const site = admin ? await getReport(profile.id, 30, "site").catch(() => null) : null;
  const native = counted(report);
  const siteViews = site && counted(site).views;
  const share = siteViews && native.views <= siteViews
    ? Math.round(native.views * 100 / siteViews) + "% of all Labs views" + counted(site).since
    : "On this post";
  const published = post.status === "published";
  const permalink = `/${post.access === "members" ? "research" : "posts"}/${encodeURIComponent(post.slug)}`;
  const available = !PREVIEW || Boolean(previewPostById(post.id));

  return (
    <main className={s.page}>
      {back}
      <div className={s.head}>
        <div>
          <h1>{post.title || "Untitled"}</h1>
          <p className={s.mut}>
            {post.access === "members" && <small>Members &middot; </small>}
            {published ? "Published" : "Draft"}
            {published && post.publishedAt && ` ${postDate(post.publishedAt)}`} by {post.authorName || "Deleted author"}.
            {days.length > 0 && <span className="block">Numbers for {period(days)}.</span>}
          </p>
        </div>
        {available && (
          <div className={s.acts}>
            {published && <Link className={s.btn} href={permalink}>View</Link>}
            <Link className={`${s.btn} ${s.gold}`} href={`${path}/edit`}>Edit</Link>
          </div>
        )}
      </div>
      <div className={s.tiles}>
        <Tile label="Views" value={format(totals.views)} note={share} />
        <Tile label="Visitors" value={format(totals.visitors)} note="Counted once per day" />
        <Tile label={report.firstPostImport ? "Views since " + importedMonth(report.firstPostImport) : "All-time views"} value={format(post.viewsAll)} />
        <ReadEnd {...report} />
      </div>
      {totals.views > 0 ? <Audience report={report} post /> : <Empty>No views yet.</Empty>}
      {published && available && <CopyLinks path={permalink} />}
    </main>
  );
}

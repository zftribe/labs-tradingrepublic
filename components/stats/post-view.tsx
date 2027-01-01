import Link from "next/link";
import { notFound } from "next/navigation";
import { PREVIEW, previewPostById } from "@/lib/preview";
import type { Profile } from "@/lib/database.types";
import { CopyLinks } from "./copy-links";
import { Audience, format, getPostReport, getReport, period, ReadEnd, shortDate, Tile } from "./parts";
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
  const siteViews = site?.totals.views;
  const share = siteViews && totals.views <= siteViews
    ? `${Math.round(totals.views * 100 / siteViews)}% of all Labs views`
    : "On this post";
  const published = post.status === "published";
  const available = !PREVIEW || Boolean(previewPostById(post.id));

  return (
    <main className={s.page}>
      {back}
      <div className={s.head}>
        <div>
          <h1>{post.title || "Untitled"}</h1>
          <p className={s.mut}>
            {published ? "Published" : "Draft"}
            {published && post.publishedAt && ` ${shortDate(post.publishedAt)}`} by {post.authorName || "Deleted author"}.
            {days.length > 0 && ` Numbers for ${period(days)}.`}
          </p>
        </div>
        {available && (
          <div className={s.acts}>
            {published && <Link className={s.btn} href={`/posts/${encodeURIComponent(post.slug)}`}>View</Link>}
            <Link className={`${s.btn} ${s.gold}`} href={`${path}/edit`}>Edit</Link>
          </div>
        )}
      </div>
      <div className={s.tiles}>
        <Tile label="Views" value={format(totals.views)} note={share} />
        <Tile label="Visitors" value={format(totals.visitors)} note="Counted once per day" />
        <Tile label="Views since June" value={format(post.viewsAll)} note="Since counting began" />
        <ReadEnd totals={totals} />
      </div>
      {totals.views > 0 ? <Audience report={report} post /> : <Empty>No views yet.</Empty>}
      {published && available && <CopyLinks slug={post.slug} />}
    </main>
  );
}

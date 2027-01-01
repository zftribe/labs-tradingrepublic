import { researchClient } from "@/lib/research/types";
import Link from "next/link";
import { requireAdmin, teamIdentity } from "@/lib/auth";
import { PREVIEW, previewPosts, previewProfile } from "@/lib/preview";
import type { PostRow } from "@/lib/stats/types";
import { createAdminClient } from "@/utils/supabase/admin";
import { getReport, PostList, RankingRange, postDate } from "@/components/stats/parts";
import { Empty, Failed } from "@/components/stats/states";
import s from "@/components/stats/stats.module.css";
import { Unpublish } from "@/components/moderation";

export const metadata = { title: "All posts" };

function Actions({ post, updated, required }: {
  required: boolean;
  post: Pick<PostRow, "id" | "status" | "title">;
  updated?: string;
}) {
  const title = post.title || "Untitled";
  return (
    <>
      {updated && <small>Updated {postDate(updated)}</small>}
      {post.status === "published" && (
        <Unpublish id={post.id} title={title} className={s.btn} disabled={PREVIEW} required={required} />
      )}
      {(!PREVIEW || updated) && (
        <Link className={s.btn} href={`/admin/posts/${post.id}/edit`} aria-label={`Edit ${title}`}>Edit</Link>
      )}
    </>
  );
}

// Updated dates are editor metadata, outside the reporting contract. Keep
// moderation and editing available even if the stats service fails.
async function catalog() {
  if (PREVIEW) return previewPosts;
  const { data } = await researchClient(createAdminClient())
    .from("posts")
    .select("id, title, access, status, author_id, updated_at")
    .order("updated_at", { ascending: false });
  return data;
}

async function authorNames(ids: string[]) {
  if (PREVIEW) return new Map([[previewProfile.id, previewProfile.display_name]]);
  const { data } = await createAdminClient().from("profiles")
    .select("id, display_name").in("id", ids);
  return new Map(data?.map(row => [row.id, row.display_name]));
}

export default async function AdminPostsPage({
  searchParams,
}: {
  searchParams: Promise<{ rank?: string | string[] }>;
}) {
  const profile = await requireAdmin();
  const discord = !PREVIEW && Boolean((await teamIdentity())?.discord);
  const all = (await searchParams).rank === "all";
  const [report, posts] = await Promise.all([
    getReport(profile.id, 30, "site").catch(() => null),
    catalog().catch(() => null),
  ]);
  const updated = new Map(posts?.map(post => [post.id, post.updated_at]));
  const names = !report && posts?.length
    ? await authorNames([...new Set(posts.map(post => post.author_id))]).catch(() => null)
    : null;

  return (
    <main className={s.page}>
      <div className={s.head}>
        <div>
          <h1>All posts</h1>
          {report && <p className={s.mut}>Tap a post to see its own numbers.</p>}
        </div>
        {report && <RankingRange firstPostImport={report.firstPostImport} base="/admin/posts" all={all} />}
      </div>
      {!report && <Failed href={all ? "/admin/posts?rank=all" : "/admin/posts"} />}
      {report ? (
        <section className={s.card}>
          {report.posts.length ? (
            <PostList posts={report.posts} base="/admin" all={all}
              actions={post => <Actions required={discord && post.authorId !== profile.id} post={post} updated={updated.get(post.id)} />} />
          ) : <Empty>No posts yet.</Empty>}
        </section>
      ) : posts && (
        <section className={s.card}>
          {!posts.length && <Empty>No posts yet.</Empty>}
          <ul className={s.list}>
            {posts.map(post => (
              <li key={post.id} className={s.it}>
                <div>
                  {post.title || "Untitled"}
                  <small className="block">{"access" in post && post.access === "members" && "Members \u00b7 "}
                    {names?.get(post.author_id) ?? "Unknown"} · {post.status === "published" ? "Published" : "Draft"}
                  </small>
                </div>
                <div className={s.acts}><Actions required={discord && post.author_id !== profile.id} post={post} updated={post.updated_at} /></div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

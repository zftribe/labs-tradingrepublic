import { researchClient } from "@/lib/research/types";
import Link from "next/link";
import { requireUser, teamClient } from "@/lib/auth";
import { PREVIEW, previewPosts } from "@/lib/preview";
import { format, getReport, PostList, postDate, Tile } from "@/components/stats/parts";
import { Empty, Failed } from "@/components/stats/states";
import s from "@/components/stats/stats.module.css";
import { createDraft } from "./actions";

export const metadata = { title: "My posts" };

function Edit({ id, title, updated }: { id: string; title: string; updated?: string }) {
  if (PREVIEW && !updated) return null;
  return (
    <>
      {updated && <small>Updated {postDate(updated)}</small>}
      <Link className={s.btn} href={`/dashboard/posts/${id}/edit`} aria-label={`Edit ${title || "Untitled"}`}>
        Edit
      </Link>
    </>
  );
}

// Updated dates come from the editor, independently of the stats service.
async function catalog(authorId: string) {
  if (PREVIEW) return previewPosts.filter((post) => post.author_id === authorId);
  const db = researchClient(await teamClient());
  const { data } = await db
    .from("posts")
    .select("id, title, access, status, updated_at")
    .eq("author_id", authorId)
    .order("updated_at", { ascending: false });
  return data;
}

function EditorList({ posts }: { posts: Awaited<ReturnType<typeof catalog>> }) {
  if (!posts) return null;
  if (!posts.length) return <Empty>No posts yet. Create your first one.</Empty>;
  return (
    <section className={s.card} aria-label="Edit posts">
      <ul className={s.list}>
        {posts.map((post) => (
          <li key={post.id} className={s.it}>
            <div>
              {post.title || "Untitled"}
              <small className="block">{"access" in post && post.access === "members" && "Members \u00b7 "}{post.status === "draft" ? "Draft" : "Published"}</small>
            </div>
            <div className={s.acts}>
              <Edit id={post.id} title={post.title} updated={post.updated_at} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export default async function DashboardPage() {
  const profile = await requireUser();
  const [report, entries] = await Promise.all([
    getReport(profile.id, 30, "mine").catch(() => null),
    catalog(profile.id).catch(() => null),
  ]);
  const updated = new Map(entries?.map((post) => [post.id, post.updated_at]));
  const posts = report?.posts.filter((post) => post.authorId === profile.id) ?? [];
  const drafts = posts.filter((post) => post.status === "draft");
  const published = posts.filter((post) => post.status === "published");

  return (
    <main className={s.page}>
      <div className={s.head}>
        <div>
          <h1>My posts</h1>
          <p className={s.mut}>Your drafts, published posts and views in the last 30 days.</p>
        </div>
        <form action={createDraft}>
          <button className={`${s.btn} ${s.gold}`} type="submit">New post</button>
        </form>
      </div>
      {!report ? (
        <>
          <Failed href="/dashboard" />
          <EditorList posts={entries} />
        </>
      ) : (
        <>
          <div className={`${s.tiles} ${s.three}`}>
            <Tile label="Views, 30 days" value={format(report.totals.views)} note="On your posts" />
            <Tile label="Published" value={format(published.length)} />
            <Tile label="Drafts" value={format(drafts.length)} />
          </div>

          {!posts.length && <Empty>No posts yet. Create your first one.</Empty>}
          {drafts.length > 0 && (
            <section className={s.card}>
              <div className={s.row}><h2>Drafts to finish</h2></div>
              <ul className={s.list}>
                {drafts.map((post) => (
                  <li key={post.id} className={s.it}>
                    <div>{post.title || "Untitled"}{post.access === "members" && <small className="block">Members</small>}</div>
                    <div className={s.acts}>
                      <Edit id={post.id} title={post.title} updated={updated.get(post.id)} />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {published.length > 0 && (
            <section className={s.card}>
              <div className={s.row}>
                <h2>Published</h2>
                <small>Views in 30 days</small>
              </div>
              <PostList
                posts={published}
                base="/dashboard"
                actions={(post) => <Edit id={post.id} title={post.title} updated={updated.get(post.id)} />}
              />
            </section>
          )}
        </>
      )}
    </main>
  );
}

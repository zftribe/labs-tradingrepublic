import Image from "next/image";
import Link from "next/link";
import { createPublicClient } from "@/utils/supabase/public";
import { PREVIEW, previewPosts, previewProfile } from "@/lib/preview";
import { featuredSlug, readMinutes, shelves } from "@/lib/editorial";
import styles from "@/components/editorial.module.css";

export const revalidate = 60;
type HomePost = {
  id: string; title: string; slug: string; excerpt: string | null;
  cover_image_url: string | null; published_at: string | null; author_id: string;
};
function DateLine({ date }: { date: string | null }) {
  return date ? <time dateTime={date}>{new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila" }).format(new Date(date))}</time> : null;
}
function PostRow({ post }: { post: HomePost }) {
  return <li><Link href={`/posts/${post.slug}`} className={`${styles.item} ${!post.cover_image_url ? styles.textOnly : ""}`}>
    {post.cover_image_url && <Image src={post.cover_image_url} unoptimized={post.cover_image_url.startsWith("/api/draft-media/")} alt="" width={92} height={68} sizes="92px" />}
    <div><h3>{post.title}</h3><span className={styles.date}><DateLine date={post.published_at} /></span></div>
  </Link></li>;
}
export default async function HomePage() {
  let posts: HomePost[];
  let author: string | null = null;
  let minutes: number | null = null;
  if (PREVIEW) {
    posts = previewPosts.filter((p) => p.status === "published");
    author = previewProfile.display_name;
    minutes = readMinutes(previewPosts.find((p) => p.slug === featuredSlug)?.content_html ?? null);
  } else {
    const supabase = createPublicClient();
    const { data, error } = await supabase.from("posts")
      .select("id, title, slug, excerpt, cover_image_url, published_at, author_id")
      .eq("status", "published").eq("access", "public").order("published_at", { ascending: false });
    if (error) throw new Error("Unable to load published articles.");
    posts = data ?? [];
    const featured = posts.find((post) => post.slug === featuredSlug);
    if (featured) {
      const [profile, article] = await Promise.all([
        supabase.from("profiles").select("display_name").eq("id", featured.author_id).single(),
        supabase.from("posts").select("content_html").eq("id", featured.id)
          .eq("status", "published").eq("access", "public").single(),
      ]);
      author = profile.data?.display_name ?? null;
      minutes = readMinutes(article.data?.content_html ?? null);
    }
  }
  const bySlug = new Map(posts.map((post) => [post.slug, post]));
  const featured = bySlug.get(featuredSlug);
  const mapped = new Set<string>(shelves.flatMap((shelf) => [...shelf.slugs]));
  const announcements = posts.filter((post) => !mapped.has(post.slug));
  return <main id="main" className={styles.wrap}>
    <h1 className="sr-only">Trading Republic Labs</h1>
    {featured && <section aria-label="Featured market update">
      {featured.cover_image_url && <Link href={`/posts/${featured.slug}`} className={styles.cover} aria-label={`Read ${featured.title}`}>
        <Image src={featured.cover_image_url} unoptimized={featured.cover_image_url.startsWith("/api/draft-media/")} alt={featured.title} width={1600} height={800} sizes="(max-width: 1120px) 100vw, 1080px" preload />
      </Link>}
      <div className={styles.caption}>
        <p className={styles.kicker}>Market updates · <DateLine date={featured.published_at} /></p>
        {featured.excerpt && <p className={styles.deck}><Link href={`/posts/${featured.slug}`}>{featured.excerpt}</Link></p>}
        {(author || minutes) && <p className={styles.meta}>{author}{author && minutes ? " · " : ""}{minutes ? `${minutes} min read` : ""}</p>}
      </div>
    </section>}
    {posts.length === 0 ? <p className={styles.deck}>No posts yet. Check back soon.</p> : <>
      <div className={styles.shelves}>
        {shelves.map((shelf) => <section key={shelf.id} id={shelf.id} className={styles.shelf} aria-labelledby={`${shelf.id}-title`}>
          <p className={styles.kicker}>{shelf.kicker}</p><h2 id={`${shelf.id}-title`}>{shelf.name}</h2>
          <ul>{shelf.slugs.map((slug) => { const post = bySlug.get(slug); return post ? <PostRow key={post.id} post={post} /> : null; })}</ul>
        </section>)}
      </div>
      {announcements.length > 0 && <section className={styles.announcements} aria-labelledby="announcements-title">
        <p className={styles.kicker}>From the Republic</p><h2 id="announcements-title">Announcements</h2>
        <ul className={styles.announcementList}>{announcements.map((post) => <PostRow key={post.id} post={post} />)}</ul>
      </section>}
    </>}
  </main>;
}

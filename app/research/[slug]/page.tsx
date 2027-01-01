import Link from "next/link";
import { Suspense } from "react";
import { ViewCounter } from "@/components/view-counter";
import { getSessionProfile } from "@/lib/auth";
import { PREVIEW } from "@/lib/preview";
import { redirect, notFound } from "next/navigation";
import Image from "next/image";
import { LockKeyhole } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { RenewResearch } from "@/components/renew-research";
import { readerTimeLeft, researchAccess } from "@/lib/discord";
import { researchClient } from "@/lib/research/types";
import { createPublicClient } from "@/utils/supabase/public";
import { createAdminClient } from "@/utils/supabase/admin";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ checked?: string }> };

async function teaser(slug: string) {
  const { data } = await createPublicClient().from("research_listing")
    .select("slug,title,excerpt,cover_image_url,published_at")
    .eq("slug", slug).maybeSingle();
  if (!data) notFound();
  return data;
}

export async function generateMetadata({ params }: Props) {
  const post = await teaser((await params).slug);
  const description = post.excerpt ?? undefined;
  return {
    title: post.title,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      title: post.title,
      description,
      images: post.cover_image_url ? [post.cover_image_url] : [],
    },
  };
}

export default async function ResearchPost({ params, searchParams }: Props) {
  const { slug } = await params;
  const next = `/research/${slug}`;
  const profile = PREVIEW ? null : await getSessionProfile();
  // Scope the body query itself, so a concurrent ownership change cannot
  // turn an earlier permission check into a read of another author's work.
  function publishedBody() {
    return researchClient(createAdminClient()).from("posts")
      .select("content_html").eq("slug", slug)
      .eq("status", "published").eq("access", "members");
  }
  let body: string | null = null;
  if (profile) {
    let query = publishedBody();
    if (profile.role !== "admin") query = query.eq("author_id", profile.id);
    const { data } = await query.maybeSingle();
    if (data) body = data.content_html ?? "";
  }
  // Stale reader hints must not redirect editors away from their work.
  const access = body !== null ? "editor" : await researchAccess();
  if (access === "role" || access === "server") redirect("/citizen");
  const checked = (await searchParams)?.checked === "1";
  if (access === "renew" && !checked) return <RenewResearch next={next} />;
  if (access === "member" && checked) redirect(next);

  const post = await teaser(slug);
  if (access === "member") {
    const { data } = await publishedBody().maybeSingle();
    if (!data) notFound();
    body = data.content_html ?? "";
  }
  return (
    <>
      <SiteHeader signedIn={body !== null} />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-12 [overflow-wrap:anywhere]">
        <article>
          <header className="mb-8">
            <Link href="/research" className="mb-3 inline-flex min-h-11 items-center text-sm font-medium text-primary">ZFT Research</Link>
            <h1 className="font-display text-4xl font-extrabold leading-tight tracking-tight">{post.title}</h1>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">Research Desk</span>
              {post.published_at && <>· <time dateTime={post.published_at}>
                {new Date(post.published_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Manila" })}
              </time></>}
            </div>
          </header>
          {post.cover_image_url && (
            <div className="mb-10 overflow-hidden rounded-xl border border-border">
              <Image src={post.cover_image_url} alt="" width={1200} height={600} preload className="aspect-[2/1] w-full object-cover" />
            </div>
          )}
          {body !== null ? <>
            {access === "member" && <RenewResearch next={next} remainingMs={await readerTimeLeft()} />}
            <div className="prose-tr" dangerouslySetInnerHTML={{ __html: body }} />
            {!profile && <>
              <span aria-hidden="true" className="block" data-article-end={slug} />
              <Suspense fallback={null}><ViewCounter /></Suspense>
            </>}
          </> : <>
            {post.excerpt && <p className="text-muted-foreground">{post.excerpt}</p>}
            <section className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-card p-4 sm:p-6">
              <div>
                <h2 className="flex items-center gap-2 font-display text-xl font-bold">
                  <LockKeyhole className="text-primary" size={18} aria-hidden />Members only
                </h2>
                <p className="mt-2 text-muted-foreground">Read the full post with a Citizen or Eternals role.</p>
              </div>
              <form method="post" action={`/auth/discord?next=${encodeURIComponent(next)}`} className="w-full sm:w-auto">
                <button className="min-h-11 w-full cursor-pointer rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-gold-2">Log in with Discord</button>
              </form>
            </section>
          </>}
        </article>
      </main>
      <SiteFooter />
    </>
  );
}

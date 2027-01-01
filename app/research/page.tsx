import Image from "next/image";
import { Cormorant_Garamond, Manrope } from "next/font/google";
import { redirect } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { EditorialChrome } from "@/components/editorial-chrome";
import { RenewResearch } from "@/components/renew-research";
import styles from "@/components/editorial.module.css";
import { researchAccess, readerTimeLeft } from "@/lib/discord";
import { createPublicClient } from "@/utils/supabase/public";

export const dynamic = "force-dynamic";
export const metadata = { title: "ZFT Research", robots: { index: false, follow: false } };

const serif = Cormorant_Garamond({ subsets: ["latin"], weight: "500", variable: "--font-editorial-heading", display: "swap" });
const ui = Manrope({ subsets: ["latin"], variable: "--font-editorial-ui", display: "swap" });

function DateLine({ date }: { date: string | null }) {
  return date && <time dateTime={date}>{new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila",
  }).format(new Date(date))}</time>;
}

export default async function ResearchPage({ searchParams }: {
  searchParams: Promise<{ checked?: string }>;
}) {
  const access = await researchAccess();
  if (access === "role" || access === "server") redirect("/citizen");
  const checked = (await searchParams)?.checked === "1";
  if (access === "renew" && !checked) return <RenewResearch next="/research" />;
  if (access === "member" && checked) redirect("/research");

  const signedIn = access === "member";
  const { data, error } = await createPublicClient()
    .from("research_listing")
    .select("slug,title,excerpt,cover_image_url,published_at")
    .order("published_at", { ascending: false });
  if (error) throw new Error("Unable to load ZFT Research.");
  const [featured, ...earlier] = data;
  return (
    <EditorialChrome fonts={`${serif.variable} ${ui.variable}`} research={{ signedIn }}>
      {signedIn && <RenewResearch next="/research" remainingMs={await readerTimeLeft()} />}
      <main id="main" className={`${styles.wrap} ${styles.research}`}>
        <header className={styles.identity}>
          <div>
            <h1>ZFT Research</h1>
            <p className={styles.deck}>For Citizen and Eternals members.</p>
          </div>
          {!signedIn && <form method="post" action="/auth/discord?next=/research">
            <button className={styles.login}><LockKeyhole size={18} aria-hidden />Log in with Discord</button>
          </form>}
        </header>
        {!featured ? <p className={styles.deck}>No research notes yet. Check back soon.</p> : (
          <article>
            {featured.cover_image_url && (
              <a href={`/research/${featured.slug}`} aria-label={featured.title} className={styles.cover}>
                <Image src={featured.cover_image_url} alt="" width={1600} height={800} preload sizes="(max-width:1120px) 100vw, 1080px" />
              </a>
            )}
            <div className={styles.caption}>
              <p className={styles.kicker}>Featured · <DateLine date={featured.published_at} /></p>
              <h2><a href={`/research/${featured.slug}`}>{featured.title}</a></h2>
              {featured.excerpt && <p className={styles.deck}>{featured.excerpt}</p>}
              <p className={styles.meta}>Research Desk</p>
            </div>
          </article>
        )}
        {earlier.length > 0 && <section className={styles.shelf}>
          <p className={styles.kicker}>The archive</p>
          <h2>Earlier notes</h2>
          {earlier.map(post => (
            <a key={post.slug} href={`/research/${post.slug}`} className={`${styles.item} ${post.cover_image_url ? "" : styles.textOnly}`}>
              {post.cover_image_url && <Image src={post.cover_image_url} alt="" width={92} height={68} sizes="92px" />}
              <div>
                <h3>{post.title}</h3>
                {post.excerpt && <p className={styles.deck}>{post.excerpt}</p>}
                <span className={styles.date}><DateLine date={post.published_at} /></span>
              </div>
            </a>
          ))}
        </section>}
      </main>
    </EditorialChrome>
  );
}

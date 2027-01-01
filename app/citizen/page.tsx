import { redirect } from "next/navigation";
import { LockKeyhole } from "lucide-react";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { researchAccess } from "@/lib/discord";

export const dynamic = "force-dynamic";
export const metadata = { title: "ZFT Research access", robots: { index: false, follow: false } };

export default async function CitizenPage() {
  const access = await researchAccess();
  if (access === "renew") redirect("/research?checked=1");
  if (access !== "role" && access !== "server") redirect("/research");
  const join = access === "server";
  return (
    <>
      <SiteHeader signedIn />
      <main className="mx-auto grid w-full max-w-2xl flex-1 place-items-center px-4 py-12 text-center">
        <section>
          <p className="mb-4 flex items-center justify-center gap-2 text-sm uppercase tracking-[0.2em] text-primary">
            <LockKeyhole size={18} aria-hidden />ZFT Research
          </p>
          <h1 className="font-display text-4xl font-extrabold leading-tight tracking-tight">
            {join ? "Join the Trading Republic Discord" : "You need Citizen or Eternals"}
          </h1>
          <p className="mx-auto mt-4 mb-6 max-w-[44ch] text-pretty text-muted-foreground">
            {join
              ? "Join the server with the account you used to log in. Then come back so we can check for Citizen or Eternals."
              : "Your Discord account needs one of these roles to read ZFT Research. See what Citizen and Eternals include."}
          </p>
          <div className="flex flex-col justify-center gap-3 text-sm font-medium sm:flex-row">
            <a href={join ? "https://discord.gg/SXEEhgmeTn" : "https://www.tradingrepublic.io/#membership"}
              rel="noreferrer" target="_blank"
              className="inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-4 text-primary-foreground hover:bg-gold-2">
              {join ? "Join the Discord server" : "See membership plans"}
            </a>
            <form method="post" action="/auth/discord?next=/research">
              <button className="min-h-11 w-full cursor-pointer rounded-lg border border-input px-4 hover:bg-accent">Check again</button>
            </form>
          </div>
          <form method="post" action="/auth/discord?next=/research&switch=1">
            <button className="mt-2 min-h-11 cursor-pointer text-sm text-muted-foreground underline underline-offset-4 hover:text-primary">
              Use another Discord account
            </button>
          </form>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

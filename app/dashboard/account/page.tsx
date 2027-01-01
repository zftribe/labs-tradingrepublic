import { PREVIEW } from "@/lib/preview";
import { createAdminClient } from "@/utils/supabase/admin";
import { disconnectDiscord } from "./actions";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth";
import { AccountForm } from "./account-form";

export const metadata = { title: "Account" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ discord?: string }> }) {
  const profile = await requireUser();
  const failed = (await searchParams).discord === "failed";
  const link = PREVIEW ? null : await createAdminClient().from("discord_links")
    .select("id").eq("profile_id", profile.id).maybeSingle();
  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8 [&_button]:min-h-11 [&_input]:min-h-11 [&_label:has(input)]:flex [&_label:has(input)]:min-h-11 [&_label:has(input)]:items-center">
      <h1 className="mb-6 font-display text-2xl font-bold">Your account</h1>
      <section className="mb-6 grid gap-3 rounded-lg border p-4">
        <h2 className="font-medium">Discord sign-in</h2>
        {(failed || link?.error) && <p role="alert">Could not update the connection. Check whether Discord is already linked or try again.</p>}
        {link?.data ? (
          <form action={disconnectDiscord}>
            <p className="mb-3 text-sm">Disconnecting ends all Discord sessions. Your Labs password still works.</p>
            <Button variant="outline">Disconnect Discord</Button>
          </form>
        ) : (
          <form method="post" action="/auth/discord?connect">
            <Button variant="outline" disabled={PREVIEW || !!link?.error}>Connect Discord</Button>
          </form>
        )}
      </section>
      <AccountForm profile={profile} />
    </main>
  );
}

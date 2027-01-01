import { clearDiscord } from "@/lib/discord";
import { NextResponse } from "next/server";
import { createClient } from "@/utils/supabase/server";

export async function POST(request: Request) {
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (!site || request.headers.get("origin") !== new URL(site).origin) {
    return new Response(null, { status: 403 });
  }
  // Return a response even on failure so Next sends the expired cookies.
  const results = await Promise.allSettled([
    clearDiscord(),
    (async () => {
      const { error } = await (await createClient()).auth.signOut();
      if (error) throw new Error("Sign out failed");
    })(),
  ]);
  if (results.some(result => result.status === "rejected")) {
    return new Response("Sign-out is incomplete. Some sessions could not be revoked. Contact Labs support.", {
      status: 503, headers: { "Cache-Control": "private, no-store" },
    });
  }
  return NextResponse.redirect(new URL("/", request.url), { status: 303 });
}

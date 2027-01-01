import { clearDiscord } from "@/lib/discord";
import { NextResponse } from "next/server";
import { createClient } from "@/utils/supabase/server";

export async function POST(request: Request) {
  // Return a response even on failure so Next sends the expired cookies.
  const results = await Promise.allSettled([
    clearDiscord(),
    (async () => {
      const { error } = await (await createClient()).auth.signOut();
      if (error) throw new Error("Sign out failed");
    })(),
  ]);
  if (results.some(result => result.status === "rejected")) {
    return new Response("Some sessions could not be revoked. Please try again later.", {
      status: 503, headers: { "Cache-Control": "private, no-store" },
    });
  }
  return NextResponse.redirect(new URL("/", request.url), { status: 303 });
}

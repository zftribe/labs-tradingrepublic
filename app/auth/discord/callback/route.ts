import { NextRequest, NextResponse } from "next/server";
import { finishDiscord, researchPath, stateName, take } from "@/lib/discord";
import { createClient } from "@/utils/supabase/server";

export async function GET(request: NextRequest) {
  const intent = request.cookies.get(stateName)?.value.split(".")[0];
  let path = researchPath(intent ?? null) ?? "/login?error=discord";
  try {
    const ip = request.headers.get("x-vercel-forwarded-for") ?? "local";
    if (await take("callback:" + ip, 30)) {
      const { data: { user } } = await (await createClient()).auth.getUser();
      path = await finishDiscord(request.nextUrl.searchParams, user?.id ?? null);
    }
  } catch {
    // Do not log OAuth URLs, credentials or upstream payloads.
  }
  const response = NextResponse.redirect(new URL(path, request.url), 303);
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
}

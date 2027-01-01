import { NextRequest, NextResponse } from "next/server";
import { clearReader, researchPath, config, flags, hash, nonce, stateName, take } from "@/lib/discord";
import { createClient } from "@/utils/supabase/server";

export async function POST(request: NextRequest) {
  try {
    const { client_id, redirect_uri } = config();
    if (request.headers.get("origin") !== new URL(redirect_uri).origin) {
      return new Response(null, { status: 403 });
    }
    const ip = request.headers.get("x-vercel-forwarded-for") ?? "local";
    if (!await take("start:" + ip, 20)) return new Response("Try again later.", { status: 429 });

    const params = request.nextUrl.searchParams;
    const connect = params.has("connect");
    const next = !connect && researchPath(params.get("next"));
    if (next) await clearReader();
    const { data: { user } } = await (await createClient()).auth.getUser();
    if (connect && !user) return NextResponse.redirect(new URL("/login", redirect_uri), 303);
    if (!connect && !next && user) return NextResponse.redirect(new URL("/dashboard/account", redirect_uri), 303);

    const pending = [next || user?.id || "login", Date.now() + 600000, nonce()].join(".");
    const query = new URLSearchParams({
      client_id, redirect_uri, response_type: "code",
      scope: "identify guilds.members.read", state: hash(pending),
    });
    if (next && params.has("renew")) query.set("prompt", "none");
    if (next && params.has("switch")) query.set("prompt", "consent");
    const response = NextResponse.redirect("https://discord.com/oauth2/authorize?" + query, 303);
    response.headers.set("Cache-Control", "private, no-store");
    response.cookies.set(stateName, pending, { ...flags, maxAge: 600 });
    return response;
  } catch {
    return NextResponse.redirect(new URL("/login?error=discord", request.url), 303);
  }
}

import { skipSeconds, skipSignature } from "@/lib/stats/marker";
import { timingSafeEqual } from "node:crypto";
import { researchAccess } from "@/lib/discord";
import { teamIdentity } from "@/lib/auth";
import { countView } from "@/lib/stats/rules";
import { recordEvent } from "@/lib/stats/store";

export function POST(request: Request) {
  if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_PREVIEW_MODE === "true") {
    return new Response(null, { status: 204 });
  }
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!secret) return new Response(null, { status: 204 });
  return countView(request, {
    async excludeTeam() {
      const cookies = request.headers.get("cookie") ?? "";
      // One signed flag for all team browsers. No account or visitor identifier.
      const signature = () => skipSignature(secret);
      const flag = /(?:^|;\s*)labs_skip=([a-f0-9]{64})(?:;|$)/.exec(cookies);
      if (flag && timingSafeEqual(Buffer.from(flag[1]), Buffer.from(signature()))) {
        return new Response(null, { status: 204 });
      }
      // Supabase SSR splits large session cookies into numbered chunks.
      const session = /(?:^|;\s*)(?:(?:__Host-)?labs-session|sb-[\w-]+-auth-token(?:\.\d+)?)=[^;]+/;
      if (!session.test(cookies) || !(await teamIdentity())) return null;
      return new Response(null, {
        status: 204,
        headers: {
          "Set-Cookie": `labs_skip=${signature()}; Max-Age=${skipSeconds}; Path=/; HttpOnly; SameSite=Lax; Secure`,
        },
      });
    },
    isReader: async () => (await researchAccess()) === "member",
    write: recordEvent,
    secret,
  });
}

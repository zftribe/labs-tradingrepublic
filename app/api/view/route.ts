import { teamIdentity } from "@/lib/auth";
import { countView } from "@/lib/stats/rules";
import { recordEvent } from "@/lib/stats/store";

export function POST(request: Request) {
  if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_PREVIEW_MODE === "true") {
    return new Response(null, { status: 204 });
  }
  return countView(request, {
    team: teamIdentity,
    write: recordEvent,
    secret: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
  });
}

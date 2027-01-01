import { createAdminClient } from "@/utils/supabase/admin";
import { createClient as createAuthClient } from "@supabase/supabase-js";
import { take } from "@/lib/discord";
import { requireAdmin, teamIdentity } from "@/lib/auth";

export async function confirmedAdmin(password?: string) {
  const me = await requireAdmin();
  const identity = await teamIdentity();
  if (!identity || identity.id !== me.id) return null;
  if (!identity.discord) return { ...me, verifiedAt: null };
  if (typeof password !== "string" || !password || !await take("confirm:" + me.id, 10)) return null;

  const { data: { user } } = await createAdminClient().auth.admin.getUserById(me.id);
  if (!user?.email) return null;
  // Isolated client. Never replace the browser session or the service client's JWT.
  const auth = createAuthClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } }).auth;
  const { data, error } = await auth.signInWithPassword({ email: user.email, password });
  if (error || !data.session) return null;
  try {
    if (data.user?.id !== me.id) return null;
    // Capture database time immediately, before isolated session cleanup.
    const { data: verifiedAt, error } = await createAdminClient().rpc("discord_verified_at");
    return error || !verifiedAt ? null : { ...me, verifiedAt };
  } finally {
    await auth.signOut({ scope: "local" });
  }
}

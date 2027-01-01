import "server-only";
import { currentDiscord } from "@/lib/discord";
import { createAdminClient } from "@/utils/supabase/admin";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { PREVIEW, previewProfile } from "@/lib/preview";
import type { Profile } from "@/lib/database.types";

// Only a verified Supabase user can take precedence over an opaque session.
export const teamIdentity = cache(async () => {
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (user) return { id: user.id, discord: false };
  const session = await currentDiscord();
  return session && !session.reader ? { id: session.id, discord: true, digest: session.digest } : null;
});

// Discord has no Supabase JWT. Callers must scope every service query to
// the verified profile or explicitly authorize admin access first.
export async function teamClient() {
  const identity = await teamIdentity();
  if (!identity) redirect("/login");
  return identity.discord ? createAdminClient() : await createClient();
}

// Memoized for the duration of a single render pass so multiple components
// (layout + page) share one auth round-trip.
export const getSessionProfile = cache(async (): Promise<Profile | null> => {
  if (PREVIEW) return previewProfile;
  const user = await teamIdentity();
  if (!user) return null;
  const supabase = await teamClient();

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  return profile;
});

// Guard for author-level areas (/dashboard). Redirects if not signed in.
export async function requireUser(): Promise<Profile> {
  const profile = await getSessionProfile();
  if (!profile) redirect("/login");
  return profile;
}

// Guard for admin-only areas (/admin).
export async function requireAdmin(): Promise<Profile> {
  const profile = await requireUser();
  if (profile.role !== "admin") redirect("/dashboard");
  return profile;
}

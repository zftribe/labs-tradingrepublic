"use server";

import { redirect } from "next/navigation";
import { createAdminClient } from "@/utils/supabase/admin";
import { clearDiscord } from "@/lib/discord";
import { revalidatePath } from "next/cache";
import { requireUser, teamClient, teamIdentity } from "@/lib/auth";

export type ProfileResult = { ok: boolean; message: string };

export async function updateProfile(input: {
  display_name: string;
  bio: string | null;
  twitter: string | null;
  avatar_url: string | null;
}): Promise<ProfileResult> {
  const profile = await requireUser();
  const name = input.display_name.trim();
  if (!name) return { ok: false, message: "Display name can't be empty." };

  const supabase = await teamClient();
  // Explicit field allowlist and owner filter also apply to Discord sessions.
  const { error } = await supabase
    .from("profiles")
    .update({
      display_name: name,
      bio: input.bio?.trim() || null,
      twitter: input.twitter?.trim().replace(/^@/, "") || null,
      avatar_url: input.avatar_url || null,
    })
    .eq("id", profile.id);
  if (error) return { ok: false, message: error.message };

  revalidatePath("/dashboard/account");
  revalidatePath(`/authors/${profile.id}`);
  return { ok: true, message: "Profile saved." };
}

export async function disconnectDiscord() {
  const profile = await requireUser();
  const identity = await teamIdentity();
  if (!identity || identity.id !== profile.id) redirect("/login");
  const { error } = await createAdminClient().from("discord_links")
    .delete().eq("profile_id", profile.id);
  if (error) redirect("/dashboard/account?discord=failed");
  await clearDiscord();
  redirect(identity.discord ? "/login" : "/dashboard/account");
}

import { SignInCard } from "@/components/sign-in-card";
import { redirect } from "next/navigation";
import { getSessionProfile } from "@/lib/auth";
import { AcceptInviteForm } from "./accept-invite-form";

export const metadata = { title: "Set up your account" };

export default async function AcceptInvitePage() {
  const profile = await getSessionProfile();
  if (!profile) redirect("/login");

  return (
    <SignInCard title="Welcome to Labs" description="Set a password to finish setting up your author account.">
      <AcceptInviteForm initialName={profile.display_name ?? ""} />
    </SignInCard>
  );
}

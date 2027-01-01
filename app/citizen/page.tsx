import Link from "next/link";
import { SignInCard } from "@/components/sign-in-card";

export default function CitizenPage() {
  return (
    <SignInCard
      title="Become a Citizen"
      description="Member research is for Citizens and Eternals. Join the Trading Republic Discord and ask the team how to become a Citizen. Once you have the role, sign in again."
    >
      <a
        className="flex min-h-[50px] items-center justify-center rounded-md bg-[#5865f2] px-3 py-3 text-center font-semibold text-white hover:bg-[#4752c4]"
        href="https://discord.gg/SXEEhgmeTn"
      >
        Join Trading Republic on Discord
      </a>
      <Link className="mt-3.5 flex min-h-11 items-center justify-center rounded-md border px-3 py-3 font-medium" href="/login">
        Back to sign in
      </Link>
    </SignInCard>
  );
}

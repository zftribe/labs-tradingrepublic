import { Suspense } from "react";
import { SignInCard } from "@/components/sign-in-card";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <SignInCard title="Sign in to Labs" description="For members, authors and the owner.">
      {error && <p role="alert" className="mb-4 text-sm">
        {error === "expired" ? "This link has expired. Ask for a new invite." : "Discord sign-in failed. Try again or use your Labs password."}
      </p>}
      <form action="/auth/discord" method="post">
        <button className="min-h-[50px] w-full rounded-md bg-[#5865f2] font-semibold text-white hover:bg-[#4752c4]">
          Log in with Discord
        </button>
      </form>
      <details className="mt-3.5">
        <summary className="mb-3.5 cursor-pointer list-none rounded-md border px-3 py-3 text-center font-medium">
          Use email and password
        </summary>
        <Suspense><LoginForm /></Suspense>
      </details>
      <p className="mt-4 text-center text-sm text-muted-foreground">Author access is invite-only.</p>
    </SignInCard>
  );
}

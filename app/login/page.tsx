import { Suspense } from "react";
import Image from "next/image";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-16">
      <div className="w-full max-w-[420px] rounded-xl border bg-card px-6 py-[30px]">
        <div className="mb-4 flex flex-col items-center text-center">
          <Image
            src="/tr-logo.png"
            alt="Trading Republic"
            width={48}
            height={48}
            priority
            className="mb-4 h-11 w-auto"
          />
          <h1 className="font-display text-[28px] font-bold">Sign in to Labs</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            For members, authors and the owner.
          </p>
        </div>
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
      </div>
    </main>
  );
}

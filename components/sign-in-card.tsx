import Image from "next/image";
import type { ReactNode } from "react";

export function SignInCard({ title, description, children }: {
  title: string;
  description: string;
  children: ReactNode;
}) {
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
          <h1 className="font-display text-[28px] font-bold">{title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {children}
      </div>
    </main>
  );
}

"use client";

import { useEffect, useRef } from "react";

// Revisit the server before renewing. Another tab may have signed out or
// completed the check already. Only an expired reader starts silent OAuth.
export function RenewResearch({ next, remainingMs }: { next: string; remainingMs?: number }) {
  const form = useRef<HTMLFormElement>(null);
  const submitted = useRef(false);
  useEffect(() => {
    if (!remainingMs) {
      if (form.current && !submitted.current) {
        submitted.current = true;
        form.current.submit();
      }
      return;
    }
    const timer = setTimeout(() => location.reload(), remainingMs);
    function restore(event: PageTransitionEvent) {
      if (event.persisted) location.reload();
    }
    window.addEventListener("pageshow", restore);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", restore);
    };
  }, [remainingMs]);
  if (remainingMs) return null;
  return (
    <form ref={form} method="post" action={`/auth/discord?renew=1&next=${encodeURIComponent(next)}`}>
      <button className="underline">Check Discord membership</button>
    </form>
  );
}

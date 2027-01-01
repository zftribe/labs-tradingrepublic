export function safeNext(
  next: string | null | undefined,
  fallback = "/dashboard",
): string {
  if (!next?.startsWith("/") || next.startsWith("//")) return fallback;
  try {
    const decoded = decodeURIComponent(next);
    if (decoded.startsWith("//") || decoded.includes("\\") || /\p{Cc}/u.test(decoded)) return fallback;
    const origin = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://localhost").origin;
    const url = new URL(next, origin);
    if (url.origin !== origin || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

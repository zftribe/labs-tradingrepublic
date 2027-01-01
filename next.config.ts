import type { NextConfig } from "next";

// Pin the image optimizer to this project's Supabase host only (a wildcard
// like *.supabase.co would turn next/image into an open proxy for every
// Supabase project).
const supabaseHost = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname;
  } catch {
    return undefined;
  }
})();

const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), browsing-topics=()",
  },
];

const nextConfig: NextConfig = {
  images: {
    // Never let the shared image cache fetch a cookie-protected route.
    localPatterns: [
      { pathname: "/tr-logo.png" },
      { pathname: "/tr-logo-nobg.png" },
      { pathname: "/_next/static/media/**" },
    ],
    remotePatterns: supabaseHost
      ? [
          {
            protocol: "https",
            hostname: supabaseHost,
            pathname: "/storage/v1/object/public/**",
          },
        ]
      : [],
  },
  async headers() {
    const privateHeaders = [
      { key: "Cache-Control", value: "private, no-store" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
    ];
    return [
      { source: "/:path*", headers: securityHeaders },
      ...["/research/:path*", "/research-access", "/api/research-media/:path*"].map(
        source => ({ source, headers: privateHeaders }),
      ),
    ];
  },
};

export default nextConfig;

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Json } from "@/lib/database.types";
import type { Source } from "./types";

const tags = ["discord", "facebook", "youtube", "x", "threads"] as const;
const domains: [Source, string[]][] = [
  ["discord", ["discord.com", "discord.gg", "discordapp.com"]],
  ["facebook", ["facebook.com", "fb.com", "fb.me", "messenger.com"]],
  ["youtube", ["youtube.com", "youtu.be"]],
  ["x", ["x.com", "twitter.com", "t.co"]],
  ["threads", ["threads.net", "threads.com"]],
  ["search", ["google.com", "google.com.ph", "bing.com", "duckduckgo.com", "yahoo.com", "search.brave.com"]],
];

export function sourceOf(from: unknown, host: unknown): Source {
  const tag = tags.find((value) => value === from);
  if (tag) return tag;
  if (typeof host !== "string" || !/^[a-z0-9.-]+$/i.test(host)) return "hidden";
  const name = host.toLowerCase();
  return domains.find(([, sites]) => sites.some((site) =>
    name === site || name.endsWith("." + site)))?.[0] ?? "other";
}

function page(path: unknown) {
  if (path === "/") return { kind: "home", slug: "" };
  if (path === "/search") return { kind: "search", slug: "" };
  if (typeof path !== "string") return null;
  const match = /^\/(posts|tags|authors)\/([a-zA-Z0-9_-]+)$/.exec(path);
  if (!match) return null;
  return { kind: match[1].slice(0, -1), slug: match[2] };
}

// Limit the stream itself, including bodies without Content-Length.
async function payload(request: Request) {
  const limit = 1024;
  if (Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > limit) {
      void reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
    size += value.byteLength;
  }
  const input = JSON.parse(text + decoder.decode());
  return input && typeof input === "object" && !Array.isArray(input) ? input : null;
}

type Dependencies = {
  team: () => Promise<unknown>;
  write: (event: Json) => Promise<string | null>;
  secret: string;
};

const ignored = () => new Response(null, { status: 204 });
const automation = /bot|crawler|spider|headless|phantomjs|playwright|puppeteer|selenium|lighthouse|facebookexternalhit|facebookcatalog|curl\/|wget\/|python-requests|slurp|preview|scrapy|monitoring|postmanruntime/i;

export async function countView(request: Request, { team, write, secret }: Dependencies) {
  try {
    const { headers } = request;
    const site = headers.get("sec-fetch-site");
    const agent = headers.get("user-agent");
    if (headers.get("origin") !== new URL(request.url).origin ||
        (site && site !== "same-origin") ||
        !/^application\/json(?:;|$)/i.test(headers.get("content-type") ?? "") ||
        headers.has("next-router-prefetch") ||
        /prefetch|prerender/i.test([headers.get("purpose"), headers.get("sec-purpose")].join(" ")) ||
        !agent || automation.test(agent) ||
        /(?:^|;\s*)labs_skip=1(?:;|$)/.test(headers.get("cookie") ?? "")) return ignored();

    const body = await payload(request);
    if (!body) return ignored();
    if (await team()) {
      const response = ignored();
      response.headers.set("Set-Cookie",
        "labs_skip=1; Max-Age=34560000; Path=/; HttpOnly; SameSite=Lax; Secure");
      return response;
    }
    if (!secret) return ignored();

    // Domain-separated inputs. Only a keyed digest reaches the daily salt in SQL.
    const mac = (input: string) => createHmac("sha256", secret).update(input).digest("hex");
    const ip = headers.get("x-vercel-forwarded-for") ?? "local";
    const visitor = mac(`labs-visitor\0${ip}\0${agent}`);
    const sign = (ticket: string) => mac(`labs-end\0${visitor}\0${ticket}`);
    if ("code" in body) {
      if (typeof body.code !== "string") return ignored();
      const match = /^([a-f0-9-]{36})\.(\d{13})\.([a-f0-9]{64})$/.exec(body.code);
      if (!match) return ignored();
      const [, id, issued, signature] = match;
      const age = Date.now() - Number(issued);
      if (age < 5000 || age > 7200000 ||
          !timingSafeEqual(Buffer.from(signature), Buffer.from(sign(id + "." + issued)))) return ignored();
      await write({ kind: "end", id, visitor });
      return ignored();
    }

    const target = page(body.path);
    if (!target) return ignored();
    const country = headers.get("x-vercel-ip-country") ?? "";
    const id = await write({
      ...target, visitor,
      country: /^[A-Z]{2}$/.test(country) ? country : "unknown",
      device: /mobile|android|iphone|ipad|ipod/i.test(agent) ? "phone" : "computer",
      source: sourceOf(body.from, body.host),
    });
    if (!id || target.kind !== "post") return ignored();
    const ticket = id + "." + Date.now();
    return Response.json({ code: ticket + "." + sign(ticket) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    // A failed lookup, malformed request or unavailable counter is never logged.
    return ignored();
  }
}

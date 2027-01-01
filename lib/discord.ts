import "server-only";
import { skipSeconds, skipSignature } from "@/lib/stats/marker";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { createAdminClient } from "@/utils/supabase/admin";

const prefix = process.env.NODE_ENV === "production" ? "__Host-" : "";
export const sessionName = prefix + "labs-session";
const readerName = prefix + "labs-reader";
const hintName = prefix + "labs-research";
export const stateName = prefix + "labs-discord-state";
export const flags = {
  httpOnly: true, secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const, path: "/",
};
export const nonce = () => randomBytes(32).toString("hex");
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function take(key: string, limit = 1) {
  const { data, error } = await createAdminClient().rpc("discord_take", {
    p_bucket: hash(key), p_limit: limit,
  });
  return !error && data === true;
}

export async function currentDiscord() {
  const value = (await cookies()).get(sessionName)?.value;
  if (!value) return null;
  const db = createAdminClient();
  const { data } = await db.from("discord_sessions").select("link_id")
    .eq("digest", hash(value)).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!data) return null;
  if (data.link_id === null) return { reader: true as const };
  const { data: link } = await db.from("discord_links").select("profile_id")
    .eq("id", data.link_id).maybeSingle();
  return link ? { reader: false as const, id: link.profile_id, digest: hash(value) } : null;
}

// Separate cookie names let linked editors read as members without replacing
// their team session. Both use the same revocable digest store and callback.
function signReader(payload: string) {
  return createHmac("sha256", config().client_secret).update("reader:" + payload).digest("hex");
}

export async function readerTimeLeft() {
  const value = (await cookies()).get(readerName)?.value;
  return Math.max(0, Number(value?.split(".")[1]) - Date.now()) || 0;
}

export async function researchAccess() {
  try {
    const jar = await cookies();
    const value = jar.get(readerName)?.value;
    if (!value) {
      // A hint can trigger a fresh check or show a denial. It grants nothing.
      const hint = jar.get(hintName)?.value;
      if (hint === "role" || hint === "server" || hint === "renew") return hint;
      return "visitor";
    }
    if (!/^[a-f0-9]{64}\.\d{13}\.[a-f0-9]{64}$/.test(value)) return "visitor";
    const [token, expires, signature] = value.split(".");
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(signReader(token + "." + expires)))) return "visitor";
    if (Number(expires) <= Date.now()) return "renew";
    const { data, error } = await createAdminClient().from("discord_sessions").select("link_id")
      .eq("digest", hash(value)).gt("expires_at", new Date().toISOString()).maybeSingle();
    return !error && data?.link_id === null ? "member" : "visitor";
  } catch {
    return "visitor";
  }
}

async function clearSessions(includeTeam: boolean) {
  const jar = await cookies();
  const sessions = includeTeam ? [readerName, sessionName] : [readerName];
  const values = sessions.flatMap(name => jar.get(name)?.value || []);
  const names = includeTeam ? [...sessions, hintName, stateName] : [...sessions, hintName];
  for (const name of names) jar.set(name, "", { ...flags, maxAge: 0 });

  // Wait for both revocations even when one request rejects.
  const results = await Promise.allSettled(values.map(async value => {
    const digest = hash(value);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { error } = await createAdminClient().from("discord_sessions").delete().eq("digest", digest);
        if (!error) return;
      } catch {
        // Retry the same idempotent deletion on a transport failure.
      }
    }
    throw new Error("Session unavailable");
  }));
  if (results.some(result => result.status === "rejected")) throw new Error("Session unavailable");
}

export function clearReader() {
  return clearSessions(false);
}

export function clearDiscord() {
  return clearSessions(true);
}

async function issue(linkId: string | null) {
  const maxAge = linkId ? 28800 : 3600;
  const expires = Date.now() + maxAge * 1000;
  const payload = nonce() + "." + expires;
  const value = linkId ? nonce() : payload + "." + signReader(payload);
  const { error } = await createAdminClient().from("discord_sessions").insert({
    digest: hash(value), link_id: linkId,
    expires_at: new Date(expires).toISOString(),
  });
  if (error) throw new Error("Session unavailable");
  const jar = await cookies();
  jar.set(linkId ? sessionName : readerName, value, { ...flags, maxAge });
  if (!linkId) jar.set(hintName, "renew", { ...flags, maxAge: 86400 });
}

export function config() {
  const client_id = process.env.DISCORD_CLIENT_ID;
  const client_secret = process.env.DISCORD_CLIENT_SECRET;
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (!site || !client_id || !client_secret) throw new Error("Discord unavailable");
  const redirect_uri = new URL("/auth/discord/callback", site).href;
  return { client_id, client_secret, redirect_uri };
}

export function researchPath(input: string | null) {
  if (!input || !/^\/research(?:\/[a-z0-9-]+)?$/.test(input)) return null;
  // Leave room in the state cookie for expiry, nonce and attributes.
  return input.length <= 3000 ? input : "/research";
}

const api = "https://discord.com/api/v10";
async function discord(path: string, options: RequestInit) {
  return fetch(api + path, {
    ...options, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(8000),
  });
}

// The browser holds the nonce and intent. Discord only receives their digest.
export async function finishDiscord(params: URLSearchParams, account: string | null) {
  const jar = await cookies();
  const pending = jar.get(stateName)?.value;
  jar.set(stateName, "", { ...flags, maxAge: 0 });
  const code = params.get("code");
  if (!pending || !code || code.length > 512 || params.get("state") !== hash(pending)) {
    throw new Error("Restart sign-in");
  }
  const [intent, expires] = pending.split(".");
  const next = researchPath(intent);
  if (!(Number(expires) > Date.now()) || (!next && intent !== (account ?? "login"))
      || !await take("state:" + pending) || !await take("code:" + code)) {
    throw new Error("Expired sign-in");
  }

  const exchange = await discord("/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({ ...config(), grant_type: "authorization_code", code }),
  });
  if (!exchange.ok) throw new Error("Exchange failed");
  const { access_token } = await exchange.json();
  if (!access_token) throw new Error("Discord unavailable");
  const headers = { Authorization: "Bearer " + access_token };
  const identity = await discord("/users/@me", { headers });
  if (!identity.ok) throw new Error("Identity unavailable");
  const { id } = await identity.json();
  if (typeof id !== "string" || !/^\d{17,20}$/.test(id)) throw new Error("Invalid identity");

  const db = createAdminClient();
  if (account && !next) {
    const { error } = await db.from("discord_links").insert({ profile_id: account, discord_id: id });
    return error ? "/dashboard/account?discord=failed" : "/dashboard/account";
  }

  const { data: link, error } = await db.from("discord_links").select("id, profile_id")
    .eq("discord_id", id).maybeSingle();
  if (error) throw new Error("Lookup failed");
  if (next) {
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (link && secret) {
      jar.set("labs_skip", skipSignature(secret), { ...flags, secure: true, maxAge: skipSeconds });
    }
    return checkMembership(headers, next);
  }
  await clearDiscord();
  if (link) {
    const { data } = await db.from("profiles").select("role").eq("id", link.profile_id).single();
    if (!data) throw new Error("Account unavailable");
    await issue(link.id);
    return data.role === "admin" ? "/admin" : "/dashboard";
  }

  return checkMembership(headers, "/research");
}

async function checkMembership(headers: HeadersInit, next: string) {
  async function deny(reason: "server" | "role") {
    (await cookies()).set(hintName, reason, { ...flags, maxAge: 3600 });
    return "/citizen";
  }
  const member = await discord("/users/@me/guilds/605759828530561059/member", { headers });
  if (member.status === 404) return deny("server");
  if (!member.ok) throw new Error("Membership unavailable");
  const { roles } = await member.json();
  if (!Array.isArray(roles) || !roles.some(role =>
    role === "1042025686841430057" || role === "857483565646348288")) return deny("role");
  await issue(null);
  return next;
}

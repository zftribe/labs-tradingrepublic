import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { createAdminClient } from "@/utils/supabase/admin";

const prefix = process.env.NODE_ENV === "production" ? "__Host-" : "";
export const sessionName = prefix + "labs-session";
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
  return link ? { reader: false as const, id: link.profile_id } : null;
}

export async function clearDiscord() {
  const jar = await cookies();
  const value = jar.get(sessionName)?.value;
  jar.set(stateName, "", { ...flags, maxAge: 0 });
  jar.set(sessionName, "", { ...flags, maxAge: 0 });
  if (value) {
    await createAdminClient().from("discord_sessions").delete().eq("digest", hash(value));
  }
}

async function issue(linkId: string | null) {
  const value = nonce();
  const maxAge = linkId ? 28800 : 1800;
  const { error } = await createAdminClient().from("discord_sessions").insert({
    digest: hash(value), link_id: linkId,
    expires_at: new Date(Date.now() + maxAge * 1000).toISOString(),
  });
  if (error) throw new Error("Session unavailable");
  (await cookies()).set(sessionName, value, { ...flags, maxAge });
}

export function config() {
  const client_id = process.env.DISCORD_CLIENT_ID;
  const client_secret = process.env.DISCORD_CLIENT_SECRET;
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (!site || !client_id || !client_secret) throw new Error("Discord unavailable");
  const redirect_uri = new URL("/auth/discord/callback", site).href;
  return { client_id, client_secret, redirect_uri };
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
  if (!(Number(expires) > Date.now()) || intent !== (account ?? "login")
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
  if (account) {
    const { error } = await db.from("discord_links").insert({ profile_id: account, discord_id: id });
    return error ? "/dashboard/account?discord=failed" : "/dashboard/account";
  }

  const { data: link, error } = await db.from("discord_links").select("id, profile_id")
    .eq("discord_id", id).maybeSingle();
  if (error) throw new Error("Lookup failed");
  await clearDiscord();
  if (link) {
    const { data } = await db.from("profiles").select("role").eq("id", link.profile_id).single();
    if (!data) throw new Error("Account unavailable");
    await issue(link.id);
    return data.role === "admin" ? "/admin" : "/dashboard";
  }

  const member = await discord("/users/@me/guilds/605759828530561059/member", { headers });
  if (member.status === 404) return "/citizen";
  if (!member.ok) throw new Error("Membership unavailable");
  const { roles } = await member.json();
  if (!Array.isArray(roles) || !roles.some(role =>
    role === "1042025686841430057" || role === "857483565646348288")) return "/citizen";
  await issue(null);
  return "/research";
}

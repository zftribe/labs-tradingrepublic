import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Compile actual server modules with the project's TypeScript. Inject only
// request boundaries, storage and provider responses. No network or real env.
function load(file, imports, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, URL, URLSearchParams, AbortSignal, Response,
    require(name) {
      assert.ok(name in imports, "Unexpected dependency " + name);
      return imports[name];
    },
    process: { env: {
      NEXT_PUBLIC_SITE_URL: "https://example.test",
      DISCORD_CLIENT_ID: crypto.randomUUID(), DISCORD_CLIENT_SECRET: crypto.randomUUID(),
    } },
    ...globals,
  });
  return exports;
}

function fixture(roles = [], role = null) {
  const cookies = new Map(), used = new Map(), calls = [];
  const provider = crypto.randomUUID();
  const id = "0".repeat(18);
  const profile = { role, id: crypto.randomUUID() };
  const rows = {
    profiles: role ? [profile] : [],
    discord_links: role ? [{ id: crypto.randomUUID(), discord_id: id, profile_id: profile.id }] : [],
    discord_sessions: [],
  };
  const db = {
    rpc(name, { p_bucket, p_limit }) {
      assert.equal(name, "discord_take");
      used.set(p_bucket, (used.get(p_bucket) ?? 0) + 1);
      return { data: used.get(p_bucket) <= p_limit };
    },
    from(table) {
      assert.ok(table in rows);
      let results = rows[table];
      return {
        select() { return this; },
        eq(field, value) { results = results.filter(r => r[field] === value); return this; },
        gt(field, value) { results = results.filter(r => r[field] > value); return this; },
        maybeSingle() { return { data: results[0] }; },
        single() { return this.maybeSingle(); },
        insert(value) {
          assert.ok(["discord_links", "discord_sessions"].includes(table));
          rows[table].push(value);
          return {};
        },
        update(value) {
          assert.equal(table, "profiles");
          calls.push(value.role);
          return this;
        },
      };
    },
  };
  const user = { id: profile.id, email: crypto.randomUUID() };
  const imports = {
    "node:crypto": crypto, "server-only": {}, react: { cache: fn => fn },
    "next/headers": { cookies: () => ({
      get: name => cookies.get(name), set: (name, value) => cookies.set(name, { value }),
      delete: name => cookies.delete(name),
    }) },
    "next/navigation": { redirect(path) { throw new Error(path); } },
    "next/cache": { revalidatePath() {} },
    "@/lib/preview": { PREVIEW: false },
    "@/utils/supabase/admin": { createAdminClient: () => db },
    "@/utils/supabase/server": { createClient: () => ({ ...db, auth: { getUser: () => ({ data: {} }) } }) },
  };
  const discord = load("lib/discord.ts", imports, {
    fetch(url, options) {
      calls.push(url);
      assert.equal(options.cache, "no-store");
      if (url.endsWith("/oauth2/token")) return Response.json({ access_token: provider });
      assert.equal(options.headers.Authorization, "Bearer " + provider);
      if (url.endsWith("/users/@me")) return Response.json({ id });
      assert.ok(url.endsWith("/users/@me/guilds/605759828530561059/member"));
      return Response.json({ roles });
    },
  });
  imports["@/lib/discord"] = discord;
  const auth = load("lib/auth.ts", imports);
  imports["@/lib/auth"] = auth;
  function start(intent = "login", code = crypto.randomUUID()) {
    const pending = [intent, Date.now() + 60000, discord.nonce()].join(".");
    cookies.set(discord.stateName, { value: pending });
    return new URLSearchParams({ state: discord.hash(pending), code });
  }
  return { discord, rows, start, calls, db, user, auth, imports, provider, cookies };
}

test("wrong state, account switching and replay are rejected before exchange", async () => {
  const { discord, start, calls } = fixture();
  const wrong = start();
  wrong.set("state", crypto.randomUUID());
  await assert.rejects(discord.finishDiscord(wrong, null), /Restart/);
  await assert.rejects(discord.finishDiscord(start("first"), "second"), /Expired/);
  assert.equal(calls.length, 0);
  const valid = start();
  await discord.finishDiscord(valid, null);
  await assert.rejects(discord.finishDiscord(start("login", valid.get("code")), null), /Expired/);
  assert.equal(calls.length, 3);
});

for (const [label, roles] of [
  ["stranger", []], ["Citizen", ["1042025686841430057"]], ["Eternals", ["857483565646348288"]],
]) {
  test(label + " cannot create an auth user or enter the dashboard", async () => {
    const { discord, start, rows, auth, provider, cookies } = fixture(roles);
    assert.equal(await discord.finishDiscord(start(), null), roles.length ? "/research" : "/citizen");
    assert.equal(rows.discord_sessions.length, roles.length);
    assert.equal(await auth.teamIdentity(), null);
    assert.equal(rows.profiles.length + rows.discord_links.length, 0);
    assert.equal(JSON.stringify([rows, [...cookies]]).includes(provider), false);
    await assert.rejects(auth.requireUser(), /login/);
    await assert.rejects(auth.requireAdmin(), /login/);
  });
}

test("unknown Discord ID cannot use an unrelated team link", async () => {
  const { discord, start, auth, rows } = fixture([], "admin");
  rows.discord_links[0].discord_id = "1".repeat(18);
  assert.equal(await discord.finishDiscord(start(), null), "/citizen");
  assert.equal(await auth.teamIdentity(), null);
});

test("team match precedes guild checks, author cannot reach admin, missing link revokes access", async () => {
  const { discord, start, calls, auth, rows } = fixture(["1042025686841430057"], "author");
  assert.equal(await discord.finishDiscord(start(), null), "/dashboard");
  assert.equal(calls.length, 2);
  assert.equal((await auth.requireUser()).role, "author");
  await assert.rejects(auth.requireAdmin(), /dashboard/);
  rows.discord_links.length = 0;
  await assert.rejects(auth.requireUser(), /login/);
});

test("connect only inserts the authenticated account and never issues a new session", async () => {
  const { discord, start, rows, user } = fixture();
  assert.equal(await discord.finishDiscord(start(user.id), user.id), "/dashboard/account");
  assert.equal(rows.discord_links[0].profile_id, user.id);
  assert.equal(rows.discord_sessions.length, 0);
});

test("Discord admin needs fresh matching password for each people action", async () => {
  const { discord, start, auth, db, imports, user, calls } = fixture([], "admin");
  assert.equal(await discord.finishDiscord(start(), null), "/admin");
  assert.equal((await auth.requireAdmin()).role, "admin");
  const correct = crypto.randomUUID();
  db.auth = { admin: { getUserById: () => ({ data: { user } }) } };
  imports["@supabase/supabase-js"] = { createClient: () => ({ auth: {
    signInWithPassword: ({ password }) => password === correct
      ? { data: { user, session: {} } } : { error: true },
    signOut() {},
  } }) };
  const actions = load("app/admin/actions.ts", imports);
  const target = crypto.randomUUID();
  assert.equal((await actions.createInviteLink(target)).ok, false);
  assert.equal((await actions.deleteUser(target)).ok, false);
  assert.equal((await actions.setUserRole(target, "admin")).ok, false);
  assert.equal((await actions.setUserRole(target, "admin", target)).ok, false);
  assert.equal(calls.length, 2);
  assert.equal((await actions.setUserRole(target, "admin", correct)).ok, true);
  assert.equal(calls[2], "admin");
  assert.equal((await actions.setUserRole(target, "author")).ok, false);
});

test("verified password session still opens the dashboard without a Discord link", async () => {
  const { auth, imports, db, user, rows } = fixture([], "author");
  rows.discord_links.length = 0;
  imports["@/utils/supabase/server"].createClient = () => ({
    ...db, auth: { getUser: () => ({ data: { user } }) },
  });
  assert.equal((await auth.requireUser()).id, user.id);
  assert.equal((await auth.teamIdentity()).discord, false);
});

test("OAuth start enforces origin, rate limit and minimal scopes", async () => {
  const { imports, discord } = fixture();
  imports["next/server"] = await import("next/server.js");
  const { POST } = load("app/auth/discord/route.ts", imports);
  const request = {
    nextUrl: new URL("https://example.test/auth/discord"),
    headers: new Headers({ origin: "https://other.test" }),
  };
  assert.equal((await POST(request)).status, 403);
  request.headers.set("origin", request.nextUrl.origin);
  const response = await POST(request);
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, "https://discord.com");
  assert.equal(location.searchParams.get("scope"), "identify guilds.members.read");
  const cookie = response.cookies.get(discord.stateName);
  assert.equal(cookie.httpOnly, true);
  assert.equal(location.searchParams.get("state"), discord.hash(cookie.value));
  for (let i = 1; i < 20; i++) assert.equal((await POST(request)).status, 303);
  assert.equal((await POST(request)).status, 429);
});

test("server refuses another author's edits, tag changes, uploads and deletion", async () => {
  const { imports, discord, start, rows } = fixture([], "author");
  await discord.finishDiscord(start(), null);
  const id = crypto.randomUUID();
  rows.posts = [{ id, author_id: crypto.randomUUID() }];
  imports["@/lib/slug"] = {};
  imports["@/lib/sanitize"] = {};
  const actions = load("app/dashboard/actions.ts", imports);
  for (const action of ["savePost", "setPostTags", "publishPost", "unpublishPost", "deletePost"]) {
    await assert.rejects(actions[action](id), /Post not found/);
  }
  await assert.rejects(actions.prepareImage("png", id), /Post not found/);
});

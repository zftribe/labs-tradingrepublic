import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";

// Compile actual server modules with the project's TypeScript. Inject only
// request boundaries, storage and provider responses. No network or real env.
function load(file, imports, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, Buffer, URL, URLSearchParams, AbortSignal, Response,
    require(name) {
      assert.ok(name in imports, "Unexpected dependency " + name);
      return imports[name];
    },
    process: { env: {
      SUPABASE_SERVICE_ROLE_KEY: "fixture", NEXT_PUBLIC_SITE_URL: "https://example.test",
      DISCORD_CLIENT_ID: crypto.randomUUID(), DISCORD_CLIENT_SECRET: crypto.randomUUID(),
    } },
    ...globals,
  });
  return exports;
}

function fixture(roles = [], role = null) {
  let now = Date.now();
  const Clock = class extends Date { static now() { return now; } };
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
    rpc(name, { p_bucket, p_limit } = {}) {
      if (name === "discord_verified_at") return { data: new Date().toISOString() };
      assert.equal(name, "discord_take");
      used.set(p_bucket, (used.get(p_bucket) ?? 0) + 1);
      return { data: used.get(p_bucket) <= p_limit };
    },
    from(table) {
      assert.ok(table in rows);
      let results = rows[table];
      return {
        delete() { return { eq(field, value) { rows[table] = results.filter(r => r[field] !== value); return {}; } }; },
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
    Clock, "node:crypto": crypto, "server-only": {}, react: { cache: fn => fn },
    "next/headers": { cookies: () => ({
      get: name => cookies.get(name), set: (name, value, options) => cookies.set(name, { value, options }),
      delete: name => cookies.delete(name),
    }) },
    "next/navigation": { redirect(path) { throw new Error(path); } },
    "next/cache": { revalidatePath() {} },
    "@/lib/preview": { PREVIEW: false },
    "@/utils/supabase/admin": { createAdminClient: () => db },
    "@/utils/supabase/server": { createClient: () => ({ ...db, auth: { getUser: () => ({ data: {} }) } }) },
  };
  imports["@/lib/stats/marker"] = load("lib/stats/marker.ts", imports);
  const discord = load("lib/discord.ts", imports, {
    Date: Clock,
    fetch(url, options) {
      calls.push(url);
      assert.equal(options.cache, "no-store");
      if (url.endsWith("/oauth2/token")) return Response.json({ access_token: provider });
      assert.equal(options.headers.Authorization, "Bearer " + provider);
      if (url.endsWith("/users/@me")) return Response.json({ id });
      assert.ok(url.endsWith("/users/@me/guilds/605759828530561059/member"));
      if (roles instanceof Error) throw roles;
      if (typeof roles === "number") return new Response(null, { status: roles });
      return Response.json({ roles });
    },
  });
  imports["@/lib/discord"] = discord;
  const auth = load("lib/auth.ts", imports);
  imports["@/lib/auth"] = auth;
  function start(intent = "login", code = crypto.randomUUID()) {
    const pending = [intent, now + 60000, discord.nonce()].join(".");
    cookies.set(discord.stateName, { value: pending });
    return new URLSearchParams({ state: discord.hash(pending), code });
  }
  return { advance: ms => { now += ms; }, discord, rows, start, calls, db, user, auth, imports, provider, cookies };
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
  imports["@/lib/confirm-admin"] = load("lib/confirm-admin.ts", imports);
  imports["@/app/dashboard/actions"] = {};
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
  const { POST } = load("app/auth/discord/route.ts", imports, { Date: imports.Clock });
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

test("D1 forged cookies and headers cannot replace a database confirmation", async () => {
  const { imports, discord, start, rows, cookies, db } = fixture([], "admin");
  await discord.finishDiscord(start(), null);
  const id = crypto.randomUUID();
  rows.posts = [{ id, author_id: crypto.randomUUID(), access: "public", status: "published" }];
  cookies.set("confirmed", { value: "true" });
  imports["next/headers"].headers = () => new Headers({ "x-confirmed": "true", "x-post-id": id });
  imports["@/lib/research/types"] = load("lib/research/types.ts", imports);
  for (const dep of ["research/images", "slug", "sanitize", "confirm-admin"]) imports["@/lib/" + dep] = {};
  let checks = 0;
  db.rpc = (name, args) => {
    assert.equal(name, "discord_post_confirmed");
    assert.equal(args.p_digest, rows.discord_sessions[0].digest);
    assert.equal(args.p_post, id);
    assert.equal(args.p_verified_at, null);
    checks++;
    return { data: false };
  };
  const actions = load("app/dashboard/actions.ts", imports);
  const result = await actions.savePost(id, { access: "public", confirmed: true });
  assert.match(result.error, /Confirm your current Labs password/);
  assert.equal(checks, 1);
});

test("server refuses another author's edits, tag changes, uploads and deletion", async () => {
  const { imports, discord, start, rows } = fixture([], "author");
  await discord.finishDiscord(start(), null);
  const id = crypto.randomUUID();
  rows.posts = [{ id, author_id: crypto.randomUUID() }];
  imports["@/lib/research/types"] = { researchClient: db => db };
  imports["@/lib/research/images"] = {};
  imports["@/lib/slug"] = {};
  imports["@/lib/sanitize"] = {};
  imports["@/lib/confirm-admin"] = {};
  const actions = load("app/dashboard/actions.ts", imports);
  for (const action of ["savePost", "setPostTags", "publishPost", "unpublishPost", "deletePost"]) {
    await assert.rejects(actions[action](id), /Post not found/);
  }
  await assert.rejects(actions.prepareImage("png", id), /Post not found/);
});

test("research intent checks actual roles even for linked accounts and rejects names", async () => {
  const { discord, start, user, rows } = fixture(["Citizen", "Eternals"], "admin");
  assert.equal(await discord.finishDiscord(start("/research"), user.id), "/citizen");
  assert.equal(await discord.researchAccess(), "role");
  assert.equal(rows.discord_sessions.length, 0);
  assert.equal(rows.discord_links.length, 1);
  for (const input of ["//example.test", "/research/../admin", "/dashboard", "/research/%2f"]) {
    assert.equal(discord.researchPath(input), null);
  }
});

test("long article slugs preserve reader intent within the state cookie budget", async () => {
  const { discord, start } = fixture(["857483565646348288"]);
  const path = "/research/" + "a".repeat(300);
  assert.equal(await discord.finishDiscord(start(path), null), path);
  assert.equal(discord.researchPath(path + "b".repeat(3000)), "/research");
});

test("edited reader cookie, revoked row and expired database session fail closed", async () => {
  const { discord, start, cookies, rows } = fixture(["857483565646348288"]);
  await discord.finishDiscord(start("/research/note"), null);
  const cookie = cookies.get("labs-reader");
  assert.equal(cookie.options.maxAge, 3600);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(await discord.researchAccess(), "member");
  const original = cookie.value;
  cookie.value = (original[0] === "0" ? "1" : "0") + original.slice(1);
  // Even if the digest matches, a forged envelope cannot pass.
  rows.discord_sessions[0].digest = discord.hash(cookie.value);
  assert.equal(await discord.researchAccess(), "visitor");
  cookie.value = original;
  assert.equal(await discord.researchAccess(), "visitor");
  rows.discord_sessions[0].digest = discord.hash(original);
  rows.discord_sessions[0].expires_at = new Date(0).toISOString();
  assert.equal(await discord.researchAccess(), "visitor");
});

test("after an hour renewal requests no prompt and a lost role locks the old session", async () => {
  const roles = ["1042025686841430057"];
  const { discord, start, imports, advance, cookies, calls, rows } = fixture(roles);
  assert.equal(await discord.finishDiscord(start("/research/note"), null), "/research/note");
  advance(3599999);
  assert.equal(await discord.researchAccess(), "member");
  advance(1);
  assert.equal(await discord.researchAccess(), "renew");
  cookies.delete("labs-reader");
  assert.equal(await discord.researchAccess(), "renew");
  roles.length = 0;
  imports["next/server"] = await import("next/server.js");
  const { POST } = load("app/auth/discord/route.ts", imports, { Date: imports.Clock });
  const result = await POST({
    nextUrl: new URL("https://example.test/auth/discord?next=/research/note&renew=1"),
    headers: new Headers({ origin: "https://example.test" }),
  });
  const location = new URL(result.headers.get("location"));
  assert.equal(location.searchParams.get("prompt"), "none");
  cookies.set(discord.stateName, result.cookies.get(discord.stateName));
  location.searchParams.set("code", crypto.randomUUID());
  assert.equal(await discord.finishDiscord(location.searchParams, null), "/citizen");
  assert.equal(await discord.researchAccess(), "role");
  assert.equal(calls.length, 6);
  assert.equal(rows.discord_sessions.length, 1);
});

for (const outcome of ["login_required", "access_denied", "outage", "cookies blocked", "reader cookie blocked"]) {
  test("silent renewal ends at manual login after one try: " + outcome, async () => {
    const { imports, discord, cookies, calls } = fixture(outcome === "outage" ? 503 : ["857483565646348288"]);
    imports["next/server"] = await import("next/server.js");
    imports["react/jsx-runtime"] = jsx;
    imports["next/image"] = { default: () => null };
    imports["@/components/sign-in-card"] = load("components/sign-in-card.tsx", imports);
    imports["./login-form"] = { LoginForm: () => null };
    imports["next/font/google"] = { Manrope: () => ({}), Cormorant_Garamond: () => ({}) };
    imports["lucide-react"] = { LockKeyhole: () => null };
    imports["@/components/editorial-chrome"] = { EditorialChrome: ({ children }) => children };
    imports["@/components/editorial.module.css"] = { default: {} };
    imports["@/utils/supabase/public"] = { createPublicClient: () => ({
      from() { return this; }, select() { return this; }, order() { return { data: [] }; },
    }) };
    let attempts = 0;
    // Replay the mounted effect as in development Strict Mode.
    imports.react = {
      Suspense: ({ children }) => children,
      useRef: value => ({ current: value ?? { submit() { attempts++; } } }),
      useEffect(fn) { fn(); fn(); },
    };
    imports["@/components/renew-research"] = load("components/renew-research.tsx", imports);
    const section = load("app/research/page.tsx", imports);
    const { POST } = load("app/auth/discord/route.ts", imports);
    const { GET } = load("app/auth/discord/callback/route.ts", imports);
    const hint = { value: "renew" };
    cookies.set("labs-research", hint);
    const element = await section.default({ searchParams: Promise.resolve({}) });
    const form = element.type(element.props);
    assert.equal(attempts, 1);
    const nextUrl = new URL(form.props.action, "https://example.test");
    const headers = new Headers({ origin: nextUrl.origin });
    const start = await POST({ nextUrl, headers, url: nextUrl.href });
    const authorize = new URL(start.headers.get("location"));
    assert.equal(authorize.searchParams.get("prompt"), "none");
    assert.equal(cookies.get("labs-research").options.maxAge, 0);
    // Even if the browser ignored that deletion, the return must be terminal.
    cookies.set("labs-research", hint);
    if (outcome !== "cookies blocked") cookies.set(discord.stateName, start.cookies.get(discord.stateName));
    const callback = new URL(authorize.searchParams.get("redirect_uri"));
    callback.searchParams.set("state", authorize.searchParams.get("state"));
    const denied = outcome === "login_required" || outcome === "access_denied";
    if (denied) callback.searchParams.set("error", outcome);
    else callback.searchParams.set("code", crypto.randomUUID());
    const response = await GET({ nextUrl: callback, headers, cookies, url: callback.href });
    assert.equal(calls.length, denied || outcome === "cookies blocked" ? 0 : 3);
    if (outcome === "reader cookie blocked") assert.ok(cookies.delete("labs-reader"));
    const target = new URL(response.headers.get("location"));
    assert.equal(target.origin, nextUrl.origin);
    assert.equal(target.pathname, outcome === "cookies blocked" ? "/login" : "/research");
    const page = target.pathname === "/login" ? load("app/login/page.tsx", imports) : section;
    const html = renderToStaticMarkup(await page.default({
      searchParams: Promise.resolve(Object.fromEntries(target.searchParams)),
    }));
    assert.equal(attempts, 1);
    assert.match(html, /<button[^>]*>Log in with Discord<\/button>/);
    assert.doesNotMatch(html, /renew=1/);
  });
}

test("missing server is distinct from provider failure and timeout", async () => {
  for (const status of [404, 503, new Error("timeout")]) {
    const { discord, start } = fixture(status);
    const result = discord.finishDiscord(start("/research"), null);
    if (status === 404) {
      assert.equal(await result, "/citizen");
      assert.equal(await discord.researchAccess(), "server");
    } else {
      await assert.rejects(result);
      assert.equal(await discord.researchAccess(), "visitor");
    }
  }
});

test("reader recheck revokes old access before callback and preserves a linked team session", async () => {
  const { discord, imports, start, cookies, rows, user } = fixture(["857483565646348288"], "author");
  await discord.finishDiscord(start(), null);
  await discord.finishDiscord(start("/research/note"), user.id);
  assert.equal(await discord.researchAccess(), "member");
  assert.equal(await discord.readerTimeLeft(), 3600000);
  const old = cookies.get("labs-reader");
  imports["next/server"] = await import("next/server.js");
  const { POST } = load("app/auth/discord/route.ts", imports);
  const response = await POST({
    nextUrl: new URL("https://example.test/auth/discord?next=/research&switch=1"),
    headers: new Headers({ origin: "https://example.test" }),
  });
  assert.equal(new URL(response.headers.get("location")).searchParams.get("prompt"), "consent");
  assert.equal(await discord.researchAccess(), "visitor");
  cookies.set("labs-reader", old);
  assert.equal(await discord.researchAccess(), "visitor");
  assert.equal((await discord.currentDiscord()).id, user.id);
  await discord.clearDiscord();
  assert.equal(rows.discord_sessions.length, 0);
});

test("sign-out retries a failed digest once", async () => {
  const { discord, cookies, db } = fixture();
  cookies.set("labs-session", { value: "sample" });
  const attempts = [];
  db.from = () => ({ delete: () => ({ eq(field, digest) {
    attempts.push([field, digest]);
    if (attempts.length === 1) throw new Error("offline");
    return {};
  } }) });
  await discord.clearDiscord();
  assert.deepEqual(attempts, Array(2).fill(["digest", discord.hash("sample")]));
});

test("sign-out expires every cookie before either delete and finishes both even on failure", async () => {
  for (const failure of ["labs-reader", "labs-session", "transient"]) {
    const { discord, cookies, db, imports } = fixture();
    const names = ["labs-reader", "labs-research", "labs-session", "labs-discord-state"];
    const attempts = [];
    let signedOut = false;
    db.from = table => ({
      delete: () => ({
        eq(field, digest) {
          attempts.push({ table, field, digest, cleared: names.every(name =>
            cookies.get(name)?.value === "" && cookies.get(name)?.options?.maxAge === 0) });
          if (failure === "transient") return attempts.length === 1 ? { error: {} } : {};
          if (digest !== discord.hash(failure)) return {};
          if (failure === "labs-session") throw new Error("offline");
          return { error: {} };
        },
      }),
    });
    imports["next/server"] = await import("next/server.js");
    imports["@/utils/supabase/server"] = { createClient: () => ({
      auth: { signOut() { signedOut = true; return {}; } },
    }) };
    const { POST } = load("app/auth/signout/route.ts", imports);
    for (const name of names) cookies.set(name, { value: name });
    const send = headers => POST(new Request("https://example.test/auth/signout", { method: "POST", headers }));
    for (const headers of [{}, { origin: "https://other.test" }]) {
      assert.equal((await send(headers)).status, 403);
      assert.equal(attempts.length, 0);
      assert.equal(signedOut, false);
      assert.equal(cookies.get("labs-session").value, "labs-session");
    }
    const response = await send({ origin: "https://example.test" });
    assert.equal(response.status, failure === "transient" ? 303 : 503);
    if (response.status === 503) assert.match(await response.text(), /sign-out is incomplete/i);
    assert.equal(signedOut, true);
    assert.deepEqual(attempts, ["labs-reader", "labs-session", failure === "transient" ? "labs-reader" : failure].map(name => ({
      table: "discord_sessions", field: "digest", digest: discord.hash(name), cleared: true,
    })));
  }
});

test("D1 team sessions last eight hours and Disconnect removes the link and session cookie", async () => {
  const { discord, start, imports, rows, cookies, auth } = fixture([], "admin");
  await discord.finishDiscord(start(), null);
  assert.equal(cookies.get("labs-session").options.maxAge, 28800);
  assert.equal(Date.parse(rows.discord_sessions[0].expires_at) - imports.Clock.now(), 28800000);
  const { disconnectDiscord } = load("app/dashboard/account/actions.ts", imports);
  await assert.rejects(disconnectDiscord(), /login/);
  assert.equal(rows.discord_links.length, 0);
  assert.equal(cookies.get("labs-session").options.maxAge, 0);
  await assert.rejects(auth.requireUser(), /login/);
});

test("local next paths for both sign-in destinations", () => {
  const { safeNext } = load("lib/safe-redirect.ts", {});
  for (const fallback of ["/dashboard", "/accept-invite"]) {
    for (const value of ["\t", "\n", "\r", "\\", "/", "%09", "%0A", "%0d", "%5C", "%2f"]) {
      assert.equal(safeNext("/" + value, fallback), fallback);
    }
    assert.equal(safeNext("/notes/../posts?q=one#two", fallback), "/posts?q=one#two");
  }
});

test("research login excludes linked visitors without issuing a team session", async () => {
  for (const role of ["admin", "author", null]) {
    for (const eligible of [true, false]) {
      const { discord, start, cookies } = fixture(eligible ? ["857483565646348288"] : [], role);
      assert.equal(await discord.finishDiscord(start("/research"), null), eligible ? "/research" : "/citizen");
      assert.equal(await discord.currentDiscord(), null);
      assert.equal(await discord.researchAccess(), eligible ? "member" : "role");
      const marker = cookies.get("labs_skip");
      assert.equal(marker?.value, role ? crypto.createHmac("sha256", "fixture").update("labs-skip:v1").digest("hex") : undefined);
      if (role) assert.equal(marker.options.maxAge, 34560000);
    }
  }
});

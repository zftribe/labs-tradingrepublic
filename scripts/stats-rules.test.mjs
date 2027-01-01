import test from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const origin = "https://example.test";
const post = { path: "/posts/story", from: "discord", host: "www.facebook.com" };
const id = crypto.randomUUID();

// Exercise POST and the production rules together, replacing only the session,
// database, environment and clock. A rejected request must never reach a write.
function compile(path) {
  return ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
const rules = compile("lib/stats/rules.ts");
const route = compile("app/api/view/route.ts");

function fixture(team = null, errors = null, failEndOnly = false, access = "visitor") {
  const writes = [];
  let lookups = 0;
  let time = Date.UTC(2025, 0, 1);
  const imports = {
    "node:crypto": crypto, "server-only": {},
    "@/lib/discord": { researchAccess: () => access },
    "@/lib/auth": { teamIdentity: async () => { lookups++; return team; } },
    "@/lib/stats/store": { recordEvent: async event => {
      if (errors && (!failEndOnly || event.kind === "end")) throw Error("private failure");
      if (event.slug === "missing") return null;
      writes.push(structuredClone(event));
      return event.kind === "end" ? "counted" : id;
    } },
  };
  function load(code) {
    const exports = {};
    runInNewContext(code, {
      console: { error: (...args) => errors?.push(args) }, exports, URL, Request, Response, Buffer, TextDecoder, TextEncoder,
      Date: class extends Date { static now() { return time; } },
      process: { env: { SUPABASE_SERVICE_ROLE_KEY: crypto.randomUUID() } },
      require(name) {
        assert.ok(name in imports, name);
        return imports[name];
      },
    });
    return exports;
  }
  imports["@/lib/stats/marker"] = load(compile("lib/stats/marker.ts"));
  imports["@/lib/stats/rules"] = load(rules);
  const { POST } = load(route);
  function send(body = post, headers = {}) {
    return POST(new Request(origin + "/api/view", {
      method: "POST", body: JSON.stringify(body),
      headers: {
        origin, "content-type": "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64)",
        "x-vercel-ip-country": "PH", "x-vercel-forwarded-for": "192.0.2.1",
        ...headers,
      },
    }));
  }
  return { send, writes, expire: () => { access = "renew"; }, advance: ms => { time += ms; },
    lookups: () => lookups, signOut: () => { team = null; } };
}

const research = { path: "/research/story" };
test("research requires a reader even with a forged members flag", async () => {
  for (const access of ["visitor", "role", "server", "renew"]) {
    const { send, writes } = fixture(null, null, false, access);
    await send({ ...research, members: true });
    assert.deepEqual(writes, []);
    await send({ ...post, members: true });
    assert.equal(writes[0].members, undefined);
  }
});

test("missing, locked and skipped replies are indistinguishable", async () => {
  const reader = fixture(null, null, false, "member");
  for (const response of [await reader.send({ path: "/research/missing" }),
    await reader.send({ path: "/posts/missing" }), await fixture().send(research),
    await reader.send(research, { "user-agent": "Googlebot" })]) {
    assert.deepEqual([response.status, await response.text()], [204, ""]);
  }
});

test("research completion rechecks the session and signed audience", async () => {
  const { send, writes, advance, expire } = fixture(null, null, false, "member");
  const { code } = await (await send(research)).json();
  assert.equal(writes[0].members, true);
  advance(6000);
  await send({ code: code.slice(2) });
  assert.equal(writes.length, 1);
  await send({ code });
  assert.deepEqual(writes[1], { kind: "end", id, visitor: writes[0].visitor, members: true });
  expire();
  await send({ code });
  assert.equal(writes.length, 2);
});

test("team with a reader session still skips research", async () => {
  const { send, writes } = fixture({ id: crypto.randomUUID() }, null, false, "member");
  const res = await send(research, { cookie: "labs-session=example" });
  assert.equal(res.status, 204);
  assert.deepEqual(writes, []);
});

test("forged country, author, title and visitor never enter the write", async () => {
  const { send, writes } = fixture();
  const forged = { country: "US", author: "fake", authorId: crypto.randomUUID(), title: "forged", visitor: "a".repeat(64) };
  const res = await send({ ...post, ...forged });
  assert.equal(res.status, 200);
  const visitor = writes[0].visitor;
  assert.match(visitor, /^[a-f0-9]{64}$/);
  assert.notEqual(visitor, forged.visitor);
  assert.deepEqual(writes, [{ kind: "post", slug: "story", source: "discord", device: "computer", country: "PH", visitor }]);
  await send();
  assert.equal(writes[1].visitor, visitor);
});

for (const [reason, headers] of Object.entries({
  bot: { "user-agent": "Googlebot/2.1" },
  automated: { "user-agent": "Mozilla/5.0 HeadlessChrome/123" },
  prefetch: { purpose: "prefetch" },
  origin: { origin: "https://example.test.invalid" },
})) {
  test("ignore " + reason, async () => {
    const { send, writes } = fixture();
    await send(post, headers);
    assert.deepEqual(writes, []);
  });
}

for (const name of ["__Host-labs-session", "labs-session", "sb-example-auth-token", "sb-example-auth-token.0"]) {
  test("verified team session issues a signed exclusion surviving sign-out via " + name, async () => {
    const { send, writes, lookups, signOut } = fixture({ id: crypto.randomUUID(), discord: name.includes("labs") });
    const response = await send(post, { cookie: "other=1; " + name + "=example" });
    assert.equal(lookups(), 1);
    assert.deepEqual(writes, []);
    const cookie = response.headers.get("set-cookie");
    assert.match(cookie, /^labs_skip=[a-f0-9]{64};/);
    assert.match(cookie, /Max-Age=[1-9]/i);
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /Secure/i);
    signOut();
    const [marker] = cookie.split(";");
    await send(post, { cookie: marker });
    assert.deepEqual(writes, [], "the server-issued cookie excludes later views");
    await send(post, { cookie: marker.slice(0, -1) + (marker.endsWith("a") ? "b" : "a") });
    assert.equal(writes.length, 1, "modified cookie cannot exclude a view");
    assert.equal(lookups(), 1);
  });
}

test("a reader session is checked and counted without setting an exclusion", async () => {
  // teamIdentity resolves to null for a signed-in reader.
  const { send, writes, lookups } = fixture(null);
  const response = await send(post, { cookie: "__Host-labs-session=reader" });
  assert.equal(lookups(), 1);
  assert.equal(writes.length, 1);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("no session and forged exclusions count without any identity lookup", async () => {
  const { send, writes, lookups } = fixture();
  for (const headers of [{}, { cookie: "other=1; labs_skip=1" }, { cookie: "labs_skip=" + "a".repeat(64) }]) {
    const response = await send(post, headers);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.equal(lookups(), 0);
  assert.equal(writes.length, 3);
});

test("valid JSON above the byte limit without a Content-Length is rejected", async () => {
  const { send, writes } = fixture();
  await send({ ...post, padding: "a".repeat(1024) });
  assert.deepEqual(writes, []);
});

test("internal pages and unrecognized paths are excluded", async () => {
  const { send, writes } = fixture();
  for (const path of ["/admin", "/dashboard", "/missing", "/posts/story/edit", "//other.test/"]) {
    await send({ ...post, path });
  }
  assert.deepEqual(writes, []);
});

test("invalid tags fall back to host groups without storing queries or URLs", async () => {
  const { send, writes } = fixture();
  for (const [host, source] of [["www.facebook.com", "facebook"], ["google.com", "search"],
    ["facebook.com.invalid", "other"], ["", "hidden"]]) {
    await send({ path: "/search", from: "arbitrary", host, q: "private words" });
    const event = writes.at(-1);
    assert.equal(event.source, source);
    assert.equal(event.kind, "search");
    assert.equal(event.slug, "");
    assert.doesNotMatch(JSON.stringify(event), /private words|arbitrary|\.com/);
  }
});

test("only an intact view code inside its reading window reaches end processing", async () => {
  const { send, writes, advance } = fixture();
  const { code } = await (await send()).json();
  assert.ok(code);
  await send({ code });
  assert.equal(writes.length, 1, "too soon");
  advance(6000);
  await send({ code: code.slice(0, -1) + (code.endsWith("a") ? "b" : "a") });
  assert.equal(writes.length, 1, "forged");
  await send({ code });
  assert.deepEqual(writes[1], { kind: "end", id, visitor: writes[0].visitor });
  advance(7200000);
  await send({ code });
  assert.equal(writes.length, 2, "expired");
});

// Drive the actual effect with explicit lifecycle events. No DOM rendering,
// browser, real network requests, or wall-clock sleeps.
test("visibility, client navigation and short-post reading", async () => {
  const document = Object.assign(new EventTarget(), {
    referrer: "https://www.facebook.com/private", visibilityState: "hidden", prerendering: false,
    querySelectorAll: () => [{ getAttribute: () => marker }],
  });
  const requests = [], timers = new Map(), landed = { current: null };
  let path = post.path, marker = "story", cleanup, intersect;
  const imports = {
    react: { useRef: () => landed, useEffect: effect => { cleanup = effect(); } },
    "next/navigation": { usePathname: () => path, useSearchParams: () => new URLSearchParams(path === post.path ? "from=discord" : "") },
  };
  const exports = {};
  runInNewContext(compile("components/view-counter.tsx"), {
    URL, exports, require: name => imports[name], document, navigator: {}, location: { hostname: "example.test" },
    window: {
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class {
      constructor(fn) { intersect = fn; }
      observe() {}
      disconnect() { intersect = undefined; }
    },
    async fetch(url, options) {
      requests.push(JSON.parse(options.body));
      return Response.json({ code: "accepted" });
    },
  });
  async function fire(ms) {
    assert.deepEqual([...timers.values()], [ms]);
    const [fn] = timers.keys();
    timers.delete(fn);
    fn();
    await new Promise(resolve => setImmediate(resolve));
  }
  function visibility(state) {
    document.visibilityState = state;
    document.dispatchEvent(new Event("visibilitychange"));
  }
  exports.ViewCounter();
  assert.equal(timers.size, 0);
  document.prerendering = true;
  visibility("visible");
  assert.equal(timers.size, 0);
  document.prerendering = false;
  document.dispatchEvent(new Event("prerenderingchange"));
  assert.deepEqual([...timers.values()], [1000]);
  visibility("hidden");
  assert.equal(timers.size, 0);
  visibility("visible");
  await fire(1000);
  visibility("hidden");
  visibility("visible");
  assert.equal(intersect, undefined);
  await fire(5100);
  intersect([{ isIntersecting: false }]);
  assert.equal(requests.length, 1);
  intersect([{ isIntersecting: true }]);
  assert.equal(intersect, undefined);
  assert.deepEqual(requests[1], { code: "accepted" });
  visibility("hidden");
  visibility("visible");
  assert.equal(timers.size, 0);
  cleanup();
  path = "/posts/next";
  exports.ViewCounter();
  assert.equal(timers.size, 0, "stale marker");
  cleanup();
  marker = "next";
  exports.ViewCounter();
  await fire(1000);
  assert.deepEqual(requests.at(-1), { path, host: post.host, from: "discord" });
  assert.deepEqual(requests.map(r => r.path), [post.path, undefined, path]);
  cleanup();
  path = "/research/next";
  exports.ViewCounter();
  await fire(1000);
  assert.equal(requests.at(-1).path, path);
  await fire(5100);
  intersect([{ isIntersecting: true }]);
  assert.deepEqual(requests.at(-1), { code: "accepted" });
  cleanup();
  assert.equal(timers.size, 0);
});

test("self referrer is hidden on reload", async () => {
  const { send, writes } = fixture();
  await send({ path: "/", host: "example.test" });
  assert.equal(writes[0].source, "hidden");
  await send({ path: "/", host: "example.test", from: "discord" });
  assert.equal(writes[1].source, "hidden");
});

test("country Google domains and exact Android packages", async () => {
  const { send, writes } = fixture();
  for (const [source, hosts] of Object.entries({
    search: ["google.com.sg", "google.ae", "www.google.co.uk", "com.google.android.googlequicksearchbox"],
    facebook: ["com.facebook.katana", "com.facebook.lite", "com.facebook.orca"],
    other: ["notgoogle.com", "google.evil.com", "google.co.uk.invalid", "x.com.facebook.katana"],
  })) for (const host of hosts) {
    await send({ path: "/", host });
    assert.equal(writes.at(-1).source, source, host);
  }
});

test("failed writes emit only a fixed word once a minute", async () => {
  const errors = [];
  const { send, advance } = fixture(null, errors);
  await send({ path: "/admin" });
  assert.deepEqual(errors, []);
  assert.equal((await send()).status, 204);
  advance(59999);
  await send();
  assert.deepEqual(errors, [["view"]]);
  advance(1);
  await send();
  assert.deepEqual(errors, [["view"], ["view"]]);
});

test("completion errors are distinguishable without logging the receipt", async () => {
  const errors = [];
  const { send, advance } = fixture(null, errors, true);
  const { code } = await (await send()).json();
  advance(5100);
  await send({ code });
  assert.deepEqual([...errors], [["completion"]]);
});

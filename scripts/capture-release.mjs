// From repo root: node scripts/capture-release.mjs <output directory>
// TR_LABS_TEST_PLAYWRIGHT points to installed Playwright. TR_LABS_FONT_CACHE
// points to an existing Labs Turbopack .next/dev/static directory on this drive.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, parse, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(import.meta.url);
const host = "127.0.0.1";
const membership = "https://www.tradingrepublic.io/#membership";
const author = randomUUID();
const profiles = [
  { id: author, display_name: "Sample Writer", role: "author" },
  { id: randomUUID(), display_name: "Sample Editor", role: "admin" },
];
const now = new Date().toISOString();
const post = {
  id: randomUUID(), author_id: author, slug: "weekly-notes", title: "Weekly market notes",
  access: "members", status: "published", published_at: now, updated_at: now,
  excerpt: "Three charts to watch this week.", cover_image_url: null,
  content_html: "<p>Full research commentary for readers.</p>",
  content_json: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Full research commentary for readers." }] }] },
};
const publicPost = {
  ...post, id: randomUUID(), slug: "public-notes", access: "public",
  content_html: '<p><img src="/tr-logo.png"></p>',
  content_json: { type: "doc", content: [{ type: "image", attrs: { src: "/tr-logo.png" } }] },
};
const key = randomUUID();
const payload = randomBytes(32).toString("hex") + "." + (Date.now() + 3600000);
const reader = payload + "." + createHmac("sha256", key).update("reader:" + payload).digest("hex");
const hash = value => createHash("sha256").update(value).digest("hex");
let prior = false;

function report(args) {
  const days = Array.from({ length: Number(args.p_range) }, (_, i) => ({
    day: new Date(Date.now() - (args.p_range - i - 1) * 86400000).toISOString().slice(0, 10),
    views: 1 + i % 7, imported: false,
  }));
  const views = days.reduce((n, d) => n + d.views, 0);
  const row = {
    id: post.id, title: post.title, slug: post.slug, status: post.status, access: post.access,
    publishedAt: now, authorId: author, authorName: profiles[0].display_name,
    views, viewsAll: 350, visitors: 85, readEnd: 30,
  };
  return {
    nativePostViews: args.p_scope === "site" ? views : null,
    days, countingSince: days[0].day, hasPostImports: false, postsComparable: true,
    totals: { views, visitors: 85, readEnd: 30 }, newPosts: 1, previousNewPosts: 2,
    previous: prior ? { views: 160, visitors: 100, readEnd: 40 } : null,
    sources: [{ key: "discord", views }], devices: [{ key: "phone", views }],
    countries: [{ key: "PH", views }],
    ...(args.p_scope === "post" ? { post: row } : { posts: [row] }),
  };
}

// Serve only synthetic data. No production session, provider or database.
async function fixture(req, res) {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  function send(data) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  }
  if (pathname === "/auth/v1/admin/users") {
    return send({ users: profiles.map(p => ({ id: p.id, email: p.role + "@example.test", last_sign_in_at: now })) });
  }
  if (pathname === "/rest/v1/rpc/stats_report") {
    let body = "";
    for await (const chunk of req) body += chunk;
    return send(report(JSON.parse(body)));
  }
  if (pathname === "/rest/v1/rpc/stats_authors") {
    return send(profiles.map(p => ({ ...p, name: p.display_name, published: 1, drafts: 0, views: 115 })));
  }
  // The public editor may autosave when Tiptap normalizes its image node.
  const publicEditor = pathname === "/rest/v1/posts" && searchParams.get("id") === "eq." + publicPost.id;
  if (publicEditor && req.method === "PATCH") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const update = JSON.parse(body);
    if ("access" in update || searchParams.get("access") !== "eq.public") return res.writeHead(409).end();
    return send({ id: publicPost.id });
  }
  const tables = {
    profiles, posts: [publicEditor ? publicPost : post], post_tags: [],
    research_listing: [{ slug: post.slug, title: post.title, published_at: now, excerpt: post.excerpt }],
    discord_sessions: [
      ...profiles.map(p => ({ digest: hash(p.role), link_id: p.id })),
      { digest: hash(reader), link_id: null },
    ],
    discord_links: profiles.map(p => ({ id: p.id, profile_id: p.id })),
  };
  let rows = tables[pathname.split("/").at(-1)];
  if (!rows || req.method !== "GET") return res.writeHead(404).end();
  for (const [field, value] of searchParams) {
    if (value.startsWith("eq.")) rows = rows.filter(row => row[field] === value.slice(3));
  }
  send(req.headers.accept?.includes("object") ? rows[0] ?? null : rows);
}

async function listen(server) {
  await new Promise((ok, fail) => server.once("error", fail).listen(0, host, ok));
  return server.address().port;
}

// Next's offline font loader reads absolute paths beginning with "/".
async function offlineFonts(out) {
  if (process.env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES) return process.env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES;
  const root = resolve(process.env.TR_LABS_FONT_CACHE);
  assert.equal(parse(root).root, parse(process.cwd()).root);
  const files = await readdir(join(root, "chunks"));
  const responses = {};
  for (const [family, weights] of Object.entries({
    "Plus Jakarta Sans": "400;500;600;700;800", "DM Sans": "300;400;500;600",
    "Cormorant Garamond": "500", Manrope: "200..800",
  })) {
    const file = files.find(f => f.includes("font_google_" + family.toLowerCase().replaceAll(" ", "_") + "_") && f.endsWith(".css"));
    assert.ok(file, "Missing cached " + family);
    const css = await readFile(join(root, "chunks", file), "utf8");
    const faces = css.match(/@font-face\s*\{[^}]*\.woff2[^}]*\}/g);
    assert.ok(faces?.length);
    const url = "https://fonts.googleapis.com/css2?family=" + family.replaceAll(" ", "+") + ":wght@" + weights + "&display=swap";
    responses[url] = faces.join("\n").replace(/url\("\.\.\/media\/([^"]+)"\)/g, (_, name) =>
      "url(" + join(root, "media", name).replaceAll("\\", "/").replace(/^[A-Za-z]:/, "") + ")");
  }
  const path = join(out, "offline-fonts.json");
  await writeFile(path, JSON.stringify(responses));
  return path;
}

export function smallTargets(width, targets) {
  if (width > 820) return [];
  return targets.filter(t => t.height < 44 || (t.width < 44 && !(t.chartRow >= 44)));
}

export function verifyLandings(landings) {
  assert.deepEqual(landings, [360, 1280].map(width => ({ width, url: membership, status: 200 })));
}

async function pictures(browser, origin, out) {
  const errors = [], measurements = [], landings = [];
  for (const width of [360, 820, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 }, serviceWorkers: "block", timezoneId: "Asia/Manila",
    });
    let name = "startup", allowPlans = false, landingStatus;
    context.on("requestfailed", request => {
      const failure = [width, name, request.url(), request.failure()?.errorText];
      console.error("requestfailed", ...failure);
      errors.push(failure);
    });
    context.on("console", message => {
      if (message.type() === "error") errors.push([width, name, message.text(), message.location().url]);
    });
    context.on("weberror", event => errors.push([width, name, event.error().message]));
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (allowPlans && request.isNavigationRequest() && url.href.split("#")[0] === membership.split("#")[0]) {
        allowPlans = false;
        const response = await route.fetch({ maxRedirects: 0 });
        landingStatus = response.status();
        assert.equal(landingStatus, 200, request.url());
        return route.fulfill({ response });
      }
      errors.push([width, name, "Unexpected external request " + request.url()]);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    async function session(cookies = {}) {
      await context.clearCookies();
      await context.addCookies(Object.entries(cookies).map(([name, value]) => ({ name, value, url: origin, httpOnly: true })));
    }
    async function visit(label, path, expected) {
      name = label;
      const response = await page.goto(origin + path, { waitUntil: "load" });
      assert.equal(response?.status(), 200, label);
      assert.equal(page.url(), origin + path);
      await page.getByText(expected, { exact: false }).first().waitFor();
    }
    async function shot(label = name) {
      name = label;
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map(img => img.decode()));
      });
      await page.waitForTimeout(500);
      if (["citizen-role", "citizen-server", "locked", "open"].includes(label)) {
        assert.equal(await page.locator("header img").first().getAttribute("loading"), "eager");
      }
      const targets = await page.evaluate(() => {
        const controls = document.querySelectorAll("a[href],button,summary,input,select,textarea,[role=button],[role=combobox]");
        return [...controls].flatMap(el => {
          if (el.closest("details:not([open])") && !el.closest("summary")) return [];
          const box = el.getBoundingClientRect();
          if (!box.width || !box.height || getComputedStyle(el).visibility === "hidden") return [];
          return [{ label: el.ariaLabel || el.title || el.innerText?.trim().slice(0, 60) || el.id || el.tagName,
            width: box.width, height: box.height,
            chartRow: el.matches('[role="group"][aria-label="Daily views"] > button')
              ? el.parentElement.getBoundingClientRect().height : null }];
        });
      });
      const small = smallTargets(width, targets);
      if (small.length) errors.push([width, label, "Targets below 44px", small]);
      measurements.push({ width, label, targets, small });
      console.log(width, label, small.length, "below 44px");
      await page.screenshot({ path: join(out, width + "-" + label + ".png"), fullPage: true });
      if (width <= 820 && targets.some(t => t.chartRow !== null)) {
        const bars = page.locator('[role="group"][aria-label="Daily views"] > button');
        await bars.first().focus();
        for (const [key, index] of [["ArrowRight", 1], ["ArrowLeft", 0]]) {
          await page.keyboard.press(key);
          if (!await bars.nth(index).evaluate(el => el === document.activeElement)) {
            errors.push([width, label, "Chart focus failed " + key]);
          }
        }
      }
      const issues = page.locator('nextjs-portal [data-has-issues="true"], nextjs-portal [aria-label="Open issues overlay"]:visible, nextjs-portal [data-nextjs-dialog-overlay]:visible');
      if (await issues.count()) errors.push([width, label, "Next issue badge or overlay"]);
      await writeFile(join(out, "checks.json"), JSON.stringify({ measurements, errors, landings }, null, 2));
    }

    await visit("login", "/login", "Sign in to Labs");
    assert.equal(await page.locator("#email").isVisible(), false);
    await shot();
    await page.locator("summary").click();
    await page.locator("#password").waitFor();
    await shot("login-open");
    await visit("backup", "/login?error=discord", "Discord sign-in failed");
    await page.locator("summary").click();
    await page.locator("#email").waitFor();
    await shot();

    for (const hint of ["role", "server"]) {
      await session({ "labs-research": hint });
      await visit("citizen-" + hint, "/citizen", hint === "role" ? "See membership plans" : "Join the Discord server");
      await shot();
      if (hint === "role" && width !== 820) {
        const plans = page.getByRole("link", { name: "See membership plans" });
        assert.equal(await plans.getAttribute("href"), membership);
        allowPlans = true;
        const [popup] = await Promise.all([page.waitForEvent("popup"), plans.click()]);
        await popup.waitForURL(membership, { waitUntil: "commit" });
        assert.equal(popup.url(), membership);
        assert.equal(allowPlans, false);
        landings.push({ width, url: popup.url(), status: landingStatus });
        console.log(width, "Membership landing", popup.url());
        await popup.close();
      }
    }
    for (const member of [false, true]) {
      await session(member ? { "labs-reader": reader } : {});
      await visit(member ? "research-member" : "research-visitor", "/research", post.title);
      await page.getByText(member ? "Sign out" : "Log in with Discord").first().waitFor();
      await shot();
      await visit(member ? "open" : "locked", "/research/" + post.slug, member ? "Full research commentary" : "Members only");
      assert.equal(await page.locator("[data-article-end]").count(), Number(member));
      await shot();
    }
    await session({ "labs-session": "admin" });
    for (prior of [false, true]) {
      await visit(prior ? "overview-prior" : "overview", "/admin", "Views per day");
      await page.getByText(/30 of \d+ post views/).waitFor();
      assert.equal((await page.locator("main").innerText()).includes("30 days before"), prior);
      await shot();
    }
    await visit("overview-60", "/admin?days=60", "Views per day");
    await shot();
    await visit("all-posts", "/admin/posts", post.title);
    await shot();
    await visit("authors", "/admin/authors", "Sample Writer");
    await shot();
    await page.getByText("Add an author").click();
    await shot("invite-author");
    for (const [role, base] of [["admin", "/admin"], ["author", "/dashboard"]]) {
      await session({ "labs-session": role });
      if (role === "author") {
        await visit("my-posts", base, post.title);
        await shot();
        await visit("account", "/dashboard/account", "Your account");
        await shot();
        await visit("invite", "/accept-invite", "Welcome to Labs");
        await shot();
      }
      const detail = base + "/posts/" + post.id;
      await visit(role + "-post", detail, "Copy link for Discord");
      assert.equal(await page.getByRole("link", { name: "View", exact: true }).getAttribute("href"), "/research/" + post.slug);
      await shot();
      await visit(role + "-editor", detail + "/edit", "Who can read this post?");
      const choice = page.locator("#access");
      assert.equal(await choice.inputValue(), "members");
      await page.locator(".ProseMirror").waitFor();
      assert.equal(await page.getByRole("link", { name: "View", exact: true }).getAttribute("href"), "/research/" + post.slug);
      await shot();
      await visit(role + "-refusal", base + "/posts/" + publicPost.id + "/edit", "Who can read this post?");
      await page.locator(".ProseMirror img").first().waitFor();
      assert.equal(await choice.inputValue(), "public");
      await choice.selectOption("members");
      const refusal = "This post has public pictures. Create a members draft and upload the pictures privately.";
      await page.getByText(refusal, { exact: true }).waitFor();
      await page.waitForTimeout(1600); // Include the 1200ms editor autosave.
      assert.equal(await choice.inputValue(), "public");
      assert.deepEqual(await page.locator('#access ~ [role="alert"]:visible').allTextContents(), [refusal]);
      assert.equal(await page.locator("[data-sonner-toast]").count(), 0);
      await shot();
    }
    await context.close();
    await writeFile(join(out, "checks.json"), JSON.stringify({ measurements, errors, landings }, null, 2));
  }
  verifyLandings(landings);
  assert.deepEqual(errors, []);
}

async function run() {
  assert.ok(process.argv[2], "Supply an output directory");
  const out = resolve(process.argv[2]);
  await mkdir(out, { recursive: true });
  const fonts = await offlineFonts(out);
  const { chromium } = require(process.env.TR_LABS_TEST_PLAYWRIGHT || "playwright");
  let browser;
  const db = createServer(fixture);
  let dev;
  try {
    const port = await listen(db);
    const probe = createServer();
    const appPort = await listen(probe);
    await new Promise(ok => probe.close(ok));
    const origin = "http://" + host + ":" + appPort;
    dev = fork(new URL(import.meta.url), ["--dev", String(appPort)], {
      env: {
        ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_IGNORE_INCORRECT_LOCKFILE: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fonts,
        NEXT_PUBLIC_SUPABASE_URL: "http://" + host + ":" + port, NEXT_PUBLIC_SITE_URL: origin,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: randomUUID(), SUPABASE_SERVICE_ROLE_KEY: randomUUID(),
        DISCORD_CLIENT_ID: "example", DISCORD_CLIENT_SECRET: key, NEXT_PUBLIC_PREVIEW_MODE: "false",
      },
    });
    const until = Date.now() + 90000;
    while (true) {
      assert.ok(dev.connected && Date.now() < until, "Next did not start");
      const res = await fetch(origin + "/favicon-32.png").catch(() => null);
      if (res?.ok) break;
      await delay(500);
    }
    // Confirm the real server sees the fixture identities before taking pictures.
    for (const [cookie, expected] of [
      ["", "Members only"], ["labs-reader=" + reader, "Full research commentary"],
      ["labs-session=author", "Full research commentary"], ["labs-session=admin", "Full research commentary"],
    ]) {
      const response = await fetch(origin + "/research/" + post.slug, {
        headers: { cookie }, redirect: "error",
      });
      assert.equal(response.status, 200);
      const html = await response.text();
      assert.ok(html.includes(expected), "Unexpected research access");
      assert.equal(html.includes("data-article-end="), cookie.startsWith("labs-reader="));
    }
    console.log("Research access checks passed");
    browser = await chromium.launch();
    await pictures(browser, origin, out);
  } finally {
    await browser?.close();
    if (dev?.connected) dev.send("close");
    db.close();
  }
}

if (process.argv[2] === "--dev") {
  const cli = require.resolve("next/dist/bin/next");
  process.argv = [process.execPath, cli, "dev", "--webpack", "-H", host, "-p", process.argv[3]];
  process.on("message", message => { if (message === "close") process.emit("SIGINT"); });
  require(cli);
} else if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await run();
}

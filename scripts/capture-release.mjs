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
import { runInNewContext } from "node:vm";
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
const ago = age => new Date(Date.parse(now) - age * 86400000).toISOString();
const day = age => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila" }).format(new Date(ago(age)));
const id = randomUUID();
const storageOrigin = "https://" + host;
const cover = postId => storageOrigin + "/storage/v1/object/public/post-media/" +
  author + "/" + postId + "/" + randomUUID() + ".png";
const media = id + "/" + randomUUID() + ".png";
const src = "/api/research-media/" + media;
const intro = "Volume picked up as the index returned to last week’s high. Most of the move came in the final hour.";
const points = ["Compare the close with last week’s high.", "Check how many sectors joined the move."];
const paragraph = text => ({ type: "paragraph", content: [{ type: "text", text }] });
const heading = text => ({ ...paragraph(text), type: "heading", attrs: { level: 2 } });
const post = {
  id, author_id: author, slug: "weekly-notes", title: "A closer look at the weekly breakout",
  access: "members", status: "published", published_at: ago(6), updated_at: now,
  excerpt: "The index broke out on Friday. Did the rest of the market follow?",
  cover_image_url: cover(id),
  content_html: '<h2>Inside the move</h2><p>' + intro + '</p><img src="' + src + '" alt="Hourly volume"><h2>What to watch</h2><ul>' +
    points.map(p => "<li>" + p + "</li>").join("") + "</ul>",
  content_json: { type: "doc", content: [heading("Inside the move"), paragraph(intro),
    { type: "image", attrs: { src, alt: "Hourly volume" } }, heading("What to watch"),
    { type: "bulletList", content: points.map(p => ({ type: "listItem", content: [paragraph(p)] })) }] },
};
const titles = ["How to read a gap at the open", "The case for keeping a trading journal",
  "A quiet week for bank stocks", "What changed in the peso", "Three ways to track market breadth"];
const ages = [6, 12, 19, 28, 42, 73];
const catalog = [post, ...titles.map((title, i) => ({
  ...post, id: randomUUID(), title, slug: title.toLowerCase().replaceAll(" ", "-"),
  author_id: profiles[(i + 1) % 2].id, access: "public", published_at: ago(ages[i + 1]),
  cover_image_url: null, excerpt: null, updated_at: ago(i + 1),
  content_html: '<img src="/tr-logo.png">',
  content_json: { type: "doc", content: [{ type: "image", attrs: { src: "/tr-logo.png" } }] },
}))];
const publicPost = catalog[2];
const notes = [
  (({ slug, title, excerpt, cover_image_url, published_at }) => ({ slug, title, excerpt, cover_image_url, published_at }))(post),
  ...[
    ["When a rally in the index masks a retreat in the rest of the market", "A check on breadth across six sectors."],
    ["Volume at the close", "Where the last hour made the difference."],
    ["The first pullback", "Two signs that buyers are still active."],
  ].map(([title, excerpt], i) => ({ title, excerpt, slug: "note-" + i, published_at: ago(14 + i * 7),
    cover_image_url: i === 0 ? cover(randomUUID()) : null })),
];
const saves = [];
const charts = new Map();
export async function checkFixtureImages() {
  const ts = require("typescript");
  const { hasLocalMatch } = require("next/dist/shared/lib/match-local-pattern");
  const { hasRemoteMatch } = require("next/dist/shared/lib/match-remote-pattern");
  // Evaluate the project's actual patterns with only the fake Supabase host.
  const config = await readFile("next.config.ts", "utf8");
  const context = { exports: {}, URL, process: { env: { NEXT_PUBLIC_SUPABASE_URL: "http://" + host } } };
  runInNewContext(ts.transpileModule(config, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  const { localPatterns, remotePatterns } = context.exports.default.images;
  function check(url) {
    const allowed = url.startsWith("/") && !url.startsWith("//")
      ? hasLocalMatch(localPatterns, url)
      : hasRemoteMatch([], remotePatterns, new URL(url));
    assert.ok(allowed, "Fixture image outside next.config.ts patterns: " + url);
  }
  function checkNode(node) {
    if (node.type === "image" && node.attrs.src !== src) check(node.attrs.src);
    node.content?.forEach(checkNode);
  }
  for (const item of [...catalog, ...notes]) {
    if (item.cover_image_url) check(item.cover_image_url);
    // Only the authenticated body picture bypasses next/image.
    if (item.content_json) checkNode(item.content_json);
    for (const [, url] of (item.content_html ?? "").matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
      if (url !== src) check(url);
    }
  }
}
async function prepareCharts() {
  const sharp = require("sharp");
  for (const [path, values] of [
    [post.cover_image_url, [24, 35, 32, 38, 30, 43, 55, 51, 57, 46, 48, 39, 43, 52, 54, 62, 79, 76, 84]],
    [notes[1].cover_image_url, [70, 68, 75, 59, 62, 65, 49, 56, 51, 47, 53, 43, 39, 37, 44, 28]],
    [src, [49, 32, 28, 30, 44, 85]],
  ]) {
    const step = 1440 / values.length;
    const bars = values.map((v, i) => `<rect x="${80 + i * step}" y="${720 - 7 * v}" width="${step * .8}" height="${7 * v}" fill="${i === values.length - 1 ? "#ffb400" : "#787f91"}"/>`).join("");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="800"><rect width="100%" height="100%" fill="#171920"/>' + bars + '</svg>';
    charts.set(path, await sharp(Buffer.from(svg)).png().toBuffer());
  }
}
const key = randomUUID();
const confirmations = new Map();
const fixturePassword = randomUUID();
const payload = randomBytes(32).toString("hex") + "." + (Date.now() + 3600000);
const reader = payload + "." + createHmac("sha256", key).update("reader:" + payload).digest("hex");
const hash = value => createHash("sha256").update(value).digest("hex");
let prior = false;

export function report(args, history = prior) {
  const range = Number(args.p_range);
  const site = args.p_scope === "site";
  const start = history ? 70 : 23;
  const perDay = (i, age) => age > start || age > ages[i] ? 0 : age === ages[i] ? (i ? 65 : 382)
    : 5 + (i * 13 + age * 7) % 15;
  const sum = values => values.reduce((a, b) => a + b, 0);
  const rows = catalog.map((p, i) => {
    const total = n => sum(Array.from({ length: n }, (_, age) => perDay(i, age)));
    const views = total(range);
    return { id: p.id, title: p.title, slug: p.slug, status: p.status, access: p.access,
      publishedAt: p.published_at, authorId: p.author_id,
      authorName: profiles.find(a => a.id === p.author_id).display_name,
      views, viewsAll: total(ages[i] + 1), visitors: Math.round(views * .68), readEnd: Math.floor(total(Math.min(range, start + 1)) * .39) };
  }).filter(p => site || (args.p_scope === "post" ? p.id === args.p_post : p.authorId === args.p_caller));
  const days = Array.from({ length: range }, (_, i) => {
    const age = range - i - 1;
    const views = sum(rows.map(p => perDay(catalog.findIndex(c => c.id === p.id), age))) + (site ? age > start ? 81 + (age * 17) % 41 : 16 + age % 7 : 0);
    return { day: day(age), views, imported: age > start };
  });
  const views = sum(days.map(d => d.views));
  const native = sum(days.filter(d => !d.imported).map(d => d.views));
  const shares = entries => {
    let left = native;
    return entries.map(([key, pct], i) => {
      const views = i === entries.length - 1 ? left : Math.floor(native * pct / 100);
      left -= views;
      return { key, views };
    });
  };
  return {
    nativePostViews: site ? sum(rows.map(p => p.views)) : null,
    days, countingSince: day(start), firstPostImport: null, postsComparable: true,
    totals: { views, visitors: Math.round(native * .68), readEnd: sum(rows.map(p => p.readEnd)) },
    newPosts: rows.filter(p => p.publishedAt >= ago(29)).length, previousNewPosts: 1,
    previous: history ? { views: 1320, visitors: 840, readEnd: 316 } : null,
    sources: shares([["discord", 37], ["facebook", 26], ["search", 18], ["x", 7], ["hidden", 12]]),
    devices: shares([["computer", 41], ["phone", 59]]),
    countries: shares([["PH", 58], ["US", 13], ["SG", 9], ["AE", 7], ["CA", 5], ["other", 8]]),
    ...(args.p_scope === "post" ? { post: rows[0] } : { posts: rows }),
  };
}

// Serve only synthetic data. No production session, provider or database.
export async function fixture(req, res) {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  function send(data) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  }
  const admin = { ...profiles[1], email: "admin@example.test" };
  if (pathname === "/rest/v1/rpc/discord_take") return send(true);
  if (pathname === "/auth/v1/admin/users/" + admin.id) return send(admin);
  if (pathname === "/auth/v1/token" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const credentials = JSON.parse(body);
    if (credentials.email !== admin.email || credentials.password !== fixturePassword) {
      return res.writeHead(400).end();
    }
    return send({ user: admin, access_token: randomUUID(), refresh_token: randomUUID(),
      expires_in: 3600, token_type: "bearer" });
  }
  if (pathname === "/auth/v1/logout") return send({});
  if (pathname === "/auth/v1/admin/users") {
    return send({ users: profiles.map(p => ({ id: p.id, email: p.role + "@example.test", last_sign_in_at: now })) });
  }
  if (pathname === "/rest/v1/rpc/stats_report") {
    let body = "";
    for await (const chunk of req) body += chunk;
    return send(report(JSON.parse(body)));
  }
  if (pathname === "/rest/v1/rpc/stats_authors") {
    return send(profiles.map(p => {
      const { posts, totals } = report({ p_range: 30, p_scope: "mine", p_caller: p.id });
      return { ...p, name: p.display_name, published: posts.length, drafts: 0, views: totals.views };
    }));
  }
  if (pathname === "/rest/v1/rpc/stats_write") return send(null);
  const png = charts.get(storageOrigin + pathname);
  if (png) return res.writeHead(200, { "Content-Type": "image/png" }).end(png);
  if (pathname === "/storage/v1/object/research-media/" + media ||
      pathname === "/storage/v1/object/authenticated/research-media/" + media) {
    return res.writeHead(200, { "Content-Type": "image/png" }).end(charts.get(src));
  }
  if (pathname === "/rest/v1/posts" && req.method === "PATCH") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const update = JSON.parse(body);
    saves.push(update);
    const row = catalog.find(p => "eq." + p.id === searchParams.get("id"));
    if (!row || "access" in update || searchParams.get("access") !== "eq." + row.access) return res.writeHead(409).end();
    return send({ id: row.id });
  }
  if (pathname === "/rest/v1/rpc/discord_verified_at" && req.method === "POST") {
    return send(new Date(Date.now()).toISOString());
  }
  if (pathname === "/rest/v1/rpc/discord_post_confirmed" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const grant = JSON.parse(body);
    assert.equal(grant.p_digest, hash("admin"));
    const now = Date.now();
    if (grant.p_verified_at != null && now >= (confirmations.get(grant.p_post) ?? 0)) {
      confirmations.set(grant.p_post, Math.min(now, Date.parse(grant.p_verified_at)) + 900000);
    }
    return send(now < confirmations.get(grant.p_post));
  }
  const tables = {
    profiles, posts: catalog, post_tags: [],
    research_listing: notes,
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

export function isLocalHotUpdateAbort(origin, requestUrl, errorText) {
  if (errorText !== "net::ERR_ABORTED") return false;
  const url = new URL(requestUrl);
  return url.origin === origin && /^\/_next\/static\/webpack\/.*\.hot-update\.(json|js)$/.test(url.pathname);
}

async function pictures(browser, origin, out, covers) {
  const errors = [], measurements = [], landings = [];
  for (const width of [360, 820, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 }, serviceWorkers: "block", timezoneId: "Asia/Manila",
    });
    let name = "startup", allowPlans = false, landingStatus;
    context.on("requestfailed", request => {
      const url = request.url(), errorText = request.failure()?.errorText;
      const failure = [width, name, url, errorText];
      console.error("requestfailed", ...failure);
      if (!isLocalHotUpdateAbort(origin, url, errorText)) errors.push(failure);
    });
    context.on("console", message => {
      if (message.type() === "error") errors.push([width, name, message.text(), message.location().url]);
    });
    context.on("weberror", event => errors.push([width, name, event.error().message]));
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      // Serve only the exact covers fetched from loopback storage before startup.
      const image = url.origin === origin && url.pathname === "/_next/image"
        ? url.searchParams.get("url") : url.href;
      if (covers.has(image)) return route.fulfill({ contentType: "image/png", body: covers.get(image) });
      if (url.origin === origin) {
        return route.continue();
      }
      if (allowPlans && request.isNavigationRequest() && url.href.split("#")[0] === membership.split("#")[0]) {
        allowPlans = false;
        const response = await route.fetch({ maxRedirects: 0 });
        landingStatus = response.status();
        assert.equal(landingStatus, 200, request.url());
        return route.fulfill({ response });
      }
      console.error("Blocked host", url.host, request.url());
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

    if (width === 360) {
      await visit("home-menu", "/", "Announcements");
      await page.getByRole("button", { name: "Menu" }).click();
      await page.getByRole("link", { name: "ZFT Research" }).waitFor();
      await shot();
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
      await visit(member ? "open" : "locked", "/research/" + post.slug, member ? "Inside the move" : "Members only");
      await page.getByRole("link", { name: "ZFT Research", exact: true }).waitFor();
      assert.equal(await page.locator('article img[src^="/api/research-media/"]').count(), Number(member));
      assert.equal(await page.locator("[data-article-end]").count(), Number(member));
      await shot();
    }
    await session({ "labs-session": "admin" });
    for (prior of [false, true]) {
      await visit(prior ? "overview-prior" : "overview", "/admin", "Views per day");
      await page.getByText(/[\d,]+ of [\d,]+ post views/).waitFor();
      assert.equal((await page.locator("main").innerText()).includes("30 days before"), prior);
      await shot();
    }
    await page.locator('[aria-label="Daily views"] > button').nth(23).click();
    await page.getByRole("status").filter({ hasText: /views/ }).first().waitFor();
    await shot("chart-tapped");
    await page.getByText("Show as a table", { exact: true }).first().click();
    await page.getByRole("table", { name: "Views per day" }).waitFor();
    await shot("chart-table");
    await visit("all-time", "/admin?rank=all", "Views per day");
    assert.equal(await page.getByRole("link", { name: "All time", exact: true }).getAttribute("aria-current"), "page");
    await shot();
    await visit("overview-60", "/admin?days=60", "Views per day");
    await shot();
    await visit("all-posts", "/admin/posts", post.title);
    await shot();
    await page.getByRole("button", { name: "Unpublish " + post.title }).click();
    await page.getByRole("dialog", { name: "Confirm moderation" }).waitFor();
    await shot("admin-confirm-unpublish");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await visit("authors", "/admin/authors", "Sample Writer");
    await shot();
    const change = page.getByLabel("Change access for Sample Writer");
    await change.click();
    await page.getByTitle("Delete account").waitFor();
    await shot("author-actions");
    await change.click();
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
      saves.length = 0;
      confirmations.clear();
      async function confirmEditor(id) {
        if (role !== "admin") return;
        const dialog = page.getByRole("dialog", { name: "Confirm moderation" });
        await dialog.getByLabel("Confirm your Labs password").fill(fixturePassword);
        await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
        const until = Date.now() + 10000;
        while (!confirmations.has(id) && Date.now() < until) await delay(50);
        assert.ok(confirmations.has(id), "Admin confirmed this post");
      }
      await visit(role + "-editor", detail + "/edit", "Who can read this post?");
      await confirmEditor(post.id);
      const choice = page.locator("#access");
      assert.equal(await choice.inputValue(), "members");
      await page.locator(".ProseMirror").waitFor();
      assert.equal(await page.getByRole("link", { name: "View", exact: true }).getAttribute("href"), "/research/" + post.slug);
      await shot();
      await page.waitForTimeout(3000);
      assert.equal(saves.length, 0, "Opening must not autosave");
      await choice.selectOption("public");
      const privateRefusal = "Remove members pictures before making this post public.";
      await page.getByText(privateRefusal, { exact: true }).waitFor();
      assert.equal(await choice.inputValue(), "members");
      assert.deepEqual(await page.locator('#access ~ [role="alert"]:visible').allTextContents(), [privateRefusal]);
      assert.equal(await page.locator("[data-sonner-toast]").count(), 0);
      await shot(role + "-refusal");
      await page.locator(".ProseMirror p").first().click();
      await page.keyboard.type("x");
      await page.getByText("Saved", { exact: true }).waitFor();
      await page.waitForTimeout(1500);
      assert.equal(saves.length, 1, "One typed letter should save once");
      const typed = saves[0].content_json.content[1].content[0].text;
      assert.equal(typed.length, intro.length + 1);
      assert.ok([...typed].some((letter, i) => letter === "x" && typed.slice(0, i) + typed.slice(i + 1) === intro));
      if (width === 360 && role === "admin") {
        await page.locator(".ProseMirror").evaluate(el => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/html", '<img src="/tr-logo.png">');
          el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
        });
        const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Upload body pictures privately" });
        await toast.waitFor();
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot("pasted-picture");
        const header = await page.locator("header").first().boundingBox();
        assert.ok((await toast.boundingBox()).y >= header.y + header.height);
      }
      saves.length = 0;
      await visit(role + "-public-refusal", base + "/posts/" + publicPost.id + "/edit", "Who can read this post?");
      await confirmEditor(publicPost.id);
      await page.locator(".ProseMirror img").first().waitFor();
      await page.waitForTimeout(3000);
      assert.equal(saves.length, 0, "Public picture opened without a save");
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
  await checkFixtureImages();
  const fonts = await offlineFonts(out);
  await prepareCharts();
  const { chromium } = require(process.env.TR_LABS_TEST_PLAYWRIGHT || "playwright");
  let browser;
  const db = createServer(fixture);
  let dev;
  try {
    const port = await listen(db);
    const dbOrigin = "http://" + host + ":" + port;
    const covers = new Map();
    for (const { cover_image_url: url } of notes) {
      if (!url) continue;
      const response = await fetch(dbOrigin + new URL(url).pathname, { redirect: "error" });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/png");
      const body = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(body, charts.get(url));
      covers.set(url, body);
    }
    assert.equal(covers.size, 2);
    console.log("Fixture cover patterns and storage responses passed");
    const probe = createServer();
    const appPort = await listen(probe);
    await new Promise(ok => probe.close(ok));
    const origin = "http://" + host + ":" + appPort;
    dev = fork(new URL(import.meta.url), ["--dev", String(appPort)], {
      env: {
        ...process.env, NEXT_TELEMETRY_DISABLED: "1", NEXT_IGNORE_INCORRECT_LOCKFILE: "1", NEXT_FONT_GOOGLE_MOCKED_RESPONSES: fonts,
        NEXT_PUBLIC_SUPABASE_URL: dbOrigin, NEXT_PUBLIC_SITE_URL: origin,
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
      ["", "Members only"], ["labs-reader=" + reader, "Inside the move"],
      ["labs-session=author", "Inside the move"], ["labs-session=admin", "Inside the move"],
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
    await pictures(browser, origin, out, covers);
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

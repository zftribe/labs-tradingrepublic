import test from "node:test";
import { checkFixtureImages, fixture, isLocalHotUpdateAbort, report, smallTargets, verifyLandings } from "./capture-release.mjs";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(file, "utf8");
const capture = read("scripts/capture-release.mjs");
test("F8 fixture images match the current Next image patterns", checkFixtureImages);
test("capture fixture confirms an admin with p_verified_at for exactly 15 minutes", async t => {
  const server = createServer(fixture);
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const rpc = async (name, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/rest/v1/rpc/${name}`, {
      method: "POST", body: JSON.stringify(body),
    });
    assert.equal(response.status, 200, name);
    return response.json();
  };
  const grant = { p_digest: createHash("sha256").update("admin").digest("hex"), p_post: randomUUID() };
  const confirm = p_verified_at => rpc("discord_post_confirmed", { ...grant, p_verified_at });
  const verified = await rpc("discord_verified_at", {});
  let now = Date.parse(verified) + 5000;
  t.mock.method(Date, "now", () => now);
  assert.equal(await confirm(null), false);
  assert.equal(await confirm(verified), true);
  now = Date.parse(verified) + 899999;
  assert.equal(await confirm(new Date(now).toISOString()), true);
  now++;
  assert.equal(await confirm(null), false);
});
const layout = read("app/layout.tsx");

test("F1 capture never changes image loading before hydration", () => {
  assert.doesNotMatch(capture, /\.loading\s*=(?!=)/);
  assert.match(read("components/site-header.tsx"), /loading="eager"/);
});

test("F2 development excludes analytics and failed requests print their URL", () => {
  assert.match(layout, /NODE_ENV === "production" && <Analytics/);
  assert.match(capture, /"requestfailed"[\s\S]{0,180}request\.url\(\)/);
});

test("capture tolerates only aborted webpack hot updates from the dev origin", () => {
  const origin = "http://127.0.0.1:3000";
  const aborted = "net::ERR_ABORTED";
  const path = "/_next/static/webpack/1e43134bee0969b9.hot-update.json";
  assert.ok(isLocalHotUpdateAbort(origin, origin + path, aborted));
  assert.ok(isLocalHotUpdateAbort(origin, origin + "/_next/static/webpack/webpack.abc.hot-update.js", aborted));
  assert.equal(isLocalHotUpdateAbort(origin, origin + "/_next/static/webpack/main.js", aborted), false);
  assert.equal(isLocalHotUpdateAbort(origin, "https://outside.example.test" + path, aborted), false);
  assert.equal(isLocalHotUpdateAbort(origin, "http://127.0.0.1:3001" + path, aborted), false);
  assert.equal(isLocalHotUpdateAbort(origin, origin + path, "net::ERR_FAILED"), false);
  assert.equal(isLocalHotUpdateAbort(origin, origin + path + ".map", aborted), false);
});

test("F3 capture rejects small targets and exercises chart keys", () => {
  const short = { width: 44, height: 43 };
  const narrow = { width: 43, height: 44 };
  const bar = { width: 4, height: 189, chartRow: 189 };
  const badRow = { ...bar, chartRow: 43 };
  const targets = [short, narrow, bar, badRow, { width: 44, height: 44 }];
  for (const width of [360, 820]) assert.deepEqual(smallTargets(width, targets), [short, narrow, badRow]);
  assert.deepEqual(smallTargets(1280, targets), []);
  assert.match(capture, /if \(small\.length\) errors\.push/);
  for (const key of ["ArrowRight", "ArrowLeft"]) assert.ok(capture.includes(key));
});

test("F4 public picture refusal is checked once, after autosave, without a toast", () => {
  const sentence = "This post has public pictures. Create a members draft and upload the pictures privately.";
  assert.ok(read("supabase/migrations/0006_research.sql").includes(sentence));
  assert.ok(capture.includes(sentence));
  assert.ok(capture.includes('choice.selectOption("members")'));
  assert.ok(capture.includes("[data-sonner-toast]"));
  assert.match(layout, /position="bottom-center"/);
});

test("F5 checks record both real membership landings before success", () => {
  const phone = { width: 360, url: "https://www.tradingrepublic.io/#membership", status: 200 };
  const desktop = { ...phone, width: 1280 };
  assert.throws(() => verifyLandings([]));
  assert.throws(() => verifyLandings([phone]));
  assert.throws(() => verifyLandings([phone, { ...desktop, status: 302 }]));
  assert.throws(() => verifyLandings([phone, { ...desktop, url: "https://www.tradingrepublic.io/" }]));
  verifyLandings([phone, desktop]);
  assert.ok(capture.includes("verifyLandings(landings);"));
  assert.ok(capture.includes("assert.equal(popup.url(), membership)"));
  assert.ok(capture.includes("maxRedirects: 0"));
});

test("F4 members image refuses Public with the exact trigger message", () => {
  const sentence = "Remove members pictures before making this post public.";
  assert.ok(read("supabase/migrations/0006_research.sql").includes(sentence));
  assert.ok(capture.includes(sentence));
  assert.ok(capture.includes('choice.selectOption("public")'));
  assert.ok(capture.includes('console.error("Blocked host", url.host'));
});

test("F8 release fixtures reconcile all audiences, publication dates and author totals", () => {
  const sum = rows => rows.reduce((n, row) => n + row.views, 0);
  for (const history of [true, false]) {
    const args = { p_scope: "site", p_range: "30" };
    const site = report(args, history);
    assert.equal(site.posts.length, 6);
    assert.equal(site.posts.filter(p => p.access === "members").length, 1);
    const authors = [...new Set(site.posts.map(p => p.authorId))];
    assert.equal(authors.length, 2);
    assert.equal(sum(authors.map(p_caller => report({ ...args, p_scope: "mine", p_caller }, history).totals)), site.nativePostViews);
    const native = sum(site.days.filter(d => !d.imported));
    for (const group of [site.sources, site.devices, site.countries]) assert.equal(sum(group), native);
    assert.equal(site.sources.length, 5);
    assert.equal(site.countries.length, 6);
    assert.equal(site.days.some(d => d.imported), !history);
    const peak = site.days.reduce((a, b) => a.views > b.views ? a : b);
    const manila = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Manila" });
    assert.ok(site.posts.some(p => manila.format(new Date(p.publishedAt)) === peak.day));
    for (const p of site.posts) {
      const single = report({ ...args, p_scope: "post", p_post: p.id }, history);
      assert.equal(sum(single.days), p.views);
      assert.equal(sum(single.days.filter(d => d.day < manila.format(new Date(p.publishedAt)))), 0);
    }
  }
});

test("F7 dashboard labels, numbered peaks, invite card and research return link", () => {
  const overview = read("app/admin/page.tsx");
  for (const text of ["See all posts", "Authors and admins", "All posts"]) assert.ok(overview.includes(text));
  assert.match(read("app/admin/posts/page.tsx"), /Updated \{postDate/);
  assert.match(read("components/stats/post-view.tsx"), /className="block">Numbers for/);
  const chart = read("components/stats/chart.tsx");
  assert.match(chart, /className=\{numbered \? s.peak/);
  assert.match(chart, /numbered && <span/);
  assert.match(read("app/accept-invite/page.tsx"), /<SignInCard title="Welcome to Labs"/);
  assert.match(read("app/research/[slug]/page.tsx"), /href="\/research"[^>]*min-h-11[^>]*>ZFT Research<\/Link>\s*<h1/);
});

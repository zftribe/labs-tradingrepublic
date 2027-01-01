// Use two local Next servers pointing at the same synthetic public posts.
// Optional trailing slugs supplement the baseline sitemap for larger fixtures.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

const [, , before, after, out, ...extra] = process.argv;
assert.ok(out, "Expected before URL, after URL, output directory and optional extra slugs");
const origins = [before, after].map(value => {
  const url = new URL(value);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  return url.origin;
});
assert.notEqual(...origins);
const { chromium } = createRequire(import.meta.url)(process.env.TR_LABS_TEST_PLAYWRIGHT || "playwright");
const browser = await chromium.launch();
const differences = [];
try {
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({ serviceWorkers: "block", deviceScaleFactor: 1, timezoneId: "Asia/Manila", locale: "en-US" });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return origins.includes(url.origin) ? route.continue() : route.abort();
  });
  const paths = [];
  for (const origin of origins) {
    const response = await page.request.get(origin + "/sitemap.xml", { maxRedirects: 0 });
    assert.equal(response.status(), 200);
    const posts = [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)]
      .map(match => new URL(match[1]).pathname).filter(path => path.startsWith("/posts/"));
    assert.ok(posts.length, "No published posts in local sitemap");
    paths.push(posts.sort());
  }
  assert.deepEqual(paths[1], paths[0], "Published post inventory changed");
  const inventory = [...new Set([...paths[0], ...extra.map(slug => "/posts/" + slug)])];
  const records = [];
  for (const path of inventory) {
    assert.match(path, /^\/posts\/[a-z0-9_-]+$/i);
    for (const width of [360, 820, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const hashes = [];
      for (const [index, origin] of origins.entries()) {
        const response = await page.goto(origin + path);
        assert.equal(response?.status(), 200, path);
        assert.equal(page.url(), origin + path);
        const article = page.locator("article");
        await article.locator("h1").waitFor();
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all([...document.images].map(img => { img.loading = "eager"; return img.decode(); }));
        });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path + " overflow at " + width);
        const name = path.slice(7) + "-" + width + (index ? "-after" : "-before");
        const png = await page.screenshot({
          fullPage: true, animations: "disabled", path: join(out, name + ".png"),
          style: "nextjs-portal { display: none !important; }",
        });
        hashes.push(createHash("sha256").update(png).digest("hex"));
      }
      records.push({ path, width, hashes });
      if (hashes[0] !== hashes[1]) differences.push(path + " at " + width);
    }
  }
  await writeFile(join(out, "comparison.json"), JSON.stringify(records, null, 2));
  assert.deepEqual(differences, [], "Review changed full-page captures");
  // Exercise the real denial page with a non-authorizing hint. A fresh
  // context per width also filters the very first request of the new tab.
  const plans = "https://www.tradingrepublic.io/#membership";
  for (const width of [360, 1280]) {
    const context = await browser.newContext({
      viewport: { width, height: 900 }, serviceWorkers: "block",
    });
    try {
      context.setDefaultTimeout(15000);
      const citizen = await context.newPage();
      let allowed = false;
      await context.route("**/*", route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === origins[1]) return route.continue();
        // HTTP omits the fragment. Only allow one navigation GET of the exact document.
        url.hash = "";
        if (allowed && request.isNavigationRequest()
            && request.method() === "GET" && url.href === plans.split("#")[0]) {
          allowed = false;
          return route.continue();
        }
        return route.abort();
      });
      await context.addCookies([{ name: "labs-research", value: "role", url: origins[1] + "/", httpOnly: true }]);
      await citizen.goto(origins[1] + "/citizen");
      const link = citizen.getByRole("link", { name: "See membership plans", exact: true });
      assert.equal(await link.getAttribute("href"), plans);
      assert.ok(await citizen.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await citizen.screenshot({ path: join(out, "citizen-" + width + ".png"), fullPage: true });
      allowed = true;
      const [landing, response] = await Promise.all([
        context.waitForEvent("page"),
        context.waitForEvent("response", res => res.url().split("#")[0] === plans.split("#")[0]),
        link.click(),
      ]);
      assert.equal(response.status(), 200);
      await landing.waitForLoadState("load");
      assert.equal(landing.url(), plans);
      const target = landing.locator("#membership");
      await target.waitFor({ state: "visible" });
      await landing.waitForFunction(() => {
        const bounds = document.querySelector("#membership")?.getBoundingClientRect();
        return bounds && bounds.top < innerHeight && bounds.bottom > 0;
      });
      assert.match(await target.innerText(), /Citizen/i);
      await landing.screenshot({ path: join(out, "membership-" + width + ".png") });
    } finally {
      await context.close();
    }
  }
  console.log(inventory.length + " public posts matched at all three widths");
} finally {
  await browser.close();
}

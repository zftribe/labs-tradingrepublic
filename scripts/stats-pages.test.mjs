import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

// Exercise the actual modules without starting Next or touching a real session.
function load(file, imports = {}, env = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, process: { env },
    require(name) {
      if (name === "react") return React;
      if (name === "react/jsx-runtime") return jsx;
      if (name === "server-only") return {};
      if (name.endsWith("/stats.module.css")) return { default: {} };
      assert.ok(Object.hasOwn(imports, name), "Unexpected dependency " + name);
      return imports[name];
    },
  }, { filename: file });
  return exports;
}

const preview = load("lib/preview.ts", {}, {
  NODE_ENV: "development", NEXT_PUBLIC_PREVIEW_MODE: "true",
});
const admin = preview.previewProfile.id;
const author = preview.previewAuthors.find(row => row.role === "author").id;
function sample(mode = "development", enabled = true) {
  return load("lib/stats/sample.ts", {
    "@/lib/preview": { ...preview, PREVIEW: enabled },
  }, { NODE_ENV: mode });
}

for (const [mode, enabled] of [["production", true], ["development", false]]) {
  test(`all sample entry points refuse ${mode} with preview=${enabled}`, async () => {
    // Override PREVIEW independently to prove the production lock on its own.
    const store = sample(mode, enabled);
    await assert.rejects(store.getReport(admin, 30, "site"), /Sample data unavailable/);
    await assert.rejects(store.getPostReport(admin, "example-1", 30), /Sample data unavailable/);
    await assert.rejects(store.getAuthors(admin), /Sample data unavailable/);
  });
}

test("authors only see their own posts and reports", async () => {
  const store = sample();
  await assert.rejects(store.getReport("unknown", 30, "mine"), /Unknown profile/);
  const mine = await store.getReport(author, 30, "mine");
  assert.ok(mine.posts.length && mine.posts.every(row => row.authorId === author));
  await assert.rejects(store.getReport(author, 30, "site"));
  await assert.rejects(store.getAuthors(author));
  assert.equal(await store.getPostReport(author, "example-1", 30), null);
  assert.equal((await store.getPostReport(author, "example-2", 30)).post.authorId, author);
});

test("preview includes long titles, a deleted author, zero views and one day", async () => {
  const store = sample();
  const { posts } = await store.getReport(admin, 30, "site");
  assert.ok(posts.some(row => row.title.length > 100));
  assert.ok(posts.some(row => row.authorName === null));
  assert.equal((await store.getPostReport(admin, "example-0", 30)).totals.views, 0);
  assert.equal((await store.getPostReport(admin, "example-day", 30)).days.length, 1);
});

test("changing the date window keeps daily counts and breakdowns consistent", async () => {
  const store = sample();
  const recent = await store.getReport(admin, 30, "site");
  for (const range of [30, 60, "all"]) {
    const report = await store.getReport(admin, range, "site");
    assert.deepEqual(report.days.slice(-30), recent.days);
    for (const rows of [report.days, report.sources, report.countries, report.devices]) {
      assert.equal(rows.reduce((sum, row) => sum + row.views, 0), report.totals.views);
    }
  }
});

const states = load("components/stats/states.tsx");
function render(Component, props) {
  return renderToStaticMarkup(React.createElement(Component, props));
}

test("no data and a load failure are distinct, retry preserves the range", () => {
  assert.match(render(states.Empty), /No data yet/);
  const failure = render(states.Failed, { href: "/admin?days=60" });
  assert.match(failure, /role="alert"/);
  assert.match(failure, /href="\/admin\?days=60">Try again<\/a>/);
});

const link = { default: ({ children, href }) => React.createElement("a", { href }, children) };
const parts = load("components/stats/parts.tsx", {
  "next/link": link, "./states": states, "@/lib/stats/sample": sample(),
  "@/lib/stats/store": sample(),
});

test("headline only makes a supported claim, read completion waits for data", () => {
  const headline = (views, best, status = "published") => parts.headline({
    totals: { views }, posts: [{ status, views: best }],
  });
  assert.match(headline(400, 100), /a quarter/);
  assert.match(headline(400, 200), /half/);
  for (const result of [headline(0, 0), headline(400, 100, "draft"), headline(5, 8), headline(400, 99)]) {
    assert.equal(result, "Your last 30 days");
  }
  for (const [views, readEnd] of [[0, 0], [10, null]]) {
    const tile = render(parts.ReadEnd, { totals: { views, readEnd } });
    assert.match(tile, /Not yet/);
    assert.doesNotMatch(tile, /0%|NaN|Infinity/);
  }
  assert.match(render(parts.ReadEnd, { totals: { views: 10, readEnd: 6 } }), /60%/);
});

test("source and country breakdowns have labelled tables and human-readable keys", async () => {
  const report = await sample().getReport(admin, 30, "site");
  const html = render(parts.Audience, { report });
  assert.match(html, /<table aria-label="Where they come from".*Source hidden.*<\/table>/);
  assert.match(html, /<table aria-label="Who is reading".*Philippines.*<\/table>/);
});

function postPage(store = parts) {
  return load("components/stats/post-view.tsx", {
    "next/link": link, "next/navigation": { notFound() { throw Error("404"); } },
    "@/lib/preview": preview, "./states": states, "./parts": store,
    "./copy-links": load("components/stats/copy-links.tsx"),
  }).PostView;
}

test("Author workspace hides other posts even for an admin, drafts have no sharing", async () => {
  const page = postPage();
  const props = { base: "/dashboard", profile: preview.previewProfile };
  await assert.rejects(page({ ...props, id: "example-2" }), /404/);
  await assert.rejects(page({ ...props, id: "missing" }), /404/);
  const draft = renderToStaticMarkup(await page({ ...props, id: "p3" }));
  assert.match(draft, /\/dashboard\/posts\/p3\/edit/);
  assert.doesNotMatch(draft, /Copy link|>View<|href="\/posts\//);
  const post = renderToStaticMarkup(await page({ ...props, id: "p1" }));
  assert.equal(post.match(/Copy link for /g)?.length, 5);
  for (const label of ["Discord", "Facebook", "YouTube", "X", "Threads"]) {
    assert.ok(post.includes("Copy link for " + label));
  }
  assert.doesNotMatch(post, /of all Labs views/);
});

test("failed post load retries the same page without revealing the exception", async () => {
  const page = postPage({ ...parts, async getPostReport() { throw Error("private failure"); } });
  const html = renderToStaticMarkup(await page({
    base: "/admin", profile: preview.previewProfile, id: "p1", all: true,
  }));
  assert.match(html, /href="\/admin\/posts\/p1\?rank=all">Try again/);
  assert.doesNotMatch(html, /private failure/);
});

const { DailyChart } = load("components/stats/chart.tsx", { "./states": states });

test("empty and single zero days do not divide by zero or repeat axis labels", () => {
  assert.match(render(DailyChart, { days: [] }), /No data yet/);
  const one = render(DailyChart, { days: [{ day: "2026-12-31", views: 0, imported: false }] });
  assert.doesNotMatch(one, /NaN|Infinity/);
  assert.equal(one.match(/<button/g)?.length, 1);
  assert.match(one, /aria-label="Dec 31: 0 views"/);
  assert.match(one, /<th scope="row">Dec 31<\/th><td>0<\/td>/);
  assert.equal(one.match(/<span>Dec 31<\/span>/g)?.length, 1);
});

test("each day has a labelled button and a table row, with one tab stop and a count boundary", async () => {
  for (const range of [30, 60]) {
    const { days } = await sample().getReport(admin, range, "site");
    const html = render(DailyChart, { days });
    assert.equal(html.match(/<button [^>]*aria-label="/g)?.length, range);
    assert.equal(html.match(/tabindex="0"/gi)?.length, 1);
    assert.equal(html.match(/<th scope="row">/g)?.length, range);
    if (range === 60) {
      assert.match(html, /Labs started counting on/);
      assert.match(html, /Imported<\/th>/);
    } else {
      assert.doesNotMatch(html, /Labs started counting on/);
    }
  }
});

test("Overview suppresses comparisons across the import boundary", async () => {
  const report = await sample().getReport(admin, 30, "site");
  async function overview(imported, previous) {
    const page = load("app/admin/page.tsx", {
      "@/lib/auth": { requireAdmin: async () => preview.previewProfile },
      "next/link": link,
      "../dashboard/actions": { createDraft: "/example" },
      "@/components/stats/chart": { DailyChart },
      "@/components/stats/parts": {
        ...parts,
        getAuthors: async () => [],
        getReport: async () => ({
          ...report, previous,
          days: report.days.map((day, i) => ({ ...day, imported: imported && i === 0 })),
        }),
      },
      "@/components/stats/states": states,
    });
    return renderToStaticMarkup(await page.default({ searchParams: Promise.resolve({}) }));
  }
  const comparable = { views: report.totals.views * 2, visitors: 1, readEnd: null };
  assert.match(await overview(false, comparable), /50% fewer/);
  assert.doesNotMatch(await overview(true, comparable), /% (fewer|more)/);
  const fallback = await overview(false, null);
  assert.match(fallback, /In the last 30 days/);
  assert.doesNotMatch(fallback, /% (fewer|more)|days before/);
  assert.doesNotMatch(await overview(false, { views: 0, visitors: 0 }), /% (fewer|more)|Infinity/);
});

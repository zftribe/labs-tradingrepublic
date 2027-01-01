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
    exports, process: { env }, URL, navigator: imports.navigator,
    require(name) {
      if (name === "react") return imports.react ?? React;
      if (name === "react/jsx-runtime") return imports[name] ?? jsx;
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
    assert.equal(report.days.reduce((n, d) => n + d.views, 0), report.totals.views);
    const native = report.days.reduce((n, d) => n + (d.imported ? 0 : d.views), 0);
    for (const rows of [report.sources, report.countries, report.devices]) {
      assert.equal(rows.reduce((sum, row) => sum + row.views, 0), native);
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
    postsComparable: true, totals: { views }, posts: [{ status, views: best }],
  });
  assert.match(headline(400, 100), /a quarter/);
  assert.match(headline(400, 200), /half/);
  for (const result of [headline(0, 0), headline(400, 100, "draft"), headline(5, 8), headline(400, 90)]) {
    assert.equal(result, "Your last 30 days");
  }
  for (const [views, readEnd] of [[0, 0], [10, null]]) {
    const tile = render(parts.ReadEnd, { totals: { views, readEnd }, days: [{day:"2025-01-02", views}], countingSince:"2025-01-02" });
    assert.match(tile, /Not yet/);
    assert.doesNotMatch(tile, /0%|NaN|Infinity/);
  }
  assert.match(render(parts.ReadEnd, { totals: { views: 10, readEnd: 6 }, days: [{day:"2025-01-02", views:10}], countingSince:"2025-01-02" }), /60%/);
});

test("source and country breakdowns have labelled tables and human-readable keys", async () => {
  const report = await sample().getReport(admin, 30, "site");
  const html = render(parts.Audience, { report });
  assert.match(html, /<table aria-label="Where they come from".*Source hidden.*<\/table>/);
  assert.match(html, /<table aria-label="Who is reading".*Philippines.*<\/table>/);
});

function postPage(store = parts, copy = load("components/stats/copy-links.tsx")) {
  return load("components/stats/post-view.tsx", {
    "next/link": link, "next/navigation": { notFound() { throw Error("404"); } },
    "@/lib/preview": preview, "./states": states, "./parts": store,
    "./copy-links": copy,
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
    const { days, countingSince } = await sample().getReport(admin, range, "site");
    const html = render(DailyChart, { days, countingSince });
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

test("Overview excludes ten home views from four post views and two finishes", () => {
  const report = {
    totals: { views: 14, readEnd: 2 }, nativePostViews: 4,
    days: [{ day: "2025-01-02", views: 14 }], countingSince: "2025-01-02",
  };
  assert.match(render(parts.ReadEnd, report), /50%.*2 of 4 post views/);
  assert.equal(parts.counted(report).views, 14);
  assert.match(render(parts.ReadEnd, { ...report, nativePostViews: 0 }), /Not yet/);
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
  const mixed = await overview(true, comparable);
  assert.doesNotMatch(mixed, /% (fewer|more)/);
  const native = report.totals.views - report.days[0].views;
  assert.ok(mixed.includes("of " + native + " views since Dec 3 hide their source"));
  const fallback = await overview(false, null);
  assert.match(fallback, /In the last 30 days/);
  assert.doesNotMatch(fallback, /% (fewer|more)|days before/);
  assert.doesNotMatch(await overview(false, { views: 0, visitors: 0 }), /% (fewer|more)|Infinity/);
});

test("honest headline bands require matching day coverage", () => {
  const title = (views, postsComparable = true) => parts.headline({
    postsComparable, totals: { views: 100 }, posts: [{ status: "published", views }],
  });
  for (const n of [23, 25, 27]) assert.match(title(n), /about a quarter/);
  for (const n of [45, 50, 55]) assert.match(title(n), /about half/);
  assert.match(title(56), /more than half/);
  for (const n of [22, 28, 44]) assert.equal(title(n), "Your last 30 days");
  assert.equal(title(50, false), "Your last 30 days");
});

test("mixed audience and completion use native views only and date the partial window", () => {
  const report = {
    totals: { views: 100, readEnd: 2 }, countingSince: "2025-01-02",
    days: [{day:"2025-01-01", imported:true, views:90}, {day:"2025-01-02", imported:false, views:10}],
    countries: [{key:"PH", views:10}], sources: [{key:"hidden", views:5}],
    devices: [{key:"computer",views:8},{key:"phone",views:2}],
  };
  const html = render(parts.Audience, { report });
  for (const pattern of [/50%/, /100%/, /80% of views/, /since Jan 2/i]) assert.match(html, pattern);
  assert.match(render(parts.ReadEnd, report), /20%.*2 of 10 views.*since Jan 2/i);
  report.countingSince = null;
  assert.match(render(parts.Audience, { report }), /Not yet/);
  assert.match(render(parts.ReadEnd, report), /Not yet/);
});

test("ranking and post tile label the first imported month", async () => {
  for (const firstPostImport of [null, "2025-09-21"]) {
    const expected = firstPostImport ? /since Sep 2025/i : /all time/i;
    assert.match(render(parts.RankingRange, { base:"/admin", all:true, firstPostImport }), expected);
    const page = postPage({ ...parts, getPostReport: async (...args) => ({
      ...await sample().getPostReport(...args), firstPostImport,
    }) });
    const html = renderToStaticMarkup(await page({ base:"/dashboard", profile:preview.previewProfile, id:"p1" }));
    assert.match(html, firstPostImport ? expected : /All-time views/);
    assert.doesNotMatch(html, /Since counting began/);
  }
});

test("chart bars cannot take focus before keyboard handlers hydrate", async () => {
  const { days } = await sample().getReport(admin, 30, "site");
  const html = render(DailyChart, { days });
  assert.equal(html.match(/<button [^>]*disabled/g)?.length, 30);
});

test("chart keys move focus using the mounted bars and clamp at both ends", () => {
  const buttons = [];
  function capture(type, props, key) {
    if (type === "button") buttons.push(props);
    return jsx.jsxs(type, props, key);
  }
  const chart = load("components/stats/chart.tsx", {
    "./states": states, "react/jsx-runtime": { ...jsx, jsxs: capture },
  });
  render(chart.DailyChart, { days: [1, 2, 3].map(n => ({ day: "2025-01-0" + n, views: n })) });
  let focus = 0;
  buttons.forEach((button, i) => button.ref({ focus() { focus = i; } }));
  for (const [key, expected] of [["ArrowRight", 1], ["End", 2], ["ArrowRight", 2],
    ["ArrowLeft", 1], ["Home", 0], ["ArrowLeft", 0], ["ArrowDown", 1], ["ArrowUp", 0]]) {
    let prevented = false;
    buttons[focus].onKeyDownCapture({ key, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(focus, expected, key);
  }
});

test("real store is used outside explicit development preview", async () => {
  for (const [mode, flag, expected] of [["production", "true", "real"], ["development", "false", "real"],
    ["development", "true", "preview"]]) {
    const methods = ["getAuthors", "getReport", "getPostReport"];
    const store = label => Object.fromEntries(methods.map(name => [name, async id => label + id]));
    const page = load("components/stats/parts.tsx", {
      "next/link": link, "./states": states, "@/lib/stats/store": store("real"),
      "@/lib/stats/sample": store("preview"),
    }, { NODE_ENV: mode, NEXT_PUBLIC_PREVIEW_MODE: flag });
    for (const name of methods) assert.equal(await page[name]("caller"), expected + "caller");
  }
});

test("Other comes last in both charts and tables even as the largest group", async () => {
  const report = await sample().getReport(admin, 30, "site");
  const rows = key => [{ key: "other", views: report.totals.views - 1 }, { key, views: 1 }];
  const html = render(parts.Audience, { report: { ...report, sources: rows("discord"), countries: rows("SG") } });
  for (const [first, last] of [["Discord", "Other"], ["Singapore", "Other countries"]]) {
    for (const tag of ["span", "th"]) {
      const end = html.indexOf(">" + last + "</" + tag + ">");
      const start = html.indexOf(">" + first + "</" + tag + ">");
      assert.ok(start >= 0 && start < end, first + " before " + last + " in " + tag);
    }
  }
});

test("My posts includes the Manila publication year and update year", async () => {
  const page = load("app/dashboard/page.tsx", {
    "@/lib/research/types": load("lib/research/types.ts"),
    "next/link": link, "@/lib/auth": { requireUser: async () => preview.previewProfile },
    "@/lib/preview": preview, "@/components/stats/parts": parts,
    "@/components/stats/states": states, "./actions": { createDraft: "/example" },
  });
  const html = renderToStaticMarkup(await page.default());
  assert.match(html, /Published\u00a0· Jun 20, 2026\u00a0·/);
  assert.match(html, /Updated Jun 20, 2026/);
  assert.doesNotMatch(html, /[\u2013\u2014]/);
});

test("Overview preview can show a comparable prior month and the first month", async () => {
  const store = sample();
  assert.equal((await store.getReport(admin, 30, "site")).previous, null);
  const withHistory = await store.getReport(admin, 30, "site", true);
  assert.ok(withHistory.previous);
  assert.equal(Math.round(100 * (1 - withHistory.totals.views / withHistory.previous.views)), 15);
  const extended = await store.getReport(admin, 60, "site", true);
  assert.ok(extended.days.every(d => !d.imported));
  assert.equal(extended.days.slice(0, 30).reduce((n, d) => n + d.views, 0), withHistory.previous.views);
});

test("Members label, View and all tagged links use research in both workspaces", async () => {
  const report = await parts.getPostReport(admin, "p1", 30);
  const post = { ...report.post, access: "members" };
  const urls = [];
  const copy = load("components/stats/copy-links.tsx", {
    react: { useState: () => ["", () => {}] },
    navigator: { clipboard: { writeText: url => urls.push(url) } },
  }, { NEXT_PUBLIC_SITE_URL: "https://example.test" });
  const page = postPage({ ...parts, getPostReport: () => Promise.resolve({ ...report, post }) }, copy);
  for (const base of ["/admin", "/dashboard"]) {
    assert.match(render(parts.PostList, { base, posts: [post] }), /Members/);
    const tree = await page({ base, profile: preview.previewProfile, id: post.id });
    const html = renderToStaticMarkup(tree);
    assert.match(html, /Members/);
    assert.ok(html.includes('href="/research/' + post.slug + '"'));
    const share = tree.props.children.find(child => child?.type === copy.CopyLinks);
    const buttons = copy.CopyLinks(share.props).props.children[1].props.children;
    urls.length = 0;
    for (const button of buttons) await button.props.onClick();
    assert.deepEqual(urls, ["discord", "facebook", "youtube", "x", "threads"].map(
      source => "https://example.test/research/" + post.slug + "?from=" + source));
  }
});

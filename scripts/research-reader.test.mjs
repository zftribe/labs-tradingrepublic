import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";

const id = randomUUID(), file = randomUUID() + ".png";
const path = `/api/research-media/${id}/${file}`;
const member = {
  id, author_id: "author", slug: "member-note", access: "members", status: "published",
  title: "Member note", excerpt: "Public teaser", published_at: "2026-12-01",
  content_html: `<p>Private paragraph</p><img src="${path}">`,
  content_json: { text: "Private editor document" },
};
const ordinary = { ...member, id: "other", slug: "public-note", title: "Public note",
  access: "public", content_html: "<p>Public body</p>" };
const params = Promise.resolve({ id, file, slug: member.slug });
const marker = /Private paragraph|Private editor document|research-media/;

function load(file, imports) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, Response, process: { env: {} },
    require(key) {
      assert.ok(key in imports, "Unexpected dependency " + key);
      return imports[key];
    },
  });
  return exports;
}

// Exercise the installed Supabase client. Deliberately omit RLS in the HTTP
// fixture so an omitted application filter is observable independently.
function fixture(access = "visitor", post = member, profile = null, adminClient) {
  const calls = [];
  const tables = {
    posts: [post, ordinary], research_listing: [post],
    profiles: [{ id: "author", display_name: "Example" }],
    tags: [{ id: "tag", slug: "example", name: "Example" }],
    post_tags: [{ post_id: id, tag_id: "tag" }, { post_id: "other", tag_id: "tag" }],
  };
  const client = createClient("https://example.test", randomUUID(), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const { pathname, searchParams } = new URL(input);
      calls.push({ pathname, searchParams });
      if (pathname === `/storage/v1/object/research-media/${id}/${file}`) {
        return new Response("example image", { headers: { "Content-Type": "image/png" } });
      }
      let rows = tables[pathname.split("/").at(-1)];
      for (const [field, filter] of searchParams) {
        if (filter.startsWith("eq.")) rows = rows.filter(row => row[field] === filter.slice(3));
      }
      const fields = searchParams.get("select").split(",");
      const result = rows.map(row => Object.fromEntries(fields.map(field => [field, row[field]])));
      return Response.json(new Headers(init.headers).get("Accept")?.includes("object") ? result[0] ?? null : result);
    } },
  });
  const imports = {
    react: { Suspense: ({ children }) => children },
    "@/components/view-counter": { ViewCounter: () => "Counter" },
    "react/jsx-runtime": jsx,
    "next/image": { default: "img" }, "next/link": { default: "a" },
    "next/navigation": {
      notFound() { throw new Error("404"); },
      redirect(to) { throw new Error("Redirect " + to); },
    },
    "next/font/google": { Manrope: () => ({}), Cormorant_Garamond: () => ({}) },
    "lucide-react": { LockKeyhole: () => null },
    "@/lib/discord": { researchAccess: () => access, readerTimeLeft: () => 1 },
    "@/lib/auth": { getSessionProfile: () => profile },
    "@/lib/preview": { PREVIEW: false },
    "@/lib/editorial": { featuredSlug: ordinary.slug, shelves: [], readMinutes: () => 1 },
    "@/lib/research/types": load("lib/research/types.ts", {}),
    "@/lib/research/images": load("lib/research/images.ts", {}),
    "@/utils/supabase/admin": { createAdminClient: () => adminClient ?? client },
    "@/utils/supabase/public": { createPublicClient: () => client },
    "@/components/editorial-chrome": { EditorialChrome: ({ children }) => children },
    "@/components/editorial.module.css": { default: {} },
    "@/components/site-header": { SiteHeader: () => null },
    "@/components/site-footer": { SiteFooter: () => null },
    "@/components/renew-research": { RenewResearch: () => "Renew" },
    "@/components/search-bar": { SearchBar: () => null },
    "@/components/ui/badge": { Badge: "span" },
    "@/components/ui/avatar": { Avatar: "span", AvatarFallback: "span", AvatarImage: "img" },
  };
  imports["@/components/post-card"] = load("components/post-card.tsx", imports);
  return { page: file => load(file, imports), calls };
}

const article = "app/research/[slug]/page.tsx";
const media = "app/api/research-media/[id]/[file]/route.ts";
const read = async (page, args = { params }) => renderToStaticMarkup(await page.default(args));

test("locked page source contains only the teaser, even with no excerpt", async () => {
  const { page, calls } = fixture("visitor", { ...member, excerpt: null });
  const post = page(article);
  const html = await read(post);
  assert.doesNotMatch(html, marker);
  assert.doesNotMatch(html, /Counter|data-article-end/);
  assert.match(html, /Member note/);
  assert.match(html, /Log in with Discord/);
  assert.equal(post.dynamic, "force-dynamic");
  const metadata = await post.generateMetadata({ params });
  assert.equal(metadata.robots.index, false);
  assert.doesNotMatch(JSON.stringify(metadata), marker);
  assert.ok(calls.every(c => c.pathname.endsWith("/research_listing")));
});

test("reader gets the article only when published and restricted, never in previews", async () => {
  const post = fixture("member").page(article);
  assert.match(await read(post), /Private paragraph.*data-article-end="member-note".*Counter/);
  assert.doesNotMatch(JSON.stringify(await post.generateMetadata({ params })), marker);
  for (const change of [{ access: "public" }, { status: "draft" }]) {
    await assert.rejects(read(fixture("member", { ...member, ...change }).page(article)), /404/);
  }
  assert.equal(await read(fixture("renew").page(article)), "Renew");
});

for (const [role, id] of [["admin", "owner"], ["author", "author"]]) {
  test(role + " can read without a reader session and is never counted", async () => {
    for (const access of ["visitor", "role", "server", "renew", "member"]) {
      const html = await read(fixture(access, member, { role, id }).page(article));
      assert.match(html, /Private paragraph/);
      assert.doesNotMatch(html, /Counter|data-article-end|Renew/);
    }
  });
}

test("author restriction survives an immutable query builder", async () => {
  function query(filters = {}) {
    return {
      select: () => query(filters),
      eq: (field, value) => query({ ...filters, [field]: value }),
      maybeSingle: () => {
        assert.equal(filters.author_id, "other", "discarded author filter");
        return { data: null };
      },
    };
  }
  const { page } = fixture("visitor", member, { role: "author", id: "other" }, { from: () => query() });
  assert.match(await read(page(article)), /Members only/);
});

test("another author gets only the locked teaser", async () => {
  const html = await read(fixture("visitor", member, { role: "author", id: "other" }).page(article));
  assert.match(html, /Members only/);
  assert.doesNotMatch(html, marker);
});

test("a checked return can only suppress renewal and never unlock the body", async () => {
  for (const file of [article, "app/research/page.tsx"]) {
    const args = { params, searchParams: Promise.resolve({ checked: "1" }) };
    const html = await read(fixture("renew").page(file), args);
    assert.match(html, /Log in with Discord/);
    assert.doesNotMatch(html, marker);
    const clean = file === article ? "/research/member-note" : "/research";
    await assert.rejects(read(fixture("member").page(file), args), { message: "Redirect " + clean });
  }
});

test("listing exposes only teasers and members skip login", async () => {
  for (const access of ["visitor", "member"]) {
    const { page, calls } = fixture(access);
    const section = page("app/research/page.tsx");
    const html = await read(section);
    assert.match(html, /Public teaser/);
    assert.doesNotMatch(html, marker);
    assert.equal(html.includes("Log in with Discord"), access === "visitor");
    assert.equal(section.metadata.robots.index, false);
    assert.equal(calls[0].searchParams.get("select"), "slug,title,excerpt,cover_image_url,published_at");
  }
});

test("role and server denials do not read the article and provide recovery", async () => {
  for (const access of ["role", "server"]) {
    const { page, calls } = fixture(access);
    await assert.rejects(read(page(article)), /Redirect \/citizen/);
    await assert.rejects(read(page("app/research/page.tsx")), /Redirect \/citizen/);
    assert.equal(calls.length, 0);
    const guidance = page("app/citizen/page.tsx");
    assert.equal(guidance.dynamic, "force-dynamic");
    assert.equal(guidance.metadata.robots.index, false);
    const html = await read(guidance);
    assert.match(html, access === "role" ? /See membership plans/ : /Join the Discord server/);
    assert.ok(html.includes(access === "role" ? 'href="https://www.tradingrepublic.io/#membership"' : 'href="https://discord.gg/SXEEhgmeTn"'));
    if (access === "role") assert.ok(html.includes("Your Discord account needs one of these roles to read ZFT Research. See what Citizen and Eternals include."));
    assert.match(html, /Check again/);
    assert.match(html, /Use another Discord account/);
    assert.equal(calls.length, 0);
  }
  await assert.rejects(read(fixture("renew").page("app/citizen/page.tsx")), /Redirect \/research\?checked=1$/);
  for (const access of ["visitor", "member"]) {
    await assert.rejects(read(fixture(access).page("app/citizen/page.tsx")), /Redirect \/research$/);
  }
});

test("direct picture address denies visitors, expired sessions and unrelated authors", async () => {
  for (const access of ["visitor", "role", "server", "renew"]) {
    const { page, calls } = fixture(access, member, { role: "author", id: "other" });
    const response = await page(media).GET(null, { params });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.ok(!calls.some(c => c.pathname.includes("/storage/")));
  }
});

test("only current published images or the owning editor's uploads are readable", async () => {
  const draft = { ...member, status: "draft" };
  for (const post of [draft, { ...member, access: "public" }, { ...member, content_html: "" }]) {
    const { page } = fixture("member", post);
    assert.equal((await page(media).GET(null, { params })).status, 404);
  }
  for (const { page } of [fixture("member"), fixture("visitor", draft, { id: "author", role: "author" })]) {
    const response = await page(media).GET(null, { params });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal(await response.text(), "example image");
  }
});

for (const [name, args] of [
  ["search", { searchParams: Promise.resolve({ q: "note" }) }],
  ["authors/[id]", { params: Promise.resolve({ id: "author" }) }],
  ["tags/[slug]", { params: Promise.resolve({ slug: "example" }) }],
]) {
  test(name + " excludes members posts", async () => {
    const { page } = fixture();
    const html = await read(page(`app/(public)/${name}/page.tsx`), args);
    assert.doesNotMatch(html, /member-note/);
    assert.match(html, /public-note/);
  });
}

test("sitemap excludes members posts", async () => {
  const result = await fixture().page("app/sitemap.ts").default();
  assert.ok(!result.some(item => item.url.endsWith("/member-note")));
  assert.ok(result.some(item => item.url.endsWith("/public-note")));
});

test("public permalink and link preview never use a members body", async () => {
  const post = fixture().page("app/(public)/posts/[slug]/page.tsx");
  assert.equal(post.revalidate, 60);
  assert.equal(post.dynamic, undefined);
  await assert.rejects(read(post), /404/);
  assert.equal((await post.generateMetadata({ params })).title, "Not found");
  assert.match(await read(post, { params: Promise.resolve({ slug: ordinary.slug }) }), /Public body/);
});

test("home page filters both the list and the independent reading-time request", async () => {
  const { page, calls } = fixture();
  const html = await read(page("app/(public)/page.tsx"));
  assert.doesNotMatch(html, /member-note/);
  const posts = calls.filter(c => c.pathname.endsWith("/posts"));
  assert.equal(posts.length, 2);
  for (const { searchParams } of posts) assert.equal(searchParams.get("access"), "eq.public");
});

test("Next config disables sharing and indexing and excludes private routes from image optimization", async () => {
  const { unstable_getResponseFromNextConfig } = await import("next/experimental/testing/server.js");
  const { hasLocalMatch } = await import("next/dist/shared/lib/match-local-pattern.js");
  const nextConfig = load("next.config.ts", {}).default;
  for (const route of ["/research", "/research/member-note", "/citizen", path]) {
    const response = await unstable_getResponseFromNextConfig({ url: "https://example.test" + route, nextConfig });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  }
  assert.equal(hasLocalMatch(nextConfig.images.localPatterns, "/tr-logo.png"), true);
  assert.equal(hasLocalMatch(nextConfig.images.localPatterns, path), false);
});

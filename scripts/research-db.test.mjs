import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const engine = process.env.TR_LABS_TEST_PGLITE;
const read = path => readFileSync(path, "utf8");

test("Research migration, teaser access, media and undo", async t => {
  assert.ok(engine, "Set TR_LABS_TEST_PGLITE to the PGlite entry file");
  const { PGlite } = await import(pathToFileURL(engine).href);
  const db = new PGlite();
  t.after(() => db.close());
  const rows = async sql => (await db.query(sql)).rows;
  const up = read("supabase/migrations/0006_research.sql");
  const undo = read("supabase/rollback/0006_research.sql");
  const author = randomUUID(), other = randomUUID(), id = randomUUID();
  const name = id + "/" + randomUUID() + ".png";
  const src = "/api/research-media/" + name;

  // Supabase role and storage scaffolding. Exercise the actual app policies.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    alter default privileges grant all on tables to anon, authenticated, service_role;
    create schema auth;
    create schema storage;
    grant usage on schema auth, storage to anon, authenticated, service_role;
    create table auth.users(id uuid primary key, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql as $$ select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
    create table storage.buckets(id text primary key, name text, public boolean,
      file_size_limit bigint, allowed_mime_types text[]);
    alter table storage.buckets enable row level security;
    create table storage.objects(bucket_id text, name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql as $$
      select string_to_array($1, '/')
    $$;
  `);
  for (const file of ["0001_init", "0002_draft_import", "0003_draft_import_config", "0004_discord", "0005_stats"]) {
    await db.exec(read("supabase/migrations/" + file + ".sql"));
  }
  await db.exec(`
    insert into auth.users(id) values ('${author}'), ('${other}');
    insert into posts(author_id, slug, title, status, content_html)
    values ('${author}', 'legacy', 'Example', 'published', '<p>Legacy</p>');
  `);
  const functions = () => rows("select pg_get_functiondef(oid) as def from pg_proc where pronamespace='public'::regnamespace and prokind='f' order by oid");
  const before = await functions();
  await db.exec("update posts set title='About /research-media/' where slug='legacy'");
  await db.query("insert into posts(author_id,slug,title,status,content_html) select author_id,'trapped','Private','published',$1 from posts where slug='legacy'", ['<img src="' + src + '">']);
  const link = '<a href="' + src + '">note</a>';
  await db.query("update posts set content_html=$1 where slug='legacy'", [link]);
  await db.exec(up);
  assert.deepEqual(await rows("select access from posts where slug='legacy'"), [{ access: "public" }]);
  await db.exec(`
    insert into posts(id,author_id,slug,title,status,access,content_html,content_json)
    values ('${id}', '${author}', 'research', 'Notes', 'published', 'members',
            '<p>Private</p><img class="rounded-lg" src="${src}" />',
            '{"type":"doc","content":[{"type":"image","attrs":{"src":"${src}"}}]}');
    insert into posts(author_id,slug,title,access) values ('${author}','hidden','Draft','members');
    insert into storage.objects values ('research-media','${name}'), ('post-media','public.png');
    -- Even if an unrelated future policy is permissive, this bucket stays closed.
    create policy "permissive read" on storage.objects for select using (true);
  `);
  const scenario = (label, run) => t.test(label, async () => {
    await db.exec("begin");
    try { await run(); } finally { await db.exec("rollback"); }
  });
  const change = set => db.exec("update posts set " + set + " where slug='legacy'");
  const mention = "/research-media/";
  await scenario("legacy mention and private link can be unpublished", async () => {
    await change("status='draft'");
    assert.deepEqual(await rows("select status,content_html from posts where slug='legacy'"), [{ status: "draft", content_html: link }]);
  });
  await scenario("unchanged private link cannot trap an already public post", async () => {
    await db.exec("update posts set status='draft' where slug='trapped'");
    assert.equal((await rows("select status from posts where slug='trapped'"))[0].status, "draft");
  });
  await scenario("M2 tighter access ignores unchanged legacy image", async () => {
    await db.exec("update posts set access='members' where slug='trapped'");
    assert.equal((await rows("select access from posts where slug='trapped'"))[0].access, "members");
  });
  await scenario("M2 tighter access with a safe teaser edit ignores unchanged body", () =>
    change("access='members', title='Updated'"));
  await scenario("M2 access alone hides a legacy foreign link", async () => {
    await change("access='members'");
    assert.deepEqual(await rows("select access,content_html from posts where slug='legacy'"),
      [{ access: "members", content_html: link }]);
  });
  await scenario("M2 access cannot add a foreign link", () =>
    assert.rejects(change("access='members',content_html=content_html || '" + link + "'"), /Upload body pictures/));
  await db.exec("delete from posts where slug='trapped'");
  // Clear the legacy title so each negative test exercises its own input.
  await db.exec("update posts set title='Example',content_html='<p>Legacy</p>' where slug='legacy'");
  for (const [field, value] of Object.entries({
    title: mention, excerpt: mention, content_html: "<p>" + mention + " " + src + "</p>",
    content_json: JSON.stringify({ type: "text", text: mention + " " + src }),
  })) await scenario("plain text in " + field + " saves and publishes", async () => {
    await change("status='draft'");
    await change(field + "='" + value + "'");
    await change("status='published'");
  });
  const html = url => "content_html='<img src=\"" + url + "\">'";
  const json = url => "content_json='" + JSON.stringify({ content: [{ marks: [{ attrs: { href: url } }] }] }) + "'";
  await scenario("M1 normal public picture saves", () => change(html("https://example.test/public.png")));
  for (const key of ["alt", "title", "aria-label"]) {
    await scenario("M1 sentence in " + key + " saves", () =>
      change(`content_html='<img src="/public.png" ${key}="See /research-media/ and ${src} for context">'`));
  }
  for (const [label, markup] of [
    ["cite", `<blockquote cite="${src}">Note</blockquote>`],
    ["data-x", `<p data-x="  ${src}  ">Note</p>`],
    ["quote-adjacent href", `<a title="x"href="${src}">Note</a>`],
    ["quote-adjacent style", `<p class="x"style="background:url(${src})">Note</p>`],
  ]) await scenario("M1 refuses " + label, () =>
    assert.rejects(change(`content_html='${markup}'`), /Remove members pictures/));
  await scenario("M1 refuses Tiptap citation", () =>
    assert.rejects(change("content_json='" + JSON.stringify({ type: "blockquote", attrs: { citation: src } }) + "'"), /Remove members pictures/));
  for (const [label, attr, url] of [
    ["data", "data", src], ["action", "action", src], ["formaction", "formaction", src],
    ["object/upload/sign", "href", "/storage/v1/object/upload/sign/research-media/" + name],
    ["future route", "href", "https://example.test/storage//v1/next/a/../b/research-media/" + name],
    ["deep escapes", "href", src.replaceAll("/", "%2525252F")],
    ["srcset", "srcset", "/ok.png 1x, " + src + " 2x"],
    ["poster", "poster", src], ["data-src", "data-src", src],
    ["xlink", "xlink:href", src], ["style", "style", "background:url(" + src + ")"],
    ["dot", "href", src.replace("/api/", "/api/./")],
    ["parent", "href", src.replace("/api/", "/api/x/../")],
    ["slashes", "src", src.replace("/api/", "/api///")],
    ["encoded parent", "href", src.replace("/api/", "/api/x/%2e%2E/")],
    ["direct object", "href", "/storage/v1/object/research-media/" + name],
  ]) {
    const tag = attr === "srcset" ? "img" : attr === "poster" ? "video" : "a";
    for (const [kind, set] of [
      ["HTML", `content_html='<${tag} ${attr}="${url}">'`],
      ["JSON mark", "content_json='" + JSON.stringify({ marks: [{ attrs: { [attr]: url } }] }) + "'"],
    ]) await scenario("M1 " + kind + " refuses " + label, () =>
      assert.rejects(change(set), /Remove members pictures/));
  }
  await scenario("M1 nested Tiptap attributes refuse private paths", () =>
    assert.rejects(change("content_json='" + JSON.stringify({ attrs: { nested: [{ href: src }] } }) + "'"), /Remove members pictures/));
  await scenario("M1 one classifier drops authority and resolves paths", async () => {
    const classify = async url => (await db.query("select research_url($1) as private", [url])).rows[0].private;
    assert.equal(await classify("https://api/research-media/" + name), false);
    assert.equal(await classify("//example.test/a/../../API//x/%2e./research-media/" + name), true);
    assert.equal(await classify("/api/research-media/../public/" + name), false);
    assert.equal(await classify("/research-media/"), false);
  });
  const encoded = src.replaceAll("/", "%2F");
  for (const [label, set] of Object.entries({
    "quoted greater-than before src": html(encoded).replace("<img", '<img alt="a > b"'),
    "JSON image": "content_json='" + JSON.stringify({ type: "image", attrs: { src: encoded } }) + "'",
    "foreign image": html(src), "mixed case": html(src.toUpperCase()),
    absolute: html("https://example.test" + src), percent: html(encoded),
    numeric: html(src.replaceAll("/", "&#47;")), named: html(src.replaceAll("/", "&sol;")),
    "encoded storage": json("/storage/v1/object/sign/research-media/".replaceAll("/", "%2f") + name),
    "encoded letters": html(src.replace("research", "%72esearch")),
    hex: html(src.replaceAll("/", "&#x2f;")), nested: json(encoded),
    "HTML link": "content_html='<a href=\"" + encoded + "\">x</a>'",
    title: "title='" + encoded + "'", excerpt: "excerpt='" + encoded + "'",
    cover: "cover_image_url='" + encoded + "'", slug: "slug='" + encoded + "'",
    ...Object.fromEntries(["object/public","object/sign","object/authenticated","render/image/public","render/image/sign","render/image/authenticated"].map(path =>
      [path, json("https://example.test/storage/v1/" + path + "/research-media/" + name + "?token=example")])),
  })) await scenario("published refuses " + label, () =>
    assert.rejects(change(set), /Remove members pictures|public cover/));
  await scenario("public draft checks image at publish", async () => {
    await change("status='draft'");
    await change(html(src));
    await assert.rejects(change("status='published'"), /Remove members pictures/);
  });
  await scenario("timestamped draft refuses private link", async () => {
    await change("status='draft'");
    await assert.rejects(change("published_at=now()," + json(encoded)), /Remove members pictures/);
  });
  await scenario("unpublish cannot smuggle a private link", () =>
    assert.rejects(change("status='draft'," + json(encoded)), /Remove members pictures/));
  await scenario("members reject foreign picture", () =>
    assert.rejects(db.exec("update posts set " + html(src.replace(id, other)) + " where slug='research'"), /Upload body pictures/));
  await scenario("members reject foreign link", () =>
    assert.rejects(db.exec("update posts set " + json(src.replace(id, other)) + " where slug='research'"), /Upload body pictures/));
  await scenario("members reject draft cover", () =>
    assert.rejects(db.exec("update posts set cover_image_url='/api/draft-media/file' where slug='research'"), /public cover/));
  await scenario("members can add own picture then unpublish and delete", async () => {
    const [{ id: own }] = await rows("select id from posts where slug='legacy'");
    await change("access='members'");
    await change(html(src.replace(id, own)));
    await change("status='draft'");
    assert.equal((await rows("delete from posts where slug='legacy' and status='draft' returning id")).length, 1);
  });
  await t.test("members views and receipts cannot use public paths", async () => {
    const visitor = "a".repeat(64);
    const view = { kind: "post", slug: "research", visitor, source: "discord", country: "PH", device: "phone" };
    const write = async event => (await db.query("select stats_write($1) as result", [JSON.stringify(event)])).rows[0].result;
    assert.equal(await write(view), null);
    assert.equal(await write({ ...view, slug: "legacy", members: true }), null);
    const receipt = await write({ ...view, members: true });
    assert.ok(receipt);
    await db.exec("update labs_stats.receipts set created_at = now() - interval '10 seconds'");
    const end = { kind: "end", id: receipt, visitor };
    assert.equal(await write(end), null);
    assert.equal(await write({ ...end, members: true }), "counted");
    const [{ report }] = await rows("select stats_report('" + author + "','30','mine') as report");
    const row = report.posts.find(p => p.id === id);
    assert.deepEqual([row.access, row.views, row.readEnd], ["members", 1, 1]);
    for (let i = 0; i < 10; i++) await write({ ...view, kind: "home", slug: "" });
    const publicReceipt = await write({ ...view, slug: "legacy" });
    await write({ ...view, slug: "legacy", visitor: "b".repeat(64) });
    await write({ ...view, members: true, visitor: "b".repeat(64) });
    await db.exec("update labs_stats.receipts set created_at = now() - interval '10 seconds'");
    assert.equal(await write({ ...end, id: publicReceipt }), "counted");
    await db.exec("begin; set local request.jwt.claims = '{\"role\":\"service_role\"}'; update profiles set role='admin' where id='" + other + "'");
    const [site] = await rows("select stats_report('" + other + "','30','site') as data");
    await db.exec("rollback");
    assert.deepEqual([site.data.totals.views, site.data.totals.readEnd, site.data.nativePostViews], [14, 2, 4]);
  });
  const links = "select post_id from post_tags join tags on tags.id=tag_id where tags.slug='sample'";
  const published = await rows("select id as post_id from posts where slug='legacy'");
  await db.exec(`
    insert into posts(author_id,slug,title) values ('${author}','unpublished','Unpublished');
    insert into tags(name,slug) values ('Sample','sample');
    insert into post_tags select posts.id,tags.id from posts cross join tags;
  `);
  const privateRead = "select content_html,content_json from posts where slug='research'";
  for (const role of ["anon", "authenticated"]) {
    await t.test(role + " has only the teaser and public content", async () => {
      await db.exec(`set request.jwt.claim.sub = '${role === "anon" ? "" : other}'; set role ${role}`);
      try {
        assert.deepEqual(await rows(links), published);
        assert.deepEqual(await rows(privateRead), [], role + " read members HTML or editor JSON");
        assert.deepEqual(await rows("select slug from posts"), [{ slug: "legacy" }]);
        assert.deepEqual(await rows("select * from research_listing"), [{
          slug: "research", title: "Notes", excerpt: null, cover_image_url: null, published_at: null
        }]);
        await assert.rejects(db.exec("update research_listing set title='Changed'"), /permission denied/);
        assert.deepEqual(await rows("select name from storage.objects"), [{ name: "public.png" }]);
      } finally {
        await db.exec("reset role");
      }
    });
  }

  await db.exec(`set request.jwt.claim.sub = '${author}'; set role authenticated`);
  assert.equal((await rows(privateRead)).length, 1);
  const update = "update posts set ";
  await assert.rejects(db.exec(update + "access='public' where slug='research'"), /Remove members pictures/);
  await assert.rejects(db.exec(update + `cover_image_url='${src}' where slug='research'`), /public cover/);
  await assert.rejects(db.exec(update + `content_json='{"type":"doc","content":[{"type":"image","attrs":{"src":"https://example.test/image.png"}}]}' where slug='research'`), /Upload body pictures/);
  await assert.rejects(db.exec(update + `content_html='<img src="/public.png">' where slug='research'`), /Upload body pictures/);
  await db.exec(update + `content_html='<img src="/public.png">' where slug='legacy'`);
  await assert.rejects(db.exec(update + "access='members', content_html=null where slug='legacy'"), /public pictures/);
  await db.exec(`reset role; set role service_role`);
  assert.equal((await rows(privateRead)).length, 1);
  assert.deepEqual(await rows("select name from storage.objects where bucket_id='research-media'"), [{ name }]);
  await db.exec("reset role");

  const bucket = "select public from storage.buckets where id='research-media'";
  assert.deepEqual(await rows(bucket), [{ public: false }]);
  for (const slug of ["research", "hidden"]) {
    await assert.rejects(db.exec(undo), /Undo refused/);
    await db.exec("rollback");
    await db.exec("reset request.jwt.claim.sub; set role anon");
    assert.deepEqual(await rows(privateRead), []);
    await db.exec("reset role");
    assert.deepEqual(await rows(`delete from posts where slug='${slug}' returning access`), [{ access: "members" }]);
  }
  await db.exec(undo);
  assert.deepEqual(await functions(), before, "exact pre-0006 functions");
  await assert.rejects(db.query("select access from posts"), /does not exist/);
  assert.deepEqual(await rows(bucket), [{ public: false }]);
  await db.exec("set role anon");
  assert.deepEqual(await rows("select slug from posts"), [{ slug: "legacy" }]);
  assert.deepEqual(await rows("select name from storage.objects"), [{ name: "public.png" }]);
  assert.equal((await rows(links)).length, 2);
  await db.exec("reset role");
  for (const file of ["0005_stats", "0004_discord"]) {
    await db.exec(read("supabase/rollback/" + file + ".sql"));
  }
  for (const file of ["0004_discord", "0005_stats", "0006_research"]) {
    await db.exec(read("supabase/migrations/" + file + ".sql"));
  }
  await db.exec("set role anon");
  assert.deepEqual(await rows(links), published);
  await db.exec("reset role; delete from posts where slug='unpublished'");
  assert.deepEqual(await rows("select access from posts"), [{ access: "public" }]);
});

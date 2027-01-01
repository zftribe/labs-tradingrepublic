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
  await db.exec(up);
  assert.deepEqual(await rows("select access from posts"), [{ access: "public" }]);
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

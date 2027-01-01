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
    create function auth.jwt() returns jsonb language sql as $$ select null::jsonb $$;
    create table storage.buckets(id text primary key, name text, public boolean,
      file_size_limit bigint, allowed_mime_types text[]);
    alter table storage.buckets enable row level security;
    create table storage.objects(bucket_id text, name text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql as $$
      select string_to_array($1, '/')
    $$;
  `);
  for (const file of ["0001_init", "0002_draft_import", "0003_draft_import_config", "0004_discord"]) {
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
  const privateRead = "select content_html,content_json from posts where slug='research'";
  for (const role of ["anon", "authenticated"]) {
    await t.test(role + " has only the teaser and public content", async () => {
      await db.exec(`set request.jwt.claim.sub = '${role === "anon" ? "" : other}'; set role ${role}`);
      try {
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
  await db.exec("reset role");
  await db.exec(up);
});

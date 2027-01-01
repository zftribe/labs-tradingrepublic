import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const engine = process.env.PGLITE_PATH;
const read = path => readFileSync(path, "utf8");
const up = read("supabase/migrations/0005_stats.sql");
const down = read("supabase/rollback/0005_stats.sql");
const [admin, author, other, post, second, draft] = Array.from({ length: 6 }, () => randomUUID());
const visitor = "a".repeat(64);
const view = { kind: "post", slug: "story", visitor, source: "discord", country: "PH", device: "phone" };

test("Labs stats (set PGLITE_PATH to the local PGlite package)", { skip: !engine }, async t => {
  const entry = statSync(engine).isDirectory() ? join(engine, "dist", "index.js") : engine;
  const { PGlite } = await import(pathToFileURL(entry).href);
  const db = new PGlite();
  t.after(() => db.close());
  const scalar = async (sql, params = []) => (await db.query("select " + sql + " as value", params)).rows[0].value;
  const write = event => scalar("stats_write($1)", [JSON.stringify(event)]);
  const report = (caller = admin, scope = "site", id = null, range = "30") =>
    scalar("stats_report($1,$2,$3,$4)", [caller, range, scope, id]);
  const clock = utc => db.exec("set test.instant = '" + utc + "+00'");
  const service = () => db.exec("reset role; set role service_role");

  // Simulate Supabase grants, auth and storage, retaining the real profile
  // triggers and making auth.uid() unavailable as an identity source.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    alter default privileges grant all on tables to anon, authenticated, service_role;
    alter default privileges grant execute on functions to anon, authenticated, service_role;
    create schema auth;
    create table auth.users(id uuid primary key, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$
      select nullif(current_setting('request.jwt.claims', true),'')::jsonb
    $$;
    create schema storage;
    create table storage.buckets(id text, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
    create function public.test_now() returns timestamptz language sql stable as $$
      select current_setting('test.instant')::timestamptz
    $$;
  `);
  await db.exec(read("supabase/migrations/0001_init.sql").split("-- Storage:")[0]);
  for (const name of ["0002_draft_import", "0003_draft_import_config", "0004_discord"]) {
    await db.exec(read("supabase/migrations/" + name + ".sql"));
  }
  await db.exec(`
    insert into auth.users(id) values ('${admin}'), ('${author}'), ('${other}');
    set request.jwt.claims = '{"role":"service_role"}';
    update profiles set role='admin' where id='${admin}';
    reset request.jwt.claims;
    insert into tags(name,slug) values ('Test','tag');
    insert into posts(id,author_id,title,slug,status,published_at) values
      ('${post}','${author}','Story','story','published','2025-01-02 00:00+08'),
      ('${second}','${other}','Second','second','published','2025-01-01 00:00+08'),
      ('${draft}','${author}','Draft','draft','draft',null);
  `);
  await db.exec(up);

  await t.test("roles cannot read private tables or spoof a caller via RPC", async () => {
    for (const role of ["anon", "authenticated"]) {
      await db.exec("reset role; set role " + role);
      for (const table of ["daily", "salts", "seen", "receipts"]) {
        await assert.rejects(db.query("select * from labs_stats." + table), /permission denied/);
        // Check explicit grants separately: a missing schema grant can mask them.
        assert.equal(await scalar(`has_table_privilege(current_user,
          (select oid from pg_class where relnamespace='labs_stats'::regnamespace and relname=$1),
          'select,insert,update,delete')`, [table]), false);
      }
      await assert.rejects(write(view), /permission denied/);
      await assert.rejects(report(), /permission denied/);
      await assert.rejects(scalar("stats_authors($1)", [admin]), /permission denied/);
      await assert.rejects(scalar("stats_cleanup()"), /permission denied/);
    }
  });

  await db.exec("reset role");
  await db.exec(down);
  assert.equal(await scalar("to_regnamespace('labs_stats')"), null);
  assert.equal(await scalar("(select count(*)::int from pg_proc where pronamespace='public'::regnamespace and proname like 'stats_%')"), 0);
  assert.equal(await scalar("(select count(*)::int from posts)"), 3);
  // Replay the same DDL with a controllable wall clock for midnight and TTLs.
  await clock("2025-01-02 15:59:58");
  await db.exec(up.replaceAll("now()", "public.test_now()"));
  await service();

  await t.test("empty history and one atomic, non-repeatable import", async () => {
    const empty = await report();
    assert.equal(empty.days.length, 30);
    assert.equal(empty.countingSince, null);
    assert.equal(empty.totals.readEnd, null);
    const batch = day => ({ kind: "import", days: [{ day, views: 9, visitors: 4 }] });
    await assert.rejects(write(batch("2025-01-02")), /invalid/i);
    const invalid = batch("2025-01-01");
    invalid.days.push(...invalid.days);
    await assert.rejects(write(invalid), /duplicate/i);
    assert.equal(await write(batch("2025-01-01")), "imported");
    await assert.rejects(write(batch("2024-12-31")), /already imported/i);
    const result = await report();
    assert.deepEqual(result.days.at(-2), { day: "2025-01-01", views: 9, imported: true });
    assert.equal(result.previous, null);
    assert.equal(result.totals.readEnd, null);
  });

  await t.test("drafts, missing targets and arbitrary search terms never count", async () => {
    for (const [kind, slug] of [["post","draft"], ["post","missing"], ["author",randomUUID()], ["tag","missing"], ["search","words"]]) {
      assert.equal(await write({ ...view, kind, slug }), null);
    }
    assert.equal((await report()).totals.views, 9);
  });

  // PGlite serializes statements on one connection. This checks the result of
  // simultaneous submissions, not lock contention between Postgres backends.
  const ids = await Promise.all([write(view), write(view)]);
  await t.test("two simultaneous submissions preserve both increments and one visitor", async () => {
    assert.ok(ids[0] && ids[1] && ids[0] !== ids[1]);
    const result = await report(author, "post", post);
    assert.equal(result.totals.views, 2);
    assert.equal(result.totals.visitors, 1);
    assert.deepEqual(result.sources, [{ key: "discord", views: 2 }]);
    assert.deepEqual(result.countries, [{ key: "PH", views: 2 }]);
    assert.deepEqual(result.devices, [{ key: "phone", views: 2 }]);
  });

  await t.test("author scope is enforced by the database", async () => {
    await assert.rejects(report(author), { code: "42501" });
    await assert.rejects(report(randomUUID(), "mine"), { code: "42501" });
    await assert.rejects(scalar("stats_authors($1)", [author]), { code: "42501" });
    assert.equal(await report(other, "post", post), null);
    const mine = await report(author, "mine");
    assert.deepEqual(mine.posts.map(p => p.id).sort(), [draft, post].sort());
    assert.equal(mine.totals.views, 2);
    assert.equal(mine.posts.find(p => p.id === draft).views, 0);
    assert.equal((await report(admin, "post", post)).post.authorId, author);
    const authors = await scalar("stats_authors($1)", [admin]);
    assert.deepEqual(authors.find(row => row.id === author),
      { id: author, name: null, role: "author", views: 2, drafts: 1, published: 1 });
  });

  const end = { kind: "end", id: ids[0], visitor };
  assert.equal(await write(end), null);
  await clock("2025-01-02 16:00:05");
  await t.test("read-end receipts are visitor-bound and consumed once", async () => {
    assert.equal(await write({ ...end, visitor: "b".repeat(64) }), null);
    assert.equal(await write(end), "counted");
    assert.equal(await write(end), null);
    assert.equal((await report(author, "post", post)).totals.readEnd, 1);
  });

  await t.test("Manila midnight rotates salt and visitor while preserving historical totals", async () => {
    await write(view);
    const result = await report(admin, "site", null, "60");
    assert.equal(result.days.length, 60);
    assert.equal(result.countingSince, "2025-01-02");
    assert.deepEqual(result.days.slice(-2), [
      { day: "2025-01-02", views: 2, imported: false },
      { day: "2025-01-03", views: 1, imported: false },
    ]);
    assert.equal(result.totals.visitors, 6);
    assert.equal(result.previous, null);
    await db.exec("reset role");
    assert.equal(await scalar("(select count(distinct salt)::int from labs_stats.salts)"), 2);
    assert.equal(await scalar("(select count(distinct code)::int from labs_stats.seen where bucket='site')"), 2);
    await service();
    await clock("2025-01-02 18:01:00");
    await scalar("stats_cleanup()");
    await db.exec("reset role");
    for (const table of ["salts", "seen", "receipts"]) {
      assert.equal(await scalar("(select count(*)::int from labs_stats." + table + " where day<'2025-01-03')"), 0);
    }
    await service();
    assert.equal((await report()).totals.views, 12);
  });

  await t.test("shared rate limit, valid page types, deletion and comparison periods", async () => {
    for (const [kind, slug] of [["home",""], ["search",""], ["tag","tag"], ["author",author]]) {
      assert.ok(await write({ ...view, kind, slug }));
    }
    for (let i = 4; i < 30; i++) assert.ok(await write(view));
    assert.equal(await write(view), null);
    const before = await report();
    assert.equal(before.totals.views, 42);
    await db.exec("reset role; delete from posts where slug='story'");
    await service();
    assert.equal(await report(admin, "post", post), null);
    assert.equal((await report()).totals.views, 42);
    await clock("2025-02-28 18:01:00");
    assert.equal((await report()).previous, null, "comparison crosses the import boundary");
    await clock("2025-03-01 18:01:00");
    const result = await report();
    assert.equal(result.previous.views, 33);
    assert.equal(result.totals.views, 0);
    assert.equal((await report(admin, "site", null, "all")).previous, null);
  });
  await db.exec("reset role");
  await db.exec(down);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

const read = path => readFileSync(path, "utf8");
const engine = process.env.TR_LABS_TEST_PGLITE;

test("Discord migration, access control, revocation and undo", { skip: !engine }, async t => {
  const { PGlite } = await import(pathToFileURL(engine).href);
  const db = new PGlite();
  t.after(() => db.close());
  const first = randomUUID(), second = randomUUID();
  // Minimal Supabase roles and auth schema. Run the actual Labs profile triggers.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    alter default privileges grant all on tables to anon, authenticated;
    create schema auth;
    create table auth.users(id uuid primary key, raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create function auth.jwt() returns jsonb language sql as $$
      select nullif(current_setting('request.jwt.claims', true),'')::jsonb
    $$;
  `);
  await db.exec(read("supabase/migrations/0001_init.sql").split("-- Storage:")[0]);
  await db.exec(`insert into auth.users(id) values ('${first}'), ('${second}')`);
  const promote = `update profiles set role='admin' where id='${second}'`;
  await assert.rejects(db.exec(promote), /Only admins/);
  const setup = read("SETUP.md").split("```sql")[1].split("```")[0];
  await db.exec(setup.replace("<verified-account-uuid>", first));
  assert.equal((await db.query(`select role from profiles where id='${first}'`)).rows[0].role, "admin");
  await assert.rejects(db.exec(promote), /Only admins/);
  const up = read("supabase/migrations/0004_discord.sql");
  await db.exec(up);
  const link = id => `insert into discord_links(profile_id,discord_id) values ('${id}',repeat('0',18))`;
  await db.exec("set role service_role");
  await db.exec(link(first));
  await assert.rejects(db.exec(link(second)), /duplicate key/);
  await assert.rejects(db.exec(link(first).replace("repeat('0'", "repeat('1'")), /duplicate key/);
  await db.exec("insert into discord_sessions select 'digest',id,now()+interval '1 hour' from discord_links");
  await t.test("L3 service reads database verification time", async () => {
    assert.equal((await db.query("select discord_verified_at() = now() as ok")).rows[0].ok, true);
  });
  const post = randomUUID();
  const check = async (digest, confirm = false) =>
    (await db.query("select discord_post_confirmed($1,$2,case when $3::boolean then now() end) as ok", [digest, post, confirm])).rows[0].ok;
  const grant = async digest => assert.equal(await check(digest, true), true);
  await db.exec("insert into discord_sessions values ('reader',null,now()+interval '1 hour'), ('expired',(select id from discord_links),now())");
  for (const digest of ["reader", "expired"]) assert.equal(await check(digest, true), false);
  await db.exec("delete from discord_sessions where digest <> 'digest'");
  await db.exec("begin");
  await t.test("L3 slow grant expires at password check plus 15 minutes", async () => {
    await db.exec("savepoint slow");
    try {
      const delayed = async seconds => (await db.query(
        "select discord_post_confirmed('digest',$1,now() - $2 * interval '1 second') as ok",
        [randomUUID(), seconds])).rows[0].ok;
      assert.equal(await delayed(899), true);
      assert.equal(await delayed(900), false);
    } finally { await db.exec("rollback to slow"); }
  });
  await grant("digest");
  const lifetime = async () => (await db.query(
    "select extract(epoch from expires_at - now())::int as seconds from discord_post_confirmations"
  )).rows[0].seconds;
  assert.equal(await lifetime(), 900);
  await db.exec("update discord_post_confirmations set expires_at=now()+interval '1 second'");
  await grant("digest");
  assert.equal(await lifetime(), 1, "replay must not slide the window");
  await db.exec("update discord_post_confirmations set expires_at=now()");
  assert.equal(await check("digest"), false);
  await db.exec("rollback");
  assert.equal((await db.query("select relrowsecurity from pg_class where oid='discord_post_confirmations'::regclass")).rows[0].relrowsecurity, true);
  const revoked = async () => assert.equal((await db.query("select * from discord_post_confirmations")).rows.length, 0);
  await grant("digest");
  await db.exec("delete from discord_sessions where digest='digest'");
  await revoked();
  await db.exec("insert into discord_sessions select 'digest',id,now()+interval '1 hour' from discord_links");
  await revoked();
  await grant("digest");
  for (const expected of [true, false]) {
    assert.equal((await db.query("select discord_take('once',1) as ok")).rows[0].ok, expected);
  }
  for (const role of ["anon", "authenticated"]) {
    await db.exec("reset role; set role " + role);
    assert.equal((await db.query("select * from profiles")).rows.length, 2);
    for (const table of ["discord_links", "discord_sessions", "discord_limits", "discord_post_confirmations"]) {
      await assert.rejects(db.query("select * from " + table), /permission denied/);
    }
    await assert.rejects(db.query("select discord_verified_at()"), /permission denied/);
    await assert.rejects(check("digest", true), /permission denied/);
    assert.deepEqual((await db.query("select privilege_type from information_schema.role_table_grants where table_name='discord_post_confirmations' and grantee=current_user")).rows, []);
    await assert.rejects(db.query("select discord_take('once',1)"), /permission denied/);
  }
  await db.exec(`reset role;
    select set_config('request.jwt.claims', '{"role":"service_role"}', false);
    update profiles set role='author' where id='${first}'`);
  assert.equal((await db.query("select * from discord_sessions")).rows.length, 0, "role change");
  await db.exec("update profiles set role='admin' where id='" + first + "'");
  await revoked();
  assert.equal(await check("digest"), false);
  await db.exec("insert into discord_sessions select 'next',id,now()+interval '8 hours' from discord_links");
  await db.exec("delete from discord_links");
  assert.equal((await db.query("select * from discord_sessions")).rows.length, 0, "Disconnect");
  await db.exec(link(first));
  await db.exec("insert into discord_sessions select 'last',id,now()+interval '8 hours' from discord_links");
  await db.exec(`reset role; delete from auth.users where id='${first}'`);
  for (const table of ["discord_links", "discord_sessions"]) {
    assert.equal((await db.query("select * from " + table)).rows.length, 0);
  }
  await db.exec(read("supabase/rollback/0004_discord.sql"));
  assert.equal((await db.query("select to_regprocedure('discord_verified_at()') as fn")).rows[0].fn, null);
  assert.equal((await db.query("select to_regclass('discord_post_confirmations') as name")).rows[0].name, null);
  assert.equal((await db.query("select role from profiles")).rows[0].role, "author");
  await db.exec(up);
});

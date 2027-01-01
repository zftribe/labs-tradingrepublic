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
  for (const expected of [true, false]) {
    assert.equal((await db.query("select discord_take('once',1) as ok")).rows[0].ok, expected);
  }
  for (const role of ["anon", "authenticated"]) {
    await db.exec("reset role; set role " + role);
    assert.equal((await db.query("select * from profiles")).rows.length, 2);
    for (const table of ["discord_links", "discord_sessions", "discord_limits"]) {
      await assert.rejects(db.query("select * from " + table), /permission denied/);
    }
    await assert.rejects(db.query("select discord_take('once',1)"), /permission denied/);
  }
  await db.exec(`reset role;
    select set_config('request.jwt.claims', '{"role":"service_role"}', false);
    update profiles set role='author' where id='${first}'`);
  assert.equal((await db.query("select * from discord_sessions")).rows.length, 0, "role change");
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
  assert.equal((await db.query("select role from profiles")).rows[0].role, "author");
  await db.exec(up);
});

import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {authorized, prepare, readPackage, referencesMedia} from "../lib/draft-import.ts";
import {pack} from "./tr-labs-import.mjs";

const owner="aabbccdd-1111-4111-8111-222222222222";
const other="aabbccdd-1111-4111-8111-333333333333";
const shell="aabbccdd-1111-4111-8111-444444444444";
const packageDir=process.env.TR_LABS_TEST_ARTICLE;
const engine=process.env.TR_LABS_TEST_PGLITE;
const token="a".repeat(64);

test("scope token and reject invalid request bounds",async()=>{
  assert.equal(authorized(token,"Bearer "+token),true);
  assert.equal(authorized(token,"Bearer "+"b".repeat(64)),false);
  assert.equal(authorized(undefined,"Bearer "+token),false);
  await assert.rejects(readPackage(new Request("http://localhost",{method:"POST",body:"{}",headers:{"content-type":"text/plain"}})));
  await assert.rejects(readPackage(new Request("http://localhost",{method:"POST",body:" ".repeat(4_000_001),headers:{"content-type":"application/json"}})));
});
test("real article package, referral, motion, bound article, and reject forbidden fields",{skip:!packageDir},()=>{
  const pkg=pack(packageDir);
  const a=prepare(pkg,owner), b=prepare(pkg,owner), c=prepare(pkg,owner,{job:pkg.job,id:shell});
  assert.equal(a.id,b.id);
  assert.equal(c.id,shell);
  assert.notEqual(a.id,prepare(pkg,other).id);
  assert.equal(a.assets.length,4);
  assert.equal(a.assets.filter(x=>x.type==="image/gif").length,3);
  assert.match(JSON.stringify(a.doc),/https:\/\/www\.meteora\.ag\/ref\/[A-Z0-9]+/);
  assert.match(JSON.stringify(a.doc),/may earn|may receive|may benefit/i);
  assert.match(JSON.stringify(a.doc),/"type":"link","attrs":\{"href":"https:\/\/www\.meteora\.ag\/ref\/[A-Z0-9]+"/);
  for(const asset of a.assets)assert.equal(referencesMedia(a.cover,a.doc,asset.url),true);
  assert.equal(referencesMedia(a.cover,a.doc,"/api/draft-media/other"),false);
  assert.throws(()=>prepare({...pkg,status:"published"},owner));
  assert.throws(()=>prepare({...pkg,post_id:shell},owner));
  assert.throws(()=>prepare({...pkg,assets:pkg.assets.map((asset,i)=>i?asset:{...asset,data:"PGh0bWw+"})},owner));
  assert.throws(()=>prepare({...pkg,blocks:[...pkg.blocks,{type:"paragraph",inlines:[{text:"no",style:"link",href:"javascript:alert(1)"}]}]},owner));
});

test("local Postgres: transactional receipts, narrow binding, and no publish/overwrite",{skip:!engine||!packageDir},async()=>{
  const {PGlite}=await import(pathToFileURL(engine).href);
  const db=new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create schema storage; create table auth.users (id uuid primary key, raw_user_meta_data jsonb); create function auth.uid() returns uuid language sql as $$select current_setting('request.jwt.claim.sub',true)::uuid$$; create function auth.jwt() returns jsonb language sql as $$select '{}'::jsonb$$; create table storage.buckets (id text primary key,name text,public bool,file_size_limit int,allowed_mime_types text[]); create table storage.objects (bucket_id text,name text); create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;");
    for (const path of ["0001_init.sql","0002_draft_import.sql","0003_draft_import_config.sql"]) await db.exec(readFileSync(join(import.meta.dirname,"../supabase/migrations",path),"utf8"));
    await db.query("insert into auth.users(id) values ($1),($2)",[owner,other]);
    const p=pack(packageDir), a=prepare(p,owner), c=prepare(p,owner,{job:p.job,id:shell});
    const save = async (data)=> (await db.query("select public.save_imported_draft($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result",[data.id,data.owner,data.digest,data.title,"draft-"+data.id,data.excerpt,data.cover,data.doc,data.tags,data.bound])).rows[0].result;
    assert.equal((await db.query("select public from storage.buckets where id='draft-import-media'")).rows[0].public,false);
    const result=await db.query("select has_function_privilege('anon','public.save_imported_draft(uuid,uuid,text,text,text,text,text,jsonb,text[],boolean)','EXECUTE') as anonymous, has_function_privilege('authenticated','public.save_imported_draft(uuid,uuid,text,text,text,text,text,jsonb,text[],boolean)','EXECUTE') as author, has_function_privilege('service_role','public.save_imported_draft(uuid,uuid,text,text,text,text,text,jsonb,text[],boolean)','EXECUTE') as server");
    assert.deepEqual(result.rows[0],{anonymous:false,author:false,server:true});
    assert.equal(await save(a),"saved");
    assert.equal(await save(a),"already_saved");
    assert.equal((await db.query("select status, published_at from public.posts where id=$1",[a.id])).rows[0].status,"draft");
    assert.equal((await db.query("select count(*)::int n from public.post_tags where post_id=$1",[a.id])).rows[0].n,a.tags.length);
    assert.equal(await save({...a,owner:other}),"conflict");
    assert.equal(await save({...a,digest:"f".repeat(64)}),"conflict");
    await db.query("update public.posts set status='published',published_at=now() where id=$1",[a.id]);
    assert.equal(await save(a),"conflict");
    await db.query("update public.posts set status='draft' where id=$1",[a.id]);
    assert.equal(await save(a),"conflict");
    assert.equal(await save(c),"conflict");
    await db.query("insert into public.posts(id,author_id,title,slug) values($1,$2,$3,'existing-shell')",[shell,owner,c.title]);
    assert.equal(await save({...c,bound:false}),"conflict");
    await db.query("update public.posts set content_json=$2 where id=$1",[shell,{type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"Human work"}]}]}]);
    assert.equal(await save(c),"conflict");
    await db.query("update public.posts set content_json=DEFAULT where id=$1",[shell]);
    assert.equal(await save(c),"saved");
    assert.equal(await save(c),"already_saved");
    assert.equal((await db.query("select count(*)::int n from public.posts")).rows[0].n,2);
  } finally { await db.close(); }
});

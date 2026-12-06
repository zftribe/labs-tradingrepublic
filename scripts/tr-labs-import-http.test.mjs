import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {spawn} from "node:child_process";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";

const article=process.env.TR_LABS_TEST_ARTICLE;
if(!article)throw new Error("Set TR_LABS_TEST_ARTICLE");
const owner="aabbccdd-1111-4111-8111-222222222222", token="a".repeat(64);
let row, digest, blobs=new Map(), uploads=0, output="";
const read=async (req)=>{const chunks=[]; for await(const c of req) chunks.push(c);return Buffer.concat(chunks);};
const stub=createServer(async(req,res)=>{
  const url=new URL(req.url,"http://localhost"), svc=req.headers.apikey==="local-server-fixture";
  const json=(data,status=200)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(data));};
  if(svc&&url.pathname==="/rest/v1/draft_import_config"){
    return json([{verifier_sha256:createHash("sha256").update(token).digest("hex"),author_id:owner,bound_job:null,bound_id:null}]);
  }
  if(url.pathname==="/rest/v1/posts"){
     // Stub RLS deliberately distinguishes unauthenticated caller from the server.
     return json(row&&(svc||row.status==="published")?[row]:[]);
  }
  if(svc&&url.pathname.endsWith("/rpc/save_imported_draft")){
    const p=JSON.parse(await read(req));
    if(row?.status==="published")return json("conflict");
    if(digest===p.p_digest)return json("already_saved");
    if(row)return json("conflict");
    row={author_id:p.p_author,status:"draft",published_at:null,id:p.p_id,cover_image_url:p.p_cover,content_json:p.p_doc};
    digest=p.p_digest;return json("saved");
  }
  if(svc&&url.pathname.startsWith("/storage/v1/object/")){
    const key=url.pathname.split("/draft-import-media/")[1];
    if(req.method==="POST"){
      const bytes=await read(req);
      if(blobs.has(key))return json({message:"Already exists"},409);
      blobs.set(key,{bytes,type:req.headers["content-type"]});uploads++;
      return json({Key:key});
    }
    const blob=blobs.get(key);
    if(!blob)return json({message:"Not found"},404);
    res.writeHead(200,{"content-type":blob.type});return res.end(blob.bytes);
  }
  return json({message:"Unrecognized local fixture path"},404);
});
const listen=async(server)=>await new Promise((resolve)=>server.listen(0,"127.0.0.1",()=>resolve(server.address().port)));
const stubPort=await listen(stub), portServer=createServer(), port=await listen(portServer);
await new Promise(r=>portServer.close(r));
const url="http://127.0.0.1:"+port;
const server=spawn(process.execPath,["node_modules/next/dist/bin/next","dev","--hostname","127.0.0.1","--port",String(port)],{
  env:{...process.env,NEXT_TELEMETRY_DISABLED:"1",NEXT_PUBLIC_PREVIEW_MODE:"true",NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:"+stubPort,NEXT_PUBLIC_SUPABASE_ANON_KEY:"local-anon-fixture",SUPABASE_SERVICE_ROLE_KEY:"local-server-fixture",TR_LABS_DRAFT_IMPORT_AUTHOR:owner,TR_LABS_DRAFT_IMPORT_TOKEN:"",TR_LABS_DRAFT_IMPORT_BINDING:""},windowsHide:true,stdio:["ignore","pipe","pipe"]});
server.stdout.on("data",x=>{output+=x;});server.stderr.on("data",x=>{output+=x;});
const caseRun=async (auth)=>{
  return await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,["scripts/tr-labs-import.mjs",article,"--submit"],{env:{...process.env,TR_LABS_DRAFT_IMPORT_URL:url+"/api/draft-import",TR_LABS_DRAFT_IMPORT_TOKEN:auth},windowsHide:true});
    let out="",err="";
    child.stdout.on("data",x=>out+=x);child.stderr.on("data",x=>err+=x);
    child.on("error",reject);child.on("exit",code=>resolve({code,out,err}));
  });
};
try{
  let ready=false;
  for(let n=0;n<60;n++){
    try{if((await fetch(url+"/api/draft-import",{method:"POST",signal:AbortSignal.timeout(2400)})).status===401){ready=true;break;}}catch{}
    if(server.exitCode!==null)break;
    await sleep(650);
  }
  assert.equal(ready,true,"local Next route did not become ready");
  const denied=await caseRun("b".repeat(64));
  assert.match(denied.err,/HTTP 401/);assert.equal(uploads,0);
  const accepted=await caseRun(token);
  assert.equal(accepted.code,0,accepted.err);
  const receipt=JSON.parse(accepted.out);
  assert.match(receipt.editor,/\/dashboard\/posts\/[^/]+\/edit$/);
  assert.equal(row.status,"draft"); assert.equal(uploads,4);
  const first=await fetch(url+row.cover_image_url);
  assert.equal(first.status,404,"anonymous may not open private draft media");
  assert.match(first.headers.get("cache-control"),/no-store/);
  const retry=await caseRun(token);
  assert.equal(retry.code,0,retry.err);assert.equal(JSON.parse(retry.out).reused,true);assert.equal(uploads,4);
  // Set a fake published row in fixture only, without calling a publish operation.
  row.status="published"; row.published_at="2026-12-07T00:00:00Z";
  const media=await fetch(url+row.cover_image_url);
  assert.equal(media.status,200);assert.equal(media.headers.get("content-type"),"image/png");
  assert.deepEqual(Buffer.from(await media.arrayBuffer()),readFileSync(join(article,"out","01-cover.png")));
  const rejected=await caseRun(token); assert.match(rejected.err,/HTTP 409/);assert.equal(uploads,4);
  console.log("PASS: local Next HTTP import, four real assets, anonymous draft privacy, retry dedupe, published-row refusal");
}catch(e){console.error(output.slice(-6000));throw e;}
finally {server.kill();stub.close();}

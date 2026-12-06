import { createAdminClient } from "@/utils/supabase/admin";
import { authorized, authorizedVerifier, BUCKET, prepare, readPackage, SHA, UUID } from "@/lib/draft-import";
import type { Json } from "@/lib/database.types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (body: object, status: number) =>
  Response.json(body, {status, headers: {"Cache-Control": "no-store"}});

export async function POST(request: Request) {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ") || !SHA.test(header.slice(7))) return reply({error:"Unauthorized"},401);
  const host = new URL(request.url).hostname;
  const local = process.env.NODE_ENV === "development" && (host === "127.0.0.1" || host === "localhost");
  if (!local && (process.env.VERCEL_ENV !== "production" || host !== "labs.tradingrepublic.io")) {
    return reply({error:"Unavailable"},404);
  }
  const db = createAdminClient();
  const envToken = local ? process.env.TR_LABS_DRAFT_IMPORT_TOKEN : undefined;
  let owner = process.env.TR_LABS_DRAFT_IMPORT_AUTHOR;
  let seed = process.env.TR_LABS_DRAFT_IMPORT_BINDING;
  // An explicit test installation can supply these via server environment.
  // Hosted production uses a revocable verifier, never a cleartext shared key.
  if (envToken) {
    if (!authorized(envToken,header)) return reply({error:"Unauthorized"},401);
  } else {
    const {data: config, error} = await db.from("draft_import_config")
      .select("verifier_sha256,author_id,bound_job,bound_id").eq("singleton",true).maybeSingle();
    if (error || !config) return reply({error:"Unavailable"},404);
    if (!authorizedVerifier(config.verifier_sha256,header)) return reply({error:"Unauthorized"},401);
    owner = config.author_id;
    seed = config.bound_job && config.bound_id ? config.bound_job+":"+config.bound_id : undefined;
  }
  if (!owner || !UUID.test(owner)) return reply({error:"Unavailable"},404);

  let data: ReturnType<typeof prepare>;
  try {
    const [job,id,extra] = seed?.split(":") ?? [];
    if (seed && (!job || !id || extra !== undefined || !UUID.test(id))) return reply({error:"Invalid server configuration"},503);
    data = prepare(await readPackage(request),owner,seed ? {job,id} : undefined);
  } catch {
    return reply({error:"Invalid draft package"},400);
  }
  try {
    // Decline obviously ineligible IDs before any blob write. The RPC verifies
    // author, status, binding and document again inside its transaction.
    const {data: post,error: preflightError} = await db.from("posts").select("author_id,status,published_at").eq("id",data.id).maybeSingle();
    if (preflightError) return reply({error:"Draft check failed"},503);
    if ((!post && data.bound) || (post && (post.author_id !== owner || post.status !== "draft" || post.published_at))) {
      return reply({error:"Draft conflict"},409);
    }
    for (const asset of data.assets) {
      const {error} = await db.storage.from(BUCKET).upload(asset.key,new Uint8Array(asset.bytes),{contentType:asset.type,upsert:false});
      if (error) {
        // Duplicate object retries are safe only if its bytes match exactly.
        // Do not treat any storage error as success based on its error string.
        const {data: existing,error: readError} = await db.storage.from(BUCKET).download(asset.key);
        if (readError || !existing || !asset.bytes.equals(Buffer.from(await existing.arrayBuffer()))) {
          return reply({error:"Private media save failed"},503);
        }
      }
    }
    const {data: result,error} = await db.rpc("save_imported_draft",{
      p_id:data.id,p_author:owner,p_digest:data.digest,p_title:data.title,
      p_slug:"draft-"+data.id,p_excerpt:data.excerpt,p_cover:data.cover,
      p_doc:data.doc as Json,p_tags:data.tags,p_bound:data.bound,
    });
    if (error) return reply({error:"Draft save failed"},503);
    if (result !== "saved" && result !== "already_saved") return reply({error:"Draft conflict"},409);
    return reply({status:"draft",editorPath:"/dashboard/posts/"+data.id+"/edit",reused:result === "already_saved"},result === "saved" ? 201 : 200);
  } catch {
    return reply({error:"Draft storage unavailable"},503);
  }
}

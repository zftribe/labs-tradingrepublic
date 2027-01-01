import { getSessionProfile, teamIdentity } from "@/lib/auth";
import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { BUCKET, referencesMedia, SHA, UUID } from "@/lib/draft-import";
import { researchClient } from "@/lib/research/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: {params: Promise<{id:string; digest:string}>}) {
  const {id,digest} = await context.params;
  const missing = () => new Response(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
  if (!UUID.test(id) || !SHA.test(digest)) return missing();
  // Mirror post RLS for Discord. Only then read the private
  // storage object, and only when that exact URL is referenced by the post.
  const db = await createClient();
  const identity = await teamIdentity();
  const query = researchClient(identity?.discord ? createAdminClient() : db).from("posts")
    .select("cover_image_url,content_json,author_id,status,access").eq("id", id);
  const { data: post, error } = await query.maybeSingle();
  if (identity?.discord && post && (post.status !== "published" || post.access !== "public") && post.author_id !== identity.id) {
    if ((await getSessionProfile())?.role !== "admin") return missing();
  }
  if (error || !post || !referencesMedia(post.cover_image_url,post.content_json,"/api/draft-media/"+id+"/"+digest)) return missing();
  const {data} = await createAdminClient().storage.from(BUCKET).download(id+"/"+digest);
  if (!data || !["image/png","image/gif"].includes(data.type)) return missing();
  return new Response(data,{headers:{"Content-Type":data.type,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store"}});
}

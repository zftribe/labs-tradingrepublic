import { createClient } from "@/utils/supabase/server";
import { createAdminClient } from "@/utils/supabase/admin";
import { BUCKET, referencesMedia, SHA, UUID } from "@/lib/draft-import";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: {params: Promise<{id:string; digest:string}>}) {
  const {id,digest} = await context.params;
  const missing = () => new Response(null,{status:404,headers:{"Cache-Control":"private, no-store"}});
  if (!UUID.test(id) || !SHA.test(digest)) return missing();
  // RLS decides which callers may see the post. Only then read the private
  // storage object, and only when that exact URL is referenced by the post.
  const db = await createClient();
  const {data: post,error} = await db.from("posts").select("cover_image_url,content_json").eq("id",id).maybeSingle();
  if (error || !post || !referencesMedia(post.cover_image_url,post.content_json,"/api/draft-media/"+id+"/"+digest)) return missing();
  const {data} = await createAdminClient().storage.from(BUCKET).download(id+"/"+digest);
  if (!data || !["image/png","image/gif"].includes(data.type)) return missing();
  return new Response(data,{headers:{"Content-Type":data.type,"X-Content-Type-Options":"nosniff","Cache-Control":"private, no-store"}});
}

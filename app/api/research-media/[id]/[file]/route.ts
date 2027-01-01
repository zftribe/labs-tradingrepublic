import { getSessionProfile } from "@/lib/auth";
import { PREVIEW } from "@/lib/preview";
import { researchAccess } from "@/lib/discord";
import { isResearchImage, researchImageUrl } from "@/lib/research/images";
import { researchClient } from "@/lib/research/types";
import { createAdminClient } from "@/utils/supabase/admin";

export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function denied() {
  return new Response(null, { status: 404, headers });
}

type Params = { params: Promise<{ id: string; file: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { id, file } = await params;
  if (!isResearchImage(id, file)) return denied();
  try {
    const db = researchClient(createAdminClient());
    let allowed = false;
    if (await researchAccess() === "member") {
      const { data } = await db.from("posts").select("content_html")
        .eq("id", id).eq("status", "published").eq("access", "members").maybeSingle();
      // Deleted or still-in-draft pictures are not reader-visible.
      allowed = !!data?.content_html?.includes(`src="${researchImageUrl(id, file)}"`);
    }
    if (!allowed) {
      // Editors must also be able to preview uploads before publication.
      if (PREVIEW) return denied();
      const profile = await getSessionProfile();
      if (!profile) return denied();
      const { data } = await db.from("posts").select("author_id")
        .eq("id", id).eq("access", "members").maybeSingle();
      if (!data || (profile.role !== "admin" && profile.id !== data.author_id)) return denied();
    }
    const { data, error } = await db.storage.from("research-media").download(`${id}/${file}`);
    if (error || !data || !/^image\/(?:png|jpeg|gif|webp)$/.test(data.type)) return denied();
    return new Response(data, { headers: { ...headers, "Content-Type": data.type } });
  } catch {
    return denied();
  }
}

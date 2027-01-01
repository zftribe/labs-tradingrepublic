import { notFound } from "next/navigation";
import { requireAdmin, requireUser, teamIdentity, teamClient } from "@/lib/auth";
import { PostEditor } from "@/components/editor/post-editor";
import { PREVIEW, previewPostById } from "@/lib/preview";
import { researchClient } from "@/lib/research/types";

export async function EditPost({ id, admin = false }: { id: string; admin?: boolean }) {
  const profile = admin ? await requireAdmin() : await requireUser();

  if (PREVIEW) {
    const post = previewPostById(id);
    if (!post) notFound();
    return (
      <PostEditor post={{ ...post, access: "public" }} initialTags={[]} preview />
    );
  }

  const supabase = researchClient(await teamClient());

  const { data: post } = await supabase
    .from("posts")
    .select("*")
    .eq("id", id)
    .single();
  if (!post || (!admin && post.author_id !== profile.id)) notFound();

  const { data: tagRows } = await supabase
    .from("post_tags")
    .select("tag_id")
    .eq("post_id", id);
  const tagIds = (tagRows ?? []).map((r) => r.tag_id);

  let tags: string[] = [];
  if (tagIds.length) {
    const { data: t } = await supabase
      .from("tags")
      .select("name")
      .in("id", tagIds);
    tags = (t ?? []).map((r) => r.name);
  }

  const confirmPassword = post.author_id !== profile.id && Boolean((await teamIdentity())?.discord);
  return <PostEditor key={post.id} confirmPassword={confirmPassword} post={post} initialTags={tags} />;
}

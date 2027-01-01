"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/utils/supabase/admin";
import { requireUser, teamClient } from "@/lib/auth";
import { slugify } from "@/lib/slug";
import { renderPostHtml } from "@/lib/sanitize";
import { PREVIEW } from "@/lib/preview";
import type { Json } from "@/lib/database.types";

// Slug uniqueness is global (posts.slug has a UNIQUE constraint), but a normal
// RLS-scoped client can't see other authors' drafts, so two authors would both
// land on "untitled" and the second write would fail the constraint. Check
// existence with the service-role client so we compare against every slug; edits
// are separately authorized by editablePost.
async function uniqueSlug(base: string, excludeId?: string): Promise<string> {
  const admin = createAdminClient();
  const root = slugify(base);
  for (let i = 0; ; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const { data } = await admin
      .from("posts")
      .select("id")
      .eq("slug", candidate)
      .maybeSingle();
    if (!data || data.id === excludeId) return candidate;
  }
}

export async function createDraft() {
  if (PREVIEW) {
    redirect("/dashboard/posts/new/edit");
  }
  const profile = await requireUser();
  const supabase = await teamClient();
  // A fresh draft only needs a globally-unique placeholder slug; it gets
  // re-derived from the title on first save. A random suffix is collision-proof
  // without the extra round-trips of a uniqueSlug lookup (which matters because
  // the DB is a cross-region round-trip away).
  const slug = `untitled-${crypto.randomUUID().slice(0, 8)}`;

  const { data, error } = await supabase
    .from("posts")
    .insert({ author_id: profile.id, title: "Untitled", slug })
    .select("id")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Could not create draft");
  }
  redirect(`/dashboard/posts/${data.id}/edit`);
}

// Admin moderation can open another author's post from /admin/posts.
// Check ownership before every operation, including writes to post_tags.
async function editablePost(id: string) {
  const profile = await requireUser();
  const db = await teamClient();
  const { data } = await db.from("posts").select("author_id").eq("id", id).single();
  if (!data || (data.author_id !== profile.id && profile.role !== "admin")) {
    throw new Error("Post not found");
  }
  return db;
}

export async function savePost(
  id: string,
  input: {
    title: string;
    excerpt: string | null;
    cover_image_url: string | null;
    content_json: Json;
  },
) {
  const supabase = await editablePost(id);

  // Keep the slug in sync with the title while still a draft; freeze it once
  // published so shared links never break.
  const { data: current } = await supabase
    .from("posts")
    .select("status")
    .eq("id", id)
    .single();

  const slug =
    current?.status === "draft"
      ? await uniqueSlug(input.title || "untitled", id)
      : undefined;

  const { error } = await supabase
    .from("posts")
    .update({
      title: input.title,
      excerpt: input.excerpt,
      cover_image_url: input.cover_image_url,
      content_json: input.content_json,
      ...(slug ? { slug } : {}),
    })
    .eq("id", id);

  if (error) throw new Error(error.message);
  return { slug };
}

export async function setPostTags(postId: string, tagNames: string[]) {
  const supabase = await editablePost(postId);

  const names = Array.from(
    new Set(tagNames.map((t) => t.trim()).filter(Boolean)),
  ).slice(0, 8);

  const tagIds: string[] = [];
  for (const name of names) {
    const slug = slugify(name);
    const { data: existing } = await supabase
      .from("tags")
      .select("id")
      .eq("slug", slug)
      .maybeSingle();
    if (existing) {
      tagIds.push(existing.id);
      continue;
    }
    const { data: created } = await supabase
      .from("tags")
      .insert({ name, slug })
      .select("id")
      .single();
    if (created) tagIds.push(created.id);
  }

  await supabase.from("post_tags").delete().eq("post_id", postId);
  if (tagIds.length) {
    await supabase
      .from("post_tags")
      .insert(tagIds.map((tag_id) => ({ post_id: postId, tag_id })));
  }
}

export async function publishPost(id: string) {
  const supabase = await editablePost(id);

  const { data: post, error: fetchErr } = await supabase
    .from("posts")
    .select("slug, content_json, published_at")
    .eq("id", id)
    .single();
  if (fetchErr || !post) throw new Error(fetchErr?.message ?? "Post not found");

  const html = renderPostHtml(post.content_json);

  const { error } = await supabase
    .from("posts")
    .update({
      status: "published",
      content_html: html,
      published_at: post.published_at ?? new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  revalidatePath(`/posts/${post.slug}`);
  revalidatePath("/dashboard");
}

export async function unpublishPost(id: string) {
  const supabase = await editablePost(id);

  const { data: post } = await supabase
    .from("posts")
    .select("slug")
    .eq("id", id)
    .single();

  const { error } = await supabase
    .from("posts")
    .update({ status: "draft" })
    .eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  if (post) revalidatePath(`/posts/${post.slug}`);
  revalidatePath("/dashboard");
}

export async function deletePost(id: string) {
  const supabase = await editablePost(id);

  const { data: post } = await supabase
    .from("posts")
    .select("slug, status")
    .eq("id", id)
    .single();

  const { error } = await supabase.from("posts").delete().eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/");
  if (post?.status === "published") revalidatePath(`/posts/${post.slug}`);
  revalidatePath("/dashboard");
  redirect("/dashboard");
}

export async function prepareImage(extension: string, postId?: string) {
  if (PREVIEW) throw new Error("Uploads disabled");
  const profile = await requireUser();
  if (!/^(png|jpe?g|gif|webp)$/i.test(extension)) throw new Error("Unsupported image");
  if (postId) {
    if (!/^[a-f0-9-]{36}$/i.test(postId)) throw new Error("Invalid post");
    await editablePost(postId);
  }
  const path = profile.id + "/" + (postId ? postId + "/" : "avatar-") + crypto.randomUUID() + "." + extension;
  const { data, error } = await createAdminClient().storage.from("post-media").createSignedUploadUrl(path);
  if (error || !data) throw new Error("Upload unavailable");
  return { path, token: data.token };
}

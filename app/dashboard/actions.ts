"use server";

import { revalidatePath } from "next/cache";
import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { createAdminClient } from "@/utils/supabase/admin";
import { requireUser, teamClient, teamIdentity } from "@/lib/auth";
import { confirmedAdmin } from "@/lib/confirm-admin";
import { slugify } from "@/lib/slug";
import { renderPostHtml } from "@/lib/sanitize";
import { PREVIEW } from "@/lib/preview";
import type { Json } from "@/lib/database.types";
import { confirmationRequired as denied, researchClient, type PostAccess } from "@/lib/research/types";
import { hasImage, hasPublicImage, imageWarning, researchImageUrl } from "@/lib/research/images";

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
async function editablePost(id: string, { password }: { password?: string } = {}) {
  const profile = await requireUser();
  const db = researchClient(await teamClient());
  const { data } = await db.from("posts").select("author_id").eq("id", id).single();
  if (!data || (data.author_id !== profile.id && profile.role !== "admin")) {
    throw new Error("Post not found");
  }
  if (data.author_id === profile.id) return db;
  const identity = await teamIdentity();
  if (!identity || identity.id !== profile.id) return null;
  if (!identity.discord) return db;
  const { digest } = identity;
  if (!digest) return null;

  // The database checks both lifetimes. No browser timestamp or grant is accepted.
  const check = (verifiedAt: string | null) => db.rpc("discord_post_confirmed", {
    p_digest: digest, p_post: id, p_verified_at: verifiedAt,
  });
  if (!password) {
    const active = await check(null);
    return !active.error && active.data ? db : null;
  }
  // A second tab may have confirmed while the dialog was open. Always
  // verify an explicit password, even when a grant already exists.
  const admin = await confirmedAdmin(password);
  if (admin?.id !== profile.id || admin.verifiedAt == null) return null;
  const grant = await check(admin.verifiedAt);
  return !grant.error && grant.data ? db : null;
}

export async function confirmPostEdit(id: string, password?: string) {
  return Boolean(await editablePost(id, { password }));
}

function checkAccess(access: PostAccess) {
  if (access !== "members" && access !== "public") throw new Error("Invalid access");
}

// Access changes are explicit. A delayed autosave from an older tab must
// never turn a members post public or save private edits into a public row.
export async function changePostAccess(id: string, expected: PostAccess, next: PostAccess, password?: string) {
  const db = await editablePost(id, { password });
  if (!db) return denied;
  checkAccess(expected);
  checkAccess(next);
  const { data: post } = await db.from("posts")
    .select("access, content_html, content_json, cover_image_url, updated_at")
    .eq("id", id).single();
  const conflict = "The post changed. Reload it before changing access.";
  if (!post || post.access !== expected) return conflict;
  if (hasImage(post.content_json) || /<img\b/i.test(post.content_html ?? "")) return imageWarning[next];
  if (next === "members" && post.cover_image_url?.includes("/api/draft-media/")) {
    return "Replace the imported cover with a public cover or remove it first.";
  }
  const { error } = await db.from("posts").update({ access: next })
    .eq("id", id).eq("access", expected).eq("updated_at", post.updated_at).select("id").single();
  // The trigger also inspects JSON outside the editor's normal content tree.
  if (error) return error.message === imageWarning[next] ? imageWarning[next] : conflict;
  revalidatePath("/", "layout");
  return null;
}

export async function savePost(
  id: string,
  input: {
    access: PostAccess;
    title: string;
    excerpt: string | null;
    cover_image_url: string | null;
    content_json: Json;
  },
) {
  const supabase = await editablePost(id);
  if (!supabase) return { error: denied };
  checkAccess(input.access);
  if (input.access === "members" && hasPublicImage(id, input.content_json)) {
    return { error: imageWarning.pasted };
  }

  // Keep the slug in sync with the title while still a draft; freeze it once
  // published so shared links never break.
  const { data: current } = await supabase
    .from("posts")
    .select("status")
    .eq("id", id)
    .single();

  if (!current) throw new Error("Post not found");
  const slug =
    current.status === "draft"
      ? await uniqueSlug(input.title || "untitled", id)
      : undefined;

  const { error } = await supabase
    .from("posts")
    .update({
      title: input.title,
      excerpt: input.excerpt,
      cover_image_url: input.cover_image_url,
      content_json: input.content_json,
      // An unpublished draft can still carry the former public images in
      // rendered HTML. Publish regenerates it from the saved editor state.
      ...(slug ? { slug, content_html: null } : {}),
    })
    .eq("id", id).eq("status", current.status).eq("access", input.access).select("id").single();

  if (error) throw new Error(error.message);
  return { slug };
}

export async function setPostTags(postId: string, tagNames: string[]) {
  const supabase = await editablePost(postId);
  if (!supabase) return denied;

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

export async function publishPost(id: string, access: PostAccess) {
  const supabase = await editablePost(id);
  if (!supabase) return denied;
  checkAccess(access);

  const { data: post, error: fetchErr } = await supabase
    .from("posts")
    .select("content_json, published_at, updated_at")
    .eq("id", id).eq("access", access)
    .single();
  if (fetchErr || !post) throw new Error(fetchErr?.message ?? "Post not found");

  if (access === "members" && hasPublicImage(id, post.content_json)) {
    throw new Error("Remove public pictures before publishing");
  }
  const html = renderPostHtml(post.content_json);

  const { error } = await supabase
    .from("posts")
    .update({
      status: "published",
      content_html: html,
      published_at: post.published_at ?? new Date().toISOString(),
    })
    .eq("id", id).eq("access", access).eq("updated_at", post.updated_at).select("id").single();
  if (error) throw new Error(error.message);

  revalidatePath("/", "layout");
}

export async function unpublishPost(id: string, password?: string) {
  const supabase = await editablePost(id, { password });
  if (!supabase) return denied;

  const { error } = await supabase
    .from("posts")
    .update({ status: "draft" })
    .eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/", "layout");
}

export async function deletePost(id: string, password?: string) {
  const supabase = await editablePost(id, { password });
  if (!supabase) return denied;

  const { error } = await supabase.from("posts").delete().eq("id", id);
  if (error) throw new Error(error.message);

  revalidatePath("/", "layout");
  redirect("/dashboard");
}

export async function prepareImage(extension: string, postId?: string, access?: PostAccess, cover = false) {
  if (PREVIEW) throw new Error("Uploads disabled");
  const profile = await requireUser();
  if (!/^(png|jpe?g|gif|webp)$/i.test(extension)) throw new Error("Unsupported image");
  const file = randomUUID() + "." + extension.toLowerCase();
  let bucket = "post-media";
  let path = profile.id + "/avatar-" + file;
  let privateUrl: string | null = null;
  if (postId) {
    if (!/^[a-f0-9-]{36}$/i.test(postId)) throw new Error("Invalid post");
    const db = await editablePost(postId);
    if (!db) return denied;
    if (!access) throw new Error("Missing access");
    checkAccess(access);
    const { data: post } = await db.from("posts").select("access").eq("id", postId).single();
    if (post?.access !== access) throw new Error("Reload the post before uploading");
    // The teaser cover is deliberately public. Body uploads use the saved
    // audience and never obtain a public storage URL for a members post.
    if (post.access === "members" && cover !== true) {
      bucket = "research-media";
      path = postId + "/" + file;
      privateUrl = researchImageUrl(postId, file);
    } else {
      path = profile.id + "/" + postId + "/" + file;
    }
  }
  const { data, error } = await createAdminClient().storage.from(bucket).createSignedUploadUrl(path);
  if (error || !data) throw new Error("Upload unavailable");
  return { bucket, path, privateUrl, token: data.token };
}

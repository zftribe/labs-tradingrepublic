import type { Json } from "@/lib/database.types";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const postId = new RegExp(`^${uuid}$`);
const imageFile = new RegExp(`^${uuid}\\.(?:png|jpe?g|gif|webp)$`);

export function isResearchImage(id: string, file: string) {
  return postId.test(id) && imageFile.test(file);
}

export function researchImageUrl(id: string, file: string) {
  if (!isResearchImage(id, file)) throw new Error("Invalid research image");
  return `/api/research-media/${id}/${file}`;
}

// Also inspect pasted and nested Tiptap nodes. A public image does not
// become private when the surrounding post changes audience.
export function hasImage(doc: Json, invalid: (src: string) => boolean = () => true): boolean {
  if (!doc || typeof doc !== "object") return false;
  if (Array.isArray(doc)) return doc.some(node => hasImage(node, invalid));
  if (doc.type === "image") {
    const attrs = doc.attrs;
    return !attrs || typeof attrs !== "object" || Array.isArray(attrs) ||
      typeof attrs.src !== "string" || invalid(attrs.src);
  }
  return hasImage(doc.content ?? null, invalid);
}

export function hasPublicImage(id: string, doc: Json) {
  const prefix = `/api/research-media/${id}/`;
  return hasImage(doc, src => !src.startsWith(prefix) || !isResearchImage(id, src.slice(prefix.length)));
}

export const imageWarning =
  "Remove all pictures from the body and save the draft or update the live post first. Existing public pictures stay public. Upload new pictures after changing access.";

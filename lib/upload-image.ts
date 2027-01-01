import { prepareImage } from "@/app/dashboard/actions";
import { createClient } from "@/utils/supabase/client";
import type { PostAccess } from "@/lib/research/types";

export class UploadConfirmationError extends Error {}

export async function uploadImage(file: File, postId?: string, access?: PostAccess, cover = false) {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "png";
  const result = await prepareImage(extension, postId, access, cover);
  if (typeof result === "string") throw new UploadConfirmationError(result);
  const { path, token, bucket: name, privateUrl } = result;
  const bucket = createClient().storage.from(name);
  const { error } = await bucket.uploadToSignedUrl(path, token, file, { cacheControl: privateUrl ? "0" : "3600" });
  if (error) throw error;
  return privateUrl ?? bucket.getPublicUrl(path).data.publicUrl;
}

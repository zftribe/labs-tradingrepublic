import { prepareImage } from "@/app/dashboard/actions";
import { createClient } from "@/utils/supabase/client";

export async function uploadImage(file: File, postId?: string) {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "png";
  const { path, token } = await prepareImage(extension, postId);
  const bucket = createClient().storage.from("post-media");
  const { error } = await bucket.uploadToSignedUrl(path, token, file, { cacheControl: "3600" });
  if (error) throw error;
  return bucket.getPublicUrl(path).data.publicUrl;
}

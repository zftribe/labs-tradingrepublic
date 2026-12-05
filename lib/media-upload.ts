export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
// The checked-in post-media migration defines 5 MiB for images.
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const VIDEOS = ["video/mp4", "video/webm"];
const progressListeners = new Map<string, (percent: number) => void>();

export function trackMediaUpload(path: string, listener: (percent: number) => void) {
  progressListeners.set(`/storage/v1/object/post-media/${path}`, listener);
  return () => { progressListeners.delete(`/storage/v1/object/post-media/${path}`); };
}

export const mediaFetch: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  let pathname: string;
  try { pathname = decodeURIComponent(new URL(url).pathname); } catch { return fetch(input, init); }
  const listener = progressListeners.get(pathname);
  return listener ? uploadProgressFetch(listener)(input, init) : fetch(input, init);
};

export function validateMedia(file: Pick<File, "type" | "size">, kind: "image" | "video") {
  if (!(kind === "video" ? VIDEOS : IMAGES).includes(file.type)) {
    throw new Error(kind === "video" ? "Choose an MP4 or WebM video." : "Choose a PNG, JPEG, WebP or GIF image.");
  }
  if (file.size === 0) throw new Error("This file is empty. Choose another file.");
  const limit = kind === "video" ? VIDEO_MAX_BYTES : IMAGE_MAX_BYTES;
  if (file.size > limit) throw new Error(kind === "video" ? "Video is too large. Choose a clip up to 50 MB." : "Image is too large. Choose an image or GIF up to 5 MB.");
}

export function mediaUploadError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/size|large|exceed|mime|content.type|413|415/i.test(message)) {
    return "Storage rejected this file. The configured bucket size or file type limit may be lower. Contact an admin; try a smaller file.";
  }
  return "Upload failed. Check your connection and sign-in, then try again.";
}

// Supabase's upload API uses fetch, which has no upload progress events.
// Keep its URL, authentication, FormData and response handling; use XHR only
// for the storage POST so progress reflects bytes sent, not a timer.
export function uploadProgressFetch(onProgress: (percent: number) => void): typeof fetch {
  return async (input, init) => {
    if (init?.method !== "POST" || !String(input).includes("/storage/v1/object/")) return fetch(input, init);
    return new Promise<Response>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", String(input));
      new Headers(init.headers).forEach((value, key) => xhr.setRequestHeader(key, value));
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.min(99, Math.round(event.loaded / event.total * 100)));
      };
      xhr.onload = () => {
        if (xhr.status === 0) { reject(new Error("Network upload failed")); return; }
        resolve(new Response(xhr.responseText, { status: xhr.status, statusText: xhr.statusText, headers: { "Content-Type": "application/json" } }));
      };
      xhr.onerror = () => reject(new Error("Network upload failed"));
      xhr.onabort = () => reject(new DOMException("Upload aborted", "AbortError"));
      xhr.timeout = 10 * 60 * 1000;
      xhr.ontimeout = () => reject(new Error("Upload timed out"));
      if (init.signal?.aborted) { reject(new DOMException("Upload aborted", "AbortError")); return; }
      init.signal?.addEventListener("abort", () => xhr.abort(), { once: true });
      xhr.send(init.body as XMLHttpRequestBodyInit);
    });
  };
}

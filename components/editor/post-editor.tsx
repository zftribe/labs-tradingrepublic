"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { useModerationPassword } from "@/components/moderation";
import { toast } from "sonner";
import { ExternalLink, Loader2, Trash2 } from "lucide-react";
import { uploadImage, UploadConfirmationError } from "@/lib/upload-image";
import { getExtensions } from "@/lib/tiptap/extensions";
import { cleanTiptapDoc } from "@/lib/tiptap/clean";
import { hasImage, hasPublicImage, imageWarning } from "@/lib/research/images";
import { confirmationRequired, type PostAccess, type ResearchPost } from "@/lib/research/types";
import {
  confirmPostEdit,
  changePostAccess,
  savePost,
  setPostTags,
  publishPost,
  unpublishPost,
  deletePost,
} from "@/app/dashboard/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Toolbar } from "./toolbar";
import { CoverCropDialog } from "./cover-crop-dialog";

type SaveState = "idle" | "saving" | "saved";

export function PostEditor({
  post,
  initialTags,
  confirmPassword = false,
  preview = false,
}: {
  post: ResearchPost;
  initialTags: string[];
  confirmPassword?: boolean;
  preview?: boolean;
}) {
  const { ask, prompt } = useModerationPassword(confirmPassword);
  // Coalesce simultaneous refusals. Never retain the password in editor state.
  const pending = useRef<Promise<boolean> | null>(null);
  const confirmEdit = useCallback(() => {
    pending.current ??= (async () => {
      if (await confirmPostEdit(post.id)) return true;
      const password = await ask();
      if (password == null) return false;
      const ok = await confirmPostEdit(post.id, password);
      if (!ok) toast.error(confirmationRequired);
      return ok;
    })().finally(() => { pending.current = null; });
    return pending.current;
  }, [ask, post.id]);

  useEffect(() => {
    if (confirmPassword) void confirmEdit().catch(() => toast.error(confirmationRequired));
  }, [confirmEdit, confirmPassword]);

  const withConfirmation = useCallback(async <T,>(write: () => Promise<T>): Promise<T> => {
    const result = await write();
    const message = typeof result === "object" && result && "error" in result ? result.error : result;
    if (message === confirmationRequired && confirmPassword && await confirmEdit()) return write();
    return result;
  }, [confirmEdit, confirmPassword]);
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);

  const [status, setStatus] = useState(post.status);
  const [access, setAccess] = useState(post.access);
  // Paste/drop and autosave callbacks can outlive the render that created them.
  const audience = useRef(post.access);
  const [accessError, setAccessError] = useState("");
  const [changingAccess, setChangingAccess] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [uploads, setUploads] = useState(0);
  const uploading = uploads > 0;
  const [publishing, setPublishing] = useState(false);

  // Latest values, read inside the debounced save without stale closures.
  const initialTitle = post.title === "Untitled" ? "" : post.title;
  const initialExcerpt = post.excerpt ?? "";
  const title = useRef(initialTitle);
  const excerpt = useRef(initialExcerpt);
  const cover = useRef(post.cover_image_url ?? "");

  const [coverPreview, setCoverPreview] = useState(post.cover_image_url ?? "");
  const [cropState, setCropState] = useState<{ src: string | null; key: number }>(
    { src: null, key: 0 },
  );
  const savedTags = useRef(initialTags.join(", "));
  const [tagsValue, setTagsValue] = useState(initialTags.join(", "));

  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Live editor ref so the paste/drop handlers (captured once by editorProps)
  // always reach the current editor instance.
  const editorRef = useRef<Editor | null>(null);

  const loaded = useRef<string | null>(null);
  const editor = useEditor({
    extensions: getExtensions(),
    content: cleanTiptapDoc(post.content_json) as object,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class:
          "tiptap prose-tr min-h-[360px] px-4 py-4 focus:outline-none",
      },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
              void insertImageFile(file);
              return true;
            }
          }
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = (event as DragEvent).dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const images = Array.from(files).filter((f) =>
          f.type.startsWith("image/"),
        );
        if (images.length === 0) return false;
        event.preventDefault();
        images.forEach((f) => void insertImageFile(f));
        return true;
      },
    },
    // Tiptap can normalize nodes on mount. Start from its loaded document.
    onCreate: ({ editor }) => { loaded.current = JSON.stringify(editor.getJSON()); },
    onUpdate: ({ editor, transaction }) => {
      // A focus transaction can append a trailing paragraph without a user edit.
      if (!transaction.docChanged) return;
      const doc = JSON.stringify(editor.getJSON());
      if (loaded.current === null || loaded.current === doc) return;
      loaded.current = doc;
      scheduleSave();
    },
  });

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  const doSave = useCallback(async (): Promise<boolean> => {
    if (!editor) return false;
    if (preview) {
      setSaveState("saved");
      return true;
    }
    setSaveState("saving");
    try {
      const result = await withConfirmation(() => savePost(post.id, {
        access: audience.current,
        title: title.current.trim() || "Untitled",
        excerpt: excerpt.current.trim() || null,
        cover_image_url: cover.current || null,
        // ProseMirror builds node.attrs with Object.create(null); Next's server
        // action serialization drops null-prototype objects, silently losing
        // every media node's src. Round-trip to plain objects first.
        content_json: JSON.parse(JSON.stringify(editor.getJSON())),
      }));
      if (result.error) {
        setSaveState("idle");
        toast.error(result.error, { id: "post-save-error" });
        return false;
      }
      setAccessError(current => current === imageWarning.pasted ? "" : current);
      setSaveState("saved");
      return true;
    } catch {
      setSaveState("idle");
      toast.error("Couldn't save changes");
      return false;
    }
  }, [withConfirmation, editor, post.id, preview]);

  const scheduleSave = useCallback(() => {
    setSaveState("saving");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(doSave, 1200);
  }, [doSave]);

  async function changeAccess(next: PostAccess) {
    setAccessError("");
    if (!editor || next === access) return;
    const doc = JSON.parse(JSON.stringify(editor.getJSON()));
    if (hasImage(doc)) {
      setAccessError(access === "members" && hasPublicImage(post.id, doc)
        ? imageWarning.pasted : imageWarning[next]);
      return;
    }
    if ((status === "published" || next === "public") && !window.confirm(next === "public"
      ? "Allow anyone to read this post? Published posts become public immediately."
      : "Limit this post to Citizen and Eternals members immediately? The title, cover, excerpt and date stay public.")) return;
    setChangingAccess(true);
    try {
      const error = preview ? null : await withConfirmation(() => changePostAccess(post.id, access, next));
      if (error) {
        setAccessError(error);
        return;
      }
      audience.current = next;
      setAccess(next);
    } catch {
      setAccessError("Couldn’t change access. Reload to check before uploading pictures.");
    } finally {
      setChangingAccess(false);
    }
  }

  async function uploadFile(file: File, isCover = false): Promise<string | null> {
    if (preview) {
      throw new Error("preview");
    }
    const upload = () => uploadImage(file, post.id, audience.current, isCover);
    try {
      return await upload();
    } catch (error) {
      if (!(error instanceof UploadConfirmationError)) throw error;
      if (confirmPassword && await confirmEdit()) return upload();
      toast.error(error.message);
      return null;
    }
  }

  // Upload a File and insert it at the cursor — shared by the toolbar button,
  // paste, and drag-and-drop.
  async function insertImageFile(file: File) {
    const ed = editorRef.current;
    if (!ed) return;
    if (preview) {
      toast.info("Uploads are disabled in preview mode.");
      return;
    }
    setUploads(n => n + 1);
    try {
      const url = await uploadFile(file);
      if (!url) return;
      ed.chain().focus().setImage({ src: url, alt: file.name }).run();
    } catch {
      toast.error("Image upload failed");
    } finally {
      setUploads(n => n - 1);
    }
  }

  function handleInlineImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) void insertImageFile(file);
  }

  function openCropper(src: string) {
    setCropState((s) => ({ src, key: s.key + 1 }));
  }
  function closeCropper() {
    setCropState((s) => ({ ...s, src: null }));
  }

  // New cover from a file picker.
  function handleCover(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (preview) {
      toast.info("Uploads are disabled in preview mode.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => openCropper(reader.result as string);
    reader.readAsDataURL(file);
  }

  // Re-crop the current cover. Fetch it to a data URL so the crop canvas is
  // never tainted (Supabase storage allows CORS).
  async function handleAdjustCover() {
    if (preview) {
      toast.info("Uploads are disabled in preview mode.");
      return;
    }
    if (!cover.current) return;
    try {
      const res = await fetch(cover.current);
      const blob = await res.blob();
      const reader = new FileReader();
      reader.onload = () => openCropper(reader.result as string);
      reader.readAsDataURL(blob);
    } catch {
      toast.error("Couldn't load cover for editing");
    }
  }

  async function handleCroppedCover(blob: Blob) {
    closeCropper();
    setUploads(n => n + 1);
    try {
      const file = new File([blob], "cover.jpg", { type: "image/jpeg" });
      const url = await uploadFile(file, true);
      if (!url) return;
      cover.current = url;
      setCoverPreview(url);
      scheduleSave();
    } catch {
      toast.error("Cover upload failed");
    } finally {
      setUploads(n => n - 1);
    }
  }

  async function saveTags() {
    if (preview) return true;
    const names = tagsValue
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    try {
      const error = await withConfirmation(() => setPostTags(post.id, names));
      if (error) {
        toast.error(error);
        return false;
      }
      savedTags.current = tagsValue;
      return true;
    } catch {
      toast.error("Couldn't save tags");
      return false;
    }
  }

  async function handlePublish() {
    if (preview) {
      setStatus("published");
      toast.success("Published (preview — nothing is saved)");
      return;
    }
    setPublishing(true);
    try {
      const wasPublished = status === "published";
      if (saveTimer.current) clearTimeout(saveTimer.current);
      // Don't publish stale content if the save failed.
      const saved = await doSave();
      if (!saved) return; // doSave already reported the failure.
      if (!await saveTags()) return;
      const error = await withConfirmation(() => publishPost(post.id, audience.current));
      if (error) { toast.error(error); return; }
      setStatus("published");
      toast.success(wasPublished ? "Changes are live" : "Published");
      router.refresh();
    } catch {
      toast.error("Couldn't publish");
    } finally {
      setPublishing(false);
    }
  }

  async function handleUnpublish() {
    if (preview) {
      setStatus("draft");
      toast.success("Moved back to draft (preview)");
      return;
    }
    setPublishing(true);
    try {
      const error = await withConfirmation(() => unpublishPost(post.id));
      if (error) { toast.error(error); return; }
      setStatus("draft");
      toast.success("Moved back to draft");
      router.refresh();
    } catch {
      toast.error("Couldn't unpublish");
    } finally {
      setPublishing(false);
    }
  }

  async function handleDelete() {
    if (preview) {
      toast.info("Delete is disabled in preview mode.");
      return;
    }
    if (!window.confirm("Delete this post? This cannot be undone.")) return;
    try {
      const error = await withConfirmation(() => deletePost(post.id));
      if (error) { toast.error(error); return; }
    } catch {
      toast.error("Couldn't delete");
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 [&_button]:min-h-11 [&_button]:min-w-11" inert={changingAccess}>
      {prompt}
      {/* Top bar */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Badge variant={status === "published" ? "default" : "secondary"}>
            {status === "published" ? "Published" : "Draft"}
          </Badge>
          <span className="text-xs text-muted-foreground">
            {saveState === "saving"
              ? "Saving…"
              : saveState === "saved"
                ? "Saved"
                : ""}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {status === "published" && (
            <Button asChild variant="ghost" size="sm" className="min-h-11">
              <a href={`/${access === "members" ? "research" : "posts"}/${post.slug}`} target="_blank" rel="noreferrer">
                View <ExternalLink className="ml-1 h-3.5 w-3.5" />
              </a>
            </Button>
          )}
          {status === "published" && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleUnpublish}
              disabled={publishing}
            >
              Unpublish
            </Button>
          )}
          <Button size="sm" onClick={handlePublish} disabled={publishing || uploading}>
            {publishing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : status === "published" ? (
              "Update"
            ) : (
              "Publish"
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleDelete}
            title="Delete post"
          >
            <Trash2 className="h-4 w-4 text-destructive" />
          </Button>
        </div>
      </div>

      <div className="mb-6 grid gap-2">
        <Label htmlFor="access">Who can read this post?</Label>
        <select
          id="access"
          value={access}
          disabled={!editor || uploading || publishing || changingAccess || saveState === "saving"}
          onChange={(event) => void changeAccess(event.target.value as PostAccess)}
          aria-describedby="access-help"
          className="h-11 w-full rounded-lg border border-input bg-card px-3 text-sm sm:w-80"
        >
          <option value="public">Public</option>
          <option value="members">ZFT Research · Members only</option>
        </select>
        <p id="access-help" className="text-sm text-muted-foreground">
          {access === "members"
            ? "Only Citizen and Eternals members can read the body. The title, date, cover and excerpt are public."
            : "Anyone can read a published post. Choose members only before uploading private pictures."}
        </p>
        {accessError && <p role="alert" className="text-sm text-destructive">{accessError}</p>}
      </div>

      {/* Cover */}
      <div className="mb-4">
        <input
          ref={coverInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleCover}
        />
        {coverPreview ? (
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={coverPreview}
              alt="Cover"
              className="aspect-[2/1] w-full rounded-xl object-cover"
            />
            <div className="absolute right-3 top-3 flex gap-2">
              <Button variant="secondary" size="sm" onClick={handleAdjustCover}>
                Adjust
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => coverInputRef.current?.click()}
              >
                Replace
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  cover.current = "";
                  setCoverPreview("");
                  scheduleSave();
                }}
              >
                Remove
              </Button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => coverInputRef.current?.click()}
            className="flex aspect-[3/1] w-full cursor-pointer items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground hover:bg-accent"
          >
            {uploading ? "Uploading…" : "Add a cover image"}
          </button>
        )}
      </div>

      {/* Title */}
      <textarea
        defaultValue={initialTitle}
        onChange={(e) => {
          title.current = e.target.value;
          scheduleSave();
        }}
        placeholder="Post title"
        rows={1}
        className="mb-3 min-h-12 field-sizing-content w-full resize-none bg-transparent font-display text-3xl font-extrabold tracking-tight outline-none placeholder:text-muted-foreground/50"
      />

      {/* Editor */}
      <div className="rounded-xl border border-border bg-card">
        <Toolbar
          editor={editor}
          membersOnly={access === "members"}
          onPickImage={() => fileInputRef.current?.click()}
          uploading={uploading}
        />
        <EditorContent editor={editor} />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleInlineImage}
        />
      </div>

      {/* Meta */}
      <div className="mt-8 grid gap-5">
        <div className="grid gap-2">
          <Label htmlFor="excerpt">Excerpt</Label>
          <Textarea
            id="excerpt"
            className="min-h-12"
            defaultValue={initialExcerpt}
            onChange={(e) => {
              excerpt.current = e.target.value;
              scheduleSave();
            }}
            placeholder="A short summary shown on the home page and social cards."
            rows={2}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="tags">Tags</Label>
          <Input
            id="tags"
            className="min-h-12"
            value={tagsValue}
            onChange={(e) => setTagsValue(e.target.value)}
            onBlur={() => { if (tagsValue !== savedTags.current) void saveTags(); }}
            placeholder="markets, research, macro"
          />
          <p className="text-xs text-muted-foreground">
            Comma-separated, up to 8.
          </p>
        </div>
      </div>

      <CoverCropDialog
        key={cropState.key}
        src={cropState.src}
        onCancel={closeCropper}
        onCropped={handleCroppedCover}
      />
    </div>
  );
}

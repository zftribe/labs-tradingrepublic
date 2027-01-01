import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";
import * as React from "react";
import { createRoot } from "react-dom/client";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";

function load(path, imports = {}, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    fileName: path,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, process: { env: {} }, require(name) {
    assert.ok(name in imports, "Unexpected dependency " + name);
    return imports[name];
  }, ...globals });
  return exports;
}

const images = load("lib/research/images.ts");
const picture = src => ({ type: "doc", content: [{ type: "blockquote",
  content: [{ type: "image", attrs: { src } }] }] });

// Run the server actions and browser upload helper against one isolated row.
// Only inject a DB failure when explicitly testing the trigger fallback.
function fixture(updateError) {
  const id = crypto.randomUUID();
  const author = crypto.randomUUID();
  const row = {
    id, author_id: author, status: "published", slug: "example", access: "public",
    content_json: { type: "doc", content: [] }, content_html: "<p>Example</p>",
    updated_at: new Date().toISOString(),
  };
  const buckets = [];
  const invalidations = [];
  const cache = {
    revalidatePath(...args) { invalidations.push([...args, row.access, row.status]); },
  };
  const db = {
    from(table) {
      assert.equal(table, "posts");
      let matches = true;
      let changes;
      return {
        select() { return this; },
        update(input) { changes = input; return this; },
        delete() { changes = { status: "deleted" }; return this; },
        eq(name, value) { matches &&= row[name] === value; return this; },
        then(resolve) { resolve(this.single()); },
        single() {
          if (!matches) return { error: { message: "No matching row" } };
          if (changes && updateError) return { error: { message: updateError } };
          if (changes) Object.assign(row, changes);
          return { data: { ...row } };
        },
      };
    },
    storage: { from(bucket) {
      buckets.push(bucket);
      return {
        createSignedUploadUrl: () => ({ data: { token: crypto.randomUUID() } }),
        uploadToSignedUrl: () => ({}),
        getPublicUrl(path) {
          assert.equal(bucket, "post-media");
          return { data: { publicUrl: "https://example.test/" + path } };
        },
      };
    } },
  };
  const actions = load("app/dashboard/actions.ts", {
    "node:crypto": crypto, "next/cache": cache, "next/navigation": { redirect() {} },
    "@/lib/preview": { PREVIEW: false }, "@/lib/slug": {},
    "@/lib/sanitize": { renderPostHtml: () => "<p>Published</p>" },
    "@/lib/research/images": images, "@/lib/research/types": load("lib/research/types.ts"),
    "@/utils/supabase/admin": { createAdminClient: () => db },
    "@/lib/auth": { requireUser: () => ({ id: author, role: "author" }), teamClient: () => db },
  });
  const { uploadImage } = load("lib/upload-image.ts", {
    "@/app/dashboard/actions": actions, "@/utils/supabase/client": { createClient: () => db },
  });
  const admin = load("app/admin/actions.ts", {
    "next/cache": cache, "@supabase/supabase-js": {}, "@/lib/discord": {},
    "@/utils/supabase/admin": { createAdminClient: () => db },
    "@/lib/auth": { requireAdmin: () => ({ role: "admin" }) },
  });
  return { row, id, actions, buckets, uploadImage, admin, invalidations };
}

const refusal = "This post has public pictures. Create a members draft and upload the pictures privately.";

test("access change refuses both rendered and nested public pictures", async () => {
  const { row, id, actions } = fixture();
  row.content_html = '<img src="https://example.test/old.png">';
  assert.equal(await actions.changePostAccess(id, "public", "members"), refusal);
  row.content_html = "";
  row.content_json = picture("https://example.test/old.png");
  assert.equal(await actions.changePostAccess(id, "public", "members"), refusal);
  assert.equal(row.access, "public");
});

test("editor displays the exact 0006 refusal for new, published and trigger-only pictures", async () => {
  assert.ok(readFileSync("supabase/migrations/0006_research.sql", "utf8").includes(`raise exception '${refusal}'`));
  const window = new Window();
  const previous = { window: globalThis.window, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = window;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(window.document.body);
  const ignore = () => null;
  try {
    for (const source of ["editor", "published", "trigger", "members-paste"]) {
      const { row, actions } = fixture(source === "trigger" ? refusal : undefined);
      const pasted = source === "members-paste";
      if (pasted) {
        row.access = "members";
        row.content_json = picture("public.png");
      }
      if (source === "published") row.content_html = "<img>";
      const { PostEditor } = load("components/editor/post-editor.tsx", {
        react: React, "react/jsx-runtime": jsx, "next/navigation": { useRouter: ignore },
        "@tiptap/react": { EditorContent: ignore, useEditor: () => ({
          getJSON: () => source === "editor" ? picture("public.png") : row.content_json,
        }) },
        sonner: {}, "lucide-react": { ExternalLink: ignore, Loader2: ignore, Trash2: ignore },
        "@/lib/upload-image": {}, "@/lib/tiptap/extensions": { getExtensions: ignore },
        "@/lib/tiptap/clean": { cleanTiptapDoc: ignore }, "@/lib/research/images": images,
        "@/app/dashboard/actions": actions, "@/components/ui/button": { Button: ignore },
        "@/components/ui/input": { Input: ignore }, "@/components/ui/label": { Label: ignore },
        "@/components/ui/textarea": { Textarea: ignore }, "@/components/ui/badge": { Badge: ignore },
        "./toolbar": { Toolbar: ignore }, "./cover-crop-dialog": { CoverCropDialog: ignore },
      }, { window: { confirm: () => true } });
      await React.act(() => root.render(React.createElement(PostEditor, { key: row.id, post: row, initialTags: [] })));
      const picker = window.document.querySelector("#access");
      await React.act(async () => {
        picker.value = pasted ? "public" : "members";
        picker.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      const expected = pasted ? "Upload body pictures privately in this members post." : refusal;
      assert.deepEqual(Array.from(window.document.querySelectorAll('[role="alert"]'), el => el.textContent), [expected], source);
      assert.equal(picker.value, pasted ? "members" : "public");
      assert.equal(row.access, picker.value);
    }
  } finally {
    await React.act(() => root.unmount());
    globalThis.window = previous.window;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
    window.close();
  }
});

test("members body uses private storage and the checked route, cover stays public", async () => {
  const { row, id, actions, buckets, uploadImage } = fixture();
  assert.equal(await actions.changePostAccess(id, "public", "members"), null);
  assert.equal(row.access, "members");
  const file = { name: "picture.jpg" };
  const url = await uploadImage(file, id, "members");
  assert.deepEqual(buckets, ["research-media", "research-media"]);
  assert.ok(url.startsWith("/api/research-media/" + id + "/"));
  await actions.savePost(id, { access: "members", content_json: picture(url) });
  await actions.publishPost(id, "members");
  assert.equal(row.content_html, "<p>Published</p>");
  assert.match(await uploadImage(file, id, "members", true), /^https:/);
  assert.deepEqual(buckets.slice(2), ["post-media", "post-media"]);
});

test("mismatched audience cannot sign an upload, save or publish", async () => {
  const { row, id, actions, buckets } = fixture();
  row.access = "members";
  await assert.rejects(actions.prepareImage("png", id, "public"), /Reload/);
  assert.deepEqual(buckets, []);
  await assert.rejects(actions.savePost(id, { access: "public" }), /No matching row/);
  await assert.rejects(actions.publishPost(id, "public"), /No matching row/);
  assert.equal(row.access, "members");
});

test("members reject external and cross-post images even when pasted", async () => {
  const { row, id, actions } = fixture();
  row.access = "members";
  for (const src of ["https://example.test/public.png",
    images.researchImageUrl(crypto.randomUUID(), crypto.randomUUID() + ".png")]) {
    const result = await actions.savePost(id, { access: "members", content_json: picture(src) });
    assert.equal(result.error, "Upload body pictures privately in this members post.");
    row.content_json = picture(src);
    await assert.rejects(actions.publishPost(id, "members"), /Remove public pictures/);
  }
});

test("switching a published post to members invalidates the root layout after the write in the same action", async () => {
  const { id, actions, invalidations } = fixture();
  assert.equal(await actions.changePostAccess(id, "public", "members"), null);
  assert.deepEqual(invalidations, [["/", "layout", "members", "published"]]);
});

test("author and admin visibility changes invalidate every public listing and permalink", async () => {
  const { id, actions, admin, invalidations } = fixture();
  await actions.unpublishPost(id);
  assert.deepEqual(invalidations.splice(0), [["/", "layout", "public", "draft"]]);
  await actions.publishPost(id, "public");
  assert.deepEqual(invalidations.splice(0), [["/", "layout", "public", "published"]]);
  const form = new FormData();
  form.set("id", id);
  await admin.adminUnpublishPost(form);
  assert.deepEqual(invalidations.splice(0), [["/", "layout", "public", "draft"]]);
  await actions.deletePost(id);
  assert.deepEqual(invalidations, [["/", "layout", "public", "deleted"]]);
});

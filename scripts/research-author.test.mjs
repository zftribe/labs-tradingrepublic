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
function fixture(updateError, mode = "author") {
  const id = crypto.randomUUID();
  const author = crypto.randomUUID();
  const row = {
    id, author_id: author, status: "published", slug: "example", access: "public",
    content_json: { type: "doc", content: [] }, content_html: "<p>Example</p>",
    updated_at: new Date().toISOString(),
  };
  const writes = [];
  const session = { digest: crypto.randomUUID(), now: Date.now() };
  const grants = new Map();
  const buckets = [];
  const invalidations = [];
  const cache = {
    revalidatePath(...args) { invalidations.push([...args, row.access, row.status]); },
  };
  const db = {
    rpc(name, { p_digest, p_post, p_verified_at } = {}) {
      if (name === "discord_verified_at") return { data: new Date(session.now).toISOString() };
      assert.equal(name, "discord_post_confirmed");
      const key = p_digest + p_post;
      if (p_verified_at && !(session.now < grants.get(key))) grants.set(key, Date.parse(p_verified_at) + 900000);
      return { data: session.now < grants.get(key) };
    },
    from(table) {
      if (table === "post_tags") return {
        delete() { writes.push("tags"); return { eq() {} }; },
      };
      assert.equal(table, "posts");
      let matches = true;
      let changes;
      return {
        select() { return this; },
        update(input) { writes.push("post"); changes = input; return this; },
        delete() { writes.push("delete"); changes = { status: "deleted" }; return this; },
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
        createSignedUploadUrl() { writes.push("upload"); return { data: { token: crypto.randomUUID() } }; },
        uploadToSignedUrl: () => ({}),
        getPublicUrl(path) {
          assert.equal(bucket, "post-media");
          return { data: { publicUrl: "https://example.test/" + path } };
        },
      };
    } },
  };
  const me = { id: mode === "author" || mode === "own" ? author : crypto.randomUUID(),
    role: mode === "author" ? "author" : "admin" };
  const correct = crypto.randomUUID();
  const user = { id: me.id, email: "admin@example.test" };
  db.auth = { admin: { getUserById: () => ({ data: { user } }) } };
  const shared = {
    "@/lib/auth": { requireUser: () => me, requireAdmin: () => me, teamClient: () => db,
      teamIdentity: () => ({ id: me.id, discord: (session.mode ?? mode) !== "password", digest: session.digest }) },
    "@/utils/supabase/admin": { createAdminClient: () => db },
    "@/lib/discord": { take: (key, limit) => { assert.equal(key, "confirm:" + me.id); assert.equal(limit, 10); return !session.limited; } },
    "@supabase/supabase-js": { createClient: () => ({ auth: {
      signInWithPassword: ({ password }) => password === correct
        ? { data: { user, session: {} } } : { error: true },
      signOut() { session.now += session.delay ?? 0; },
    } }) },
  };
  shared["@/lib/confirm-admin"] = load("lib/confirm-admin.ts", shared, { Date: { now: () => session.now + (session.skew ?? 0) } });
  const actions = load("app/dashboard/actions.ts", {
    ...shared,
    "node:crypto": crypto, "next/cache": cache, "next/navigation": { redirect() {} },
    "@/lib/preview": { PREVIEW: false }, "@/lib/slug": {},
    "@/lib/sanitize": { renderPostHtml: () => "<p>Published</p>" },
    "@/lib/research/images": images, "@/lib/research/types": load("lib/research/types.ts"),
    "@/utils/supabase/admin": { createAdminClient: () => db },
  });
  const { uploadImage } = load("lib/upload-image.ts", {
    "@/app/dashboard/actions": actions, "@/utils/supabase/client": { createClient: () => db },
  });
  const admin = load("app/admin/actions.ts", {
    "next/cache": cache, "@supabase/supabase-js": {}, "@/lib/discord": {},
    "@/utils/supabase/admin": { createAdminClient: () => db },
    ...shared, "@/app/dashboard/actions": actions,
  });
  return { session, grants, writes, correct, row, id, actions, buckets, uploadImage, admin, invalidations };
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
  try {
    for (const source of ["editor", "published", "trigger", "members-paste"]) {
      const { row, actions } = fixture(source === "trigger" ? refusal : undefined);
      const pasted = source === "members-paste";
      if (pasted) {
        row.access = "members";
        row.content_json = picture("public.png");
      }
      if (source === "published") row.content_html = "<img>";
      const PostEditor = loadEditor(actions, () => ({
        getJSON: () => source === "editor" ? picture("public.png") : row.content_json,
      }));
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

for (const [name, run, field, expected] of [
  ["delete", (f, pw) => f.actions.deletePost(f.id, pw), "status", "deleted"],
  ["unpublish", (f, pw) => f.actions.unpublishPost(f.id, pw), "status", "draft"],
  ["admin list", (f, pw) => {
    const form = new FormData();
    form.set("id", f.id);
    if (pw) form.set("password", pw);
    return f.admin.adminUnpublishPost(form);
  }, "status", "draft"],
  ["make public", (f, pw) => f.actions.changePostAccess(f.id, "members", "public", pw), "access", "public"],
]) {
  test("D1 " + name + " requires fresh confirmation only for another writer via Discord", async () => {
    for (const mode of ["discord", "own", "password"]) {
      const f = fixture(null, mode);
      f.row.access = "members";
      if (mode === "discord") {
        for (const password of [undefined, crypto.randomUUID()]) {
          const before = { ...f.row };
          assert.match(String(await run(f, password)), /Confirm your current Labs password/);
          assert.deepEqual(f.row, before);
        }
      }
      await run(f, mode === "discord" ? f.correct : undefined);
      assert.equal(f.row[field], expected);
    }
  });
}

for (const [name, run, write] of [
  ["adminUnpublishPost", f => {
    const form = new FormData();
    form.set("id", f.id);
    form.set("confirmed", "true");
    return f.admin.adminUnpublishPost(form);
  }, "post"],
  ["save", f => f.actions.savePost(f.id, { ...f.row, title: "Edited" }), "post"],
  ["publish", f => f.actions.publishPost(f.id, "public"), "post"],
  ["tags", f => f.actions.setPostTags(f.id, []), "tags"],
  ["upload", f => f.actions.prepareImage("png", f.id, "public"), "upload"],
  ["delete", f => f.actions.deletePost(f.id), "delete"],
  ["unpublish", f => f.actions.unpublishPost(f.id), "post"],
  ["access", f => f.actions.changePostAccess(f.id, "public", "members"), "post"],
]) {
  test("D1 " + name + " is scoped to session, post and 15 minutes", async () => {
    for (const mode of name === "adminUnpublishPost" ? ["discord", "own", "password"] : ["discord", "author", "own", "password"]) {
      const f = fixture(null, mode);
      if (name === "publish") f.row.status = "draft";
      if (mode === "discord") {
        const refused = async () => {
          const before = structuredClone(f.row);
          const result = await run(f);
          assert.deepEqual(f.row, before);
          assert.deepEqual(f.writes, []);
          assert.match(result?.error ?? result, /Confirm your current Labs password/);
        };
        await refused();
        const confirm = pw => f.actions.confirmPostEdit(f.id, pw);
        assert.equal(await confirm(crypto.randomUUID()), false);
        await refused();
        assert.equal(await confirm(f.correct), true);
        const digest = f.session.digest;
        f.session.digest = crypto.randomUUID();
        await refused();
        f.session.digest = digest;
        f.id = f.row.id = crypto.randomUUID();
        await refused();
        assert.equal(await confirm(f.correct), true);
        f.session.now += 899999;
        assert.equal(await confirm(), true);
        f.session.now++;
        await refused();
        assert.equal(await confirm(f.correct), true);
      }
      await run(f);
      assert.deepEqual(f.writes, [write]);
      if (mode !== "discord") assert.equal(f.grants.size, 0);
    }
  });
}

test("L3 database clock controls expiry despite application clock skew", async () => {
  const f = fixture(null, "discord");
  f.session.skew = 60000;
  assert.equal(await f.actions.confirmPostEdit(f.id, f.correct), true);
  f.session.now += 900000;
  assert.equal(await f.actions.confirmPostEdit(f.id), false);
});

test("L3 isolated sign-out does not extend the window", async () => {
  const f = fixture(null, "discord");
  f.session.delay = 5000;
  await f.actions.confirmPostEdit(f.id, f.correct);
  f.session.now += 895000;
  assert.equal(await f.actions.confirmPostEdit(f.id), false);
});

for (const active of [true, false]) {
  test(active ? "L4 active grant skips prompt" : "L4 prompt follows server refusal", async () => {
    const f = fixture(null, "discord");
    if (active) await f.actions.confirmPostEdit(f.id, f.correct);
    const events = [];
    const { Unpublish } = load("components/moderation.tsx", {
      react: { useRef: current => ({ current: current ?? { showModal() { events.push("prompt"); } } }),
        useCallback: fn => fn, useTransition: () => [false, fn => fn()] },
      "react/jsx-runtime": jsx, sonner: { toast: { error: assert.fail } },
      "@/lib/research/types": load("lib/research/types.ts"),
      "@/app/admin/actions": { adminUnpublishPost(form) {
        events.push("server");
        return f.admin.adminUnpublishPost(form);
      } },
    }, { FormData });
    const children = Unpublish({ id: f.id, required: true }).props.children;
    const pending = children[0].props.onClick();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, active ? ["server"] : ["server", "prompt"]);
    if (!active) {
      assert.deepEqual(f.writes, []);
      children[1].props.onClose({ currentTarget: { querySelector: () => null } });
    }
    await pending;
    assert.equal(f.row.status, active ? "draft" : "published");
  });
}

test("L4 typo rejected even if another tab confirmed", async () => {
  const f = fixture(null, "discord");
  await f.actions.confirmPostEdit(f.id, f.correct);
  const form = new FormData();
  form.set("id", f.id);
  form.set("password", crypto.randomUUID());
  assert.match(await f.admin.adminUnpublishPost(form), /Confirm your current Labs password/);
  assert.deepEqual(f.writes, []);
});

test("D1 wrong or rate-limited password stores nothing", async () => {
  const f = fixture(null, "discord");
  assert.equal(await f.actions.confirmPostEdit(f.id, crypto.randomUUID()), false);
  f.session.limited = true;
  assert.equal(await f.actions.confirmPostEdit(f.id, f.correct), false);
  assert.equal(f.grants.size, 0);
});

test("D1 password session and forged client values cannot confirm Discord edits", async () => {
  const f = fixture(null, "password");
  assert.equal(await f.actions.confirmPostEdit(f.id, f.correct), true);
  assert.equal(f.grants.size, 0);
  f.session.mode = "discord";
  const fake = { confirmed: true, expires_at: "2099-01-01", digest: f.session.digest,
    headers: { confirmed: "true" }, cookie: "confirmed=true" };
  assert.equal(await f.actions.confirmPostEdit(f.id, fake), false);
  const result = await f.actions.savePost(f.id, { ...f.row, ...fake }, fake);
  assert.match(result.error, /Confirm your current Labs password/);
  assert.deepEqual(f.writes, []);
});

test("D1 a late save does not renew confirmation", async () => {
  const f = fixture(null, "discord");
  await f.actions.confirmPostEdit(f.id, f.correct);
  f.session.now += 899999;
  await f.actions.savePost(f.id, { ...f.row, title: "First" });
  f.session.now++;
  await f.actions.savePost(f.id, { ...f.row, title: "Second" });
  assert.equal(f.row.title, "First");
  assert.deepEqual(f.writes, ["post"]);
});

test("D1 save and publish can edit but cannot change access or unpublish", async () => {
  const { actions, row, id, correct } = fixture(null, "discord");
  row.access = "members";
  await actions.confirmPostEdit(id, correct);
  await assert.rejects(actions.publishPost(id, "public"));
  await assert.rejects(actions.savePost(id, { ...row, access: "public", status: "draft" }));
  await actions.savePost(id, { ...row, status: "draft", title: "New title" });
  assert.equal(row.title, "New title");
  assert.equal(row.status, "published");
  row.status = "draft";
  await actions.publishPost(id, "members");
  assert.equal(row.status, "published");
  assert.equal(row.access, "members");
});

function loadEditor(actions, useEditor, overrides = {}) {
  const ignore = () => null;
  return load("components/editor/post-editor.tsx", {
    react: React, "react/jsx-runtime": jsx, "next/navigation": { useRouter: ignore },
    "@tiptap/react": { EditorContent: ignore, useEditor },
    "@/components/moderation": { useModerationPassword: () => ({}) },
    sonner: {}, "lucide-react": { ExternalLink: ignore, Loader2: ignore, Trash2: ignore },
    "@/lib/upload-image": {}, "@/lib/tiptap/extensions": { getExtensions: ignore },
    "@/lib/tiptap/clean": { cleanTiptapDoc: ignore }, "@/lib/research/images": images,
    "@/lib/research/types": load("lib/research/types.ts"),
    "@/app/dashboard/actions": actions, "@/components/ui/button": { Button: ignore },
    "@/components/ui/input": { Input: ignore }, "@/components/ui/label": { Label: ignore },
    "@/components/ui/textarea": { Textarea: ignore }, "@/components/ui/badge": { Badge: ignore },
    "./toolbar": { Toolbar: ignore }, "./cover-crop-dialog": { CoverCropDialog: ignore },
    ...overrides,
  }, { setTimeout, clearTimeout, window: { confirm: () => true } }).PostEditor;
}

test("F6 opening and normalizing an editor for three seconds saves nothing, typing one letter saves once", async () => {
  const window = new Window();
  const previous = { window: globalThis.window, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = window;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(window.document.body);
  const calls = [];
  let options;
  let doc = picture("/tr-logo.png");
  const editor = { getJSON: () => doc };
  const PostEditor = loadEditor({ savePost: async (...args) => { calls.push(args); return {}; } },
    config => { options = config; return editor; });
  const wait = ms => new Promise(done => setTimeout(done, ms));
  try {
    const { row } = fixture();
    row.title = "Picture study";
    row.content_json = doc;
    await React.act(() => root.render(React.createElement(PostEditor, { post: row, initialTags: [] })));
    await React.act(async () => {
      doc = { ...doc, content: [...doc.content, { type: "paragraph" }] };
      options.onUpdate({ editor, transaction: { docChanged: true } });
      options.onCreate?.({ editor });
      options.onUpdate({ editor, transaction: { docChanged: true } });
      await wait(3000);
    });
    assert.equal(calls.length, 0);
    assert.doesNotMatch(window.document.body.textContent, /Saving/);
    await React.act(async () => {
      doc.content[1].content = [{ type: "text", text: "x" }];
      options.onUpdate({ editor, transaction: { docChanged: true } });
      await wait(2000);
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].content_json.content[1].content[0].text, "x");
  } finally {
    await React.act(() => root.unmount());
    globalThis.window = previous.window;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
    window.close();
  }
});

test("D1 editor asks only a Discord admin editing another writer", async () => {
  for (const mode of ["own", "author", "password", "discord"]) {
    const { row, id } = fixture();
    const profile = { id: ["own", "author"].includes(mode) ? row.author_id : crypto.randomUUID() };
    const { EditPost } = load("components/editor/edit-post.tsx", {
      "react/jsx-runtime": jsx, "next/navigation": {}, "@/lib/preview": {},
      "@/components/editor/post-editor": { PostEditor: () => null },
      "@/lib/research/types": load("lib/research/types.ts"),
      "@/lib/auth": {
        requireAdmin: () => profile, requireUser: () => profile,
        teamIdentity: () => ({ discord: mode !== "password" }),
        teamClient: () => ({ from: table => ({
          select() { return this; },
          eq() { return table === "posts" ? this : { data: [] }; },
          single() { return { data: row }; },
        }) }),
      },
    });
    const editor = await EditPost({ id, admin: mode !== "author" });
    assert.equal(editor.props.confirmPassword, mode === "discord");
  }
});

test("D1 editor keeps typed text through expiry and re-confirms once", async () => {
  const window = new Window();
  const previous = { window: globalThis.window, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = window;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(window.document.body);
  try {
    const f = fixture(null, "discord");
    f.row.title = "Sample";
    let prompts = 0, options, upload;
    let doc = f.row.content_json;
    const editor = { getJSON: () => doc, chain: () => editor,
      focus: () => editor, setImage: () => editor, run() {} };
    const ask = async () => { prompts++; assert.deepEqual(f.writes, []); return f.correct; };
    const PostEditor = loadEditor(f.actions, config => { options = config; return editor; }, {
      "@/components/moderation": { useModerationPassword: () => ({
        ask,
      }) },
      "@/components/ui/button": { Button: ({ children, onClick }) => jsx.jsx("button", { children, onClick }) },
      "@/lib/upload-image": { uploadImage: (...args) => (upload = f.uploadImage(...args)) },
      "next/navigation": { useRouter: () => ({ refresh() {} }) },
      sonner: { toast: { error() {}, success() {} } },
    });
    await React.act(() => root.render(React.createElement(PostEditor, {
      post: f.row, initialTags: [], confirmPassword: true,
    })));
    assert.equal(prompts, 1);
    options.onCreate({ editor });
    doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Typed" }] }] };
    f.session.now += 900000;
    await React.act(async () => {
      options.onUpdate({ editor, transaction: { docChanged: true } });
      await new Promise(done => setTimeout(done, 1600));
    });
    assert.equal(prompts, 2);
    assert.deepEqual(f.writes, ["post"]);
    assert.equal(f.row.content_json.content[0].content[0].text, "Typed");
    f.writes.length = 0;
    const update = Array.from(window.document.querySelectorAll("button")).find(el => el.textContent === "Update");
    await React.act(async () => update.click());
    assert.equal(prompts, 2);
    assert.equal(f.row.content_json.content[0].content[0].text, "Typed");
    assert.deepEqual(f.writes, ["post", "tags", "post"]);
    await React.act(async () => {
      options.editorProps.handleDrop(null, { dataTransfer: { files: [{ name: "study.png", type: "image/png" }] },
        preventDefault() {} });
      await upload;
    });
    assert.deepEqual(f.writes, ["post", "tags", "post", "upload"]);
    assert.equal(prompts, 2);
  } finally {
    await React.act(() => root.unmount());
    globalThis.window = previous.window;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
    window.close();
  }
});

import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function load(path, imports = {}) {
  const { outputText } = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require(name) {
    assert.ok(name in imports, "Unexpected dependency " + name);
    return imports[name];
  } });
  return exports;
}

const images = load("lib/research/images.ts");
const picture = src => ({ type: "doc", content: [{ type: "blockquote",
  content: [{ type: "image", attrs: { src } }] }] });

// Run the server actions and browser upload helper against one isolated row.
// Deliberately do not simulate the DB trigger. The editor must refuse unsafe
// transitions itself and provide an actionable message before it hits the DB.
function fixture() {
  const id = crypto.randomUUID();
  const author = crypto.randomUUID();
  const row = {
    id, author_id: author, status: "published", slug: "example", access: "public",
    content_json: { type: "doc", content: [] }, content_html: "<p>Example</p>",
    updated_at: new Date().toISOString(),
  };
  const buckets = [];
  const db = {
    from(table) {
      assert.equal(table, "posts");
      let matches = true;
      let changes;
      return {
        select() { return this; },
        update(input) { changes = input; return this; },
        eq(name, value) { matches &&= row[name] === value; return this; },
        single() {
          if (!matches) return { error: { message: "No matching row" } };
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
    "node:crypto": crypto, "next/cache": { revalidatePath() {} }, "next/navigation": {},
    "@/lib/preview": { PREVIEW: false }, "@/lib/slug": {},
    "@/lib/sanitize": { renderPostHtml: () => "<p>Published</p>" },
    "@/lib/research/images": images, "@/lib/research/types": load("lib/research/types.ts"),
    "@/utils/supabase/admin": { createAdminClient: () => db },
    "@/lib/auth": { requireUser: () => ({ id: author, role: "author" }), teamClient: () => db },
  });
  const { uploadImage } = load("lib/upload-image.ts", {
    "@/app/dashboard/actions": actions, "@/utils/supabase/client": { createClient: () => db },
  });
  return { row, id, actions, buckets, uploadImage };
}

test("access change refuses both rendered and nested public pictures", async () => {
  const { row, id, actions } = fixture();
  row.content_html = '<img src="https://example.test/old.png">';
  assert.match(await actions.changePostAccess(id, "public", "members"), /Existing public pictures stay public/);
  row.content_html = "";
  row.content_json = picture("https://example.test/old.png");
  assert.match(await actions.changePostAccess(id, "public", "members"), /Remove all pictures/);
  assert.equal(row.access, "public");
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
    assert.match(result.error, /keep them private/);
    row.content_json = picture(src);
    await assert.rejects(actions.publishPost(id, "members"), /Remove public pictures/);
  }
});

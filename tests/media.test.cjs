/* eslint-disable @typescript-eslint/no-require-imports */
// Run via node --test. Compile only project TS in memory, without another
// runtime dependency; server-only is a Next bundler marker, not needed here.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (name, ...args) {
  if (name.startsWith('@/')) name = path.join(root, name.slice(2));
  return resolve.call(this, name, ...args);
};
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'server-only') return {};
  return load.call(this, name, ...args);
};
require.extensions['.ts'] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText, file);
const { validateMedia, VIDEO_MAX_BYTES, IMAGE_MAX_BYTES, uploadProgressFetch, mediaUploadError } = require('../lib/media-upload.ts');
function rendering() {
  const { Window } = require('happy-dom');
  const window = new Window();
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'getComputedStyle']) {
    Object.defineProperty(globalThis, key, { configurable: true, value: key === 'window' ? window : window[key] });
  }
  return { ...require('../lib/sanitize.ts'), ...require('../lib/tiptap/extensions.ts'), ...require('@tiptap/core') };
}

test('video save, reload editor, HTML reparse and public markup preserve attributes', () => {
  const { Editor, getExtensions, renderPostHtml } = rendering();
  const attrs = { src: 'https://example.test/clip.mp4', poster: 'https://example.test/poster.jpg', caption: 'Example data <clip>' };
  const doc = { type: 'doc', content: [{ type: 'video', attrs }] };
  const first = new Editor({ extensions: getExtensions(), content: doc });
  const saved = JSON.parse(JSON.stringify(first.getJSON()));
  const reloaded = new Editor({ extensions: getExtensions(), content: saved });
  assert.deepEqual(reloaded.getJSON(), saved);
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.getJSON().content[0].attrs)), attrs);
  assert.equal(renderPostHtml(saved), renderPostHtml(reloaded.getJSON()));
  const html = renderPostHtml(saved);
  assert.match(html, /<video[^>]*controls[^>]*playsinline[^>]*preload="metadata"/);
  assert.match(html, /<figcaption>Example data &lt;clip&gt;<\/figcaption>/);
  const reparsed = new Editor({ extensions: getExtensions(), content: html });
  assert.deepEqual(JSON.parse(JSON.stringify(reparsed.getJSON().content[0].attrs)), attrs);
  first.destroy(); reloaded.destroy(); reparsed.destroy();
});

test('size boundary, empty files, wrong MIME and GIF errors', () => {
  validateMedia({ type: 'video/mp4', size: VIDEO_MAX_BYTES }, 'video');
  validateMedia({ type: 'video/webm', size: 1 }, 'video');
  assert.throws(() => validateMedia({ type: 'video/mp4', size: VIDEO_MAX_BYTES + 1 }, 'video'), /50 MB/);
  assert.throws(() => validateMedia({ type: 'video/quicktime', size: 1 }, 'video'), /MP4 or WebM/);
  assert.throws(() => validateMedia({ type: 'video/mp4', size: 0 }, 'video'), /empty/);
  assert.throws(() => validateMedia({ type: 'image/gif', size: IMAGE_MAX_BYTES + 1 }, 'image'), /GIF up to 5 MB/);
  assert.throws(() => validateMedia({ type: 'image/svg+xml', size: 1 }, 'image'), /PNG, JPEG/);
  assert.match(mediaUploadError(new Error('exceeded maximum allowed size')), /Storage rejected/);
});

test('sanitizer rejects executable media URLs and escapes captions', () => {
  const { renderPostHtml } = rendering();
  const html = renderPostHtml({ type: 'doc', content: [{ type: 'video', attrs: { src: 'javascript:alert(1)', poster: 'javascript:alert(2)', caption: '<script>alert(1)</script>' } }] });
  assert.doesNotMatch(html, /src="javascript|poster="javascript|<script>/);
});

test('existing repository posts, images and YouTube render identically to cc7470e', () => {
  const { renderPostHtml } = rendering();
  const baseline = require('./fixtures/baseline-sanitize.ts').renderPostHtml;
  const { previewPostById } = require('../lib/preview.ts');
  const docs = [previewPostById('p1').content_json, previewPostById('p2').content_json,
    { type: 'doc', content: [
      { type: 'image', attrs: { src: 'https://example.test/image.gif', alt: 'Example image' } },
      { type: 'youtube', attrs: { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', width: 640, height: 480, start: 0 } },
      { type: 'embed', attrs: { provider: 'instagram', src: 'https://www.instagram.com/p/example/embed', url: 'https://www.instagram.com/p/example/' } },
    ] }];
  for (const doc of docs) assert.equal(renderPostHtml(doc), baseline(doc));
});

test('upload transport preserves auth, body, progress and storage rejection', async () => {
  let xhr;
  globalThis.XMLHttpRequest = class {
    constructor() { xhr = this; this.upload = {}; this.headers = {}; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.body = body; }
  };
  const progress = [];
  const body = new FormData(); body.append('file', new Blob(['clip']));
  const promise = uploadProgressFetch(n => progress.push(n))('https://example.test/storage/v1/object/post-media/author/post/clip.mp4', { method: 'POST', headers: { Authorization: 'Bearer example-test' }, body });
  assert.equal(xhr.headers.authorization, 'Bearer example-test');
  assert.equal(xhr.body, body);
  xhr.upload.onprogress({ lengthComputable: true, loaded: 4, total: 8 });
  xhr.upload.onprogress({ lengthComputable: true, loaded: 8, total: 8 });
  assert.deepEqual(progress, [50, 99]);
  xhr.status = 413; xhr.statusText = 'Too large'; xhr.responseText = '{"message":"too large"}'; xhr.onload();
  assert.equal((await promise).status, 413);
});

# TR Labs editor video

2026-12-05 · Codex · `codex/trlabs-editor-video` · BLOCKED before READY; source implementation complete, draft review handoff

Base: `cc7470e29d8c9173d429ababee04ea8daba78c3d` (`origin/main`, fetched through desk helper).
Scope: short MP4/WebM clips, shared TipTap node, authenticated post-media uploads with byte progress, clear image/GIF/video errors. No Bunny, env reads/changes, storage changes or production deployment.

Repository migration `supabase/migrations/0001_init.sql` defines `post-media` at 5,242,880 bytes and permits PNG/JPEG/WebP/GIF only. Live settings were not queried. An authorized operator must verify/update storage before video uploads can work if those settings are still active.

Verification rubric: (1) toolbar adjacency, (2) shared node schema, (3) src/poster/caption round-trip, (4) safe public video markup, (5) responsive figure, (6) 50 MB/type validation, (7) visible GIF errors, (8) real byte progress, (9) existing auth/path, (10) existing-content parity, (11) build/lint/tests, (12) mobile/desktop visual evidence. Independent review and Kael taste review precede release; PR stays draft.

Implemented files: `components/editor/{post-editor,toolbar}.tsx`, `lib/tiptap/{video,extensions,clean}.ts`, `lib/media-upload.ts`, `lib/sanitize.ts`, `utils/supabase/client.ts`, `app/globals.css`, test script and `tests/`.

- Video button beside Image; shared atomic video figure with src/poster/caption, native controls, playsinline and metadata preload. Caption/poster fields appear on video selection.
- MP4/WebM at most 50 MiB; supported images/GIFs at most 5 MiB. Persistent errors plus toast; picker, paste and drop share validation. Cover uploads share transport/error UI.
- Existing Supabase singleton, SDK upload and author/post path retained. Per-path XHR bridge preserves SDK authentication/FormData and reports actual bytes, capped at 99 until storage responds. No new auth client per upload.
- Tests: `npm test` observed 2 pass (media boundaries/types/GIF/empty file and upload transport/auth/body/progress/rejection), 3 blocked by incomplete dependency `highlight.js/lib/languages/1c` (round-trip, sanitizer and baseline render parity). Baseline renderer/extension fixtures come from `cc7470e`; parity includes repository sample posts p1/p2 plus image/YouTube/embed fixtures. No rendered parity proof claimed yet.
- `npm ci --no-audit --no-fund` failed ENOSPC. Build/lint cannot find next/eslint binaries. Full TypeScript fails due missing Next/lucide dependency declarations. Independent reviewer ran targeted strict TypeScript on video/media modules: zero diagnostics.
- `git diff --check` passed. Independent source re-review 8.6/10 provisional; runtime/visual approval pending. Minor follow-up findings (busy-cover feedback and Request URL handling) fixed.
- Chromium attempt `playwright-cli -s=trlabs-video open about:blank` failed EPERM writing AppData/Local/ms-playwright/daemon/.../trlabs-video.err. No tab opened, no captures claimed. Claude desk needs 360/1280 editor button/progress/error and article video captures plus actual playback and before/after existing-content proof.
- Installed Next docs were unavailable in the incomplete install. Consulted official use-client reference as fallback; no route/auth boundary changes.

Resume: restore sufficient disk space through operator, run clean dependency install, `npm test`, `npm run lint`, `npm run build`, full TypeScript, then visual QA. Verify preview configuration and live bucket settings through authorized operator; this job does not authorize changing them. Keep PR draft. Rollback: close draft PR / do not merge; existing published content is unchanged.

Delivery state: implementation committed and pushed as `8d885602302461e9f12a23f1d1047e02cee2e098`, draft PR https://github.com/zftribe/labs-tradingrepublic/pull/3. Vercel installed dependencies, compiled successfully and passed full TypeScript at that code head, then failed prerendering `/` with `supabaseUrl is required.` No working preview URL. Deployment details: https://vercel.com/tr-lms-vercel/labs-tradingrepublic/9tSFUbtSCSsu1WJXRM5uGA33pzdj. Environment values were not read or changed. No production deployment or merge. Final documentation-only commit records these receipts.

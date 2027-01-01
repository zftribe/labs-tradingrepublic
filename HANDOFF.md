# TR Labs handoff

2027-01-01 | Codex | codex/labs-release-join | HQ #286 | Local F8 fixture fix from bddd462c. Both covers use HTTPS public post-media URLs and local fixture PNG responses. Next patterns unchanged. Node 24 passed 139 tests across 10 Labs suites including the stats DB rerun, plus lint on both scripts. Capture passed image checks before spawn EPERM at Next startup. Ops still needs to run browser pictures, membership landings and Node 20. No push or PR.

2027-01-01 | Codex | codex/labs-release-join | HQ #286 | PREPARED locally from 4d57e7a. M2-M7 and L1/L2/L4 added to I1-I4, F1-F8 and D1. Node 24 passed 138 tests, TypeScript and ESLint. Recheck unreleased 0005 and 0006 with Ops before applying. Browser capture blocked at fork (spawn EPERM). Ops owns pictures, membership landings, Node 20 and review. No push or live changes.

2027-01-01 | Codex | codex/labs-release-join | HQ #286 | PREPARED locally. Joined research and stats I1-I4, capture and editor fixes F1-F8, Discord moderation re-check and 0004 session revocation D1. Node 24 passed 133 tests, types and lint. Ops to run pictures and membership landings (spawn EPERM), Node 20 and Vercel Preview checks.
2027-01-01 | Codex | codex/labs-stats-join | HQ #286 | PREPARED locally. Joined stats store, counter, imports, charts and sign-in fixes 1-12 and 14-15. Citizen unchanged from fa1bffac. Node 24 passed 71 tests including PGlite undo/reapply, types and lint passed. Ops to verify browser captures, timings, production sample exclusion and Node 20.
2027-01-01 | Codex | codex/labs-discord-signin | HQ #286 | PREPARED, local commit only

One Discord login in app/auth/discord and lib/discord.ts. Private link/session tables, counters and undo in supabase/migrations/0004_discord.sql and supabase/rollback/0004_discord.sql. Team access uses a server-checked opaque cookie. Reader sessions have no profile. Password login remains available. Account and invite flows link existing accounts. Admin people actions verify a fresh password for Discord sessions. Dashboard posts and editor are owner-only with a separate admin editing route. Discord editor, media and profile operations check access server-side because Discord never issues a Supabase user JWT. SETUP.md covers bootstrap, settings and rollback.

Node 24.22.1 passed TypeScript, ESLint, git diff --check, 11 tests in scripts/discord.test.mjs and the in-memory migration/access/undo test in scripts/discord-db.test.mjs using an existing external PGlite via TR_LABS_TEST_PGLITE. Eight independent guard removals caused test failures. Existing import tests passed one and skipped two fixture-dependent cases. No dependency changes. No workflow at this base to verify CI Node.

Ops still needs Node 20, npm run build, browser captures at 360/820/1280 and isolated end-to-end password, Discord, invitation, upload and sign-out checks. No live configuration or database changes, push, PR or deploy. Review, security, release and owner approval remain open.

2026-12-05 · Codex · codex/trlabs-blog-look-g · HQ #245 Cover magazine home · BUILT, VERIFICATION BLOCKED

Scope: home only, using the existing published posts and covers. Base cc7470e29d8c9173d429ababee04ea8daba78c3d. No production changes. Git helper fetch and switch succeeded. Article pages, auth, referrals and content remain outside this job.

Draft PR: https://github.com/zftribe/labs-tradingrepublic/pull/2. Initial pushed head 7d476b05e96d78de352cc3f4c6d5a9445c2fe15b; final follow-up corrects Discord to the official TR welcome-site invite and records checks. Files: public home/layout, editorial chrome/CSS, editorial shelf mapping, this handoff and validation receipt.

Implemented: exact 4/2/7 shelf order, existing Kael cover, 2:1 reserved image area, slow drift/reduced-motion fallback, no repeated visible hero heading, scoped fonts/palette, 60px header, 44px rectangular phone menu with document Escape and focus return. Three other published posts remain separately accessible as announcements. Search and sign-in remain available in the home footer. Other public routes retain their existing header/footer and typography.

Checks: local TypeScript passed. Independent source review 8.7/10 with no source-level hard failure, explicitly not a visual pass. All 16 live baseline post URLs returned HTTP 200. git diff --check passed. No test script exists. Local build/lint are blocked by damaged dependency files after slow installation/repair (caniuse-lite and es-abstract module errors). An overlapping install attempt caused an ENOTEMPTY conflict; no tracked dependency changes were made.

Vercel compiled and passed TypeScript, then failed prerendering `/` with `supabaseUrl is required.` Failed deployment: https://vercel.com/tr-lms-vercel/labs-tradingrepublic/C666twBEyx9n25adeYWmn6LGXLVA. No working preview URL. Do not change environment variables or access secrets under this job.

Browser: Playwright CLI cannot create its daemon directory under AppData (EPERM). No screenshot, console or CLS pass claimed. Next: operator supplies the authorized preview environment configuration; Claude desk captures 360/400/820/1280 (360 menu open), checks 520 header fit, reduced motion, console/CLS and all 16 URLs on the preview; rerun full build/lint on an intact dependency install, then reviewer and Kael taste gates. PR stays draft. No production deployment or merge occurred.

Acceptance rubric (12 checks): exact palette; scoped fonts; 60px sticky header; accessible 44px mobile menu; existing featured cover; 2:1 reserved cover geometry; reduced-motion fallback; no duplicate hero title; exact shelf membership/order; text-only uncovered rows; responsive grid/no overflow; existing URL parity and build/lint checks.

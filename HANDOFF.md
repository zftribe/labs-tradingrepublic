# TR Labs handoff

2026-12-05 · Codex · codex/trlabs-blog-look-g · HQ #245 Cover magazine home · BUILT, VERIFICATION BLOCKED

Scope: home only, using the existing published posts and covers. Base cc7470e29d8c9173d429ababee04ea8daba78c3d. No production changes. Git helper fetch and switch succeeded. Article pages, auth, referrals and content remain outside this job.

Draft PR: https://github.com/zftribe/labs-tradingrepublic/pull/2. Initial pushed head 7d476b05e96d78de352cc3f4c6d5a9445c2fe15b; final follow-up corrects Discord to the official TR welcome-site invite and records checks. Files: public home/layout, editorial chrome/CSS, editorial shelf mapping, this handoff and validation receipt.

Implemented: exact 4/2/7 shelf order, existing Kael cover, 2:1 reserved image area, slow drift/reduced-motion fallback, no repeated visible hero heading, scoped fonts/palette, 60px header, 44px rectangular phone menu with document Escape and focus return. Three other published posts remain separately accessible as announcements. Search and sign-in remain available in the home footer. Other public routes retain their existing header/footer and typography.

Checks: local TypeScript passed. Independent source review 8.7/10 with no source-level hard failure, explicitly not a visual pass. All 16 live baseline post URLs returned HTTP 200. git diff --check passed. No test script exists. Local build/lint are blocked by damaged dependency files after slow installation/repair (caniuse-lite and es-abstract module errors). An overlapping install attempt caused an ENOTEMPTY conflict; no tracked dependency changes were made.

Vercel compiled and passed TypeScript, then failed prerendering `/` with `supabaseUrl is required.` Failed deployment: https://vercel.com/tr-lms-vercel/labs-tradingrepublic/C666twBEyx9n25adeYWmn6LGXLVA. No working preview URL. Do not change environment variables or access secrets under this job.

Browser: Playwright CLI cannot create its daemon directory under AppData (EPERM). No screenshot, console or CLS pass claimed. Next: operator supplies the authorized preview environment configuration; Claude desk captures 360/400/820/1280 (360 menu open), checks 520 header fit, reduced motion, console/CLS and all 16 URLs on the preview; rerun full build/lint on an intact dependency install, then reviewer and Kael taste gates. PR stays draft. No production deployment or merge occurred.

Acceptance rubric (12 checks): exact palette; scoped fonts; 60px sticky header; accessible 44px mobile menu; existing featured cover; 2:1 reserved cover geometry; reduced-motion fallback; no duplicate hero title; exact shelf membership/order; text-only uncovered rows; responsive grid/no overflow; existing URL parity and build/lint checks.

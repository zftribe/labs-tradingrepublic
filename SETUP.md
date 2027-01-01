# Trading Republic Labs — setup

A blog for `labs.tradingrepublic.io`. Public reads; invited authors write.
Next.js 16 (App Router) · Supabase (Auth + Postgres + Storage) · Tiptap.

## 1. Create the Supabase project

1. Create a project at https://supabase.com/dashboard.
2. Project Settings → **API**, copy:
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon` `public` key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` key → `SUPABASE_SERVICE_ROLE_KEY` (server-only, keep secret)
3. Copy `.env.example` to `.env.local` and fill those three, plus
   `NEXT_PUBLIC_SITE_URL=http://localhost:3001` for local dev.

## 2. Apply the database schema

Run [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql):

- **SQL editor:** paste the file's contents into Supabase → SQL Editor → Run.
- **or CLI:** `supabase link --project-ref <ref>` then `supabase db push`.

This creates the tables, RLS policies, triggers, and the `post-media`
storage bucket.

## 3. Configure Auth (invite-only)

In Supabase → Authentication:

- **Sign In / Providers → Email**: turn **OFF** "Allow new users to sign up"
  (authoring is invite-only; the only way in is an admin invite).
- **URL Configuration**:
  - Site URL: `http://localhost:3001` (dev) — later `https://labs.tradingrepublic.io`.
  - Redirect URLs: add `http://localhost:3001/auth/confirm` (and the prod
    equivalent once deployed).

## 4. Bootstrap the first admin (one-time)

There's no admin yet to invite the first admin, so promote yourself once:

1. Invite/create your own user (Authentication → Users → Add user, or send
   yourself an invite), set a password, sign in once so the profile row exists.
2. Copy the verified account UUID from Authentication. In the project owner's
   SQL editor, replace the UUID placeholder and run the whole transaction once.
   The editor normally has no request claims. The transaction-local claim lets
   the existing prevent_role_change trigger recognize this privileged operation.
   Confirm exactly one row is returned. Leave the trigger enabled.

   ```sql
   begin;
   select set_config('request.jwt.claims', '{"role":"service_role"}', true);
   update public.profiles set role = 'admin'
   where id = '<verified-account-uuid>'::uuid
     and not exists (select 1 from public.profiles where role = 'admin')
   returning id, role;
   commit;
   ```

After this use the existing admin's Authors screen for invitations and promotions.

### Optional Discord access

After release approval, apply `supabase/migrations/0004_discord.sql` after the
earlier migrations. Keep Supabase signups closed. Leave its Discord provider off.
Register the exact site origin plus `/auth/discord/callback` in the Discord app.
Set server-only `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` in Vercel.
Ensure `NEXT_PUBLIC_SITE_URL` matches the site origin. The login requests only
`identify` and `guilds.members.read`. The rate limit uses Vercel's forwarded
client address. Outside Vercel configure a trusted proxy to overwrite that
header or all requests share the fallback bucket.

Existing team members sign in by password once and choose Connect Discord
under Account. Invitees save a password before linking. Team sessions last
eight hours and check current roles on each request. Research readers get one
hour. No provider credentials persist.
Disconnecting or deleting an account cascades to its Discord sessions.
An admin who forgot the Labs password asks the Supabase project owner to reset it in Supabase Auth; Discord sign-in keeps working meanwhile.

To roll back, restore the previous application first. Back up the private
links securely if needed. Running `supabase/rollback/0004_discord.sql` removes
all links, Discord sessions and counters. Password accounts and posts remain.

### ZFT Research

Migration `0006_research.sql` requires the existing posts and storage policies.
Apply it before the new application after release approval. No new settings
are required. Existing posts default to public. Only the title, slug, excerpt,
cover and publication date of published research appear in the listing.
Keep the cover and excerpt suitable for visitors. Choose members access before
uploading body pictures. The editor refuses to move posts with body pictures
between audiences. Previously public files and copies cannot be recalled.
You can't switch an illustrated public post to members because its pictures already have public addresses. Create a new members post and upload the pictures there.

Research uses the existing Discord start, callback, rate limits and session
table. A signed reader cookie is checked against the private session digest.
A one-day hint can trigger a new authorization with prompt=none after expiry
but grants no access. A failed check leaves the article locked. Sign out
clears reader and team sessions. Linked authors still need a qualifying role
to read through Research. Editors can preview their own uploads.

Keep the access policy in place during rollback. The corresponding 0006 undo
refuses to run while any members row remains, including drafts. Do not change
access to public to bypass that refusal. The private bucket and its restrictive
storage policy survive rollback. Coordinate any archive separately.
The 0006 undo restores the current rule allowing anonymous readers to see draft tag links.

## 5. Run it

```bash
npm run dev
```

Open http://localhost:3001. Sign in at `/login`; author tools live at
`/dashboard`, admin at `/admin`.

## 6. Deploy to Vercel (labs.tradingrepublic.io)

1. Push this repo to GitHub and import it as a new Vercel project (separate from
   the existing `tr-landingpage` project).
2. In Vercel → Project → Settings → **Environment Variables**, add (Production):
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `NEXT_PUBLIC_SITE_URL=https://labs.tradingrepublic.io`
3. Deploy.
4. **Domain:** Vercel → Settings → Domains → add `labs.tradingrepublic.io`, then
   create the DNS record it shows (a `CNAME` on the `labs` subdomain at your DNS
   provider for `tradingrepublic.io`).
5. **Point Supabase at production:** Authentication → URL Configuration:
   - Site URL: `https://labs.tradingrepublic.io`
   - Redirect URLs: add `https://labs.tradingrepublic.io/auth/confirm`

After DNS propagates, sign in, invite an author, and publish a test post to
confirm auth, invites, and OG previews work on the live domain.

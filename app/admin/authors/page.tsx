import { requireAdmin, teamIdentity } from "@/lib/auth";
import { PREVIEW, previewAuthors } from "@/lib/preview";
import { createAdminClient } from "@/utils/supabase/admin";
import { format, getAuthors } from "@/components/stats/parts";
import { Empty, Failed } from "@/components/stats/states";
import s from "@/components/stats/stats.module.css";
import { InviteForm } from "./invite-form";
import { AuthorActions } from "./author-actions";

export const metadata = { title: "Authors" };

// Pending invites can be absent from the stats report. Keep the account
// directory as the source of role actions, even if the count is unavailable.
async function directory() {
  if (PREVIEW) {
    return previewAuthors.map(({ id, role, lastSignIn }, i) => ({
      id, role, lastSignIn, displayName: null, email: `writer${i + 1}@example.test`,
    }));
  }

  const admin = createAdminClient();
  const [accounts, profiles] = await Promise.all([
    admin.auth.admin.listUsers({ perPage: 1000 }),
    admin.from("profiles").select("id, role, display_name"),
  ]);
  if (accounts.error || profiles.error) throw new Error("Directory unavailable");
  const byId = new Map(profiles.data.map((profile) => [profile.id, profile]));
  return accounts.data.users
    .map((user) => ({
      id: user.id,
      email: user.email ?? "Email unavailable",
      role: byId.get(user.id)?.role ?? ("author" as const),
      displayName: byId.get(user.id)?.display_name ?? null,
      lastSignIn: user.last_sign_in_at,
    }))
    .sort((a, b) => a.email.localeCompare(b.email));
}

export default async function AuthorsPage() {
  const me = await requireAdmin();
  const confirmPassword = !PREVIEW && Boolean((await teamIdentity())?.discord);
  const [accounts, authors] = await Promise.all([
    directory().catch(() => null),
    getAuthors(me.id).catch(() => null),
  ]);
  const stats = new Map(authors?.map((author) => [author.id, author]));

  return (
    <main className={s.page}>
      <div className={s.head}>
        <div>
          <h1>Authors</h1>
          <p className={s.mut}>Add a writer by email. They only see their own posts.</p>
        </div>
        <details className="open:w-full">
          <summary className={`${s.btn} ${s.gold} w-fit`}>Add an author</summary>
          <fieldset disabled={PREVIEW} className={`${s.card} mt-3`}>
            <InviteForm confirmPassword={confirmPassword} />
            <p className={`${s.mut} mt-2 text-sm`}>
              Send the copied link to the writer. They set a password and join as an author.
            </p>
          </fieldset>
        </details>
      </div>

      {(!accounts || !authors) && <Failed href="/admin/authors" />}
      {accounts?.length === 0 && <Empty>No authors yet.</Empty>}
      {accounts && accounts.length > 0 && (
        <section className={s.card} aria-label="Authors and admins">
          <ul className={s.list}>
            {accounts.map((row) => {
              const counts = stats.get(row.id);
              const name = row.displayName || counts?.name;
              const self = row.id === me.id;
              const actions = (
                <AuthorActions
                  confirmPassword={confirmPassword}
                  userId={row.id}
                  role={row.role}
                  isSelf={self}
                />
              );
              return (
                <li className={s.it} key={row.id}>
                  <div>
                    <b>{name || row.email}</b>
                    {counts && (
                      <small className="block">
                        {format(counts.published)} published, {format(counts.drafts)} {counts.drafts === 1 ? "draft" : "drafts"}
                        {" · "}{format(counts.views)} {counts.views === 1 ? "view" : "views"} in 30 days
                      </small>
                    )}
                    <small className="block">
                      {name && row.email}
                      {!row.lastSignIn && (name ? " · invite pending" : "Invite pending")}
                    </small>
                  </div>
                  <span className={row.role === "admin" ? `${s.tag} ${s.g}` : s.tag}>
                    {row.role === "admin" ? "Admin" : "Author"}
                  </span>
                  {self ? actions : (
                    <details className="open:w-full">
                      <summary className={`${s.btn} w-fit`} aria-label={`Change access for ${name || row.email}`}>
                        Change
                      </summary>
                      <fieldset disabled={PREVIEW} className="mt-3">{actions}</fieldset>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}

import "server-only";
import * as store from "@/lib/stats/store";
import Link from "next/link";
import type { ReactNode } from "react";
import type { DayCount, PostRow, Range, Report, Share, Totals } from "@/lib/stats/types";
import { Empty } from "./states";
import s from "./stats.module.css";

async function reports() {
  if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_PREVIEW_MODE === "true") {
    return import("@/lib/stats/sample");
  }
  return store;
}

export const getAuthors: typeof store.getAuthors = async (...args) => (await reports()).getAuthors(...args);
export async function getReport(
  callerId: string, range: Range, scope: "site" | "mine", previewHistory = false,
) {
  return (await reports()).getReport(callerId, range, scope, previewHistory);
}
export const getPostReport: typeof store.getPostReport = async (...args) => (await reports()).getPostReport(...args);

export const format = (n: number) => n.toLocaleString("en-US");
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", {
  timeZone: "Asia/Manila", month: "short", day: "numeric",
});

export const postDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", {
  timeZone: "Asia/Manila", month: "short", day: "numeric", year: "numeric",
});

export function period(days: DayCount[]) {
  if (!days.length) return "";
  const dates = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila", month: "long", day: "numeric", year: "numeric",
  });
  return dates.formatRange(new Date(days[0].day), new Date(days[days.length - 1].day))
    .replace(/\s*–\s*/, " to ");
}

export function headline(report: Report) {
  const { views } = report.totals;
  const best = report.posts.reduce((n, post) => post.status === "published" ? Math.max(n, post.views) : n, 0);
  if (report.postsComparable && views > 0 && best <= views) {
    const share = best * 100 / views;
    if (share >= 23 && share <= 27) return "One post brought about a quarter of your views";
    if (share >= 45 && share <= 55) return "One post brought about half of your views";
    if (share > 55) return "One post brought more than half of your views";
  }
  return "Your last 30 days";
}

export function Tile({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return <div className={s.card}>
    <small>{label}</small>
    <div className={s.big}>{value}</div>
    {note && <small>{note}</small>}
  </div>;
}

type CountWindow = Pick<Report, "days" | "countingSince" | "nativePostViews">;

export function counted({ days, countingSince }: CountWindow) {
  const native = days.filter(d => countingSince && d.day >= countingSince && !d.imported);
  const views = native.reduce((sum, d) => sum + d.views, 0);
  const since = native.length && native.length < days.length ? " since " + shortDate(native[0].day) : "";
  return { views, since };
}

export function ReadEnd(report: CountWindow & { totals: Totals }) {
  const { views: allViews, since } = counted(report);
  const views = report.nativePostViews ?? allViews;
  const unit = report.nativePostViews == null ? " views" : " post views";
  const { readEnd } = report.totals;
  const ready = readEnd !== null && views > 0;
  return <Tile label="Read to the end"
    value={ready ? percent(readEnd, views) : "Not yet"}
    note={ready ? format(readEnd) + " of " + format(views) + unit + since : "Waiting for reading data"} />;
}

export function importedMonth(day: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(day));
}

export function RankingRange({ base, all, firstPostImport }: { base: string; all: boolean; firstPostImport: string | null }) {
  return <div className={s.seg} role="group" aria-label="Rank posts by">
    <Link href={base} scroll={false} aria-current={!all ? "page" : undefined}>30 days</Link>
    <Link href={base + (base.includes("?") ? "&" : "?") + "rank=all"} scroll={false}
      aria-current={all ? "page" : undefined}>{firstPostImport ? "Since " + importedMonth(firstPostImport) : "All time"}</Link>
  </div>;
}

type ListProps = {
  posts: PostRow[];
  base: "/admin" | "/dashboard";
  all?: boolean;
  actions?: (post: PostRow) => ReactNode;
};

export function PostList({ posts, base, all, actions }: ListProps) {
  const count = (p: PostRow) => all ? p.viewsAll : p.views;
  const sorted = [...posts].sort((a, b) => count(b) - count(a));
  const max = sorted.length ? count(sorted[0]) : 0;
  if (!sorted.length) return <Empty>No posts yet.</Empty>;
  return <ol className={s.list}>
    {sorted.map(p => {
      const draft = p.status === "draft";
      const href = `${base}/posts/${encodeURIComponent(p.id)}` + (draft ? "/edit" : all ? "?rank=all" : "");
      return <li key={p.id} className={s.entry}>
        <Link className={s.post} href={href}>
          <span>
            <span className={s.title}>{p.title || "Untitled"}</span>
            <small>{p.access === "members" && "Members\u00a0\u00b7 "}{actions && (draft ? "Draft\u00a0· " : "Published\u00a0· ")}
              {p.publishedAt && postDate(p.publishedAt) + "\u00a0· "}{p.authorName ?? "Deleted author"}</small>
          </span>
          {!draft && <>
            <span className={s.count}>{format(count(p))}</span>
            <Meter value={count(p)} max={max} />
          </>}
        </Link>
        {actions && <div className={s.acts}>{actions(p)}</div>}
      </li>;
    })}
  </ol>;
}

function percent(n: number, total: number) {
  const rounded = Math.round(100 * n / total);
  return rounded === 0 && n > 0 ? "<1%" : `${rounded}%`;
}

function Meter({ value, max }: { value: number; max: number }) {
  return <span aria-hidden="true" className={s.meter}>
    <b style={{ width: max ? Math.min(100, 100 * value / max) + "%" : 0 }} />
  </span>;
}

const labels: Record<string, string> = {
  hidden: "Source hidden", discord: "Discord", facebook: "Facebook and Messenger",
  youtube: "YouTube", search: "Search", x: "X", threads: "Threads", other: "Other", unknown: "Unknown",
  desktop: "Computer", computer: "Computer", mobile: "Phone", phone: "Phone", tablet: "Tablet",
};
const regions = new Intl.DisplayNames("en", { type: "region" });
function country(key: string) {
  if (key === "other") return "Other countries";
  return /^[a-z]{2}$/i.test(key) ? regions.of(key.toUpperCase()) ?? key : "Unknown";
}

function Breakdown({ title, rows, total, countries = false }: {
  title: string; rows: Share[]; total: number; countries?: boolean;
}) {
  const items = rows.filter(r => r.views > 0).sort((a, b) =>
    Number(a.key === "other") - Number(b.key === "other") || b.views - a.views);
  if (!items.length || !total) return <Empty />;
  const name = (key: string) => countries ? country(key) : labels[key] ?? key;
  return <>
    <div className={s.bars}>{items.map(({ key, views }) =>
      <div key={key}>
        <span>{name(key)}</span>
        <span><b>{format(views)}</b> <span className={s.mut}>{percent(views, total)}</span></span>
        <Meter value={views} max={total} />
      </div>)}</div>
    <details>
      <summary>Show as a table</summary>
      <table aria-label={title}>
        <thead><tr><th>{countries ? "Country" : "Source"}</th><th>Views</th><th>Share</th></tr></thead>
        <tbody>{items.map(({ key, views }) => <tr key={key}>
          <th scope="row">{name(key)}</th><td>{format(views)}</td><td>{percent(views, total)}</td>
        </tr>)}</tbody>
      </table>
    </details>
  </>;
}

export function Audience({ report, post = false }: {
  report: CountWindow & Pick<Report, "sources" | "countries" | "devices" | "totals">; post?: boolean;
}) {
  const { sources, countries, devices } = report;
  const { views, since } = counted(report);
  const note = !views ? "Not yet" : since ? "Views" + since : null;
  const from = post ? "Where they came from" : "Where they come from";
  const who = post ? "Who read it" : "Who is reading";
  const computer = devices.find(d => ["desktop", "computer"].includes(d.key))?.views ?? 0;
  const phone = devices.find(d => ["mobile", "phone"].includes(d.key))?.views ?? 0;
  return <div className={s.two}>
    <section className={s.card}>
      <div className={s.row}><h2>{from}</h2></div>
      {note && <small>{note}</small>}
      {views > 0 && <Breakdown title={from} rows={sources} total={views} />}
    </section>
    <section className={s.card}>
      <div className={s.row}><h2>{who}</h2></div>
      {note && <small>{note}</small>}
      {views > 0 && <Breakdown title={who} rows={countries} total={views} countries />}
      {views > 0 && devices.length > 0 && <p className={s.devices}>
        {computer + phone === views
          ? post ? `${format(computer)} on a computer, ${format(phone)} on a phone.`
            : <><b>{percent(computer, views)} of views</b> come from a computer, {percent(phone, views)} from a phone.</>
          : devices.map(d => `${labels[d.key] ?? d.key} · ${format(d.views)}`).join(", ")}
      </p>}
    </section>
  </div>;
}

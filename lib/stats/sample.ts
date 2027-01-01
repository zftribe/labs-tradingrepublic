import "server-only";
import { PREVIEW, previewAuthors, previewPosts, previewProfile } from "@/lib/preview";
import type { AuthorRow, PostReport, PostRow, Range, Report, Share } from "./types";

function authorize(callerId: string) {
  if (process.env.NODE_ENV !== "development" || !PREVIEW) throw new Error("Sample data unavailable");
  const caller = previewAuthors.find(a => a.id === callerId);
  if (!caller) throw new Error("Unknown profile");
  return caller;
}

function catalog(): PostRow[] {
  const admin = previewProfile.id;
  function row(id: string, title: string, authorId: string, views: number, viewsAll: number,
               publishedAt: string | null, slug = id): PostRow {
    return {
      id, title, slug, access: "public", authorId, publishedAt, status: publishedAt ? "published" : "draft",
      authorName: authorId === admin ? "Preview Admin" : authorId === "author-2" ? "Example Writer" : null,
      views, viewsAll, visitors: Math.ceil(views * 0.7), readEnd: null,
    };
  }
  return [
    ...previewPosts.map(p => row(p.id, p.title, admin, p.id === "p1" ? 180 : p.id === "p2" ? 68 : 0,
      p.id === "p1" ? 350 : p.id === "p2" ? 640 : 0, p.published_at, p.slug)),
    row("example-1", "What a week of quiet markets can teach us about patience, planning and the decisions we make when prices finally move", admin, 122, 122, "2026-12-05"),
    row("example-2", "Four questions for a trading journal", "author-2", 82, 268, "2026-08-18"),
    row("example-3", "How to read a market summary", "removed", 46, 203, "2026-09-04"),
    row("example-day", "A first look at the year ahead", admin, 5, 5, "2026-12-31"),
    row("example-0", "Notes from a new desk", "author-2", 0, 0, "2026-12-30"),
  ];
}

// Cumulative rounding keeps every breakdown equal to the total.
function distribute(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  let cumulative = 0;
  let allocated = 0;
  return weights.map(weight => {
    cumulative += weight;
    const next = Math.round(total * cumulative / sum);
    const count = next - allocated;
    allocated = next;
    return count;
  });
}

function report(rows: PostRow[], range: Range, site: boolean, history = false): Report {
  const countingSince = history ? "2026-11-01" : "2026-11-20";
  const length = range === "all" ? 214 : range;
  const date = (index: number) => new Date(Date.UTC(2026, 11, 32 - length + index)).toISOString().slice(0, 10);
  const posts = rows.map(post => {
    const views = range === "all" ? post.viewsAll : range === 60 ?
      Math.min(post.viewsAll, post.views * 2) : post.views;
    return { ...post, views, visitors: Math.ceil(views * 0.7) };
  });
  const recent = rows.reduce((n, p) => n + p.views, site ? 217 : 0);
  // The second preview includes a full earlier month of site traffic.
  const prior = history ? Math.round(recent / 0.85) : 0;
  const views = history && range === 60 ? recent + prior : posts.reduce((n, p) => n + p.views, site ? (range === "all" ? 900 : range * 7 + 7) : 0);
  const shares = (weights: Record<string, number>): Share[] => {
    const counts = distribute(nativeViews, Object.values(weights));
    return Object.keys(weights).map((key, i) => ({ key, views: counts[i] }));
  };
  const days = Array.from({ length }, (_, i) => ({
    day: date(i), views: 0, imported: date(i) < countingSince,
  }));
  const start = !site && posts.length === 1 ? posts[0].publishedAt?.slice(0, 10) : null;
  const visible = days.filter(d => !start || d.day >= start);
  // Distribute each window separately so changing the chart range never
  // changes the numbers already shown for the last 30 days.
  const sixty = history ? recent + prior : rows.reduce((n, p) => n + Math.min(p.viewsAll, p.views * 2), site ? 427 : 0);
  const windows = [
    { days: visible.slice(0, -60), total: views - sixty },
    { days: visible.slice(-60, -30), total: sixty - recent },
    { days: visible.slice(-30), total: recent },
  ];
  for (const window of windows) {
    const counts = distribute(window.total, window.days.map(({ day }, i) =>
      day === "2026-11-04" ? 280 : day === "2026-12-05" ? 155 : day === "2026-12-12" ? 80 : (i * 11 % 19) + 2));
    window.days.forEach((d, i) => { d.views = counts[i]; });
  }
  const nativeViews = visible.reduce((sum, d) => sum + (d.imported ? 0 : d.views), 0);
  const published = posts.filter(p => p.publishedAt);
  return {
    countingSince, posts, postsComparable: site,
    firstPostImport: posts.map(p => p.publishedAt?.slice(0, 10)).filter(d => d && d < countingSince).sort()[0] ?? null,
    days: visible,
    totals: { views, visitors: Math.ceil(views * 0.7), readEnd: null },
    previous: history && range === 30
      ? { views: prior, visitors: Math.ceil(prior * 0.7), readEnd: null }
      : null,
    newPosts: published.filter(p => p.publishedAt! >= date(0)).length,
    previousNewPosts: published.filter(p => p.publishedAt! >= date(-length) && p.publishedAt! < date(0)).length,
    sources: shares({ hidden: 78, facebook: 10, youtube: 7, search: 5 }),
    countries: shares({ PH: 53, US: 21, SG: 8, CN: 6, KR: 4, other: 8 }),
    devices: shares({ desktop: 75, mobile: 25 }),
  };
}

export async function getReport(callerId: string, range: Range, scope: "site" | "mine", history = false): Promise<Report> {
  const caller = authorize(callerId);
  if (scope === "site" && caller.role !== "admin") throw new Error("Admin only");
  return report(catalog().filter(p => scope === "site" || p.authorId === callerId), range, scope === "site", history && scope === "site" && range !== "all");
}

export async function getPostReport(callerId: string, postId: string, range: Range): Promise<PostReport | null> {
  const caller = authorize(callerId);
  const post = catalog().find(p => p.id === postId);
  if (!post || (caller.role !== "admin" && post.authorId !== callerId)) return null;
  const { posts, days, totals, previous, sources, countries, devices, countingSince, firstPostImport, postsComparable } = report([post], range, false);
  return { post: posts[0], days, totals, previous, sources, countries, devices, countingSince, firstPostImport, postsComparable };
}

export async function getAuthors(callerId: string): Promise<AuthorRow[]> {
  if (authorize(callerId).role !== "admin") throw new Error("Admin only");
  const posts = catalog();
  return previewAuthors.map(({ id, role }) => {
    const own = posts.filter(p => p.authorId === id);
    const published = own.filter(p => p.status === "published").length;
    return { id, role, name: own[0]?.authorName ?? null, published, drafts: own.length - published,
      views: own.reduce((n, p) => n + p.views, 0) };
  });
}

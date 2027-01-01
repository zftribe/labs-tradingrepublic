export type Source = "discord" | "facebook" | "youtube" | "x" | "threads" | "search" | "other" | "hidden";
export type Days = 30 | 60;
export type Range = Days | "all";
export type DayCount = { day: string; views: number; imported: boolean };
export type Share = { key: string; views: number };
export type Totals = { views: number; visitors: number; readEnd: number | null };
export type PostRow = {
  id: string; title: string; slug: string; access: "members" | "public"; status: "draft" | "published";
  publishedAt: string | null; authorId: string; authorName: string | null;
  views: number; visitors: number; viewsAll: number; readEnd: number | null;
};
export type Report = {
  firstPostImport: string | null; postsComparable: boolean;
  countingSince: string | null;
  nativePostViews?: number | null; // Site scope only
  totals: Totals; previous: Totals | null; newPosts: number; previousNewPosts: number;
  days: DayCount[]; sources: Share[]; countries: Share[]; devices: Share[]; posts: PostRow[];
};
export type PostReport = Omit<Report, "posts" | "newPosts" | "previousNewPosts"> & { post: PostRow };
export type AuthorRow = { id: string; name: string | null; role: "admin" | "author"; published: number; drafts: number; views: number };
// lib/stats/store.ts (server-only). callerId always comes from the server session.
// getReport(callerId: string, range: Range, scope: "site" | "mine"): Promise<Report>
// getPostReport(callerId: string, postId: string, range: Range): Promise<PostReport | null>
// getAuthors(callerId: string): Promise<AuthorRow[]>

import "server-only";
import type { Json } from "@/lib/database.types";
import { createAdminClient } from "@/utils/supabase/admin";
import type { AuthorRow, PostReport, Range, Report } from "./types";

export async function recordEvent(event: Json): Promise<string | null> {
  const { data, error } = await createAdminClient().rpc("stats_write", { p_event: event });
  if (error) throw new Error("Could not record view");
  return data;
}

// Callers pass the authenticated server profile ID. SQL rechecks role and
// ownership in the same snapshot as the report, including for Discord sessions.
export async function getReport(
  callerId: string, range: Range, scope: "site" | "mine",
): Promise<Report> {
  const { data, error } = await createAdminClient().rpc("stats_report", {
    p_caller: callerId, p_range: String(range), p_scope: scope,
  });
  if (error || !data) throw new Error("Could not load report");
  return data as Report;
}

export async function getPostReport(
  callerId: string, postId: string, range: Range,
): Promise<PostReport | null> {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(postId)) return null;
  const { data, error } = await createAdminClient().rpc("stats_report", {
    p_caller: callerId, p_range: String(range), p_scope: "post", p_post: postId,
  });
  if (error) throw new Error("Could not load post report");
  return data as PostReport | null;
}

export async function getAuthors(callerId: string): Promise<AuthorRow[]> {
  const { data, error } = await createAdminClient().rpc("stats_authors", { p_caller: callerId });
  if (error || !data) throw new Error("Could not load authors");
  return data as AuthorRow[];
}

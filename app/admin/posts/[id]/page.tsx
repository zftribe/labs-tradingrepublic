import { requireAdmin } from "@/lib/auth";
import { PostView } from "@/components/stats/post-view";

export const metadata = { title: "Post stats" };

export default async function AdminPostPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ rank?: string | string[] }>;
}) {
  const profile = await requireAdmin();
  return <PostView base="/admin" profile={profile} id={(await params).id}
    all={(await searchParams).rank === "all"} />;
}

import { requireUser } from "@/lib/auth";
import { PostView } from "@/components/stats/post-view";

export const metadata = { title: "Post stats" };

export default async function MyPostPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await requireUser();
  return <PostView base="/dashboard" profile={profile} id={(await params).id} />;
}

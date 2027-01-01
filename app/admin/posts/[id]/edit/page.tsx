import { EditPost } from "@/components/editor/edit-post";

export const metadata = { title: "Edit post" };

export default async function EditPostPage({ params }: { params: Promise<{ id: string }> }) {
  return <EditPost id={(await params).id} admin />;
}

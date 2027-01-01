import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Post } from "@/lib/database.types";

export const confirmationRequired = "Confirm your current Labs password and try again.";
export type PostAccess = "public" | "members";
export type ResearchPost = Post & { access: PostAccess };
export type ResearchListing = Pick<Post,
  "slug" | "title" | "excerpt" | "cover_image_url" | "published_at"
>;

type Schema = Database["public"];
type Posts = Schema["Tables"]["posts"];
export type ResearchDatabase = {
  public: Omit<Schema, "Tables" | "Views"> & {
    Tables: Omit<Schema["Tables"], "posts"> & {
      posts: {
        Row: ResearchPost;
        Insert: Posts["Insert"] & { access?: PostAccess };
        Update: Posts["Update"] & { access?: PostAccess };
        Relationships: Posts["Relationships"];
      };
    };
    Views: {
      research_listing: { Row: ResearchListing; Relationships: [] };
    };
  };
};

// Overlay migration 0006 until the shared schema is regenerated. Keep the
// caller's original credentials and RLS context.
export function researchClient(client: SupabaseClient<Database>) {
  return client as unknown as SupabaseClient<ResearchDatabase>;
}

// Hand-maintained to match supabase/migrations/0001_init.sql.
// Regenerate with `supabase gen types typescript` once the project is linked.

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type UserRole = "admin" | "author";
export type PostStatus = "draft" | "published";

export interface Database {
  public: {
    Tables: {
      discord_links: {
        Row: { id: string; profile_id: string; discord_id: string };
        Insert: { profile_id: string; discord_id: string };
        Update: never; Relationships: [];
      };
      discord_post_confirmations: {
        Row: { digest: string; post_id: string; expires_at: string };
        Insert: { digest: string; post_id: string; expires_at: string };
        Update: { expires_at: string }; Relationships: [];
      };
      discord_sessions: {
        Row: { digest: string; link_id: string | null; expires_at: string };
        Insert: { digest: string; link_id: string | null; expires_at: string };
        Update: never; Relationships: [];
      };
      draft_import_config: {
        Row: { singleton: boolean; verifier_sha256: string; author_id: string; bound_job: string|null; bound_id: string|null };
        Insert: never; Update: never; Relationships: [];
      };
      profiles: {
        Row: {
          id: string;
          role: UserRole;
          display_name: string | null;
          bio: string | null;
          avatar_url: string | null;
          twitter: string | null;
          created_at: string;
        };
        Insert: {
          id: string;
          role?: UserRole;
          display_name?: string | null;
          bio?: string | null;
          avatar_url?: string | null;
          twitter?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          role?: UserRole;
          display_name?: string | null;
          bio?: string | null;
          avatar_url?: string | null;
          twitter?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      posts: {
        Row: {
          id: string;
          author_id: string;
          title: string;
          slug: string;
          excerpt: string | null;
          cover_image_url: string | null;
          content_json: Json;
          content_html: string | null;
          status: PostStatus;
          published_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          author_id: string;
          title: string;
          slug: string;
          excerpt?: string | null;
          cover_image_url?: string | null;
          content_json?: Json;
          content_html?: string | null;
          status?: PostStatus;
          published_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          author_id?: string;
          title?: string;
          slug?: string;
          excerpt?: string | null;
          cover_image_url?: string | null;
          content_json?: Json;
          content_html?: string | null;
          status?: PostStatus;
          published_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      tags: {
        Row: { id: string; name: string; slug: string };
        Insert: { id?: string; name: string; slug: string };
        Update: { id?: string; name?: string; slug?: string };
        Relationships: [];
      };
      post_tags: {
        Row: { post_id: string; tag_id: string };
        Insert: { post_id: string; tag_id: string };
        Update: { post_id?: string; tag_id?: string };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      discord_verified_at: { Args: Record<string, never>; Returns: string };
      discord_post_confirmed: {
        Args: { p_digest: string; p_post: string; p_verified_at: string | null };
        Returns: boolean;
      };
      stats_write: { Args: { p_event: Json }; Returns: string | null };
      stats_report: {
        Args: { p_caller: string; p_range: string; p_scope: "site" | "mine" | "post"; p_post?: string };
        Returns: Json;
      };
      stats_authors: { Args: { p_caller: string }; Returns: Json };
      stats_cleanup: { Args: Record<string, never>; Returns: undefined };
      discord_take: { Args: { p_bucket: string; p_limit: number }; Returns: boolean };
      save_imported_draft: { Args: { p_id: string; p_author: string; p_digest: string; p_title: string; p_slug: string; p_excerpt: string; p_cover: string; p_doc: Json; p_tags: string[]; p_bound: boolean }; Returns: string };
      is_admin: { Args: Record<string, never>; Returns: boolean };
    };
    Enums: {
      user_role: UserRole;
      post_status: PostStatus;
    };
    CompositeTypes: Record<string, never>;
  };
}

export type Profile = Database["public"]["Tables"]["profiles"]["Row"];
export type Post = Database["public"]["Tables"]["posts"]["Row"];
export type Tag = Database["public"]["Tables"]["tags"]["Row"];

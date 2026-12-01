/**
 * Database types for the Supabase schema in `supabase/migrations`.
 *
 * Regenerate after changing migrations:
 *   pnpm dlx supabase gen types typescript --local > apps/web/src/lib/supabase/database.types.ts
 */
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

type Timestamps = { created_at: string; updated_at: string };

export type WorkspaceRow = {
  id: string;
  name: string;
  slug: string;
  created_by: string | null;
} & Timestamps;

export type ProfileRow = {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
} & Timestamps;

export type WorkspaceMemberRow = {
  workspace_id: string;
  user_id: string;
  role: Database["public"]["Enums"]["workspace_role"];
} & Timestamps;

export type ProjectRow = {
  id: string;
  workspace_id: string;
  name: string;
  description: string | null;
  status: Database["public"]["Enums"]["project_status"];
  created_by: string | null;
} & Timestamps;

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: Partial<ProfileRow> & { id: string };
        Update: Partial<ProfileRow>;
        Relationships: [];
      };
      workspaces: {
        Row: WorkspaceRow;
        Insert: Partial<WorkspaceRow> & { name: string; slug: string };
        Update: Partial<WorkspaceRow>;
        Relationships: [];
      };
      workspace_members: {
        Row: WorkspaceMemberRow;
        Insert: Partial<WorkspaceMemberRow> & { workspace_id: string; user_id: string };
        Update: Partial<WorkspaceMemberRow>;
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
        ];
      };
      projects: {
        Row: ProjectRow;
        Insert: Partial<ProjectRow> & { workspace_id: string; name: string };
        Update: Partial<ProjectRow>;
        Relationships: [
          {
            foreignKeyName: "projects_workspace_id_fkey";
            columns: ["workspace_id"];
            isOneToOne: false;
            referencedRelation: "workspaces";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: {
      create_workspace: {
        Args: { workspace_name: string; workspace_slug: string };
        Returns: WorkspaceRow;
      };
    };
    Enums: {
      workspace_role: "viewer" | "member" | "admin" | "owner";
      project_status: "draft" | "active" | "archived";
    };
    CompositeTypes: Record<string, never>;
  };
};

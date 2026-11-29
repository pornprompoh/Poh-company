-- ============================================================================
-- Migration 07: Visitor Mode (Read-Only RBAC), Office Showcase Settings & Visitor Mailbox
-- Security invariants:
--   1. Owner retains full ALL privileges via public.is_owner() (zero regressions).
--   2. Non-owner authenticated users ('visitor') receive STRICT SELECT-ONLY access
--      on showcase-safe tables (companies, company_agents, agents, projects,
--      project_messages, project_screenshots) and Storage bucket 'project-screenshots'.
--   3. public.workers remains 100% Owner-Only (never exposed to visitors).
--   4. public.office_showcase_settings syncs Owner's theme/lighting/BGM to visitors.
--   5. public.visitor_mailbox lets visitors safely INSERT feedback (scoped to auth.uid())
--      while only Owner can read all, mark read, or delete messages.
--   6. Anonymous (anon) access remains blocked 100%.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Role Discovery RPC: public.get_my_role() -> 'owner' | 'visitor' | 'anonymous'
--    SECURITY INVOKER avoids Security Advisor DEFINER warnings while reading JWT safely.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN public.is_owner() THEN 'owner'
    WHEN auth.uid() IS NOT NULL
      AND COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
      THEN 'visitor'
    ELSE 'anonymous'
  END;
$$;

REVOKE ALL ON FUNCTION public.get_my_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_role() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_role() TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Read-Only Visitor SELECT RLS Policies (Owner policies untouched; workers excluded!)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  visitor_readable_tables TEXT[] := ARRAY[
    'companies',
    'company_agents',
    'agents',
    'projects',
    'project_messages',
    'project_screenshots'
  ];
BEGIN
  FOREACH tbl IN ARRAY visitor_readable_tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'visitor_select_' || tbl, tbl);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL AND COALESCE(((SELECT auth.jwt()) ->> ''is_anonymous'')::boolean, false) = false)',
      'visitor_select_' || tbl,
      tbl
    );
  END LOOP;
END;
$$;

-- Storage Bucket 'project-screenshots': Read-Only SELECT for authenticated visitors
DROP POLICY IF EXISTS "visitor_select_project_screenshots_bucket" ON storage.objects;
CREATE POLICY "visitor_select_project_screenshots_bucket" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'project-screenshots'
    AND (SELECT auth.uid()) IS NOT NULL
    AND COALESCE(((SELECT auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
  );

-- ----------------------------------------------------------------------------
-- 3. Global Showcase Settings Table (Owner writes -> Visitors subscribe live)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.office_showcase_settings (
  id TEXT PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  base_theme_id TEXT NOT NULL DEFAULT 'software-house',
  lighting_mode TEXT NOT NULL DEFAULT 'auto',
  bgm_track_id TEXT NOT NULL DEFAULT 'studio-focus',
  bgm_enabled BOOLEAN NOT NULL DEFAULT true,
  intro_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.office_showcase_settings (
  id,
  base_theme_id,
  lighting_mode,
  bgm_track_id,
  bgm_enabled,
  intro_enabled
)
VALUES (
  'default',
  'software-house',
  'auto',
  'studio-focus',
  true,
  true
)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.office_showcase_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "authenticated_select_office_showcase_settings" ON public.office_showcase_settings;
CREATE POLICY "authenticated_select_office_showcase_settings" ON public.office_showcase_settings
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND COALESCE(((SELECT auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
  );

DROP POLICY IF EXISTS "owner_insert_office_showcase_settings" ON public.office_showcase_settings;
CREATE POLICY "owner_insert_office_showcase_settings" ON public.office_showcase_settings
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "owner_update_office_showcase_settings" ON public.office_showcase_settings;
CREATE POLICY "owner_update_office_showcase_settings" ON public.office_showcase_settings
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_owner()))
  WITH CHECK ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "owner_delete_office_showcase_settings" ON public.office_showcase_settings;
CREATE POLICY "owner_delete_office_showcase_settings" ON public.office_showcase_settings
  FOR DELETE TO authenticated
  USING ((SELECT public.is_owner()));

-- ----------------------------------------------------------------------------
-- 4. Visitor Mailbox Table (Prepared for Step 5.15 — Safe Visitor INSERT + Owner Manage)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.visitor_mailbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  sender_user_id UUID NOT NULL DEFAULT auth.uid(),
  sender_name TEXT NOT NULL CHECK (char_length(trim(sender_name)) BETWEEN 1 AND 60),
  sender_email TEXT,
  category TEXT NOT NULL DEFAULT 'suggestion' CHECK (category IN ('suggestion', 'idea', 'greeting')),
  message TEXT NOT NULL CHECK (char_length(trim(message)) BETWEEN 1 AND 500),
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_visitor_mailbox_company_read_created
  ON public.visitor_mailbox (company_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_visitor_mailbox_sender_user_id
  ON public.visitor_mailbox (sender_user_id);

ALTER TABLE public.visitor_mailbox ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "owner_select_visitor_mailbox" ON public.visitor_mailbox;
CREATE POLICY "owner_select_visitor_mailbox" ON public.visitor_mailbox
  FOR SELECT TO authenticated
  USING ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "owner_insert_visitor_mailbox" ON public.visitor_mailbox;
CREATE POLICY "owner_insert_visitor_mailbox" ON public.visitor_mailbox
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "owner_update_visitor_mailbox" ON public.visitor_mailbox;
CREATE POLICY "owner_update_visitor_mailbox" ON public.visitor_mailbox
  FOR UPDATE TO authenticated
  USING ((SELECT public.is_owner()))
  WITH CHECK ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "owner_delete_visitor_mailbox" ON public.visitor_mailbox;
CREATE POLICY "owner_delete_visitor_mailbox" ON public.visitor_mailbox
  FOR DELETE TO authenticated
  USING ((SELECT public.is_owner()));

DROP POLICY IF EXISTS "visitor_insert_visitor_mailbox" ON public.visitor_mailbox;
CREATE POLICY "visitor_insert_visitor_mailbox" ON public.visitor_mailbox
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) IS NOT NULL
    AND COALESCE(((SELECT auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    AND sender_user_id = (SELECT auth.uid())
    AND is_read = false
  );

DROP POLICY IF EXISTS "visitor_select_own_visitor_mailbox" ON public.visitor_mailbox;
CREATE POLICY "visitor_select_own_visitor_mailbox" ON public.visitor_mailbox
  FOR SELECT TO authenticated
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND COALESCE(((SELECT auth.jwt()) ->> 'is_anonymous')::boolean, false) = false
    AND sender_user_id = (SELECT auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 5. Enable Supabase Realtime Publication on Showcase & Mailbox Tables
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'office_showcase_settings'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.office_showcase_settings;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'visitor_mailbox'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.visitor_mailbox;
  END IF;
END;
$$;

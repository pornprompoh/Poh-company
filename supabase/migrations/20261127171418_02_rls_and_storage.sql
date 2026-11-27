-- ============================================================================
-- Migration 02: Owner-only RLS Policies (7 Tables) & WebP Storage Bucket
-- Authenticated owner email: poh17449@gmail.com (Google Auth)
-- Blocks anon 100%; backend worker uses service_role (bypasses RLS)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Enable Row Level Security on all 7 tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.workers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_screenshots ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 2. Owner Verification Helper Function
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    AND lower(COALESCE(auth.jwt() ->> 'email', '')) = lower('poh17449@gmail.com');
$$;

REVOKE ALL ON FUNCTION public.is_owner() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_owner() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Owner-Only RLS Policies across all 7 tables (Idempotent without DROP)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  target_tables TEXT[] := ARRAY[
    'workers',
    'agents',
    'companies',
    'company_agents',
    'projects',
    'project_messages',
    'project_screenshots'
  ];
BEGIN
  FOREACH tbl IN ARRAY target_tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = tbl AND policyname = 'owner_select_' || tbl
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT public.is_owner()))',
        'owner_select_' || tbl,
        tbl
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = tbl AND policyname = 'owner_insert_' || tbl
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_owner()))',
        'owner_insert_' || tbl,
        tbl
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = tbl AND policyname = 'owner_update_' || tbl
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT public.is_owner())) WITH CHECK ((SELECT public.is_owner()))',
        'owner_update_' || tbl,
        tbl
      );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = tbl AND policyname = 'owner_delete_' || tbl
    ) THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((SELECT public.is_owner()))',
        'owner_delete_' || tbl,
        tbl
      );
    END IF;
  END LOOP;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Private Storage Bucket for WebP Screenshots & Owner-Only Storage Policies
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'project-screenshots',
  'project-screenshots',
  false,
  2097152,
  ARRAY['image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'owner_select_project_screenshots_bucket'
  ) THEN
    CREATE POLICY "owner_select_project_screenshots_bucket" ON storage.objects
      FOR SELECT TO authenticated
      USING (bucket_id = 'project-screenshots' AND (SELECT public.is_owner()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'owner_insert_project_screenshots_bucket'
  ) THEN
    CREATE POLICY "owner_insert_project_screenshots_bucket" ON storage.objects
      FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'project-screenshots' AND (SELECT public.is_owner()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'owner_update_project_screenshots_bucket'
  ) THEN
    CREATE POLICY "owner_update_project_screenshots_bucket" ON storage.objects
      FOR UPDATE TO authenticated
      USING (bucket_id = 'project-screenshots' AND (SELECT public.is_owner()))
      WITH CHECK (bucket_id = 'project-screenshots' AND (SELECT public.is_owner()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'owner_delete_project_screenshots_bucket'
  ) THEN
    CREATE POLICY "owner_delete_project_screenshots_bucket" ON storage.objects
      FOR DELETE TO authenticated
      USING (bucket_id = 'project-screenshots' AND (SELECT public.is_owner()));
  END IF;
END;
$$;

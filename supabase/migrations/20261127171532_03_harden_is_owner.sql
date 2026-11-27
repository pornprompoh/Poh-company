-- ============================================================================
-- Migration 03: Harden public.is_owner() Function Privileges
-- Resolves Supabase Security Advisor warnings:
--   - anon_security_definer_function_executable
--   - authenticated_security_definer_function_executable
-- public.is_owner() only reads auth.uid() and auth.jwt(), so SECURITY INVOKER
-- is strictly safer while preserving identical Owner-only RLS enforcement.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    AND lower(COALESCE(auth.jwt() ->> 'email', '')) = lower('poh17449@gmail.com');
$$;

REVOKE ALL ON FUNCTION public.is_owner() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_owner() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_owner() TO authenticated;

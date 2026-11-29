-- ============================================================================
-- Migration 08: Visitor Security Hardening (Defense-in-Depth RLS, Safe RPCs, Mailbox Rate Limit)
-- Security invariants:
--   1. Revoke ALL Visitor SELECT policies on private tables & screenshot storage:
--      - public.projects, public.project_messages, public.project_screenshots
--      - storage.objects (bucket_id = 'project-screenshots')
--      - public.agents (protects system_prompt, primary_model, fallback_model, allowed_tools)
--      - public.company_agents
--      Owner retains 100% ALL privileges via public.is_owner() untouched.
--   2. Expose ONLY least-privilege public metadata to authenticated Visitors via
--      SECURITY DEFINER RPCs (SET search_path = public, explicit auth.uid() guard):
--      - public.get_public_companies()
--      - public.get_public_company_agents(p_company_id uuid)
--      - public.get_my_mailbox_quota()
--   3. Enforce DB-level Anti-Spam Rate Limiting on public.visitor_mailbox via
--      BEFORE INSERT trigger (bypassed only for public.is_owner()):
--      - Daily cap: max 5 notes per 24 hours per sender_user_id
--      - Cooldown: min 15 seconds between notes per sender_user_id
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Revoke Visitor Read Policies on Private Tables & Screenshot Storage
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "visitor_select_projects" ON public.projects;
DROP POLICY IF EXISTS "visitor_select_project_messages" ON public.project_messages;
DROP POLICY IF EXISTS "visitor_select_project_screenshots" ON public.project_screenshots;
DROP POLICY IF EXISTS "visitor_select_project_screenshots_bucket" ON storage.objects;
DROP POLICY IF EXISTS "visitor_select_agents" ON public.agents;
DROP POLICY IF EXISTS "visitor_select_company_agents" ON public.company_agents;

-- Index to keep 24h mailbox quota & 15s cooldown lookups O(log N)
CREATE INDEX IF NOT EXISTS idx_visitor_mailbox_sender_created_at
  ON public.visitor_mailbox (sender_user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. Public Least-Privilege RPCs (Authenticated Only; Zero Secret Columns)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_companies()
RETURNS TABLE (
  id UUID,
  name TEXT,
  slug TEXT,
  domain_type TEXT,
  updated_at TIMESTAMPTZ,
  agent_count INTEGER,
  agent_accent_colors TEXT[]
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = true THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.name,
    c.slug,
    c.domain_type,
    c.updated_at,
    COUNT(ca.agent_id)::INTEGER AS agent_count,
    COALESCE(
      ARRAY_AGG(
        COALESCE(NULLIF(trim(a.sprite_config ->> 'color'), ''), '#71717a')
        ORDER BY ca.created_at ASC, a.role_key ASC
      ) FILTER (WHERE a.id IS NOT NULL),
      ARRAY[]::TEXT[]
    ) AS agent_accent_colors
  FROM public.companies c
  LEFT JOIN public.company_agents ca ON ca.company_id = c.id
  LEFT JOIN public.agents a ON a.id = ca.agent_id
  GROUP BY c.id, c.name, c.slug, c.domain_type, c.updated_at, c.created_at
  ORDER BY c.created_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_companies() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_companies() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_public_companies() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_public_company_agents(p_company_id UUID)
RETURNS TABLE (
  id UUID,
  company_agent_id UUID,
  name TEXT,
  role_key TEXT,
  sprite_config JSONB,
  desk_position JSONB,
  position_order INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = true THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_company_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    a.id,
    ca.id AS company_agent_id,
    a.name,
    a.role_key,
    a.sprite_config,
    ca.desk_position,
    ROW_NUMBER() OVER (ORDER BY ca.created_at ASC, a.role_key ASC)::INTEGER AS position_order
  FROM public.company_agents ca
  INNER JOIN public.agents a ON a.id = ca.agent_id
  WHERE ca.company_id = p_company_id
  ORDER BY ca.created_at ASC, a.role_key ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_company_agents(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_company_agents(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_public_company_agents(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_mailbox_quota()
RETURNS TABLE (
  daily_limit INTEGER,
  used_last_24h INTEGER,
  remaining INTEGER,
  next_available_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_daily_limit CONSTANT INTEGER := 5;
  v_cooldown CONSTANT INTERVAL := INTERVAL '15 seconds';
  v_used INTEGER := 0;
  v_oldest_24h TIMESTAMPTZ;
  v_latest_sent TIMESTAMPTZ;
  v_remaining INTEGER := 5;
  v_next_at TIMESTAMPTZ := NULL;
BEGIN
  IF v_uid IS NULL OR COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = true THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT
    COUNT(*)::INTEGER,
    MIN(m.created_at),
    MAX(m.created_at)
  INTO v_used, v_oldest_24h, v_latest_sent
  FROM public.visitor_mailbox m
  WHERE m.sender_user_id = v_uid
    AND m.created_at > NOW() - INTERVAL '24 hours';

  v_remaining := GREATEST(0, v_daily_limit - COALESCE(v_used, 0));

  IF v_remaining = 0 AND v_oldest_24h IS NOT NULL THEN
    v_next_at := v_oldest_24h + INTERVAL '24 hours';
  ELSIF v_latest_sent IS NOT NULL AND (v_latest_sent + v_cooldown) > NOW() THEN
    v_next_at := v_latest_sent + v_cooldown;
  END IF;

  RETURN QUERY SELECT v_daily_limit, COALESCE(v_used, 0), v_remaining, v_next_at;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_mailbox_quota() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_mailbox_quota() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_mailbox_quota() TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Database-Level Anti-Spam Rate Limiter Trigger on public.visitor_mailbox
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_visitor_mailbox_rate_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := COALESCE(NEW.sender_user_id, auth.uid());
  v_recent_count INTEGER := 0;
  v_latest_created_at TIMESTAMPTZ;
BEGIN
  -- Owner bypasses visitor rate limiting
  IF public.is_owner() THEN
    RETURN NEW;
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  -- Enforce 5 notes per 24 hours per authenticated user
  SELECT COUNT(*)::INTEGER
  INTO v_recent_count
  FROM public.visitor_mailbox m
  WHERE m.sender_user_id = v_uid
    AND m.created_at > NOW() - INTERVAL '24 hours';

  IF v_recent_count >= 5 THEN
    RAISE EXCEPTION 'MAILBOX_DAILY_LIMIT_EXCEEDED: You can send up to 5 notes per 24 hours.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Enforce 15-second cooldown between consecutive notes
  SELECT MAX(m.created_at)
  INTO v_latest_created_at
  FROM public.visitor_mailbox m
  WHERE m.sender_user_id = v_uid;

  IF v_latest_created_at IS NOT NULL AND v_latest_created_at > NOW() - INTERVAL '15 seconds' THEN
    RAISE EXCEPTION 'MAILBOX_COOLDOWN_ACTIVE: Please wait 15 seconds before sending another note.'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_visitor_mailbox_rate_limit() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enforce_visitor_mailbox_rate_limit() FROM anon;

DROP TRIGGER IF EXISTS trg_visitor_mailbox_rate_limit ON public.visitor_mailbox;
CREATE TRIGGER trg_visitor_mailbox_rate_limit
  BEFORE INSERT ON public.visitor_mailbox
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_visitor_mailbox_rate_limit();

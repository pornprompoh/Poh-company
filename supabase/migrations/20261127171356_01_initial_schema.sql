-- ============================================================================
-- Migration 01: Poh-company Initial Schema (7 Tables, Indexes, Triggers, Realtime)
-- Matches @poh-company/shared types 100%
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- Shared trigger function for automatic updated_at maintenance
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. public.workers
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline')),
  available_local_models JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. public.agents (Reusable Agent Pool)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  primary_model TEXT NOT NULL,
  fallback_model TEXT NOT NULL,
  allowed_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  sprite_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. public.companies
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  domain_type TEXT NOT NULL,
  workflow_graph JSONB NOT NULL DEFAULT '{"nodes":[],"edges":[]}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 4. public.company_agents (Desk Assignment per Company)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.company_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  desk_position JSONB NOT NULL DEFAULT '{"x":0,"y":0}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, agent_id)
);

-- ----------------------------------------------------------------------------
-- 5. public.projects
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  worker_id TEXT REFERENCES public.workers(id) ON DELETE SET NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'paused', 'done', 'failed')),
  current_node_id TEXT,
  retry_count INT NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  branch_name TEXT,
  pr_url TEXT,
  local_port INT CHECK (local_port IS NULL OR (local_port BETWEEN 4100 AND 4199)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, slug)
);

-- ----------------------------------------------------------------------------
-- 6. public.project_messages (Concise Handoff & Summary Feed)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  sender_agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  receiver_agent_id UUID REFERENCES public.agents(id) ON DELETE SET NULL,
  summary_text TEXT NOT NULL,
  step_status TEXT NOT NULL DEFAULT 'completed',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 7. public.project_screenshots (WebP Metadata, 4-6 Cap, 7-Day TTL)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_screenshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  viewport INT NOT NULL CHECK (viewport IN (1440, 390)),
  storage_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days')
);

-- ----------------------------------------------------------------------------
-- Indexes (Frequent Query Paths & Foreign Keys)
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_company_agents_company_id
  ON public.company_agents (company_id);

CREATE INDEX IF NOT EXISTS idx_company_agents_agent_id
  ON public.company_agents (agent_id);

CREATE INDEX IF NOT EXISTS idx_projects_company_id_status
  ON public.projects (company_id, status);

CREATE INDEX IF NOT EXISTS idx_projects_worker_id
  ON public.projects (worker_id);

CREATE INDEX IF NOT EXISTS idx_project_messages_project_id_created_at
  ON public.project_messages (project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_messages_sender_agent_id
  ON public.project_messages (sender_agent_id);

CREATE INDEX IF NOT EXISTS idx_project_messages_receiver_agent_id
  ON public.project_messages (receiver_agent_id);

CREATE INDEX IF NOT EXISTS idx_project_screenshots_project_id_created_at
  ON public.project_screenshots (project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_project_screenshots_expires_at
  ON public.project_screenshots (expires_at);

-- ----------------------------------------------------------------------------
-- updated_at Triggers (PostgreSQL 14+ CREATE OR REPLACE TRIGGER)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE TRIGGER trg_workers_set_updated_at
  BEFORE UPDATE ON public.workers
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_agents_set_updated_at
  BEFORE UPDATE ON public.agents
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_companies_set_updated_at
  BEFORE UPDATE ON public.companies
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_projects_set_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- Supabase Realtime Publication
-- (Character animations use Realtime Broadcast and are NOT persisted to DB)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  target_table TEXT;
  realtime_tables TEXT[] := ARRAY[
    'workers',
    'projects',
    'project_messages',
    'project_screenshots',
    'companies'
  ];
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH target_table IN ARRAY realtime_tables LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = target_table
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', target_table);
      END IF;
    END LOOP;
  END IF;
END;
$$;

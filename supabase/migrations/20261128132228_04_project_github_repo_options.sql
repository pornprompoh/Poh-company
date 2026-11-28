-- ============================================================================
-- Migration 04: Per-Project GitHub Repository Mode & Target Repo Override
-- Allows each project created from the Web UI to choose "New Repo" (auto_create)
-- or "Existing Repo" (single_repo) with an optional target repository override.
-- ============================================================================

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS github_repo_mode TEXT
    CHECK (github_repo_mode IS NULL OR github_repo_mode IN ('auto_create', 'single_repo')),
  ADD COLUMN IF NOT EXISTS github_target_repo TEXT;

import type {
  Agent,
  AgentRoleKey,
  AgentSpriteConfig,
  AgentToolKey,
} from '@poh-company/shared';
import { useCallback, useEffect, useId, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

export const SEEDED_ROLE_KEYS: ReadonlySet<AgentRoleKey> = new Set<AgentRoleKey>([
  'ceo_manager',
  'pm_ba',
  'architect',
  'ui_designer',
  'frontend_dev',
  'backend_dev',
  'qa_engineer',
  'visual_reviewer',
  'devops_release',
]);

export const ALL_AGENT_TOOL_KEYS: readonly AgentToolKey[] = [
  'route_next',
  'update_status',
  'read_file',
  'write_md',
  'write_sql',
  'write_file',
  'run_build',
  'run_test',
  'process_manager',
  'terminal_whitelist',
  'playwright_qa',
  'upload_webp',
  'git_manager',
  'github_pr',
];

export const MODEL_PRESETS: readonly string[] = [
  'gemini-flash',
  'gemini-pro-free',
  'gemini-vision',
  'groq',
  'ollama/qwen',
  'ollama/coder',
  'ollama/lightweight',
  'dom_check_queue',
];

const VALID_TOOL_SET = new Set<string>(ALL_AGENT_TOOL_KEYS);
const ROLE_KEY_PATTERN = /^[a-z0-9_]+$/;

export interface CreateAgentInput {
  readonly role_key: string;
  readonly name: string;
  readonly system_prompt: string;
  readonly primary_model: string;
  readonly fallback_model: string;
  readonly allowed_tools: readonly AgentToolKey[];
  readonly sprite_config: AgentSpriteConfig;
}

export interface UpdateAgentInput {
  readonly name: string;
  readonly system_prompt: string;
  readonly primary_model: string;
  readonly fallback_model: string;
  readonly allowed_tools: readonly AgentToolKey[];
  readonly sprite_config: AgentSpriteConfig;
}

export interface UseAgentPoolResult {
  readonly agents: readonly Agent[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly createAgent: (input: CreateAgentInput) => Promise<Agent | null>;
  readonly updateAgent: (id: string, input: UpdateAgentInput) => Promise<Agent | null>;
  readonly deleteAgent: (id: string) => Promise<boolean>;
  readonly refresh: () => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSpriteConfig(value: unknown): AgentSpriteConfig {
  if (!isRecord(value)) {
    return {};
  }

  const config: AgentSpriteConfig = {};
  if (typeof value.variant === 'string') config.variant = value.variant;
  if (typeof value.color === 'string') config.color = value.color;
  if (typeof value.spriteSheetKey === 'string') config.spriteSheetKey = value.spriteSheetKey;
  if (typeof value.scale === 'number') config.scale = value.scale;
  if (typeof value.frameWidth === 'number') config.frameWidth = value.frameWidth;
  if (typeof value.frameHeight === 'number') config.frameHeight = value.frameHeight;
  if (isRecord(value.animations)) {
    const animations: Record<string, string[]> = {};
    for (const [key, frames] of Object.entries(value.animations)) {
      if (Array.isArray(frames)) {
        animations[key] = frames.filter((frame): frame is string => typeof frame === 'string');
      }
    }
    config.animations = animations;
  }
  return config;
}

function parseAgentRow(row: unknown): Agent | null {
  if (!isRecord(row)) {
    return null;
  }

  const {
    id,
    role_key,
    name,
    system_prompt,
    primary_model,
    fallback_model,
    allowed_tools,
    sprite_config,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof role_key !== 'string' ||
    typeof name !== 'string' ||
    typeof system_prompt !== 'string' ||
    typeof primary_model !== 'string' ||
    typeof fallback_model !== 'string'
  ) {
    return null;
  }

  const tools: AgentToolKey[] = Array.isArray(allowed_tools)
    ? allowed_tools.filter(
        (item): item is AgentToolKey => typeof item === 'string' && VALID_TOOL_SET.has(item),
      )
    : [];

  return {
    id,
    role_key,
    name,
    system_prompt,
    primary_model,
    fallback_model,
    allowed_tools: tools,
    sprite_config: parseSpriteConfig(sprite_config),
  };
}

export interface UseAgentPoolOptions {
  readonly enabled?: boolean;
}

export function useAgentPool(options?: UseAgentPoolOptions): UseAgentPoolResult {
  const enabled = options?.enabled !== false;
  const instanceId = useId();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);

  const loadAgents = useCallback(async (): Promise<void> => {
    if (!enabled) {
      setAgents([]);
      setLoading(false);
      setError(null);
      return;
    }

    const supabase = getSupabaseClient();
    const { data, error: queryError } = await supabase
      .from('agents')
      .select(
        'id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config',
      )
      .order('created_at', { ascending: true });

    if (queryError) {
      setError(queryError.message);
      setLoading(false);
      return;
    }

    const parsed = (data ?? [])
      .map((row: unknown) => parseAgentRow(row))
      .filter((item): item is Agent => item !== null);

    setAgents(parsed);
    setError(null);
    setLoading(false);
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setAgents([]);
      setLoading(false);
      setError(null);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const init = async (): Promise<void> => {
      setLoading(true);
      const { data, error: queryError } = await supabase
        .from('agents')
        .select(
          'id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config',
        )
        .order('created_at', { ascending: true });

      if (!active) {
        return;
      }

      if (queryError) {
        setError(queryError.message);
        setLoading(false);
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseAgentRow(row))
        .filter((item): item is Agent => item !== null);

      setAgents(parsed);
      setError(null);
      setLoading(false);
    };

    void init();

    const channel = supabase
      .channel(`agent-pool-${instanceId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'agents' }, () => {
        if (active) {
          void loadAgents();
        }
      })
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [enabled, instanceId, loadAgents]);

  const createAgent = useCallback(
    async (input: CreateAgentInput): Promise<Agent | null> => {
      const roleKey = input.role_key.trim().toLowerCase();
      const name = input.name.trim();
      const systemPrompt = input.system_prompt.trim();
      const primaryModel = input.primary_model.trim();
      const fallbackModel = input.fallback_model.trim();

      if (!ROLE_KEY_PATTERN.test(roleKey)) {
        setError('role_key must contain only lowercase letters, numbers, and underscores.');
        return null;
      }
      if (agents.some((agent) => agent.role_key === roleKey)) {
        setError(`role_key "${roleKey}" already exists in the agent pool.`);
        return null;
      }
      if (
        name.length === 0 ||
        systemPrompt.length === 0 ||
        primaryModel.length === 0 ||
        fallbackModel.length === 0
      ) {
        setError('Name, system prompt, primary model, and fallback model are required.');
        return null;
      }

      setError(null);
      const supabase = getSupabaseClient();
      const { data, error: insertError } = await supabase
        .from('agents')
        .insert({
          role_key: roleKey,
          name,
          system_prompt: systemPrompt,
          primary_model: primaryModel,
          fallback_model: fallbackModel,
          allowed_tools: [...input.allowed_tools],
          sprite_config: {
            ...input.sprite_config,
            spriteSheetKey: input.sprite_config.spriteSheetKey ?? `agent_${roleKey}`,
          },
        })
        .select(
          'id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config',
        )
        .single();

      if (insertError) {
        setError(insertError.message);
        return null;
      }

      const created = parseAgentRow(data);
      if (created !== null) {
        setAgents((prev) => [...prev, created]);
      }
      return created;
    },
    [agents],
  );

  const updateAgent = useCallback(
    async (id: string, input: UpdateAgentInput): Promise<Agent | null> => {
      const name = input.name.trim();
      const systemPrompt = input.system_prompt.trim();
      const primaryModel = input.primary_model.trim();
      const fallbackModel = input.fallback_model.trim();

      if (
        name.length === 0 ||
        systemPrompt.length === 0 ||
        primaryModel.length === 0 ||
        fallbackModel.length === 0
      ) {
        setError('Name, system prompt, primary model, and fallback model are required.');
        return null;
      }

      setError(null);
      const supabase = getSupabaseClient();
      const { data, error: updateError } = await supabase
        .from('agents')
        .update({
          name,
          system_prompt: systemPrompt,
          primary_model: primaryModel,
          fallback_model: fallbackModel,
          allowed_tools: [...input.allowed_tools],
          sprite_config: input.sprite_config,
        })
        .eq('id', id)
        .select(
          'id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config',
        )
        .single();

      if (updateError) {
        setError(updateError.message);
        return null;
      }

      const updated = parseAgentRow(data);
      if (updated !== null) {
        setAgents((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      }
      return updated;
    },
    [],
  );

  const deleteAgent = useCallback(async (id: string): Promise<boolean> => {
    setError(null);
    const supabase = getSupabaseClient();
    const { error: deleteError } = await supabase.from('agents').delete().eq('id', id);

    if (deleteError) {
      setError(deleteError.message);
      return false;
    }

    setAgents((prev) => prev.filter((item) => item.id !== id));
    return true;
  }, []);

  return {
    agents,
    loading,
    error,
    createAgent,
    updateAgent,
    deleteAgent,
    refresh: loadAgents,
  };
}

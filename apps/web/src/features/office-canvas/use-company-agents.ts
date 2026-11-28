import type {
  Agent,
  AgentSpriteConfig,
  AgentToolKey,
  CompanyAgent,
  DeskPosition,
} from '@poh-company/shared';
import { useCallback, useEffect, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

export interface OfficeAgentEntity {
  readonly companyAgent: CompanyAgent;
  readonly agent: Agent;
}

export interface UseCompanyAgentsResult {
  readonly entities: readonly OfficeAgentEntity[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly refetch: () => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDeskPosition(value: unknown): DeskPosition {
  if (!isRecord(value)) {
    return { x: 0, y: 0 };
  }
  const x = typeof value.x === 'number' && Number.isFinite(value.x) ? value.x : 0;
  const y = typeof value.y === 'number' && Number.isFinite(value.y) ? value.y : 0;
  return { x, y };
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
  return config;
}

function parseAgent(row: unknown): Agent | null {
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
    ? allowed_tools.filter((item): item is AgentToolKey => typeof item === 'string')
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

function parseCompanyAgentJoinRow(row: unknown): OfficeAgentEntity | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, company_id, agent_id, desk_position, agents } = row;
  if (typeof id !== 'string' || typeof company_id !== 'string' || typeof agent_id !== 'string') {
    return null;
  }

  const rawAgent = Array.isArray(agents) ? agents[0] : agents;
  const agent = parseAgent(rawAgent);
  if (agent === null) {
    return null;
  }

  return {
    companyAgent: {
      id,
      company_id,
      agent_id,
      desk_position: parseDeskPosition(desk_position),
    },
    agent,
  };
}

export function useCompanyAgents(companyId: string | undefined): UseCompanyAgentsResult {
  const [entities, setEntities] = useState<OfficeAgentEntity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAgents = useCallback(async (): Promise<void> => {
    if (companyId === undefined || companyId.length === 0) {
      setEntities([]);
      setLoading(false);
      return;
    }

    const supabase = getSupabaseClient();
    const { data, error: queryError } = await supabase
      .from('company_agents')
      .select(
        'id, company_id, agent_id, desk_position, agents (id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config)',
      )
      .eq('company_id', companyId);

    if (queryError) {
      setError(queryError.message);
      setLoading(false);
      return;
    }

    const parsed = (data ?? [])
      .map((row: unknown) => parseCompanyAgentJoinRow(row))
      .filter((item): item is OfficeAgentEntity => item !== null)
      .sort((a, b) => {
        const dy = a.companyAgent.desk_position.y - b.companyAgent.desk_position.y;
        return dy !== 0 ? dy : a.companyAgent.desk_position.x - b.companyAgent.desk_position.x;
      });

    setEntities(parsed);
    setError(null);
    setLoading(false);
  }, [companyId]);

  useEffect(() => {
    if (companyId === undefined || companyId.length === 0) {
      setEntities([]);
      setLoading(false);
      return;
    }

    const supabase = getSupabaseClient();
    setLoading(true);
    void loadAgents();

    const channel = supabase
      .channel(`company-agents-${companyId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'company_agents',
          filter: `company_id=eq.${companyId}`,
        },
        () => {
          void loadAgents();
        },
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'agents',
        },
        () => {
          void loadAgents();
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [companyId, loadAgents]);

  return { entities, loading, error, refetch: loadAgents };
}

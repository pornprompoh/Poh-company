import type {
  Agent,
  AgentSpriteConfig,
  AgentToolKey,
  CompanyAgent,
  DeskPosition,
  PublicOfficeAgent,
} from '@poh-company/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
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

function parsePublicOfficeAgentRow(
  row: unknown,
  companyId: string,
): { readonly entity: OfficeAgentEntity; readonly order: number } | null {
  if (!isRecord(row)) {
    return null;
  }

  const { id, company_agent_id, name, role_key, sprite_config, desk_position, position_order } = row;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof role_key !== 'string') {
    return null;
  }

  const rawOrder =
    typeof position_order === 'number'
      ? position_order
      : typeof position_order === 'string'
        ? Number.parseInt(position_order, 10)
        : 0;

  const publicAgent: PublicOfficeAgent = {
    id,
    company_agent_id: typeof company_agent_id === 'string' ? company_agent_id : `${companyId}:${id}`,
    name,
    role_key,
    sprite_config: parseSpriteConfig(sprite_config),
    desk_position: parseDeskPosition(desk_position),
    position_order: Number.isFinite(rawOrder) ? rawOrder : 0,
  };

  // Safe public-only projection (no system_prompt, primary_model, fallback_model, or allowed_tools ever fetched)
  const safeAgent: Agent = {
    id: publicAgent.id,
    role_key: publicAgent.role_key,
    name: publicAgent.name,
    system_prompt: '',
    primary_model: '',
    fallback_model: '',
    allowed_tools: [],
    sprite_config: publicAgent.sprite_config,
  };

  return {
    order: publicAgent.position_order,
    entity: {
      companyAgent: {
        id: publicAgent.company_agent_id,
        company_id: companyId,
        agent_id: publicAgent.id,
        desk_position: publicAgent.desk_position,
      },
      agent: safeAgent,
    },
  };
}

export function useCompanyAgents(
  companyId: string | undefined,
  isVisitor = true,
  authReady = true,
): UseCompanyAgentsResult {
  const [entities, setEntities] = useState<OfficeAgentEntity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadAgents = useCallback(async (): Promise<void> => {
    if (!authReady) {
      setLoading(true);
      return;
    }

    if (companyId === undefined || companyId.length === 0) {
      setEntities([]);
      setLoading(false);
      return;
    }

    const seq = ++requestSeqRef.current;
    const supabase = getSupabaseClient();

    if (isVisitor) {
      const { data, error: rpcError } = await supabase.rpc('get_public_company_agents', {
        p_company_id: companyId,
      });

      if (seq !== requestSeqRef.current) {
        return;
      }

      if (rpcError) {
        console.error('[useCompanyAgents] Failed to load public agents via RPC:', rpcError);
        setError(rpcError.message);
        setLoading(false);
        return;
      }

      const rows = Array.isArray(data) ? data : [];
      const parsed = rows
        .map((row: unknown) => parsePublicOfficeAgentRow(row, companyId))
        .filter(
          (item): item is { readonly entity: OfficeAgentEntity; readonly order: number } =>
            item !== null,
        )
        .sort((a, b) => a.order - b.order)
        .map((item) => item.entity);

      setEntities(parsed);
      setError(null);
      setLoading(false);
      return;
    }

    const { data, error: queryError } = await supabase
      .from('company_agents')
      .select(
        'id, company_id, agent_id, desk_position, agents (id, role_key, name, system_prompt, primary_model, fallback_model, allowed_tools, sprite_config)',
      )
      .eq('company_id', companyId);

    if (seq !== requestSeqRef.current) {
      return;
    }

    if (queryError) {
      console.error('[useCompanyAgents] Failed to load company_agents:', queryError);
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
  }, [authReady, companyId, isVisitor]);

  useEffect(() => {
    if (!authReady) {
      setLoading(true);
      return;
    }

    if (companyId === undefined || companyId.length === 0) {
      setEntities([]);
      setLoading(false);
      return;
    }

    const supabase = getSupabaseClient();
    setLoading(true);
    void loadAgents();

    // Visitors load via least-privilege public RPC only (no direct subscriptions on Owner-only tables)
    if (isVisitor) {
      return;
    }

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
  }, [authReady, companyId, isVisitor, loadAgents]);

  return { entities, loading, error, refetch: loadAgents };
}

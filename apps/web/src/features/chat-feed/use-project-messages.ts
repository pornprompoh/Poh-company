import type { ProjectMessage } from '@poh-company/shared';
import { useEffect, useState } from 'react';
import { getSupabaseClient } from '@/core/supabase-client';

export interface UseProjectMessagesResult {
  readonly messages: readonly ProjectMessage[];
  readonly loading: boolean;
  readonly error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseMessageRow(row: unknown): ProjectMessage | null {
  if (!isRecord(row)) {
    return null;
  }

  const {
    id,
    project_id,
    sender_agent_id,
    receiver_agent_id,
    summary_text,
    step_status,
    created_at,
  } = row;

  if (
    typeof id !== 'string' ||
    typeof project_id !== 'string' ||
    typeof summary_text !== 'string' ||
    typeof step_status !== 'string' ||
    typeof created_at !== 'string'
  ) {
    return null;
  }

  return {
    id,
    project_id,
    sender_agent_id: typeof sender_agent_id === 'string' ? sender_agent_id : null,
    receiver_agent_id: typeof receiver_agent_id === 'string' ? receiver_agent_id : null,
    summary_text,
    step_status,
    created_at,
  };
}

export function useProjectMessages(projectId: string | null): UseProjectMessagesResult {
  const [messages, setMessages] = useState<ProjectMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (projectId === null || projectId.length === 0) {
      setMessages([]);
      setLoading(false);
      setError(null);
      return;
    }

    const supabase = getSupabaseClient();
    let active = true;

    const loadMessages = async (): Promise<void> => {
      const { data, error: queryError } = await supabase
        .from('project_messages')
        .select(
          'id, project_id, sender_agent_id, receiver_agent_id, summary_text, step_status, created_at',
        )
        .eq('project_id', projectId)
        .order('created_at', { ascending: true })
        .limit(100);

      if (!active) {
        return;
      }

      if (queryError) {
        setError(queryError.message);
        setLoading(false);
        return;
      }

      const parsed = (data ?? [])
        .map((row: unknown) => parseMessageRow(row))
        .filter((item): item is ProjectMessage => item !== null);

      setMessages(parsed);
      setError(null);
      setLoading(false);
    };

    setLoading(true);
    void loadMessages();

    const channel = supabase
      .channel(`chat-feed-messages-${projectId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'project_messages',
          filter: `project_id=eq.${projectId}`,
        },
        (payload) => {
          const inserted = parseMessageRow(payload.new);
          if (inserted === null) {
            return;
          }
          setMessages((prev) => {
            if (prev.some((item) => item.id === inserted.id)) {
              return prev;
            }
            return [...prev, inserted];
          });
        },
      )
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [projectId]);

  return { messages, loading, error };
}

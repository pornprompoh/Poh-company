import {
  STATE_REQUEST_EVENT,
  type AgentRealtimeBroadcastPayload,
  type ClientEventType,
  type StateRequestPayload,
} from '@poh-company/shared';
import { useEffect, useState } from 'react';
import { CLIENT_EVENTS, clientEventBus } from '@/core/event-bus';
import { getSupabaseClient } from '@/core/supabase-client';

function createRequesterId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `client-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export type RealtimeBridgeStatus = 'connecting' | 'connected' | 'disconnected';

export interface CompanyRealtimeBridgeState {
  readonly status: RealtimeBridgeStatus;
  readonly lastEvent: AgentRealtimeBroadcastPayload | null;
}

const VALID_EVENT_SET = new Set<string>(CLIENT_EVENTS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isClientEventType(value: unknown): value is ClientEventType {
  return typeof value === 'string' && VALID_EVENT_SET.has(value);
}

export function isValidAgentBroadcastPayload(
  value: unknown,
): value is AgentRealtimeBroadcastPayload {
  if (!isRecord(value)) {
    return false;
  }

  const { company_id, project_id, agent_id, event, timestamp, target_agent_id, message } = value;

  if (
    typeof company_id !== 'string' ||
    typeof project_id !== 'string' ||
    typeof agent_id !== 'string' ||
    !isClientEventType(event) ||
    typeof timestamp !== 'string'
  ) {
    return false;
  }

  if (target_agent_id !== undefined && typeof target_agent_id !== 'string') {
    return false;
  }

  if (message !== undefined && typeof message !== 'string') {
    return false;
  }

  return true;
}

function extractBroadcastPayload(rawMessage: unknown): AgentRealtimeBroadcastPayload | null {
  if (!isRecord(rawMessage)) {
    return null;
  }

  const candidate = isRecord(rawMessage.payload) ? rawMessage.payload : rawMessage;
  return isValidAgentBroadcastPayload(candidate) ? candidate : null;
}

export function useCompanyRealtimeBridge(
  companyId: string | undefined,
): CompanyRealtimeBridgeState {
  const [status, setStatus] = useState<RealtimeBridgeStatus>('disconnected');
  const [lastEvent, setLastEvent] = useState<AgentRealtimeBroadcastPayload | null>(null);

  useEffect(() => {
    if (companyId === undefined || companyId.length === 0) {
      setStatus('disconnected');
      setLastEvent(null);
      return;
    }

    const supabase = getSupabaseClient();
    const channelName = `company:${companyId}`;
    const requesterId = createRequesterId();
    let disposed = false;
    setStatus('connecting');

    // Matches apps/worker/src/engine/hybrid-context.ts (`company:${payload.company_id}` + event: payload.event)
    let channel = supabase.channel(channelName);

    for (const eventName of CLIENT_EVENTS) {
      channel = channel.on('broadcast', { event: eventName }, (rawMessage) => {
        const payload = extractBroadcastPayload(rawMessage);
        if (payload === null) {
          return;
        }
        setLastEvent(payload);
        clientEventBus.emit(payload.event, payload);
      });
    }

    channel.subscribe((subscribeStatus) => {
      if (disposed) {
        return;
      }
      if (subscribeStatus === 'SUBSCRIBED') {
        setStatus('connected');
        const requestPayload: StateRequestPayload = {
          company_id: companyId,
          requester_id: requesterId,
          timestamp: new Date().toISOString(),
        };
        void channel.send({
          type: 'broadcast',
          event: STATE_REQUEST_EVENT,
          payload: requestPayload,
        });
      } else if (
        subscribeStatus === 'CLOSED' ||
        subscribeStatus === 'CHANNEL_ERROR' ||
        subscribeStatus === 'TIMED_OUT'
      ) {
        setStatus('disconnected');
      }
    });

    return () => {
      disposed = true;
      setStatus('disconnected');
      void supabase.removeChannel(channel);
    };
  }, [companyId]);

  return { status, lastEvent };
}

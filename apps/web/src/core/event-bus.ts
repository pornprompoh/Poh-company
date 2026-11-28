import type { AgentRealtimeBroadcastPayload, ClientEventType } from '@poh-company/shared';

export const CLIENT_EVENTS: readonly ClientEventType[] = [
  'agent:idle',
  'agent:working',
  'agent:alert',
  'agent:handoff',
  'task:done',
] as const;

export type ClientEventHandler = (payload: AgentRealtimeBroadcastPayload) => void;
export type AnyClientEventHandler = (
  event: ClientEventType,
  payload: AgentRealtimeBroadcastPayload,
) => void;

export interface ClientEventBus {
  emit<K extends ClientEventType>(event: K, payload: AgentRealtimeBroadcastPayload): void;
  on<K extends ClientEventType>(event: K, handler: ClientEventHandler): () => void;
  onAny(handler: AnyClientEventHandler): () => void;
  clear(): void;
}

export function createClientEventBus(): ClientEventBus {
  const listeners = new Map<ClientEventType, Set<ClientEventHandler>>();
  const anyListeners = new Set<AnyClientEventHandler>();

  return {
    emit<K extends ClientEventType>(event: K, payload: AgentRealtimeBroadcastPayload): void {
      const eventSet = listeners.get(event);
      if (eventSet !== undefined) {
        for (const handler of eventSet) {
          handler(payload);
        }
      }

      for (const handler of anyListeners) {
        handler(event, payload);
      }
    },

    on<K extends ClientEventType>(event: K, handler: ClientEventHandler): () => void {
      let eventSet = listeners.get(event);
      if (eventSet === undefined) {
        eventSet = new Set<ClientEventHandler>();
        listeners.set(event, eventSet);
      }
      eventSet.add(handler);

      return () => {
        eventSet?.delete(handler);
        if (eventSet !== undefined && eventSet.size === 0) {
          listeners.delete(event);
        }
      };
    },

    onAny(handler: AnyClientEventHandler): () => void {
      anyListeners.add(handler);
      return () => {
        anyListeners.delete(handler);
      };
    },

    clear(): void {
      listeners.clear();
      anyListeners.clear();
    },
  };
}

export const clientEventBus: ClientEventBus = createClientEventBus();

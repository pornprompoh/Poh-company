import {
  STATE_REQUEST_EVENT,
  type AgentRealtimeBroadcastPayload,
  type StateRequestPayload,
} from '@poh-company/shared';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { SupabaseAdminClient } from '../core/supabase-admin.js';
import type { FileSandboxTool, WriteFileResult } from '../tools/file-sandbox.tool.js';

export const DEFAULT_RAW_LOG_FILE = 'worker-run.log';
export const MAX_SUMMARY_CHARS = 500;
export const DEFAULT_MAX_CHARS_PER_MARKDOWN = 8_000;
export const DEFAULT_STATE_REPLY_THROTTLE_MS = 300;
export const DEFAULT_MAX_SNAPSHOT_AGE_MS = 15 * 60 * 1_000;

export interface ActiveVisualSnapshot {
  readonly event: 'agent:working' | 'agent:alert';
  readonly payload: AgentRealtimeBroadcastPayload;
  readonly updatedAt: number;
}

export interface RawLogModelMetadata {
  readonly provider: string;
  readonly requestedModel: string;
  readonly actualModel: string;
  readonly usedFallback: boolean;
  readonly fallbackReason?: string;
  readonly durationMs: number;
}

export interface RawLogEntry {
  readonly timestamp?: string;
  readonly projectId: string;
  readonly nodeId?: string;
  readonly roleKey?: string;
  readonly event: string;
  readonly model?: RawLogModelMetadata;
  readonly rawPrompt?: string;
  readonly rawOutput?: string;
  readonly errorStack?: string;
  readonly note?: string;
}

export interface PostSummaryMessageInput {
  readonly projectId: string;
  readonly senderAgentId: string | null;
  readonly receiverAgentId: string | null;
  readonly summaryText: string;
  readonly stepStatus: string;
}

export interface HybridContextStore {
  insertProjectMessage(input: PostSummaryMessageInput): Promise<void>;
  broadcastEvent(channelName: string, payload: AgentRealtimeBroadcastPayload): Promise<void>;
  subscribeStateRequest?(
    channelName: string,
    onRequest: (payload: StateRequestPayload) => void,
  ): Promise<void>;
  close?(): Promise<void>;
}

export interface HybridContextOptions {
  readonly supabase?: SupabaseAdminClient;
  readonly store?: HybridContextStore;
  readonly maxSummaryChars?: number;
  readonly stateReplyThrottleMs?: number;
  readonly maxSnapshotAgeMs?: number;
  readonly now?: () => number;
}

export interface SupabaseHybridContextStoreOptions {
  readonly onStateRequest?: (channelName: string, payload: StateRequestPayload) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseStateRequestPayload(rawMessage: unknown): StateRequestPayload | null {
  if (!isRecord(rawMessage)) {
    return null;
  }

  const candidate = isRecord(rawMessage.payload) ? rawMessage.payload : rawMessage;
  const { company_id, requester_id, timestamp } = candidate;

  if (
    typeof company_id !== 'string' ||
    company_id.length === 0 ||
    typeof requester_id !== 'string' ||
    requester_id.length === 0 ||
    typeof timestamp !== 'string'
  ) {
    return null;
  }

  return { company_id, requester_id, timestamp };
}

export function sanitizeSummaryText(rawText: string, maxChars = MAX_SUMMARY_CHARS): string {
  const withoutCodeFences = rawText.replace(/```[\s\S]*?```/g, '[code omitted]');
  const collapsed = withoutCodeFences.replace(/\s+/g, ' ').trim();

  if (collapsed.length === 0) {
    return 'Step completed.';
  }

  if (collapsed.length <= maxChars) {
    return collapsed;
  }

  return `${collapsed.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

const BROADCAST_SUBSCRIBE_TIMEOUT_MS = 2_500;

export function createSupabaseHybridContextStore(
  supabase: SupabaseAdminClient,
  options?: SupabaseHybridContextStoreOptions,
): HybridContextStore {
  const channels = new Map<string, RealtimeChannel>();
  const channelReadyPromises = new Map<string, Promise<void>>();

  const getOrCreateReadyChannel = async (channelName: string): Promise<RealtimeChannel> => {
    const existing = channels.get(channelName);
    if (existing !== undefined) {
      const ready = channelReadyPromises.get(channelName);
      if (ready !== undefined) {
        await ready;
      }
      return existing;
    }

    const channel = supabase.channel(channelName);
    if (options?.onStateRequest !== undefined) {
      channel.on('broadcast', { event: STATE_REQUEST_EVENT }, (rawMessage) => {
        const parsed = parseStateRequestPayload(rawMessage);
        if (parsed !== null) {
          options.onStateRequest?.(channelName, parsed);
        }
      });
    }

    const readyPromise = new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };

      const timer = setTimeout(finish, BROADCAST_SUBSCRIBE_TIMEOUT_MS);
      timer.unref();

      channel.subscribe((status) => {
        if (
          status === 'SUBSCRIBED' ||
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT' ||
          status === 'CLOSED'
        ) {
          finish();
        }
      });
    });

    channels.set(channelName, channel);
    channelReadyPromises.set(channelName, readyPromise);
    await readyPromise;
    return channel;
  };

  return {
    async insertProjectMessage(input: PostSummaryMessageInput): Promise<void> {
      const { error } = await supabase.from('project_messages').insert({
        project_id: input.projectId,
        sender_agent_id: input.senderAgentId,
        receiver_agent_id: input.receiverAgentId,
        summary_text: input.summaryText,
        step_status: input.stepStatus,
      });

      if (error) {
        throw new Error(`Failed to insert project_messages summary: ${error.message}`);
      }
    },

    async broadcastEvent(
      channelName: string,
      payload: AgentRealtimeBroadcastPayload,
    ): Promise<void> {
      const channel = await getOrCreateReadyChannel(channelName);
      const result = await channel.send({
        type: 'broadcast',
        event: payload.event,
        payload,
      });

      if (result !== 'ok') {
        console.warn(
          `[hybrid-context] Realtime broadcast "${payload.event}" on "${channelName}" returned "${result}".`,
        );
      }
    },

    async close(): Promise<void> {
      const allChannels = Array.from(channels.values());
      channels.clear();
      channelReadyPromises.clear();
      await Promise.allSettled(allChannels.map((ch) => supabase.removeChannel(ch)));
    },
  };
}

export class HybridContextService {
  private readonly store: HybridContextStore;
  private readonly maxSummaryChars: number;
  private readonly stateReplyThrottleMs: number;
  private readonly maxSnapshotAgeMs: number;
  private readonly now: () => number;
  private readonly activeSnapshotByCompany = new Map<string, ActiveVisualSnapshot>();
  private readonly lastStateReplyAtByCompany = new Map<string, number>();
  private readonly subscribedStateChannels = new Set<string>();

  public constructor(options: HybridContextOptions) {
    this.maxSummaryChars = options.maxSummaryChars ?? MAX_SUMMARY_CHARS;
    this.stateReplyThrottleMs = options.stateReplyThrottleMs ?? DEFAULT_STATE_REPLY_THROTTLE_MS;
    this.maxSnapshotAgeMs = options.maxSnapshotAgeMs ?? DEFAULT_MAX_SNAPSHOT_AGE_MS;
    this.now = options.now ?? (() => Date.now());

    if (options.store !== undefined) {
      this.store = options.store;
    } else if (options.supabase !== undefined) {
      this.store = createSupabaseHybridContextStore(options.supabase, {
        onStateRequest: (_channelName, payload) => {
          void this.handleStateRequest(payload).catch((error: unknown) => {
            const reason = error instanceof Error ? error.message : String(error);
            console.warn(
              `[hybrid-context] Failed to reply to state:request for "${payload.company_id}": ${reason}`,
            );
          });
        },
      });
    } else {
      throw new Error('HybridContextService requires either "store" or "supabase".');
    }
  }

  public async readRelevantMarkdown(
    sandbox: FileSandboxTool,
    fileNames: readonly string[],
    maxCharsPerFile = DEFAULT_MAX_CHARS_PER_MARKDOWN,
  ): Promise<Record<string, string>> {
    const contextMap: Record<string, string> = {};

    for (const fileName of fileNames) {
      if (!fileName.trim().toLowerCase().endsWith('.md')) {
        continue;
      }

      const fileExists = await sandbox.exists(fileName);
      if (!fileExists) {
        continue;
      }

      const content = await sandbox.readFile(fileName);
      if (content.length <= maxCharsPerFile) {
        contextMap[fileName] = content;
      } else {
        const marker = '\n...[older middle truncated]...\n';
        const available = Math.max(0, maxCharsPerFile - marker.length);
        const headChars = Math.ceil(available * 0.55);
        const tailChars = Math.max(0, available - headChars);
        contextMap[fileName] =
          tailChars > 0
            ? `${content.slice(0, headChars).trimEnd()}${marker}${content.slice(-tailChars).trimStart()}`
            : `${content.slice(0, maxCharsPerFile)}\n...[truncated]`;
      }
    }

    return contextMap;
  }

  public async writeContextMarkdown(
    sandbox: FileSandboxTool,
    fileName: string,
    content: string,
  ): Promise<WriteFileResult> {
    return sandbox.writeMarkdown(fileName, content);
  }

  public async writeRawLog(sandbox: FileSandboxTool, entry: RawLogEntry): Promise<string> {
    const record: RawLogEntry = {
      timestamp: entry.timestamp ?? new Date().toISOString(),
      ...entry,
    };
    return sandbox.appendLog(DEFAULT_RAW_LOG_FILE, JSON.stringify(record));
  }

  public async postSummaryMessage(input: PostSummaryMessageInput): Promise<string> {
    const cleanSummary = sanitizeSummaryText(input.summaryText, this.maxSummaryChars);
    await this.store.insertProjectMessage({
      ...input,
      summaryText: cleanSummary,
    });
    return cleanSummary;
  }

  public async broadcastAgentEvent(payload: AgentRealtimeBroadcastPayload): Promise<void> {
    const channelName = `company:${payload.company_id}`;

    if (payload.event === 'agent:working' || payload.event === 'agent:alert') {
      this.activeSnapshotByCompany.set(payload.company_id, {
        event: payload.event,
        payload: { ...payload },
        updatedAt: this.now(),
      });
      await this.ensureCustomStoreStateRequestListener(channelName);
    } else if (payload.event === 'task:done' || payload.event === 'agent:idle') {
      this.clearActiveSnapshot(payload.company_id, payload.project_id);
    }

    await this.store.broadcastEvent(channelName, payload);
  }

  public getActiveSnapshot(companyId: string): ActiveVisualSnapshot | null {
    const snapshot = this.activeSnapshotByCompany.get(companyId);
    if (snapshot === undefined) {
      return null;
    }

    if (this.now() - snapshot.updatedAt > this.maxSnapshotAgeMs) {
      this.activeSnapshotByCompany.delete(companyId);
      this.lastStateReplyAtByCompany.delete(companyId);
      return null;
    }

    return snapshot;
  }

  public clearActiveSnapshot(companyId: string, projectId?: string): void {
    const existing = this.activeSnapshotByCompany.get(companyId);
    if (existing === undefined) {
      return;
    }

    if (projectId !== undefined && existing.payload.project_id !== projectId) {
      return;
    }

    this.activeSnapshotByCompany.delete(companyId);
    this.lastStateReplyAtByCompany.delete(companyId);
  }

  public clearActiveSnapshotByProject(projectId: string): void {
    for (const [companyId, snapshot] of Array.from(this.activeSnapshotByCompany.entries())) {
      if (snapshot.payload.project_id === projectId) {
        this.activeSnapshotByCompany.delete(companyId);
        this.lastStateReplyAtByCompany.delete(companyId);
      }
    }
  }

  public async handleStateRequest(request: StateRequestPayload): Promise<boolean> {
    const snapshot = this.getActiveSnapshot(request.company_id);
    if (snapshot === null) {
      return false;
    }

    const currentMs = this.now();
    const lastReplyAt = this.lastStateReplyAtByCompany.get(request.company_id);
    if (lastReplyAt !== undefined && currentMs - lastReplyAt < this.stateReplyThrottleMs) {
      return false;
    }

    this.lastStateReplyAtByCompany.set(request.company_id, currentMs);
    const channelName = `company:${request.company_id}`;
    const replayedPayload: AgentRealtimeBroadcastPayload = {
      ...snapshot.payload,
      timestamp: new Date(currentMs).toISOString(),
    };
    await this.store.broadcastEvent(channelName, replayedPayload);
    return true;
  }

  public async close(): Promise<void> {
    this.activeSnapshotByCompany.clear();
    this.lastStateReplyAtByCompany.clear();
    this.subscribedStateChannels.clear();
    if (this.store.close !== undefined) {
      await this.store.close();
    }
  }

  private async ensureCustomStoreStateRequestListener(channelName: string): Promise<void> {
    if (
      this.store.subscribeStateRequest === undefined ||
      this.subscribedStateChannels.has(channelName)
    ) {
      return;
    }

    this.subscribedStateChannels.add(channelName);
    await this.store.subscribeStateRequest(channelName, (request) => {
      void this.handleStateRequest(request).catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(
          `[hybrid-context] Failed to reply to state:request for "${request.company_id}": ${reason}`,
        );
      });
    });
  }
}

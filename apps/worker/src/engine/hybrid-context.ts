import type { AgentRealtimeBroadcastPayload } from '@poh-company/shared';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { SupabaseAdminClient } from '../core/supabase-admin.js';
import type { FileSandboxTool, WriteFileResult } from '../tools/file-sandbox.tool.js';

export const DEFAULT_RAW_LOG_FILE = 'worker-run.log';
export const MAX_SUMMARY_CHARS = 500;
export const DEFAULT_MAX_CHARS_PER_MARKDOWN = 8_000;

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
  close?(): Promise<void>;
}

export interface HybridContextOptions {
  readonly supabase?: SupabaseAdminClient;
  readonly store?: HybridContextStore;
  readonly maxSummaryChars?: number;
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

  public constructor(options: HybridContextOptions) {
    this.maxSummaryChars = options.maxSummaryChars ?? MAX_SUMMARY_CHARS;

    if (options.store !== undefined) {
      this.store = options.store;
    } else if (options.supabase !== undefined) {
      this.store = createSupabaseHybridContextStore(options.supabase);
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
      contextMap[fileName] =
        content.length > maxCharsPerFile
          ? `${content.slice(0, maxCharsPerFile)}\n...[truncated]`
          : content;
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
    await this.store.broadcastEvent(channelName, payload);
  }

  public async close(): Promise<void> {
    if (this.store.close !== undefined) {
      await this.store.close();
    }
  }
}

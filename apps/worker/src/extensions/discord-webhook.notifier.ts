import type {
  NotificationProvider,
  WorkerNotificationEvent,
} from './notifier.interface.js';

const DEFAULT_TIMEOUT_MS = 5_000;

export interface DiscordWebhookNotifierOptions {
  readonly webhookUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

interface DiscordEmbedField {
  readonly name: string;
  readonly value: string;
  readonly inline?: boolean;
}

interface DiscordWebhookPayload {
  readonly username: string;
  readonly embeds: readonly [
    {
      readonly title: string;
      readonly description: string;
      readonly color: number;
      readonly fields: readonly DiscordEmbedField[];
      readonly timestamp: string;
    },
  ];
}

function getEmbedAppearance(event: WorkerNotificationEvent): {
  readonly title: string;
  readonly color: number;
} {
  if (event.type === 'task:done') {
    return {
      title: `Completed: ${event.projectTitle}`,
      color: 0x22c55e,
    };
  }
  if (event.type === 'agent:alert') {
    return {
      title: `Paused (Alert): ${event.projectTitle}`,
      color: 0xf59e0b,
    };
  }
  return {
    title: `Failed: ${event.projectTitle}`,
    color: 0xef4444,
  };
}

function buildDiscordPayload(event: WorkerNotificationEvent): DiscordWebhookPayload {
  const appearance = getEmbedAppearance(event);
  const fields: DiscordEmbedField[] = [
    { name: 'Company', value: `${event.companyName} (\`${event.companySlug}\`)`, inline: true },
    { name: 'Status', value: `\`${event.status}\``, inline: true },
  ];

  if (typeof event.branchName === 'string' && event.branchName.trim().length > 0) {
    fields.push({ name: 'Branch', value: `\`${event.branchName.trim()}\``, inline: true });
  }

  if (typeof event.prUrl === 'string' && event.prUrl.trim().length > 0) {
    fields.push({ name: 'Pull Request', value: event.prUrl.trim(), inline: false });
  }

  return {
    username: 'Poh-company Worker',
    embeds: [
      {
        title: appearance.title.slice(0, 250),
        description: event.summary.slice(0, 1_500),
        color: appearance.color,
        fields,
        timestamp: event.timestamp,
      },
    ],
  };
}

/**
 * Optional Discord Webhook notifier.
 * Acts as a safe no-op when DISCORD_WEBHOOK_URL is omitted and never throws or leaks the webhook URL.
 */
export class DiscordWebhookNotifier implements NotificationProvider {
  public readonly name = 'discord-webhook';

  private readonly webhookUrl?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  public constructor(options: DiscordWebhookNotifierOptions = {}) {
    const trimmed = options.webhookUrl?.trim();
    this.webhookUrl = trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  public isEnabled(): boolean {
    return this.webhookUrl !== undefined;
  }

  public async notify(event: WorkerNotificationEvent): Promise<void> {
    if (this.webhookUrl === undefined) {
      return;
    }

    const payload = buildDiscordPayload(event);

    try {
      const response = await this.fetchFn(this.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        console.warn(
          `[discord-notifier] Webhook delivery returned HTTP ${response.status} for event "${event.type}".`,
        );
      }
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.name : 'UnknownError';
      console.warn(
        `[discord-notifier] Non-fatal webhook delivery error (${reason}) for event "${event.type}".`,
      );
    }
  }
}

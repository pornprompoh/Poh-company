export type WorkerNotificationEventType = 'task:done' | 'agent:alert' | 'project:failed';

export interface WorkerNotificationEvent {
  readonly type: WorkerNotificationEventType;
  readonly companyName: string;
  readonly companySlug: string;
  readonly projectId: string;
  readonly projectTitle: string;
  readonly projectSlug: string;
  readonly status: 'done' | 'paused' | 'failed';
  readonly summary: string;
  readonly branchName?: string | null;
  readonly prUrl?: string | null;
  readonly timestamp: string;
}

export interface NotificationProvider {
  readonly name: string;
  notify(event: WorkerNotificationEvent): Promise<void>;
}

export class NoopNotificationProvider implements NotificationProvider {
  public readonly name = 'noop';

  public async notify(_event: WorkerNotificationEvent): Promise<void> {
    // Intentionally no-op when no external notification provider is configured.
  }
}

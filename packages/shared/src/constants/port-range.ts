export const WORKER_PORT_RANGE = {
  min: 4100,
  max: 4199,
} as const;

export type WorkerPortRange = typeof WORKER_PORT_RANGE;

export const LOOP_GUARDRAILS = {
  minRetries: 3,
  defaultMaxRetries: 3,
  maxRetriesCeiling: 5,
} as const;

export type LoopGuardrails = typeof LOOP_GUARDRAILS;

export const SCREENSHOT_POLICY = {
  viewports: [1440, 390],
  minCapPerProject: 4,
  maxCapPerProject: 6,
  retentionDays: 7,
  format: 'webp',
} as const;

export type ScreenshotPolicy = typeof SCREENSHOT_POLICY;

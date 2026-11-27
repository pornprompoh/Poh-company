import { loadEnv } from './config/env-loader.js';
import { ensureWorkspaceRoot } from './config/workspace-path.js';
import { HeartbeatService } from './core/heartbeat.service.js';
import { OllamaDetector } from './core/ollama-detector.js';
import { createSupabaseAdmin } from './core/supabase-admin.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const workspaceRoot = await ensureWorkspaceRoot(env.workspaceRoot);

  console.info('[worker] Starting Poh-company Headless Worker...');
  console.info(`[worker] ID: ${env.workerId} | Name: ${env.workerName}`);
  console.info(`[worker] Workspace root: ${workspaceRoot}`);
  console.info(
    `[worker] Heartbeat interval: ${env.heartbeatIntervalMs}ms | Ollama: ${env.ollamaBaseUrl}`,
  );

  const supabase = createSupabaseAdmin(
    env.supabaseUrl,
    env.supabaseServiceRoleKey,
  );
  const ollamaDetector = new OllamaDetector({
    baseUrl: env.ollamaBaseUrl,
  });
  const heartbeat = new HeartbeatService({
    supabase,
    ollamaDetector,
    workerId: env.workerId,
    workerName: env.workerName,
    intervalMs: env.heartbeatIntervalMs,
  });

  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    console.info(`[worker] Received ${signal}. Marking worker offline and shutting down...`);
    void heartbeat
      .stop()
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`[worker] Error during shutdown: ${reason}`);
      })
      .finally(() => {
        process.exit(0);
      });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await heartbeat.start();
  console.info('[worker] Headless Worker is online. Press Ctrl+C to stop.');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[worker] Startup failed: ${message}`);
  process.exit(1);
});

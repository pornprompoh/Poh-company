import { loadEnv } from './config/env-loader.js';
import { ensureWorkspaceRoot } from './config/workspace-path.js';
import { HeartbeatService } from './core/heartbeat.service.js';
import { OllamaDetector } from './core/ollama-detector.js';
import { createSupabaseAdmin } from './core/supabase-admin.js';
import { CrashRecoveryService } from './engine/crash-recovery.js';
import { HybridContextService } from './engine/hybrid-context.js';
import { Orchestrator } from './engine/orchestrator.js';
import { PauseController } from './engine/pause-controller.js';
import { ModelRouter } from './llm/model-router.js';
import { OllamaClient } from './llm/ollama-client.js';
import { RateLimiter } from './llm/rate-limiter.js';
import { ProcessManagerTool } from './tools/process-manager.tool.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const workspaceRoot = await ensureWorkspaceRoot(env.workspaceRoot);

  console.info('[worker] Starting Poh-company Headless Worker...');
  console.info(`[worker] ID: ${env.workerId} | Name: ${env.workerName}`);
  console.info(`[worker] Workspace root: ${workspaceRoot}`);
  console.info(
    `[worker] Heartbeat interval: ${env.heartbeatIntervalMs}ms | Ollama: ${env.ollamaBaseUrl}`,
  );

  const supabase = createSupabaseAdmin(env.supabaseUrl, env.supabaseServiceRoleKey);
  const ollamaDetector = new OllamaDetector({ baseUrl: env.ollamaBaseUrl });
  const processManager = new ProcessManagerTool();
  const rateLimiter = new RateLimiter();
  const ollamaClient = new OllamaClient({
    baseUrl: env.ollamaBaseUrl,
    listLocalModels: () => ollamaDetector.detectModels(),
    defaultTimeoutMs: env.llmRequestTimeoutMs,
  });
  const modelRouter = new ModelRouter({
    rateLimiter,
    ollamaClient,
    ...(env.geminiApiKey !== undefined ? { geminiApiKey: env.geminiApiKey } : {}),
    ...(env.groqApiKey !== undefined ? { groqApiKey: env.groqApiKey } : {}),
    modelOverrides: env.llmModels,
    defaultTimeoutMs: env.llmRequestTimeoutMs,
  });
  const hybridContext = new HybridContextService({ supabase });

  // 1. Run Crash Recovery BEFORE starting Orchestrator so stale 'running' jobs become 'paused'
  const crashRecovery = new CrashRecoveryService({
    workerId: env.workerId,
    supabase,
  });
  await crashRecovery.recoverStaleRunningProjects();

  // 2. Wire Heartbeat, PauseController and Orchestrator
  const heartbeat = new HeartbeatService({
    supabase,
    ollamaDetector,
    workerId: env.workerId,
    workerName: env.workerName,
    intervalMs: env.heartbeatIntervalMs,
  });

  let orchestratorRef: Orchestrator | null = null;

  const pauseController = new PauseController({
    workerId: env.workerId,
    processManager,
    supabase,
    onResumeRequested: () => {
      orchestratorRef?.triggerPoll();
    },
  });

  const orchestrator = new Orchestrator({
    workerId: env.workerId,
    workspaceRoot,
    hybridContext,
    pauseController,
    modelRouter,
    processManager,
    supabase,
  });
  orchestratorRef = orchestrator;

  let shuttingDown = false;

  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    console.info(`[worker] Received ${signal}. Stopping orchestrator and shutting down...`);
    void (async () => {
      try {
        await orchestrator.stop();
        await pauseController.stop();
        await processManager.killAll();
        await hybridContext.close();
        await heartbeat.stop();
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : String(error);
        console.error(`[worker] Error during shutdown: ${reason}`);
      } finally {
        process.exit(0);
      }
    })();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await heartbeat.start();
  await pauseController.start();
  await orchestrator.start();

  console.info('[worker] Headless Worker & Core Orchestrator are online. Press Ctrl+C to stop.');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[worker] Startup failed: ${message}`);
  process.exit(1);
});

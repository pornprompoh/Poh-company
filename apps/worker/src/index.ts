import { ArchitectAgent } from './agents/architect.agent.js';
import { BackendDevAgent } from './agents/backend-dev.agent.js';
import { CeoManagerAgent } from './agents/ceo-manager.agent.js';
import { DevOpsReleaseAgent } from './agents/devops-release.agent.js';
import { FrontendDevAgent } from './agents/frontend-dev.agent.js';
import { PmBaAgent } from './agents/pm-ba.agent.js';
import { QaEngineerAgent } from './agents/qa-engineer.agent.js';
import { UiDesignerAgent } from './agents/ui-designer.agent.js';
import { VisualReviewerAgent } from './agents/visual-reviewer.agent.js';
import { loadEnv } from './config/env-loader.js';
import { ensureWorkspaceRoot } from './config/workspace-path.js';
import { HeartbeatService } from './core/heartbeat.service.js';
import { OllamaDetector } from './core/ollama-detector.js';
import { createSupabaseAdmin } from './core/supabase-admin.js';
import { CrashRecoveryService } from './engine/crash-recovery.js';
import { HybridContextService } from './engine/hybrid-context.js';
import { Orchestrator } from './engine/orchestrator.js';
import { PauseController } from './engine/pause-controller.js';
import { DiscordWebhookNotifier } from './extensions/discord-webhook.notifier.js';
import { NoopPreviewTunnelProvider } from './extensions/preview-tunnel.interface.js';
import { ModelRouter } from './llm/model-router.js';
import { OllamaClient } from './llm/ollama-client.js';
import { RateLimiter } from './llm/rate-limiter.js';
import { GitManagerTool } from './tools/git-manager.tool.js';
import { GithubPrTool } from './tools/github-pr.tool.js';
import { PlaywrightQaTool } from './tools/playwright-qa.tool.js';
import { ProcessManagerTool } from './tools/process-manager.tool.js';
import { StorageCleanerTool } from './tools/storage-cleaner.tool.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const workspaceRoot = await ensureWorkspaceRoot(env.workspaceRoot);

  console.info('[worker] Starting Poh-company Headless Worker...');
  console.info(`[worker] ID: ${env.workerId} | Name: ${env.workerName}`);
  console.info(`[worker] Workspace root: ${workspaceRoot} (layout: ${env.workspaceLayout})`);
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
    tieringMode: env.modelTieringMode,
  });
  const hybridContext = new HybridContextService({ supabase });
  const playwrightQaTool = new PlaywrightQaTool();
  const storageCleanerTool = new StorageCleanerTool({ supabase });
  const gitManagerTool = new GitManagerTool({
    baseBranch: env.github.baseBranch,
    authorName: env.github.authorName,
    authorEmail: env.github.authorEmail,
  });
  const githubPrTool = new GithubPrTool({
    ...(env.github.token !== undefined ? { token: env.github.token } : {}),
  });
  const notifier = new DiscordWebhookNotifier({
    ...(env.discordWebhookUrl !== undefined ? { webhookUrl: env.discordWebhookUrl } : {}),
  });
  const previewTunnel = new NoopPreviewTunnelProvider();

  if (notifier.isEnabled()) {
    console.info('[worker] Discord webhook notifications: enabled');
  }
  console.info(
    `[worker] Max concurrency: ${env.maxConcurrency} | Preview tunnel: ${previewTunnel.name}${env.cloudflareTunnelEnabled ? ' (configured)' : ''}`,
  );

  // Non-blocking startup cleanup for screenshots older than 7 days
  void storageCleanerTool
    .purgeExpiredScreenshots()
    .then((res) => {
      if (res.deletedCount > 0) {
        console.info(`[storage-cleaner] Purged ${res.deletedCount} expired screenshot(s) on startup.`);
      }
    })
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[storage-cleaner] Startup expiry cleanup warning: ${reason}`);
    });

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
    onPauseRequested: (projectId) => {
      hybridContext.clearActiveSnapshotByProject(projectId);
    },
    onResumeRequested: () => {
      orchestratorRef?.triggerPoll();
    },
  });

  const orchestrator = new Orchestrator({
    workerId: env.workerId,
    workspaceRoot,
    workspaceLayout: env.workspaceLayout,
    hybridContext,
    pauseController,
    modelRouter,
    processManager,
    playwrightQaTool,
    storageCleanerTool,
    gitManagerTool,
    githubPrTool,
    notifier,
    previewTunnel,
    maxConcurrency: env.maxConcurrency,
    datasetCollectionEnabled: env.datasetCollectionEnabled,
    supabase,
  });

  // Register ALL 9 production agents (Full Software House Pipeline — M3 Complete)
  orchestrator.registerAgentHandler('ceo_manager', new CeoManagerAgent());
  orchestrator.registerAgentHandler('pm_ba', new PmBaAgent());
  orchestrator.registerAgentHandler('architect', new ArchitectAgent());
  orchestrator.registerAgentHandler('ui_designer', new UiDesignerAgent());
  orchestrator.registerAgentHandler('frontend_dev', new FrontendDevAgent());
  orchestrator.registerAgentHandler('backend_dev', new BackendDevAgent());
  orchestrator.registerAgentHandler('qa_engineer', new QaEngineerAgent());
  orchestrator.registerAgentHandler('visual_reviewer', new VisualReviewerAgent());
  orchestrator.registerAgentHandler(
    'devops_release',
    new DevOpsReleaseAgent({ githubConfig: env.github }),
  );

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
        await previewTunnel.closeAll();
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

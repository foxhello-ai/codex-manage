import cookie from "@fastify/cookie";
import compress from "@fastify/compress";
import websocket from "@fastify/websocket";
import Fastify from "fastify";
import { loadConfig } from "./config";
import { registerAuthHook } from "./auth/hooks";
import { registerAuthRoutes } from "./routes/auth";
import { registerConfigRoutes } from "./routes/config";
import { registerModelRoutes } from "./routes/models";
import { registerModelProviderRoutes } from "./routes/modelProviders";
import { registerResponseParserRoutes } from "./routes/responseParsers";
import { registerRuntimeRoutes } from "./routes/runtime";
import { registerSessionRoutes } from "./routes/sessions";
import { registerHostRoutes } from "./routes/hosts";
import { registerCollaborationRoutes } from "./routes/collaboration";
import { CodexConfigWatcher, type CodexConfigChange } from "./services/CodexConfigWatcher";
import { registerStaticClient } from "./staticClient";
import { CollaborationStore } from "./services/CollaborationStore";
import { dirname } from "node:path";
import { DesktopQuestionService } from "./services/DesktopQuestionService";
import { readFileSync } from "node:fs";
import { registerActivityRoutes } from "./routes/activity";
import { ActivityCenter } from "./services/ActivityCenter";
import { PushDelivery } from "./services/PushDelivery";
import { registerSecureAccess } from "./secureAccess";
import { HostRuntimeRegistry } from "./services/HostRuntimeRegistry";
import { ResponseParserStore } from "./services/ResponseParserStore";

const config = loadConfig();

const access = config.secureAccess;
const app = Fastify({
  ...(access?.cert && access.key ? { https: { cert: readFileSync(access.cert), key: readFileSync(access.key) } } : {}),
  logger: true,
  bodyLimit: 30 * 1024 * 1024
});
if (access) registerSecureAccess(app, access.origin, !access.cert);
const desktopQuestions = new DesktopQuestionService(process.env.CODEX_HOME ?? dirname(config.sessionsDir), `${config.metadataFile}.desktop-questions.json`);
app.addHook("onClose", async () => desktopQuestions.dispose());
const hostRegistry = new HostRuntimeRegistry(config, desktopQuestions);
const responseParserStore = new ResponseParserStore(`${config.metadataFile}.response-parsers.json`);
const push = process.env.CODEX_WEB_PUSH_SUBJECT
  ? new PushDelivery(`${config.metadataFile}.push.json`, process.env.CODEX_WEB_PUSH_SUBJECT) : undefined;
const center = new ActivityCenter(hostRegistry, notice => {
  void push?.deliver(notice).catch(() => app.log.warn("Push delivery unavailable"));
});
const defaultContext = hostRegistry.getDefault();
const runtime = defaultContext.runtime;
const collaborationStore = new CollaborationStore(
  config.collaborationFile ?? ".codex-manage/collaboration.json",
  { displayName: config.ownerName, localEmail: config.ownerEmail }
);
const taskStore = defaultContext.taskStore;
const modelCatalog = defaultContext.modelCatalog;
let runtimeReloadRetryAttempt = 0;
let runtimeReloadRetryTimer: ReturnType<typeof setTimeout> | null = null;
const codexConfigWatcher = new CodexConfigWatcher({
  onChange: (change) => handleCodexConfigChange(change)
});
const jsonlSessionParser = defaultContext.jsonlSessionParser;
const { sessionService, sessionModelService } = defaultContext;

await app.register(cookie, {
  secret: config.sessionSecret
});
await app.register(websocket);
await app.register(compress, { threshold: 1024, encodings: ["gzip", "deflate"] });

registerAuthHook(app, collaborationStore);
registerAuthRoutes(app, config, collaborationStore);
registerCollaborationRoutes(app, collaborationStore);
registerConfigRoutes(app, config, () => runtime.getSnapshot(), hostRegistry, push?.publicKey);
registerActivityRoutes(app, center, push);
registerModelRoutes(app, modelCatalog);
registerModelProviderRoutes(app, hostRegistry, collaborationStore);
registerResponseParserRoutes(app, responseParserStore, collaborationStore);
registerRuntimeRoutes(app, runtime, modelCatalog);
registerSessionRoutes(app, sessionService, jsonlSessionParser, runtime.runtimeManager, sessionModelService, collaborationStore, taskStore, desktopQuestions);
registerHostRoutes(app, hostRegistry, collaborationStore);

if (process.env.NODE_ENV === "production") {
  await registerStaticClient(app, config.clientDir);
}

app.addHook("onClose", async () => {
  codexConfigWatcher.stop();
  if (runtimeReloadRetryTimer) clearTimeout(runtimeReloadRetryTimer);
  center.dispose();
  await hostRegistry.stopAll();
});

try {
  await hostRegistry.startAll();
  codexConfigWatcher.start();

  await app.listen({
    host: config.host,
    port: config.port
  });
  void modelCatalog.list().catch((error) => {
    app.log.warn({ err: error }, "Failed to prewarm model catalog");
  });
} catch (error) {
  app.log.error(error);
  codexConfigWatcher.stop();
  if (runtimeReloadRetryTimer) clearTimeout(runtimeReloadRetryTimer);
  center.dispose();
  await hostRegistry.stopAll();
  await app.close().catch(() => undefined);
  process.exit(1);
}

function handleCodexConfigChange(change: CodexConfigChange): void {
  runtimeReloadRetryAttempt = 0;
  const reason = `codex_config_changed:${change.signature.slice(0, 12)}`;
  app.log.info({ directory: change.directory, changedAt: change.changedAt }, "Codex config changed, scheduling app-server reload");
  scheduleRuntimeReload(reason, 1500);
}

function scheduleRuntimeReload(reason: string, delayMs: number): void {
  if (runtimeReloadRetryTimer) clearTimeout(runtimeReloadRetryTimer);
  runtimeReloadRetryTimer = setTimeout(() => {
    runtimeReloadRetryTimer = null;
    void reloadRuntimeAfterCodexConfigChange(reason);
  }, delayMs);
  runtimeReloadRetryTimer.unref?.();
}

async function reloadRuntimeAfterCodexConfigChange(reason: string): Promise<void> {
  try {
    const result = await runtime.reloadAppServer({ trigger: "config_watcher", reason });
    modelCatalog.invalidate();
    runtimeReloadRetryAttempt = 0;
    app.log.info({ generation: result.generation, reloadedAt: result.reloadedAt }, "Codex app-server reloaded after config change");
  } catch (error) {
    runtimeReloadRetryAttempt += 1;
    const blocked = error instanceof Error && error.name === "ModelDomainError" && "code" in error
      ? (error as { code?: string }).code === "RUNTIME_RELOAD_BLOCKED"
      : false;
    app.log.warn(
      { err: error, attempt: runtimeReloadRetryAttempt, blocked },
      blocked ? "Codex app-server reload blocked, retrying" : "Codex app-server reload failed, retrying"
    );
    scheduleRuntimeReload(reason, runtimeReloadRetryDelayMs(runtimeReloadRetryAttempt, blocked));
  }
}

function runtimeReloadRetryDelayMs(attempt: number, blocked: boolean): number {
  if (blocked) return Math.min(60_000, 5_000 * Math.max(1, attempt));
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, attempt - 1));
}

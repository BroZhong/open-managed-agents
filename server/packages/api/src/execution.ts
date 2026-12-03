import { SessionRouter } from "@oma-server/session-router";
import { DefaultSandboxManager, DefaultTurnSandboxes, E2BSandboxClient, SandboxSweeper, type SandboxManager, type WorkspaceMountSpec } from "@oma-server/sandbox";
import type { Adapter } from "@open-managed-agents/adapter-core";
import { PgAdvisoryLeadership, PgSessionCleanupStore, pgConfigFromEnv, type PgStores, type Pool, type ArtifactStore, type SkillBundleStore, type OSSArtifactStore } from "@oma-server/store";
import type { EventStreamHub } from "@oma-server/event-log";
import type { SessionSignals, TurnStreamStore } from "@oma-server/redis";
import { runtimeAdapters } from "./lib/runtime-adapters.js";
import { workspaceConfigFromEnv } from "./lib/workspace-config.js";
import { sandboxBaseEnvFromKubernetes } from "./lib/sandbox-base-secret.js";
import { sandboxLifecycle } from "./lib/sandbox-lifecycle.js";
import { sandboxSignals } from "./lib/sandbox-signals.js";
import { LoopScheduler } from "./lib/loop-scheduler.js";
import { RunnerDispatch } from "./lib/runner-dispatch.js";
import { runnerCapacityFromEnv, runnerClaimOwnerId, runnerPodName } from "./lib/runner-capacity.js";
import { MockAdapter } from "@open-managed-agents/adapter-mock";
import { PiAgentAdapter } from "@open-managed-agents/adapter-pi-agent";
import { ModelProviderService } from "./lib/model-providers.js";
import { SandboxEnvironmentResolver } from "./lib/environments.js";
import { PlatformSecrets } from "./lib/platform-secrets.js";

export async function startExecution(deps: PgStores & {
  pool: Pool; local: boolean; signals: SessionSignals; artifactStore: ArtifactStore;
  skillBundleStore: SkillBundleStore; eventStreamHub: EventStreamHub; turnStreamStore: TurnStreamStore;
}, execution?: { resolveAdapter(runtime: string): Adapter | undefined; sandboxManager: SandboxManager; workspaceMount: Omit<WorkspaceMountSpec, "prefix"> }) {
  // A Runner with an invalid capacity refuses to start (ADR-0026).
  const capacity = runnerCapacityFromEnv(process.env);
  const owner = runnerClaimOwnerId(process.env);
  // Importing the Pi SDK (undici 8) replaces Node's env-proxy dispatcher with a
  // direct Agent, so reinstall it here, after the import. OMA_PROXY_URL wins;
  // otherwise HTTP(S)_PROXY apply. NO_PROXY is honoured either way.
  if (!deps.local) {
    const { EnvHttpProxyAgent, setGlobalDispatcher } = await import("undici");
    const proxyUrl = process.env.OMA_PROXY_URL;
    setGlobalDispatcher(new EnvHttpProxyAgent(proxyUrl ? { httpProxy: proxyUrl, httpsProxy: proxyUrl } : {}));
  }
  const workspaceConfig = deps.local ? undefined : workspaceConfigFromEnv(process.env);
  // The platform values Environments' platform secret references resolve to
  // (ADR-0024), refreshed every minute so a rotation needs no restart.
  const platformSecrets = deps.local ? PlatformSecrets.of({}) : await PlatformSecrets.load(() => sandboxBaseEnvFromKubernetes(process.env));
  platformSecrets.start(Number(process.env.PLATFORM_SECRETS_REFRESH_MS ?? 60_000));
  const modelProviders = new ModelProviderService(deps.modelProviderStore, process.env.OMA_PROVIDER_ENCRYPTION_KEY);
  const piAgentAdapter = new PiAgentAdapter({ configureModelRuntime: modelProviders.configureRuntime(deps.sessionStore) });
  // The packaged mock emits model spans and text chunks; lifecycle events stay
  // owned by the SessionRouter. The local infrastructure profile runs only mock.
  const mockAdapter = new MockAdapter({ delayMs: Number(process.env.MOCK_DELAY_MS ?? 75) });
  // The gateway, the native lifecycle and the `sandbox` hints the Sandbox
  // Manager and the sweeper share.
  const native = !execution?.sandboxManager && workspaceConfig ? {
    client: new E2BSandboxClient({
      ...workspaceConfig.sandbox,
      verifyWorkspaceProbe: async (target, name, content) => {
        if (target.bucket !== workspaceConfig.oss.bucket) throw new Error("Workspace bucket mismatch");
        await (deps.artifactStore as OSSArtifactStore).verifyWorkspaceProbe(target.prefix, name, content);
      },
    }),
    environment: workspaceConfig.environment,
    lifecycle: await sandboxLifecycle(deps.pool),
    // A Turn waiting for a binding another Runner creates or reclaims continues on its hint.
    hints: sandboxSignals(deps.signals),
  } : undefined;
  const sandboxManager = execution?.sandboxManager ?? (native ? new DefaultSandboxManager({
    sandboxClient: native.client, environment: native.environment, lifecycle: native.lifecycle, sandboxSignals: native.hints,
    // Signs install URLs for the OSS internal endpoint; Sandboxes download bundles themselves.
    skillBundleStore: deps.skillBundleStore,
  }) : undefined);
  const workspaceMount = execution?.workspaceMount ?? workspaceConfig?.mount;
  const reportDrainFailure = (failure: { sessionId: string; error: unknown }) => console.error("Runner drain failed:", failure);
  // The Turn side of the Sandbox protocol (ADR-0023): the Router only acquires
  // and releases leases; bindings, resource uses and activity live behind it.
  const sandboxes = sandboxManager && workspaceMount ? new DefaultTurnSandboxes({
    manager: sandboxManager, bindings: deps.delegationStore, sessions: deps.sessionStore, workspaceMount,
    // A Session's Environment supplies its image and its commands' variables (ADR-0024).
    environments: new SandboxEnvironmentResolver(deps.environmentStore, process.env.OMA_PROVIDER_ENCRYPTION_KEY, platformSecrets),
    onError: reportDrainFailure,
  }) : undefined;
  const router = new SessionRouter({
    ...deps, sandboxes,
    resolveAdapter: execution?.resolveAdapter ??
      runtimeAdapters(deps.local ? { mock: mockAdapter } : { "pi-agent": piAgentAdapter, mock: mockAdapter }),
    wakeSession: sessionId => deps.signals.publish({ sessionId, kind: "wake" }),
    checkSession: sessionId => deps.signals.publish({ sessionId, kind: "check" }),
    capacity, pendingClaimOwnerId: owner,
    maxConcurrentSubagents: Number(process.env.SUBAGENT_MAX_CONCURRENT ?? 4),
    maxSubagentModelSteps: Number(process.env.SUBAGENT_MAX_MODEL_STEPS ?? 500),
    // A delegation's target model and thinking level are checked before the
    // Child Session is accepted (#362): an unavailable role model or an
    // unsupported level is a tool error, never a silent fallback.
    subagentModelCapabilities: async ({ tenantId, model, thinking }) => {
      try {
        const levels = await modelProviders.supportedThinkingLevels(tenantId, model);
        if (thinking !== undefined && !levels.includes(thinking)) {
          return { ok: false, error: `The subagent model ${model} does not support thinking level "${thinking}". Choose another level or remove the role's thinking configuration.` };
        }
        return { ok: true };
      } catch {
        return { ok: false, error: `The subagent model ${model} is unavailable for this Tenant.` };
      }
    },
    onDrainError: reportDrainFailure,
  });
  const cleanup = new PgSessionCleanupStore(deps.pool);
  const dispatch = new RunnerDispatch({
    router, sessions: deps.sessionStore, signals: deps.signals, owner,
    scanIntervalMs: Number(process.env.PENDING_SCAN_INTERVAL_MS ?? 5000),
    cleanup: () => cleanup.sweep(id => router.cleanupTerminatedSession(id)),
  });
  await dispatch.start();
  const loops = new LoopScheduler({ loopStore: deps.loopStore, sessionRouter: router, pollIntervalMs: Number(process.env.LOOP_POLL_INTERVAL_MS ?? 15_000) });
  loops.start();
  // Only Runners sweep their environment's Sandboxes (ADR-0023), and of them
  // the one that leads (ADR-0026): every 10 minutes ± 2, the first at a random
  // point, each Runner asks for the lead, and the leader's rounds are each
  // written as one `sandbox_sweep` log line. Shutdown stops it before its next
  // action and gives the lead up. It kills a Sandbox a binding records by
  // reclaiming the binding through the Runner's Sandbox Manager, as
  // termination does. The lead is an advisory lock on a connection of its
  // own, outside the Runner's pool, named after the Pod in pg_stat_activity.
  const sweeper = native && sandboxManager ? new SandboxSweeper({
    client: native.client, facts: native.lifecycle, bindings: deps.delegationStore, manager: sandboxManager,
    environment: native.environment, sandboxSignals: native.hints,
    leadership: new PgAdvisoryLeadership(pgConfigFromEnv(), "sandbox_sweeper", `oma-sandbox-sweeper ${runnerPodName(process.env)}`),
  }) : undefined;
  sweeper?.start();
  return { router, ready: () => dispatch.ready, stop: async () => { platformSecrets.stop(); await Promise.all([dispatch.stop(), loops.stop(), sweeper?.stop()]); } };
}

import type { OpenAPIHono } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import type { DelegationStore, SandboxStatus, Session, SessionShareStore, AgentStore, EventLogStore, SessionStore, WorkspaceMetadataStore } from "@oma-server/store";
import { SessionCreationConflictError, SessionWorkspaceDeletedError, workspaceObjectPrefix, decodeSessionUpdatedAtCursor, sandboxBindingId, withoutSubagents } from "@oma-server/store";
import type { SessionRouter } from "@oma-server/session-router";
import type { TenantContext } from "../types.js";
import { sharedSession } from "../lib/public-projection.js";
import { EnvironmentError, publicSessions, type EnvironmentService } from "../lib/environments.js";
import { tokenUsageToWire } from "../lib/token-usage.js";
import { getOpenApiRoute } from "../openapi/routes.js";
import {
  createContractRouter,
  registerContractRoute,
} from "../openapi/router.js";

type Env = {
  Variables: {
    tenant: TenantContext;
  };
};

export interface SessionRouteDeps {
  thinkingOptions?: import("../lib/thinking-options.js").ThinkingOptionsReader;
  sessionCreationStore?: import("@oma-server/store").SessionCreationStore;
  sessionShareStore?: SessionShareStore;
  sessionStore: SessionStore;
  agentStore: AgentStore;
  workspaceStore: WorkspaceMetadataStore;
  eventLogStore?: EventLogStore;
  sessionRouter?: SessionRouter;
  wakeSession?: (sessionId: string) => void;
  /** The Sandbox bindings; without them a Session is returned without its Sandbox state. */
  sandboxes?: Pick<DelegationStore, "sandbox">;
  /** Environments (ADR-0024): a Session is created in one and shows it. Without them none can be chosen. */
  environments?: Pick<EnvironmentService, "bindable" | "ofSessions">;
}

/** The documented SessionSandbox shape. */
const sandboxToWire = ({ state, since, lastError }: SandboxStatus) => ({
  state, since, last_error: lastError && { code: lastError.code, reason: lastError.reason, at: lastError.at },
});

export function sessionRoutes(deps: SessionRouteDeps): OpenAPIHono<Env> {
  const router = createContractRouter<Env>();
  const present = (tenantId: string, sessions: Session[]) => publicSessions(tenantId, sessions, deps.environments);
  const presentOne = async (tenantId: string, session: Session) => (await present(tenantId, [session]))[0]!;

  registerContractRoute(router, getOpenApiRoute("createSessionShare"), async (c) => {
    const session = await deps.sessionStore.getById(c.req.param("id")!);
    const tenant = c.get("tenant");
    if (!session || session.tenantId !== tenant.tenantId || session.deletedAt) {
      return c.json({ error: "Session not found" }, 404);
    }
    const workspace = await deps.workspaceStore.getById(session.tenantId, session.workspaceId);
    if (!workspace || workspace.deletedAt) return c.json({ error: "Session not found" }, 404);
    if (!deps.sessionShareStore) return c.json({ error: "Sharing unavailable" }, 503);
    c.header("Cache-Control", "no-store");
    const share = await deps.sessionShareStore.getOrCreate(session.id);
    return c.json({ id: share.id });
  });

  registerContractRoute(router, getOpenApiRoute("resolveSessionShare"), (c) => {
    const share = c.get("tenant").share;
    if (!share || share.id !== c.req.param("id")) return c.json({ error: "Share credential required" }, 403);
    return c.json({ sessionId: share.sessionId, workspaceId: share.workspaceId });
  });

  registerContractRoute(router, getOpenApiRoute("getSessionThinkingOptions"), async (c) => {
    const tenant = c.get("tenant");
    const session = await deps.sessionStore.getById(c.req.param("id")!);
    if (!session || session.tenantId !== tenant.tenantId || session.deletedAt) return c.json({ error: "Session not found" }, 404);
    const workspace = await deps.workspaceStore.getById(tenant.tenantId, session.workspaceId);
    if (!workspace || workspace.deletedAt) return c.json({ error: "Session not found" }, 404);
    const liveAgent = session.loopId ? undefined : await deps.agentStore.getById(session.agentId);
    const agent = liveAgent?.tenantId === tenant.tenantId ? liveAgent : session.agent;
    if (agent.runtime !== "pi-agent" || !deps.thinkingOptions) return c.json({ error: "Thinking options unavailable" }, 503);
    c.header("Cache-Control", "private, no-store");
    try { return c.json(await deps.thinkingOptions(tenant.tenantId, agent.model)); }
    catch (error) {
      if (error instanceof HTTPException && (error.status === 404 || error.status === 422)) return error.getResponse();
      return c.json({ error: "Could not load model thinking options" }, 503);
    }
  });

  // POST /v1/sessions — Create session
  registerContractRoute(router, getOpenApiRoute("createSession"), async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const agentId = body.agent;
    if (!agentId || typeof agentId !== "string") {
      return c.json({ error: "Missing required field: agent" }, 400);
    }

    // Optional user-supplied Workspace ID (snake_case wire, camelCase alias).
    const workspaceIdInput = body.workspace_id ?? body.workspaceId;
    if (workspaceIdInput !== undefined && typeof workspaceIdInput !== "string") {
      return c.json({ error: "workspace_id must be a string" }, 400);
    }

    // Optional name for an auto-created Workspace (snake_case wire, camelCase
    // alias). Only meaningful when creating a fresh Workspace; on an existing
    // (idempotent) id it is ignored by the store (ON CONFLICT DO NOTHING).
    const workspaceNameInput = body.workspace_name ?? body.workspaceName;
    if (workspaceNameInput !== undefined && typeof workspaceNameInput !== "string") {
      return c.json({ error: "workspace_name must be a string" }, 400);
    }

    // Optional Environment overriding the Agent's (camelCase wire, snake_case alias).
    const environmentIdInput = body.environmentId ?? body.environment_id;
    if (environmentIdInput !== undefined && (typeof environmentIdInput !== "string" || !environmentIdInput)) {
      return c.json({ error: "environmentId must be an Environment id", code: "validation_error" }, 400);
    }

    const tenant = c.get("tenant");
    if (workspaceIdInput !== undefined) {
      try {
        workspaceObjectPrefix(tenant.tenantId, workspaceIdInput);
      } catch {
        return c.json({ error: "workspace_id must contain 1–128 letters, numbers, underscores or hyphens" }, 400);
      }
    }
    const prepare = async () => {
      const agent = await deps.agentStore.getById(agentId);
      if (!agent || agent.tenantId !== tenant.tenantId) {
        throw new HTTPException(404, { res: c.json({ error: "Agent not found" }, 404) });
      }
      if (environmentIdInput !== undefined) {
        if (!deps.environments) throw new EnvironmentError(404, "environment_not_found", "Environment not found");
        await deps.environments.bindable(tenant.tenantId, environmentIdInput);
      }
      // A non-Loop top-level Session reads the Agent's current roles each Turn,
      // so its snapshot does not duplicate them (#362).
      return { agent: withoutSubagents(agent), environmentId: environmentIdInput ?? agent.environmentId };
    };
    const key = c.req.header("Idempotency-Key");
    if (key !== undefined) {
      if (!/^[\x21-\x7E]{1,128}$/.test(key)) {
        return c.json({ error: "Idempotency-Key must contain 1–128 visible ASCII characters without spaces", code: "validation_error" }, 400);
      }
      if (!deps.sessionCreationStore) {
        return c.json({ error: "Idempotent Session creation is unavailable" }, 503);
      }
      try {
        const session = await deps.sessionCreationStore.create(tenant.tenantId, key, {
          agentId, workspaceId: workspaceIdInput, workspaceName: workspaceNameInput, environmentId: environmentIdInput,
        }, prepare);
        return c.json(await presentOne(tenant.tenantId, session), 201);
      } catch (error) {
        if (error instanceof SessionCreationConflictError) {
          return c.json({ error: error.message, code: error.code, sessionId: error.sessionId }, 409);
        }
        if (error instanceof SessionWorkspaceDeletedError) return c.json({ error: error.message }, 409);
        throw error;
      }
    }
    const { agent, environmentId } = await prepare();

    // Resolve the Workspace to bind: use the supplied ID as-is (idempotent
    // create), otherwise auto-create one. The Session→Workspace binding is
    // then set immutably at creation.
    const workspace = await deps.workspaceStore.create({
      tenantId: tenant.tenantId,
      id: workspaceIdInput,
      name: workspaceNameInput,
    });

    if (workspace.deletedAt) return c.json({ error: "Workspace has been deleted" }, 409);
    const session = await deps.sessionStore.create({
      tenantId: tenant.tenantId,
      agentId: agent.id,
      agent,
      workspaceId: workspace.id,
      ...(environmentId ? { environmentId } : {}),
    });

    return c.json(await presentOne(tenant.tenantId, session), 201);
  });

  // GET /v1/sessions — List sessions
  registerContractRoute(router, getOpenApiRoute("listSessions"), async (c) => {
    const tenant = c.get("tenant");
    const limitParam = c.req.query("limit");
    const cursor = c.req.query("cursor") || undefined;
    const order = c.req.query("order");
    if (order !== undefined && order !== "updated_at") {
      return c.json({ error: "order must be updated_at" }, 400);
    }
    if (order === "updated_at" && cursor && !decodeSessionUpdatedAtCursor(cursor)) {
      return c.json({ error: "cursor must be an updated_at cursor returned by this endpoint" }, 400);
    }
    const agentId = c.req.query("agent_id") || undefined;
    const workspaceId = c.req.query("workspace_id") || undefined;
    const excludeNamedWorkspaces = c.req.query("exclude_named_workspaces");
    const status = c.req.query("status") || undefined;
    const loopId = c.req.query("loop_id") || undefined;
    const excludeLoop = c.req.query("exclude_loop");
    const excludeDelegated = c.req.query("exclude_delegated");
    if (excludeNamedWorkspaces !== undefined && excludeNamedWorkspaces !== "true" && excludeNamedWorkspaces !== "false") {
      return c.json({ error: "exclude_named_workspaces must be true or false" }, 400);
    }
    if (workspaceId && excludeNamedWorkspaces === "true") {
      return c.json({ error: "workspace_id and exclude_named_workspaces=true cannot be combined" }, 400);
    }
    if (excludeDelegated !== undefined && excludeDelegated !== "true" && excludeDelegated !== "false") {
      return c.json({ error: "exclude_delegated must be true or false" }, 400);
    }
    if (excludeLoop !== undefined && excludeLoop !== "true" && excludeLoop !== "false") {
      return c.json({ error: "exclude_loop must be true or false" }, 400);
    }
    if (loopId && excludeLoop === "true") {
      return c.json({ error: "loop_id and exclude_loop=true cannot be combined" }, 400);
    }

    let limit = 50;
    if (limitParam) {
      const parsed = parseInt(limitParam, 10);
      if (!isNaN(parsed) && parsed > 0) {
        limit = Math.min(parsed, 100);
      }
    }

    const workspaces = await deps.workspaceStore.list(tenant.tenantId, true);
    const result = await deps.sessionStore.list(tenant.tenantId, {
      excludedWorkspaceIds: workspaces
        .filter((w) => w.deletedAt || (excludeNamedWorkspaces === "true" && w.name))
        .map((w) => w.id),
      limit,
      cursor,
      order,
      agentId,
      workspaceId,
      status: status as any,
      loopId,
      withoutLoop: excludeLoop === "true",
      excludeDelegated: excludeDelegated === "true",
    });

    const response: Record<string, unknown> = {
      data: await present(tenant.tenantId, result.data),
      has_more: result.hasMore,
    };

    if (result.hasMore && result.data.length > 0) {
      response.next_cursor = result.nextCursor ?? result.data[result.data.length - 1].id;
    }

    return c.json(response);
  });

  // GET /v1/sessions/:id/usage — Aggregate durable model spans
  registerContractRoute(router, getOpenApiRoute("getSessionUsage"), async (c) => {
    const id = c.req.param("id")!;
    const tenant = c.get("tenant");
    const session = await deps.sessionStore.getById(id);
    if (!session || session.tenantId !== tenant.tenantId) {
      return c.json({ error: "Session not found" }, 404);
    }
    if (!deps.eventLogStore) {
      return c.json({ error: "Usage service unavailable" }, 503);
    }

    const usage = await deps.eventLogStore.getUsage({ sessionId: id });
    return c.json({ usage: tokenUsageToWire(usage) });
  });

  // GET /v1/sessions/:id — Get session
  registerContractRoute(router, getOpenApiRoute("getSession"), async (c) => {
    const id = c.req.param("id")!;
    const tenant = c.get("tenant");

    const session = await deps.sessionStore.getById(id);
    if (!session || session.tenantId !== tenant.tenantId || session.deletedAt) {
      return c.json({ error: "Session not found" }, 404);
    }

    const workspace = await deps.workspaceStore.getById(tenant.tenantId, session.workspaceId);
    if (workspace?.deletedAt) return c.json({ error: "Session not found" }, 404);
    if (tenant.share) return c.json(sharedSession(session));
    // A plain read of the binding, never its lock: a Turn may be preparing or
    // the binding being reclaimed (ADR-0023). A Child Session reports its root's.
    const sandbox = await deps.sandboxes?.sandbox(sandboxBindingId(session));
    return c.json({ ...await presentOne(tenant.tenantId, session), ...(sandbox ? { sandbox: sandboxToWire(sandbox) } : {}) });
  });

  registerContractRoute(router, getOpenApiRoute("updateSession"), async (c) => {
    const id = c.req.param("id")!;
    const tenant = c.get("tenant");
    const existing = await deps.sessionStore.getById(id);
    if (!existing || existing.tenantId !== tenant.tenantId || existing.deletedAt) {
      return c.json({ error: "Session not found" }, 404);
    }
    const body = await c.req.json();
    if (body.deleted === true) {
      await deps.sessionStore.softDelete(id);
      return c.json({ type: "session_deleted", id });
    }
    const session = body.thinking !== undefined
      ? await deps.sessionStore.setThinking(id, body.thinking)
      : await deps.sessionStore.setTitle(id, body.title.trim());
    return c.json(await presentOne(tenant.tenantId, session!));
  });

  // DELETE /v1/sessions/:id — Terminate session
  registerContractRoute(router, getOpenApiRoute("terminateSession"), async (c) => {
    const id = c.req.param("id")!;
    const tenant = c.get("tenant");

    const existing = await deps.sessionStore.getById(id);
    if (!existing || existing.tenantId !== tenant.tenantId) {
      return c.json({ error: "Session not found" }, 404);
    }

    await deps.sessionStore.terminate(id);
    deps.wakeSession?.(id);
    await deps.sessionRouter?.terminateSession(id);

    return c.json({ type: "session_terminated", id });
  });

  return router;
}

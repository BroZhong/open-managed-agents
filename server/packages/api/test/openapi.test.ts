import { modelProviderRoutes } from "../src/routes/model-providers.js";
import { environmentRoutes } from "../src/routes/environments.js";
import { modelThinkingOptionsRoutes } from "../src/routes/model-thinking-options.js";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { agentFileRoutes } from "../src/routes/agent-files.js";
import { agentSkillRoutes } from "../src/routes/agent-skills.js";
import { agentForkRoutes } from "../src/routes/agent-fork.js";
import { agentRoutes } from "../src/routes/agents.js";
import { apiKeyRoutes } from "../src/routes/api-keys.js";
import { authRoutes } from "../src/routes/auth.js";
import { delegationRoutes } from "../src/routes/delegations.js";
import { eventRoutes } from "../src/routes/events.js";
import { loopRoutes } from "../src/routes/loops.js";
import { mcpCatalogRoutes } from "../src/routes/mcp-catalog.js";
import { sessionRoutes } from "../src/routes/sessions.js";
import { skillRoutes } from "../src/routes/skills.js";
import { workspaceFileRoutes } from "../src/routes/workspace-files.js";
import { workspaceEntityRoutes } from "../src/routes/workspaces.js";
import {
  createOpenApiDocument,
  serializeOpenApiDocument,
} from "../src/openapi/document.js";

const originalAuthDisabled = process.env.AUTH_DISABLED;

afterEach(() => {
  if (originalAuthDisabled === undefined) delete process.env.AUTH_DISABLED;
  else process.env.AUTH_DISABLED = originalAuthDisabled;
});

function operationsOf(
  document: ReturnType<typeof createOpenApiDocument>,
): string[] {
  const operations: string[] = [];
  for (const [path, pathItem] of Object.entries(document.paths ?? {})) {
    for (const method of [
      "get",
      "post",
      "put",
      "patch",
      "delete",
      "options",
      "head",
      "trace",
    ] as const) {
      if (pathItem?.[method])
        operations.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return operations.sort();
}

function operationIdsOf(
  document: ReturnType<typeof createOpenApiDocument>,
): string[] {
  const operationIds: string[] = [];
  for (const pathItem of Object.values(document.paths ?? {})) {
    for (const method of [
      "get",
      "post",
      "put",
      "patch",
      "delete",
      "options",
      "head",
      "trace",
    ] as const) {
      const operation = pathItem?.[method];
      if (operation?.operationId) operationIds.push(operation.operationId);
    }
  }
  return operationIds;
}

function normalizeHonoPath(path: string): string {
  return path
    .replace(/:([A-Za-z0-9_]+)\{[^}]+\}/g, "{$1}")
    .replace(/:([A-Za-z0-9_]+)/g, "{$1}")
    .replace(/\*/g, "{path}");
}

function runtimeOperations(): string[] {
  // Route factories register synchronously and do not access their adapters
  // until a request runs. Deliberately empty adapters therefore expose the
  // authoritative Hono routing inventory without setting up infrastructure.
  const adapter = {} as never;
  const routers = [
    authRoutes(adapter),
    agentRoutes(adapter),
    agentForkRoutes(adapter, adapter, adapter),
    agentFileRoutes(adapter, adapter),
    agentSkillRoutes(adapter, adapter),
    skillRoutes(adapter, adapter),
    apiKeyRoutes(adapter),
    mcpCatalogRoutes(),
    modelProviderRoutes(adapter),
    environmentRoutes(adapter),
    modelThinkingOptionsRoutes(),
    loopRoutes({ agentStore: adapter, loopStore: adapter }),
    workspaceEntityRoutes(adapter, adapter),
    sessionRoutes({
      sessionStore: adapter,
      agentStore: adapter,
      workspaceStore: adapter,
    }),
    delegationRoutes({ delegationStore: adapter, sessionStore: adapter, eventLogStore: adapter }),
    eventRoutes({
      eventLogStore: adapter,
      pendingEventStore: adapter,
      sessionStore: adapter,
    }),
    workspaceFileRoutes({ workspaceStore: adapter, artifactStore: adapter }),
  ];

  const minimalApp = createApp({ apiKeyStore: adapter });
  const records = [
    ...minimalApp.routes.filter((route) =>
      ["/health", "/openapi.json"].includes(route.path),
    ),
    ...routers.flatMap((router) => router.routes),
  ];

  return [
    ...new Set(
      records
        .filter((route) =>
          [
            "GET",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "OPTIONS",
            "HEAD",
            "TRACE",
          ].includes(route.method),
        )
        .map((route) => `${route.method} ${normalizeHonoPath(route.path)}`),
    ),
  ].sort();
}

function routerOperations(router: {
  routes: Array<{ method: string; path: string }>;
}): string[] {
  return [
    ...new Set(
      router.routes
        .filter((route) =>
          [
            "GET",
            "POST",
            "PUT",
            "PATCH",
            "DELETE",
            "OPTIONS",
            "HEAD",
            "TRACE",
          ].includes(route.method),
        )
        .map((route) => `${route.method} ${normalizeHonoPath(route.path)}`),
    ),
  ].sort();
}

describe("OpenAPI contract", () => {
  it("is registered by every runtime route factory as its source of truth", () => {
    const adapter = {} as never;
    const routers = [
      createApp({ apiKeyStore: adapter }),
      authRoutes(adapter),
      agentRoutes(adapter),
      agentForkRoutes(adapter, adapter, adapter),
      agentFileRoutes(adapter, adapter),
      agentSkillRoutes(adapter, adapter),
      skillRoutes(adapter, adapter),
      apiKeyRoutes(adapter),
      mcpCatalogRoutes(),
    modelProviderRoutes(adapter),
    environmentRoutes(adapter),
      loopRoutes({ agentStore: adapter, loopStore: adapter }),
      workspaceEntityRoutes(adapter, adapter),
      sessionRoutes({
        sessionStore: adapter,
        agentStore: adapter,
        workspaceStore: adapter,
      }),
      delegationRoutes({ delegationStore: adapter, sessionStore: adapter, eventLogStore: adapter }),
    eventRoutes({
        eventLogStore: adapter,
        pendingEventStore: adapter,
        sessionStore: adapter,
      }),
      workspaceFileRoutes({ workspaceStore: adapter, artifactStore: adapter }),
    ];

    for (const router of routers) {
      expect(router.getOpenAPI31Document).toBeTypeOf("function");
      const document = router.getOpenAPI31Document({
        openapi: "3.1.0",
        info: { title: "Route contract", version: "test" },
      });
      expect(operationsOf(document)).toEqual(routerOperations(router));
    }
  });

  it("covers every current HTTP operation exactly once", () => {
    const document = createOpenApiDocument({
      serverUrl: "https://api.example.test",
    });

    const runtime = runtimeOperations();
    expect(operationsOf(document)).toEqual(runtime);

    const operationIds = operationIdsOf(document);
    expect(operationIds).toHaveLength(runtime.length);
    expect(new Set(operationIds).size).toBe(runtime.length);
  });

  it("documents current wire models and both tenant credentials", () => {
    const document = createOpenApiDocument({
      serverUrl: "https://api.example.test",
    });
    const schemas = document.components?.schemas as Record<string, any>;
    const securitySchemes = document.components?.securitySchemes as Record<
      string,
      any
    >;

    expect(schemas.Runtime.enum).toEqual(["pi-agent", "mock"]);
    expect(schemas.Agent.properties).toHaveProperty("description");
    // #362: an Agent's named roles are always present and their input refuses
    // unknown fields; an update can carry the concurrency precondition.
    expect(schemas.Agent.required).toContain("subagents");
    expect(schemas.Agent.properties.subagents.items).toEqual({ $ref: "#/components/schemas/AgentSubagent" });
    expect(schemas.AgentSubagent.required).toEqual(["name", "description"]);
    expect(schemas.AgentSubagent.properties.thinking.enum).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
    expect(schemas.AgentSubagentInput.additionalProperties).toBe(false);
    expect(schemas.AgentSubagentInput.properties.name.pattern).toBe("^[a-z][a-z0-9_-]{0,63}$");
    expect(schemas.CreateAgentInput.properties.subagents).toMatchObject({
      type: "array", maxItems: 32, items: { $ref: "#/components/schemas/AgentSubagentInput" },
    });
    expect(schemas.UpdateAgentInput.properties).toHaveProperty("expectedUpdatedAt");
    expect(document.paths?.["/v1/agents/{id}"]?.post?.responses?.["409"]?.description).toContain("agent_conflict");
    // #362 phase 2: a delegation reports the role it was accepted as and a
    // strongly typed effective configuration, including legacy spellings.
    expect(schemas.DelegationExecution.properties.subagent).toEqual({ $ref: "#/components/schemas/SubagentSnapshot" });
    expect(schemas.DelegationExecution.properties.subagentType.type).toBe("string");
    expect(schemas.SubagentSnapshot.required).toEqual(["name"]);
    expect(schemas.DelegationExecution.properties.effectiveConfig.properties.model).toMatchObject({ type: "string" });
    expect(schemas.DelegationExecution.properties.effectiveConfig.properties.modelSource.enum).toEqual(["subagent", "parent", "override", "agent"]);
    expect(schemas.DelegationExecution.properties.effectiveConfig.properties.modelSource.description).toContain("before named roles existed");
    expect(schemas.DelegationExecution.properties.effectiveConfig.properties.thinkingSource.enum).toEqual(["subagent", "override", "agent", "model_default", "model-default"]);
    expect(schemas.DelegationExecution.properties.effectiveConfig.properties.thinkingSource.description).toContain("legacy spelling");
    expect(schemas.DelegationOrigin.properties.subagent).toMatchObject({
      allOf: [{ $ref: "#/components/schemas/SubagentSnapshot" }, { description: expect.stringContaining("general-purpose") }] });
    for (const name of ["Skill", "SkillSummary", "EquippedSkill"]) {
      expect(schemas[name].required).toContain("createdAt");
      expect(schemas[name].properties.createdAt).toMatchObject({
        type: ["string", "null"],
        format: "date-time",
      });
    }
    expect(schemas.Agent.properties.mcpServers.items).toEqual({
      $ref: "#/components/schemas/ManagedMcpServerRef",
    });
    expect(schemas.ManagedMcpServerRef.properties).not.toHaveProperty("url");
    expect(schemas.ManagedMcpServerRef.properties).not.toHaveProperty("headers");
    expect(schemas.ManagedMcpServerRef.additionalProperties).toBe(false);
    expect(schemas.ManagedMcpServerRef.properties.name).toMatchObject({
      minLength: 1,
      maxLength: 64,
      pattern: "^[A-Za-z0-9][A-Za-z0-9._-]*$",
    });
    expect(
      schemas.ManagedMcpServerRef.properties.description.maxLength,
    ).toBe(500);
    expect(schemas.CreateLoopInput.properties.name.pattern).toBe("\\S");
    expect(schemas.CreateLoopInput.properties.prompt.pattern).toBe("\\S");
    expect(schemas.Session.properties).toHaveProperty("title");
    expect(schemas.Session.properties).toHaveProperty("workspaceId");
    expect(schemas.Session.properties).toHaveProperty("loopId");
    expect(document.paths?.["/v1/mcp-catalog"]?.get?.operationId).toBe(
      "listManagedMcpCatalog",
    );
    expect(document.paths?.["/v1/agents/{agentId}/loops"]?.post?.operationId).toBe(
      "createAgentLoop",
    );
    expect(document.paths?.["/v1/loops/{id}/run"]?.post?.operationId).toBe(
      "runLoop",
    );
    expect(
      document.paths?.["/v1/sessions"]?.get?.parameters?.map(
        (parameter: any) => parameter.name,
      ),
    ).toEqual(expect.arrayContaining(["loop_id", "exclude_loop", "exclude_delegated"]));
    expect(schemas.ApiKeyInfo.properties).toHaveProperty("revokedAt");
    expect(document.paths?.["/v1/api-keys/{id}"]?.delete?.operationId).toBe(
      "revokeApiKey",
    );
    expect(
      document.paths?.["/v1/api-keys/{id}"]?.delete?.responses?.["200"]
        ?.content?.["application/json"]?.schema,
    ).toEqual({ $ref: "#/components/schemas/ApiKeyRevoked" });
    expect(document.paths?.["/v1/api-keys"]?.get?.responses).toHaveProperty("503");
    expect(document.paths?.["/v1/sessions/{id}/usage"]?.get?.responses).toHaveProperty("503");
    expect(securitySchemes.ApiKeyAuth).toMatchObject({
      type: "apiKey",
      in: "header",
      name: "x-api-key",
    });
    expect(securitySchemes.BearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
      bearerFormat: "JWT",
    });
    expect(document.security).toEqual([{ ApiKeyAuth: [] }, { BearerAuth: [] }]);
    expect(document.paths?.["/health"]?.get?.security).toEqual([]);
    expect(document.paths?.["/auth/login"]?.post?.security).toEqual([]);
    expect(document.paths?.["/auth/register"]?.post?.security).toEqual([]);
  });

  it("serves the full contract publicly from /openapi.json", async () => {
    process.env.AUTH_DISABLED = "false";
    const app = createApp({
      apiKeyStore: {
        async findByKeyHash() {
          throw new Error("the public OpenAPI endpoint must not authenticate");
        },
      },
    });

    const response = await app.request("/openapi.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(operationsOf(await response.json())).toEqual(runtimeOperations());
  });

  it("keeps the committed artifact byte-for-byte deterministic", async () => {
    const document = createOpenApiDocument({
      serverUrl: "http://localhost:3000",
    });
    const artifactPath = fileURLToPath(
      new URL("../../../../docs/openapi.json", import.meta.url),
    );
    const artifact = await readFile(artifactPath, "utf8");

    expect(artifact).toBe(serializeOpenApiDocument(document));
  });
});

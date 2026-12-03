import { z } from "@hono/zod-openapi";
import { RUNTIMES, THINKING_LEVELS } from "@oma-server/store";

export const DateTimeSchema = z.iso.datetime().openapi({
  description: "ISO 8601 timestamp",
  example: "2026-07-14T00:00:00.000Z",
});

export const ErrorSchema = z
  .object({
    error: z.string(),
    code: z.string().optional(),
  })
  .openapi("Error");

export const RuntimeSchema = z
  .enum(RUNTIMES, {
    error: (issue) =>
      issue.input === undefined
        ? "runtime is required"
        : `runtime must be one of: ${RUNTIMES.join(", ")}`,
  })
  .openapi("Runtime");

export const ToolConfigSchema = z
  .object({
    name: z.string(),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
  })
  .openapi("ToolConfig");

export const ManagedMcpServerRefSchema = z
  .object({
    catalogId: z.string(),
    name: z
      .string()
      .min(1, { error: "name must not be empty" })
      .max(64, { error: "name must be at most 64 characters" })
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, {
        error:
          "name must use letters, numbers, dot, underscore, or hyphen",
      }),
    description: z
      .string()
      .max(500, { error: "description must be at most 500 characters" })
      .optional(),
  })
  .strict()
  .openapi("ManagedMcpServerRef");

export const ManagedMcpCatalogEntrySchema = z
  .object({
    id: z.string(),
    defaultName: z.string(),
    defaultDescription: z.string(),
    transport: z.enum(["streamable-http", "stdio"]),
    configurable: z.array(z.enum(["name", "description"])),
    requiredEnv: z.array(z.string()),
  })
  .openapi("ManagedMcpCatalogEntry");

export const ManagedMcpCatalogSchema = z
  .object({ data: z.array(ManagedMcpCatalogEntrySchema) })
  .openapi("ManagedMcpCatalog");

export const AgentSandboxConfigSchema = z
  .object({
    enabled: z.boolean(),
  })
  .openapi("AgentSandboxConfig", {
    description: "Whether the Agent's Turns run in a Sandbox. What the Sandbox runs is the Agent's Environment (environmentId): sandbox.image and sandbox.env were removed and are refused with 400 sandbox_image_removed / sandbox_env_removed.",
  });

export const AgentSubagentSchema = z
  .object({
    name: z.string().openapi({ example: "researcher", description: "The role's identifier, used as the Agent tool's subagent_type." }),
    description: z.string().openapi({ description: "What the role is for; shown to the main Session when it discovers roles." }),
    model: z.string().optional().openapi({ description: "The role's fixed model; absent inherits the calling parent Turn's model." }),
    thinking: z.enum(THINKING_LEVELS).optional().openapi({ description: "The role's fixed thinking level; absent applies no role override." }),
    system: z.string().optional().openapi({ description: "The role's own system instructions; the parent Agent's instructions are never joined with it." }),
  })
  .openapi("AgentSubagent", {
    description: "A named role configured on an Agent. Unset optional fields are omitted; the array is always present, empty when the Agent has no roles.",
  });

export const AgentSubagentInputSchema = z
  .object({
    name: z
      .string({ error: "name is required" })
      .regex(/^[a-z][a-z0-9_-]{0,63}$/, { error: "name must match ^[a-z][a-z0-9_-]{0,63}$ and may not be general-purpose" })
      .openapi({ example: "researcher", description: "Unique within the Agent; `general-purpose` is reserved for the built-in role." }),
    description: z
      .string({ error: "description is required" })
      .trim()
      .min(1, { error: "description is required" })
      .max(300, { error: "description must be at most 300 characters" })
      .openapi({ description: "Trimmed, non-empty; all roles' descriptions may total at most 8000 characters." }),
    model: z
      .string()
      .trim()
      .min(1, { error: "model must be a non-empty string or null" })
      .max(500, { error: "model must be at most 500 characters" })
      .nullable()
      .optional()
      .openapi({ description: "A built-in catalog or tenant Model Provider model. null/omitted inherits the calling parent Turn's model." }),
    thinking: z.enum(THINKING_LEVELS).nullable().optional().openapi({
      description: "The role's thinking level; only the enum is checked when saving (no Runner call). null/omitted applies no role override.",
    }),
    system: z
      .string()
      .max(50_000, { error: "system must be at most 50000 characters" })
      .nullable()
      .optional()
      .openapi({ description: "The role's own system instructions. null/omitted/whitespace-only means none." }),
  })
  .strict()
  .openapi("AgentSubagentInput", {
    description: "A named role. Unknown fields are refused (400).",
  });

export const AgentSchema = z
  .object({
    id: z.string().openapi({ example: "agent_abc123" }),
    tenantId: z.string(),
    name: z.string(),
    description: z.string().optional(),
    model: z.string(),
    thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).nullable().optional(),
    system: z.string(),
    runtime: RuntimeSchema,
    tools: z.array(ToolConfigSchema).optional(),
    mcpServers: z.array(ManagedMcpServerRefSchema).optional(),
    skills: z.array(z.string()).optional(),
    sandbox: AgentSandboxConfigSchema.optional(),
    subagents: z.array(AgentSubagentSchema).openapi({
      description: "The Agent's named roles; always present, [] when it has none.",
    }),
    environmentId: z.string().optional().openapi({
      example: "env_video_production",
      description: "The Environment the Agent's new Sessions run in unless a Session names another. Every Sandboxed Agent has one; absent only for an Agent without a Sandbox.",
    }),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
  })
  .openapi("Agent");

export const CreateAgentInputSchema = z
  .object({
    name: z
      .string({ error: "name is required" })
      .min(1, { error: "name is required" }),
    description: z
      .string({ error: "description must be a string" })
      .optional(),
    model: z
      .string({ error: "model is required" })
      .min(1, { error: "model is required" }),
    thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]).nullable().optional(),
    system: z
      .string({ error: "system is required" })
      .min(1, { error: "system is required" }),
    runtime: RuntimeSchema,
    tools: z
      .array(ToolConfigSchema, { error: "tools must be an array" })
      .optional(),
    mcpServers: z
      .array(ManagedMcpServerRefSchema, { error: "mcpServers must be an array" })
      .max(2, {
        error: "mcpServers may contain at most 2 managed connections",
      })
      .optional()
      .openapi({
        description:
          "References to Host-reviewed MCP catalog entries. Runtime URLs, commands, headers, and credentials are never accepted or returned.",
      }),
    skills: z
      .array(z.string(), { error: "skills must be an array" })
      .optional(),
    sandbox: AgentSandboxConfigSchema.optional(),
    subagents: z
      .array(AgentSubagentInputSchema, { error: "subagents must be an array" })
      .max(32, { error: "subagents may contain at most 32 roles" })
      .optional()
      .openapi({
        description: "The Agent's named roles, at most 32. Creating without them makes an Agent with none; an update that omits them keeps the stored roles, and [] clears them.",
      }),
    environmentId: z
      .string({ error: "environmentId must be an Environment id or null" })
      .min(1, { error: "environmentId must be an Environment id or null" })
      .nullable()
      .optional()
      .openapi({
        description: "Bind an Environment that serves an image, whatever a rebuild in progress or a failed one (404 environment_not_found when the Tenant cannot see it, 409 environment_not_ready when it has never built successfully). A Sandboxed Agent that names none, at creation or when it has none, is bound to the built-in env_video_production under the same rule; null unbinds an Agent without a Sandbox and is refused for a Sandboxed one (400 environment_required). Existing Sessions keep the Environment they were created in.",
      }),
  })
  .openapi("CreateAgentInput");

export const UpdateAgentInputSchema = CreateAgentInputSchema.extend({
  expectedUpdatedAt: DateTimeSchema.optional().openapi({
    description: "Optimistic concurrency: apply the update only if the Agent's updatedAt still equals this ISO 8601 timestamp (compared at millisecond precision). Otherwise nothing is written and the request fails with 409 agent_conflict. Omitted keeps the unconditional behaviour.",
  }),
}).partial().openapi("UpdateAgentInput");

export const AgentListSchema = z
  .object({
    data: z.array(AgentSchema),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
  })
  .openapi("AgentList");

export const AgentFileNameSchema = z
  .enum(["IDENTITY", "SOUL", "USER", "MEMORY"])
  .openapi("AgentFileName");

export const AgentFileSummarySchema = z
  .object({
    filename: AgentFileNameSchema,
    updatedAt: DateTimeSchema,
  })
  .openapi("AgentFileSummary");

export const AgentFileSchema = AgentFileSummarySchema.extend({
  content: z.string(),
}).openapi("AgentFile");

export const AgentFileListSchema = z
  .object({
    data: z.array(AgentFileSummarySchema),
    has_more: z.literal(false),
  })
  .openapi("AgentFileList");

export const SkillOwnerTypeSchema = z
  .enum(["library", "agent"])
  .openapi("SkillOwnerType");

export const SkillSchema = z
  .object({
    id: z.string(),
    tenantId: z.string(),
    name: z.string(),
    description: z.string(),
    ownerType: SkillOwnerTypeSchema,
    ownerId: z.string(),
    sourceSkillId: z.string().nullable().optional(),
    createdAt: DateTimeSchema.nullable().describe(
      "Upload or fork creation time. Null for legacy Skills whose creation time is unknown.",
    ),
    updatedAt: DateTimeSchema,
  })
  .openapi("Skill");

export const SkillSummarySchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    createdAt: DateTimeSchema.nullable().describe(
      "Upload time. Null for legacy Skills whose upload time is unknown.",
    ),
    updatedAt: DateTimeSchema,
  })
  .openapi("SkillSummary");

export const EquippedSkillSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    sourceSkillId: z.string().nullable(),
    createdAt: DateTimeSchema.nullable().describe(
      "Fork creation time. Null for legacy Skills whose creation time is unknown.",
    ),
    updatedAt: DateTimeSchema,
  })
  .openapi("EquippedSkill");

export const SkillListSchema = z
  .object({
    data: z.array(SkillSummarySchema),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
  })
  .openapi("SkillList");

export const SkillDetailSchema = SkillSchema.extend({
  files: z.array(z.string()),
}).openapi("SkillDetail");

export const SkillFileListSchema = z
  .object({
    data: z.array(z.string()),
    has_more: z.literal(false),
  })
  .openapi("SkillFileList");

export const SkillFileContentSchema = z
  .object({
    path: z.string(),
    content: z.string(),
  })
  .openapi("SkillFileContent");

export const SkillBinaryFileSchema = z
  .object({
    path: z.string(),
    binary: z.literal(true),
    size: z.number().int().nonnegative().openapi({ description: "Bytes" }),
    contentType: z.string().openapi({ example: "font/ttf" }),
  })
  .openapi("SkillBinaryFile", {
    description: "A file that is not opened as text. Its bytes are returned by GET /v1/skills/{id}/files/raw.",
  });

export const WorkspaceSchema = z
  .object({
    id: z.string(),
    tenantId: z.string(),
    name: z.string().optional(),
    createdAt: DateTimeSchema,
  })
  .openapi("Workspace");

export const WorkspaceListSchema = z
  .object({ data: z.array(WorkspaceSchema.extend({
    updatedAt: DateTimeSchema.optional().openapi({
      description: "Present with agent_id: latest updatedAt among this Agent's visible non-Loop, non-delegated Sessions in the Workspace. Results are ordered by this timestamp descending, then Workspace ID descending.",
    }),
    hasRunningSessions: z.boolean().optional().openapi({
      description: "Present with agent_id: whether a visible non-Loop, non-delegated Session for this Agent is running or waiting, independent of pagination.",
    }),
  })), has_more: z.boolean().optional(), next_cursor: z.string().optional() })
  .openapi("WorkspaceList");

export const SessionStatusSchema = z
  .enum(["idle", "running", "waiting", "terminated"])
  .openapi("SessionStatus");

const LoopNameSchema = z
  .string({ error: "name must be a non-empty string" })
  .regex(/\S/, { error: "name must be a non-empty string" })
  .trim()
  .min(1, { error: "name must be a non-empty string" });

const LoopPromptSchema = z
  .string({ error: "prompt must be a non-empty string" })
  .regex(/\S/, { error: "prompt must be a non-empty string" })
  .trim()
  .min(1, { error: "prompt must be a non-empty string" });

const LoopIntervalSchema = z
  .number({ error: "intervalMinutes must be an integer of at least 5" })
  .int({ error: "intervalMinutes must be an integer of at least 5" })
  .min(5, { error: "intervalMinutes must be an integer of at least 5" });

export const CreateLoopInputSchema = z
  .object({
    name: LoopNameSchema,
    description: z
      .string({ error: "description must be a string" })
      .optional(),
    prompt: LoopPromptSchema,
    intervalMinutes: LoopIntervalSchema,
    enabled: z.boolean({ error: "enabled must be a boolean" }).optional(),
  })
  .openapi("CreateLoopInput");

export const UpdateLoopInputSchema = CreateLoopInputSchema.partial().openapi(
  "UpdateLoopInput",
);

export const LoopSchema = z
  .object({
    id: z.string(),
    tenantId: z.string(),
    agentId: z.string(),
    name: z.string(),
    description: z.string().optional(),
    prompt: z.string(),
    intervalMinutes: z.number().int().min(5),
    enabled: z.boolean(),
    nextRunAt: DateTimeSchema,
    lastRunAt: DateTimeSchema.optional(),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
  })
  .openapi("Loop");

export const LoopListSchema = z
  .object({ data: z.array(LoopSchema) })
  .openapi("LoopList");

export const SessionEnvironmentSchema = z
  .object({
    id: z.string().openapi({ example: "env_video_production" }),
    name: z.string().openapi({ example: "video-production", description: "The Environment's current name, also once it is deleted." }),
  })
  .openapi("SessionEnvironment", {
    description: "The Environment the Session's Sandboxes are created from, frozen at its creation (ADR-0024): the one it was created with, otherwise its Agent's then; a Child Session's parent's; a Loop Session's Agent's at trigger time.",
  });

export const SessionSchema = z
  .object({
    thinking: AgentSchema.shape.thinking,
    id: z.string().openapi({ example: "sess_abc123" }),
    tenantId: z.string(),
    agentId: z.string(),
    status: SessionStatusSchema,
    title: z.string().optional(),
    agent: AgentSchema.openapi({
      description: "The Agent as of the Session's creation. Only a Loop Session's copy keeps the Agent's subagents (as of its trigger); any other Session shows [] there and uses the Agent's current roles each Turn.",
    }),
    workspaceId: z.string(),
    environment: SessionEnvironmentSchema.nullable().openapi({ description: "Null only for a Session created while its Agent ran without a Sandbox; a Sandbox it needs later runs in its Agent's Environment." }),
    loopId: z.string().optional(),
    createdAt: DateTimeSchema,
    updatedAt: DateTimeSchema,
    terminatedAt: DateTimeSchema.optional(),
  })
  .openapi("Session");

export const SessionSandboxSchema = z
  .object({
    state: z.enum(["cold", "creating", "ready", "unavailable"]).openapi({
      description:
        "Derived from the Session's Sandbox binding, which a Child Session shares with its root: unavailable while the binding records a Sandbox unavailability (last_error); otherwise ready while it records a Sandbox, creating while it records a creation intent (also past the intent's 180 s deadline, until the next tool call reconciles it), and cold when it records neither, as before the first tool call.",
    }),
    since: DateTimeSchema.nullable().openapi({
      description:
        "When the state began, by the database clock: the binding's last move (a creation intent, a Sandbox, Cold), its first Sandbox unavailability since, or its recovery from one. Null while the binding has not moved since this was first recorded.",
    }),
    last_error: z
      .object({
        code: z.string().openapi({ example: "sandbox_unavailable", description: "As the failed tool results' details.code." }),
        reason: z.string().openapi({ example: "unreachable", description: "As their details.reason: rejected, unknown, mount or unreachable." }),
        at: DateTimeSchema,
      })
      .nullable()
      .openapi({
        description:
          "The last Sandbox unavailability observed in the current state. Cleared when a later preparation connects to or creates the Sandbox, or when the binding moves.",
      }),
  })
  .openapi("SessionSandbox", {
    description:
      "The state of the Session's Sandbox (ADR-0023). Read without waiting: a Turn's tool call may change it at any time.",
  });

export const SessionDetailSchema = SessionSchema.extend({
  sandbox: SessionSandboxSchema.optional(),
}).openapi("SessionDetail", {
  description: "A Session with the state of its Sandbox, which every Host that keeps Sandbox bindings reports, as deployed Hosts do.",
});

export const SharedSessionSchema = z.object({
  id: z.string(), title: z.string().optional(), workspaceId: z.string(),
  status: SessionStatusSchema, agent: z.object({ name: z.string() }), createdAt: DateTimeSchema,
}).openapi("SharedSession");

export const SessionListSchema = z
  .object({
    data: z.array(SessionSchema),
    has_more: z.boolean(),
    next_cursor: z.string().optional(),
  })
  .openapi("SessionList");

export const UserEventTypeSchema = z
  .enum(
    [
      "user.message",
      "user.interrupt",
      "user.tool_confirmation",
      "user.custom_tool_result",
      "user.define_outcome",
    ],
    {
      error: (issue) => `Unsupported event type: ${String(issue.input)}`,
    },
  )
  .openapi("UserEventType");

export const UserEventSchema = z
  .object({
    type: UserEventTypeSchema,
    data: z.unknown().openapi({
      description: "For user.message, use { content: [{ type: 'text', text: 'Hello' }] }; the flat { text: 'Hello' } form is also accepted. user.interrupt may use {}. Payloads for the other accepted event types are stored as supplied; their structure is not validated here.",
      example: { content: [{ type: "text", text: "Hello, agent!" }] },
    }),
  })
  .openapi("UserEvent");

export const StoredEventSchema = z
  .object({
    sessionId: z.string(),
    seq: z.number().int(),
    type: z.string(),
    data: z.unknown(),
    ts: DateTimeSchema,
    sessionThreadId: z.string(),
  })
  .openapi("StoredEvent");

export const EventListSchema = z
  .object({
    data: z.array(StoredEventSchema),
    has_more: z.boolean(),
  })
  .openapi("EventList");

export const TokenUsageSchema = z
  .object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    cache_read_tokens: z.number().int().nonnegative(),
    cache_write_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative(),
    cache_hit_rate: z.number().min(0).max(1).nullable().openapi({
      description:
        "cache_read_tokens / input_tokens; null when input_tokens is zero.",
    }),
  })
  .openapi("TokenUsage");

export const SessionUsageSchema = z
  .object({ usage: TokenUsageSchema })
  .openapi("SessionUsage");

const ApiKeyBaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: DateTimeSchema,
});

export const ApiKeyInfoSchema = ApiKeyBaseSchema.extend({
  revokedAt: DateTimeSchema.nullable().openapi({
    description: "Revocation time, or null while the key is active.",
  }),
  usage: TokenUsageSchema,
}).openapi("ApiKeyInfo");

export const ApiKeyCreateResultSchema = ApiKeyBaseSchema.extend({
  key: z.string().openapi({
    description: "Raw key returned once at creation time. Store it securely.",
  }),
}).openapi("ApiKeyCreateResult");

export const ApiKeyListSchema = z
  .object({
    data: z.array(ApiKeyInfoSchema),
    has_more: z.literal(false),
  })
  .openapi("ApiKeyList");

export const ApiKeyRevokedSchema = z
  .object({ type: z.literal("api_key_revoked"), id: z.string() })
  .openapi("ApiKeyRevoked");

export const WorkspaceArtifactSchema = z
  .object({
    path: z.string(),
    size: z.number().int().nonnegative(),
    updated_at: DateTimeSchema.nullable(),
  })
  .openapi("WorkspaceArtifact");

export const WorkspaceArtifactListSchema = z
  .object({ data: z.array(WorkspaceArtifactSchema) })
  .openapi("WorkspaceArtifactList");

export const DeletedSchema = z
  .object({ type: z.string(), id: z.string() })
  .openapi("DeletedResource");

export const WorkspaceFileReadSchema = z.object({
  path: z.string(),
  url: z.url().describe("Temporary read-only URL. Fetch without API credentials; request a new URL after expiry."),
  expiresIn: z.number().int().min(60).max(900),
  expiresAt: z.iso.datetime(),
  size: z.number().int().nonnegative(),
  contentType: z.string().describe("Resolved file MIME. Regional OSS endpoints preserve stored response metadata; a bound custom domain supports MIME overrides."),
  etag: z.string().optional(),
}).openapi("WorkspaceFileRead");

export const PathResultSchema = z
  .object({ path: z.string() })
  .openapi("PathResult");

export const SubagentSnapshotSchema = z.object({
  name: z.string().openapi({ description: "Role name the Child Session was created with. Later edits, renames or deletions of the Agent's roles never change it." }),
  model: z.string().optional().openapi({ description: "The role's fixed model, when it configured one; otherwise the child inherited the calling parent Turn model." }),
  thinking: z.string().optional().openapi({ description: "The role's fixed thinking level, when it configured one." }),
  system: z.string().optional().openapi({ description: "The role's own instructions, injected into this Child Session only." }),
}).openapi("SubagentSnapshot");
export const DelegationOriginSchema = z.object({ parentSessionId: z.string(), parentTurnId: z.string(), parentToolUseId: z.string(),
  subagent: SubagentSnapshotSchema.optional().openapi({ description: "Frozen role of this Child Session; absent for general-purpose and for records created before named roles existed." }) }).openapi("DelegationOrigin");
export const DelegationExecutionSchema = z.object({
  id: z.string(), childId: z.string(), callerSessionId: z.string(), callerTurnId: z.string(), callerToolUseId: z.string(),
  prompt: z.string(), mode: z.string(), status: z.string().openapi({ description: "Execution state; clients preserve unknown future states." }),
  turnId: z.string().optional(), model: z.string().optional(), thinking: z.string().optional(), maxSteps: z.number().int(),
  subagentType: z.string().optional().openapi({ description: "Role name, for query and display; absent for general-purpose and for records created before named roles existed. Always equals the frozen snapshot's name when both are present." }),
  subagent: SubagentSnapshotSchema.optional().openapi({ description: "The role configuration frozen when this execution's Child Session was created, read from the Child Session itself — never the Agent's current roles." }),
  effectiveConfig: z.object({
    model: z.string().optional().openapi({ description: "The model the execution actually ran with." }),
    modelSource: z.enum(["subagent", "parent", "override", "agent"]).optional().openapi({
      description: "How the model was chosen. New records write \"subagent\" (the Child Session's frozen role) or \"parent\" (inherited from the calling parent Turn). \"override\" and \"agent\" appear only on records accepted before named roles existed." }),
    thinking: z.string().optional().openapi({ description: "The thinking level the execution actually ran with. A caller's tool argument that a role's level replaced is never reported here." }),
    thinkingSource: z.enum(["subagent", "override", "agent", "model_default", "model-default"]).optional().openapi({
      description: "How the thinking level was chosen. New records write \"subagent\" (the Child Session's frozen role), \"override\" (the caller's tool argument), \"agent\" (the Agent's preference, adapted to the model) or \"model_default\". \"model-default\" is the legacy spelling found on older records and means the same as \"model_default\"." }),
    maxSteps: z.number().int().optional(),
  }).optional(),
  result: z.object({ status: z.string(), reason: z.string(), output: z.string(), trace: z.object({ sessionId: z.string(), turnId: z.string().optional(), afterSeq: z.number().optional() }) }).optional(),
  notificationStatus: z.string().optional(), createdAt: DateTimeSchema, updatedAt: DateTimeSchema,
  commands: z.array(z.object({ id: z.string(), executionId: z.string(), kind: z.string(), message: z.string(), status: z.string(), createdAt: DateTimeSchema, appliedEventSeq: z.number().optional(), callerSessionId: z.string(), callerTurnId: z.string(), callerToolUseId: z.string() })).optional(),
}).openapi("DelegationExecution");
export const DelegationListSchema = z.object({ data: z.array(DelegationExecutionSchema), has_more: z.boolean(), next_cursor: z.string().optional(), origin: DelegationOriginSchema.optional() }).openapi("DelegationList");
export const DelegationTraceSchema = z.object({
  execution: DelegationExecutionSchema, workspaceId: z.string(), data: z.array(StoredEventSchema),
  deltas: z.array(z.object({ type: z.string(), data: z.unknown(), turnId: z.string(), blockIndex: z.number(), attempt: z.number(), deltaId: z.string(), ts: DateTimeSchema })),
  has_more: z.boolean(), next_cursor: z.number(), usage: TokenUsageSchema,
}).openapi("DelegationTrace");
export const DelegationUsageSchema = z.object({ self: TokenUsageSchema, delegated: TokenUsageSchema, total: TokenUsageSchema, scope: z.string() }).openapi("DelegationUsage");

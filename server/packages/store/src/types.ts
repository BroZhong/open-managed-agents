/**
 * Runtimes an Agent can be created or updated with. Existing Agents may still
 * carry the retired claude-code or codex runtime; they are not migrated, and
 * their Turns end with an `unsupported_runtime` error.
 */
export const RUNTIMES = ["pi-agent", "mock"] as const;
export type Runtime = (typeof RUNTIMES)[number];
/** The provider-neutral Pi thinking levels an Agent, Session or role may name. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface AgentToolConfig {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

/**
 * A reference to a Host-reviewed MCP connection. Runtime command/URL details
 * are deliberately absent: the Host resolves them from its managed catalog on
 * every Turn, so an Agent definition can never smuggle in a Host command.
 */
export interface ManagedMcpServerRef {
  catalogId: string;
  name: string;
  description?: string;
}

/** Legacy persisted RDS entries remain readable while the console migrates them. */
export interface LegacyHttpMcpServerConfig {
  name: string;
  url: string;
  transport?: "sse" | "streamable-http";
  headers?: Record<string, string>;
}

export type AgentMcpServerConfig = ManagedMcpServerRef | LegacyHttpMcpServerConfig;

/**
 * Whether the Agent's Turns run in a Sandbox. What the Sandbox runs is its
 * Environment (`Agent.environmentId`, ADR-0024): the image and variables
 * that `sandbox.image` and `sandbox.env` used to set.
 */
export interface AgentSandboxConfig {
  enabled: boolean;
}

/**
 * A named role an Agent's main Session can delegate to with the Agent tool
 * (#362). Roles belong to the one Agent that lists them: they create no Agent
 * of their own and are never shared between Agents.
 */
export interface AgentSubagent {
  /** `^[a-z][a-z0-9_-]{0,63}$`, unique within the Agent, never `general-purpose`. */
  name: string;
  /** What the role is for; the main Session's only view of it (<= 300 chars). */
  description: string;
  /** A fixed model for the role; absent inherits the calling parent Turn's model. */
  model?: string;
  /** A fixed thinking level for the role; absent applies no role override. */
  thinking?: ThinkingLevel;
  /** The role's own system instructions; joined with the subagent base, never the parent's. */
  system?: string;
}

/**
 * The immutable copy of a role a Child Session was accepted with (#362),
 * persisted on its DelegationOrigin: later edits to the Agent's roles never
 * reach an existing child.
 */
export interface SubagentSnapshot {
  name: string;
  model?: string;
  thinking?: ThinkingLevel;
  system?: string;
}

/** The built-in child role every Agent can delegate to; naming no role runs it. */
export const GENERAL_PURPOSE_SUBAGENT = "general-purpose";

/** The role a Child Session runs: its frozen one, or the built-in when it has none. */
export function subagentRoleName(snapshot?: Pick<SubagentSnapshot, "name">): string {
  return snapshot?.name ?? GENERAL_PURPOSE_SUBAGENT;
}

/** Why a resume may not name a different role than the one its child was created with. */
export function subagentRoleMismatch(name: string): string {
  return `This Child Session was created as subagent_type "${name}"; resume it without subagent_type or with the same one.`;
}

export interface Agent {
  id: string;
  tenantId: string;
  name: string;
  /**
   * Optional human-readable description of the Agent, shown in the console
   * (cards, detail) to help people tell Agents apart. Purely informational:
   * it is NOT injected into the model context / prompt.
   */
  description?: string;
  model: string;
  thinking?: ThinkingLevel | null;
  system: string;
  runtime: Runtime;
  tools?: AgentToolConfig[];
  mcpServers?: AgentMcpServerConfig[];
  skills?: string[];
  sandbox?: AgentSandboxConfig;
  /** Named roles the Agent's main Session may delegate to (#362); absent: none. */
  subagents?: AgentSubagent[];
  /**
   * The Environment (ADR-0024) a new Session of the Agent runs in unless it
   * names another. Every Sandboxed Agent has one (`video-production` unless
   * it names another); only one that serves an image can be bound.
   */
  environmentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The Agent snapshot a Session stores. A non-Loop top-level Session reads the
 * Agent's current roles each Turn, so its snapshot omits them; a Child Session
 * uses its own frozen role from the DelegationOrigin. A Loop Session keeps the
 * roles as of its trigger (ADR-0007) and so is stored as it is.
 */
export function withoutSubagents(agent: Agent): Agent {
  const { subagents: _subagents, ...snapshot } = agent;
  return snapshot;
}

/**
 * The frozen copy of a role a Child Session is created with (#362): only the
 * fields the role actually configures, so a field added to the role later
 * never appears on an existing child.
 */
export function subagentSnapshot(role: Pick<AgentSubagent, "name" | "model" | "thinking" | "system">): SubagentSnapshot {
  return { name: role.name,
    ...(role.model ? { model: role.model } : {}),
    ...(role.thinking ? { thinking: role.thinking } : {}),
    ...(role.system ? { system: role.system } : {}) };
}

/**
 * A Workspace is the OSS-backed home of a Session's artifacts.
 *
 * There is only one kind of Workspace: a user-supplied ID is used as-is, and
 * an unspecified one is auto-created (same entity, just an auto-generated ID).
 * A Workspace belongs to a tenant. A Session binds exactly one Workspace
 * immutably at creation; a single Workspace may be bound by many Sessions
 * concurrently (collisions are the user's responsibility). See ADR-0002 §4.
 */
export interface Workspace {
  deletedAt?: Date;
  id: string;
  tenantId: string;
  /** Optional human-friendly name. Set at creation; not renamable (out of scope). */
  name?: string;
  createdAt: Date;
}

export type SessionStatus = "idle" | "waiting" | "running" | "terminated";

export interface Session {
  /** Session preference; null/absent follows the Agent on each new Turn. */
  thinking?: ThinkingLevel | null;
  deletedAt?: Date;
  id: string;
  tenantId: string;
  agentId: string;
  status: SessionStatus;
  /**
   * A truncated snapshot of the user's first message, set when that first
   * message arrives. Optional: historical sessions may have none. The console
   * shows `title ?? id`.
   */
  title?: string;
  /** Snapshot of the Agent at session creation time */
  agent: Agent;
  /** The Workspace this Session is bound to. Immutable after creation. */
  workspaceId: string;
  /**
   * The Environment its Sandboxes are created from, frozen at creation
   * (ADR-0024): the one the creation named, otherwise its Agent's then. A
   * Child Session has its parent's; a Loop's Session its Agent's at trigger
   * time. Absent only for a Session whose Agent ran without a Sandbox.
   */
  environmentId?: string;
  /** Set only for Sessions automatically created by a Loop trigger. */
  loopId?: string;
  delegation?: import("./interfaces/delegation-store.js").DelegationOrigin;
  createdAt: Date;
  updatedAt: Date;
  terminatedAt?: Date;
}

/**
 * An Agent-owned recurring instruction. Each trigger creates a fresh Session;
 * prior Loop Sessions remain immutable history under the same Loop.
 */
export interface Loop {
  id: string;
  tenantId: string;
  agentId: string;
  name: string;
  description?: string;
  prompt: string;
  intervalMinutes: number;
  enabled: boolean;
  nextRunAt: Date;
  lastRunAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface LoopDispatch {
  loop: Loop;
  session: Session;
}

export interface StoredEvent {
  sessionId: string;
  seq: number;
  type: string;
  data: unknown;
  ts: Date;
  sessionThreadId: string;
}

/** Aggregated, provider-neutral token accounting over durable model spans. */
export interface TokenUsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cacheHitRate: number | null;
}

export interface ApiKey {
  id: string;
  tenantId: string;
  name: string;
  keyHash: string;
  prefix: string;
  createdAt: Date;
  /** Revoked keys remain listable so their historical usage stays attributable. */
  revokedAt?: Date;
}

export interface User {
  id: string;
  username: string;
  passwordHash: string;
  tenantId: string;
  createdAt: Date;
}

export interface PaginatedResult<T> {
  data: T[];
  hasMore: boolean;
}

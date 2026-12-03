import type { Agent, AgentSubagent, PaginatedResult } from "../types.js";

export interface AgentStoreListOpts {
  limit?: number;
  cursor?: string;
}

export interface AgentStoreCreateInput {
  tenantId: string;
  name: string;
  description?: string;
  model: string;
  thinking?: import("../types.js").ThinkingLevel | null;
  system: string;
  runtime: Agent["runtime"];
  tools?: Agent["tools"];
  mcpServers?: Agent["mcpServers"];
  skills?: Agent["skills"];
  sandbox?: Agent["sandbox"];
  subagents?: AgentSubagent[];
  environmentId?: string;
}

export interface AgentStoreUpdateInput {
  name?: string;
  description?: string;
  model?: string;
  thinking?: import("../types.js").ThinkingLevel | null;
  system?: string;
  runtime?: Agent["runtime"];
  tools?: Agent["tools"];
  mcpServers?: Agent["mcpServers"];
  skills?: Agent["skills"];
  sandbox?: Agent["sandbox"];
  /** Replaces every role; `[]` clears them. Omitted = unchanged. */
  subagents?: AgentSubagent[];
  /** Null unbinds the Agent's Environment. */
  environmentId?: string | null;
}

export interface AgentStoreUpdateOptions {
  /**
   * Optimistic concurrency on the Agent's version: apply the update only if
   * the row's `updatedAt` still equals this value (compared at millisecond
   * precision); otherwise change nothing and throw `AgentConflictError`.
   * Omit for an unconditional update.
   */
  expectedUpdatedAt?: Date;
}

export interface AgentStore {
  create(input: AgentStoreCreateInput): Promise<Agent>;
  getById(id: string): Promise<Agent | null>;
  list(tenantId: string, opts?: AgentStoreListOpts): Promise<PaginatedResult<Agent>>;
  /** Null when the Agent does not exist; `AgentConflictError` when `options.expectedUpdatedAt` lost. */
  update(id: string, input: AgentStoreUpdateInput, options?: AgentStoreUpdateOptions): Promise<Agent | null>;
  delete(id: string): Promise<boolean>;
  /** Whether any of the Tenant's Agents is bound to the Environment (ADR-0024: it cannot be deleted then). */
  usesEnvironment(tenantId: string, environmentId: string): Promise<boolean>;
}

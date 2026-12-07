import type { SessionDelta, SessionEvent, SubagentSnapshot } from "@/lib/types";
import type { TokenUsageResponse } from "@/lib/token-usage";

/** `effectiveConfig.modelSource`; `override`/`agent` appear on legacy records only. */
export type DelegationModelSource = "subagent" | "parent" | "override" | "agent";
/** `effectiveConfig.thinkingSource`; `model-default` is the legacy spelling of `model_default`. */
export type DelegationThinkingSource = "subagent" | "override" | "agent" | "model_default" | "model-default";

/** The resolved configuration an execution actually ran with (#362 §3). */
export interface DelegationEffectiveConfig {
  model?: string;
  modelSource?: DelegationModelSource | (string & {});
  thinking?: string;
  thinkingSource?: DelegationThinkingSource | (string & {});
  maxSteps?: number;
}

export interface DelegationExecution {
  id: string;
  childId: string;
  callerSessionId: string;
  callerTurnId: string;
  callerToolUseId: string;
  prompt: string;
  mode: string;
  status: string;
  turnId?: string;
  /** The recorded model; prefer `effectiveConfig.model` for what actually ran. */
  model?: string;
  /** The recorded thinking request; prefer `effectiveConfig.thinking` for what actually ran. */
  thinking?: string;
  maxSteps: number;
  /** Role name index; absent for general-purpose and historical records. */
  subagentType?: string;
  /** The role configuration frozen onto the Child Session at creation time. */
  subagent?: SubagentSnapshot;
  effectiveConfig?: DelegationEffectiveConfig;
  result?: { status: string; reason: string; output: string };
  notificationStatus?: string;
  commands?: Array<{ id: string; executionId: string; kind: string; message: string; status: string; createdAt: string; appliedEventSeq?: number; callerSessionId?: string; callerTurnId?: string; callerToolUseId?: string }>;
  createdAt: string;
  updatedAt: string;
}
export interface DelegationOrigin {
  parentSessionId: string;
  parentTurnId: string;
  parentToolUseId: string;
  /** The role the Child Session was created with; absent for general-purpose and legacy records. */
  subagent?: SubagentSnapshot;
}
export interface DelegationList {
  data: DelegationExecution[];
  has_more: boolean;
  next_cursor?: string;
  origin?: DelegationOrigin;
}
export interface ExecutionTrace {
  execution: DelegationExecution;
  data: SessionEvent[];
  deltas: SessionDelta[];
  has_more: boolean;
  next_cursor?: number;
  usage: TokenUsageResponse;
  workspaceId: string;
}
export function executionActive(status: string): boolean {
  return !["completed", "failed", "interrupted", "budget_exhausted", "recovery_required"].includes(status);
}
export function executionPath(sessionId: string, executionId: string): string {
  return `/v1/sessions/${encodeURIComponent(sessionId)}/delegations/${encodeURIComponent(executionId)}/events`;
}
export function executionLink(execution: DelegationExecution): string {
  return `/sessions/${encodeURIComponent(execution.childId)}/executions/${encodeURIComponent(execution.id)}`;
}

/**
 * Human copy for how an execution got its model. The raw enum strings are an
 * API detail and never rendered; an unrecognised value falls back to a neutral
 * label rather than exposing it.
 */
export function modelSourceLabel(source?: string): string | undefined {
  if (!source) return undefined;
  switch (source) {
    case "subagent": return "Role configuration";
    case "parent": return "Inherited from parent session";
    case "override": return "Set by caller";
    case "agent": return "Agent default";
    default: return "Unknown source";
  }
}

/** Human copy for how an execution got its thinking level. */
export function thinkingSourceLabel(source?: string): string | undefined {
  if (!source) return undefined;
  switch (source) {
    case "subagent": return "Role configuration";
    case "override": return "Set by caller";
    case "agent": return "Agent default";
    case "model_default":
    case "model-default": return "Model default";
    default: return "Unknown source";
  }
}

/** A delegation's role name: the query index, else the frozen snapshot. */
export function delegationRoleName(execution: Pick<DelegationExecution, "subagentType" | "subagent">): string | undefined {
  return execution.subagentType || execution.subagent?.name || undefined;
}

/** The model an execution actually ran with, and its human-readable source. */
export function delegationModelLabel(
  execution: Pick<DelegationExecution, "model" | "effectiveConfig">,
): { value?: string; source?: string } {
  const config = execution.effectiveConfig;
  if (config?.model) return { value: config.model, source: modelSourceLabel(config.modelSource) };
  return { value: execution.model || undefined, source: undefined };
}

/**
 * The thinking level an execution actually ran with, and its source. Only
 * `effectiveConfig` proves an effective value. Before a Turn resolves one, the
 * recorded `thinking` is the level the execution will run with — the role's
 * pinned level when the snapshot sets it, else the caller's argument — so it
 * is shown as `configured`, never as the effective value and never described
 * as a request the Host later replaced.
 */
export function delegationThinkingLabel(
  execution: Pick<DelegationExecution, "thinking" | "effectiveConfig" | "subagent">,
): { value?: string; source?: string; configured?: { value: string; source: string } } {
  const config = execution.effectiveConfig;
  if (config?.thinking) {
    const source = thinkingSourceLabel(config.thinkingSource);
    return { value: config.thinking, ...(source ? { source } : {}) };
  }
  const configured = execution.thinking || execution.subagent?.thinking;
  if (!configured) return {};
  const fromRole = execution.subagent?.thinking === configured;
  return { configured: { value: configured, source: fromRole ? "Role configuration" : "Set by caller" } };
}

export interface SessionEvent {
  seq: number;
  type: string;
  data: unknown;
  ts: string;
}

/** A transient output increment for the active Turn; never durable history. */
export interface OutputBlockRef {
  turnId: string;
  blockIndex: number;
}

export interface SessionDelta extends OutputBlockRef {
  type: string;
  data: unknown;
  ts: string;
  deltaId?: string;
  /**
   * Claim generation of the attempt that streamed it. Attempts of one input
   * share the Turn; only the highest attempt's Deltas are shown. Absent counts
   * as the earliest attempt.
   */
  attempt?: number;
}

/** A single file in a session's Workspace, as listed by the Host proxy. */
export interface WorkspaceFile {
  path: string;
  size: number;
  updated_at: string | null;
}

export interface UserMessageEvent extends SessionEvent {
  type: "user.message";
  data: { content: Array<{ type: "text"; text: string }> };
}

export interface AgentMessageEvent extends SessionEvent {
  type: "agent.message";
  data: {
    content: Array<{ type: "text"; text: string }>;
    /**
     * Why the runtime stopped producing this message. Absent means it finished
     * normally; `"aborted"` marks the half-written output of an Interrupted Turn.
     */
    stopReason?: string;
  };
}

export interface AgentMessageStreamStartEvent extends SessionEvent {
  type: "agent.message_stream_start";
  data: Record<string, never>;
}

export interface AgentMessageChunkEvent extends SessionEvent {
  type: "agent.message_chunk";
  data: { text: string };
}

export interface AgentThinkingEvent extends SessionEvent {
  type: "agent.thinking";
  data: { text: string };
}

export interface AgentThinkingStreamStartEvent extends SessionEvent {
  type: "agent.thinking_stream_start";
  data: Record<string, never>;
}

export interface AgentThinkingChunkEvent extends SessionEvent {
  type: "agent.thinking_chunk";
  data: { text: string };
}

export interface AgentToolUseEvent extends SessionEvent {
  type: "agent.tool_use";
  data: { toolUseId: string; name: string; input: unknown };
}

export interface AgentToolResultEvent extends SessionEvent {
  type: "agent.tool_result";
  data: { toolUseId: string; content: unknown; isError?: boolean };
}

export interface SessionStatusRunningEvent extends SessionEvent {
  type: "session.status_running";
  data: Record<string, never>;
}

export interface SessionStatusIdleEvent extends SessionEvent {
  type: "session.status_idle";
  data: Record<string, never>;
}

/** A Turn that ended because of an Interrupt rather than by the Agent finishing. */
export interface SessionTurnAbortedEvent extends SessionEvent {
  type: "session.turn_aborted";
  data: { turnId: string };
}

export interface SessionErrorEvent extends SessionEvent {
  type: "session.error";
  /** The Turn the error ends; logs written before errors named it lack it. */
  data: { turnId?: string; error: { message: string; code?: string } };
}

export interface AgentToolUseInputStreamStartEvent extends SessionEvent {
  type: "agent.tool_use_input_stream_start";
  data: { toolUseId: string; name: string };
}

export interface AgentToolUseInputChunkEvent extends SessionEvent {
  type: "agent.tool_use_input_chunk";
  data: { toolUseId: string; delta: string };
}

export interface AgentMcpToolUseEvent extends SessionEvent {
  type: "agent.mcp_tool_use";
  data: { toolUseId: string; name: string; input: unknown; serverName: string };
}

export interface SpanModelRequestEndEvent extends SessionEvent {
  type: "span.model_request_end";
  data: {
    usage: {
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    };
  };
}

export type TypedSessionEvent =
  | UserMessageEvent
  | AgentMessageEvent
  | AgentMessageStreamStartEvent
  | AgentMessageChunkEvent
  | AgentThinkingEvent
  | AgentThinkingStreamStartEvent
  | AgentThinkingChunkEvent
  | AgentToolUseEvent
  | AgentToolResultEvent
  | AgentToolUseInputStreamStartEvent
  | AgentToolUseInputChunkEvent
  | AgentMcpToolUseEvent
  | SessionStatusRunningEvent
  | SessionStatusIdleEvent
  | SessionTurnAbortedEvent
  | SessionErrorEvent
  | SpanModelRequestEndEvent;

/**
 * A thinking intensity the Pi runtime accepts — the same enum the Agent, a
 * Session override and a subagent role all name.
 */
export type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

/**
 * One named role an Agent can delegate to through its `Agent` tool (#362).
 * Roles belong to the Agent's configuration; they are not top-level Agents.
 */
export interface AgentSubagent {
  /** Role identifier, unique within the Agent. */
  name: string;
  /** Purpose text, shown only so the main session can discover the role. */
  description: string;
  /** A catalog or tenant Model Provider model; absent inherits the calling parent Turn model. */
  model?: string;
  /** Absent means no role override; the caller's request or the Agent/model default applies. */
  thinking?: ThinkingLevel;
  /** Role-only system instructions; never merged with the Agent's system or Agent Files. */
  system?: string;
}

/**
 * The role configuration frozen onto a Child Session when it was created. It is
 * authoritative for that Child forever, whatever the Agent's roles say now.
 */
export interface SubagentSnapshot {
  name: string;
  model?: string;
  thinking?: ThinkingLevel;
  system?: string;
}

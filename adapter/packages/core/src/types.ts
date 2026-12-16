import type { TurnJournalPort } from "./interface.js";
import type { ToolExecutor } from "./tool-executor.js";

// ─── Content blocks ──────────────────────────────────────────────────────────

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ImageBlock {
  type: "image";
  source: {
    type: "base64";
    mediaType: string;
    data: string;
  };
}

export type ContentBlock = TextBlock | ImageBlock;

// ─── Tool / MCP config ───────────────────────────────────────────────────────

export interface ToolConfig {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface HttpMcpServerConfig {
  name: string;
  url: string;
  transport?: "sse" | "streamable-http";
  headers?: Record<string, string>;
}

export interface StdioMcpServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export type McpServerConfig = HttpMcpServerConfig | StdioMcpServerConfig;

// ─── User message ────────────────────────────────────────────────────────────

export interface UserMessage {
  role: "user";
  source?: "subagent_result" | "delegation";
  content: ContentBlock[];
}

/**
 * Prompt metadata for an equipped Skill whose body lives inside the sandbox.
 * `path` is the sandbox-visible `SKILL.md` path the model can open through the
 * injected read tool; the Adapter must never try to resolve it on the Host.
 */
export interface SkillDescriptor {
  name: string;
  description: string;
  path: string;
}

// ─── Adapter input ───────────────────────────────────────────────────────────

/** Host-bound authority; identity and persistence never come from model arguments. */
export interface SubagentCallContext {
  toolUseId: string;
  signal?: AbortSignal;
}

export interface HostSubagentCapability {
  /** Current Host limit for one delegated execution, including resumes. */
  readonly maxModelSteps: number;
  delegate(input: {
    prompt: string;
    resume?: string;
    /**
     * A named role of the calling Agent (`<available_subagents>`), or
     * `general-purpose`. The Host resolves it: an unknown role on a new child
     * is a tool error and creates nothing.
     */
    subagentType?: string;
    runInBackground: boolean;
    thinking?: string;
  }, context: SubagentCallContext): Promise<unknown>;
  getResult(input: { childId: string; executionId?: string; wait: boolean }, context: SubagentCallContext): Promise<unknown>;
  steer(input: { childId: string; executionId?: string; message: string }, context: SubagentCallContext): Promise<unknown>;
}

export interface DelegationInstruction {
  id: string;
  message: string;
}

export interface AdapterExecution {
  isChild?: boolean;
  /** Model loop steps, not OMA Turns. Children default to 30; maximum 1000. */
  maxModelSteps?: number;
  thinking?: string;
  /**
   * Why `thinking` is set: the Child Session's frozen role configuration
   * (`subagent`) or the caller's tool argument (`override`, the default). The
   * Adapter records it as the resolved level's source, so a role-pinned level
   * is never reported as a caller override.
   */
  thinkingSource?: "subagent" | "override";
  /** Persist the actual configuration under the execution lease before starting Pi. */
  onResolved?(config: {
    model: string;
    thinking: string;
    modelSource?: string;
    thinkingSource: string;
  }): Promise<void>;
  steering?: {
    /**
     * Persist the instruction's canonical history before returning it here.
     * That record is its acknowledgement, not an assertion that the model has
     * understood it; restart reads the same history.
     */
    takePending(): Promise<DelegationInstruction[]>;
  };
}

/** Where a continued Turn picks up, counted from what its earlier attempts committed. */
export interface AdapterResume {
  /** Model requests the Turn already made; they count against `maxModelSteps`. */
  completedModelSteps: number;
  /**
   * blockIndex of this attempt's first output block: the highest blockIndex
   * the Turn committed plus one. The Adapter numbers its Deltas and Complete
   * Events from here.
   */
  blockBase: number;
}

export interface AdapterInput {
  sessionId: string;
  turnId: string;
  message: UserMessage;
  agent: {
    model: string;
    thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
    system: string;
    tools?: ToolConfig[];
    mcpServers?: McpServerConfig[];
    skills?: string[];
    /**
     * Assembled instruction text the runtime should append to its system
     * prompt, in order (e.g. an Agent's Files). Per-call injection only — the
     * Host decides what to inject on each `run()`; the Adapter forwards it and
     * never stores it (ADR-0002: the Adapter is a pure translator). When
     * absent, no instructions are appended.
     */
    appendSystemPrompt?: string[];
    /**
     * Host-materialized directories of equipped Skills (each a folder with a
     * `SKILL.md`) for the runtime to load natively. Per-call injection only —
     * the Host materializes and cleans these up; the Adapter only points the
     * runtime's resource loader at them. When absent, no Skills are loaded.
     */
    skillPaths?: string[];
    /**
     * Already-resolved metadata for Skills installed in the sandbox. Required by
     * runtimes that replace native tools with a Host-injected ToolExecutor:
     * those runtimes format the available-Skills prompt from these descriptors
     * and leave the bodies in the sandbox for the read tool to load.
     */
    skillDescriptors?: SkillDescriptor[];
  };
  history: SessionEvent[];
  /** Durable identity of the promoted input, used to pair native/runtime history. */
  inputEventId?: string;
  /**
   * The Turn attempt's only write entry (ADR-0020). The Adapter records every
   * Complete Event and emits every Delta through it, and flushes before each
   * tool execution and each model request.
   */
  journal: TurnJournalPort;
  /**
   * Continue a Turn an earlier attempt started instead of prompting `message`.
   * `history` then ends with what the Turn already committed, with a durable
   * result for every tool call; its last message is never a final answer.
   * Absent when `message` is prompted: a new Turn, or one whose earlier
   * attempts never committed the input into its native history. Such a Turn
   * starts at model step 0 and blockIndex 0, after whatever `history` holds.
   */
  resume?: AdapterResume;
  subagents?: HostSubagentCapability;
  execution?: AdapterExecution;
  constraints?: {
    timeoutSeconds?: number;
    sandbox?: "none" | "read-only" | "workspace-write" | "full-access";
  };
  /**
   * Per-call injected executor for tool calls (ADR-0002 §2). This is the
   * single seam between the pure Adapter and infrastructure. It is passed
   * on every `run()` call — never held as Adapter constructor state, never a
   * shared mutable registry — so concurrent sessions cannot bleed into each
   * other's executor. The Adapter treats it as an abstract command/file
   * executor and does not know what backs it (temp dir, sandbox, ...).
   *
   * When absent, an Adapter falls back to whatever tool execution its
   * underlying agent runtime provides on its own.
   */
  toolExecutor?: ToolExecutor;
  /**
   * The router's per-turn abort signal (issue #84). The Adapter wires it to its
   * runtime's **native** cancel (e.g. Pi's `AgentSession.abort()`) so that a
   * user interrupt can unwedge a hung turn whose tool exec never returns, and
   * run() settles. The Host waits only briefly for that after an abort, then
   * revokes the journal. Pure passthrough of the runtime's own cancel; no
   * timeout/watchdog is introduced. Absent ⇒ no native cancel is wired.
   */
  signal?: AbortSignal;
  /**
   * The Host's request that the Adapter stop the Turn before its next model
   * request, so that another Runner continues it (#254): a Runner shutting
   * down hands its Turns over. Unlike `signal` it cancels nothing: running
   * tools finish and their results are recorded and flushed as usual. At the
   * next model request gate the Adapter flushes, sends no request, records
   * nothing more and returns `"stopped"`. A Turn that finishes without another
   * request returns `"finished"`.
   */
  stopRequest?: AbortSignal;
}

// ─── Base event ──────────────────────────────────────────────────────────────

interface BaseEvent {
  id: string;
  timestamp: string;
}

/**
 * Versioned runtime records are opaque to the Host; the Pi Adapter validates
 * and replays them. Records written before the Pi 1.10 upgrade carry
 * `pi@0.83.0` and remain readable.
 */
export type PiContextSdk = "pi@0.83.0" | "pi@1.10.0";

/** Versioned runtime records are opaque to the Host; the Pi Adapter validates/replays them. */
export interface AgentContextStartEvent extends BaseEvent {
  type: "agent.context_start";
  sdk: PiContextSdk;
  turnId: string;
  inputEventId?: string;
  /**
   * The model and thinking level this attempt runs with, as the runtime
   * resolved them (`provider/id`, a level the model supports). The Host runs
   * every later attempt of the Turn with the first attempt's, so editing the
   * Agent or the Session mid-Turn changes only later Turns.
   */
  model: string;
  thinking: string;
}

export interface AgentContextEntryEvent extends BaseEvent {
  type: "agent.context_entry";
  sdk: PiContextSdk;
  turnId: string;
  inputEventId?: string;
  entry: unknown;
  /** Native content is authoritative; selectors preserve the existing display protocol. */
  presentation?: { version: 1; blocks: Array<{ type: string; index?: number; blockIndex?: number; streamIndex?: number; serverName?: string; name?: string; unexecuted?: "aborted" | "error" }> };
  compactionId?: string;
  tokensBeforeSource?: "usage" | "estimate";
  reason?: "manual" | "threshold" | "overflow";
}

/** Latest runtime context snapshot, not cumulative token billing. */
export interface AgentContextUsageEvent extends BaseEvent {
  type: "agent.context_usage";
  turnId: string;
  model: string;
  contextWindow: number | null;
  tokens: number | null;
  /** SDK usage plus estimated tail, or a text estimate without valid usage. */
  source: "sdk" | "estimate" | "unknown";
}

export interface AgentCompactionEvent extends BaseEvent {
  type: "agent.compaction";
  compactionId: string;
  status: "started" | "retrying" | "completed" | "failed" | "cancelled";
  reason: "manual" | "threshold" | "overflow";
  summary?: string;
  tokensBefore?: number;
  estimatedTokensAfter?: number;
  usage?: unknown;
  willRetry?: boolean;
  errorMessage?: string;
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
}

// ─── Lifecycle events ────────────────────────────────────────────────────────

export interface SessionStatusRunningEvent extends BaseEvent {
  type: "session.status_running";
}

export interface SessionStatusIdleEvent extends BaseEvent {
  type: "session.status_idle";
}

export interface SessionErrorEvent extends BaseEvent {
  type: "session.error";
  error: {
    message: string;
    code: string;
  };
}

export type LifecycleEvent =
  | SessionStatusRunningEvent
  | SessionStatusIdleEvent
  | SessionErrorEvent;

// ─── Span events ─────────────────────────────────────────────────────────────

export interface SpanModelRequestStartEvent extends BaseEvent {
  type: "span.model_request_start";
  model: string;
}

export interface SpanModelFirstTokenEvent extends BaseEvent {
  type: "span.model_first_token";
}

/**
 * Provider-neutral token accounting for one model request.
 *
 * `inputTokens` is the complete prompt input, including cache reads/writes.
 * The cache fields are subsets of that input total, which keeps
 * `cacheReadTokens / inputTokens` meaningful across providers.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface SpanModelRequestEndEvent extends BaseEvent {
  type: "span.model_request_end";
  usage: TokenUsage;
}

/**
 * A Skill Install the Host runs into the Turn's Sandbox (ADR-0022). The Host
 * writes its start and its end, an Adapter never does; a skipped install
 * writes neither. `installId` pairs the two.
 */
export interface SpanSkillsInstallStartEvent extends BaseEvent {
  type: "span.skills_install_start";
  installId: string;
  /** The Skill Set version being installed. */
  setHash: string;
  /** Skills in the Skill Set. */
  skills: number;
}

export interface SpanSkillsInstallEndEvent extends BaseEvent {
  type: "span.skills_install_end";
  installId: string;
  setHash: string;
  skills: number;
  /**
   * `installed`: the Sandbox holds the Set and its binding records it.
   * `failed`: `stage` and `reason` say where and why; nothing is recorded.
   * `aborted`: the Turn stopped waiting for it first, as `reason` says. An
   * install its Turn cancelled (an Interrupt) records nothing; one whose
   * attempt stopped (a lost Runner), ended by the attempt that took the Turn
   * over, may still have finished.
   */
  outcome: "installed" | "failed" | "aborted";
  /** Absent when the attempt that took the Turn over ends the span. */
  durationMs?: number;
  /** Bundles the Sandbox downloaded, the others it already held, and their zip bytes: installed only. */
  downloaded?: number;
  bytes?: number;
  stage?: string;
  reason?: string;
}

/**
 * One preparation of the Turn's Sandbox (ADR-0023): at Turn start,
 * connecting to the Sandbox a Ready binding records and verifying its mount,
 * beside the model's first request; for a tool, bringing the binding to Ready
 * (connect, wait for another Turn's create, reconcile, create) and verifying
 * the mount. The Host writes its start and its end, an Adapter never does; a
 * Turn whose binding is Cold and that uses no tool writes neither.
 * `prepareId` pairs the two.
 */
export interface SpanSandboxPrepareStartEvent extends BaseEvent {
  type: "span.sandbox_prepare_start";
  prepareId: string;
  /**
   * The Session's Environment and the image a claim would use (ADR-0024);
   * absent when the Session has none, or it serves no image.
   */
  environmentId?: string;
  image?: string;
}

export interface SpanSandboxPrepareEndEvent extends BaseEvent {
  type: "span.sandbox_prepare_end";
  prepareId: string;
  /**
   * `ready`: `sandboxId` is connected and its mount verified.
   * `deferred`: the Turn-start connect found no Sandbox to connect (the
   * recorded one is gone, or the binding moved on); the first tool brings
   * the binding to Ready.
   * `failed`: a Sandbox unavailability; `code` is the one the tools that
   * waited for it carry in their results' details.
   * `aborted`: the Turn stopped waiting for it first, as `reason` says.
   */
  outcome: "ready" | "deferred" | "failed" | "aborted";
  /** Absent when the attempt that took the Turn over ends the span. */
  durationMs?: number;
  sandboxId?: string;
  /** `failed` only: `sandbox_unavailable` or `sandbox_creating`. */
  code?: string;
  reason?: string;
  /** Safe preparation failure classification; never raw provider diagnostics. */
  diagnostic?: { stage: string; category: string; durationMs: number };
  /**
   * As the start's (ADR-0024); for `ready`, what `sandboxId` was created
   * with: the claim's Environment and image, or for a Sandbox it reused the
   * binding's record (absent when not recorded).
   */
  environmentId?: string;
  image?: string;
  /**
   * `ready` after a preparation that claimed `sandboxId` from the Warm Pool
   * only. `swapped`: whether the claim replaced the warm Sandbox's container
   * with `image` in place (absent when unobserved). `claimMs`: how long the
   * claim took.
   */
  swapped?: boolean;
  claimMs?: number;
}

export type SpanEvent =
  | SpanModelRequestStartEvent
  | SpanModelFirstTokenEvent
  | SpanModelRequestEndEvent
  | SpanSkillsInstallStartEvent
  | SpanSkillsInstallEndEvent
  | SpanSandboxPrepareStartEvent
  | SpanSandboxPrepareEndEvent;

// ─── Canonical agent events ──────────────────────────────────────────────────

/** A Complete Event that replaces the Deltas of one streamed output block. */
interface StreamedBlockEvent extends BaseEvent {
  /** Output block within the Turn; equals the blockIndex its Deltas carried. */
  blockIndex?: number;
}

export interface AgentMessageEvent extends StreamedBlockEvent {
  type: "agent.message";
  content: ContentBlock[];
  /**
   * Origin model metadata for this assistant turn (ADR-0003). Optional so
   * existing producers/persisted events remain valid; when a runtime knows
   * which model produced the message it records the provider/api/model here so
   * a later per-turn history rebuild can keep tool-call ids byte-stable for
   * same-model turns and normalize only across a model switch. Absent for
   * legacy events — the worst case is a safe cross-model normalization pass.
   */
  provider?: string;
  api?: string;
  model?: string;
  /**
   * Why the runtime stopped producing this message. Optional, like the model
   * metadata above: absent means the message finished normally, so existing
   * producers and persisted events keep their meaning. A runtime that knows the
   * message was cut short records `"aborted"` (a user Interrupt) or `"error"`
   * here, which is what makes an Interrupted Turn's half-written text a durable
   * Complete Event that the frontend can mark and a history rebuild can drop
   * from the model's context.
   */
  stopReason?: string;
}

export interface AgentThinkingEvent extends StreamedBlockEvent {
  type: "agent.thinking";
  text: string;
}

export interface AgentToolUseEvent extends StreamedBlockEvent {
  type: "agent.tool_use";
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
  inputIncomplete?: boolean;
  rawInput?: string;
  provider?: string;
  api?: string;
  model?: string;
}

export interface AgentToolResultEvent extends BaseEvent {
  type: "agent.tool_result";
  toolUseId: string;
  name?: string;
  content: ContentBlock[];
  isError?: boolean;
}

export interface AgentMcpToolUseEvent extends StreamedBlockEvent {
  type: "agent.mcp_tool_use";
  toolUseId: string;
  serverName: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AgentMcpToolResultEvent extends BaseEvent {
  type: "agent.mcp_tool_result";
  toolUseId: string;
  serverName: string;
  content: ContentBlock[];
  isError?: boolean;
}

export type CanonicalEvent =
  | AgentMessageEvent
  | AgentThinkingEvent
  | AgentToolUseEvent
  | AgentToolResultEvent
  | AgentMcpToolUseEvent
  | AgentMcpToolResultEvent;

// ─── Streaming agent events ──────────────────────────────────────────────────

export interface AgentMessageStreamStartEvent extends BaseEvent {
  type: "agent.message_stream_start";
}

export interface AgentMessageChunkEvent extends BaseEvent {
  type: "agent.message_chunk";
  text: string;
}

export interface AgentMessageStreamEndEvent extends BaseEvent {
  type: "agent.message_stream_end";
}

export interface AgentThinkingStreamStartEvent extends BaseEvent {
  type: "agent.thinking_stream_start";
}

export interface AgentThinkingChunkEvent extends BaseEvent {
  type: "agent.thinking_chunk";
  text: string;
}

export interface AgentThinkingStreamEndEvent extends BaseEvent {
  type: "agent.thinking_stream_end";
}

export interface AgentToolUseInputStreamStartEvent extends BaseEvent {
  type: "agent.tool_use_input_stream_start";
  toolUseId: string;
  name: string;
}

export interface AgentToolUseInputChunkEvent extends BaseEvent {
  type: "agent.tool_use_input_chunk";
  toolUseId: string;
  delta: string;
}

export interface AgentToolUseInputStreamEndEvent extends BaseEvent {
  type: "agent.tool_use_input_stream_end";
  toolUseId: string;
}

export type StreamEvent =
  | AgentMessageStreamStartEvent
  | AgentMessageChunkEvent
  | AgentMessageStreamEndEvent
  | AgentThinkingStreamStartEvent
  | AgentThinkingChunkEvent
  | AgentThinkingStreamEndEvent
  | AgentToolUseInputStreamStartEvent
  | AgentToolUseInputChunkEvent
  | AgentToolUseInputStreamEndEvent;

// ─── Union ───────────────────────────────────────────────────────────────────

export type SessionEvent =
  | AgentContextStartEvent
  | AgentContextEntryEvent
  | AgentContextUsageEvent
  | AgentCompactionEvent
  | LifecycleEvent
  | SpanEvent
  | CanonicalEvent
  | StreamEvent;

/** An event an Adapter records durably: anything but a Delta. */
export type DurableEvent = Exclude<SessionEvent, StreamEvent>;

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Link } from "react-router";
import { useExecutionTrace } from "@/lib/hooks/use-delegations";
import { processEventsToMessages } from "@/lib/conversation-projection";
import { tokenUsageFromResponse } from "@/lib/token-usage";
import { TokenUsageMetrics } from "@/components/token-usage-metrics";
import { ToolCard } from "@/components/tool-card";
import { delegationModelLabel, delegationRoleName, delegationThinkingLabel, type DelegationExecution } from "@/lib/delegations";
import { thinkingLevelLabel } from "@/lib/hooks/use-thinking-options";
import type { SubagentSnapshot } from "@/lib/types";

/** One line describing the role configuration frozen onto the Child Session. */
function snapshotSummary(snapshot: SubagentSnapshot): string {
  return [
    snapshot.model ? `Pinned model ${snapshot.model}` : "Inherits parent model",
    snapshot.thinking ? `thinking ${thinkingLevelLabel(snapshot.thinking)}` : "thinking not overridden",
    snapshot.system ? "role instructions" : "no role instructions",
  ].join(" · ");
}

/**
 * The role, model and thinking this execution actually ran with. Everything
 * shown comes from the delegation record — the frozen snapshot, never the
 * Agent's current roles — and a field the record lacks is left out rather
 * than guessed.
 */
function ExecutionConfiguration({ execution }: { execution: DelegationExecution }) {
  const role = delegationRoleName(execution);
  const snapshot = execution.subagent;
  const model = delegationModelLabel(execution);
  const thinking = delegationThinkingLabel(execution);
  if (!role && !model.value && !thinking.value && !thinking.configured) return null;
  return <section aria-label="Execution configuration" className="space-y-2 rounded-lg border border-[var(--color-border)] p-3 text-xs">
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
      {role && <>
        <dt className="text-[var(--color-fg-subtle)]">Role</dt>
        <dd className="min-w-0 space-y-0.5">
          <span className="font-mono font-semibold">{role}</span>
          <p className="text-[var(--color-fg-muted)]">{snapshot ? snapshotSummary(snapshot) : "The frozen role configuration is not available for this record."}</p>
        </dd>
      </>}
      {model.value && <>
        <dt className="text-[var(--color-fg-subtle)]">Model</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="break-all">{model.value}</span>
          {model.source && <span className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 text-[var(--color-fg-muted)]">{model.source}</span>}
        </dd>
      </>}
      {thinking.value && <>
        <dt className="text-[var(--color-fg-subtle)]">Thinking</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span>{thinkingLevelLabel(thinking.value)}</span>
          {thinking.source && <span className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 text-[var(--color-fg-muted)]">{thinking.source}</span>}
        </dd>
      </>}
      {thinking.configured && <>
        <dt className="text-[var(--color-fg-subtle)]">Configured thinking</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span>{thinkingLevelLabel(thinking.configured.value)}</span>
          <span className="rounded-full bg-[var(--color-bg-muted)] px-2 py-0.5 text-[var(--color-fg-muted)]">{thinking.configured.source}</span>
        </dd>
      </>}
    </dl>
    {snapshot?.system && <details>
      <summary className="cursor-pointer">Role instructions snapshot</summary>
      <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-[var(--color-bg-muted)] p-2">{snapshot.system}</pre>
    </details>}
  </section>;
}

export function ExecutionSummary({ execution }: { execution: DelegationExecution }) {
  return <div className="space-y-2 text-sm">
    <div className="flex flex-wrap gap-2 text-xs"><strong>{execution.status}</strong><span>{execution.mode}</span><span>Step budget: {execution.maxSteps}</span>
      {execution.notificationStatus && <span>Notification: {execution.notificationStatus}</span>}</div>
    <p className="whitespace-pre-wrap">{execution.prompt}</p>
    {execution.result && <div className={execution.status === "completed" ? "" : "text-red-700"}>
      <p className="whitespace-pre-wrap">{execution.result.reason}</p>
      <details><summary>Final result</summary><pre className="whitespace-pre-wrap break-words">{execution.result.output || "No final output"}</pre></details>
    </div>}
    {!!execution.commands?.length && <section aria-label="Execution instructions" className="space-y-2">
      <strong className="text-xs">Instructions</strong>
      {execution.commands.map((command) => <div key={command.id} className="rounded-lg border border-[var(--color-border)] p-2 text-xs">
        <p>{command.kind} · {command.status}{command.appliedEventSeq !== undefined ? ` · Event ${command.appliedEventSeq}` : ""}</p>
        <p className="whitespace-pre-wrap">{command.message}</p>
        {command.status === "not_applied" && <p>The execution ended before this instruction could be applied.</p>}
      </div>)}
    </section>}
    <ExecutionConfiguration execution={execution} />
  </div>;
}

export function ExecutionTraceView({ sessionId, executionId }: { sessionId: string; executionId: string }) {
  const { trace, events, activeDeltas, loading, error, retry, loadMore } = useExecutionTrace(sessionId, executionId);
  const { messages } = processEventsToMessages(events, activeDeltas);
  const visible = messages.filter((message) => message.role !== "thinking");
  return <section aria-label="Delegation execution trace" className="space-y-3 rounded-xl border border-[var(--color-border)] p-3">
    {trace && <>
      <ExecutionSummary execution={trace.execution} />
      <div className="flex flex-wrap items-center gap-2 text-xs"><span>This execution’s model usage</span><TokenUsageMetrics usage={tokenUsageFromResponse(trace.usage)} /></div>
      <p className="text-xs text-[var(--color-fg-muted)]">Saved files persist independently of execution success. <Link className="underline" to={`/sessions/${encodeURIComponent(trace.execution.childId)}?tab=workspace`}>Open Workspace files</Link></p>
    </>}
    {loading && <p role="status">Loading execution…</p>}
    {error && <div role="alert">Could not load trace: {error} <button onClick={retry} className="underline">Retry trace</button></div>}
    {!loading && !error && visible.length === 0 && <p>No output yet.</p>}
    {visible.map((message) => message.role === "tool_use" ? <ToolCard key={message.id} name={message.name || "unknown"} toolUseId={message.toolUseId || ""} input={message.input} result={message.result} streaming={message.streaming} /> : <div key={message.id} className={message.role === "error" ? "text-red-700" : "prose prose-sm max-w-none break-words"}><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>{message.aborted && <p>Interrupted</p>}</div>)}
    {trace?.has_more && <button onClick={loadMore} disabled={loading} className="text-sm underline">Load more execution events</button>}
  </section>;
}

// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DelegationCard } from "@/components/delegation-card";
import { ExecutionTraceView, ExecutionSummary } from "@/components/execution-trace";
import type { DelegationExecution } from "@/lib/delegations";
import { useToolDelegation } from "@/lib/hooks/use-delegations";

const execution: DelegationExecution = { id: "exec-1", childId: "child", callerSessionId: "parent", callerTurnId: "parent-turn", callerToolUseId: "call-1", prompt: "Create output", mode: "async", status: "completed", maxSteps: 30, turnId: "child-turn", createdAt: "2026-09-16", updatedAt: "2026-09-16" };
const usage = { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 15, cache_hit_rate: 0 };
function mount(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={client}>{element}</QueryClientProvider></MemoryRouter>);
}
function json(value: unknown) { return new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }); }
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("opens the selected execution without nesting a trace or navigating away", async () => {
  const open = vi.fn();
  const fetcher = vi.fn(async (raw: string) => {
    const second = new URL(raw).searchParams.get("tool_use_id") === "call-2";
    return json({ data: [{ ...execution, id: second ? "exec-2" : "exec-1", callerToolUseId: second ? "call-2" : "call-1" }], has_more: false });
  });
  vi.stubGlobal("fetch", fetcher);
  mount(<><DelegationCard onOpenExecution={open} sessionId="parent" message={{ id: "1", role: "tool_use", text: "", name: "Agent", toolUseId: "call-1", turnId: "parent-turn" }} /><DelegationCard onOpenExecution={open} sessionId="parent" message={{ id: "2", role: "tool_use", text: "", name: "Agent", toolUseId: "call-2", turnId: "next-parent-turn" }} /></>);
  await waitFor(() => expect(screen.getAllByTitle("Open child Session")).toHaveLength(2));
  const buttons = screen.getAllByRole("button", { name: /Agent/ });
  fireEvent.click(buttons[0]);
  fireEvent.click(buttons[1]);
  expect(open.mock.calls.map(([value]) => value.id)).toEqual(["exec-1", "exec-2"]);
  expect(screen.queryByRole("region", { name: "Delegation execution trace" })).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("paginates only the selected execution and displays complete tool inputs/results while hiding thinking", async () => {
  const completeText = "Full result " + "long content ".repeat(1000);
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    const url = new URL(raw); calls.push(url.search);
    const second = url.searchParams.get("after_seq") === "2";
    return json({ execution, workspaceId: "workspace", usage, data: second ? [{ seq: 3, type: "agent.tool_result", data: { toolUseId: "nested", turnId: "child-turn", content: completeText } }] : [
      { seq: 1, type: "agent.thinking", data: { text: "private reasoning" } },
      { seq: 2, type: "agent.tool_use", data: { toolUseId: "nested", turnId: "child-turn", name: "write", input: { path: "/home/user/workspace/output.txt", content: "file text" } } },
    ], deltas: [], has_more: !second, next_cursor: second ? 3 : 2 });
  }));
  mount(<ExecutionTraceView sessionId="parent" executionId="exec-1" />);
  const tool = await screen.findByRole("button", { name: /Edit file.*output.txt/ });
  expect(tool.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(tool);
  expect(screen.getByText(/file text/).closest("[hidden]")).toBeNull();
  expect(calls).toHaveLength(1);
  expect(screen.queryByText("private reasoning")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load more execution events" }));
  await waitFor(() => expect(screen.getByText(completeText.trim()).closest("[hidden]")).toBeNull());
  expect(calls[1]).toContain("after_seq=2");
  expect(screen.getByText(/file text/)).toBeTruthy();
});

it("provides explicit retry after failed history load", async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(json({ execution, workspaceId: "workspace", usage, data: [], deltas: [], has_more: false, next_cursor: 0 }));
  vi.stubGlobal("fetch", fetcher);
  mount(<ExecutionTraceView sessionId="parent" executionId="exec-1" />);
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Retry trace" }));
  await screen.findByText("No output yet.");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps observing after a parent has ended and replaces a reconnected Delta with its Complete Event", async () => {
  let requests = 0;
  vi.stubGlobal("fetch", vi.fn(async () => {
    requests++;
    const finished = requests > 1;
    const delta = { type: "agent.message_chunk", data: { text: "Child still working" }, turnId: "child-turn", blockIndex: 0, deltaId: "1-0", ts: "2026-09-16" };
    return json({ execution: { ...execution, status: finished ? "completed" : "running" }, workspaceId: "workspace", usage,
      data: finished ? [{ seq: 1, type: "agent.message", data: { turnId: "child-turn", blockIndex: 0, content: [{ type: "text", text: "Child finished" }] } }] : [],
      deltas: finished ? [delta] : [{ ...delta, type: "agent.message_stream_start", deltaId: "0-0", data: {} }, delta], has_more: false, next_cursor: finished ? 1 : 0 });
  }));
  mount(<ExecutionTraceView sessionId="parent-already-idle" executionId="exec-1" />);
  await screen.findByText("Child still working");
  await screen.findByText("Child finished", {}, { timeout: 4000 });
  expect(screen.queryByText("Child still working")).toBeNull();
  expect(screen.getAllByText("Child finished")).toHaveLength(1);
});

it("preserves the plugin summary when no persisted child relation exists", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({ data: [], has_more: false })));
  mount(<DelegationCard onOpenExecution={() => {}} sessionId="legacy" message={{ id: "old", role: "tool_use", name: "Agent", text: "", toolUseId: "old-call", input: { prompt: "Old task" }, result: { content: "Original plugin result", isError: false } }} />);
  await screen.findByText(/No persisted execution/);
  const summary = screen.getByRole("button", { name: /^Agent.*Completed$/ });
  fireEvent.click(summary);
  expect(screen.getByText("Original plugin result").closest("[hidden]")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open child Session execution" })).toBeNull();
});

it("refreshes a terminal execution's pending notification in both card metadata and its open trace", async () => {
  const requests: Record<string, string[]> = { metadata: [], trace: [] };
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    const url = new URL(raw);
    const kind = url.pathname.endsWith("events") ? "trace" : "metadata";
    requests[kind].push(url.search);
    const result = { ...execution, notificationStatus: requests[kind].length === 1 ? "pending" : "processed" };
    return json(kind === "metadata" ? { data: [result], has_more: false } : {
      execution: result, workspaceId: "workspace", usage,
      data: requests.trace.length === 1 ? [{ seq: 7, type: "agent.message", data: { content: [{ type: "text", text: "Final child output" }] } }] : [],
      deltas: [], has_more: false, next_cursor: 7,
    });
  }));
  function MetadataObserver() {
    const query = useToolDelegation("parent", "call-1", "parent-turn", true);
    return <span>Card notification: {query.data?.data[0]?.notificationStatus}</span>;
  }
  mount(<><MetadataObserver /><ExecutionTraceView sessionId="parent" executionId="exec-1" /></>);
  await screen.findByText("Card notification: pending");
  await screen.findByText("Notification: pending");
  await screen.findByText("Notification: processed", {}, { timeout: 4000 });
  await screen.findByText("Card notification: processed");
  expect(screen.getAllByText("Final child output")).toHaveLength(1);
  expect(requests.trace[1]).toContain("after_seq=7");
});

it("rechecks an initially absent execution when the Agent result arrives", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(json({ data: [], has_more: false }))
    .mockResolvedValueOnce(json({ data: [{ ...execution, status: "running" }], has_more: false }));
  vi.stubGlobal("fetch", fetcher);
  const open = vi.fn();
  function LiveCall() {
    const [finished, setFinished] = useState(false);
    return <><button onClick={() => setFinished(true)}>Receive Agent result</button><DelegationCard onOpenExecution={open} sessionId="parent" message={{
      id: "live", role: "tool_use", name: "Agent", text: "", toolUseId: "call-1", turnId: "parent-turn",
      result: finished ? { content: "Child accepted", isError: false } : undefined,
    }} /></>;
  }
  mount(<LiveCall />);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Receive Agent result" }));
  await screen.findByLabelText("running");
  fireEvent.click(screen.getByRole("button", { name: /Agent.*Create output/ }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "exec-1" }));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("shows a queued instruction that was never applied without claiming delivery", () => {
  mount(<ExecutionSummary execution={{ ...execution, commands: [{ id: "steer-1", executionId: "exec-1", kind: "steer", message: "Check the appendix too", status: "not_applied", createdAt: "2026-09-16" }] }} />);
  expect(screen.getByText("steer · not_applied")).toBeTruthy();
  expect(screen.getByText("Check the appendix too")).toBeTruthy();
  expect(screen.getByText("The execution ended before this instruction could be applied.")).toBeTruthy();
});

it("shows the role and actual model on the delegation card, and nothing invented for a historical call", async () => {
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    const legacy = new URL(raw).searchParams.get("tool_use_id") === "call-legacy";
    return json({ data: [legacy ? execution : { ...execution, subagentType: "reviewer", subagent: { name: "reviewer" }, effectiveConfig: { model: "bigmodel/glm-5.3", modelSource: "subagent" } }], has_more: false });
  }));
  mount(<>
    <DelegationCard onOpenExecution={() => {}} sessionId="parent" message={{ id: "1", role: "tool_use", text: "", name: "Agent", toolUseId: "call-1", turnId: "parent-turn" }} />
    <DelegationCard onOpenExecution={() => {}} sessionId="parent" message={{ id: "2", role: "tool_use", text: "", name: "Agent", toolUseId: "call-legacy", turnId: "parent-turn" }} />
  </>);
  expect(await screen.findByText("Role reviewer · bigmodel/glm-5.3")).toBeTruthy();
  await waitFor(() => expect(screen.getAllByTitle("Open child Session")).toHaveLength(2));
  expect(screen.getAllByText(/^Role /)).toHaveLength(1);
});

it("summarises the frozen role, the effective model and thinking with human-readable sources", () => {
  mount(<ExecutionSummary execution={{
    ...execution,
    thinking: "low",
    subagentType: "reviewer",
    subagent: { name: "reviewer", model: "bigmodel/glm-5.3", thinking: "high", system: "Review strictly.\nList every gap." },
    effectiveConfig: { model: "bigmodel/glm-5.3", modelSource: "subagent", thinking: "high", thinkingSource: "subagent", maxSteps: 500 },
  }} />);
  const config = screen.getByRole("region", { name: "Execution configuration" });
  expect(within(config).getByText("reviewer")).toBeTruthy();
  expect(within(config).getByText("Pinned model bigmodel/glm-5.3 · thinking 高 · role instructions")).toBeTruthy();
  expect(within(config).getByText("bigmodel/glm-5.3")).toBeTruthy();
  expect(within(config).getAllByText("Role configuration")).toHaveLength(2);
  expect(within(config).getByText("高")).toBeTruthy();
  // The record stores the winning level; nothing is presented as a replaced request.
  expect(within(config).queryByText(/caller requested/)).toBeNull();
  const snapshot = within(config).getByText("Role instructions snapshot");
  expect(snapshot.closest("details")?.open).toBe(false);
  fireEvent.click(snapshot);
  expect(within(config).getByText(/Review strictly\.\s+List every gap\./)).toBeTruthy();
  expect(config.textContent).not.toMatch(/"subagent"|model_default|modelSource|thinkingSource/);
});

it.each([
  [{ modelSource: "parent", thinkingSource: "override" }, ["Inherited from parent session", "Set by caller"]],
  [{ modelSource: "agent", thinkingSource: "agent" }, ["Agent default", "Agent default"]],
  [{ modelSource: "override", thinkingSource: "model_default" }, ["Set by caller", "Model default"]],
  [{ modelSource: "parent", thinkingSource: "model-default" }, ["Inherited from parent session", "Model default"]],
  [{ modelSource: "brand_new", thinkingSource: "brand_new" }, ["Unknown source", "Unknown source"]],
])("maps %o to human-readable source labels", (sources, labels) => {
  mount(<ExecutionSummary execution={{ ...execution, effectiveConfig: { model: "m/one", thinking: "medium", ...sources } }} />);
  const config = screen.getByRole("region", { name: "Execution configuration" });
  expect(within(config).getAllByText(/^(Inherited from parent session|Set by caller|Agent default|Model default|Unknown source|Role configuration)$/).map((node) => node.textContent)).toEqual(labels);
  expect(config.textContent).not.toMatch(/parent"|override|model_default|model-default|brand_new|\bagent\b/);
});

it("renders a historical execution without a role, sources or snapshot, and a general-purpose child without inventing one", () => {
  mount(<ExecutionSummary execution={{ ...execution, model: "openai-codex/gpt-5.5", thinking: "low" }} />);
  const config = screen.getByRole("region", { name: "Execution configuration" });
  expect(within(config).getByText("openai-codex/gpt-5.5")).toBeTruthy();
  expect(within(config).getByText("Configured thinking")).toBeTruthy();
  expect(within(config).getByText("Set by caller")).toBeTruthy();
  expect(within(config).getByText("低")).toBeTruthy();
  // "Set by caller" comes from the record's own thinking; no role is invented.
  expect(within(config).queryByText(/Role configuration|Inherited|Agent default|Model default|Unknown source/)).toBeNull();
  expect(within(config).queryByText("Role instructions snapshot")).toBeNull();
  expect(within(config).queryByText("Role")).toBeNull();
  cleanup();

  mount(<ExecutionSummary execution={execution} />);
  expect(screen.queryByRole("region", { name: "Execution configuration" })).toBeNull();
  cleanup();

  // A role name without its snapshot says so rather than reading the Agent's current roles.
  mount(<ExecutionSummary execution={{ ...execution, subagentType: "reviewer", effectiveConfig: { model: "m/one", modelSource: "parent" } }} />);
  const partial = screen.getByRole("region", { name: "Execution configuration" });
  expect(within(partial).getByText("reviewer")).toBeTruthy();
  expect(within(partial).getByText("The frozen role configuration is not available for this record.")).toBeTruthy();
});

it("states that a role had no instructions when its snapshot holds none", () => {
  mount(<ExecutionSummary execution={{ ...execution, subagentType: "planner", subagent: { name: "planner" }, effectiveConfig: { model: "m/one", modelSource: "parent" } }} />);
  const config = screen.getByRole("region", { name: "Execution configuration" });
  expect(within(config).getByText("Inherits parent model · thinking not overridden · no role instructions")).toBeTruthy();
  expect(within(config).queryByText("Role instructions snapshot")).toBeNull();
});

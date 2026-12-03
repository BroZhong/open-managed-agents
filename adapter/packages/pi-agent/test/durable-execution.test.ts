import { describe, expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AgentToolResultEvent, SessionEvent, ToolExecutor } from "@open-managed-agents/adapter-core";
import { runWithJournal, type InputWithoutJournal } from "@open-managed-agents/adapter-core/testing";
import { PiAgentAdapter, type PiSessionLike, type SessionFactoryArgs } from "../src/pi-agent-adapter.js";

function input(): InputWithoutJournal { return { sessionId: "child", turnId: "turn", message: { role: "user", content: [{ type: "text", text: "task" }] }, history: [], agent: { model: "claude-sonnet-4-5", system: "test" } }; }
const collect = runWithJournal;
function factory(run: (args: SessionFactoryArgs, emit: (e: AgentSessionEvent) => void) => Promise<void>, resume?: ReturnType<typeof vi.fn>) {
  return async (args: SessionFactoryArgs): Promise<PiSessionLike> => {
    let emit = (_e: AgentSessionEvent) => {};
    return { subscribe(fn) { emit = fn; return () => {}; }, prompt: () => run(args, emit), ...(resume ? { continue: async () => { await resume(args); } } : {}), abort() {}, dispose() {} };
  };
}
const tool = (id: string): SessionEvent => ({ id: `use-${id}`, timestamp: "2026-01-01", type: "agent.tool_use", toolUseId: id, name: "Agent", input: { prompt: "child", run_in_background: false } });
const result = (id: string): AgentToolResultEvent => ({ id: `result-${id}`, timestamp: "2026-01-01", type: "agent.tool_result", toolUseId: id, content: [{ type: "text", text: "completed" }] });

describe("durable Pi execution seam", () => {
  it("continues the original structured history exactly once without re-prompting or rerunning completed tools", async () => {
    const resume = vi.fn(); const prompt = vi.fn();
    const adapter = new PiAgentAdapter({ _sessionFactory: factory(prompt, resume) });
    const value = input(); value.history = [tool("done"), result("done"), tool("wait"), result("wait")]; value.resume = { completedModelSteps: 2, blockBase: 2 };
    expect(await collect(adapter, value)).toEqual([]);
    expect(prompt).not.toHaveBeenCalled(); expect(resume).toHaveBeenCalledOnce();
    const history = resume.mock.calls[0][0].historyMessages;
    expect(history.filter((m: { role: string }) => m.role === "toolResult")).toHaveLength(2);
    expect(history.at(-1)).toMatchObject({ role: "toolResult", toolCallId: "wait" });
  });
  it("counts model requests instead of OMA Turns and fails after the default 500 child steps", async () => {
    let requests = 0;
    const adapter = new PiAgentAdapter({ _sessionFactory: factory(async args => { for (;;) { await args.beforeModelStep(); requests++; } }) });
    const value = input(); value.execution = { isChild: true }; value.toolExecutor = {} as ToolExecutor;
    expect(await collect(adapter, value)).toMatchObject([{ type: "session.error", error: { code: "model_step_budget_exhausted" } }]);
    expect(requests).toBe(500);
  });
  it("retains the same Turn's consumed budget after recovery", async () => {
    let requests = 0;
    const loop = async (args: SessionFactoryArgs) => { for (;;) { await args.beforeModelStep(); requests++; } };
    const adapter = new PiAgentAdapter({ _sessionFactory: factory(vi.fn(), vi.fn(loop)) });
    const value = input(); value.execution = { isChild: true }; value.resume = { completedModelSteps: 499, blockBase: 0 }; value.toolExecutor = {} as ToolExecutor;
    await collect(adapter, value); expect(requests).toBe(1);
  });
  it.each(["executor", "mcp", "nested"])("fails closed when a child receives invalid %s capabilities", async mode => {
    const start = vi.fn(); const adapter = new PiAgentAdapter({ _sessionFactory: factory(start) });
    const value = input(); value.execution = { isChild: true };
    if (mode !== "executor") value.toolExecutor = {} as ToolExecutor;
    if (mode === "mcp") value.agent.mcpServers = [{ name: "web", url: "https://example.com" }];
    if (mode === "nested") value.subagents = {} as never;
    expect((await collect(adapter, value))[0]).toMatchObject({ type: "session.error" }); expect(start).not.toHaveBeenCalled();
  });
});

it("preserves interrupted tool argument bytes as an unexecuted failed call", async () => {
  const adapter = new PiAgentAdapter({ _sessionFactory: factory(async (_args, emit) => {
    const partial = { role: "assistant", content: [{ type: "toolCall", id: "partial-write", name: "write", arguments: {} }] };
    emit({ type: "message_start", message: { ...partial, model: "claude-sonnet-4-5", provider: "anthropic", api: "anthropic-messages" } } as unknown as AgentSessionEvent);
    emit({ type: "message_update", message: partial, assistantMessageEvent: { type: "toolcall_start", contentIndex: 0, partial } } as unknown as AgentSessionEvent);
    emit({ type: "message_update", message: partial, assistantMessageEvent: { type: "toolcall_delta", contentIndex: 0, partial, delta: '{"path":"unfinished' } } as unknown as AgentSessionEvent);
    emit({ type: "message_end", message: { ...partial, stopReason: "error", errorMessage: "stream_read_error" } } as unknown as AgentSessionEvent);
  }) });
  const events = await collect(adapter, input());
  expect(events.find(e => e.type === "agent.tool_use")).toMatchObject({ toolUseId: "partial-write", inputIncomplete: true, rawInput: '{"path":"unfinished' });
  expect(events.find(e => e.type === "agent.tool_result")).toMatchObject({ toolUseId: "partial-write", isError: true, content: [{ text: expect.stringContaining("not executed") }] });
  expect(events.at(-1)).toMatchObject({ type: "session.error", error: { message: "stream_read_error" } });
});

describe("effective execution configuration", () => {
  it("persists the resolved model and default thinking before constructing the session", async () => {
    let allowPersistence!: () => void;
    let persistenceStarted!: () => void;
    const persisted = new Promise<void>(resolve => { allowPersistence = resolve; });
    const started = new Promise<void>(resolve => { persistenceStarted = resolve; });
    const sessionFactory = vi.fn(factory(async () => {}));
    const onResolved = vi.fn(async () => { persistenceStarted(); await persisted; });
    const value = input(); value.execution = { onResolved };
    const events = collect(new PiAgentAdapter({ _sessionFactory: sessionFactory }), value);
    await started;
    expect(sessionFactory).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledWith({ model: "anthropic/claude-sonnet-4-5", thinking: "high", thinkingSource: "model_default" });
    allowPersistence();
    expect(await events).toEqual([]);
    expect(sessionFactory).toHaveBeenCalledOnce();
  });
  it("records an explicit thinking override and does not execute when persistence loses its lease", async () => {
    const sessionFactory = vi.fn(factory(async () => {}));
    const onResolved = vi.fn(async () => { throw new Error("Execution lease lost"); });
    const value = input(); value.execution = { thinking: "low", onResolved };
    const events = await collect(new PiAgentAdapter({ _sessionFactory: sessionFactory }), value);
    expect(onResolved).toHaveBeenCalledWith({ model: "anthropic/claude-sonnet-4-5", thinking: "low", thinkingSource: "override" });
    expect(events).toMatchObject([{ type: "session.error", error: { message: "Execution lease lost" } }]);
    expect(sessionFactory).not.toHaveBeenCalled();
  });
  it("records a role-pinned thinking level as the role's, not the caller's override", async () => {
    const start = vi.fn(async (_args: SessionFactoryArgs) => {});
    const onResolved = vi.fn(async () => {});
    const value = input(); value.execution = { thinking: "high", thinkingSource: "subagent", onResolved };
    expect(await collect(new PiAgentAdapter({ _sessionFactory: factory(start) }), value)).toEqual([]);
    expect(start.mock.calls[0][0].thinkingLevel).toBe("high");
    expect(onResolved).toHaveBeenCalledWith({ model: "anthropic/claude-sonnet-4-5", thinking: "high", thinkingSource: "subagent" });
  });
  it("refuses a role level the child model does not support instead of substituting another", async () => {
    const start = vi.fn(async (_args: SessionFactoryArgs) => {});
    const onResolved = vi.fn(async () => {});
    const value = input(); value.execution = { thinking: "max", thinkingSource: "subagent", onResolved };
    const events = await collect(new PiAgentAdapter({ _sessionFactory: factory(start) }), value);
    expect(events).toMatchObject([{ type: "session.error", error: { message: "Unsupported thinking level: max" } }]);
    expect(onResolved).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });
});

describe("Agent thinking preference", () => {
  it.each([
    ["low", "low"],
    ["max", "high"],
    ["off", "off"],
  ] as const)("adapts %s to the model's supported %s level", async (requested, expected) => {
    const start = vi.fn(async (_args: SessionFactoryArgs) => {});
    const onResolved = vi.fn(async () => {});
    const value = input();
    value.agent.thinking = requested;
    value.execution = { onResolved };
    expect(await collect(new PiAgentAdapter({ _sessionFactory: factory(start) }), value)).toEqual([]);
    expect(start.mock.calls[0][0].thinkingLevel).toBe(expected);
    expect(onResolved).toHaveBeenCalledWith(expect.objectContaining({ thinking: expected, thinkingSource: "agent" }));
  });
  it("keeps execution overrides authoritative over the Agent preference", async () => {
    const start = vi.fn(async (_args: SessionFactoryArgs) => {});
    const value = input(); value.agent.thinking = "max"; value.execution = { thinking: "low" };
    await collect(new PiAgentAdapter({ _sessionFactory: factory(start) }), value);
    expect(start.mock.calls[0][0].thinkingLevel).toBe("low");
  });
});

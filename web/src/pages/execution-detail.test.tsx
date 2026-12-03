// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import ExecutionDetailPage from "@/pages/execution-detail";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 0, cache_hit_rate: 0 };
const base = { id: "exec-1", childId: "child", callerSessionId: "parent", callerTurnId: "turn", callerToolUseId: "call", prompt: "Review it", mode: "sync", status: "completed", maxSteps: 500, createdAt: "", updatedAt: "" };

function mount(execution: Record<string, unknown>, origin: Record<string, unknown>) {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    const url = new URL(raw);
    requests.push(url.pathname);
    if (url.pathname.endsWith("/delegation-origin")) return Response.json({ data: [execution], has_more: false, origin });
    if (url.pathname.endsWith("/events")) return Response.json({ execution, workspaceId: "w", usage, data: [], deltas: [], has_more: false, next_cursor: 0 });
    throw new Error(`Unexpected request ${raw}`);
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={["/sessions/child/executions/exec-1"]}>
      <Routes><Route path="/sessions/:id/executions/:executionId" element={<ExecutionDetailPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>);
  return requests;
}

it("shows the role frozen at creation and its instructions snapshot from the delegation API alone", async () => {
  const snapshot = { name: "reviewer", model: "bigmodel/glm-5.3", thinking: "high", system: "Snapshot instructions at creation" };
  const requests = mount(
    { ...base, subagentType: "reviewer", subagent: snapshot, effectiveConfig: { model: "bigmodel/glm-5.3", modelSource: "subagent", thinking: "high", thinkingSource: "subagent" } },
    { parentSessionId: "parent", parentTurnId: "turn", parentToolUseId: "call", subagent: snapshot },
  );
  const config = await screen.findByRole("region", { name: "Execution configuration" });
  expect(within(config).getAllByText("Role configuration")).toHaveLength(2);
  fireEvent.click(within(config).getByText("Role instructions snapshot"));
  expect(within(config).getByText("Snapshot instructions at creation")).toBeTruthy();
  expect(await screen.findByText(/^Role reviewer · the configuration frozen when this Child Session was created$/)).toBeTruthy();
  // The Agent's current configuration is never consulted.
  expect(requests.some((path) => path.startsWith("/v1/agents"))).toBe(false);
});

it("renders a historical child execution without role, sources or snapshot", async () => {
  mount({ ...base, model: "openai-codex/gpt-5.5" }, { parentSessionId: "parent", parentTurnId: "turn", parentToolUseId: "call" });
  const config = await screen.findByRole("region", { name: "Execution configuration" });
  expect(within(config).getByText("openai-codex/gpt-5.5")).toBeTruthy();
  expect(within(config).queryByText(/Role|Inherited|Set by caller|default|Unknown source/)).toBeNull();
  expect(within(screen.getByRole("region", { name: "Child Session origin" })).queryByText(/^Role /)).toBeNull();
});

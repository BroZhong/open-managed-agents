// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AgentSubagentsSection } from "@/components/agent-subagents-section";
import { useAgent, type Agent } from "@/lib/hooks/use-agents";
import type { AgentSubagent } from "@/lib/types";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const agent = (subagents: AgentSubagent[], patch: Partial<Agent> = {}): Agent => ({
  id: "agent_storyboard",
  tenantId: "tenant_1",
  name: "Storyboard Agent",
  model: "openai-codex/gpt-5.6-sol",
  system: "Create storyboards",
  runtime: "pi-agent",
  subagents,
  createdAt: "2026-07-12T00:00:00.000Z",
  updatedAt: "2026-07-12T00:00:00.000Z",
  ...patch,
});

/** The Agent detail page loads the Agent and passes it down; reload depends on that observer. */
function Harness({ id }: { id: string }) {
  const { data } = useAgent(id);
  return data ? <AgentSubagentsSection agent={data} /> : null;
}

type Fetcher = ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

function mount(value: Agent, fetcher: Fetcher = vi.fn(async () => Response.json(value))) {
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  client.setQueryData(["agents", value.id], value);
  client.setQueryData(["model-providers"], []);
  client.setQueryData(["model-thinking-options", value.model], {
    model: value.model,
    choices: [{ value: "off", label: "off" }, { value: "low", label: "low" }, { value: "high", label: "high" }],
    resolvedLevels: { off: "off", minimal: "off", low: "low", medium: "high", high: "high", xhigh: "high", max: "high" },
    defaultLevel: "high",
  });
  render(<QueryClientProvider client={client}><Harness id={value.id} /></QueryClientProvider>);
  return { client, fetcher };
}

function posts(fetcher: Fetcher) {
  return fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
}

function postBodies(fetcher: Fetcher) {
  return posts(fetcher).map(([, init]) => JSON.parse(String(init!.body)));
}

it("lists each configured role with its model, thinking and instruction state", () => {
  mount(agent([
    { name: "reviewer", description: "Reviews a plan", model: "openai-codex/gpt-6.astra", thinking: "high", system: "Be terse" },
    { name: "planner", description: "Plans the work" },
  ]));
  expect(screen.getByRole("heading", { name: "Subagents" })).toBeTruthy();
  const reviewer = screen.getByRole("article", { name: "reviewer" });
  expect(within(reviewer).getByText("Reviews a plan")).toBeTruthy();
  expect(within(reviewer).getByText("openai-codex/gpt-6.astra")).toBeTruthy();
  expect(within(reviewer).getByText("高")).toBeTruthy();
  expect(within(reviewer).getByText("Configured")).toBeTruthy();
  const planner = screen.getByRole("article", { name: "planner" });
  expect(within(planner).getByText("Inherit parent model")).toBeTruthy();
  expect(within(planner).getByText("Not overridden")).toBeTruthy();
  expect(within(planner).getByText("None")).toBeTruthy();
  expect(screen.getByText(/2 of 32 roles/)).toBeTruthy();
  expect(screen.getByText(/28 of 8,000 description characters used/)).toBeTruthy();
});

it("adds a role through its dialog and persists immediately with expectedUpdatedAt", async () => {
  const value = agent([]);
  const saved = agent([{ name: "fact-checker", description: "Checks claims", thinking: "low" }], { updatedAt: "2026-07-12T01:00:00.000Z" });
  const { fetcher } = mount(value, vi.fn(async () => Response.json(saved)) as Fetcher);
  expect(screen.getByText(/No roles configured/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save subagents" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add role" }));
  expect(screen.getByRole("dialog", { name: "Add role" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "fact-checker" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Checks claims" } });
  fireEvent.change(await screen.findByRole("slider", { name: "思考强度" }), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));

  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(1));
  expect(posts(fetcher)[0][0]).toBe("http://localhost:3000/v1/agents/agent_storyboard");
  expect(postBodies(fetcher)[0]).toEqual({
    subagents: [{ name: "fact-checker", description: "Checks claims", thinking: "low" }],
    expectedUpdatedAt: "2026-07-12T00:00:00.000Z",
  });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add role" })).toBeNull());
  // The saved response is shown verbatim, so a reload cannot disagree with it.
  expect(screen.getByRole("article", { name: "fact-checker" })).toBeTruthy();
  expect(screen.getByText(/1 of 32 roles/)).toBeTruthy();
});

it("persists edit, delete and clear all immediately while advancing expectedUpdatedAt", async () => {
  const started = agent([
    { name: "reviewer", description: "Reviews a plan" },
    { name: "planner", description: "Plans the work" },
  ]);
  const responses = [
    agent(
      [
        { name: "reviewer", description: "Reviews a plan and its tests" },
        { name: "planner", description: "Plans the work" },
      ],
      { updatedAt: "2026-07-12T01:00:00.000Z" },
    ),
    agent(
      [{ name: "reviewer", description: "Reviews a plan and its tests" }],
      { updatedAt: "2026-07-12T02:00:00.000Z" },
    ),
    agent([], { updatedAt: "2026-07-12T03:00:00.000Z" }),
  ];
  let postIndex = 0;
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") return Response.json(responses[postIndex++] ?? responses.at(-1));
    return Response.json(responses[Math.max(postIndex - 1, 0)]);
  });
  mount(started, fetcher);

  fireEvent.click(within(screen.getByRole("article", { name: "reviewer" })).getByRole("button", { name: "Edit reviewer" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Reviews a plan and its tests" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(1));
  expect(postBodies(fetcher)[0]).toEqual({
    subagents: [
      { name: "reviewer", description: "Reviews a plan and its tests" },
      { name: "planner", description: "Plans the work" },
    ],
    expectedUpdatedAt: "2026-07-12T00:00:00.000Z",
  });
  expect(within(screen.getByRole("article", { name: "reviewer" })).getByText("Reviews a plan and its tests")).toBeTruthy();

  fireEvent.click(within(screen.getByRole("article", { name: "planner" })).getByRole("button", { name: "Delete planner" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(2));
  expect(postBodies(fetcher)[1]).toEqual({
    subagents: [{ name: "reviewer", description: "Reviews a plan and its tests" }],
    expectedUpdatedAt: "2026-07-12T01:00:00.000Z",
  });
  expect(screen.queryByRole("article", { name: "planner" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Clear all" }));
  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(3));
  expect(postBodies(fetcher)[2]).toEqual({ subagents: [], expectedUpdatedAt: "2026-07-12T02:00:00.000Z" });
  expect(screen.getByText(/No roles configured/)).toBeTruthy();
});

it("keeps the dialog open with edits on a 409 conflict and reloads the latest configuration", async () => {
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      return Response.json({ error: "This Agent was changed elsewhere", code: "agent_conflict" }, { status: 409 });
    }
    return Response.json(agent([{ name: "reviewer", description: "Server copy" }], { updatedAt: "2026-07-12T02:00:00.000Z" }));
  });
  mount(agent([{ name: "reviewer", description: "Local copy" }]), fetcher);

  fireEvent.click(within(screen.getByRole("article", { name: "reviewer" })).getByRole("button", { name: "Edit reviewer" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "My unsaved edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));

  const conflict = await screen.findByRole("alert");
  expect(conflict.textContent).toContain(
    "This Agent was changed in another window or by another member. Reload the latest configuration before saving.",
  );
  // The dialog stays open and preserves the user's edited input.
  expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("My unsaved edit");

  fireEvent.click(screen.getByRole("button", { name: "Reload latest configuration" }));
  await waitFor(() => expect(screen.getByText("Server copy")).toBeTruthy());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("stops adding roles at 32 and surfaces an over-budget warning", () => {
  const full = Array.from({ length: 32 }, (_, index) => ({ name: `role-${index}`, description: `Role ${index}` }));
  mount(agent(full));
  expect(screen.getByRole("button", { name: "Add role" })).toHaveProperty("disabled", true);
  cleanup();

  const overBudget = Array.from({ length: 28 }, (_, index) => ({ name: `role-${index}`, description: "d".repeat(300) }));
  mount(agent(overBudget));
  expect(screen.getByRole("alert").textContent).toContain(
    "All role descriptions together are limited to 8,000 characters (8,400 used).",
  );
});

it("reinitialises from the Agent it is given, so a fork and its source stay independent", () => {
  mount(agent([{ name: "reviewer", description: "Source role" }]));
  expect(screen.getByRole("article", { name: "reviewer" })).toBeTruthy();
  cleanup();
  mount(agent([{ name: "editor", description: "Forked role" }], { id: "agent_fork", name: "Fork" }));
  expect(screen.getByRole("article", { name: "editor" })).toBeTruthy();
  expect(screen.queryByRole("article", { name: "reviewer" })).toBeNull();
});

it("advances the baseline while editing if a refetch only changed non-subagent fields", async () => {
  const started = agent([{ name: "reviewer", description: "Original" }]);
  const saved = agent([{ name: "reviewer", description: "Edited here" }], { updatedAt: "2026-07-12T04:00:00.000Z" });
  const fetcher = vi.fn(async () => Response.json(saved));
  const { client } = mount(started, fetcher);
  fireEvent.click(within(screen.getByRole("article", { name: "reviewer" })).getByRole("button", { name: "Edit reviewer" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Edited here" } });

  // Another section on this page saved MCP: same roles, newer version.
  await act(async () => {
    client.setQueryData(["agents", started.id], { ...started, mcpServers: [], updatedAt: "2026-07-12T03:00:00.000Z" });
    await new Promise((resolve) => setTimeout(resolve, 0)); // React Query notifies observers on a timer
  });
  expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Edited here");
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(1));
  expect(postBodies(fetcher)[0].expectedUpdatedAt).toBe("2026-07-12T03:00:00.000Z");
});

it("keeps the stale baseline while editing when another window changed the roles, so the Host refuses the save", async () => {
  const started = agent([{ name: "reviewer", description: "Original" }]);
  const fetcher = vi.fn(async () => Response.json(started));
  const { client } = mount(started, fetcher);
  fireEvent.click(within(screen.getByRole("article", { name: "reviewer" })).getByRole("button", { name: "Edit reviewer" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Edited here" } });

  await act(async () => {
    client.setQueryData(["agents", started.id], agent([{ name: "reviewer", description: "Edited elsewhere" }], { updatedAt: "2026-07-12T04:00:00.000Z" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Edited here");
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(1));
  expect(postBodies(fetcher)[0].expectedUpdatedAt).toBe("2026-07-12T00:00:00.000Z");
});

it("does not let a stale Agent entry undo a save it has already made", async () => {
  const started = agent([]);
  const saved = agent([{ name: "fact-checker", description: "Checks claims" }], { updatedAt: "2026-07-12T05:00:00.000Z" });
  // The refetch after the save still serves the pre-save row (a stale replica).
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method === "POST" ? saved : started));
  mount(started, fetcher);
  fireEvent.click(screen.getByRole("button", { name: "Add role" }));
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "fact-checker" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Checks claims" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(postBodies(fetcher)).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByRole("article", { name: "fact-checker" })).toBeTruthy();
});

it("keeps the existing role and shows the section conflict alert when Delete hits 409", async () => {
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      return Response.json({ error: "Changed elsewhere", code: "agent_conflict" }, { status: 409 });
    }
    return Response.json(agent([{ name: "reviewer", description: "Server copy" }], { updatedAt: "2026-07-12T02:00:00.000Z" }));
  });
  mount(agent([{ name: "reviewer", description: "Local copy" }]), fetcher);

  fireEvent.click(within(screen.getByRole("article", { name: "reviewer" })).getByRole("button", { name: "Delete reviewer" }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));

  const conflict = await screen.findByRole("alert");
  expect(conflict.textContent).toContain("Reload the latest configuration before saving.");
  expect(screen.getByRole("article", { name: "reviewer" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Reload latest configuration" }));
  await waitFor(() => expect(screen.getByText("Server copy")).toBeTruthy());
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps the dialog open and shows the server error when saving a role fails", async () => {
  const fetcher = vi.fn(async () => Response.json({ error: "Upstream validation failed" }, { status: 500 }));
  mount(agent([{ name: "reviewer", description: "Original" }]), fetcher);

  fireEvent.click(within(screen.getByRole("article", { name: "reviewer" })).getByRole("button", { name: "Edit reviewer" }));
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Edited description" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Upstream validation failed");
  expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Edited description");
});

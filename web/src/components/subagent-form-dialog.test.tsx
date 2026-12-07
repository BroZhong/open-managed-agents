// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SubagentFormDialog } from "@/components/subagent-form-dialog";
import { emptySubagentDraft, type SubagentDraft } from "@/lib/agent-subagents";
import type { ThinkingOptions } from "@/lib/hooks/use-thinking-options";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const choices = (levels: ThinkingOptions["choices"], fallback: Partial<ThinkingOptions["resolvedLevels"]> = {}): ThinkingOptions => {
  const offered = new Set(levels.map((choice) => choice.value));
  const top = levels.at(-1)!.value;
  const all = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
  return {
    model: "test",
    choices: levels,
    resolvedLevels: Object.fromEntries(all.map((level) => [level, offered.has(level) ? level : fallback[level] ?? top])) as ThinkingOptions["resolvedLevels"],
    defaultLevel: top,
  };
};
const wide = choices([{ value: "off", label: "off" }, { value: "low", label: "low" }, { value: "high", label: "high" }, { value: "max", label: "max" }]);
const narrow = choices([{ value: "off", label: "off" }, { value: "low", label: "low" }]);

function mount(props: Partial<React.ComponentProps<typeof SubagentFormDialog>> = {}, options: Record<string, ThinkingOptions> = {}) {
  const request = vi.fn(async (url: string) => {
    const model = new URL(url).searchParams.get("model") ?? "";
    if (url.includes("/model-thinking-options?")) return Response.json(options[model] ?? wide);
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal("fetch", request);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["model-providers"], [
    { id: "gateway", name: "Gateway", models: [{ id: "vendor/model", name: "Custom Model" }] },
  ]);
  const onSave = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <SubagentFormDialog open onOpenChange={onOpenChange} draft={emptySubagentDraft()} others={[]} parentModel="openai-codex/gpt-5.6-sol" onSave={onSave} {...props} />
    </QueryClientProvider>,
  );
  return { onSave, onOpenChange, request };
}

const draft = (patch: Partial<SubagentDraft> = {}): SubagentDraft => ({
  name: "reviewer", description: "Reviews a draft plan", model: "", system: "", ...patch,
});

it("refuses an invalid role with field-level copy and never calls onSave", () => {
  const { onSave } = mount({ others: [draft({ name: "taken" })] });
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "Taken" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "  " } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByText("Use lowercase letters, digits, _ or -, starting with a letter (max 64 characters).")).toBeTruthy();
  expect(screen.getByText("Describe what this role is for.")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "general-purpose" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "d".repeat(301) } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  expect(onSave).not.toHaveBeenCalled();
  expect(screen.getByText(/is reserved for the built-in/)).toBeTruthy();
  expect(screen.getByText(/limited to 300 characters/i)).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "taken" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Valid" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  expect(screen.getByText("Another role already uses this name.")).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
});

it("measures the description budget across the Agent's other roles and limits role instructions", () => {
  const others = Array.from({ length: 26 }, (_, index) => draft({ name: `role-${index}`, description: "d".repeat(300) }));
  const { onSave } = mount({ others });
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "reviewer" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "d".repeat(200) } });
  expect(screen.getByText(/0 of 8,000 description characters remaining/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Role instructions"), { target: { value: "s".repeat(50_001) } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  expect(screen.getByText(/limited to 50,000 characters/i)).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "d".repeat(201) } });
  expect(screen.getByText(/-1 of 8,000 description characters remaining/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  expect(screen.getByText(/together are limited to 8,000 characters/i)).toBeTruthy();
  expect(onSave).not.toHaveBeenCalled();
});

it("offers inherited, built-in and tenant Provider models and hands the chosen role back", async () => {
  const { onSave, onOpenChange, request } = mount();
  expect(screen.getByLabelText("Model").textContent).toBe("Inherit parent Turn model (default)");
  expect(await screen.findByText(/current model as a reference/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Model"));
  const options = [...screen.getByLabelText("Model").nextElementSibling!.querySelectorAll("button")].map((button) => button.textContent);
  expect(options).toEqual([
    "Inherit parent Turn model (default)",
    "K3", "GLM-5.3", "DeepSeek V4.1 Flash", "Gemini 4 Neon", "GPT-6 Astra", "GPT-6.1 Sol", "GPT-5.6 Sol",
    "Custom Model · Gateway",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Custom Model · Gateway" }));
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "reviewer" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Reviews a draft plan" } });
  expect(request.mock.calls.map(([url]) => url)).toContain("http://localhost:3000/v1/model-thinking-options?model=gateway%2Fvendor%2Fmodel");
  fireEvent.change(await screen.findByRole("slider", { name: "思考强度" }), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onSave).toHaveBeenCalledWith({ name: "reviewer", description: "Reviews a draft plan", model: "gateway/vendor/model", thinking: "high", system: "" });
});

it("saves a built-in catalog model chosen for a role", async () => {
  const { onSave, request } = mount();
  fireEvent.click(screen.getByLabelText("Model"));
  fireEvent.click(screen.getByRole("button", { name: "GLM-5.3" }));
  fireEvent.change(screen.getByLabelText("Role name"), { target: { value: "reviewer" } });
  fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Reviews a draft plan" } });
  expect(request.mock.calls.map(([url]) => url)).toContain("http://localhost:3000/v1/model-thinking-options?model=bigmodel%2Fglm-5.3");
  await screen.findByRole("slider", { name: "思考强度" });
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(onSave).toHaveBeenCalledWith({ name: "reviewer", description: "Reviews a draft plan", model: "bigmodel/glm-5.3", thinking: undefined, system: "" });
});

it("warns that an inherited model makes the thinking level depend on the main Agent's model", async () => {
  mount({ draft: draft({ thinking: "high" }) });
  expect(await screen.findByText(/If the main Agent later switches to a model that does not support this thinking level, delegated runs will fail with an explicit error\./)).toBeTruthy();
  cleanup();
  mount({ draft: draft({ model: "gateway/vendor/model", thinking: "high" }) });
  await screen.findByRole("slider", { name: "思考强度" });
  expect(screen.queryByText(/delegated runs will fail with an explicit error/)).toBeNull();
});

it("resets a thinking level the newly chosen model does not support", async () => {
  const { onSave } = mount({ draft: draft({ thinking: "max" }) }, { "gateway/vendor/model": narrow });
  // Inheriting: the main Agent's model offers max, so the level is kept.
  expect((await screen.findByRole("slider", { name: "思考强度" })).getAttribute("aria-valuetext")).toBe("最大");
  fireEvent.click(screen.getByLabelText("Model"));
  fireEvent.click(screen.getByRole("button", { name: "Custom Model · Gateway" }));
  expect(await screen.findByText(/Thinking level max is not supported by gateway\/vendor\/model; it was reset/)).toBeTruthy();
  expect(screen.queryByText(/delegated runs will fail with an explicit error/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(onSave.mock.calls[0][0]).toMatchObject({ model: "gateway/vendor/model", thinking: undefined });
});

it("offers an explicit unconfigured thinking state that defers to the caller and default rules", async () => {
  const { onSave } = mount({ draft: draft({ model: "gateway/vendor/model", thinking: "high" }) });
  const slider = await screen.findByRole("slider", { name: "思考强度" });
  expect(slider.getAttribute("aria-valuetext")).toBe("高");
  fireEvent.click(screen.getByRole("button", { name: "Not configured" }));
  expect(screen.getByRole("slider", { name: "思考强度" }).getAttribute("aria-valuetext")).toBe("Not configured (caller / default rules)");
  expect(screen.queryByText(/自动使用模型支持的最高等级/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save role" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
  expect(onSave.mock.calls[0][0].thinking).toBeUndefined();
});

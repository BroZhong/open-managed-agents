import { describe, expect, it, vi } from "vitest";
import { buildSubagentTools } from "../src/managed-subagents.js";
import type { HostSubagentCapability } from "@open-managed-agents/adapter-core";

const capability = (maxModelSteps = 500): HostSubagentCapability => ({ maxModelSteps, delegate: vi.fn(async () => ({ childId: "child", mode: "sync" })), getResult: vi.fn(async () => ({})), steer: vi.fn(async () => ({})) });

describe("Host delegation tool boundary", () => {
  it("defaults to synchronous generic delegation and passes only Host-bound context", async () => {
    const host = capability();
    const tools = buildSubagentTools(host);
    expect(tools.map(t => t.name)).toEqual(["Agent", "get_subagent_result", "steer_subagent"]);
    await tools[0].execute("tool-id", { prompt: "write a file" }, undefined, undefined, {} as never);
    expect(host.delegate).toHaveBeenCalledWith({ prompt: "write a file", runInBackground: false }, { toolUseId: "tool-id", signal: undefined });
    expect(JSON.stringify(tools[0].parameters)).not.toContain("worktree");
    expect(tools[0].parameters).not.toHaveProperty("properties.model");
    expect(tools[0].description).toContain("Host configuration, not tool parameters");
  });
});

describe("delegation validation", () => {
  it.each(["", " ", null])("explains how to recover from an invalid resume (%j)", async (resume) => {
    const host = capability();
    const tool = buildSubagentTools(host)[0];
    await expect(tool.execute("invalid", { prompt: "task", resume }, undefined, undefined, {} as never))
      .rejects.toThrow("To create a new child, omit resume entirely");
    expect(host.delegate).not.toHaveBeenCalled();
    await tool.execute("corrected", { prompt: "task" }, undefined, undefined, {} as never);
    expect(host.delegate).toHaveBeenCalledWith({ prompt: "task", runInBackground: false }, expect.anything());
  });
  it.each(["worktree", "isolated", "tenantId", "parentSessionId", "model"])("rejects unsupported %s before calling the Host", async (key) => {
    const host = capability();
    await expect(buildSubagentTools(host)[0].execute("id", { prompt: "task", [key]: true }, undefined, undefined, {} as never)).rejects.toThrow("Unsupported delegation parameter");
    expect(host.delegate).not.toHaveBeenCalled();
  });
  it.each([undefined, "child"])("rejects a model override for create/resume (%s)", async (resume) => {
    const host = capability();
    await expect(buildSubagentTools(host)[0].execute("id", { prompt: "task", resume, model: "other-provider/other-model" }, undefined, undefined, {} as never))
      .rejects.toThrow("Unsupported delegation parameter: model");
    expect(host.delegate).not.toHaveBeenCalled();
  });
  it("uses identical explicit background mode for create and resume", async () => {
    const host = capability();
    const tool = buildSubagentTools(host)[0];
    for (const resume of [undefined, "child"]) for (const mode of [true, false]) {
      await tool.execute("id", { prompt: "task", ...(resume ? { resume } : {}), run_in_background: mode }, undefined, undefined, {} as never);
      expect(host.delegate).toHaveBeenLastCalledWith({ prompt: "task", ...(resume ? { resume } : {}), runInBackground: mode }, expect.anything());
    }
  });
  it.each([7, 500, 1000])("advertises the Host budget of %i without accepting overrides", async (maximum) => {
    const host = capability(maximum);
    const tool = buildSubagentTools(host)[0];
    expect(tool.parameters).not.toHaveProperty("properties.max_steps");
    expect(tool.description).toContain(`Host-assigned budget of ${maximum} model steps`);
    expect(tool.description).toContain("budget_exhausted");
    for (const resume of [undefined, "child"]) {
      await expect(tool.execute("override", { prompt: "task", resume, max_steps: 6 }, undefined, undefined, {} as never))
        .rejects.toThrow("Unsupported delegation parameter: max_steps");
    }
    expect(host.delegate).not.toHaveBeenCalled();
    await tool.execute("default", { prompt: "task" }, undefined, undefined, {} as never);
    expect(host.delegate).toHaveBeenCalledWith({ prompt: "task", runInBackground: false }, expect.anything());
  });
  it("forwards a named role as the Host-resolved subagent type", async () => {
    const host = capability();
    const tool = buildSubagentTools(host)[0];
    await tool.execute("create", { prompt: "task", subagent_type: "reviewer" }, undefined, undefined, {} as never);
    expect(host.delegate).toHaveBeenLastCalledWith({ prompt: "task", runInBackground: false, subagentType: "reviewer" }, expect.anything());
    await tool.execute("resume", { prompt: "task", resume: "child", subagent_type: "reviewer" }, undefined, undefined, {} as never);
    expect(host.delegate).toHaveBeenLastCalledWith({ prompt: "task", resume: "child", runInBackground: false, subagentType: "reviewer" }, expect.anything());
    for (const value of ["", " "]) {
      await expect(tool.execute("invalid", { prompt: "task", subagent_type: value }, undefined, undefined, {} as never)).rejects.toThrow("subagent_type must be a non-empty string");
    }
    expect(host.delegate).toHaveBeenCalledTimes(2);
  });
  it("rejects invalid execution budgets the Host does not accept", async () => {
    const tool = buildSubagentTools(capability())[0];
    for (const args of [{ max_steps: 0 }, { max_steps: 1001 }, { max_steps: 2.5 }]) await expect(tool.execute("id", { prompt: "task", ...args }, undefined, undefined, {} as never)).rejects.toThrow();
  });
  it("keeps the tool description static and points at the Host's role section", () => {
    const tools = buildSubagentTools(capability());
    // Roles are per Agent and change between Turns: the tool's own text never
    // enumerates them, so it does not vary with configuration.
    expect(buildSubagentTools(capability()).map((tool) => tool.description)).toEqual(tools.map((tool) => tool.description));
    expect(tools[0].description).toContain("<available_subagents>");
    expect(tools[0].description).toContain("general-purpose");
    expect(tools[0].parameters).not.toHaveProperty("properties.system");
    expect(tools[0].parameters).not.toHaveProperty("properties.instruction");
    expect(tools[0].parameters).not.toHaveProperty("properties.provider");
  });
});

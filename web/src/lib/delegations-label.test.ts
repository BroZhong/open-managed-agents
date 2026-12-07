import { describe, expect, it } from "vitest";
import {
  delegationModelLabel,
  delegationRoleName,
  delegationThinkingLabel,
  modelSourceLabel,
  thinkingSourceLabel,
} from "./delegations";

describe("delegation source labels", () => {
  it("maps model sources to human labels, never the raw enum", () => {
    expect(modelSourceLabel("subagent")).toBe("Role configuration");
    expect(modelSourceLabel("parent")).toBe("Inherited from parent session");
    expect(modelSourceLabel("override")).toBe("Set by caller");
    expect(modelSourceLabel("agent")).toBe("Agent default");
    // Legacy/unknown values must not leak as enum strings.
    expect(modelSourceLabel("model_default")).toBe("Unknown source");
    expect(modelSourceLabel("something-new")).toBe("Unknown source");
    expect(modelSourceLabel("something-new")).not.toContain("something-new");
    expect(modelSourceLabel(undefined)).toBeUndefined();
    expect(modelSourceLabel("")).toBeUndefined();
  });

  it("maps thinking sources to human labels and normalises the legacy spelling", () => {
    expect(thinkingSourceLabel("subagent")).toBe("Role configuration");
    expect(thinkingSourceLabel("override")).toBe("Set by caller");
    expect(thinkingSourceLabel("agent")).toBe("Agent default");
    expect(thinkingSourceLabel("model_default")).toBe("Model default");
    expect(thinkingSourceLabel("model-default")).toBe("Model default");
    expect(thinkingSourceLabel("future")).toBe("Unknown source");
    expect(thinkingSourceLabel(undefined)).toBeUndefined();
  });

  it("names a delegation's role from the index, the snapshot, or neither", () => {
    expect(delegationRoleName({ subagentType: "reviewer", subagent: { name: "reviewer" } })).toBe("reviewer");
    expect(delegationRoleName({ subagent: { name: "planner" } })).toBe("planner");
    expect(delegationRoleName({})).toBeUndefined();
  });

  it("describes the effective model without inventing a source", () => {
    expect(delegationModelLabel({ effectiveConfig: { model: "openai/gpt", modelSource: "parent" } }))
      .toEqual({ value: "openai/gpt", source: "Inherited from parent session" });
    expect(delegationModelLabel({ model: "openai/gpt" })).toEqual({ value: "openai/gpt", source: undefined });
    expect(delegationModelLabel({ model: "recorded", effectiveConfig: { model: "openai/gpt" } }))
      .toEqual({ value: "openai/gpt", source: undefined });
    expect(delegationModelLabel({})).toEqual({ value: undefined, source: undefined });
  });

  it("describes effective thinking, and an unresolved level as planned with its source", () => {
    expect(delegationThinkingLabel({ effectiveConfig: { thinking: "high", thinkingSource: "subagent" } }))
      .toEqual({ value: "high", source: "Role configuration" });
    expect(delegationThinkingLabel({ effectiveConfig: { thinking: "high" } })).toEqual({ value: "high" });
    // The record stores the winning level, so no level is ever shown as a replaced request.
    expect(delegationThinkingLabel({ thinking: "low", effectiveConfig: { thinking: "high", thinkingSource: "subagent" } }))
      .toEqual({ value: "high", source: "Role configuration" });
    // Before resolution the recorded level is the one the execution will run with:
    // the role's pinned level when the snapshot sets it, else the caller's argument.
    expect(delegationThinkingLabel({ thinking: "low" }))
      .toEqual({ configured: { value: "low", source: "Set by caller" } });
    expect(delegationThinkingLabel({ thinking: "high", subagent: { name: "reviewer", thinking: "high" } }))
      .toEqual({ configured: { value: "high", source: "Role configuration" } });
    expect(delegationThinkingLabel({ thinking: "low", effectiveConfig: { model: "m" } }))
      .toEqual({ configured: { value: "low", source: "Set by caller" } });
    expect(delegationThinkingLabel({ effectiveConfig: {} })).toEqual({});
    expect(delegationThinkingLabel({})).toEqual({});
  });
});

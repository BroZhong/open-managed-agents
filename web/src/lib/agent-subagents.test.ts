import { describe, expect, it } from "vitest";
import {
  descriptionUsage,
  emptySubagentDraft,
  subagentDraft,
  subagentWire,
  subagentsWire,
  validateSubagentCollection,
  validateSubagentDraft,
  type SubagentDraft,
} from "./agent-subagents";

const draft = (patch: Partial<SubagentDraft> = {}): SubagentDraft => ({
  name: "reviewer",
  description: "Reviews a draft plan",
  model: "",
  system: "",
  ...patch,
});

describe("role wire mapping", () => {
  it("sends role instructions exactly as typed and omits them when blank", () => {
    expect(subagentWire(draft({ system: "Review strictly.\n  Keep the indents." })).system)
      .toBe("Review strictly.\n  Keep the indents.");
    expect(subagentWire(draft({ system: "   " }))).not.toHaveProperty("system");
    expect(subagentWire(draft({ system: "" }))).not.toHaveProperty("system");
    // Names, descriptions and models are trimmed; unset fields are omitted, never null.
    expect(subagentWire(draft({ name: " reviewer ", description: " plan ", model: " m/one " })))
      .toEqual({ name: "reviewer", description: "plan", model: "m/one" });
    expect(subagentWire(draft({ model: "  " }))).not.toHaveProperty("model");
  });
});

describe("role validation (#362 backend contract mirrors)", () => {
  it("accepts a minimal role and rejects the name shapes the Host refuses", () => {
    expect(validateSubagentDraft(draft(), [])).toEqual({});
    expect(validateSubagentDraft(draft({ name: "" }), [])).toMatchObject({ name: expect.stringContaining("Enter a role name") });
    expect(validateSubagentDraft(draft({ name: "Reviewer" }), [])).toHaveProperty("name");
    expect(validateSubagentDraft(draft({ name: "1reviewer" }), [])).toHaveProperty("name");
    expect(validateSubagentDraft(draft({ name: "re viewer" }), [])).toHaveProperty("name");
    expect(validateSubagentDraft(draft({ name: "r".repeat(65) }), [])).toHaveProperty("name");
    expect(validateSubagentDraft(draft({ name: "r".repeat(64) }), [])).not.toHaveProperty("name");
    expect(validateSubagentDraft(draft({ name: "reviewer-2_x" }), [])).not.toHaveProperty("name");
    expect(validateSubagentDraft(draft({ name: " reviewer " }), [])).not.toHaveProperty("name");
  });

  it("reserves general-purpose and requires unique names", () => {
    expect(validateSubagentDraft(draft({ name: "general-purpose" }), []).name).toContain("reserved");
    expect(validateSubagentDraft(draft(), [draft({ name: "reviewer" })]).name).toContain("already uses");
    expect(validateSubagentDraft(draft({ name: "reviewer " }), [draft({ name: "reviewer" })]).name).toContain("already uses");
    // Editing an existing role may keep its own name.
    expect(validateSubagentDraft(draft(), [draft({ name: "reviewer" })], 0)).not.toHaveProperty("name");
  });

  it("requires a trimmed description of at most 300 characters and an 8,000 budget across roles", () => {
    expect(validateSubagentDraft(draft({ description: "   " }), []).description).toContain("Describe what this role is for");
    expect(validateSubagentDraft(draft({ description: "d".repeat(300) }), [])).not.toHaveProperty("description");
    expect(validateSubagentDraft(draft({ description: "d".repeat(301) }), []).description).toContain("300");
    const others = [draft({ name: "one", description: "d".repeat(4000) }), draft({ name: "two", description: "d".repeat(3999) })];
    expect(validateSubagentDraft(draft({ description: "x" }), others)).not.toHaveProperty("description");
    expect(validateSubagentDraft(draft({ description: "xx" }), others).description).toContain("8,000");
    // The role being edited does not count itself twice: 26 × 300 + its own 300 fits, its own 300 twice would not.
    const atBudget = Array.from({ length: 26 }, (_, index) => draft({ name: `role-${index}`, description: "d".repeat(300) }));
    expect(validateSubagentDraft(draft({ description: "d".repeat(300) }), atBudget, 0)).not.toHaveProperty("description");
    expect(validateSubagentDraft(draft({ description: "d".repeat(300) }), atBudget)).toHaveProperty("description");
  });

  it("limits the custom model id and the role instructions", () => {
    expect(validateSubagentDraft(draft({ model: "   " }), []).model).toBeUndefined();
    expect(validateSubagentDraft(draft({ model: "m".repeat(500) }), [])).not.toHaveProperty("model");
    expect(validateSubagentDraft(draft({ model: "m".repeat(501) }), []).model).toContain("500");
    expect(validateSubagentDraft(draft({ system: "s".repeat(50_000) }), [])).not.toHaveProperty("system");
    expect(validateSubagentDraft(draft({ system: "s".repeat(50_001) }), []).system).toContain("50,000");
    expect(validateSubagentDraft(draft({ system: "   " }), [])).not.toHaveProperty("system");
  });

  it("reports collection usage and blocks saving beyond 32 roles or the description budget", () => {
    expect(descriptionUsage([draft({ description: "abc" }), draft({ name: "two", description: "  de  " })])).toEqual({ used: 5, remaining: 7995, overBudget: false });
    const empty = validateSubagentCollection([]);
    expect(empty).toMatchObject({ valid: true, roles: { used: 0, overLimit: false }, descriptions: { used: 0, remaining: 8000, overBudget: false } });
    const full = validateSubagentCollection(Array.from({ length: 32 }, (_, index) => draft({ name: `role-${index}` })));
    expect(full.valid).toBe(true);
    const tooMany = validateSubagentCollection(Array.from({ length: 33 }, (_, index) => draft({ name: `role-${index}` })));
    expect(tooMany.valid).toBe(false);
    expect(tooMany.roles.overLimit).toBe(true);
    const overBudget = validateSubagentCollection([draft({ description: "d".repeat(4000) }), draft({ name: "two", description: "d".repeat(4001) })]);
    expect(overBudget.valid).toBe(false);
    expect(overBudget.descriptions.overBudget).toBe(true);
    expect(overBudget.descriptions.remaining).toBe(-1);
    // A duplicate name anywhere blocks the whole save.
    expect(validateSubagentCollection([draft(), draft()]).valid).toBe(false);
  });
});

describe("wire conversion", () => {
  it("starts from the Agent's normalised roles", () => {
    expect(subagentDraft({ name: "planner", description: "Plans" })).toEqual({ name: "planner", description: "Plans", model: "", system: "" });
    expect(subagentDraft({ name: "planner", description: "Plans", model: "openai/gpt", thinking: "high", system: "Be terse" }))
      .toEqual({ name: "planner", description: "Plans", model: "openai/gpt", thinking: "high", system: "Be terse" });
  });

  it("omits unset optional fields instead of sending null", () => {
    expect(subagentWire(draft({ model: "  ", system: "   " }))).toEqual({ name: "reviewer", description: "Reviews a draft plan" });
    // Role instructions keep their exact text: only an all-blank value is unset.
    expect(subagentWire(draft({ name: " reviewer ", description: " Reviews ", model: " openai/gpt ", thinking: "low", system: " Be terse " })))
      .toEqual({ name: "reviewer", description: "Reviews", model: "openai/gpt", thinking: "low", system: " Be terse " });
    expect(subagentsWire([draft(), draft({ name: "writer" })])).toHaveLength(2);
    expect(subagentsWire([])).toEqual([]);
  });

  it("provides a blank draft for a new role", () => {
    expect(emptySubagentDraft()).toEqual({ name: "", description: "", model: "", system: "" });
  });
});

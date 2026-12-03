import { describe, it, expect } from "vitest";
import { SessionRouter } from "../src/session-router.js";
import { InProcessEventStreamHub } from "@oma-server/event-log";
import {
  createMemoryStores,
  InMemoryAgentFileStore,
  InMemorySkillStore,
} from "@oma-server/store-memory";
import { packSkillBundle, type Agent, type AgentStoreCreateInput, type DelegationOrigin } from "@oma-server/store";
import { WORKSPACE_INSTRUCTIONS } from "@oma-server/sandbox";
import type { Adapter, AdapterInput, SessionEvent } from "@open-managed-agents/adapter-core";
import { journalWriter } from "@open-managed-agents/adapter-mock";
import { availableSubagentsSection, childInstructions, SUBAGENT_BASE_INSTRUCTIONS } from "../src/index.js";

const AGENT: Agent = {
  id: "agent_1",
  tenantId: "tenant_1",
  name: "Test",
  model: "m",
  system: "You are helpful",
  runtime: "pi-agent",
  // Opt out of the mandatory sandbox (#54): these tests run with no
  // toolExecutorFactory and assert on the captured AdapterInput, so the agent
  // must be opted-out to avoid the sandbox_unavailable fail-loud path.
  sandbox: { enabled: false },
  createdAt: new Date(),
  updatedAt: new Date(),
};

/** An Adapter that records the AdapterInput it was called with, then ends. */
function capturingAdapter(): { adapter: Adapter; last: () => AdapterInput | undefined } {
  let captured: AdapterInput | undefined;
  const adapter: Adapter = {
    async run(input: AdapterInput) {
      const write = journalWriter(input);
      captured = input;
      await write({
        id: "evt_1",
        timestamp: "2024-01-01T00:00:00.000Z",
        type: "agent.message",
        content: [{ type: "text", text: "ok" }],
      } as SessionEvent);
      return "finished";
    },
  };
  return { adapter, last: () => captured };
}

async function runOneTurn(deps: {
  agentFileStore?: InMemoryAgentFileStore;
  skillStore?: InMemorySkillStore;
  agent?: Agent;
  thinking?: Agent["thinking"];
  delegation?: DelegationOrigin;
  loopId?: string;
  /** A Tenant Agent the Router reads live, with `snapshotRoles` frozen on the Session. */
  liveAgent?: AgentStoreCreateInput;
  snapshotRoles?: Agent["subagents"];
}) {
  const { eventLogStore, pendingEventStore, sessionStore, agentStore } = createMemoryStores();
  const eventStreamHub = new InProcessEventStreamHub();
  const { adapter, last } = capturingAdapter();
  const live = deps.liveAgent ? await agentStore.create(deps.liveAgent) : undefined;
  const agent = live ? { ...AGENT, id: live.id, subagents: deps.snapshotRoles } : deps.agent ?? AGENT;

  const router = new SessionRouter({
    eventLogStore,
    pendingEventStore,
    sessionStore,
    eventStreamHub,
    resolveAdapter: () => adapter,
    agentFileStore: deps.agentFileStore,
    skillStore: deps.skillStore,
    agentStore: live ? agentStore : undefined,
  });

  const session = await sessionStore.create({
    tenantId: agent.tenantId,
    agentId: agent.id,
    agent,
    workspaceId: "ws_test",
    delegation: deps.delegation,
    loopId: deps.loopId,
  });
  if (deps.thinking !== undefined) await sessionStore.setThinking(session.id, deps.thinking);
  await pendingEventStore.enqueue(session.id, {
    type: "user.message",
    data: { content: [{ type: "text", text: "hi" }] },
    sessionThreadId: "sthr_primary",
  });
  await router.handleNewEvent(session.id, agent);
  return last();
}

describe("session-router: Agent Files → appendSystemPrompt", () => {
  it("assembles Files in fixed order IDENTITY → SOUL → USER → MEMORY", async () => {
    const agentFileStore = new InMemoryAgentFileStore();
    // Insert out of order to prove the router imposes the canonical order.
    await agentFileStore.upsert("tenant_1", "agent_1", "USER", "U");
    await agentFileStore.upsert("tenant_1", "agent_1", "MEMORY", "M");
    await agentFileStore.upsert("tenant_1", "agent_1", "IDENTITY", "I");
    await agentFileStore.upsert("tenant_1", "agent_1", "SOUL", "S");

    const input = await runOneTurn({ agentFileStore });
    expect(input?.agent.appendSystemPrompt).toEqual(["I", "S", "U", "M"]);
  });

  it("skips missing files", async () => {
    const agentFileStore = new InMemoryAgentFileStore();
    await agentFileStore.upsert("tenant_1", "agent_1", "IDENTITY", "I");
    await agentFileStore.upsert("tenant_1", "agent_1", "USER", "U");

    const input = await runOneTurn({ agentFileStore });
    expect(input?.agent.appendSystemPrompt).toEqual(["I", "U"]);
  });

  it("no store ⇒ appendSystemPrompt undefined (no regression)", async () => {
    const input = await runOneTurn({});
    expect(input?.agent.appendSystemPrompt).toBeUndefined();
  });
});

describe("session-router: equipped Skills → in-sandbox skillPaths (/skills/<skill-name>)", () => {
  it("passes each valid equipped Skill by name while resolving content by ID", async () => {
    // Skills are not materialized on the Host — the Sandbox Manager installs
    // them at /skills/<skill-name> (ADR-0022), and `skillPaths` carries those
    // in-sandbox roots so Pi's sandbox-mapped read tool can load them.
    const skillStore = new InMemorySkillStore();
    const packed = await packSkillBundle([{ path: "SKILL.md", body: new TextEncoder().encode("---\nname: greeter\n---\nhi") }]);
    const skill = await skillStore.create({
      tenantId: "tenant_1",
      name: "greeter",
      description: "greets",
      ownerType: "agent",
      ownerId: "agent_1",
      bundleSha256: packed.sha256,
      bundleSize: packed.size,
    });

    const agent: Agent = { ...AGENT, skills: [skill.id] };
    const input = await runOneTurn({ skillStore, agent });

    expect(input?.agent.skillPaths).toEqual(["/skills/greeter"]);
    expect(input?.agent.skillDescriptors).toEqual([
      {
        name: "greeter",
        description: "greets",
        path: "/skills/greeter/SKILL.md",
      },
    ]);
  });

  it("skips a Skill without a Skill Bundle (never becomes a skillPath)", async () => {
    // A Skill with no bundle has no files to install, so it is not offered.
    const skillStore = new InMemorySkillStore();
    const empty = await skillStore.create({
      tenantId: "tenant_1",
      name: "empty",
      description: "no files",
      ownerType: "agent",
      ownerId: "agent_1",
    });

    const agent: Agent = { ...AGENT, skills: [empty.id] };
    const input = await runOneTurn({ skillStore, agent });

    expect(input?.agent.skillPaths).toBeUndefined();
  });

  it("no equipped Skills ⇒ skillPaths undefined", async () => {
    const skillStore = new InMemorySkillStore();
    const input = await runOneTurn({ skillStore });
    expect(input?.agent.skillPaths).toBeUndefined();
  });
});


describe("session-router: Child Sessions never inherit the Agent's prompt (#361)", () => {
  const DELEGATION: DelegationOrigin = {
    parentSessionId: "sess_parent",
    parentTurnId: "turn_parent",
    parentToolUseId: "call_1",
    sandboxSessionId: "sess_parent",
  };

  it("replaces the Agent's system and Files with the fixed sub-task instructions", async () => {
    const agentFileStore = new InMemoryAgentFileStore();
    await agentFileStore.upsert("tenant_1", "agent_1", "IDENTITY", "PARENT-IDENTITY");
    await agentFileStore.upsert("tenant_1", "agent_1", "MEMORY", "PARENT-MEMORY");

    // The harness only enqueues an ordinary user input: a Child Session's
    // restriction is keyed on the Session, not on a DelegationExecution.
    const input = await runOneTurn({ agentFileStore, delegation: DELEGATION });

    expect(input?.agent.system).toBe("");
    expect(input?.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS]);
    expect(JSON.stringify(input?.agent)).not.toContain("PARENT-");
  });

  it("leaves a top-level Session's Agent system and Files untouched", async () => {
    const agentFileStore = new InMemoryAgentFileStore();
    await agentFileStore.upsert("tenant_1", "agent_1", "IDENTITY", "I");

    const input = await runOneTurn({ agentFileStore });

    expect(input?.agent.system).toBe("You are helpful");
    expect(input?.agent.appendSystemPrompt).toEqual(["I"]);
  });

  it("orders the fixed base instructions before the Workspace constraints", () => {
    expect(childInstructions({ sandboxed: false })).toEqual([SUBAGENT_BASE_INSTRUCTIONS]);
    expect(childInstructions({ sandboxed: true }))
      .toEqual([SUBAGENT_BASE_INSTRUCTIONS, WORKSPACE_INSTRUCTIONS]);
  });

  it("places the role's own instructions between the base and the Workspace constraints (#362)", () => {
    expect(childInstructions({ sandboxed: true, system: "Review strictly." }))
      .toEqual([SUBAGENT_BASE_INSTRUCTIONS, "Review strictly.", WORKSPACE_INSTRUCTIONS]);
    // A blank role instruction is no instruction at all.
    expect(childInstructions({ sandboxed: false, system: "   " })).toEqual([SUBAGENT_BASE_INSTRUCTIONS]);
  });

  it("gives the role's instructions to its own Child Session only", async () => {
    const agent = { ...AGENT, subagents: [{ name: "reviewer", description: "Reviews", system: "ROLE-INSTRUCTIONS" }] };
    const child = await runOneTurn({ agent, delegation: { ...DELEGATION, subagent: { name: "reviewer", system: "ROLE-INSTRUCTIONS" } } });
    expect(child?.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS, "ROLE-INSTRUCTIONS"]);
    // The parent Agent's roles are never its child's instructions.
    const other = await runOneTurn({ agent, delegation: { ...DELEGATION, subagent: { name: "planner" } } });
    expect(other?.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS]);
    expect(JSON.stringify(child?.agent)).not.toContain("Reviews");
  });

  it("runs its role's fixed model on a direct user input, not the Agent's current model", async () => {
    const input = await runOneTurn({ agent: { ...AGENT, model: "agent/current" },
      delegation: { ...DELEGATION, subagent: { name: "reviewer", model: "role/fixed" } } });
    expect(input?.agent.model).toBe("role/fixed");
  });

  it("pins a role's thinking level strictly and labels it as the role's", async () => {
    const input = await runOneTurn({ agent: { ...AGENT, thinking: "off" },
      delegation: { ...DELEGATION, subagent: { name: "reviewer", thinking: "high" } } });
    expect(input?.execution).toMatchObject({ isChild: true, thinking: "high", thinkingSource: "subagent" });
    // A child without a role keeps the existing thinking rules.
    const plain = await runOneTurn({ agent: { ...AGENT, thinking: "off" }, delegation: DELEGATION });
    expect(plain?.execution?.thinking).toBeUndefined();
    expect(plain?.execution?.thinkingSource).toBeUndefined();
  });
});


describe("Session thinking precedence", () => {
  it.each([
    [undefined, "medium"], [null, "medium"], ["off", "off"], ["max", "max"],
  ] as const)("uses Session preference %s over Agent medium", async (thinking, expected) => {
    const input = await runOneTurn({ agent: { ...AGENT, thinking: "medium" }, thinking });
    expect(input?.agent.thinking).toBe(expected);
  });
});


describe("session-router: <available_subagents> discovery (#362)", () => {
  const ROLES: Agent["subagents"] = [
    { name: "reviewer", description: "Reviews the work", model: "role/secret-model", thinking: "high", system: "SECRET-INSTRUCTIONS" },
    { name: "planner", description: "Plans\nthe work" },
  ];

  it("lists names and descriptions on a top-level Session after the Workspace constraints", async () => {
    const input = await runOneTurn({ agent: { ...AGENT, subagents: ROLES } });
    const section = input?.agent.appendSystemPrompt?.at(-1) ?? "";
    expect(section).toBe(availableSubagentsSection(ROLES!));
    expect(section).toContain("<available_subagents>");
    expect(section).toContain("- reviewer: Reviews the work");
    expect(section).toContain("- planner: Plans the work");
    // Nothing a role keeps to itself reaches the parent.
    for (const hidden of ["role/secret-model", "high", "SECRET-INSTRUCTIONS"]) expect(section).not.toContain(hidden);
  });

  it("lists the full configured set, one line per role, with descriptions made single-line", async () => {
    const many = Array.from({ length: 32 }, (_, index) => ({ name: `role-${index}`, description: `Role ${index}\nsecond line` }));
    const section = (await runOneTurn({ agent: { ...AGENT, subagents: many } }))?.agent.appendSystemPrompt?.at(-1) ?? "";
    expect(section.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(32);
    expect(section).toContain("- role-0: Role 0 second line");
    expect(section).toContain("- role-31: Role 31 second line");
  });

  it("adds nothing for an Agent without roles", async () => {
    expect((await runOneTurn({}))?.agent.appendSystemPrompt).toBeUndefined();
    expect((await runOneTurn({ agent: { ...AGENT, subagents: [] } }))?.agent.appendSystemPrompt).toBeUndefined();
  });

  it("follows a Loop Session's snapshot roles, not the live Agent", async () => {
    const liveAgent: AgentStoreCreateInput = { tenantId: "tenant_1", name: "Live", model: "m", system: "You are helpful",
      runtime: "pi-agent", sandbox: { enabled: false }, subagents: [{ name: "live-role", description: "Added after the trigger" }] };
    const loop = await runOneTurn({ liveAgent, snapshotRoles: ROLES, loopId: "loop_1" });
    expect(loop?.agent.appendSystemPrompt?.at(-1)).toContain("- reviewer: Reviews the work");
    expect(loop?.agent.appendSystemPrompt?.at(-1)).not.toContain("live-role");
    // An ordinary Session reads the Agent's roles on this Turn.
    const ordinary = await runOneTurn({ liveAgent, snapshotRoles: ROLES });
    expect(ordinary?.agent.appendSystemPrompt?.at(-1)).toContain("- live-role: Added after the trigger");
  });

  it("never shows a Child Session the roles, only its own frozen one", async () => {
    const input = await runOneTurn({ agent: { ...AGENT, subagents: ROLES },
      delegation: { parentSessionId: "p", parentTurnId: "t", parentToolUseId: "c", sandboxSessionId: "p", subagent: { name: "reviewer" } } });
    expect(JSON.stringify(input?.agent.appendSystemPrompt)).not.toContain("<available_subagents>");
    expect(JSON.stringify(input?.agent.appendSystemPrompt)).not.toContain("Reviews the work");
  });
});

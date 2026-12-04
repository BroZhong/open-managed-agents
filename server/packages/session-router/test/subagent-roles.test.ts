import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createMemoryStores } from "@oma-server/store-memory";
import { DefaultSandboxManager, DefaultTurnSandboxes, FakeSandboxClient, fakeEnvironments, WORKSPACE_INSTRUCTIONS } from "@oma-server/sandbox";
import { InProcessEventStreamHub } from "@oma-server/event-log";
import type { Agent, AgentSubagent, SessionEvent } from "@oma-server/store";
import type { Adapter, AdapterInput } from "@open-managed-agents/adapter-core";
import { journalWriter } from "@open-managed-agents/adapter-mock";
import { SessionRouter } from "../src/session-router.js";
import { SUBAGENT_BASE_INSTRUCTIONS } from "../src/index.js";
import { DelegationCoordinator } from "../src/delegation-coordinator.js";
import type { TurnJournal } from "../src/turn-journal.js";

type Capabilities = Parameters<NonNullable<ConstructorParameters<typeof DelegationCoordinator>[0]["modelCapabilities"]>>[0];

/**
 * A parent Turn's delegation capability, on the memory stores, with the roles a
 * Turn would have discovered. No Adapter runs: these tests decide what a call
 * is accepted as, and what it leaves behind when it is refused.
 */
async function harness(options: { roles?: AgentSubagent[]; maxConcurrent?: number; capabilities?: (input: Capabilities) => Promise<{ ok: true } | { ok: false; error: string }> } = {}) {
  const stores = createMemoryStores();
  const agent = await stores.agentStore.create({ tenantId: "tenant", name: "Agent", model: "parent/model", system: "parent", runtime: "pi-agent",
    sandbox: { enabled: true }, subagents: options.roles });
  const workspace = await stores.workspaceStore.create({ tenantId: "tenant" });
  const parent = await stores.sessionStore.create({ tenantId: "tenant", agentId: agent.id, agent, workspaceId: workspace.id });
  const input = await stores.pendingEventStore.enqueue(parent.id, { type: "user.message", data: {}, sessionThreadId: "sthr_primary" });
  const claim = await stores.pendingEventStore.claim(parent.id, "host", 30_000);
  const calls: Capabilities[] = [];
  const coordinator = new DelegationCoordinator({
    store: stores.delegationStore, pending: stores.pendingEventStore, sessions: stores.sessionStore,
    wake() {}, check() {}, maxSteps: 30, maxConcurrent: options.maxConcurrent ?? 4,
    modelCapabilities: async (capability) => {
      calls.push(capability);
      return options.capabilities ? options.capabilities(capability) : { ok: true };
    },
  });
  const capability = coordinator.capability({ session: parent, agent, turnId: "turn",
    fence: { eventId: input.id, ...claim! }, signal: new AbortController().signal,
    effectiveConfig: { model: "parent/model" }, journal: {} as TurnJournal });
  const accept = (subagentType: string | undefined, toolUseId: string, extra: { resume?: string; thinking?: string } = {}) =>
    capability.delegate({ prompt: "task", runInBackground: true, ...(subagentType ? { subagentType } : {}), ...extra }, { toolUseId });
  const executions = () => stores.delegationStore.listExecutions("tenant", { callerSessionId: parent.id, limit: 100 });
  const liveAgent = (await stores.agentStore.getById(agent.id))!;
  const fence = { eventId: input.id, ownerId: claim!.ownerId, generation: claim!.generation };
  return { stores, agent: liveAgent, parent, capability, fence, accept, calls, executions };
}

const ROLES: AgentSubagent[] = [
  { name: "reviewer", description: "Reviews work", model: "role/reviewer-model", thinking: "high", system: "Review strictly." },
  { name: "planner", description: "Plans work", thinking: "low" },
  { name: "plain", description: "Does a plain sub-task" },
];

describe("delegation role resolution (#362)", () => {
  it("accepts a named child with the role's frozen snapshot, model, source and thinking", async () => {
    const h = await harness({ roles: ROLES });
    const output = await h.accept("reviewer", "call-1") as { childId: string };
    const [execution] = await h.executions();
    expect(execution).toMatchObject({ subagentType: "reviewer", model: "role/reviewer-model", modelSource: "subagent", thinking: "high" });
    const child = (await h.stores.delegationStore.getChild("tenant", output.childId))!;
    expect(child.delegation?.subagent).toEqual({ name: "reviewer", model: "role/reviewer-model", thinking: "high", system: "Review strictly." });
    // The preflight asked about the role's target model and level, once, read-only.
    expect(h.calls).toEqual([{ tenantId: "tenant", model: "role/reviewer-model", thinking: "high" }]);
  });

  it("inherits the calling parent Turn model for a role without one", async () => {
    const h = await harness({ roles: ROLES });
    await h.accept("planner", "call-1");
    const [execution] = await h.executions();
    expect(execution).toMatchObject({ model: "parent/model", modelSource: "parent", thinking: "low" });
    expect(h.calls).toEqual([{ tenantId: "tenant", model: "parent/model", thinking: "low" }]);
  });

  it("keeps a general-purpose call unchanged, with no snapshot and no query index", async () => {
    const h = await harness({ roles: ROLES });
    await h.accept(undefined, "call-1");
    const [execution] = await h.executions();
    expect(execution.subagentType).toBeUndefined();
    expect(execution).toMatchObject({ model: "parent/model", modelSource: "parent" });
    expect((await h.stores.delegationStore.getChild("tenant", execution.childId))?.delegation?.subagent).toBeUndefined();
  });

  it("refuses an unknown role before anything exists, so no slot is taken", async () => {
    const h = await harness({ roles: ROLES, maxConcurrent: 1 });
    await expect(h.accept("ghost", "call-1")).rejects.toThrow('Unknown subagent_type "ghost"');
    expect(await h.executions()).toEqual([]);
    expect((await h.stores.sessionStore.list("tenant")).data).toHaveLength(1);
    expect(await h.stores.pendingEventStore.count(h.parent.id)).toBe(1);
    // The refused call took no admission place: a real child is accepted.
    const accepted = await h.accept("plain", "call-2") as { childId: string };
    expect((await h.stores.delegationStore.getChild("tenant", accepted.childId))?.delegation?.parentSessionId).toBe(h.parent.id);
  });

  it("makes another Agent's roles invisible", async () => {
    const h = await harness({ roles: ROLES });
    const other = await h.stores.agentStore.create({ tenantId: "tenant", name: "Other", model: "m", system: "s", runtime: "pi-agent",
      subagents: [{ name: "outsider", description: "Not this Agent's" }] });
    expect(other.subagents?.map((role) => role.name)).toEqual(["outsider"]);
    await expect(h.accept("outsider", "call-1")).rejects.toThrow('Unknown subagent_type "outsider"');
    expect(await h.executions()).toEqual([]);
  });

  it("never accepts the reserved general-purpose name as a role", async () => {
    const h = await harness({ roles: ROLES });
    await h.accept("general-purpose", "call-1");
    const [execution] = await h.executions();
    expect(execution.subagentType).toBeUndefined();
  });
});

describe("delegation capability preflight (#362)", () => {
  it("refuses an unavailable role model with no Child Session, execution, wait or slot", async () => {
    const h = await harness({ roles: ROLES, maxConcurrent: 1,
      capabilities: async ({ model }) => model === "role/reviewer-model" ? { ok: false, error: "The subagent model role/reviewer-model is unavailable for this Tenant." } : { ok: true } });
    await expect(h.accept("reviewer", "call-1")).rejects.toThrow("role/reviewer-model is unavailable");
    expect(await h.executions()).toEqual([]);
    expect(await h.stores.pendingEventStore.count(h.parent.id)).toBe(1);
    expect((await h.stores.sessionStore.list("tenant")).data).toHaveLength(1);
    expect(await h.stores.eventLogStore.getEvents(h.parent.id)).toMatchObject({ data: [] });
    // One place was available and nothing took it.
    await h.accept("plain", "call-2");
    expect(await h.executions()).toHaveLength(1);
  });

  it("checks a caller's thinking argument when the role names none", async () => {
    const h = await harness({ roles: ROLES,
      capabilities: async ({ thinking }) => thinking === "max" ? { ok: false, error: "The subagent model parent/model does not support thinking level \"max\"." } : { ok: true } });
    await expect(h.accept("plain", "call-1", { thinking: "max" })).rejects.toThrow("does not support thinking level");
    expect(await h.executions()).toEqual([]);
    await h.accept("plain", "call-2", { thinking: "low" });
    expect(await h.executions()).toHaveLength(1);
  });

  it("checks the role's level, not the tool argument it outranks", async () => {
    const h = await harness({ roles: ROLES,
      capabilities: async ({ thinking }) => thinking === "high" ? { ok: false, error: "role level unsupported" } : { ok: true } });
    await expect(h.accept("reviewer", "call-1", { thinking: "low" })).rejects.toThrow("role level unsupported");
    expect(h.calls).toEqual([{ tenantId: "tenant", model: "role/reviewer-model", thinking: "high" }]);
  });
});

describe("delegation role thinking priority (#362)", () => {
  it("lets the role's level outrank the tool argument and the Agent default", async () => {
    const h = await harness({ roles: ROLES });
    await h.accept("reviewer", "call-1", { thinking: "off" });
    const [execution] = await h.executions();
    expect(execution.thinking).toBe("high");
  });

  it("keeps the tool argument when the role configures no level", async () => {
    const h = await harness({ roles: ROLES });
    await h.accept("plain", "call-1", { thinking: "low" });
    const [execution] = await h.executions();
    expect(execution.thinking).toBe("low");
  });

  it("lets a resume set a new tool level when the role configures none", async () => {
    const h = await harness({ roles: ROLES });
    const created = await h.accept("plain", "call-1") as { childId: string };
    expect((await h.executions())[0]?.thinking).toBeUndefined();
    const resumed = await h.accept("plain", "call-2", { resume: created.childId, thinking: "medium" }) as { executionId: string };
    expect(await h.stores.delegationStore.getExecution("tenant", resumed.executionId))
      .toMatchObject({ childId: created.childId, thinking: "medium", modelSource: "parent" });
    expect(h.calls[1]).toEqual({ tenantId: "tenant", model: "parent/model", thinking: "medium" });
  });

  it("applies the role's level on resume, whatever the caller passes", async () => {
    const h = await harness({ roles: ROLES });
    const created = await h.accept("reviewer", "call-1") as { childId: string };
    const resumed = await h.accept("reviewer", "call-2", { resume: created.childId, thinking: "off" }) as { executionId: string; childId: string };
    const execution = await h.stores.delegationStore.getExecution("tenant", resumed.executionId);
    expect(execution).toMatchObject({ childId: created.childId, model: "role/reviewer-model", modelSource: "subagent", thinking: "high", subagentType: "reviewer" });
  });
});

describe("delegation role snapshot immutability (#362)", () => {
  it("is unaffected by editing, renaming or deleting the role", async () => {
    const h = await harness({ roles: ROLES });
    const created = await h.accept("reviewer", "call-1") as { childId: string };
    // The role loses its model and thinking, gains a system and is renamed.
    await h.stores.agentStore.update(h.agent.id, { subagents: [{ name: "auditor", description: "Now an auditor", system: "New text." }] });

    const resumed = await h.accept("reviewer", "call-2", { resume: created.childId }) as { executionId: string };
    expect(await h.stores.delegationStore.getExecution("tenant", resumed.executionId)).toMatchObject({
      model: "role/reviewer-model", modelSource: "subagent", thinking: "high", subagentType: "reviewer" });
    expect((await h.stores.delegationStore.getChild("tenant", created.childId))?.delegation?.subagent)
      .toEqual({ name: "reviewer", model: "role/reviewer-model", thinking: "high", system: "Review strictly." });
    expect((await h.stores.delegationStore.childSubagents("tenant", [created.childId]))[created.childId])
      .toEqual({ name: "reviewer", model: "role/reviewer-model", thinking: "high", system: "Review strictly." });

    // The renamed role is unknown for a new child; the old name still resumes the child.
    await expect(h.accept("reviewer", "call-3")).rejects.toThrow('Unknown subagent_type "reviewer"');
    await h.accept("reviewer", "call-4", { resume: created.childId });
    // Deleting every role does not reach the child either.
    await h.stores.agentStore.update(h.agent.id, { subagents: [] });
    const afterDelete = await h.accept("reviewer", "call-5", { resume: created.childId }) as { executionId: string };
    expect(await h.stores.delegationStore.getExecution("tenant", afterDelete.executionId)).toMatchObject({ model: "role/reviewer-model", thinking: "high" });
  });

  it("never picks up a field the role did not configure at creation", async () => {
    const h = await harness({ roles: ROLES });
    const created = await h.accept("plain", "call-1") as { childId: string };
    await h.stores.agentStore.update(h.agent.id, { subagents: [{ name: "plain", description: "Plain", model: "role/late-model", thinking: "max", system: "Late." }] });
    const resumed = await h.accept("plain", "call-2", { resume: created.childId }) as { executionId: string };
    expect(await h.stores.delegationStore.getExecution("tenant", resumed.executionId))
      .toMatchObject({ model: "parent/model", modelSource: "parent" });
    expect((await h.stores.delegationStore.getChild("tenant", created.childId))?.delegation?.subagent).toEqual({ name: "plain" });
  });

  it("refuses switching a child to another role and leaves it untouched", async () => {
    const h = await harness({ roles: ROLES });
    const created = await h.accept("reviewer", "call-1") as { childId: string };
    await expect(h.accept("planner", "call-2", { resume: created.childId })).rejects.toThrow('created as subagent_type "reviewer"');
    const kept = await h.accept(undefined, "call-3", { resume: created.childId }) as { childId: string; executionId: string };
    expect(kept.childId).toBe(created.childId);
    expect(await h.stores.delegationStore.getExecution("tenant", kept.executionId)).toMatchObject({ subagentType: "reviewer", model: "role/reviewer-model" });
  });

  it("is idempotent for a repeated call even if the role changed or was deleted", async () => {
    const h = await harness({ roles: ROLES });
    const first = await h.accept("reviewer", "call-1") as { executionId: string; childId: string };
    await h.stores.agentStore.update(h.agent.id, { subagents: [{ name: "reviewer", description: "Changed", model: "role/other" }] });
    const repeated = await h.accept("reviewer", "call-1") as { executionId: string };
    expect(repeated.executionId).toBe(first.executionId);
    expect(await h.stores.delegationStore.getExecution("tenant", repeated.executionId)).toMatchObject({ model: "role/reviewer-model" });
    // Even a role deleted since answers with the execution it already accepted,
    // rather than an unknown-role error or a second Child Session.
    await h.stores.agentStore.update(h.agent.id, { subagents: [] });
    const afterDelete = await h.accept("reviewer", "call-1") as { executionId: string; childId: string };
    expect(afterDelete).toMatchObject({ executionId: first.executionId, childId: first.childId });
    expect(await h.executions()).toHaveLength(1);
    // A different call for the same tool would be a different execution; the
    // preflight is not re-run for the accepted one.
    expect(h.calls).toHaveLength(1);
  });

  it("keeps the frozen configuration through queued start and a Runner takeover", async () => {
    const h = await harness({ roles: ROLES });
    const created = await h.accept("reviewer", "call-1") as { executionId: string; childId: string };
    const claim = await h.stores.pendingEventStore.claim(created.childId, "child-owner", 60_000);
    const fence = { eventId: claim!.event.id, ownerId: claim!.ownerId, generation: claim!.generation };
    const started = await h.stores.delegationStore.startExecution(created.executionId, fence, "child-turn",
      { model: "role/reviewer-model", thinking: "high", runtime: "pi-agent", maxModelSteps: 30, modelSource: "subagent" });
    expect(started.effectiveConfig).toMatchObject({ model: "role/reviewer-model", thinking: "high", modelSource: "subagent", maxSteps: 30 });
    await h.stores.delegationStore.updateEffectiveConfig(created.executionId, fence, { thinking: "high", thinkingSource: "subagent" });
    expect((await h.stores.delegationStore.getExecution("tenant", created.executionId))?.effectiveConfig)
      .toMatchObject({ model: "role/reviewer-model", thinkingSource: "subagent" });
    // The lost owner's execution is continued by a claim that took its input over.
    await h.stores.pendingEventStore.releaseClaim!(created.childId, fence.eventId, fence);
    const next = (await h.stores.pendingEventStore.claim(created.childId, "replacement", 60_000))!;
    const resumed = await h.stores.delegationStore.startExecution(created.executionId, { eventId: next.event.id, ownerId: next.ownerId, generation: next.generation }, "child-turn", {});
    expect(resumed.effectiveConfig).toMatchObject({ model: "role/reviewer-model", thinking: "high", thinkingSource: "subagent" });
  });
});

describe("delegation role model inheritance (#362)", () => {
  it("re-reads the calling parent Turn model on every acceptance of a role without one", async () => {
    const h = await harness({ roles: ROLES });
    const coordinator = new DelegationCoordinator({ store: h.stores.delegationStore, pending: h.stores.pendingEventStore,
      sessions: h.stores.sessionStore, wake() {}, check() {}, maxSteps: 30, maxConcurrent: 4 });
    const agent: Agent = h.agent;
    const fence = h.fence;
    const capability = coordinator.capability({ session: h.parent, agent, turnId: "turn", fence,
      signal: new AbortController().signal, effectiveConfig: { model: "parent/model" }, journal: {} as TurnJournal });
    const created = await capability.delegate({ prompt: "task", runInBackground: true, subagentType: "plain" }, { toolUseId: "call-1" }) as { childId: string };
    // The parent Turn of a later resume runs another model.
    const resumed = coordinator.capability({ session: h.parent, agent, turnId: "later", fence,
      signal: new AbortController().signal, effectiveConfig: { model: "parent/newer" }, journal: {} as TurnJournal });
    const next = await resumed.delegate({ prompt: "again", runInBackground: true, resume: created.childId }, { toolUseId: "call-2" }) as { executionId: string };
    expect(await h.stores.delegationStore.getExecution("tenant", next.executionId)).toMatchObject({ model: "parent/newer", modelSource: "parent" });
  });
});

const event = (type: string, data: object = {}) => ({ id: randomUUID(), timestamp: new Date().toISOString(), type, ...data }) as SessionEvent;
const text = (message: string) => event("agent.message", { content: [{ type: "text", text: message }], stopReason: "stop" });

/**
 * The whole seam: a parent Turn discovers a role, delegates to it, and the
 * Child Session's own Turn is assembled from the frozen snapshot. Runs on the
 * memory stores with the fake Sandbox, so no model or cluster is involved.
 */
async function routerHarness(
  roles: AgentSubagent[],
  parentRun?: (input: AdapterInput, write: (event: SessionEvent) => Promise<void>) => Promise<void>,
) {
  const stores = createMemoryStores();
  const sandbox = new FakeSandboxClient();
  const agent = await stores.agentStore.create({ tenantId: "tenant", name: "Agent", model: "parent/model", system: "parent", runtime: "pi-agent",
    sandbox: { enabled: true }, environmentId: "env_test", subagents: roles });
  const workspace = await stores.workspaceStore.create({ tenantId: "tenant" });
  const parent = await stores.sessionStore.create({ tenantId: "tenant", agentId: agent.id, agent, workspaceId: workspace.id });
  const childInputs: AdapterInput[] = [];
  let delegated = false;
  const adapter: Adapter = { async run(input) {
    const write = journalWriter(input);
    if (input.execution?.isChild) { childInputs.push(input); await write(text("child done")); return "finished"; }
    if (input.subagents && !delegated) {
      delegated = true;
      if (parentRun) { await parentRun(input, write); return "finished"; }
      await write(event("agent.tool_use", { toolUseId: "call-1", name: "Agent", input: { prompt: "review", subagent_type: "reviewer" } }));
      const output = await input.subagents.delegate({ prompt: "review", subagentType: "reviewer", runInBackground: false }, { toolUseId: "call-1" });
      await write(event("agent.tool_result", { toolUseId: "call-1", content: [{ type: "text", text: JSON.stringify(output) }], isError: false }));
      return "finished";
    }
    await write(text("parent done"));
    return "finished";
  } };
  const router = new SessionRouter({
    ...stores, eventStreamHub: new InProcessEventStreamHub(), resolveAdapter: () => adapter,
    agentStore: stores.agentStore,
    sandboxes: new DefaultTurnSandboxes({ environments: fakeEnvironments(), manager: new DefaultSandboxManager({ sandboxClient: sandbox, environment: "test" }),
      bindings: stores.delegationStore, sessions: stores.sessionStore,
      workspaceMount: { bucket: "agentry", agentName: "agentry-workspace", pvName: "agentry-workspace-oss", credentialProviderName: "agentry-oss-rw" },
      onError: () => {} }),
    pendingClaimRetryMinMs: 10, pendingClaimRetryMaxMs: 20,
  });
  await stores.pendingEventStore.enqueue(parent.id, { type: "user.message", data: { content: [{ type: "text", text: "start" }] }, sessionThreadId: "sthr_primary" });
  await router.handleNewEvent(parent.id, agent);
  const [execution] = await stores.delegationStore.listExecutions("tenant", { callerSessionId: parent.id, limit: 10 });
  return { stores, router, parent, agent, execution, childInputs };
}

describe("two named Child Sessions end to end (#362)", () => {
  it("runs each role's own model and instructions without crossing into the other", async () => {
    const roles: AgentSubagent[] = [
      { name: "reviewer", description: "Reviews", model: "role/reviewer-model", system: "REVIEW-SYSTEM" },
      { name: "planner", description: "Plans", model: "role/planner-model", system: "PLAN-SYSTEM" },
    ];
    const h = await routerHarness(roles, async (input, write) => {
      for (const role of ["reviewer", "planner"]) {
        const call = `call-${role}`;
        await write(event("agent.tool_use", { toolUseId: call, name: "Agent", input: { prompt: role, subagent_type: role } }));
        const output = await input.subagents!.delegate({ prompt: role, subagentType: role, runInBackground: false }, { toolUseId: call });
        await write(event("agent.tool_result", { toolUseId: call, content: [{ type: "text", text: JSON.stringify(output) }], isError: false }));
      }
    });
    // Both children were accepted with their own role and ran their own Turn.
    const executions = await h.stores.delegationStore.listExecutions("tenant", { callerSessionId: h.parent.id, limit: 10 });
    expect(executions.map((execution) => [execution.subagentType, execution.model]).sort())
      .toEqual([["planner", "role/planner-model"], ["reviewer", "role/reviewer-model"]]);
    const bySystem = (system: string) => h.childInputs.find((input) => input.agent.appendSystemPrompt?.includes(system));
    const reviewer = bySystem("REVIEW-SYSTEM")!;
    const planner = bySystem("PLAN-SYSTEM")!;
    expect(reviewer.agent.model).toBe("role/reviewer-model");
    expect(reviewer.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS, "REVIEW-SYSTEM", WORKSPACE_INSTRUCTIONS]);
    expect(planner.agent.model).toBe("role/planner-model");
    expect(planner.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS, "PLAN-SYSTEM", WORKSPACE_INSTRUCTIONS]);
    expect(planner.agent.appendSystemPrompt).not.toContain("REVIEW-SYSTEM");
  });
});

describe("an asynchronous named Child Session end to end (#362)", () => {
  it("runs the frozen role after the parent Turn returns", async () => {
    const roles: AgentSubagent[] = [{ name: "reviewer", description: "Reviews", model: "role/reviewer-model", thinking: "high", system: "REVIEW-SYSTEM" }];
    const h = await routerHarness(roles, async (input, write) => {
      await write(event("agent.tool_use", { toolUseId: "call-1", name: "Agent", input: { prompt: "review", subagent_type: "reviewer", run_in_background: true } }));
      const output = await input.subagents!.delegate({ prompt: "review", subagentType: "reviewer", runInBackground: true }, { toolUseId: "call-1" });
      await write(event("agent.tool_result", { toolUseId: "call-1", content: [{ type: "text", text: JSON.stringify(output) }], isError: false }));
    });
    // The background child is claimed independently once the parent Turn ends.
    expect(await h.router.waitForIdle(4000)).toBe(true);
    const [child] = h.childInputs;
    expect(child?.agent.model).toBe("role/reviewer-model");
    expect(child?.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS, "REVIEW-SYSTEM", WORKSPACE_INSTRUCTIONS]);
    expect(child?.execution).toMatchObject({ isChild: true, thinking: "high", thinkingSource: "subagent" });
  });
});

describe("a named Child Session end to end (#362)", () => {
  it("runs its role's model, thinking and instructions, and keeps them after the role is deleted", async () => {
    const h = await routerHarness([{ name: "reviewer", description: "Reviews", model: "role/model", thinking: "low", system: "ROLE-SYSTEM" }]);
    expect(h.execution).toMatchObject({ subagentType: "reviewer", model: "role/model", modelSource: "subagent", thinking: "low" });
    const [child] = h.childInputs;
    expect(child?.agent.model).toBe("role/model");
    expect(child?.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS, "ROLE-SYSTEM", WORKSPACE_INSTRUCTIONS]);
    expect(child?.execution).toMatchObject({ isChild: true, thinking: "low", thinkingSource: "subagent" });

    // A direct user input to the same child, after the role was deleted, still
    // runs the snapshot: model, thinking and instructions.
    await h.stores.agentStore.update(h.agent.id, { subagents: [] });
    const session = (await h.stores.sessionStore.getById(h.execution.childId))!;
    await h.stores.pendingEventStore.enqueue(session.id, { type: "user.message", data: { content: [{ type: "text", text: "follow up" }] }, sessionThreadId: "sthr_primary" });
    await h.router.handleNewEvent(session.id, session.agent);
    expect(h.childInputs).toHaveLength(2);
    expect(h.childInputs[1]?.agent.model).toBe("role/model");
    expect(h.childInputs[1]?.agent.appendSystemPrompt).toEqual([SUBAGENT_BASE_INSTRUCTIONS, "ROLE-SYSTEM", WORKSPACE_INSTRUCTIONS]);
    expect(h.childInputs[1]?.execution).toMatchObject({ thinking: "low", thinkingSource: "subagent" });
  });
});

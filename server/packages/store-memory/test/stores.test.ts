import { describe, it, expect, beforeEach } from "vitest";
import { createMemoryStores, InMemoryPendingEventStore, type MemoryStores } from "../src/index.js";

describe("createMemoryStores", () => {
  let stores: MemoryStores;

  beforeEach(() => {
    stores = createMemoryStores();
  });

  describe("AgentStore", () => {
    it("creates and retrieves an agent", async () => {
      const agent = await stores.agentStore.create({
        tenantId: "t1",
        name: "Test Agent",
        model: "gpt-4",
        system: "You are helpful.",
        runtime: "mock",
      });
      expect(agent.id).toBeDefined();
      expect(agent.name).toBe("Test Agent");

      const found = await stores.agentStore.getById(agent.id);
      expect(found).toEqual(agent);
    });

    it("lists agents by tenant", async () => {
      await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      await stores.agentStore.create({ tenantId: "t2", name: "B", model: "m", system: "s", runtime: "pi-agent" });

      const result = await stores.agentStore.list("t1");
      expect(result.data).toHaveLength(1);
      expect(result.data[0].name).toBe("A");
    });

    it("updates an agent", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const updated = await stores.agentStore.update(agent.id, { name: "B" });
      expect(updated?.name).toBe("B");
    });

    it("binds, clears and reports the Agent's Environment per Tenant (ADR-0024)", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock", environmentId: "env_a" });
      expect(await stores.agentStore.usesEnvironment("t1", "env_a")).toBe(true);
      expect(await stores.agentStore.usesEnvironment("t2", "env_a")).toBe(false);
      await stores.agentStore.update(agent.id, { name: "B" });
      expect((await stores.agentStore.getById(agent.id))?.environmentId).toBe("env_a");
      await stores.agentStore.update(agent.id, { environmentId: null });
      expect((await stores.agentStore.getById(agent.id))?.environmentId).toBeUndefined();
      expect(await stores.agentStore.usesEnvironment("t1", "env_a")).toBe(false);
    });

    it("keeps, replaces and clears subagent roles, refusing a stale expectedUpdatedAt like PostgreSQL (#362)", async () => {
      const roles = [{ name: "researcher", description: "Finds sources", thinking: "high" as const }];
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock", subagents: roles });
      const read = await stores.agentStore.getById(agent.id);
      const stale = new Date(read!.updatedAt);
      const renamed = await stores.agentStore.update(agent.id, { name: "B" }, { expectedUpdatedAt: stale });
      expect(renamed?.subagents).toEqual(roles);
      // A second edit based on the same read loses, even within the same millisecond.
      await expect(stores.agentStore.update(agent.id, { subagents: [] }, { expectedUpdatedAt: stale }))
        .rejects.toMatchObject({ name: "AgentConflictError", code: "agent_conflict" });
      expect((await stores.agentStore.getById(agent.id))?.subagents).toEqual(roles);
      expect((await stores.agentStore.update(agent.id, { subagents: [] }))?.subagents).toEqual([]);
      expect(await stores.agentStore.update("agent_missing", { name: "C" }, { expectedUpdatedAt: stale })).toBeNull();
    });

    it("deletes an agent", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const deleted = await stores.agentStore.delete(agent.id);
      expect(deleted).toBe(true);
      expect(await stores.agentStore.getById(agent.id)).toBeNull();
    });
  });

  describe("SessionStore", () => {
    it("creates and retrieves a session bound to a workspace", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const ws = await stores.workspaceStore.create({ tenantId: "t1" });
      const session = await stores.sessionStore.create({ tenantId: "t1", agentId: agent.id, agent, workspaceId: ws.id });
      expect(session.status).toBe("idle");
      expect(session.workspaceId).toBe(ws.id);

      const found = await stores.sessionStore.getById(session.id);
      expect(found).toEqual(session);
    });

    it("excludes delegated children before pagination only when requested", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const ws = await stores.workspaceStore.create({ tenantId: "t1" });
      const input = { tenantId: "t1", agentId: agent.id, agent, workspaceId: ws.id };
      await stores.sessionStore.create({ ...input, delegation: {
        parentSessionId: "sess_parent", parentTurnId: "turn_parent", parentToolUseId: "tool_child", sandboxSessionId: "sess_parent",
      } });
      const roots = [await stores.sessionStore.create(input), await stores.sessionStore.create(input)];
      expect((await stores.sessionStore.list("t1")).data).toHaveLength(3);
      expect((await stores.sessionStore.list("t1", { excludeDelegated: false })).data).toHaveLength(3);
      const first = await stores.sessionStore.list("t1", { excludeDelegated: true, limit: 1 });
      expect(first.data.map((session) => session.id)).toEqual([roots[0].id]);
      expect(first.hasMore).toBe(true);
      const second = await stores.sessionStore.list("t1", { excludeDelegated: true, limit: 1, cursor: first.data[0].id });
      expect(second.data.map((session) => session.id)).toEqual([roots[1].id]);
      expect(second.hasMore).toBe(false);
    });

    it("updates status without touching the workspace binding", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const ws = await stores.workspaceStore.create({ tenantId: "t1", id: "bound" });
      const session = await stores.sessionStore.create({ tenantId: "t1", agentId: agent.id, agent, workspaceId: ws.id });

      const updated = await stores.sessionStore.updateStatus(session.id, "running");
      expect(updated?.status).toBe("running");
      expect(updated?.workspaceId).toBe("bound");
    });

    it("terminates a session", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const ws = await stores.workspaceStore.create({ tenantId: "t1" });
      const session = await stores.sessionStore.create({ tenantId: "t1", agentId: agent.id, agent, workspaceId: ws.id });

      const terminated = await stores.sessionStore.terminate(session.id);
      expect(terminated?.status).toBe("terminated");
      expect(terminated?.terminatedAt).toBeDefined();
      expect(terminated?.workspaceId).toBe(ws.id);
    });

    it("has no title until one is set, then setTitle persists it", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t1", name: "A", model: "m", system: "s", runtime: "mock" });
      const ws = await stores.workspaceStore.create({ tenantId: "t1" });
      const session = await stores.sessionStore.create({ tenantId: "t1", agentId: agent.id, agent, workspaceId: ws.id });
      expect(session.title).toBeUndefined();

      const titled = await stores.sessionStore.setTitle(session.id, "Hello there");
      expect(titled?.title).toBe("Hello there");
      const found = await stores.sessionStore.getById(session.id);
      expect(found?.title).toBe("Hello there");
    });

    it("setTitle returns null for a non-existent session", async () => {
      expect(await stores.sessionStore.setTitle("sess_missing", "x")).toBeNull();
    });
  });

  describe("WorkspaceMetadataStore", () => {
    it("auto-creates a workspace when no id is supplied", async () => {
      const ws = await stores.workspaceStore.create({ tenantId: "t1" });
      expect(ws.id).toMatch(/^ws_/);
      expect(ws.tenantId).toBe("t1");
    });

    it("uses a user-supplied id as-is and is idempotent", async () => {
      const first = await stores.workspaceStore.create({ tenantId: "t1", id: "shared" });
      const second = await stores.workspaceStore.create({ tenantId: "t1", id: "shared" });
      expect(first).toEqual(second);
      expect((await stores.workspaceStore.getById("t1", "shared"))?.id).toBe("shared");
    });

    it("isolates workspaces by tenant", async () => {
      await stores.workspaceStore.create({ tenantId: "t1", id: "ws" });
      await stores.workspaceStore.create({ tenantId: "t2", id: "ws" });
      expect(await stores.workspaceStore.getById("t1", "ws")).not.toBeNull();
      expect(await stores.workspaceStore.getById("t2", "ws")).not.toBeNull();
      expect(await stores.workspaceStore.getById("t3", "ws")).toBeNull();
    });

    it("stores a name and does not clobber it on idempotent re-create", async () => {
      const ws = await stores.workspaceStore.create({ tenantId: "t1", id: "named", name: "Files" });
      expect(ws.name).toBe("Files");
      const again = await stores.workspaceStore.create({ tenantId: "t1", id: "named", name: "Renamed" });
      expect(again.name).toBe("Files");
    });

    it("lists a tenant's workspaces ordered by created_at", async () => {
      await stores.workspaceStore.create({ tenantId: "t1", id: "a", name: "A" });
      await stores.workspaceStore.create({ tenantId: "t1", id: "b", name: "B" });
      await stores.workspaceStore.create({ tenantId: "t2", id: "c" });

      const list = await stores.workspaceStore.list("t1");
      expect(list.map((w) => w.id)).toEqual(["a", "b"]);
      expect(await stores.workspaceStore.list("t3")).toEqual([]);
    });
  });

  describe("EventLogStore", () => {
    it("appends and retrieves events with sequence numbers", async () => {
      const e1 = await stores.eventLogStore.append("s1", { type: "agent.message", data: { text: "hi" }, sessionThreadId: "th1" });
      const e2 = await stores.eventLogStore.append("s1", { type: "agent.message", data: { text: "bye" }, sessionThreadId: "th1" });

      expect(e1.seq).toBe(1);
      expect(e2.seq).toBe(2);

      const result = await stores.eventLogStore.getEvents("s1");
      expect(result.data).toHaveLength(2);
    });

    it("supports afterSeq pagination", async () => {
      await stores.eventLogStore.append("s1", { type: "a", data: {}, sessionThreadId: "th1" });
      await stores.eventLogStore.append("s1", { type: "b", data: {}, sessionThreadId: "th1" });
      await stores.eventLogStore.append("s1", { type: "c", data: {}, sessionThreadId: "th1" });

      const result = await stores.eventLogStore.getEvents("s1", { afterSeq: 1 });
      expect(result.data).toHaveLength(2);
      expect(result.data[0].type).toBe("b");
    });

    it("deduplicates retries by caller idempotency key", async () => {
      const first = await stores.eventLogStore.append("s1", {
        type: "user.message",
        data: { text: "first" },
        sessionThreadId: "th1",
        idempotencyKey: "pending:p1",
      });
      const retry = await stores.eventLogStore.append("s1", {
        type: "user.message",
        data: { text: "different retry body" },
        sessionThreadId: "th1",
        idempotencyKey: "pending:p1",
      });

      expect(retry).toEqual(first);
      expect((await stores.eventLogStore.getEvents("s1")).data).toHaveLength(1);
    });

    it("aggregates durable model usage by Session and API key", async () => {
      await stores.eventLogStore.append("s1", {
        type: "span.model_request_end",
        data: { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 25, cacheWriteTokens: 5 } },
        sessionThreadId: "th1",
        apiKeyId: "key_1",
      });
      await stores.eventLogStore.append("s1", {
        type: "span.model_request_end",
        data: { usage: { inputTokens: 0, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 } },
        sessionThreadId: "th1",
        apiKeyId: "key_2",
      });

      await expect(stores.eventLogStore.getUsage({ sessionId: "s1" })).resolves.toEqual({
        inputTokens: 100,
        outputTokens: 23,
        cacheReadTokens: 25,
        cacheWriteTokens: 5,
        totalTokens: 123,
        cacheHitRate: 0.25,
      });
      await expect(stores.eventLogStore.getUsage({ apiKeyId: "key_2" })).resolves.toEqual({
        inputTokens: 0,
        outputTokens: 3,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 3,
        cacheHitRate: null,
      });
      const byKey = await stores.eventLogStore.getUsageByApiKeyIds(["key_1", "key_2", "missing"]);
      expect(byKey.get("key_1")?.totalTokens).toBe(120);
      expect(byKey.get("key_2")?.totalTokens).toBe(3);
      expect(byKey.get("missing")).toMatchObject({ totalTokens: 0, cacheHitRate: null });
    });
  });

  describe("ApiKeyStore", () => {
    it("soft-revokes credentials but retains their history record", async () => {
      const { apiKey, rawKey } = await stores.apiKeyStore.create("t1", "key");

      expect(await stores.apiKeyStore.revoke("t1", apiKey.id)).toBe(true);
      expect(await stores.apiKeyStore.validate(rawKey)).toBeNull();
      expect(await stores.apiKeyStore.findByKeyHash(apiKey.keyHash)).toBeNull();
      expect(await stores.apiKeyStore.list("t1")).toEqual([
        expect.objectContaining({ id: apiKey.id, revokedAt: expect.any(Date) }),
      ]);
      expect(await stores.apiKeyStore.revoke("t1", apiKey.id)).toBe(false);
    });
  });

  describe("PendingEventStore", () => {
    it("claims and acknowledges in FIFO order", async () => {
      await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: { text: "first" }, sessionThreadId: "th1", apiKeyId: "key_1" });
      await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: { text: "second" }, sessionThreadId: "th1" });

      const first = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      expect(first?.event.data).toEqual({ text: "first" });
      expect(first?.event.apiKeyId).toBe("key_1");
      expect(await stores.pendingEventStore.ack("s1", first!.event.id, first!)).toBe(true);

      const second = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      expect(second?.event.data).toEqual({ text: "second" });
      expect(await stores.pendingEventStore.ack("s1", second!.event.id, second!)).toBe(true);

      expect(await stores.pendingEventStore.claim("s1", "host_a", 60_000)).toBeNull();
    });

    it("counts pending events", async () => {
      await stores.pendingEventStore.enqueue("s1", { type: "a", data: {}, sessionThreadId: "th1" });
      await stores.pendingEventStore.enqueue("s1", { type: "b", data: {}, sessionThreadId: "th1" });

      expect(await stores.pendingEventStore.count("s1")).toBe(2);
    });

    it("lists only the input no live attempt is executing (issue #114)", async () => {
      const first = await stores.pendingEventStore.enqueue("s1", { type: "a", data: {}, sessionThreadId: "th1" });
      const second = await stores.pendingEventStore.enqueue("s1", { type: "b", data: {}, sessionThreadId: "th1" });

      const ids = async (limit = 10) =>
        (await stores.pendingEventStore.listUnclaimed("s1", limit)).map((e) => e.id);

      expect(await ids()).toEqual([first.id, second.id]);

      // A claimed head has been promoted into the event log; it is history, not
      // input still waiting to run.
      const claim = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      expect(await ids()).toEqual([second.id]);

      await stores.pendingEventStore.releaseClaim("s1", first.id, claim!);
      expect(await ids()).toEqual([first.id, second.id]);
      expect(await ids(1)).toEqual([first.id]);
      await expect(stores.pendingEventStore.listUnclaimed("s1", 0)).rejects.toThrow(RangeError);
    });

    it("peeks without removing", async () => {
      await stores.pendingEventStore.enqueue("s1", { type: "a", data: { x: 1 }, sessionThreadId: "th1" });

      const peeked = await stores.pendingEventStore.peek("s1");
      expect(peeked?.data).toEqual({ x: 1 });
      expect(await stores.pendingEventStore.count("s1")).toBe(1);
    });

    it("acknowledges only the claimed FIFO head", async () => {
      const first = await stores.pendingEventStore.enqueue("s1", {
        type: "a",
        data: {},
        sessionThreadId: "th1",
      });
      const second = await stores.pendingEventStore.enqueue("s1", {
        type: "b",
        data: {},
        sessionThreadId: "th1",
      });

      const claim = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      expect(await stores.pendingEventStore.ack("s1", second.id, claim!)).toBe(false);
      expect(await stores.pendingEventStore.ack("s1", first.id, claim!)).toBe(true);
      expect((await stores.pendingEventStore.peek("s1"))?.id).toBe(second.id);
    });

    it("leases one fenced execution owner and advances generation after release", async () => {
      const event = await stores.pendingEventStore.enqueue("s1", {
        type: "user.message",
        data: {},
        sessionThreadId: "th1",
      });

      const first = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      expect(first?.generation).toBe(1);
      expect(await stores.pendingEventStore.claim("s1", "host_b", 60_000)).toBeNull();
      expect(await stores.pendingEventStore.ack("s1", event.id, {
        ownerId: "host_b",
        generation: first!.generation,
      })).toBe(false);
      expect(await stores.pendingEventStore.releaseClaim("s1", event.id, first!)).toBe(true);

      const second = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      expect(second?.generation).toBe(2);
      expect((await stores.pendingEventStore.renewClaim("s1", event.id, first!, 60_000)).renewed).toBe(false);
      expect(await stores.pendingEventStore.ack("s1", event.id, second!)).toBe(true);
    });

    it("D1/D4 reports to the next claim an Interrupt an earlier generation accepted, never one of its own", async () => {
      const event = await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      const first = (await stores.pendingEventStore.claim("s1", "host_a", 60_000))!;
      expect(first.priorInterrupt).toBe(false);
      expect(await stores.pendingEventStore.requestInterrupt("s1")).toBe(true);
      await stores.pendingEventStore.releaseClaim("s1", event.id, first);

      // The Interrupt first's Runner accepted but never applied reaches the takeover...
      const second = (await stores.pendingEventStore.claim("s1", "host_b", 60_000))!;
      expect(second.priorInterrupt).toBe(true);
      // ...without interrupting it the way its own Interrupt does.
      expect((await stores.pendingEventStore.renewClaim("s1", event.id, second, 60_000)).interruptRequested).toBe(false);
      expect(await stores.pendingEventStore.requestInterrupt("s1")).toBe(true);
      expect((await stores.pendingEventStore.renewClaim("s1", event.id, second, 60_000)).interruptRequested).toBe(true);
      await stores.pendingEventStore.releaseClaim("s1", event.id, second);

      expect((await stores.pendingEventStore.claim("s1", "host_c", 60_000))!.priorInterrupt).toBe(true);
    });

    it("reports to each claim how the claim before it ended: none, expired or released", async () => {
      const event = await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      const first = (await stores.pendingEventStore.claim("s1", "host_a", 20))!;
      expect(first.previous).toBeNull();
      // The Runner holding it is lost: its lease runs out unrenewed.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const second = (await stores.pendingEventStore.claim("s1", "host_b", 60_000))!;
      expect(second.previous).toBe("expired");
      // A Runner that hands the input over releases its claim.
      await stores.pendingEventStore.releaseClaim("s1", event.id, second);
      expect((await stores.pendingEventStore.claim("s1", "host_c", 60_000))!.previous).toBe("released");
    });

    it("reports no earlier claim to the claim of the input queued behind an acknowledged one", async () => {
      const done = await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      const first = (await stores.pendingEventStore.claim("s1", "host_a", 60_000))!;
      expect(await stores.pendingEventStore.ack("s1", done.id, first)).toBe(true);
      expect((await stores.pendingEventStore.claim("s1", "host_a", 60_000))!.previous).toBeNull();
    });

    it("D5 reports no Interrupt to the claim of the input queued behind the interrupted one", async () => {
      const interrupted = await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      const first = (await stores.pendingEventStore.claim("s1", "host_a", 60_000))!;
      await stores.pendingEventStore.requestInterrupt("s1");
      expect(await stores.pendingEventStore.ack("s1", interrupted.id, first)).toBe(true);

      expect((await stores.pendingEventStore.claim("s1", "host_a", 60_000))!.priorInterrupt).toBe(false);
    });

    it("reports an Interrupt through the renewal of the generation it was accepted for", async () => {
      const event = await stores.pendingEventStore.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      const first = (await stores.pendingEventStore.claim("s1", "host_a", 60_000))!;
      expect(await stores.pendingEventStore.renewClaim("s1", event.id, first, 60_000))
        .toEqual({ renewed: true, interruptRequested: false });
      expect(await stores.pendingEventStore.requestInterrupt("s1")).toBe(true);
      expect(await stores.pendingEventStore.renewClaim("s1", event.id, first, 60_000))
        .toEqual({ renewed: true, interruptRequested: true });

      // A later generation does not inherit the earlier generation's Interrupt.
      await stores.pendingEventStore.releaseClaim("s1", event.id, first);
      const second = (await stores.pendingEventStore.claim("s1", "host_b", 60_000))!;
      expect(await stores.pendingEventStore.renewClaim("s1", event.id, second, 60_000))
        .toEqual({ renewed: true, interruptRequested: false });
      expect(await stores.pendingEventStore.renewClaim("s1", event.id, first, 60_000))
        .toEqual({ renewed: false, interruptRequested: false });
    });

    it("rejects a durable append from an old pending fence", async () => {
      const event = await stores.pendingEventStore.enqueue("s1", {
        type: "user.message",
        data: {},
        sessionThreadId: "th1",
      });
      const first = await stores.pendingEventStore.claim("s1", "host_a", 60_000);
      await expect(stores.eventLogStore.append("s1", {
        type: "session.status_running",
        data: {},
        sessionThreadId: "th1",
        pendingFence: { eventId: event.id, ...first! },
      })).resolves.toMatchObject({ seq: 1 });

      await stores.pendingEventStore.releaseClaim("s1", event.id, first!);
      const second = await stores.pendingEventStore.claim("s1", "host_b", 60_000);
      expect(second?.generation).toBe(2);
      await expect(stores.eventLogStore.append("s1", {
        type: "agent.message",
        data: {},
        sessionThreadId: "th1",
        pendingFence: { eventId: event.id, ...first! },
      })).rejects.toMatchObject({ code: "pending_event_claim_lost" });
    });

    it("refuses to complete a Turn when standalone, since it cannot commit Session idle", async () => {
      const standalone = new InMemoryPendingEventStore();
      const event = await standalone.enqueue("s1", { type: "user.message", data: {}, sessionThreadId: "th1" });
      const claim = await standalone.claim("s1", "host_a", 60_000);

      await expect(standalone.ackCompletedTurn("s1", event.id, claim!)).rejects.toThrow("createMemoryStores");
      expect(await standalone.count("s1")).toBe(1);
    });

    it("lists and clears retained Session queues", async () => {
      await stores.pendingEventStore.enqueue("s2", { type: "a", data: {}, sessionThreadId: "th1" });
      await stores.pendingEventStore.enqueue("s1", { type: "a", data: {}, sessionThreadId: "th1" });

      expect(await stores.pendingEventStore.listClaimableSessionIds({ topLevel: 100, child: 100 })).toEqual(["s2", "s1"]);
      await stores.pendingEventStore.clear("s1");
      expect(await stores.pendingEventStore.listClaimableSessionIds({ topLevel: 100, child: 100 })).toEqual(["s2"]);
    });

    it("lists the oldest heads first, each kind of Session up to its own limit (#328)", async () => {
      const agent = await stores.agentStore.create({ tenantId: "t", name: "a", model: "m", system: "s", runtime: "mock" });
      const create = (parentSessionId?: string) => stores.sessionStore.create({ tenantId: "t", agentId: agent.id, agent, workspaceId: "w",
        ...(parentSessionId ? { delegation: { parentSessionId, parentTurnId: "turn", parentToolUseId: "call", sandboxSessionId: parentSessionId } } : {}) });
      const [top1, top2] = [await create(), await create()];
      const child = await create(top1.id);
      for (const session of [top2, child, top1]) await stores.pendingEventStore.enqueue(session.id, { type: "a", data: {}, sessionThreadId: "th1" });

      expect(await stores.pendingEventStore.listClaimableSessionIds({ topLevel: 1, child: 0 })).toEqual([top2.id]);
      expect(await stores.pendingEventStore.listClaimableSessionIds({ topLevel: 0, child: 5 })).toEqual([child.id]);
      expect(await stores.pendingEventStore.listClaimableSessionIds({ topLevel: 5, child: 5 })).toEqual([top2.id, child.id, top1.id]);
    });

    it("lists only Sessions whose head no live claim holds: the owner drains the rest of its queue", async () => {
      const pending = stores.pendingEventStore;
      for (const id of ["live", "released", "expired", "unclaimed"]) {
        await pending.enqueue(id, { type: "a", data: {}, sessionThreadId: "th1" });
        await pending.enqueue(id, { type: "a", data: {}, sessionThreadId: "th1" });
      }
      await pending.claim("live", "host_a", 60_000);
      const released = (await pending.claim("released", "host_a", 60_000))!;
      await pending.releaseClaim("released", released.event.id, released);
      await pending.claim("expired", "host_a", 1);
      await new Promise((resolve) => setTimeout(resolve, 5));

      expect(await pending.listClaimableSessionIds({ topLevel: 100, child: 100 })).toEqual(["released", "expired", "unclaimed"]);
      expect(await pending.headClaimable("live")).toBe(false);
      for (const id of ["released", "expired", "unclaimed"]) expect(await pending.headClaimable(id)).toBe(true);
      expect(await pending.headClaimable("empty")).toBe(false);
    });
  });

  describe("AgentFileStore", () => {
    it("upserts and reads back identical content", async () => {
      await stores.agentFileStore.upsert("t1", "a1", "SOUL", "be warm");
      const f = await stores.agentFileStore.get("t1", "a1", "SOUL");
      expect(f?.content).toBe("be warm");
    });

    it("list omits content", async () => {
      await stores.agentFileStore.upsert("t1", "a1", "SOUL", "x");
      const list = await stores.agentFileStore.list("t1", "a1");
      expect(list).toEqual([{ filename: "SOUL", updatedAt: expect.any(Date) }]);
    });

    it("isolates by tenant and agent", async () => {
      await stores.agentFileStore.upsert("t1", "a1", "SOUL", "x");
      expect(await stores.agentFileStore.get("t2", "a1", "SOUL")).toBeNull();
      expect(await stores.agentFileStore.get("t1", "a2", "SOUL")).toBeNull();
      expect(await stores.agentFileStore.list("t2", "a1")).toEqual([]);
    });

    it("deletes a file", async () => {
      await stores.agentFileStore.upsert("t1", "a1", "USER", "x");
      expect(await stores.agentFileStore.delete("t1", "a1", "USER")).toBe(true);
      expect(await stores.agentFileStore.get("t1", "a1", "USER")).toBeNull();
      expect(await stores.agentFileStore.delete("t1", "a1", "USER")).toBe(false);
    });
  });

  describe("ArtifactStore", () => {
    it("puts, lists, gets, and deletes under a tenant+workspace prefix", async () => {
      await stores.artifactStore.put({ tenantId: "t1", workspaceId: "ws1", path: "a.txt", body: "hello" });
      await stores.artifactStore.put({ tenantId: "t1", workspaceId: "ws1", path: "src/b.js", body: "x=1" });

      const list = await stores.artifactStore.list("t1", "ws1");
      expect(list.map((a) => a.path).sort()).toEqual(["a.txt", "src/b.js"]);
      expect(list.find((a) => a.path === "a.txt")?.size).toBe(5);

      const got = await stores.artifactStore.get("t1", "ws1", "a.txt");
      expect(got?.body && new TextDecoder().decode(got.body)).toBe("hello");

      expect(await stores.artifactStore.delete("t1", "ws1", "a.txt")).toBe(true);
      expect(await stores.artifactStore.get("t1", "ws1", "a.txt")).toBeNull();
      expect(await stores.artifactStore.delete("t1", "ws1", "a.txt")).toBe(false);
    });

    it("isolates by tenant and workspace, and filters by prefix", async () => {
      await stores.artifactStore.put({ tenantId: "t1", workspaceId: "ws1", path: "mine.txt", body: "1" });
      await stores.artifactStore.put({ tenantId: "t1", workspaceId: "ws2", path: "other.txt", body: "2" });
      await stores.artifactStore.put({ tenantId: "t2", workspaceId: "ws1", path: "theirs.txt", body: "3" });
      await stores.artifactStore.put({ tenantId: "t1", workspaceId: "ws1", path: "src/deep.js", body: "4" });

      expect((await stores.artifactStore.list("t1", "ws1")).map((a) => a.path).sort()).toEqual([
        "mine.txt",
        "src/deep.js",
      ]);
      expect((await stores.artifactStore.list("t1", "ws1", "src/")).map((a) => a.path)).toEqual(["src/deep.js"]);
      expect(await stores.artifactStore.get("t2", "ws1", "mine.txt")).toBeNull();
    });

    it("records list calls for test assertions", async () => {
      await stores.artifactStore.list("t1", "ws1", "src/");
      expect(stores.artifactStore.listCalls).toEqual([{ tenantId: "t1", workspaceId: "ws1", prefix: "src/" }]);
    });
  });

  describe("SkillStore", () => {
    it("creates a Skill and isolates by tenant", async () => {
      const s = await stores.skillStore.create({ tenantId: "t1", name: "greeter", description: "d" });
      expect(await stores.skillStore.getById(s.id)).toEqual(s);
      const t1 = await stores.skillStore.list("t1");
      const t2 = await stores.skillStore.list("t2");
      expect(t1.data).toHaveLength(1);
      expect(t2.data).toHaveLength(0);
    });
  });
});

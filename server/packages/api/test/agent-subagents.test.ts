import { describe, expect, it } from "vitest";
import { createMemoryStores } from "@oma-server/store-memory";
import { createApp } from "../src/app.js";

function setup() {
  process.env.AUTH_DISABLED = "true";
  const stores = createMemoryStores();
  const app = createApp(stores);
  const post = (url: string, body: unknown) =>
    app.request(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const create = (extra: Record<string, unknown> = {}) =>
    post("/v1/agents", { name: "Agent", model: "m", system: "s", runtime: "pi-agent", ...extra });
  return { app, stores, post, create };
}

const roles = [
  { name: "researcher", description: "  Finds sources  ", model: " provider/research ", thinking: "high", system: "Cite every claim." },
  { name: "writer_2", description: "Drafts prose", model: null, thinking: null, system: "   " },
];

describe("Agent subagent configuration (#362)", () => {
  it("round-trips roles on create, get and list, normalising unset fields", async () => {
    const { app, create } = setup();
    const response = await create({ subagents: roles });
    expect(response.status).toBe(201);
    const created = await response.json();
    expect(created.subagents).toEqual([
      { name: "researcher", description: "Finds sources", model: "provider/research", thinking: "high", system: "Cite every claim." },
      { name: "writer_2", description: "Drafts prose" },
    ]);
    expect((await (await app.request(`/v1/agents/${created.id}`)).json()).subagents).toEqual(created.subagents);
    expect((await (await app.request("/v1/agents")).json()).data[0].subagents).toEqual(created.subagents);
    // An Agent created without roles still answers with an array.
    const plain = await (await create()).json();
    expect(plain.subagents).toEqual([]);
  });

  it("keeps stored roles when an update omits subagents, replaces them when given, and clears them with []", async () => {
    const { post, create } = setup();
    const agent = await (await create({ subagents: roles })).json();
    expect((await (await post(`/v1/agents/${agent.id}`, { name: "Renamed" })).json()).subagents).toEqual(agent.subagents);
    const replaced = await (await post(`/v1/agents/${agent.id}`, { subagents: [{ name: "edit", description: "Edits" }] })).json();
    expect(replaced.subagents).toEqual([{ name: "edit", description: "Edits" }]);
    expect((await (await post(`/v1/agents/${agent.id}`, { subagents: [] })).json()).subagents).toEqual([]);
  });

  it.each([
    ["an unknown field", [{ name: "a", description: "d", tools: [] }]],
    ["more than 32 roles", Array.from({ length: 33 }, (_, i) => ({ name: `r${i}`, description: "d" }))],
    ["a missing name", [{ description: "d" }]],
    ["an uppercase name", [{ name: "Researcher", description: "d" }]],
    ["an over-long name", [{ name: `a${"b".repeat(64)}`, description: "d" }]],
    ["the reserved name", [{ name: "general-purpose", description: "d" }]],
    ["a duplicate name", [{ name: "a", description: "d" }, { name: "a", description: "e" }]],
    ["a missing description", [{ name: "a" }]],
    ["a blank description", [{ name: "a", description: "   " }]],
    ["an over-long description", [{ name: "a", description: "d".repeat(301) }]],
    ["a description total over 8000 characters", Array.from({ length: 27 }, (_, i) => ({ name: `r${i}`, description: "d".repeat(300) }))],
    ["a blank model", [{ name: "a", description: "d", model: "   " }]],
    ["a non-string model", [{ name: "a", description: "d", model: 3 }]],
    ["an over-long model", [{ name: "a", description: "d", model: "m".repeat(501) }]],
    ["an unknown thinking level", [{ name: "a", description: "d", thinking: "ultra" }]],
    ["a non-string system", [{ name: "a", description: "d", system: 3 }]],
    ["an over-long system", [{ name: "a", description: "d", system: "s".repeat(50_001) }]],
  ])("rejects %s with 400 and nothing stored", async (_label, subagents) => {
    const { app, create } = setup();
    const response = await create({ subagents });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toEqual(expect.any(String));
    expect((await (await app.request("/v1/agents")).json()).data).toEqual([]);
  });

  it("refuses a non-array subagents value", async () => {
    const { create } = setup();
    expect((await create({ subagents: "researcher" })).status).toBe(400);
    expect((await create({ subagents: {} })).status).toBe(400);
  });

  it("rejects an invalid expectedUpdatedAt and accepts omitted ones", async () => {
    const { create, post } = setup();
    const agent = await (await create()).json();
    expect((await post(`/v1/agents/${agent.id}`, { expectedUpdatedAt: "yesterday" })).status).toBe(400);
    expect((await (await post(`/v1/agents/${agent.id}`, { name: "Renamed" })).json()).name).toBe("Renamed");
  });

  it("writes only when expectedUpdatedAt is the current version, else 409 agent_conflict", async () => {
    const { create, post, stores } = setup();
    const agent = await (await create({ subagents: roles })).json();
    const accepted = await post(`/v1/agents/${agent.id}`, {
      name: "Renamed", expectedUpdatedAt: agent.updatedAt,
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).name).toBe("Renamed");

    const stale = await post(`/v1/agents/${agent.id}`, {
      name: "Stale", subagents: [], expectedUpdatedAt: agent.updatedAt,
    });
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body).toMatchObject({ code: "agent_conflict" });
    expect(body.error).toContain("changed since it was read");
    const stored = (await stores.agentStore.getById(agent.id))!;
    expect(stored.name).toBe("Renamed");
    expect(stored.subagents).toEqual(agent.subagents);
  });

  it("does not duplicate roles into a top-level Session snapshot", async () => {
    const { app, create, post, stores } = setup();
    const agent = await (await create({ subagents: roles })).json();
    const created = await post("/v1/sessions", { agent: agent.id });
    expect(created.status).toBe(201);
    const session = await created.json();
    expect(session.agent.subagents).toEqual([]);
    expect((await stores.sessionStore.getById(session.id))?.agent).not.toHaveProperty("subagents");
    // The live Agent still carries its roles for the next Turn.
    expect((await stores.agentStore.getById(agent.id))?.subagents).toEqual(agent.subagents);
    expect((await (await app.request(`/v1/agents/${agent.id}`)).json()).subagents).toEqual(agent.subagents);
  });

  it("does not duplicate roles into an idempotently created Session snapshot", async () => {
    const { app, create, stores } = setup();
    const agent = await (await create({ subagents: roles })).json();
    const response = await app.request("/v1/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "first" },
      body: JSON.stringify({ agent: agent.id }),
    });
    expect(response.status).toBe(201);
    const session = await response.json();
    expect((await stores.sessionStore.getById(session.id))?.agent).not.toHaveProperty("subagents");
  });
});

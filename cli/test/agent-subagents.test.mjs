import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, json, run, auth } from "./helpers.mjs";

test("schema and help list subagents for create/update and expectedUpdatedAt for update only", async () => {
  for (const action of ["create", "update"]) {
    const s = await run(["schema", "agent", action]);
    assert.equal(s.code, 0, s.stderr);
    const data = s.data().data;
    assert.equal(data.bodyFields.subagents.type, "json");
    assert.match(data.bodyFields.subagents.description, /name.*description.*model.*thinking.*system/);
    const h = await run(["agent", action, "--help"]);
    assert.match(h.stdout, /^Body fields: .*\bsubagents\b/m);
  }
  const update = (await run(["schema", "agent", "update"])).data().data;
  assert.equal(update.bodyFields.expectedUpdatedAt.type, "string");
  assert.equal(update.flags["expected-updated-at"].field, "expectedUpdatedAt");
  const create = (await run(["schema", "agent", "create"])).data().data;
  assert.equal(create.bodyFields.expectedUpdatedAt, undefined);
  assert.equal(create.flags["expected-updated-at"], undefined);
  assert.match((await run(["agent", "update", "--help"])).stdout, /--expected-updated-at\b/);
  const guide = (await run(["guide", "read", "--name", "oma-cli", "--raw"])).stdout;
  assert.match(guide, /## Subagent roles/);
  assert.match(guide, /agent_conflict/);
  assert.match(guide, /expected-updated-at/);
});

/** A Host that echoes Agent writes and serves one Agent with roles. */
const host = () =>
  fixture((req, res, body) => {
    const sent = body.length ? JSON.parse(body.toString()) : {};
    if (req.method === "GET" && req.url.includes("/v1/agents/"))
      return json(res, {
        id: "a",
        name: "A",
        runtime: "pi-agent",
        model: "m",
        system: "s",
        subagents: [
          { name: "reviewer", description: "Reviews work", model: "fast", thinking: "low", system: "Be terse" },
          { name: "helper", description: "Helps" },
        ],
      });
    if (req.method === "GET")
      return json(res, {
        data: [
          { id: "a", name: "A", runtime: "pi-agent", model: "m", description: "d", subagents: [{ name: "reviewer", description: "Reviews work" }] },
          { id: "b", name: "B", runtime: "mock", model: "m" },
        ],
        has_more: false,
      });
    return json(res, { id: "a", name: "A", ...sent }, req.url.endsWith("/v1/agents") ? 201 : 200);
  });

test("create and update send subagents verbatim, [] clears, omission omits the key and get/list pass it through", async () => {
  const f = await host();
  const roles = [
    { name: "reviewer", description: "Reviews work", model: "fast", thinking: "low", system: "Be terse" },
    { name: "helper", description: "Helps", model: null, thinking: null, system: null },
  ];
  try {
    const created = await run(
      ["agent", "create", "--name", "A", "--runtime", "pi-agent", "--model", "m", "--system", "s", "--body", JSON.stringify({ subagents: roles })],
      auth(f),
    );
    assert.equal(created.code, 0, created.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()).subagents, roles);
    assert.deepEqual(created.data().data.subagents, roles);

    // A body field with no matching flag is not a duplicate; a --body wins over no flag.
    const cleared = await run(["agent", "update", "--agent-id", "a", "--body", '{"subagents":[]}'], auth(f));
    assert.equal(cleared.code, 0, cleared.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { subagents: [] });

    const omitted = await run(["agent", "update", "--agent-id", "a", "--name", "B"], auth(f));
    assert.equal(omitted.code, 0, omitted.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { name: "B" });

    const got = await run(["agent", "get", "--agent-id", "a"], auth(f));
    assert.equal(got.code, 0, got.stderr);
    assert.deepEqual(got.data().data.subagents, [
      { name: "reviewer", description: "Reviews work", model: "fast", thinking: "low", system: "Be terse" },
      { name: "helper", description: "Helps" },
    ]);
    const listed = await run(["agent", "list"], auth(f));
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(listed.data().data[0].subagents, [{ name: "reviewer", description: "Reviews work" }]);
    assert.equal("subagents" in listed.data().data[1], false);
  } finally {
    await f.close();
  }
});

const role = (n, extra = {}) => ({ name: `role-${n}`, description: "Does work", ...extra });
const many = (count, length) =>
  Array.from({ length: count }, (_, i) => role(i, { description: "d".repeat(length) }));

test("each subagent rule is rejected before any HTTP request", async () => {
  const f = await host();
  const cases = {
    "not an array": { subagents: "x" },
    "an object": { subagents: {} },
    null: { subagents: null },
    "33 roles": { subagents: many(33, 1) },
    "a null item": { subagents: [null] },
    "a string item": { subagents: ["reviewer"] },
    "an empty item": { subagents: [{}] },
    "a missing description": { subagents: [{ name: "reviewer" }] },
    "an uppercase name": { subagents: [role(1, { name: "Reviewer" })] },
    "a leading digit": { subagents: [role(1, { name: "1reviewer" })] },
    "a dotted name": { subagents: [role(1, { name: "re.viewer" })] },
    "a 65-character name": { subagents: [role(1, { name: "a".repeat(65) })] },
    "the reserved name": { subagents: [role(1, { name: "general-purpose" })] },
    "a duplicate name": { subagents: [role(1), role(2, { name: "role-1" })] },
    "an empty description": { subagents: [role(1, { description: "" })] },
    "a blank description": { subagents: [role(1, { description: "   " })] },
    "a non-string description": { subagents: [role(1, { description: 7 })] },
    "a 301-character description": { subagents: [role(1, { description: "d".repeat(301) })] },
    "8100 description characters": { subagents: many(27, 300) },
    "an unknown item key": { subagents: [role(1, { prompt: "x" })] },
    "a non-string model": { subagents: [role(1, { model: 7 })] },
    "an empty model": { subagents: [role(1, { model: "" })] },
    "a blank model": { subagents: [role(1, { model: "   " })] },
    "a 501-character model": { subagents: [role(1, { model: "m".repeat(501) })] },
    "an unknown thinking level": { subagents: [role(1, { thinking: "turbo" })] },
    "a non-string system": { subagents: [role(1, { system: 7 })] },
    "a 50001-character system": { subagents: [role(1, { system: "s".repeat(50001) })] },
  };
  try {
    for (const [label, body] of Object.entries(cases)) {
      const r = await run(["agent", "update", "--agent-id", "a", "--body", JSON.stringify(body)], auth(f));
      assert.equal(r.code, 2, `${label}: ${r.stderr}`);
      assert.equal(r.error().type, "validation", label);
      assert.equal(r.stdout, "", label);
    }
    for (const args of [
      ["--expected-updated-at", ""],
      ["--expected-updated-at", "soon"],
    ]) {
      const r = await run(["agent", "update", "--agent-id", "a", "--name", "B", ...args], auth(f));
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    }
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});

test("the subagent limits themselves are accepted and sent", async () => {
  const f = await host();
  const bodies = [
    many(32, 1),
    [role(1, { name: "a".repeat(64), description: "d".repeat(300) })],
    many(26, 300),
    [role(1, { model: "m".repeat(500), system: "s".repeat(50000) })],
    [role(1, { system: "   " })],
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((thinking, i) =>
      role(i, { thinking, model: null, system: null }),
    ),
  ];
  try {
    for (const subagents of bodies) {
      const r = await run(["agent", "update", "--agent-id", "a", "--body", JSON.stringify({ subagents })], auth(f));
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { subagents });
    }
  } finally {
    await f.close();
  }
});

test("update sends expectedUpdatedAt and a 409 agent_conflict is a conflict that keeps the API code", async () => {
  const f = await fixture((req, res, body) => {
    const sent = body.length ? JSON.parse(body.toString()) : {};
    if (sent.expectedUpdatedAt === "2026-12-03T10:00:00.000Z" && sent.name === "stale")
      return json(res, { error: "Agent was modified by another request", code: "agent_conflict" }, 409);
    return json(res, { id: "a", ...sent });
  });
  try {
    const stamp = "2026-12-03T10:00:00.000Z";
    const ok = await run(["agent", "update", "--agent-id", "a", "--name", "B", "--expected-updated-at", stamp], auth(f));
    assert.equal(ok.code, 0, ok.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { name: "B", expectedUpdatedAt: stamp });

    const body = await run(["agent", "update", "--agent-id", "a", "--body", JSON.stringify({ name: "B", expectedUpdatedAt: stamp, subagents: [] })], auth(f));
    assert.equal(body.code, 0, body.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { name: "B", expectedUpdatedAt: stamp, subagents: [] });

    const dry = await run(["agent", "update", "--agent-id", "a", "--name", "B", "--expected-updated-at", stamp, "--dry-run"], auth(f));
    assert.equal(dry.code, 10, dry.stderr);
    assert.equal(dry.data().data.steps[0].body.expectedUpdatedAt, stamp);
    assert.equal(f.requests.length, 2);

    const conflict = await run(["agent", "update", "--agent-id", "a", "--name", "stale", "--expected-updated-at", stamp], auth(f));
    assert.equal(conflict.code, 5, conflict.stderr);
    const error = conflict.error();
    assert.equal(error.type, "conflict");
    assert.equal(error.subtype, "agent_conflict");
    assert.equal(error.message, "Agent was modified by another request");
    assert.match(error.hint, /updatedAt/);
  } finally {
    await f.close();
  }
});

test("subagents arrive through --body file and stdin like any other body", async () => {
  const f = await host();
  const dir = await mkdtemp(join(tmpdir(), "oma-cli-subagents-"));
  const roles = [role(1, { thinking: "high" })];
  try {
    await writeFile(join(dir, "agents.json"), JSON.stringify({ subagents: roles }));
    const file = await run(["agent", "update", "--agent-id", "a", "--body", "@" + join(dir, "agents.json")], auth(f));
    assert.equal(file.code, 0, file.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { subagents: roles });

    const stdin = await run(["agent", "update", "--agent-id", "a", "--body", "-"], { ...auth(f), input: JSON.stringify({ subagents: roles }) });
    assert.equal(stdin.code, 0, stdin.stderr);
    assert.deepEqual(JSON.parse(f.requests.at(-1).body.toString()), { subagents: roles });
  } finally {
    await rm(dir, { recursive: true, force: true });
    await f.close();
  }
});

test("expectedUpdatedAt is an update-only field that create rejects before any request", async () => {
  const f = await host();
  try {
    for (const args of [
      ["agent", "create", "--name", "A", "--runtime", "pi-agent", "--model", "m", "--system", "s", "--body", '{"expectedUpdatedAt":"2026-12-03T10:00:00.000Z"}'],
      ["agent", "create", "--name", "A", "--runtime", "pi-agent", "--model", "m", "--system", "s", "--expected-updated-at", "2026-12-03T10:00:00.000Z"],
      ["agent", "update", "--agent-id", "a", "--body", '{"expectedUpdatedAt":1700000000000}'],
    ]) {
      const r = await run(args, auth(f));
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    }
    assert.equal(f.requests.length, 0);
  } finally {
    await f.close();
  }
});

import { id, pagination, type Command } from "../types.js";
import { pick } from "../http.js";
export const agents: Command[] = [
  {
    path: "agent list",
    description: "List Agent configurations (summary only)",
    flags: pagination,
    api: ["GET /v1/agents"],
    run: (c) =>
      c.http.pages("/v1/agents", c.flags, (x) =>
        pick(x, ["id", "name", "description", "runtime", "model", "environmentId", "subagents"]),
      ),
  },
  {
    path: "agent get",
    description: "Read a saved Agent configuration, not runtime tool discovery",
    flags: id("agent"),
    api: ["GET /v1/agents/{id}"],
    run: async (c) => ({
      data: await c.http.request(
        "/v1/agents/" + encodeURIComponent(c.flags["agent-id"]),
      ),
    }),
  },
];

import { string, boolean, type Flag } from "../types.js";
import { invalid } from "../errors.js";
import { base, write } from "./common.js";
const config: Record<string, Flag> = {
  name: string("Agent name"),
  description: string("Description"),
  runtime: string("Runtime", {
    enum: ["pi-agent", "mock"],
  }),
  model: string("Deployment model"),
  system: string("Complete system instructions"),
};
const configFlags = Object.fromEntries(
  Object.entries(config).map(([k, v]) => [k, { ...v, field: k }]),
);
/** One JSON body field for the complete role list: `[]` clears the roles, omitting it keeps them. */
const subagents: Flag = {
  type: "json",
  description:
    "Complete role list (AgentSubagent[]: name, description, model, thinking, system); [] clears all roles",
};
const expectedUpdatedAt: Record<string, Flag> = {
  expectedUpdatedAt: string("Reject the update with a conflict unless the Agent's updatedAt still matches"),
};
const SUBAGENT_KEYS = ["name", "description", "model", "thinking", "system"];
const SUBAGENT_NAME = /^[a-z][a-z0-9_-]{0,63}$/;
const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Optional text: omitted or null is unset; a given value is trimmed non-empty, at most `max` characters. */
function optionalText(value: unknown, max: number, param: string, field: string): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string" || !value.trim())
    invalid(`${field} must be non-empty text or null`, param);
  if (value.length > max)
    invalid(`${field} is limited to ${max} characters`, param);
}
/** Mirror the Host's role validation before networking; the complete list is sent as given. */
function subagentRoles(value: unknown): void {
  const param = "body.subagents";
  if (!Array.isArray(value)) invalid("subagents must be an array of roles", param);
  if (value.length > 32) invalid("At most 32 subagents", param);
  const names = new Set<string>();
  let total = 0;
  for (const [i, item] of value.entries()) {
    const at = `${param}[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item))
      invalid("Each subagent must be an object", at);
    const role = item as Record<string, unknown>;
    for (const k of Object.keys(role))
      if (!SUBAGENT_KEYS.includes(k)) invalid(`Unknown subagent field ${k}`, `${at}.${k}`);
    if (typeof role.name !== "string" || !SUBAGENT_NAME.test(role.name))
      invalid("name must match ^[a-z][a-z0-9_-]{0,63}$", `${at}.name`);
    if (role.name === "general-purpose")
      invalid("general-purpose is reserved; choose another name", `${at}.name`);
    if (names.has(role.name)) invalid(`Duplicate subagent name ${role.name}`, `${at}.name`);
    names.add(role.name);
    if (typeof role.description !== "string" || !role.description.trim())
      invalid("description must be non-empty text", `${at}.description`);
    if (role.description.trim().length > 300)
      invalid("description is limited to 300 characters", `${at}.description`);
    total += role.description.trim().length;
    optionalText(role.model, 500, `${at}.model`, "model");
    if (role.thinking !== undefined && role.thinking !== null && !THINKING.includes(String(role.thinking)))
      invalid(`thinking must be one of ${THINKING.join(", ")} or null`, `${at}.thinking`);
    // A blank system is unset on the Host, so only the type and the bound matter here.
    if (role.system !== undefined && role.system !== null && (typeof role.system !== "string" || role.system.length > 50000))
      invalid("system must be text of at most 50000 characters or null", `${at}.system`);
  }
  if (total > 8000)
    invalid("The subagent descriptions total at most 8000 characters", param);
}
/** The Environment an Agent's new Sessions run in (one that serves an image); a new Agent that names none runs in env_video_production. */
const environmentFields: Record<string, Flag> = {
  environmentId: string("Environment ID"),
};
for (const action of ["create", "update"] as const)
  agents.push({
    path: `agent ${action}`,
    description: `${action} Agent configuration. Existing Sessions retain their snapshots and Environment.`,
    flags: {
      ...(action === "update" ? id("agent") : {}),
      ...configFlags,
      "system-file": string("UTF-8 instructions file or -", {
        field: "system",
        source: "text-file",
      }),
      environment: string(
        action === "create"
          ? "Environment ID new Sessions run in, one that has built (default env_video_production)"
          : "Environment ID new Sessions run in, one that has built",
        { field: "environmentId" },
      ),
      ...(action === "update"
        ? {
            "expected-updated-at": string(
              "Reject the update with a conflict unless the Agent's updatedAt still matches",
              { field: "expectedUpdatedAt" },
            ),
          }
        : {}),
    },
    bodyFields: {
      ...config,
      ...environmentFields,
      subagents,
      ...(action === "update" ? expectedUpdatedAt : {}),
    },
    requiredBody:
      action === "create" ? ["name", "runtime", "model", "system"] : [],
    exclusive: [["system", "system-file"]],
    write: true,
    effects: "Changes Agent configuration only; no historical Session updates.",
    api: [`POST /v1/agents${action === "update" ? "/{id}" : ""}`],
    validate: (_f, b) => {
      if (!Object.keys(b).length) invalid("Provide at least one update field");
      for (const k of ["name", "model", "system"])
        if (k in b && !b[k]) invalid(`${k} cannot be empty`, k);
      if ("environmentId" in b && !b.environmentId)
        invalid("Environment ID cannot be empty", "--environment");
      if (b.subagents !== undefined) subagentRoles(b.subagents);
      if ("expectedUpdatedAt" in b && !Number.isFinite(Date.parse(String(b.expectedUpdatedAt))))
        invalid("Expected an ISO 8601 timestamp", "body.expectedUpdatedAt");
    },
    run: (c) =>
      write(c, {
        method: "POST",
        path: action === "create" ? "/v1/agents" : base(c, "agent"),
        body: c.body,
      }),
  });
agents.push({
  path: "agent fork",
  description:
    "Copy configuration, Agent Files and private Skill contents; no Sessions, Loops or Workspaces",
  flags: { ...id("agent"), name: string("New Agent name", { field: "name" }) },
  bodyFields: { name: config.name! },
  requiredBody: ["name"],
  write: true,
  validate: (_f, b) => {
    if (!b.name) invalid("Name cannot be empty", "--name");
  },
  api: ["POST /v1/agents/{id}/fork"],
  run: (c) =>
    write(c, {
      method: "POST",
      path: base(c, "agent") + "/fork",
      body: c.body,
    }),
});
agents.push({
  path: "agent delete",
  description:
    "Delete the Agent record; no cascade or execution termination guarantee",
  flags: id("agent"),
  write: true,
  confirm: true,
  api: ["DELETE /v1/agents/{id}"],
  run: (c) => write(c, { method: "DELETE", path: base(c, "agent") }),
});
const fileName = string("Agent File name (without .md)", {
  required: true,
  enum: ["IDENTITY", "SOUL", "USER", "MEMORY"],
});
const content = string("Complete UTF-8 text");
export const textFlags = {
  content: { ...content, field: "content" },
  file: string("UTF-8 file or - for stdin", {
    field: "content",
    source: "text-file",
  }),
};
agents.push({
  path: "agent file list",
  description: "List shared Agent File metadata",
  flags: id("agent"),
  api: ["GET /v1/agents/{id}/files"],
  run: async (c) => {
    const r = await c.http.request(base(c, "agent") + "/files");
    return { data: r.data, meta: { has_more: false } };
  },
});
for (const action of ["read", "write", "delete"] as const)
  agents.push({
    path: `agent file ${action}`,
    description: `${action} an Agent File shared by all its Sessions; write replaces all text`,
    flags: {
      ...id("agent"),
      name: fileName,
      ...(action === "read"
        ? { raw: boolean("Exact text bytes, no added newline") }
        : {}),
      ...(action === "write" ? textFlags : {}),
    },
    ...(action === "write"
      ? {
          bodyFields: { content },
          requiredBody: ["content"],
          exclusive: [["content", "file"]],
        }
      : {}),
    write: action !== "read",
    confirm: action === "delete",
    api: [
      `${action === "read" ? "GET" : action === "write" ? "POST" : "DELETE"} /v1/agents/{id}/files/{filename}`,
    ],
    run: async (c) => {
      const path = base(c, "agent") + "/files/" + c.flags.name;
      if (action === "read") return { data: await c.http.request(path) };
      return write(
        c,
        {
          method: action === "write" ? "POST" : "DELETE",
          path,
          ...(action === "write" ? { body: c.body } : {}),
        },
        action === "write"
          ? (x) => pick(x, ["filename", "updatedAt"])
          : undefined,
      );
    },
  });

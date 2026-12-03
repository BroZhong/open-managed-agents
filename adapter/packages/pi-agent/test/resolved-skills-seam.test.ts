import { MemoryFileSystem } from "./memory-file-system.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import type {
  AdapterInput,
  ToolExecutor,
} from "@open-managed-agents/adapter-core";
import { runWithJournal, type InputWithoutJournal } from "@open-managed-agents/adapter-core/testing";

const sdkSeam = vi.hoisted(() => ({
  loadSkillsCalls: 0,
  resourceLoaderOptions: [] as Array<Record<string, unknown>>,
  sessionOptions: [] as Array<{
    cwd?: string;
    sessionManager?: {
      getCwd(): string;
      getSessionId(): string;
      isPersisted(): boolean;
    };
    thinkingLevel?: string;
    noTools?: string;
    customTools?: Array<{ name: string }>;
    modelRuntime?: { getModel(provider: string, id: string): unknown };
  }>,
  mcpConfigPath: undefined as string | undefined,
  mcpConfig: undefined as unknown,
  mcpConfigMode: undefined as number | undefined,
  lifecycle: [] as string[],
  failBindExtensions: false,
}));

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@earendil-works/pi-coding-agent")>();

  class FakeResourceLoader {
    private readonly runtime = { flagValues: new Map<string, boolean | string>() };

    constructor(options: Record<string, unknown>) {
      sdkSeam.resourceLoaderOptions.push(options);
    }

    async reload(): Promise<void> {}

    getExtensions() {
      return { extensions: [], errors: [], runtime: this.runtime };
    }
  }

  return {
    ...actual,
    DefaultResourceLoader: FakeResourceLoader,
    loadSkills: () => {
      sdkSeam.loadSkillsCalls += 1;
      throw new Error("Host loadSkills must not read sandbox paths");
    },
    createAgentSession: async (options: {
      cwd?: string;
      resourceLoader?: FakeResourceLoader;
      sessionManager?: {
        getCwd(): string;
        getSessionId(): string;
        isPersisted(): boolean;
      };
    }) => {
      sdkSeam.sessionOptions.push(options);
      const configPath = options.resourceLoader
        ?.getExtensions()
        .runtime.flagValues.get("mcp-config");
      if (typeof configPath === "string") {
        sdkSeam.mcpConfigPath = configPath;
        sdkSeam.mcpConfig = JSON.parse(readFileSync(configPath, "utf8"));
        sdkSeam.mcpConfigMode = statSync(configPath).mode & 0o777;
      }
      let listener: ((event: Record<string, unknown>) => void) | undefined;
      const agent = { subscribe: () => () => {}, continue: async () => {}, state: { messages: [] as unknown[] }, transformContext: undefined as ((messages: unknown[]) => Promise<unknown[]>) | undefined };
      return {
        session: {
          agent,
          getContextUsage: () => undefined,
          async continue() {},
          async bindExtensions() {
            if (sdkSeam.failBindExtensions) {
              throw new Error("extension startup failed");
            }
            sdkSeam.lifecycle.push("session_start");
          },
          extensionRunner: {
            async emit(event: { type: string }) {
              if (event.type === "session_shutdown") {
                sdkSeam.lifecycle.push("session_shutdown");
              }
            },
          },
          subscribe(next: (event: Record<string, unknown>) => void) {
            listener = next;
            return () => {
              listener = undefined;
            };
          },
          async prompt() {
            await agent.transformContext?.(agent.state.messages);
            listener?.({ type: "agent_end", messages: [], willRetry: false });
          },
          abort() {},
          dispose() {
            sdkSeam.lifecycle.push("dispose");
          },
        },
      };
    },
  };
});

import { PiAgentAdapter } from "../src/pi-agent-adapter.js";

const noopExecutor: ToolExecutor = {
  fileSystem: new MemoryFileSystem(),
  async *exec() {},
  async readFile() {
    return "";
  },
  async writeFile() {},
  async list() {
    return [];
  },
};

function input(withExecutor: boolean): InputWithoutJournal {
  return {
    sessionId: "resolved-skills",
    turnId: "turn-1",
    message: { role: "user", content: [{ type: "text", text: "use the skill" }] },
    agent: {
      model: "claude-sonnet-4-5",
      system: "BASE",
      skillPaths: ["/skills/skill_abc"],
      skillDescriptors: [
        {
          name: "teach",
          description: "Teach a concept clearly.",
          path: "/skills/skill_abc/SKILL.md",
        },
      ],
    } as AdapterInput["agent"] & {
      skillDescriptors: Array<{ name: string; description: string; path: string }>;
    },
    history: [],
    toolExecutor: withExecutor ? noopExecutor : undefined,
  };
}

describe("Pi adapter resolved Skill descriptor seam", () => {
  beforeEach(() => {
    sdkSeam.loadSkillsCalls = 0;
    sdkSeam.resourceLoaderOptions.length = 0;
    sdkSeam.sessionOptions.length = 0;
    sdkSeam.mcpConfigPath = undefined;
    sdkSeam.mcpConfig = undefined;
    sdkSeam.mcpConfigMode = undefined;
    sdkSeam.lifecycle.length = 0;
    sdkSeam.failBindExtensions = false;
  });

  it("formats sandbox Skill descriptors on the real custom-tool createSession path", async () => {
    const events = await runWithJournal(new PiAgentAdapter(), input(true));

    expect(events.some((event) => event.type === "session.error")).toBe(false);
    expect(sdkSeam.loadSkillsCalls).toBe(0);
    expect(sdkSeam.resourceLoaderOptions).toHaveLength(1);
    const options = sdkSeam.resourceLoaderOptions[0];
    expect(options.noSkills).toBe(true);
    expect(options.additionalSkillPaths).toBeUndefined();
    // The Turn journal, the image budget, the executor's unavailability errors and the Skill commands.
    expect(options.extensionFactories).toHaveLength(4);
    expect(options.appendSystemPrompt).toEqual([
      "BASE",
      expect.stringContaining("<available_skills>"),
    ]);
    expect(String((options.appendSystemPrompt as string[])[1])).toContain(
      "/skills/skill_abc/SKILL.md",
    );
    expect(options.cwd).toBe("/home/user/workspace");
    expect(sdkSeam.sessionOptions[0].cwd).toBe("/home/user/workspace");
    expect(sdkSeam.sessionOptions[0].sessionManager?.getCwd()).toBe("/home/user/workspace");
    expect(sdkSeam.sessionOptions[0].thinkingLevel).toBe("high");
    expect(sdkSeam.sessionOptions[0].modelRuntime?.getModel("anthropic", "claude-sonnet-4-5"))
      .toMatchObject({ id: "claude-sonnet-4-5", provider: "anthropic" });
  });

  it("appends <available_skills> last for a Child Session, after its Workspace constraints", async () => {
    // The Host gives a Child Session no Agent system or Files: the fixed
    // sub-task instructions come first, then the Workspace constraints, and
    // the equipped Skills' descriptions close the prompt.
    const child = input(true);
    child.execution = { isChild: true };
    child.agent.system = "";
    child.agent.appendSystemPrompt = ["SUBAGENT-BASE", "WORKSPACE"];
    const events = await runWithJournal(new PiAgentAdapter(), child);

    expect(events.some((event) => event.type === "session.error")).toBe(false);
    expect(sdkSeam.resourceLoaderOptions[0].appendSystemPrompt).toEqual([
      "SUBAGENT-BASE",
      "WORKSPACE",
      expect.stringContaining("<available_skills>"),
    ]);
    expect(String((sdkSeam.resourceLoaderOptions[0].appendSystemPrompt as string[])[2]))
      .toContain("/skills/skill_abc/SKILL.md");
  });

  it("preserves native skillPaths without a managed ToolExecutor", async () => {
    const nativeInput = input(false);
    nativeInput.agent.skillDescriptors = [];
    const events = await runWithJournal(new PiAgentAdapter(), nativeInput);

    expect(events.some((event) => event.type === "session.error")).toBe(false);
    expect(sdkSeam.loadSkillsCalls).toBe(0);
    expect(sdkSeam.resourceLoaderOptions[0]).toMatchObject({
      cwd: process.cwd(),
      additionalSkillPaths: ["/skills/skill_abc"],
      noContextFiles: true,
    });
    expect(sdkSeam.resourceLoaderOptions[0].extensionFactories).toHaveLength(2);
    expect(sdkSeam.sessionOptions[0].cwd).toBe(process.cwd());
    expect(sdkSeam.sessionOptions[0].sessionManager?.getCwd()).toBe(process.cwd());
  });

  it("keeps the Pi session id stable across Turns in the same OMA Session", async () => {
    const firstTurn = input(true);
    firstTurn.sessionId = "sess_cache-affinity";
    firstTurn.turnId = "turn-1";
    const secondTurn = input(true);
    secondTurn.sessionId = firstTurn.sessionId;
    secondTurn.turnId = "turn-2";

    await runWithJournal(new PiAgentAdapter(), firstTurn);
    await runWithJournal(new PiAgentAdapter(), secondTurn);

    const managers = sdkSeam.sessionOptions.map(
      (options) => options.sessionManager,
    );
    const piSessionIds = managers.map((manager) => manager?.getSessionId());

    expect(piSessionIds[0]).toBe(piSessionIds[1]);
    expect(piSessionIds[0]).toMatch(/^oma-[a-f0-9]{60}$/);
    expect(managers[0]).not.toBe(managers[1]);
    expect(managers.map((manager) => manager?.isPersisted())).toEqual([
      false,
      false,
    ]);
  });

  it.each(["sess_cache-affinity-", "sess_cache-affinity_"])(
    "normalizes the valid OMA Session id %s for Pi",
    async (sessionId) => {
      const turn = input(true);
      turn.sessionId = sessionId;

      const events = await runWithJournal(new PiAgentAdapter(), turn);

      expect(events.some((event) => event.type === "session.error")).toBe(false);
      expect(sdkSeam.sessionOptions[0].sessionManager?.getSessionId()).toMatch(
        /^oma-[a-f0-9]{60}$/,
      );
    },
  );

  it("fails loud instead of asking Host-native tools to open sandbox Skill paths", async () => {
    const events = await runWithJournal(new PiAgentAdapter(), input(false));

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "session.error",
        error: expect.objectContaining({
          message: expect.stringMatching(/managed Skill descriptors require a ToolExecutor/i),
        }),
      }),
    );
    expect(sdkSeam.sessionOptions).toHaveLength(0);
  });

  it("projects each Agent's MCP servers through an isolated Pi config and removes it after the Turn", async () => {
    const configured = input(true);
    configured.agent.mcpServers = [
      {
        name: "rds-mcp",
        url: "https://campaign.welltop.tech/agent/mcp/rds",
        transport: "streamable-http",
        headers: {
          Authorization: "Bearer ${RDS_MCP_APIKEY}",
        },
      },
    ];

    const events = await runWithJournal(new PiAgentAdapter(), configured);

    expect(events.some((event) => event.type === "session.error")).toBe(false);
    expect(sdkSeam.mcpConfig).toEqual({
      mcpServers: {
        "rds-mcp": {
          url: "https://campaign.welltop.tech/agent/mcp/rds",
          transport: "streamable-http",
          headers: {
            Authorization: "Bearer ${RDS_MCP_APIKEY}",
          },
        },
      },
    });
    expect(sdkSeam.mcpConfigPath).toBeDefined();
    expect(existsSync(sdkSeam.mcpConfigPath!)).toBe(false);
  });

  it("blocks ambient MCP discovery with an empty isolated config when the Agent has no MCP servers", async () => {
    const events = await runWithJournal(new PiAgentAdapter(), input(true));

    expect(events.some((event) => event.type === "session.error")).toBe(false);
    expect(sdkSeam.mcpConfig).toEqual({ mcpServers: {} });
    expect(sdkSeam.mcpConfigMode).toBe(0o600);
    expect(sdkSeam.mcpConfigPath).toBeDefined();
    expect(existsSync(sdkSeam.mcpConfigPath!)).toBe(false);
  });

  it("projects a managed stdio MCP command and environment into the isolated Pi config", async () => {
    const configured = input(true);
    configured.agent.mcpServers = [
      {
        name: "session-data",
        command: "supabase-mcp",
        cwd: "/opt/oma-managed-mcp",
        env: {
          ALIYUN_ACCESS_KEY_ID: "${ALIYUN_ACCESS_KEY_ID}",
          ALIYUN_ACCESS_KEY_SECRET: "${ALIYUN_ACCESS_KEY_SECRET}",
          ALIYUN_REGION: "${ALIYUN_REGION}",
        },
      },
    ];

    const events = await runWithJournal(new PiAgentAdapter(), configured);

    expect(events.some((event) => event.type === "session.error")).toBe(false);
    expect(sdkSeam.mcpConfig).toEqual({
      mcpServers: {
        "session-data": {
          command: "supabase-mcp",
          cwd: "/opt/oma-managed-mcp",
          env: {
            ALIYUN_ACCESS_KEY_ID: "${ALIYUN_ACCESS_KEY_ID}",
            ALIYUN_ACCESS_KEY_SECRET: "${ALIYUN_ACCESS_KEY_SECRET}",
            ALIYUN_REGION: "${ALIYUN_REGION}",
          },
        },
      },
    });
    expect(sdkSeam.mcpConfigPath).toBeDefined();
    expect(existsSync(sdkSeam.mcpConfigPath!)).toBe(false);
  });

  it("starts and shuts down Pi extension lifecycle around the managed Turn", async () => {
    await runWithJournal(new PiAgentAdapter(), input(true));

    expect(sdkSeam.lifecycle).toEqual([
      "session_start",
      "session_shutdown",
      "dispose",
    ]);
  });

  it("disposes a partially-created session when extension startup fails", async () => {
    const configured = input(true);
    configured.agent.mcpServers = [
      {
        name: "rds-mcp",
        url: "https://campaign.welltop.tech/agent/mcp/rds",
        transport: "streamable-http",
        headers: { Authorization: "Bearer ${RDS_MCP_APIKEY}" },
      },
    ];
    sdkSeam.failBindExtensions = true;

    const events = await runWithJournal(new PiAgentAdapter(), configured);

    expect(events).toEqual([
      expect.objectContaining({
        type: "session.error",
        error: expect.objectContaining({ message: "extension startup failed" }),
      }),
    ]);
    expect(sdkSeam.lifecycle).toEqual(["dispose"]);
    expect(sdkSeam.mcpConfigPath).toBeDefined();
    expect(existsSync(sdkSeam.mcpConfigPath!)).toBe(false);
  });
});

describe("managed child SDK capability boundary", () => {
  it("loads only seven Sandbox tools and the local Skill bridge for a child", async () => {
    sdkSeam.sessionOptions.length = 0; sdkSeam.resourceLoaderOptions.length = 0; sdkSeam.failBindExtensions = false;
    const child = input(true); child.execution = { isChild: true };
    const events = await runWithJournal(new PiAgentAdapter(), child);
    expect(events.filter(e => e.type === "session.error")).toEqual([]);
    expect(sdkSeam.resourceLoaderOptions[0]).toMatchObject({ noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true });
    expect(sdkSeam.sessionOptions[0].noTools).toBe("builtin");
    expect(sdkSeam.sessionOptions[0].customTools?.map(t => t.name).sort()).toEqual(["bash", "edit", "find", "grep", "ls", "read", "write"]);
  });
  it("registers exactly the three Host tools alongside the parent Sandbox tools", async () => {
    sdkSeam.sessionOptions.length = 0; sdkSeam.resourceLoaderOptions.length = 0; sdkSeam.failBindExtensions = false;
    const parent = input(true); parent.subagents = { maxModelSteps: 30, delegate: vi.fn(), getResult: vi.fn(), steer: vi.fn() };
    const events = await runWithJournal(new PiAgentAdapter(), parent);
    expect(events.filter(e => e.type === "session.error")).toEqual([]);
    expect(sdkSeam.sessionOptions[0].customTools?.map(t => t.name)).toEqual(["bash", "read", "write", "edit", "ls", "grep", "find", "Agent", "get_subagent_result", "steer_subagent"]);
  });
});

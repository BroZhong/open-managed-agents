import { Type } from "typebox";
import { defineTool } from "@earendil-works/pi-coding-agent";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { HostSubagentCapability } from "@open-managed-agents/adapter-core";

/** These tools carry no Session/Tenant arguments: the Host supplies authority. */
export function buildSubagentTools(host: HostSubagentCapability): ToolDefinition[] {
  const maxModelSteps = host.maxModelSteps;
  const child = Type.String({ minLength: 1 });
  const optionalExecution = Type.Optional(Type.String({ minLength: 1 }));
  const tools: ToolDefinition[] = [
    defineTool({
      name: "Agent", label: "Delegate task",
      description: `Delegate a task in a durable child Session sharing this Workspace and Sandbox. Omit resume to create a new child; set it to the childId returned by a previous Agent call to continue that child in a new Turn. subagent_type selects a role listed in <available_subagents>; omit it for general-purpose. Defaults to synchronous waiting in this Turn; run_in_background=true lets this Turn finish and delivers a later result. A role's model, thinking and instructions are Host configuration, not tool parameters. Children cannot delegate or use Web/MCP, have a Host-assigned budget of ${maxModelSteps} model steps per execution, and may leave partial files on failure. Budget exhaustion returns budget_exhausted; inspect the result and decide whether to resume. Resuming starts a new execution with a fresh Host-assigned budget; it is never automatic. Interrupt of a synchronous caller stops its own synchronous delegation; background children continue independently.`,
      parameters: Type.Object({ prompt: Type.String({ minLength: 1 }), resume: Type.Optional(Type.String({ minLength: 1, description: 'Optional childId returned by a previous Agent call. Use to continue that child; omit to create a new child.' })), subagent_type: Type.Optional(Type.String({ minLength: 1, description: 'Optional role name from <available_subagents>. Omit for general-purpose; a resume keeps the role it was created with.' })), run_in_background: Type.Optional(Type.Boolean({ default: false })), thinking: Type.Optional(Type.String()) }, { additionalProperties: false }),
      async execute(toolUseId, args, signal) {
        validateArguments(args, ["prompt", "resume", "subagent_type", "run_in_background", "thinking"]);
        requiredText(args.prompt, "prompt");
        optionalBoolean(args.run_in_background, "run_in_background");
        if (args.resume !== undefined && (typeof args.resume !== "string" || !args.resume.trim())) {
          throw new Error('Invalid resume. To continue an existing child, pass the childId returned by a previous Agent call. To create a new child, omit resume entirely.');
        }
        optionalText(args.subagent_type, "subagent_type");
        optionalText(args.thinking, "thinking");
        return result(await host.delegate({ prompt: args.prompt, runInBackground: args.run_in_background ?? false, ...(args.resume !== undefined ? { resume: args.resume } : {}), ...(args.subagent_type !== undefined ? { subagentType: args.subagent_type } : {}), ...(args.thinking !== undefined ? { thinking: args.thinking } : {}) }, { toolUseId, signal }));
      },
    }),
    defineTool({
      name: "get_subagent_result", label: "Get child result",
      description: "Read durable child status and the selected execution's output and trace. wait=false returns queued/running immediately; wait=true holds this same Turn until that execution reaches a real terminal state. executionId fixes the execution when a child has multiple resumes. Results describe execution status, not artifact acceptance.",
      parameters: Type.Object({ childId: child, executionId: optionalExecution, wait: Type.Optional(Type.Boolean({ default: false })) }, { additionalProperties: false }),
      async execute(toolUseId, args, signal) {
        validateArguments(args, ["childId", "executionId", "wait"]); requiredText(args.childId, "childId"); optionalText(args.executionId, "executionId"); optionalBoolean(args.wait, "wait");
        return result(await host.getResult({ childId: args.childId, ...(args.executionId ? { executionId: args.executionId } : {}), wait: args.wait ?? false }, { toolUseId, signal }));
      },
    }),
    defineTool({
      name: "steer_subagent", label: "Steer child",
      description: "Persist an instruction for a selected queued or running child execution. accepted means queued for a safe model boundary; applied means injected. A terminal execution requires Agent(resume=childId,prompt=...). Instructions never transfer to a later resume.",
      parameters: Type.Object({ childId: child, executionId: optionalExecution, message: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
      async execute(toolUseId, args, signal) {
        validateArguments(args, ["childId", "executionId", "message"]); requiredText(args.childId, "childId"); requiredText(args.message, "message"); optionalText(args.executionId, "executionId");
        return result(await host.steer({ childId: args.childId, message: args.message, ...(args.executionId ? { executionId: args.executionId } : {}) }, { toolUseId, signal }));
      },
    }),
  ];
  return tools;
}
function result(value: unknown) { return { content: [{ type: "text" as const, text: JSON.stringify(value) ?? "null" }], details: value }; }
function requiredText(value: unknown, name: string): asserts value is string { if (typeof value !== "string" || !value.trim()) throw new Error(`${name} must be a non-empty string`); }
function optionalText(value: unknown, name: string) { if (value !== undefined) requiredText(value, name); }
function optionalBoolean(value: unknown, name: string) { if (value !== undefined && typeof value !== "boolean") throw new Error(`${name} must be a boolean`); }
function validateArguments(args: Record<string, unknown>, allowed: string[]) {
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new Error(`Unsupported delegation parameter: ${key}`);
}

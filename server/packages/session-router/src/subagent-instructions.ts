import { WORKSPACE_INSTRUCTIONS } from "@oma-server/sandbox";

/**
 * The fixed Host instructions every Child Session's prompt starts with (#361).
 * Deliberately short and role-neutral: what a sub-task is, what to focus on,
 * what its tools are not, and what its final reply means. Business context
 * belongs to the delegation prompt or the Child Session's equipped Skills,
 * never here.
 */
export const SUBAGENT_BASE_INSTRUCTIONS = `You are executing a task delegated by a parent Session. Work only on the task you were given and on follow-ups to it; the parent Session's own role, conversation and configuration do not apply to you. You cannot delegate further, and you do not have the parent's MCP servers. Your final reply is returned to the caller as the task result: make it self-contained, and do not address a user who is not present.`;

/**
 * The instructions a Child Session's Adapter appends after Pi's base prompt,
 * in order: the fixed sub-task instructions, then the Workspace constraints
 * when its Turn is sandboxed. A top-level Session never uses this list.
 */
export function childInstructions({ sandboxed }: { sandboxed: boolean }): string[] {
  return [SUBAGENT_BASE_INSTRUCTIONS, ...(sandboxed ? [WORKSPACE_INSTRUCTIONS] : [])];
}

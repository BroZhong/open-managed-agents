import { WORKSPACE_INSTRUCTIONS } from "@oma-server/sandbox";
import type { AgentSubagent } from "@oma-server/store";

/**
 * The fixed Host instructions every Child Session's prompt starts with (#361).
 * Deliberately short and role-neutral: what a sub-task is, what to focus on,
 * what its tools are not, and what its final reply means. Business context
 * belongs to the delegation prompt, the Child Session's equipped Skills, or
 * its frozen role instructions (#362), never here.
 */
export const SUBAGENT_BASE_INSTRUCTIONS = `You are executing a task delegated by a parent Session. Work only on the task you were given and on follow-ups to it; the parent Session's own role, conversation and configuration do not apply to you. You cannot delegate further, and you do not have the parent's MCP servers. Your final reply is returned to the caller as the task result: make it self-contained, and do not address a user who is not present.`;

/**
 * The instructions a Child Session's Adapter appends after Pi's base prompt,
 * in order: the fixed sub-task instructions, the role's own instructions when
 * its frozen snapshot has them (#362), then the Workspace constraints when its
 * Turn is sandboxed. A top-level Session never uses this list, and a Child
 * Session never receives its parent Agent's `system` or Agent Files.
 */
export function childInstructions({ sandboxed, system }: { sandboxed: boolean; system?: string }): string[] {
  const role = system?.trim();
  return [SUBAGENT_BASE_INSTRUCTIONS, ...(role ? [role] : []), ...(sandboxed ? [WORKSPACE_INSTRUCTIONS] : [])];
}

/**
 * The `<available_subagents>` system-prompt section: the roles the calling
 * Agent's main Session may delegate to (#362). Names and descriptions only —
 * a role's model, thinking level and instructions stay Host configuration and
 * are never shown to the parent. Absent when the Agent configures no roles.
 *
 * The Host appends it to `appendSystemPrompt` after the Workspace constraints,
 * so the Adapter's order is `agent.system` → Agent Files → Workspace
 * constraints → this section → `<managed_mcp>` → `<available_skills>`.
 */
export function availableSubagentsSection(roles: readonly AgentSubagent[]): string | undefined {
  if (roles.length === 0) return undefined;
  const lines = roles.map(({ name, description }) => `- ${name}: ${description.trim().replace(/\s+/g, " ")}`);
  return [
    "<available_subagents>",
    "Named roles this Agent can delegate to, selected with the Agent tool's subagent_type. Omit subagent_type for general-purpose.",
    ...lines,
    "</available_subagents>",
  ].join("\n");
}

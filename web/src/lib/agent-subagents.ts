import type { AgentSubagent, ThinkingLevel } from "@/lib/types";

/**
 * The Host's role limits (#362). The console mirrors them so a save is refused
 * before a round-trip; the backend stays authoritative.
 */
export const SUBAGENT_LIMITS = {
  roles: 32,
  description: 300,
  descriptionTotal: 8000,
  model: 500,
  system: 50_000,
} as const;

export const SUBAGENT_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/** Reserved for the Host's built-in, model/instructable-on-demand child role. */
export const RESERVED_SUBAGENT_NAME = "general-purpose";

/** A role as the console edits it: optional text stays "" until written. */
export interface SubagentDraft {
  name: string;
  description: string;
  /** "" inherits the calling parent Turn model. */
  model: string;
  thinking?: ThinkingLevel;
  system: string;
}

export interface SubagentFieldErrors {
  name?: string;
  description?: string;
  model?: string;
  system?: string;
}

export interface SubagentCollectionCheck {
  roles: { used: number; overLimit: boolean };
  descriptions: { used: number; remaining: number; overBudget: boolean };
  /** Whether the whole set can be saved: count, budget and every field are valid. */
  valid: boolean;
}

export function emptySubagentDraft(): SubagentDraft {
  return { name: "", description: "", model: "", system: "" };
}

export function subagentDraft(subagent: AgentSubagent): SubagentDraft {
  return {
    name: subagent.name,
    description: subagent.description,
    model: subagent.model ?? "",
    thinking: subagent.thinking,
    system: subagent.system ?? "",
  };
}

export function descriptionUsage(
  drafts: SubagentDraft[],
): SubagentCollectionCheck["descriptions"] {
  const used = drafts.reduce((total, draft) => total + draft.description.trim().length, 0);
  return {
    used,
    remaining: SUBAGENT_LIMITS.descriptionTotal - used,
    overBudget: used > SUBAGENT_LIMITS.descriptionTotal,
  };
}

/**
 * Validate one role. `others` supplies the names and description budget the
 * role is measured against; `selfIndex` excludes the role's own stored copy
 * when it is being edited.
 */
export function validateSubagentDraft(
  draft: SubagentDraft,
  others: SubagentDraft[] = [],
  selfIndex?: number,
): SubagentFieldErrors {
  const errors: SubagentFieldErrors = {};
  const name = draft.name.trim();
  if (!name) {
    errors.name = "Enter a role name.";
  } else if (name === RESERVED_SUBAGENT_NAME) {
    errors.name = `“${RESERVED_SUBAGENT_NAME}” is reserved for the built-in general-purpose role.`;
  } else if (!SUBAGENT_NAME_PATTERN.test(name)) {
    errors.name = "Use lowercase letters, digits, _ or -, starting with a letter (max 64 characters).";
  } else if (others.some((other, index) => index !== selfIndex && other.name.trim() === name)) {
    errors.name = "Another role already uses this name.";
  }

  const description = draft.description.trim();
  if (!description) {
    errors.description = "Describe what this role is for.";
  } else if (description.length > SUBAGENT_LIMITS.description) {
    errors.description = `Descriptions are limited to ${SUBAGENT_LIMITS.description} characters.`;
  } else {
    const othersTotal = others.reduce(
      (total, other, index) => index === selfIndex ? total : total + other.description.trim().length,
      0,
    );
    if (othersTotal + description.length > SUBAGENT_LIMITS.descriptionTotal) {
      errors.description = `All role descriptions together are limited to ${SUBAGENT_LIMITS.descriptionTotal.toLocaleString("en-US")} characters.`;
    }
  }

  if (draft.model.trim().length > SUBAGENT_LIMITS.model) {
    errors.model = `A model id is limited to ${SUBAGENT_LIMITS.model} characters.`;
  }
  if (draft.system.trim().length > SUBAGENT_LIMITS.system) {
    errors.system = `Role instructions are limited to ${SUBAGENT_LIMITS.system.toLocaleString("en-US")} characters.`;
  }
  return errors;
}

export function validateSubagentCollection(drafts: SubagentDraft[]): SubagentCollectionCheck {
  const descriptions = descriptionUsage(drafts);
  const roles = { used: drafts.length, overLimit: drafts.length > SUBAGENT_LIMITS.roles };
  const valid = !roles.overLimit && !descriptions.overBudget &&
    drafts.every((draft, index) => Object.keys(validateSubagentDraft(draft, drafts, index)).length === 0);
  return { roles, descriptions, valid };
}

/**
 * The `subagents` wire item: unset optional fields omitted (never null). Names,
 * descriptions and models are trimmed (the Host stores those trimmed); role
 * instructions are sent exactly as typed — the Host only normalises an
 * all-whitespace value to unset.
 */
export function subagentWire(draft: SubagentDraft): AgentSubagent {
  const model = draft.model.trim();
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    ...(model ? { model } : {}),
    ...(draft.thinking ? { thinking: draft.thinking } : {}),
    ...(draft.system.trim() ? { system: draft.system } : {}),
  };
}

export function subagentsWire(drafts: SubagentDraft[]): AgentSubagent[] {
  return drafts.map(subagentWire);
}

/** Display name for a role's model: the literal id, or the inheritance default. */
export function subagentModelLabel(draft: Pick<SubagentDraft, "model">): string {
  return draft.model.trim() || "Inherit parent model";
}

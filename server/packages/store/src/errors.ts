export class PendingEventClaimLostError extends Error {
  readonly code = "pending_event_claim_lost";

  constructor(
    readonly sessionId: string,
    readonly eventId: string,
    readonly ownerId: string,
    readonly generation: number,
  ) {
    super(
      `Pending event claim lost: ${sessionId}/${eventId} owner=${ownerId} generation=${generation}`,
    );
    this.name = "PendingEventClaimLostError";
  }
}

/**
 * The parent already has its limit of unfinished (queued or running)
 * Delegation Executions, so an `Agent` call is refused instead of queued
 * (ADR-0027). It creates nothing: the model learns it from the tool error and
 * calls again once a child has ended.
 */
export class DelegationLimitReached extends Error {
  readonly code = "delegation_limit_reached";
  constructor(readonly limit: number) {
    super(`This Session already has ${limit} unfinished subagents, its limit. Wait for one of them to finish (get_subagent_result with wait=true), then call Agent again.`);
    this.name = "DelegationLimitReached";
  }
}

export class SkillNameConflictError extends Error {
  readonly code = "skill_name_conflict";
  constructor(name: string) {
    super(`A Skill named "${name}" already exists for this owner.`);
    this.name = "SkillNameConflictError";
  }
}

/** A Skill exceeds `SKILL_BUNDLE_MAX_BYTES` uncompressed; the API maps this to 413. */
export class SkillBundleTooLargeError extends Error {
  readonly code = "skill_bundle_too_large";
  constructor(readonly actualBytes: number, readonly limitBytes: number) {
    super(`Skill is too large: ${actualBytes} bytes uncompressed exceeds the ${limitBytes / (1024 * 1024)} MB (${limitBytes}-byte) limit.`);
    this.name = "SkillBundleTooLargeError";
  }
}

/** A Skill file cannot be packed: invalid or duplicate path, or invalid mode. A client error. */
export class InvalidSkillFileError extends Error {
  readonly code = "invalid_skill_file";
  constructor(readonly path: string, message: string) {
    super(message);
    this.name = "InvalidSkillFileError";
  }
}

/** Stored bytes are not a well-formed Skill Bundle, or do not match their sha256. A server fault. */
export class InvalidSkillBundleError extends Error {
  readonly code = "invalid_skill_bundle";
  constructor(message: string) {
    super(message);
    this.name = "InvalidSkillBundleError";
  }
}

/**
 * A compare-and-set Skill update lost a race: the row's current bundle is no
 * longer the version the edit was based on. The API maps this to 409.
 */
export class SkillVersionConflictError extends Error {
  readonly code = "skill_version_conflict";
  constructor(
    readonly skillId: string,
    readonly expectedBundleSha256: string | null,
    readonly actualBundleSha256: string | null,
  ) {
    super(`Skill ${skillId} changed concurrently: expected bundle ${expectedBundleSha256 ?? "none"}, found ${actualBundleSha256 ?? "none"}.`);
    this.name = "SkillVersionConflictError";
  }
}

/**
 * A Sandbox Binding's compare-and-set lost a race: another Runner or a
 * reclamation moved the row on after `withBindingLock` read it, so
 * nothing was written. The caller acts on the row as it is now.
 */
export class SandboxBindingChanged extends Error {
  readonly code = "sandbox_binding_changed";
  constructor(readonly bindingId: string) {
    super("Sandbox binding changed concurrently; retry input");
    this.name = "SandboxBindingChanged";
  }
}

/**
 * An update with an `expectedUpdatedAt` precondition lost: the row's
 * `updatedAt` is no longer the version the edit was based on, so nothing was
 * written. The API maps this to 409.
 */
export class AgentConflictError extends Error {
  readonly code = "agent_conflict";
  constructor(
    readonly agentId: string,
    readonly expectedUpdatedAt: Date,
    readonly actualUpdatedAt: Date,
  ) {
    super(`Agent ${agentId} changed since it was read: expected updatedAt ${expectedUpdatedAt.toISOString()}, found ${actualUpdatedAt.toISOString()}. Reload it and retry.`);
    this.name = "AgentConflictError";
  }
}

/** The owner already has an Environment of this name that is not deleted; the API maps this to 409. */
export class EnvironmentNameConflictError extends Error {
  readonly code = "environment_name_conflict";
  constructor(readonly environmentName: string) {
    super(`An Environment named "${environmentName}" already exists.`);
    this.name = "EnvironmentNameConflictError";
  }
}

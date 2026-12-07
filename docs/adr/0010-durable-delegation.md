# ADR-0010: Host-owned durable delegation

## Status

[ADR-0017](0017-sandbox-idle-reclamation.md) adds non-expiring activity records
for controlled Sandbox lifecycle management. Execution resource-use leases still
fence work, but expiry is not evidence that remote execution has stopped and
cannot authorize reclamation of a managed binding.

#239 amends §4: a wait no longer carries a checkpoint of Complete Events. Each
native message is committed before Pi runs its tools, so the event log already
holds the history the checkpoint duplicated.

[ADR-0021](0021-resumed-turn.md) supersedes §7 and revises §4: a Turn whose
Runner was lost continues on another Runner; a call whose outcome was not
committed is reported to the Agent as unknown instead of ending the Turn, and
the Host answers every dangling call before the Turn continues. A Child
execution whose owner was lost or handed it over continues in the same Turn
under the claim that takes it over, in the slot it holds (#252).

[ADR-0027](0027-delegation-admission-and-family-lock.md) revises §1 and §2: a
parent admits at most four unfinished Delegation Executions, counted when
`Agent` accepts the input, and the fifth call returns a tool error instead of
queueing; an accepted child starts as soon as it is claimed, so no execution
holds or waits for a slot. Coordination transactions lock their Delegation
Family (the parent Session and its Child Sessions) instead of one global row.

#361 revises §2: a Child Session never receives its Agent's `system` or Agent
Files. The Host injects a fixed, short `SUBAGENT_BASE_INSTRUCTIONS` instead,
followed by the Workspace constraints and the equipped Skills' descriptions.
This is an intentional breaking change: existing `general-purpose` children no
longer see the parent Agent's identity, and take their business context from
the delegation prompt or shared Skills.

#362 revises §1 and §2 for named roles. An Agent may configure up to 32 named
`subagents`; `Agent` selects one with `subagent_type`, and an unknown role on a
new child is a tool error that creates nothing. A role may fix a model, a
thinking level and its own instructions, so the Host — not the tool — decides
them, exactly as it already decides the model and budget. The role is frozen
onto the Child Session's `DelegationOrigin` in the acceptance transaction: later
edits, renames or deletions of the Agent's roles never reach an existing child,
whose `resume`, direct user input, queued start and Runner takeover all read the
snapshot. A capability preflight runs before acceptance, so an unavailable role
model or an unsupported level refuses the call without creating a Child Session
or taking an admission place. A role's instructions join the child's prompt
between `SUBAGENT_BASE_INSTRUCTIONS` and the Workspace constraints; its model
and thinking are pinned as `modelSource`/`thinkingSource` `"subagent"`.
`general-purpose` remains the default and keeps ADR-0010's inheritance rules.
The parent Turn's wait configuration (`DelegationWait.config`) is untouched by
any of this: a child's role never changes its caller's model or thinking.

Accepted. Supersedes ADR-0006's plugin delegation, shared parent ToolExecutor,
private usage bridge and parent-scoped child lifetime. Retains ADR-0002/0003's
Host/Adapter boundary and ADR-0009's concurrent Workspace write semantics.

## Context

A parent Pi instance can finish or disappear while delegated work is running.
Plugin memory, temporary IDs and parent lifecycle callbacks cannot represent a
recoverable Child Session, an exact synchronous wait, or a durable result input.
Delegation must therefore use the same persistent Session and Turn execution
machinery as ordinary input, while preserving who accepted each operation.

## Decision

### 1. Persistent Sessions and execution associations

> **Note ([ADR-0027](0027-delegation-admission-and-family-lock.md)):** the
> single row lock below no longer exists. Each coordination transaction takes
> a transaction-scoped advisory lock on its Delegation Family, including quota
> admission, and different families never wait for each other. Migration 0031
> drops `delegation_lock`.

The Host owns `Agent`, `get_subagent_result` and `steer_subagent`. The Adapter
receives bound capability objects per Turn; model arguments cannot supply a
Tenant, calling Session, Turn or lease owner. There is no required business
subtype. `subagent_type` names one of the calling Agent's configured roles, or
`general-purpose` — the default — for one with no role (`worktree`, `isolated`
and unknown authority parameters are still rejected). Only the names and
descriptions of its own Agent's roles are visible to the main Session, and only
as the Host-assembled `<available_subagents>` section; another Agent's roles,
and every role's model, thinking level and instructions, are not reachable from
a tool argument.

A new delegation atomically creates a Child Session, its durable input and an
execution association. The child belongs to the parent's Tenant and configured
Agent. Its creation parent Session/Turn/tool-use identity never changes. Resume
creates a new execution association and input in the same Child Session and
records that call's identity separately. The same calling tool ID is idempotent.

Supabase PostgreSQL is authoritative. The implementation stores coordination
records in `delegation_executions`, `delegation_waits`, `delegation_commands` and
`delegation_resource_uses`, and Sandbox identity in `delegation_environments`.
Coordination writes use SQL transactions with the existing Session, pending
input and Complete Event records. A database row lock currently serializes
coordination transactions, including quota admission. This favors consistency
over high coordination throughput; it can be partitioned after measuring load.
The in-memory store is a development/test implementation, not crash durability.

### 2. One scheduler and independent capabilities

> **Note ([ADR-0027](0027-delegation-admission-and-family-lock.md)):** excess
> inputs no longer queue. A parent admits at most four unfinished executions,
> queued or running, counted at acceptance; the fifth `Agent` call, resume and
> background included, returns a tool error. A claimed child starts at once:
> there are no slots, no wake of queued siblings and no scan retry for one.

> **Note ([ADR-0022](0022-skill-bundles.md)):** "Sandbox projections" below are
> now the Skill Install shared through the Child's environment binding; Skill
> bodies are still read in the Sandbox.

Child Delegation Inputs enter the ordinary pending input queue and are driven
by the Session Router. A Child Session executes one Turn at a time. Parent child
concurrency defaults to four; excess inputs remain durable and queued. A parent
waiting for a result does not occupy a child execution slot. A queued child does
not poll for a slot (#234): the execution that ends and frees one wakes its
queued siblings, and the pending scan covers a lost wake. A running execution
holds its slot until it ends, also while its owner is lost (#252).

Each accepted Delegation Input snapshots the calling parent Turn's resolved
provider/model, including on resume, and pins it through queueing and recovery.
The child constructs its own Pi session, ModelRuntime and per-Turn ToolExecutor
using that model. The model cannot override it through tool arguments. A named role's
configured model replaces that inheritance and is never silently replaced by
the parent's; a role without one inherits on every acceptance, `resume`
included. Role thinking outranks the tool's `thinking` argument, and both are
validated against the target model's raw supported levels before the execution
is accepted and again by the runtime. Thinking overrides are validated and the
effective configuration is recorded, with its source;
credentials and capability objects are not persisted. The default child budget
is 500 model requests, assigned by the Host for each new or resumed execution.
The parent cannot override the budget through tool arguments. Exhaustion returns
`budget_exhausted`; the parent decides whether to resume with a fresh budget.
There is no automatic budget retry. The Host configuration remains bounded at 1000. Pi retains its
normal retry and compaction behavior. Promise settlement alone is not success:
final provider errors, Interrupt, budget exhaustion and recovery uncertainty
produce distinct outcomes. Incomplete streamed tool arguments are recorded as
an unexecuted failed call; a later Turn does not replay them.

Children expose only `bash`, `read`, `write`, `edit`, `ls`, `grep` and `find`, all
through their own Sandbox executor. A missing executor fails closed. They do
not inherit Web/MCP, Host-native tools, nested delegation, or ambient Skills.

Children never inherit the Agent's `system` or Agent Files (`IDENTITY`, `SOUL`,
`USER`, `MEMORY`). Both describe the parent Turn's orchestration role — split
the work, call `Agent`, use MCP — which a child has no tools for, so inheriting
them only sets conflicting role instructions and pollutes its context. Every
Child Session instead gets the fixed Host constant
`SUBAGENT_BASE_INSTRUCTIONS`: it executes a sub-task delegated by a parent
Session, works only on that task and its follow-ups, cannot delegate further or
reach the parent's MCP servers, and its final reply is the task result returned
to the caller. When the child's frozen role configures its own
instructions (#362) they follow `SUBAGENT_BASE_INSTRUCTIONS` directly; the
prompt then adds the Workspace constraints when the Turn is sandboxed and the
equipped Skills' descriptions; Skill bodies are read from their Sandbox
projections. The order holds for every Child Turn — the first
Delegation Input, `resume`, a direct user input and a Resumed Turn alike —
because it is keyed on `session.delegation`, not on a
Delegation Execution.
Top-level Sessions, Loop Sessions included, keep `agent.system` → Agent Files
→ Workspace constraints → managed MCP → equipped Skills unchanged. The parent
conversation is not copied by default. Each child's full Complete Events and
usage belong to its child Turn and retain the initiating API key association.
No second parent-side usage bridge duplicates that accounting.

### 3. Stable Workspace and Sandbox binding

A child retains its creation Workspace and Sandbox binding across resumes.
Each executing parent or child acquires an independent resource-use lease tied
to its pending input owner and generation. Parent cleanup releases only that
parent's use; the Sandbox remains available to other valid users. Database
coordination stores the shared Sandbox identity so a later owner can attach
instead of depending on a former process's Pi or Sandbox object.

All commands and file operations check the current execution lease before using
resources. An expired owner cannot commit results, acknowledge commands or start
new resource operations. This does not claim that an already-running external
command can be rolled back. A successfully closed Workspace file remains saved
regardless of Turn outcome. Concurrent writes can overwrite each other, as in
ADR-0009; sharing a Sandbox does not promise file isolation.

### 4. Synchronous waiting resumes the same Turn

`Agent` defaults to `run_in_background=false`; explicit true/false and resume
use the same rule. `get_subagent_result(wait=false)` reads immediately, while
`wait=true` waits on the selected execution, including while it is queued.

A wait stores the original parent Turn, calling tool ID, selected execution and
the parent Turn's effective model and thinking. It stores no events: the
Adapter commits each native message, including the requesting tool call, before
Pi runs its tools, so the event log is the only source of resumed history.
Waits saved with an earlier event checkpoint are not replayed.

The Host retains the original pending input and Turn identity through waiting.
On recovery it commits the result for the original tool, reconstructs complete
structured history and asks Pi to continue without adding another user prompt.
The Adapter refuses continuation with any unresolved tool request and never
re-executes completed tools. ADR-0014 uses a non-model custom control message through the public SDK to enter
the same retry/compaction settlement loop used by normal prompts.
The Host restores the model-step count for that same Turn.

Result consumption and the durable parent tool result share one transaction.
Losing a temporary Promise does not consume a result. A cancelled wait does not
become a successful result, and queued user inputs remain behind the active Turn.

### 5. Asynchronous result outbox

A child terminal outcome, parent result notification and asynchronous pending
input commit together. Identity is the execution, not merely the Child Session,
so later resumes produce distinct results and duplicate publication is harmless.
Wake signals accelerate delivery; scanning database pending inputs recovers a
missed signal. An active parent queues the result behind accepted inputs.

The immediate `subagent.result` notification is visible to users but is never
injected into an earlier model context. Claiming its pending input emits
`subagent.result_claimed`, and only that claimed source enters reconstructed
history. Parent result handling uses a new Turn, unlike synchronous waiting.
Tool consumption suppresses an unclaimed automatic result input only after its
parent tool result is durable. Terminated parents retain results without being
automatically awakened. Synchronous executions do not create an extra parent
model Turn.

### 6. Durable steering and Interrupt

Steering binds a command to one queued/running execution. The Host persists the
command before returning `accepted`; the owning child applies it at a model
request boundary and records `subagent.instruction` with its instruction ID.
History and command acknowledgement are idempotent under the owner's lease.
Canonical history keeps the delegation source; model context labels it as a
delegation instruction. Accepted commands that lose a completion race become
`not_applied`, and never silently move to the next resume. A terminal child
requires a new resume input.

Interrupt targets an active Turn/execution, with durable command and owner
generation. Interrupting a synchronous parent stops synchronous executions that
that Turn created/resumed; it only cancels a query wait on an independent
asynchronous execution. Other asynchronous children and later queued inputs
continue. Accepted and actually applied interruption are distinct states.

### 7. Recovery is explicit about external uncertainty

Unstarted durable inputs can be claimed by a new owner. A waiting parent can
resume its original Turn because the Host owns the pending tool/result protocol.
An abandoned child execution that may have performed external operations is
finished as `recovery_required`, releasing its execution slot and producing an
honest result. It is not reported completed or blindly replayed. The user or a
later resumed child can inspect the trace, files and external task identifiers
before continuing. This is recoverable coordination, not exactly-once external
side effects.

## Migration and consequences

Deployment stops accepting old plugin work, drains active old parent Turns and
then starts the new Host. The normal images no longer install or patch a Pi
subagent plugin or seed a storyboard Agent type. A Turn has one delegation tool
registration source. Old canonical history remains readable; old temporary
plugin child IDs receive a clear unknown/legacy result rather than a fabricated
persistent Session.

API and UI queries expose creation origin and each execution separately, scoped
to the Tenant. Parent tool cards link to child traces and retain exact execution
identity through resume, refresh and reconnect. Child output and saved files
are evidence of work performed; neither implies artifact acceptance.

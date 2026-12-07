# Open Managed Agents

Open Managed Agents coordinates long-running AI coding agents across sessions and turns while preserving their working state.

## Production deployment

Production runs on the Shanghai (`cn-shanghai`) **agent-platform** cluster.
Use `kubectl --kubeconfig "$HOME/.kube/agent-platform-config"` explicitly;
the machine's default context may point to another cluster. The Host and web
console are in `oma-infra`; SandboxSets are in `sandbox-system`.

The Host claims every Sandbox from its deployment's **Warm Pool**
(`SANDBOX_TEMPLATE`: production `oma-sandbox`, oma-test `oma-test-sandbox`)
with the image of its Session's **Environment**, through E2B domain
`sandbox.agentry.welltop.tech`.
Sandbox images come from the Shanghai ACR repository
`registry-vpc.cn-shanghai.aliyuncs.com/welltop/oma-sandbox`.
See `deploy/k8s.yaml` and `sandbox/README.md` for deployment configuration.
Historical test reports describe their original runs, not the current deployment.

## Repository boundaries

`sandbox/` contains the Base Image recipes, the Warm Pool manifests, the
`auto-story-v2` template and its recipe, and required build tools. `deploy/` contains application deployment and shared infrastructure.
Business Agent presets, prompts, workflows and Skill content belong outside
this repository; the platform still provides Skill Library, Equip and Skill
Install mechanisms. What a Sandbox runs, image and variables, comes only from
its Session's Environment; there is no per-Agent or deployment-wide injection.

## Language

**Agent**:
A configured AI coding worker that can be used to create **Sessions**. An Agent has one runtime (`pi-agent`, or `mock` for tests) and may be configured to run as a **Sandboxed Agent**. Agents created with the retired `claude-code` or `codex` runtime are kept, but each of their Turns ends with an `unsupported_runtime` error.
_Avoid_: bot, assistant, worker

**Agent Fork**:
A new **Agent** copied from an existing Agent's configuration, **Agent Files**, and current **Agent Skills**. Every copied Skill has a new ID and belongs to the new Agent, with its original Library provenance retained; it references the same **Skill Bundle**, so no Skill files are copied. Forking preserves private edits, even when a Library source was deleted. Sessions, Loops and Workspaces are not copied. Subsequent edits to either Agent's configuration or files are independent.
_Avoid_: shared Agent, linked copy

**Sandboxed Agent**:
An **Agent** whose tools run in an isolated Sandbox. In Sandbox-as-Tool mode Pi runs in the Host and uses a per-Turn injected ToolExecutor; Workspace operations execute inside the Sandbox.
_Avoid_: sandbox agent, isolated agent, Kubernetes agent

**Session**:
A conversation and work history for a single **Agent**. A Session contains one or more **Turns** and keeps the Agent's working state between turns when the Agent is sandboxed. An Agent owns many Sessions; a Session belongs to exactly one Agent. A Session may also be created by one **Loop**, in which case it is listed under that Loop and still belongs to the Loop's Agent. The console is entered through an Agent, and its Sessions are listed within it.
_Avoid_: chat, thread, run

Session creation accepts an optional Tenant-scoped `Idempotency-Key` header.
The same key and normalized creation parameters return the original Session's
current state (HTTP 201); changed parameters return `409 idempotency_key_conflict`
with its `sessionId`. The comparison uses the caller's Agent, Workspace ID/name
and Environment override, before resolving Agent defaults. PostgreSQL commits
the key, Workspace and Session atomically. Failed creation consumes no key;
termination and soft deletion do not release it, and keys have no automatic
expiry. Without a key every creation request creates a fresh Session.

Session thinking intensity is an optional persisted override. An absent/null
preference follows the current Agent on each new Turn; Loop Sessions retain
their Agent snapshot. Changing it affects future Turns only, never another
Session or the Agent itself; a **Resumed Turn** keeps the thinking its first
attempt ran with. A Child Session's **Subagent Role** outranks both the
`Agent` tool's argument and the Agent's preference and is validated against
the model rather than adapted; otherwise explicit Delegation Execution settings
and the configuration recorded by a resumed wait retain precedence. Pi adapts
the preference to model capabilities.

**Child Session**:
A durable Session created by a parent's `Agent` tool. It belongs to the same configured Agent and Tenant, retains its creation parent Session/Turn/tool-use identity, and shares the Workspace and **Sandbox Binding** by default. It does not copy the parent conversation. It never receives its Agent's `system` or **Agent File**s: the Host gives every Child Session the fixed `SUBAGENT_BASE_INSTRUCTIONS` instead — it executes a sub-task delegated by a parent Session, works only on that task, and its final reply is returned to the caller — then, when its **Subagent Role** configured them, that role's own instructions, then the Workspace constraints and the equipped **Skills**' descriptions. It freezes the role it was created with: later edits, renames or deletions of the Agent's roles never change its model, thinking, instructions or `resume` behaviour. `childId` is the Session ID; `resume` submits a new Delegation Input to that same Child Session.
_Avoid_: plugin child, business subtype, temporary agent

**Subagent Role**:
A named delegation target configured on one Agent (`subagents`): a name and a description the main Session discovers, plus optionally a fixed model, a thinking level and its own instructions. A role creates no Agent, is never shared between Agents, and is not a scheduler: `Agent` selects it with `subagent_type`. The main Turn sees only names and descriptions, as `<available_subagents>`; a role's model, thinking and instructions are Host configuration that no tool argument or other Agent can reach. The role an accepted Child Session ran is frozen onto it, so a `resume`, direct user input, queued start or Runner takeover always runs that same role, whatever the Agent lists now. `general-purpose` is the default and names no role.
_Avoid_: subagent type, agent template, profile, preset

**Delegation Input**:
A durable task prompt accepted by `Agent`, either for a new Child Session or for `resume`. Every input has its own **Delegation Execution**, calling Session/Turn/tool-use identity, execution mode and budget. Inputs for the same Child Session execute serially.
_Avoid_: new Agent configuration, user message (its origin is delegation)

**Delegation Execution**:
The persistent association between one Delegation Input and its child Turn. It records effective configuration — including its model and thinking sources, `"subagent"` when the child's **Subagent Role** fixed them and `"parent"` when they were inherited — status, input, calling identity, outcome and trace. The execution ID distinguishes initial delegation from later resumes of the same Child Session. A model step is one model request within an execution, not an OMA Turn; the Host assigns 500 steps by default to each execution, including resume. The parent cannot override the budget; budget exhaustion returns a status for the parent to decide whether to resume. Its child Turn resumes on another Runner like any **Resumed Turn**, keeping its step count. An execution is unfinished from its acceptance until it ends, also while its owner is lost. A parent has at most four unfinished executions, counted when `Agent` accepts the input: a fifth `Agent` call, background or `resume` alike, returns a tool error and the parent's Turn continues. An accepted execution starts as soon as a Runner claims its input (ADR-0027).
_Avoid_: childId (the Child Session can contain multiple executions)

**Delegation Result**:
A durable outcome for one Delegation Execution, with terminal reason, output and child trace reference. Asynchronous results appear in parent history immediately and become model input only when claimed. Synchronous results finish the waiting tool in the original Turn. A result reports execution facts and does not certify that generated artifacts satisfy the task.
_Avoid_: user message, completed artifact, callback Promise

**Delegation Family**:
A parent Session and its **Child Sessions**. Nested delegation is unsupported, so the parent is the family's root; its Session ID names the family, as it names the **Sandbox Binding** they share. Delegation coordination is serialized within one family and never across families. See ADR-0027.
_Avoid_: session tree, delegation group, lineage

**Loop**:
An Agent-owned recurring instruction. On each due interval the Host creates a fresh **Workspace** and **Session**, links the Session to the Loop, durably records the Loop's prompt as the Session's first pending input, and then starts its first **Turn**. Every scheduled occurrence creates a new Session; a Loop does not reuse a previous Session or Workspace. Missed intervals coalesce into one occurrence when scheduling resumes, and a manual run does not move the recurring cadence. The console nests the Sessions created by a Loop beneath that Loop on the Agent page.
_Avoid_: cron job, scheduled Session (the Loop is the schedule; each occurrence creates a Session)

**Turn**:
One accepted input and the Agent execution that responds to it within a **Session**. The input can be a user message, a **Delegation Input**, or a claimed **Delegation Result**. A synchronous delegation waits within the original Turn; an asynchronous result may start a later Turn. A Turn is not bound to one Runner process; see **Resumed Turn**.
_Avoid_: request, job, invocation

A Turn's durable `session.turn_completed` Event ends that Turn independently of
Session status. Queued Input starts another Turn without an intermediate
`session.status_idle`. The last input's acknowledgement atomically removes it
and commits Session idle plus its lifecycle Event when the queue is empty.
Completion is durable before acknowledgement, so recovery can finish queue
cleanup without repeating Agent execution. The console uses Turn completion for
per-Turn stream cleanup and file refresh, and Session lifecycle Events for status.

**Interrupt**:
A user's demand that the **Session**'s currently running **Turn** stop now. An Interrupt targets that one Turn only: input the user has already queued still runs afterwards, and the Session stays usable. It is a request about the present, not an edit of the past — whatever the Agent had already produced remains part of the Session's history.
_Avoid_: cancel, stop the session, kill (an Interrupt ends a Turn, not a Session)

**Queued Input**:
A user message, Delegation Input, or Delegation Result that the Host has accepted but is not yet executing. It is durable server state, not a client's optimistic guess: it survives a reload, and it outlives the **Turn** that was running when it arrived — which is why an **Interrupt** ends one Turn while the Queued Input behind it still runs. Input stops being queued the moment a Turn claims it, because claiming promotes it into the Session's history with its actual input source; so a given input is either queued or executing, never both. A Delegation Input never waits for room under its parent's limit: the limit is checked when it is accepted, and the first Runner to claim it starts it.
_Avoid_: pending message, optimistic message, draft, backlog

**Interrupted Turn**:
A **Turn** that ended because of an **Interrupt** rather than by the Agent finishing. Its output is kept and shown as it was left — recognizably cut short rather than presented as a finished answer — because a user who stopped an Agent still wants to see how far it got. What the Agent half-produced is history, but it is not treated as work the Agent stands behind: a later Turn continues from the last point the Agent actually completed.
_Avoid_: failed Turn, cancelled Turn, error (an Interrupt is the user's intent, not a fault)

**Resumed Turn**:
A **Turn** that continues on another Runner after the Runner executing it stopped — a crash, restart or deployment. It keeps the same Turn, input, model and thinking; work it already committed is never executed again. Each tool call whose outcome was not committed is reported to the Agent as unknown: it may not have run, may have partly or fully completed, and a process it started may still be running, so the Agent inspects the current state before deciding whether to repeat it. Delegation tools report their durable delegation state instead. An Interrupt accepted before the Runner stopped still ends the Turn as an **Interrupted Turn**. After three consecutive takeovers without newly committed progress, the Turn ends with an error.
_Avoid_: retry, rerun, replay (committed work is never repeated; only the Agent may choose to repeat an uncertain call)

**Delta**:
A transient increment of an Agent's output emitted while the current **Turn** is running. Deltas form a live projection of that Turn only: they are never part of a Session's durable history, are replaced by the corresponding complete event as it arrives, and are discarded if the Turn ends without one or resumes on another Runner.
_Avoid_: event, message, token (a Delta may contain text beyond one token)

**Complete Event**:
A durable, sequenced record of a finalized Agent output block within a **Turn**. A Complete Event replaces the Deltas aligned to the same Turn and output block.
_Avoid_: Delta, chunk, final message (thinking and tool use may also be Complete Events)

For new Pi output, native `agent.context_entry` records own the content. Host
derives the existing Complete Event display shapes using metadata-only selectors
and stable reserved sequence positions, without storing duplicate display rows.
Runtime replay reads the original native entries; older histories keep their
existing display records. See ADR-0016.

**Agent File**:
A named markdown document that shapes an **Agent**'s identity or instructions (e.g. SOUL, IDENTITY, MEMORY, USER). Agent Files belong to one Agent and are isolated per Agent — one Agent can never read another's Files. They are Agent-scoped, not Session-scoped: every top-level Session of an Agent sees the same Files. A **Child Session** receives none of them (ADR-0010 §2). The Host assembles them into the instructions given to the runtime; the runtime never reads them from a Session's Workspace.
_Avoid_: prompt file, persona file, SOUL (as a category name)

**Skill**:
A self-contained, reusable capability packaged as a directory containing a `SKILL.md`. Every Skill has an **owner**: a **Library Skill** is owned by the tenant and lives in the **Skill Library**; an **Agent Skill** is owned by one Agent and exists only as that Agent's private copy (a **Skill Fork**). Each version of a Skill is a **Skill Bundle**. When a Session runs, the Host installs that Agent's **Skill Set** into its Sandbox (**Skill Install**), where the runtime reads each Skill at `/skills/<name>/`; a Skill is not a Session artifact and does not live in a Workspace.
_Avoid_: plugin, tool (a Skill may bundle tools, but is not itself a tool)

Skill names are unique within an owner: `(tenant, owner type, owner id, name)`.
Uploading an existing name on the Skill Library page requires explicit overwrite
confirmation. Agent-page imports and Upload & Equip overwrite existing copies by
default; already-equipped Library Skills remain selectable for re-import, with
same-name or already-equipped labels indicating which selections will overwrite.
The console sends `overwrite: true` to opt into the API's replacement behavior.
Replacement retains the Skill ID and
replaces the complete file tree with a new Skill Bundle; Library replacement leaves
Agent forks independent.
Metadata and SKILL.md edits cannot rename a Skill to another Skill's name.

**Skill Library**:
The tenant-scoped collection of all **Library Skills** a tenant has, independent of any **Agent**. Skills are added to the Library once (by uploading a folder — one folder is one Skill if it holds a `SKILL.md`, or many Skills if its subfolders each hold one), previewed and edited there, and then equipped onto Agents as desired. The Library has its own card directory and Skill detail pages, with a file tree and preview/editor. An Agent page shows only its equipped Skills; users select Library Skills in a bulk-import dialog or upload a folder to equip it. A Library Skill can be equipped by many Agents; each equip produces an independent **Skill Fork**.
_Avoid_: marketplace, catalog, registry

**Equip** (a Skill onto an Agent):
To fork a **Library Skill** onto an **Agent**: the Host creates a new **Agent Skill** (a **Skill Fork**) that the Agent's Sessions load, whose current version is the Library Skill's current **Skill Bundle**. Equipping snapshots the Skill at that moment without copying files, because a bundle never changes; later Library edits create new Library versions and do not propagate to the fork. Unequipping removes the Agent's fork, not the Library Skill.
_Avoid_: install, add, attach, link (equip creates an independent Skill, not a link to the Library Skill; installing is **Skill Install**)

**Managed MCP Connection**:
An Agent-scoped reference to an entry in the Host-owned **MCP Catalog**. The Agent may configure presentation metadata such as the connection's name and description, but never its executable, URL, headers, or environment-variable placeholders. The Host resolves the reference into its version-pinned runtime connection for each Turn; credentials stay in the Host environment and are never persisted in the Agent.
_Avoid_: custom MCP server, MCP config (users select a managed capability, not arbitrary connection details)

**MCP Catalog**:
The Host-owned allowlist of **Managed MCP Connections** available to Agents. Its public representation exposes safe metadata only; executable paths, endpoints, headers, and credential values remain private deployment configuration. Adding or changing an entry is a code/deployment and threat-model change, not an Agent edit.
_Avoid_: marketplace, MCP registry, user catalog

**Skill Fork**:
The Agent-owned copy produced when a **Library Skill** is equipped onto an **Agent**. The fork has its own id and records the `source_skill_id` it was forked from. It starts at the Library Skill's current **Skill Bundle** and gets bundles of its own as it is edited. From then on the two are independent: editing the Library Skill never changes the fork, and editing the fork on the Agent's page never changes the Library Skill. This is why an Agent can preview and edit its equipped Skills freely, and why deleting a Library Skill leaves already-equipped Agents unaffected.
_Avoid_: link, alias, reference (a fork is a copy, not a pointer)

**Skill Bundle**:
One immutable version of a **Skill**: a zip of its complete file tree, content-addressed by its sha256 within a **Tenant** and stored in OSS under the system prefix `__oma/skills/<tenantId>/<sha256>.zip`. The Skill's row names its current bundle (`bundle_sha256`, with its uncompressed size). Every edit, from a file write to a rename through `SKILL.md`, produces a new bundle; a bundle is never modified, and identical content yields the same bundle. **Equip** and **Agent Fork** reference the source's bundle instead of copying files. Files are bytes, binaries included; `.pyc` and `__pycache__` are left out, and a Skill holds at most 50 MB uncompressed. An edit based on a version that is no longer current is rejected with 409.
_Avoid_: package, archive, Skill files (the bundle is the only copy of a Skill's files)

**Skill Set**:
An **Agent**'s equipped Skills as (name, **Skill Bundle** sha256) pairs, and the order-independent hash over those pairs sorted by name. The Host computes it from PG at the start of each **Turn**. Editing, equipping, unequipping or renaming a Skill changes it; equip order does not. A **Child Session** runs its parent's Agent and therefore has the same Skill Set.
_Avoid_: Skills manifest, Skills version (the hash identifies the whole set, not one Skill)

**User**:
A human who signs in to the web console with a username and password. Registration requires a valid invite code. Each User is paired one-to-one with a **Tenant** created at registration time; a User has exactly one Tenant and a Tenant has exactly one User. A User's login produces a session token that resolves to that same **Tenant**, so everything the User sees (Agents, Loops, Sessions, Skills, API keys) is scoped to their Tenant.
_Avoid_: account, member, person

**Tenant**:
The isolation boundary that owns everything in the system — **Agents**, **Loops**, **Sessions**, **Skills**, **API keys**. Historically a Tenant was an implicit identifier with no record of its own. It is now created together with a **User** at registration (one-to-one). A request reaches a Tenant through one of two credentials that both resolve to the same `tenantId`: an **API key** (`x-api-key`, for machines) or a **User**'s session token (`Authorization: Bearer`, for humans). API keys a User creates while signed in belong to that User's Tenant.
_Avoid_: org, organization, workspace, account

**Workspace**:
The Tenant-owned persistent file tree in OSS that a **Session** binds immutably at creation. Many Sessions may share one Workspace concurrently and may overwrite the same file. Its only persistent Sandbox path is `/home/user/workspace`; HOME `/home/user`, dependencies and caches remain local. A successful write followed by successful close saves that file independently of Turn success. Interrupt and Session deletion retain already saved files. There is no Turn transaction, rollback, automatic history migration, versioning or undo.
_Avoid_: Tenant, home directory, snapshot, Turn output transaction

## Sandbox provisioning

**Environment**:
A named recipe for a Sandbox's software — a **Base Image**, an init script and environment variables — built once into an image. Agents and Sessions reference it by ID; only an Environment that serves an image (a rebuild in progress or failed keeps serving the last) may be bound to an Agent or chosen for a Session, and a rebuild only replaces the image new Sandboxes start from. A Session freezes its Environment at creation; Child Sessions use their parent's. See ADR-0024.
_Avoid_: template, sandbox image, setup script, Environment Spec

**Built-in Environment**:
An **Environment** the platform defines and every Tenant can see and copy but not change. It differs from a Tenant's Environment only in permissions, never in how it is built or run. `video-production` is the first.
_Avoid_: system template, preset, default image

**Base Image**:
One of the platform images an **Environment** builds on (`oma-base`, or `oma-media` with FFmpeg). It carries what the platform needs inside every Sandbox, including the Pi tool runtime, so a new Base Image rebuilds every Environment on it.
_Avoid_: template, SandboxSet, custom base image

**Environment Build**:
One request to turn an **Environment**'s Base Image and init script into an image, queued by a change or a rebuild and run by the image builder. An infrastructure failure is retried as another attempt of the same build; a newer change supersedes it. A successful build becomes the Environment's image; a failed one leaves the previous image serving.
_Avoid_: commit, snapshot, provisioning, setup

**Warm Pool**:
The single set of pre-started Sandboxes per deployment that every Sandbox is claimed from, whatever its **Environment**. A claim whose image differs from the pool's has its container swapped to the Environment's image in place.
_Avoid_: sandbox pool, template, per-Environment pool

**Sandbox Binding**:
The durable record of which Sandbox serves a Session and the **Child Sessions** sharing it, with the Environment, image and **Skill Set** it was prepared with.
_Avoid_: environment binding

**Sandbox Manager**:
The single owner of a sandbox's lifecycle — create, reclaim, rebuild, list, describe — shared by both the Sandbox-as-Tool mode and the future Agent-in-the-Sandbox mode. It reads an **Environment Spec** to know what to build and verifies its mounted Workspace before execution, performs the **Skill Install** when the installed **Skill Set** differs, and releases execution resources. It knows no Agent runtime or business ownership policy; the Host supplies trusted storage coordinates and short-lived bundle URLs.
_Avoid_: sandbox pool, orchestrator, lifecycle pool, executor

Sandbox lifetime is owned by the platform: each prepared Turn receives 24 hours
running, and at its deadline the gateway deletes the Sandbox. Nothing pauses a
Sandbox; OMA knows only running and missing ones (ADR-0025).
After all current shared executions settle and all input queues empty, the Runner
shortens the running timeout to 15 minutes under binding coordination; the next
Turn after that finds its Sandbox missing and claims a new one from the Warm Pool
on its first tool call. Unknown
execution or a missing callback leaves the existing finite deadline; it never
creates permanent resource protection. A new admitted generation supersedes old
abandoned business uses. Ordinary tools reuse a prepared handle within the Turn.
Exceptions may rebuild a confirmed missing Sandbox, but
never implicitly replay the uncertain command. Completed OSS writes survive;
local processes, memory and dependencies need not. No never-timeout policy
remains. See ADR-0019, ADR-0025 and `docs/sandbox-lifecycle-deployment.md`.

The Sandbox Binding records intent; whether a Sandbox exists is the
gateway's answer. A binding is Ready (it names a Sandbox), Creating (an intent
committed at a database-clock time) or Cold. A Creating binding past its
180-second intent deadline is Unresolved: the next use asks the gateway for the
Sandboxes labelled with the binding and adopts one or returns it to Cold, so
no create outcome, known or not, blocks a Session. See ADR-0023.
`GET /v1/sessions/{id}` reports the binding as the Session's `sandbox`:
cold, creating or ready as above, or unavailable while the binding records
the last **Sandbox unavailability** of its current state; the Session's
`environment` is the **Environment** it was created with.

**Sandbox unavailability**:
A tool call that did not run because the Session's Sandbox was not ready: it could not be connected, its Workspace mount verified, or it created. It is a tool error whose result carries `details.code` `sandbox_unavailable` and a `details.reason`, which the model may retry; it never ends the **Turn** by itself. A Turn prepares its Sandbox beside the model's first request, and each preparation is visible as `span.sandbox_prepare_start`/`_end`. A Turn in which a tool call met one, and whose Sandbox never became ready again, ends with `session.error` `sandbox_unavailable`, written only at the Turn's end; a failed preparation no tool call waited for shows in its span only. See ADR-0023 and `docs/sandbox-lifecycle-deployment.md`.
_Avoid_: Environment failure, prepare failure, sandbox_prepare_failed

**Environment Spec**:
The recipe the Host computes for one sandbox from the Session's **Environment**, its bound **Workspace** and the **Skill Set** to install, and hands to the **Sandbox Manager**: which image, which env, which Workspace, which Skills. It is a value, not a behaviour — no I/O, no lifecycle. It is the sole contract between the Host (which owns the domain knowledge of what a sandbox needs) and the Manager (which owns the mechanism of building it).
_Avoid_: config, sandbox config, Environment (the resource it is computed from), EnvVars

**Workspace Store**:
The home of a **Workspace**'s persistent files. The Host accesses it through `ArtifactStore`; `OSSArtifactStore` implements the file API and exact-prefix mount-probe readback. The Sandbox mounts the same OSS prefix directly through CSI and restricted Agent Identity credentials. Storage does not hydrate, scan, hash or synchronize a local copy at Turn boundaries. `WorkspaceMetadataStore` separately stores the Workspace record and name.
_Avoid_: sync engine, baseline, checkpoint publisher

**Skill Install**:
Placing one **Skill Set** version into a Sandbox at `/skills/<name>/`. The **Sandbox Binding** records which Sandbox and which Skill Set hash were last installed; when both match the current ones the install is skipped with no OSS or Sandbox call, which is why **Child Sessions** sharing the binding never reinstall an unchanged set. Otherwise the Sandbox downloads the bundles itself through short-lived presigned URLs for the OSS internal endpoint (it holds no OSS credentials), extracts them into a version directory that is owned by root and read-only, and atomically switches the `/skills` symlink to it; the binding is updated only after complete success. A change takes effect at the start of the next **Turn**; Turns sharing the Sandbox may see the new version after the switch, but never a half-installed tree. The install runs beside inference, the first tool call waits for it, and a failure ends the Turn with `skills_install_failed` (a Turn that never used the Sandbox keeps its answer); each install that runs is visible as `span.skills_install_start`/`_end` in the Session's events. Names must be safe single directory components, unique among the Agent's equipped Skills, or the Turn ends with `skills_invalid` before it runs; `/skills` lies outside the Workspace mount and is never written back. See ADR-0022.
_Avoid_: projection, sync, refresh, mount (nothing is copied on every Turn and nothing is mounted)

## Example Dialogue

Developer: "Should this Agent run directly in the API service?"

Domain expert: "No. For the online alpha, make it a Sandboxed Agent so its tools use a verified Sandbox and the Session shares its persistent Workspace across rebuilds."

## Console deletion

Session and Workspace deletion from the sidebar is a `deleted_at` marker only.
It does not terminate execution or delete records, events, queued input or files.
Lists hide deleted Sessions and Sessions belonging to a deleted Workspace.
The console uses `POST /v1/sessions/{id}` with `deleted: true`; the existing
`DELETE /v1/sessions/{id}` remains the separate execution-termination operation.
Deleted Workspace IDs cannot be reused to create new Sessions.

## Console Session navigation

The Agent sidebar discovers its named Workspaces independently of Session pages.
Workspaces are ordered by their latest visible non-Loop, non-delegated Session's
`updatedAt` for that Agent, descending, with descending Workspace ID as a stable
tie-breaker. This includes Session status changes in collapsed Workspaces.
The Workspace list initially loads fifteen rows and Show more appends twenty at a
time with its own cursor. The store groups visible Sessions and sorts Workspaces
before pagination; it does not load every Workspace into the API. Refreshes
revalidate loaded pages, and a failed next-page request retains the existing rows.
Each expanded Workspace initially loads five top-level, non-Loop Sessions;
Sessions are ordered by most recent modification (`updatedAt` descending),
including live Turn status changes, with descending ID as a stable tie-breaker.
This ordering is applied before pagination, so an older Session that was just
modified appears on the first page. Its Show more control appends twenty at a time.
Loose Sessions under chats use the same modification ordering and page sizes,
with a separate cursor and Show more control. Loading one group does not
expand another; collapsed Workspaces do not request their Session histories.
The Agent detail page retains its aggregate non-Loop Session list.
Agent-scoped Workspace discovery also reports whether any visible non-Loop,
non-delegated Session is running or waiting, independently of loaded pages.
Collapsed Workspace rows show a spinner without visible status text; expanded rows retain each
Session's indicator. Workspace summaries refresh every 15 seconds and on observed
Session status changes.

The Workspace file panel has a Workspace-scoped lifetime, independent of the
Session composer and event projection. Same-Workspace Session navigation retains
its file selection, directory state and drafts. File lists use a 30-second shared
query cache; stale cached lists remain visible during background revalidation.
Hidden panels defer reads. Turn completion and file mutations refresh the list;
failed reads retain the last confirmed tree and preview. Explicit refreshes fence
reads begun before the change. File content and signed URLs are not persisted in
the list cache.

## Workspace file API

Workspace files are accessed through `/v1/workspaces/{id}/files`, using the
authenticated Tenant and Workspace metadata. Reading a file returns a short-lived
OSS GET URL and metadata; browsers and programs fetch its bytes directly from
OSS without API credentials. This is the single read entry point for text,
media previews and downloads. A Session is not required. Running Sessions do not lock file
writes; concurrent writes to the same path may overwrite each other. See
ADR-0009 and ADR-0012.

## Session sharing

Large tool results (at least 64 KiB of event JSON), including native Pi results,
are stored as immutable OSS payloads. The event
journal keeps references; Host runtime reads restore the original data. Session
history and SSE expose only metadata for these results. The console loads complete
content only when expanded, without thumbnails. See ADR-0015 for the read contract
and the migration required to evacuate existing inline PG data.

A **Session Share** is a permanent random read capability for exactly one
Session and its entire bound Workspace. Owners create/retrieve the same link
when copying it. Visitors need no login and read current persisted content on
refresh, including files written by other Sessions sharing that Workspace.
They receive no access to those other Sessions, Agent configuration, or execution
controls. Session or Workspace soft deletion invalidates each subsequent API read;
already-issued OSS links remain usable until expiry (ADR-0012).
termination alone does not. History is shared verbatim, not automatically
redacted. See ADR-0011 and the `SessionShareAuth` OpenAPI security scheme.

## API and Runner roles

The **API** owns authenticated HTTP ingress and SSE delivery. The **Runner** owns
SessionRouter execution, PG pending-input discovery, Loop scheduling, delegation
coordination and Sandbox cleanup. Both use PostgreSQL as the only durable history
and pending-input authority; Redis carries transient Deltas and lightweight
notifications. Open SSE connections catch up committed PG events during Redis
outages. API accepts Interrupt and termination without holding execution objects.
Termination writes a retryable cleanup outbox and a durable lifecycle Event.
Unknown Sandbox execution suppresses idle conversion for its generation; native
finite deadlines still apply. Explicit cleanup preserves legitimate shared users
and retries confirmed deletion through the existing outbox. See ADR-0019.
See ADR-0018 and `docs/api-runner-operations.md`.

**Runner Capacity**:
The number of **Turns** one Runner executes at once, at most N (`RUNNER_CAPACITY`, default 50). Only executing Turns count: a Turn whose in-flight tool calls are all synchronous delegation waits gives its place back until its wait ends, and then continues even above N. A Runner claims a top-level Session's input only below N; a **Child Session**'s input is always claimed, because its waiting parent depends on it, and counts. A full Runner ignores wakes for top-level input and claims the next as soon as a place frees. KEDA sizes the Runner fleet to about 40 executing or ready Sessions per Runner, and a Runner removed by a scale-down hands its Turns over. See ADR-0026.
_Avoid_: concurrency limit, slots, quota (the parent's limit on unfinished Delegation Executions is a different thing)

## User-owned model providers

A **Model Provider** is a Tenant-owned connection to a model service, configured
with a Pi protocol, public HTTP or HTTPS endpoint, encrypted API key and selected models.
The Models page fetches models from the configured endpoint using the Tenant's
credentials through Pi's dynamic provider discovery and vendor SDKs. It never
substitutes a built-in catalog for that endpoint's list. Each selected model
must also complete an actual Pi inference request before saving. Each Agent stores only a provider/model reference. Runner loads that
Tenant's selected provider into a fresh Pi ModelRuntime for each Turn; credentials
never enter Agent configuration, Workspace or Sandbox. The managed Host catalog
continues to supply built-in models. See `docs/pi-models.md` for the protocol,
test-proof, storage and deployment contracts.

A **Capability Reference** is a Pi built-in provider/model identity, constrained
to the Tenant model's selected protocol. It supplies current Pi reasoning metadata
and compatibility options without replacing the Tenant's upstream model ID, URL
or credentials. A manual reference takes precedence; otherwise sourced upstream
non-support disables thinking, an unambiguous exact catalog match supplies its
capabilities, and unknown models use Pi's five basic levels. Aliases only suggest
references until confirmed. Agent and Session preferences are retained when
capabilities change. Capability reads require neither a Session nor decryption
or inference. Behavior unsupported by Pi's native public mechanisms remains
unsupported by the platform. In particular, #228's provider-controlled mode is
not offered; no payload-editing workaround is planned. This accepted limitation
does not gate the new defaults or legacy provenance migration; see
`docs/verification/model-thinking-upgrade.md`.

An explicit model **Thinking Profile** can define a protocol-compatible set of
Pi-native controls. `anthropic-adaptive` is available for Anthropic Messages and
offers low, medium, high, xhigh and max, with max as automatic default. It takes
precedence for reasoning capability and effort mapping while preserving upstream
identity, credentials and other reference metadata. Pi's public metadata and
serialization implement the profile; there is no provider payload rewrite.
Changing or clearing it requires the existing connection test before saving.

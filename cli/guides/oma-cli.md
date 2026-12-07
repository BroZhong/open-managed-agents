# oma-cli

Version 0.1.2. This guide is distributed with the CLI. The npm package name is `@welltop/oma-cli`. Requires Node.js >=22.

## Connect and discover

Set OMA_BASE_URL and OMA_API_KEY or pass --base-url and --api-key; flags win.
There is no default production URL. A deployment prefix is retained, for example
`https://oma.example.test/api`. Host requests use x-api-key. Signed Workspace
requests have no Host credentials. Do not put real keys in shared scripts.

## Configuration and troubleshooting

The CLI requires Node.js 22 or newer. Install or upgrade it from
[https://nodejs.org/](https://nodejs.org/), then verify with `node --version`.

Set the OMA API root and key in the shell before running network commands:

```sh
export OMA_BASE_URL=https://agentry.welltop.tech/api
export OMA_API_KEY=oma_...
oma-cli doctor
```

Create an API key in the OMA Console's **API Keys** page with **Create Key**.
Copy the value when it is shown because it is only displayed once. The key must
belong to the same Tenant as the Agent you want to access. You can use
`--base-url` and `--api-key` instead of environment variables; command-line
flags take precedence.

If you are only checking local setup, run `oma-cli doctor --offline`. For a
machine-readable diagnostic that includes every message and repair hint, run
`oma-cli doctor --format json`.

`oma-cli --help`, `--version`, `version`, `schema`, `schema session send`,
`guide list`, and `guide read --name oma-cli --raw` work offline.
`doctor --offline` checks local configuration; `doctor` additionally reads health,
authenticated Agents and OpenAPI, without creating resources or running a model.
OpenAPI cannot attest the atomic queue-drain implementation: verify PR #179.

## Agent and Session workflow

```sh
oma-cli agent list
oma-cli agent get --agent-id agent-example
oma-cli workspace create --workspace-id workspace-example --name "Example"
oma-cli workspace file upload --workspace-id workspace-example --path input.txt --file ./input.txt
oma-cli session create --agent-id agent-example --workspace-id workspace-example
oma-cli session send --session-id session-example --prompt "Read input.txt and write output.txt"
oma-cli session wait --session-id session-example
oma-cli session events list --session-id session-example --all
oma-cli session events read --session-id session-example --seq 1
oma-cli workspace file list --workspace-id workspace-example
oma-cli workspace file download --workspace-id workspace-example --path output.txt --output ./output.txt
```

Use the IDs returned by create, not the placeholder IDs above. Agent create
requires name/runtime/model/system. Runtime is pi-agent or mock; model names
are deployment-specific. Agent updates only send supplied
fields. Agent fork copies configuration, Agent Files and private Skill trees,
without Sessions, Loops or Workspaces. Existing Sessions have saved snapshots.
No arbitrary MCP, Sandbox or tools configuration can be written through CLI.

Agent Files use IDENTITY/SOUL/USER/MEMORY (without .md). They are shared by the
Agent’s Sessions. `agent file write` fully replaces text; it does not append.

Send accepts one prompt, prompt-file (including stdin `-`), or events body.
Default send reports acceptance, not execution success. `session pending` is
only a 20-item unclaimed preview; count is not queue depth and empty is not idle.
Interrupt requests stopping the current Turn; queued inputs and output remain.
Session delete uses POST deleted:true to hide it; it does not terminate execution.
Workspace delete hides it and its associated Sessions; neither soft-delete frees
file storage or offers a recovery API. Agent delete has no cascade guarantee.

## Subagent roles

An Agent can name up to 32 subagent roles its main Session may delegate to.
`agent create` and `agent update` take the complete list as `--body` (JSON,
@file or stdin), never one role at a time:

```sh
oma-cli agent update --agent-id agent-example --body '{"subagents":[
  {"name":"reviewer","description":"Reviews the diff and lists defects","thinking":"low"},
  {"name":"narrator","description":"Writes episode narration","model":"example-model",
   "system":"Write narration only."}
]}'
oma-cli agent update --agent-id agent-example --body '{"subagents":[]}'
```

Each role has `name`, required `description` and optional `model`, `thinking`,
`system`. `name` must match `^[a-z][a-z0-9_-]{0,63}$`, be unique in the Agent
and may not be `general-purpose`. `description` is required, non-blank after
trimming, at most 300 characters, and all descriptions together are at most
8,000 characters. `model` is a model name of at most 500 characters; `thinking`
is `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. `system` holds
that role's own instructions, at most 50,000 characters, and is stored as
absent when blank. An omitted or `null` `model` inherits the calling Turn's
model; an omitted or `null` `thinking` sets no role override; unset optional
fields come back absent, never `null`.

Unknown role keys and every limit above fail with exit 2 before any request.
Sending `subagents: []` clears all roles; omitting the field keeps the stored
ones. The list is replaced, not merged: `agent get`, edit the list, send it.
`agent get` and `agent list` show the roles as stored; the main Session learns
only their names and descriptions.

`agent update` also accepts `--expected-updated-at` (or `--body
expectedUpdatedAt`), an ISO 8601 timestamp such as the `updatedAt` from `agent
get`. The Host then applies the update only if the Agent still has that
timestamp; otherwise nothing changes and it answers 409 with code
`agent_conflict`: exit 5, `error.subtype` `agent_conflict`, the API message
intact. Read the Agent again and retry against its current `updatedAt`.
Omitting the field keeps the previous unconditional behaviour.

## Observe and wait

```sh
oma-cli session send --session-id session-example --prompt-file ./prompt.txt --wait --stream
oma-cli session wait --session-id session-example --wait-timeout 10m
oma-cli session events follow --session-id session-example --after-seq 0 --duration 5m
```

Follow prints every persistent Complete Event as NDJSON kind:event/type/seq/data.
Frame-local durable IDs exclude Deltas; replay/live overlaps are deduplicated.
Follow survives idle and terminated states; it has no final result. Resume using
the last seq with --after-seq. Event read lazily expands server payload references.

Wait requires a Host containing PR #179’s atomic queue acknowledgement/idle
contract. A turn_completed or an empty pending preview alone is not completion.
It drains history around idle observations and includes newly accepted input.
Normal output contains every text block of the last ended Turn, without falling
back to older successful Turns. Stream replays the most recent input onward and
adds exactly one kind:result at completion; send prepares its cursor before POST.
Future child results that have not arrived are outside the accepted-input boundary.
Wait success certifies queue drain, not business success or correct artifacts.

Wait timeout defaults to 2h; 0 is unlimited. It starts after send acceptance and
is distinct from the per-request --timeout (30s). Timeout or SIGINT ends only the
local observer. After an accepted send fails while waiting, use independent wait
or read history; do not resend. Terminated Sessions return conflict, not success.

## Files and Skills

Workspace read/write are full UTF-8 text operations; upload/download preserve
arbitrary bytes. --raw preserves content without adding a newline. URL returns
a temporary signed descriptor only; --download on url controls attachment headers.
Workspace URLs default to 600 seconds, accepting 60–900. MIME is descriptive.

Paths are relative and reject absolute paths, backslashes, empty/dot/parent
segments and controls. Recursive Workspace transfers require --recursive;
--path . means root. Contents retain relative hierarchy without nesting the source
folder. Hidden/empty files are included; empty directories and metadata are not.
Directory prefixes match boundaries. Local symbolic links are rejected.

Transfers preflight all paths and conflicts. --overwrite only permits replacing
ordinary files and does not bypass path safety. Remote conflict preflight cannot
prevent concurrent changes. Downloads use temporary files and commit complete
bytes. Failures retain successful items; there is no batch rollback or resume.

```sh
oma-cli skill upload --directory ./example-skill
oma-cli agent skill equip --agent-id agent-example --skill-id library-example
oma-cli agent skill list --agent-id agent-example
oma-cli skill file read --skill-id fork-example --path SKILL.md --raw
oma-cli skill file write --skill-id fork-example --path notes.txt --content "Private notes"
oma-cli skill download --skill-id fork-example --output ./exported-skill
```

Equip creates an independent fork ID. Re-equipping the same Library without
overwrite preserves private edits; overwrite replaces the entire fork tree.
Library changes/deletion do not propagate. Unequip uses the fork ID and deletes
its private tree and Agent reference; Library remains. skill delete only accepts
Library IDs. Both real deletions require --yes, and neither has recovery.

Skill upload detects a root SKILL.md or direct child directories containing one,
rejecting mixed trees and duplicate names. Each Skill uploads separately after
whole-batch validation and paginated name preflight. Single-line frontmatter
matches the Host parser; YAML multiline descriptions are not fully interpreted.
Names fall back to the real directory basename. Overwrite retains the selected
Skill ID and replaces its full tree. Upload never automatically equips.

Skill file read/write are full UTF-8 text operations; read refuses binary files
(fonts, images, invalid UTF-8). Skill upload and download preserve arbitrary
bytes. Root SKILL.md can be written, updating metadata through the Host parser;
it cannot be renamed or deleted by CLI. Nested SKILL.md is ordinary text. Rename
checks source existence; same-path is a no-op. Every Skill write, rename or
delete publishes one new version of the whole Skill, so a failure changes
nothing; a concurrent edit returns a version conflict to retry. Skill file delete is idempotent for absent
files in an existing Skill. Skill export is not an atomic snapshot and
preserves unrelated local files.

## Environments

An Environment is what a Sandbox runs: a Base Image (`oma-base`, or `oma-media`
with FFmpeg and CJK fonts), an init script and variables, built once into an
image. Built-in Environments (ownerType platform, such as
`env_video_production`) are listed first, are read-only and can be copied.

```sh
oma-cli environment list
oma-cli environment create --name data --base-image oma-base --init-script @init.sh \
  --env PIP_NO_CACHE_DIR=1 --env-file ./vars.env --secret-file ./secrets.env
oma-cli environment create --from env_video_production --name video
oma-cli environment get --environment-id env-example
oma-cli environment update --environment-id env-example --env FOO=bar --unset OLD
oma-cli environment update --environment-id env-example --init-script @init.sh
oma-cli environment logs --environment-id env-example --follow --raw
oma-cli environment rebuild --environment-id env-example
oma-cli environment delete --environment-id env-example --yes
oma-cli agent update --agent-id agent-example --environment env-example
oma-cli session create --agent-id agent-example --environment env_video_production
```

An Agent runs its new Sessions in its Environment: `--environment` binds one,
and a new Agent that names none runs in the built-in `env_video_production`.
An Agent's Sandbox image and variables are its Environment's; there is no
Agent-level image or variable. Only an Environment that serves an image
(whatever a rebuild in progress or a failed one) can be bound or passed to
`session create --environment`, which overrides the Agent's for that Session
(exit 5, `environment_not_ready`, when it never built successfully). A
Session keeps the Environment it was created with for its lifetime, as its
Child Sessions do; `session get` and `session list` show it as
`environment: {id, name}`. After a rebuild, new Sandboxes run the new image
while running ones keep theirs. An Environment an Agent is bound to cannot be
deleted (exit 5, `environment_in_use`); a deleted one keeps serving the
Sessions created in it.

A new Environment, or one whose init script or Base Image changed, is pending
until its build; changing variables, name or description never builds and
applies to the next command. `--init-script` takes text, `@file` or `-`.
`--env NAME=VALUE` and `--secret NAME=VALUE` repeat; `--env-file` and
`--secret-file` read dotenv lines (`NAME=VALUE`, optional `export`, `#`
comments, one pair of outer quotes removed, no expansion). Values must not be
empty; all values together are at most 32 KiB, the script at most 256 KiB.
Secrets are stored encrypted and never shown again: output lists their names
with a secretRef only, and dry-run plans redact them. Prefer `--secret-file`
over `--secret` to keep values out of shell history. Update merges the flags
into the current variables (stored secrets are kept); `--body env` replaces
the whole list instead. `--from` copies any visible Environment, including its
secrets and the platform secrets of a built-in, which no other way provides.
The platform reserves names it injects or a command's shell needs (HOME, PATH,
USER, SHELL, PWD, the Workspace variables, OMA_*, E2B_*, ENVD_*, BASH_*) and
provides PIP_INDEX_URL and NPM_CONFIG_REGISTRY defaults, which you may override.

The image builder builds each pending Environment (status building), checks
the image in a Sandbox and only then makes it ready; a failed build leaves
status failed and keeps the previous image serving. `environment logs` reads
the latest build's log (`--build-id` another): `data.build` has its status and
`errorMessage`, `text` the log from `offset`, `nextOffset` where to continue.
`--follow` polls every 2 s until the build has ended, streaming NDJSON
`{"kind":"log",…,"text"}` lines and a final `{"kind":"result","data":{"build"}}`,
or only the text with `--raw`; a script failure's line is in the log and in
`errorMessage`. A build keeps its last 1 MiB of log (`truncated` when earlier
output was dropped). `environment rebuild` builds the current definition again
(built-ins are rebuilt by the platform), superseding an unfinished build, as a
new init script or Base Image does. A build times out after 60 minutes; a
script failure is final, an infrastructure failure is retried twice.

The init script runs once per build as root in /home/user with bash -euo
pipefail; it can use apt-get, pip and npm (pointed at Aliyun mirrors) and sees
the plain variables, not the secrets. Sandbox commands run as `bash -l -c`, so
a variable every command should inherit from the image belongs in
`/etc/profile.d/*.sh` as `export FOO="${FOO:-value}"`, which keeps an
Environment variable of the same name in charge.

## Inputs, output and errors

Flags can precede or follow command paths. IDs must be explicit. Missing input
fails immediately; no prompts or implicit current resource. --body accepts JSON,
@UTF-8-file or stdin -. Same-field body/flag duplicates are errors. One stdin
consumer only. Command schema lists allowed body fields and flag applicability.

Default output is table on TTY and JSON otherwise. Explicit formats: json, table,
csv, ndjson. JSON uses {ok,command,data,meta}; list metadata is outside data.
--field uses dot paths and numeric indices relative to data, per array row, skipping
missing paths; objects remain compact JSON. It conflicts with explicit --format.
--raw conflicts with format/field. Errors and verbose diagnostics go to stderr.
No automatic write retries. An HTTP failure can leave an unknown remote result.

Every write, including local downloads, supports --dry-run: validate and read-only
preflight, then a JSON HTTP/effects plan, with no remote or local target writes.
Sensitive body content is redacted. Dry-run needs no --yes; --yes never means
--overwrite. Read-only commands reject dry-run. Multi-item transfers return item
statuses succeeded/failed/unknown plus counts, even for a single item. Partial
failure yields ok:false on stdout, partial_failure on stderr, and exit 1.

Exit codes: 0 success; 1 network/internal/partial failure; 2 validation;
3 not found; 4 authentication/permission; 5 conflict; 10 successful dry-run;
124 timeout; 130 SIGINT. Structured error fields are type/subtype/message/param
(when relevant)/hint/retryable. Follow the hint and inspect remote state before
retrying a write; do not infer that a timeout proves it was not accepted.

### Retry-safe Session creation

Pass `--idempotency-key` to send the `Idempotency-Key` header:

```sh
oma-cli session create --agent-id agent-example --idempotency-key job-123
```

After a timeout or lost response, repeat that command with the same key and
creation parameters. The Host returns the original Session's current state,
including its original Workspace, with HTTP 201. Keys are scoped to the Tenant,
have no automatic expiry, and remain reserved after termination or soft deletion.
Without a key, every successful request creates a new Session. The CLI does not
automatically retry writes or generate keys.

The Host compares `agent`, `workspace_id`, `workspace_name` and `environmentId`
after normalizing API aliases. An omitted Environment stays omitted for this
comparison, even if the Agent's default later changes. A reused key with changed
parameters returns HTTP 409; the CLI exits with code 5 and reports
`error.subtype: "idempotency_key_conflict"` and `error.sessionId` for the existing
Session. Use a new key to intentionally create another Session. Failed creation
does not consume the key. Keys must contain 1–128 visible ASCII characters,
without spaces. `--dry-run` displays the header without submitting a request.

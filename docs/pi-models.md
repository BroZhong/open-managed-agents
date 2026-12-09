# Pi model selection

Pi Agents can select these model ids in the console or the Agent API:

| Model | Agent `model` | Default Pi thinking | Provider effort |
| --- | --- | --- | --- |
| K3 (Kimi official) | `kimi-coding-plan/k3` | `xhigh` | `max` |
| GLM-5.3 (BigModel) | `bigmodel/glm-5.3` | `xhigh` | `max` |
| DeepSeek V4.1 Flash | `deepseek/deepseek-flash` | `xhigh` | `max` |
| Gemini 4 Neon | `google/gemini-4-neon` | `high` | Pi dynamic thinking budget |
| GPT-6 Astra | `openai-codex/gpt-6-astra` | `max` | `max` |
| GPT-6.1 Sol | `openai-codex/gpt-6.1-sol` | `max` | `max` |
| GPT-5.6 Sol | `openai-codex/gpt-5.6-sol` | `max` | `max` |

New Agents default to GPT-5.6 Sol, matching the local Pi model selection.
Editing an existing Agent preserves its model until another model is selected.
GPT-6.1 Sol metadata comes from the local Codex model catalog fetched on
2026-11-05: text/image input and a default 500,000-token context. Its supported
efforts include low, medium, high, xhigh, max and ultra; Pi 0.83.0 exposes only
the first five. Unsupported off/minimal preferences resolve to low. Its output
limit is explicitly 128,000 tokens, matching the
[official model documentation](https://developers.openai.com/api/docs/models/gpt-6.1-sol)
checked on 2026-11-05. That documentation lists a 1,050,000-token API context;
the managed Codex route retains its 500,000-token default. Pricing remains
omitted, and Pi's zero cost estimate does not mean free inference.
This registration does not establish that the deployed OAuth account can call
the model; verify an actual Turn after installing the catalog in the Host.
Agent configuration exposes **思考强度** as a horizontal slider using the same
model capability query as Session controls, including before the Agent has
been saved. The API field
`thinking` accepts `off | minimal | low | medium | high | xhigh | max`.
Omission on creation or `null` selects the highest supported level; omission
on update preserves the preference. Existing Agents keep their default.
Pi's `clampThinkingLevel` adapts an Agent preference to the selected model:
it keeps supported levels, otherwise selects the next supported higher level,
falling back downward if necessary. Non-reasoning models resolve to `off`.
Provider payload conversion remains entirely in Pi; model metadata must accurately
describe the upstream capabilities. A custom endpoint is not guaranteed to
honor thinking controls just because it supports a compatible protocol.

Session composers expose the same thinking preference in a model-labelled
popover with a stepped slider. `POST /v1/sessions/{id}` with `thinking` stores
an override for that Session; `null` restores Agent inheritance. It applies
when the next Turn starts, including already queued input, and survives reloads.
It does not alter a running Turn, another Session, or the Agent. Normal Sessions
follow the live Agent; Loop Sessions retain their Agent snapshot. Apply
`deploy/migrations/0019_session_thinking.sql` before deploying API/Runner.
The console fetches `GET /v1/sessions/{id}/thinking-options` on entry and when
the selected model changes, caching each Session/model result for one minute.
Agent forms use `GET /v1/model-thinking-options?model=<provider/model>` without
creating a Session. Saving provider configuration invalidates both capability
caches. Neither query decrypts the Tenant key, tests inference or creates a Turn.
The backend uses Pi's supported levels and clamp rules, and collapses aliases
that map to the same provider effort. Thus Astra has five distinct stops;
GLM/Kimi/DeepSeek have three under the managed definitions. Models that support
a real off level retain it; non-reasoning models have a disabled, off-only slider.
Persisted legacy preferences and inherited Agent levels resolve through the same
Pi mapping. Failed reads offer retry instead of fabricated fallback levels.

In a split deployment, API reads managed capabilities from the internal Runner
service using `OMA_RUNNER_URL` (production: `http://oma-runner:3001`). Runner's
read-only `/model-thinking-options` endpoint accepts managed model references
only and returns a closed projection of capabilities, never endpoints, keys,
Agent/Session data or provider configuration. It loads the same local Pi catalog
as execution, with network model refresh disabled. It makes no inference request.
Tenant-owned models are resolved on demand from isolated tenant metadata in API,
without decrypting keys or loading the Host catalog. Deploy the updated Runner
and API connection setting before exposing the new Web picker.

Child executions inherit the Agent preference unless an explicit execution
override is provided. Such overrides retain strict supported-level validation.
A resumed Turn retains its recorded effective level. Agent forks copy the setting.
Apply `deploy/migrations/0017_agent_thinking_level.sql` before releasing the
API/Runner changes. No credentials or Sandbox rebuild are required for this setting.

The Host uses Pi SDK 0.83.0, matching the local Pi installation. Earlier 0.80.3
releases cannot express the `max` thinking level. Each Turn creates one Pi
`ModelRuntime` that both resolves the model and authenticates its requests.
Custom providers and model overrides are loaded from the Host Pi agent
directory (`PI_CODING_AGENT_DIR`, otherwise `~/.pi/agent`). Unknown model ids
produce a Session error rather than silently running a different model.

`deploy/pi-models.json` contains the managed model definitions. Provider keys
are environment-variable references; actual values belong in the Host Secret.
Install it as the Host's Pi `models.json`. Turn startup uses the configured
and cached catalogs without initiating a network catalog refresh.

- K3 uses `KIMI_CODING_API_KEY` or the `kimi-coding-plan` credential in Pi's
  `auth.json`, against `https://api.kimi.com/coding/v1`.
- GLM-5.3 uses the Coding Plan key in `BIGMODEL_API_KEY` against
  `https://open.bigmodel.cn/api/coding/paas/v4`. It supports text input, a 1M-token
  context, and 128K output. Thinking stays enabled and tool history retains
  reasoning content (`thinkingFormat: zai`).
- DeepSeek V4.1 Flash uses `DEEPSEEK_API_KEY` against
  `https://api.deepseek.com`, with model ID `deepseek-flash`. It supports text
  and image input, a 1M-token context, and 384K output. Tool history retains
  reasoning content (`thinkingFormat: deepseek`).
- Astra and Sol use the `openai-codex` OAuth credential in Pi's `auth.json`,
  against `https://chatgpt.com/backend-api`.
- Gemini 4 Neon uses Google's native `google-generative-ai` API at
  `https://generativelanguage.googleapis.com/v1beta`. Its checked-in credential
  reference is `${GEMINI_API_KEY}` (including the interpolation syntax), resolved
  in the Host environment. The configured limits are 1,048,576 context tokens and
  65,536 output tokens, with text/image input. Pi 0.83.0 uses its dynamic thinking
  budget fallback for this model; the listed thinking levels do not establish
  distinct upstream effort settings. Pricing is omitted, not free inference.

The official picker is the static `PI_MODELS` list in
`web/src/lib/agent-runtime.ts`. Adding a managed model requires both the Host
catalog update and a Web release. Verify a real Turn through the deployed Runner
before treating the new choice as available; a capability lookup only confirms
that its model definition loaded.

Managed-model requests use the Runner's environment proxy (`OMA_PROXY_URL`, else
`HTTP(S)_PROXY`) with `NO_PROXY`. Importing the Pi SDK replaces Node's proxy
dispatcher, so the Runner reinstalls it after the import. Production lists the
managed hosts reachable from the VPC in `NO_PROXY`; Google is not listed and goes
through sing-box. Add a new managed host to `NO_PROXY` only if it is directly
reachable.

The Host needs these model credentials; the tool Sandbox does not need them.
Keep actual credentials out of images and version control. Existing Host Pi
volumes must receive the model definitions as well as updated SDK code.

## Production configuration

Production mounts `oma-infra/oma-pi-gateway` at `/opt/pi-agent-seed`, including
`models.json` and `auth.json`. Merge catalog changes into that Secret while
preserving unrelated providers and credentials. Managed API keys are stored
in the Secret's model definitions; the checked-in environment references are
for other deployment environments. These credentials are Host-only.

K3 now uses Kimi's official endpoint directly. Replace the old Ark definition
under `kimi-coding-plan` rather than creating another selection; existing
Agents using `kimi-coding-plan/k3` retain their selection. The upstream model ID
is `k3`, not Ark's `kimi-k3`. Secret subPath mounts require a Host rollout to
load changed configuration.

The console creates Agents in an Environment (`video-production` unless
another is chosen). Every Sandbox is claimed from the Runner's Warm Pool
(`SANDBOX_TEMPLATE`, production `auto-story-v2`) with the image of its
Session's Environment, whose variables reach every command (ADR-0024).

## Model metadata (verified 2026-09-15)

GLM-5.3 is BigModel's flagship. DeepSeek's current recommended model is
V4.1 Flash, whose official release reports stronger performance than V4 Pro.
Kimi K3's available context was confirmed as 1,048,576 tokens through the
provided account's model catalog; its output limit remains a conservative
32,768 tokens. Pi supports text/image inputs here, so video is not advertised.

BigModel uses the Coding Plan subscription route. Its token-cost estimate is
omitted (Pi falls back to zero, which does not mean unlimited quota). The same
key had no pay-as-you-go balance, so the general API endpoint was not used.
DeepSeek's static USD estimate uses peak rates; actual off-peak charges are
half of these. Kimi's zero token-cost metadata represents its
subscription route, not unlimited quota.

Official sources: [GLM-5.3](https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3),
[BigModel Coding Plan](https://docs.bigmodel.cn/cn/coding-plan/latest-model),
[BigModel Pi integration](https://docs.bigmodel.cn/cn/coding-plan/tool/others),
[Kimi Code models](https://www.kimi.com/code/docs/kimi-code/models.html),
[DeepSeek pricing and limits](https://api-docs.deepseek.com/quick_start/pricing/),
[DeepSeek V4.1 Flash release](https://api-docs.deepseek.com/news/news260910/).

## User-owned providers

The console's **Models** page configures Tenant-owned providers. Choose OpenAI
Chat Completions (`openai-completions`), OpenAI Responses (`openai-responses`),
Anthropic Messages (`anthropic-messages`), or Google Gemini (`google-generative-ai`),
enter a public HTTP or HTTPS Base URL and API key, then click **Fetch models**.
A Gemini Base URL must include the API version path, for example
`https://generativelanguage.googleapis.com/v1beta`; the key is sent as
`x-goog-api-key`. The searchable list contains only models
returned by that endpoint using those credentials. Select up to ten models.
Changing the endpoint, protocol or API key clears fetched results and selections;
refreshing the list drops selected IDs no longer returned. Fetch failures and
empty lists are shown explicitly, without a built-in catalog fallback. For
services without a model-list API, manual IDs remain an explicit fallback.
New manual model entries default to 1,000,000 context tokens and 128,000 output
tokens. Discovery uses the same defaults for missing limits, preserves valid
endpoint-provided values, and caps output at the selected context limit. These
defaults do not establish the upstream service's actual limits and do not rewrite
saved providers. Review context/output limits and image capabilities. **Supports reasoning** is
no longer a required checkbox. Missing reasoning metadata defaults to Pi's
five basic levels (`off`, `minimal`, `low`, `medium`, `high`); automatic means
`high`. An explicit, sourced upstream `false` disables thinking controls unless
the user chooses an applicable manual capability reference.
These fallback values are request preferences, not confirmed model capabilities.
Without a catalog reference, Agent/Session controls mark the levels unconfirmed,
describe automatic selection as the default, and label `off` as
“请求关闭（未确认）”. An upstream `reasoning: true` declaration alone also cannot
confirm specific levels. No real-service test of low/high establishes off support.

The advanced thinking settings can select or clear a **capability reference**
from the platform's built-in Pi catalog for the chosen protocol. It only controls
capability metadata and Pi compatibility options; the actual upstream model ID,
URL and key remain the Tenant's. The endpoint's own model list remains the only
discovery list. Reference candidates are not additional models to select.
New capability references do not import catalog pricing into the Tenant's usage
estimate. Unknown pricing remains zero/unknown, not a claim that inference is free;
existing legacy `catalogProvider` pricing behavior is retained independently.

For an Anthropic-compatible Opus endpoint with Adaptive effort support, select
**高级思考设置 → 思考档位方案 → Anthropic Adaptive · 五档**. This explicit model
configuration stores `thinkingProfile: "anthropic-adaptive"`. The Agent and Session
pickers then offer exactly `low | medium | high | xhigh | max`, with automatic
default `max`. It is a manual compatibility declaration, never inferred from an
Opus-like name. The required connection test uses `max` before saving.

The profile supplies Pi's public `compat.forceAdaptiveThinking: true` and
`thinkingLevelMap` metadata: off/minimal are unsupported; the five offered levels
map to the same effort strings. Pi alone creates `thinking.type: "adaptive"` and
`output_config.effort`. There is no SDK modification, payload rewrite or fixed
token budget. The upstream ID, endpoint and credentials are preserved. An older
saved off/minimal preference remains stored and Pi resolves it upward to low.
The profile overrides thinking capabilities from discovery or a selected reference;
the reference can still supply other protocol compatibility metadata. Clearing the
profile restores reference/automatic resolution. Other protocols reject it.

API clients include the profile on the selected Provider model when testing and
saving the complete configuration. After saving, request the maximum on a Session:

```http
POST /api/v1/sessions/{sessionId}
Content-Type: application/json

{"thinking":"max"}
```

Then submit messages to `/api/v1/sessions/{sessionId}/events`. The preference is
persistent and affects future Turns. `null` inherits the Agent; an Agent with no
preference uses this profile's highest level, max. A successful connection test
establishes acceptance of the native request, not independent proof of the upstream
model's internal reasoning allocation.

Capability precedence is: applicable manual reference; sourced upstream explicit
non-support; an unambiguous exact catalog match; otherwise the basic unknown-model
rules. Exact catalog non-support remains disabled. Ambiguous IDs and aliases do
not select a reference automatically; suggested references need an explicit click.
Clearing a manual reference restores automatic identification. Reference identity
is persisted, while capabilities follow the installed Pi version. Missing or
cross-protocol references fail explicitly rather than choosing a replacement.
Agent and Session preferences remain saved and are interpreted against the current
capabilities on future Turns.

Model metadata records `capabilityVersion: 1` and `reasoningSource` (`upstream`,
`default`, or source-unknown `legacy`). `capabilityReference` contains `provider`
and `modelId`; legacy `catalogProvider` references retain their identity. A bare
old `reasoning: false` is not proof of upstream non-support or user intent.
On upgrade, unknown legacy models can therefore begin sending reasoning controls,
including records that were previously disabled manually.

For `openai-responses`, the adapter sets the public Pi compatibility flag
`supportsStrictMode: true` so the SDK explicitly emits `strict: false` for ordinary
function tools. This enables the field, not strict validation. Omitting `strict`
allows Responses to normalize optional parameters into required ones. The policy
covers custom providers and configured models, including native, delegation and
extension tools; it preserves their original parameter schemas. Other protocols,
including the separate `openai-codex-responses` serializer, retain Pi's behavior.

**Native SDK boundary:** #228's “由接入服务决定” mode is unsupported.
Pi 0.83.0 cannot omit all Responses thinking controls while retaining collection
of newly produced encrypted reasoning history. The API rejects
`thinkingMode: "provider"`; the UI does not offer the switch. The user accepted
this limitation: behavior Pi cannot support natively need not be implemented by
the platform. No `onPayload` workaround is planned, and this mode is no longer a
release prerequisite for the new BYOK defaults or legacy migration. A gateway
that rejects native thinking controls reports an explicit failure. See
[controlled boundary evidence](verification/byok-provider-thinking-boundary.md)
and [upgrade runbook](verification/model-thinking-upgrade.md).

**Test selected models** makes one small inference request for every selected
model using Pi. It may incur provider charges. A test proves that these inference
requests work, not that every tool, image or reasoning feature is supported.
The probe uses the model's current default (highest supported) thinking level.
Pi may expand the requested token ceiling to accommodate an Anthropic thinking
budget. Gemini counts thinking inside its output limit, so Gemini probes use the
model's own output ceiling instead of the small fixed cap. It remains one explicit
request per selected model, not a per-level sweep.
Only a successful test permits saving; changing any configuration or waiting
more than fifteen minutes requires another test. Saved keys are never returned
to the browser; a blank key during an edit retains the stored key.

Both probes and Agent Turns use Pi 0.83.0's public `createProvider`, native
protocol API implementations, credential handling, and `completeSimple`/stream
methods. The Host injects only transport restrictions and Tenant-scoped state;
there is no application implementation of protocol payloads or stream parsing.
Only the selected provider is registered into the Turn-local `ModelRuntime`.
An Agent's model reference is `custom-<uuid>/<upstream-model-id>`; the upstream
ID can contain slashes. Deleted providers or models fail explicitly on the next
Turn. Built-in selections continue to use the Host's Pi configuration.

Discovery uses Pi's `createProvider({ fetchModels })` and `Models.refresh()`.
The callback delegates model listing, authentication headers and pagination to
the official OpenAI/Anthropic/Google GenAI SDKs already used by this Pi version.
OpenAI protocols and Gemini call `<Base URL>/models`; Anthropic calls
`<Base URL>/v1/models`. Gemini results keep only models whose
`supportedGenerationMethods` include `generateContent`, with the `models/` prefix
removed; Gemini does not report image input, so enable it per model when needed.
Discovery does not run inference or prove a returned model can complete a Turn;
the separate Pi inference test remains required. Each discovery has a 30-second
deadline, bounded response size and model/page counts, and an isolated in-memory
Pi catalog. No endpoint list is substituted from Pi's bundled catalog.

Protocols requiring OAuth, cloud identities, deployment-specific credentials or
a custom transport are not offered by this API-key form. The OpenAI and Anthropic
protocols support Pi's injectable fetch, which lets Host enforce public-address DNS
resolution at socket connection time and reject redirects. Upstream error
status and messages (bounded to 2,000 characters) are shown to the Tenant as
returned by its own endpoint. Pi 0.83's Gemini adapter rejects an injected fetch
and `@google/genai` 1.52 calls the global `fetch`, so the Adapter routes only
requests started inside a custom Gemini call to the same Host transport with an
`AsyncLocalStorage` scope (`scoped-global-fetch.ts`); every other global `fetch`
caller is unaffected. Pi 1.6+ forwards `options.fetch` to `@google/genai`, so the
scope can be removed after a Pi upgrade. Custom-provider discovery, connection tests and
inference share a dedicated HTTP/HTTPS dispatcher. When `OMA_PROVIDER_PROXY_URL`
is absent, it inherits the first non-empty Host setting in this order:
`OMA_PROXY_URL`, `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy`.
Set `OMA_PROVIDER_PROXY_URL` to a proxy URL to override that route, or explicitly
to an empty string to use direct connections. With no proxy address configured
anywhere, local development remains direct. A proxy failure never falls back to
direct. This explicit Provider route does not use `NO_PROXY`; use the dedicated
empty setting for direct Provider traffic. API and Runner must receive the same
proxy configuration so connection tests and inference follow the same route.

Proxy connections use CONNECT for both HTTP and HTTPS. Before each new tunnel,
the Host resolves and validates the target, then passes the validated IP to the
proxy, preventing a second proxy-side DNS lookup from bypassing the public-address
restriction. HTTP Host and HTTPS SNI/certificate checks retain the original
provider hostname. HTTP is supported for gateways without TLS, but sends API
keys and model traffic unencrypted inside the tunnel; HTTPS remains recommended.
Both routes retain endpoint-path and no-redirect restrictions.

For local development with a proxy in Fake-IP mode, exclude provider domains
from Fake-IP DNS (for example, add `open.bigmodel.cn` to Clash/Mihomo's
`dns.fake-ip-filter`). Reserved `198.18.0.0/15` addresses are deliberately blocked,
even when the proxy would route them to a public service. Discovery and inference tests report
this DNS failure separately from authentication errors; no API key reaches the
provider when the connection is blocked.

Inference tests also report the upstream HTTP status without exposing upstream
error bodies. A 404/405 can mean the selected protocol's inference endpoint is
unsupported even when model discovery succeeds: OpenAI Chat Completions and
OpenAI Responses share `/models` but call `/chat/completions` and `/responses`,
respectively. Live production probes on 2026-09-24 confirmed that BigModel's
Coding endpoint accepted Chat Completions for `glm-5.3` but returned 404 for
Responses. A 401/403 points to credentials/access; a 429 to rate limits/quota.
These signals help diagnose a failed test; a generic error from an older release
alone cannot identify which condition occurred.

### Deployment

Apply `deploy/migrations/0016_model_providers.sql` before deploying the Host
when `PG_ENSURE_SCHEMA=false`. Configure `OMA_PROVIDER_ENCRYPTION_KEY` as a
stable random 32-byte key encoded in 64 hex characters in `oma-secrets`. The
manifest mounts it only on Host. Back up the key with the database; changing or
losing it makes stored provider credentials unreadable. Key rotation needs an
explicit decrypt/re-encrypt migration. Never put its value in version control.
The memory development server creates a process-local key for its ephemeral store.

Without this key, provider writes/tests return a configuration error; existing
managed models remain usable. Credentials use AES-256-GCM with Tenant/provider
identity as authenticated data. A test proof is also encrypted, Tenant-bound,
and tied to the entire tested configuration. API list/get responses contain
metadata only. No credentials are written to Agents, Workspace/Sandbox files,
Host `models.json`, or Host `auth.json`.

API operations are documented in `docs/openapi.json` under **Model Providers**:
list/save at `/v1/model-providers`, protocol choices at `/v1/model-providers/protocols`,
endpoint discovery at `/v1/model-providers/discover`, probe at
`/v1/model-providers/test`, and delete at `/v1/model-providers/{id}`.
Read-only unsaved-model capability previews use
`POST /v1/model-providers/thinking-options` with `{api, model}` and no key.
`GET /v1/model-providers/capability-references?api=...&model=...` returns compatible
reference metadata and optional recommendations; it does not contact the provider
or load the Host's managed catalog or credentials. Selecting a reference changes
the tested configuration and therefore requires the existing explicit connection
test before saving; neither preview nor reference selection starts an inference.

# Pi 1.10 upgrade: oma-test regression (2026-12-17)

Branch `BroZhong/feature/pi-agent-version`, images built on vfs-dev from git
`0709e934` (tag `202612170628`). The regression script is
`deploy/scripts/verify-pi-upgrade.mjs`; the evidence JSON stays in the oma-test API
Pod (`/tmp/pi110-1797461047037.json`).

## What was released to oma-test

| Component | Before | After |
| --- | --- | --- |
| oma-base | `oma-sandbox@sha256:618d3a4f…` (0.1.2, Pi 0.83.0) | `oma-sandbox@sha256:4ff2ca05…` (0.2.0, Pi 1.10.0) |
| oma-media | `oma-sandbox@sha256:9a57f901…` (0.1.2) | `oma-sandbox@sha256:d62d4769…` (0.2.0) |
| API / Runner | `oma-server@sha256:a6fa1095…` (git 097bde82) | `oma-server@sha256:b27039b2…` |
| Image builder | `oma-server:202612091747-dirty` | `oma-server@sha256:b27039b2…` |
| Web | `oma-web@sha256:f4bc1c3d…` | `oma-web@sha256:13dbef0d…` |
| Warm Pool `oma-test-sandbox` | `oma-environments@sha256:cd2d1d8a…` | `oma-environments@sha256:881f0b67…` (video-production on oma-media 0.2.0, ImageCache `imc-uf6e2zdc2amzpj1fvjxz`) |
| Secret `oma-test/oma-pi-gateway` | `gemini-4-neon` without `thinkingLevelMap` | Neon gets `off/minimal/max: null`, `low/medium/high/xhigh` |

Order: Base Images, then the builder, which rebuilt all 19 test Environments on
the new Base Images (19/19 succeeded, first attempt each, about 15 min), then the
API, Runner and Web. Both Base Images passed their
own verification first: the oma-base smoke ran Pi 1.10.0 with all seven tools,
oma-media passed both smokes. The Server image loads `pi-web-access` 0.13.0 and
`pi-mcp-adapter` 2.11.0 under Pi 1.10 without errors.

## Regression results (run `pi110-1797461047037`, 13/14)

| Check | Result |
| --- | --- |
| Thinking options from the Runner, Gemini 4 Neon | `low, medium, high, xhigh`, default `xhigh` |
| Thinking options, GPT-5.6 Sol / DeepSeek V4.1 Flash | `off…max` default `max` / `low, high, xhigh` default `xhigh` |
| Sandboxed Turn, Neon at `xhigh` (bash, read) | pass, answer 391 |
| Sandboxed Turn, GPT-5.6 Sol at `max` (bash, read) | pass, answer 414 |
| Sandboxed Turn, DeepSeek V4.1 Flash | **fail: 401, invalid API key** (see below) |
| Neon through the Session override at `low`, `medium`, `high`, `xhigh` | pass; `agent.context_start.thinking` and each request's `thinkingLevel` equal the override |
| Fifth Turn sums the four earlier answers (multi-Turn replay) | pass, 910 |
| History rewritten to `pi@0.83.0` (10 records), continued by the Pi 1.10 Runner | pass, bash ran on the prior file, answer 952 |
| Named subagent `echoer` (model Neon, thinking `medium`) | pass, `effectiveConfig` model/thinking from `subagent`, answer PONG |

Every new native record carries `sdk: "pi@1.10.0"`. A Turn's journal now starts
with `model_change`, `thinking_level_change` and a `system` message (no display
blocks), then the user message and the assistant/tool entries.

## Failures that are not the upgrade

- **DeepSeek (oma-test only):** the test Secret's DeepSeek key (`****6114`) is
  rejected by `api.deepseek.com` with 401 when called directly with `fetch`,
  without Pi. The production Secret has another key (`****460e`), which returns
  200 from the same oma-test Runner. The test key was last copied on 2026-10-14;
  production rotated it later. The test Secret needs a fresh copy (`deploy/README.md`
  § Test secrets).
- **GLM-5.3 and Kimi K3 (first run):** 401 `身份验证失败` and 403 "subscription does
  not have access to Kimi Code". Both reproduce with a direct request without Pi, and the same keys
  are in production; known before this upgrade.
- **First run, script defects:** thinking options returned 503 while KEDA was
  starting a Runner from zero, and the Session override used `PATCH` instead of
  the API's `POST /v1/sessions/{id}`. The script now retries the 503 and uses
  POST; the second run above is clean apart from DeepSeek.

## Rollback

Recorded before the release (`~/oma-test-rollback-pi110-20261217.txt`):
API/Runner `oma-server@sha256:a6fa1095…`, builder `oma-server:202612091747-dirty`,
Web `oma-web@sha256:f4bc1c3d…`, `BASE_IMAGE_OMA_BASE`/`MEDIA` `618d3a4f…`/`9a57f901…`.
The Secret backup is `~/oma-test-oma-pi-gateway-backup-20261217.json`. Sessions
that already ran on Pi 1.10 contain `pi@1.10.0` records, which a 0.83 Runner rejects.

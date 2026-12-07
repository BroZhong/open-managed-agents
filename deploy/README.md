# Deployment

The production deployment runs on the Alibaba Cloud `agent-platform` ACS
cluster in `cn-shanghai`. This document and the manifests in this directory are
the current deployment reference. Dated E2E reports under `docs/` describe their
original runs and must not be used as current runbooks.

Native finite Sandbox lifetime follows [ADR-0019](../docs/adr/0019-native-sandbox-lifecycle.md)
and its [deployment procedure](../docs/sandbox-lifecycle-deployment.md).
Migration 0020 replaces the historical activity table/idle scanner with binding
coordination. Current production uses split `oma-api` / `oma-runner`; the legacy
combined `oma-server` Deployment is scaled to zero. Release the actual split
Deployment image fields; the legacy `deploy-app.sh` does not target them.
See [the 2026-10-11 native lifecycle release](../docs/verification/native-sandbox-production-2026-10-11.md).

## Topology

| Scope | Namespace | Resources |
| --- | --- | --- |
| OMA application | `oma-infra` | `oma-api`, `oma-runner`, `oma-web`, `oma-image-builder` (and its build pods), their Services, and the `oma-console` ALB Ingress |
| Application dependencies | `oma-infra` | Redis and sing-box; provisioned separately from `deploy/k8s.yaml` |
| Agent sandboxes | `sandbox-system` | ACK sandbox manager/gateway; the Warm Pools `oma-sandbox` (production) and `oma-test-sandbox` (test); `auto-story-v2`, production's pool before Environments, kept for rollback until their release is accepted |
| Test environment | `oma-test` | Its own `oma-api`, `oma-runner`, `oma-web`, `oma-image-builder` (and its build pods), Redis and `oma-console` Ingress; see [Environments](#environments) |

The public console and API share `https://agentry.welltop.tech`. The ALB sends
`/api/*` to the API Service and all other paths to `oma-web`. The Server therefore
runs with `API_BASE_PATH=/api`, and its readiness endpoint is `/api/health`.
Use `https://agentry.welltop.tech/api` as the API base URL; `/v1/*` examples are
relative to it. The deployed OpenAPI document is available at
`https://agentry.welltop.tech/api/openapi.json`.

Check the health response body as well as the HTTP status:

```bash
curl -fsS https://agentry.welltop.tech/api/health | jq -e 'select(.status == "ok")'
```

Without `/api`, `/health` and `/openapi.json` are served by the console and may
return `200` HTML. That response does not confirm API health or contain an API
schema.

The application images are stored in the Shanghai `welltop` ACR. Pods pull
through the VPC endpoint with the `ali-shanghai` image-pull Secret. Sandboxes
run their Session's Environment's image, claimed from the deployment's Warm
Pool ([`sandbox/README.md`](../sandbox/README.md)).

## Environments

Production and test share the cluster, the RDS instance, the Supabase instance,
the Sandbox pool and the Workspace OSS bucket. They are separated at the
application layer:

| Resource | Production | Test |
| --- | --- | --- |
| Namespace | `oma-infra` | `oma-test` |
| Public URL | `https://agentry.welltop.tech` | `https://agentry-test.welltop.tech` |
| PostgreSQL schema / role | `oma` / `oma_app` | `oma_test` / `oma_test_app` |
| Redis | existing `oma-infra/redis` | `oma-test/redis` from the overlay |
| Skill Storage bucket | `workspace` | `workspace-test` |
| Workspace OSS | `agentry` bucket | same bucket; Tenant IDs are random UUIDs, so prefixes never overlap |
| Runner PG pool | 30 | 10 |
| Secrets | `oma-infra/*` | copies of the production Secrets, except `PG_PASSWORD` |

Neither role can use the other schema. The test schema is owned by the admin
role, and `oma_test_app` has only `USAGE` plus the table, sequence and function
privileges that `oma_app` has in production. Anything that works in test
therefore cannot depend on extra production privileges. Because `AUTH_JWT_SECRET`
is shared, a console token from one environment is also accepted by the other
API. It resolves to a Tenant with no data there.

Manifests are Kustomize overlays on one base:

| Path | Contents |
| --- | --- |
| `app/` | API, Runner, image builder, Web and Ingress without a namespace; production configuration values |
| `environments/production/` | `oma-infra`; keeps the live `/api` route to the legacy `oma-server` Service |
| `environments/test/` | `oma-test`, test configuration patches, ServiceAccount and Redis |
| `environments/test/sandbox-rbac.yaml` | Read grant on `sandbox-system/base-secret`; applied separately because the overlay rewrites namespaces |
| `environments/test/image-builder-warm-pool-rbac.yaml` | The oma-test builder may get and patch the `oma-test-sandbox` SandboxSet; applied separately for the same reason |
| `image-builder-warm-pool-rbac.yaml` | The production equivalent for the `oma-sandbox` pool; applied separately |

`scripts/render.mjs` renders an overlay and substitutes the four image
placeholders; the image builder runs the Server image like the API and the
Runner, released on its own. Each version is an immutable tag or a `sha256:`
digest:

```bash
node deploy/scripts/render.mjs production API_VERSION RUNNER_VERSION WEB_VERSION BUILDER_VERSION
```

The production overlay matches the live Deployments, ConfigMaps, Services and
Ingress (verified with `kubectl diff` on 2026-10-14). Production releases still
patch only image fields. Use the rendered production manifest for `kubectl diff`
before a configuration change.

### Test releases

Release the same image to test before production:

```bash
export KUBECONFIG=~/.kube/agent-platform-config
node deploy/scripts/render.mjs test API_VERSION RUNNER_VERSION WEB_VERSION BUILDER_VERSION > /tmp/oma-test.yaml
kubectl diff -f /tmp/oma-test.yaml
kubectl apply -f /tmp/oma-test.yaml
for d in redis oma-api oma-runner oma-web oma-image-builder; do kubectl -n oma-test rollout status deploy/$d; done
curl -fsS https://agentry-test.welltop.tech/api/health | jq -e 'select(.status == "ok")'
```

Unlike production, test applies the complete rendered manifest. Do not put
manual changes on test resources; add them to the overlay. The manifest
declares no Runner replicas: KEDA sets them ([Runner autoscaling](#runner-autoscaling-adr-0026)).
`rollout status` returns once the new Runners are ready; old ones may stay
Terminating for up to 45 minutes while they hand their Turns over
(`kubectl -n oma-test get pods -l app=oma-runner`).

### Test migrations

Apply every new migration to test first. `scripts/migration-for-env.mjs`
rewrites `oma.` and `oma_app` to the test schema and role; review its output and
apply it with the privileged migration operator, as for production:

```bash
node deploy/scripts/migration-for-env.mjs test deploy/migrations/0021_example.sql
```

The test schema was created on 2026-10-14 from `schemaDdl("oma_test")` and
migrations 0001–0020 rewritten this way. Its columns, indexes, constraints,
triggers, functions and application privileges were compared with `oma` and
have no differences.

### Test secrets

The test Secrets are copies. After rotating a production Secret, copy it again
and restart the test Deployments. Keep the test `PG_PASSWORD`:

```bash
export KUBECONFIG=~/.kube/agent-platform-config
for s in ali-shanghai certwelltoptech2026 oma-pi-gateway; do
  kubectl -n oma-infra get secret "$s" -o json \
    | jq '.metadata = {name: .metadata.name, namespace: "oma-test"}' \
    | kubectl apply -f -
done
kubectl -n oma-infra get secret oma-secrets -o json \
  | jq --arg pg "$(kubectl -n oma-test get secret oma-secrets -o jsonpath='{.data.PG_PASSWORD}')" \
      '.metadata = {name: "oma-secrets", namespace: "oma-test"} | .data.PG_PASSWORD = $pg' \
  | kubectl apply -f -
```

### Runner autoscaling (ADR-0026)

On test, KEDA scales `oma-runner` on its demand; production runs a fixed five
(the production overlay pins them) until its own ScaledObject (#335). KEDA is
installed once for the cluster: see [keda/README.md](keda/README.md) and
[keda/values.yaml](keda/values.yaml).

`environments/test/runner-autoscaling.yaml` declares the ScaledObject
`oma-runner` and its TriggerAuthentication. KEDA's Metrics API scaler reads
`demand` from `GET /internal/runner-demand` on the `oma-api` Service, a route
outside `/api` that the public Ingress never reaches, with a bearer token, and
drives the HPA `keda-hpa-oma-runner`: replicas = ceil(demand / 40), between 0
and 50, at most 10 more per 15 s, and after 600 s of lower demand at most 2
fewer per minute. The target 40 stays below the Runners' `RUNNER_CAPACITY` (50);
the render test checks both. A failed read (the endpoint answers 503, never 0)
does not scale in: the HPA keeps its count, and after 3 consecutive failures
KEDA reports the current count (at least 1) until a read succeeds.

Test idles at no Runner (production's planned minimum is 2, ADR-0026). With no
Runner, KEDA polls the demand every 10 s and starts one once it is above 0, so
the first input after an idle period waits for a Runner to start; the last
Runner leaves 600 s after the demand reached 0. Meanwhile the console cannot
read a managed model's thinking levels (the API asks a Runner) and no Loop
fires (only Runners schedule Loops). Test Runners are 1C4G with a 3 GiB heap;
production's are 2C8G with 6 GiB.

The token is one Secret: the API reads it as `RUNNER_DEMAND_TOKEN` (optional;
without it the endpoint is not served) and the TriggerAuthentication sends it.
Create it before the first apply:

```bash
kubectl -n oma-test create secret generic oma-runner-demand --from-literal=token="$(openssl rand -hex 32)"
```

To rotate it, replace the Secret and restart `oma-api`. KEDA rebuilds its scaler
after the next failed read and sends the new token.

Check the scaling:

```bash
kubectl -n oma-test get scaledobject oma-runner      # READY True
kubectl -n oma-test get hpa keda-hpa-oma-runner      # TARGETS: demand per replica / 40
kubectl -n oma-test describe hpa keda-hpa-oma-runner | sed -n '/Conditions/,$p'
kubectl get --raw '/apis/external.metrics.k8s.io/v1beta1/namespaces/oma-test/s0-metric-api-demand?labelSelector=scaledobject.keda.sh%2Fname%3Doma-runner'
```

Change the Runner count only through the ScaledObject:

- Bounds: edit `minReplicaCount` / `maxReplicaCount` in the overlay and apply.
  A `kubectl patch` takes effect at once; the next apply restores the overlay.
  Lowering `minReplicaCount` scales in at once, 2 Runners a minute: the
  600 s window holds back only the demand's recommendations, not the bound
  (measured on oma-test, 2026-11-05). Each Runner removed hands its Turns
  over; to hold the count meanwhile, add `paused-scale-in` first.
- Hold a count: `kubectl -n oma-test annotate scaledobject oma-runner
  autoscaling.keda.sh/paused-replicas=<n> --overwrite` scales to n and stops
  autoscaling; `0` stops every Runner, e.g. for a migration.
- Stop scaling in only: `autoscaling.keda.sh/paused-scale-in=true`.
- Resume: remove the annotation, e.g. `kubectl -n oma-test annotate
  scaledobject oma-runner autoscaling.keda.sh/paused-replicas-`.

The overlay declares neither annotation, so an apply keeps them. Never use
`kubectl scale` or the console's replica count: the HPA overrides them at its
next read.

The first apply without Runner replicas, once per namespace (test now,
production with #335):

1. Create the `oma-runner-demand` Secret as above.
2. `deploy/scripts/drop-runner-replicas.sh oma-test` (preview it with
   `--dry-run=server`). It removes `spec.replicas` from the Deployment's
   last-applied configuration and changes no Pod count. Otherwise the next
   client-side apply drops the field and the Runners fall to the default of 1
   until the HPA raises them again: a server-side dry run of that apply
   returns 1.
3. Release as in [Test releases](#test-releases), with API and Runner images
   that serve the endpoint and Runner Capacity. Before the new API is up the
   reads fail, and the fallback keeps the Runners there are.
4. Check as above, and that `kubectl -n oma-test get deploy oma-runner -o
   jsonpath='{.spec.replicas}'` did not drop while the first apply rolled out.

To stop autoscaling, pin `replicas` in the test overlay, delete the KEDA objects
(`kubectl -n oma-test delete scaledobject/oma-runner
triggerauthentication/oma-runner-demand`; the Deployment keeps the count it
has), remove `runner-autoscaling.yaml` from the overlay and apply.

## Image builder (ADR-0024)

`oma-image-builder` builds Environments: it claims `environment_builds` rows
from PostgreSQL by lease, runs each build in its own pod in its namespace,
pushes the image to `welltop/oma-environments:<environment>-<envId>-<buildId>`
(the repository is created on the first push), claims one Sandbox from the
Warm Pool with the new digest to verify it, and only then makes the
Environment ready. The API only queues builds and reads their logs, which the
builder keeps in the Host Bucket under `__oma/environment-builds/`. It is one
replica with `Recreate`: on SIGTERM it deletes its build pods and releases
their leases, and the next builder resumes those builds at once; after an
abrupt stop it reclaims them when their leases expire (90 s) and removes the
earlier attempts' pods. A build fails 60 minutes after its first claim; a
script failure is final, an infrastructure failure is retried twice. Resuming
after a stop or restart starts a new attempt but uses no retry: migration
`0030_environment_build_retries.sql` adds `environment_builds.retries` for
that count, so apply it (as in "Test migrations") before starting a builder
image that has it.

At startup, before it claims anything, the builder:

1. writes every Built-in Environment of `sandbox/environments/<name>/`
   (shipped in the Server image) by its fixed id: a new one is created and
   built; a changed init script or Base Image queues a rebuild; changed
   variables, name or description apply without a build; an unchanged one is
   left alone, so restarts create and build nothing, except that a built-in
   whose latest build failed is queued once more: restarting the builder is
   how an operator retries a failed built-in (Tenants get 403 on rebuilding
   one);
2. queues a rebuild of every Environment, built-in or a Tenant's, whose
   latest build finished on another digest of its Base Image than the one
   configured now (each build records the digest it ran on). Each rebuild is
   its own build: one failing leaves the others, and every Environment keeps
   serving its current image until its rebuild succeeds.

It then keeps the Warm Pool (`SANDBOX_TEMPLATE` in `WARM_POOL_NAMESPACE`) on
the image of `WARM_POOL_ENVIRONMENT` (`env_video_production`), so its
Sessions claim without a swap: after each successful build of that
Environment, at startup and every 30 s it compares the pool's `sandbox`
container image with the Environment's and patches the SandboxSet (a JSON
patch of that one field). With caching enabled it also ensures the current
image's cache when the pool already runs that image, so enabling caching
later or removing a cache triggers backfill without changing the pool; a cache
seen ready is listed again only every 10 minutes, not on every 30 s check.
`WARM_POOL_IMAGE_CACHE` decides what comes first:

| `WARM_POOL_IMAGE_CACHE` | Behaviour |
| --- | --- |
| `acs` | Create an ACS ImageCache for the new image (`oma-<environment>-<digest prefix>`, on the cluster pods' security group and vSwitches, about 4 min) and patch the pool only once it is `Ready`; until then, or if it fails (`warm_pool … state=failed`), the pool keeps its image. |
| `none` | Patch the pool at once and log `warm_pool_cold_refill`: until a cache exists every refill pulls the whole image (1.9 GB, 73–81 s in #299). |

Pods match an existing cache by themselves (the pool template's
`image.alibabacloud.com/enable-image-cache: "true"`); nothing in the cluster
creates one for a new image (#299: 13 refills, no `matched-image-caches`).
Caches are created through the ACS OpenAPI (`acc` 2024-04-02, as the bench
did with `aliyun acc create-image-cache`), which needs an Alibaba Cloud
credential. To use `acs`, the maintainer
creates a RAM user with only:

```json
{"Version": "1", "Statement": [{"Effect": "Allow",
  "Action": ["acc:CreateImageCache", "acc:ListImageCaches"],
  "Resource": "acs:acc:cn-shanghai:<account-id>:imagecache/*"}]}
```

Replace `<account-id>` with the deployment's Alibaba Cloud account, then
store its key as the Secret `oma-image-cache` (`ACCESS_KEY_ID`,
`ACCESS_KEY_SECRET`) in the builder's namespace. Old caches are not deleted
(that would need `acc:DeleteImageCache`). The oma-test overlay enables `acs`
(one pool replica) and production (eight); both use the RAM user
`oma-test-image-cache`, whose scope is the whole account's ImageCaches.
Provision `oma-image-cache` before starting a builder. A failed cache is kept
for diagnosis and requires operator recovery; API errors are retried on the
next reconciliation.

| Configuration (`oma-image-builder-config`) | |
| --- | --- |
| `BASE_IMAGE_OMA_BASE`, `BASE_IMAGE_OMA_MEDIA` | The Base Images by digest; equal to `sandbox/oma-{base,media}/image.lock.json` (checked by `environments.test.mjs`) |
| `BUILDAH_IMAGE` | buildah v1.43.5 by digest under `welltop/buildah`, mirrored with `scripts/build-base-images.sh --push buildah` on vfs-dev |
| `ENVIRONMENT_IMAGE_REPOSITORY` | `registry-vpc.cn-shanghai.aliyuncs.com/welltop/oma-environments` |
| `OMA_ENVIRONMENT` | The tag prefix and the label of build pods and verification Sandboxes (`production`, `test`) |
| `BUILD_REGISTRY_AUTH_SECRET`, `BUILD_IMAGE_PULL_SECRET` | `ali-shanghai`: mounted into build pods as the push credential (the only Secret a build pod sees), and pulls buildah |
| `BUILD_PROXY_URL`, `BUILD_NO_PROXY` | sing-box for GitHub downloads, with the Aliyun mirrors and cluster addresses direct; given to the init script through `build.env`, never kept in an image |
| `SANDBOX_TEMPLATE`, `E2B_*` | The Runners' Warm Pool and gateway, for the verification claim |
| `BUILD_NAMESPACE` | The builder's own namespace (downward API) |
| `BUILTIN_ENVIRONMENTS_DIR` | `/app/sandbox/environments`, the Built-in Environments in the image |
| `WARM_POOL_ENVIRONMENT`, `WARM_POOL_NAMESPACE`, `WARM_POOL_IMAGE_CACHE` | The Environment whose image the pool runs (empty: no pool updates), the pool's namespace, and `acs` or `none` (below) |
| `ALIYUN_REGION`, `IMAGE_CACHE_SECURITY_GROUP_ID`, `IMAGE_CACHE_VSWITCH_IDS` | Where an ACS ImageCache's puller runs (`acs` only) |

The builder holds PG, the Workspace OSS keys (for logs) and the E2B key; no
encryption key and no Sandbox base Secret: Environment secrets never reach a
build. Its Role in its own namespace allows only `pods`
(create/delete/get/list/watch), `pods/log` (get) and `configmaps`
(create/delete/list, the build context each pod owns). It reads no Secret,
but a pod it creates may mount any Secret of its namespace (`oma-secrets` in
`oma-infra`); ADR-0024 accepts this until builds get their own namespace.
The cross-namespace grant on the environment's Warm Pool (get/patch of one
SandboxSet by name) is applied separately; ACS ImageCache (#305) is an Alibaba
Cloud API, granted by RAM, not by Kubernetes RBAC.

```bash
export KUBECONFIG=~/.kube/agent-platform-config
kubectl apply -f deploy/environments/test/image-builder-warm-pool-rbac.yaml   # oma-test
kubectl apply -f deploy/image-builder-warm-pool-rbac.yaml                     # production
```

**Release order:** Base Images, then the image builder — wait until the
Environments it rebuilds are ready — then the Runner, whose Pi version must
match the new Base Images. Sandboxes keep their Environment's previous image
until its rebuild is ready, so a Runner released early would pair a new Pi
with old images.

To bump a Base Image (for example a Pi upgrade):

1. Build and push it from its recipe (`sandbox/oma-base` or `sandbox/oma-media`,
   on vfs-dev; `oma-media` builds on `oma-base`, so a new `oma-base` usually
   means a new `oma-media` too) and commit the new `image.lock.json`.
2. Set `BASE_IMAGE_OMA_BASE` / `BASE_IMAGE_OMA_MEDIA` in
   `deploy/app/image-builder.yaml` to the lock files' `ref`
   (`environments.test.mjs` fails until they match) and release the builder
   only (`render.mjs` with the new `BUILDER_VERSION`, the other images
   unchanged).
3. The restarted builder queues a rebuild of every Environment on the changed
   Base Image (`base_image_rebuild environment=…` log lines). Wait until each is
   ready: `oma-cli environment list` (status), `oma-cli environment logs
   --environment-id <id> --follow`, or the builder's
   `environment_build_end … outcome=` lines. A failed one keeps serving its
   previous image; fix its script and `oma-cli environment rebuild`.
4. When `video-production` is ready the builder points the Warm Pool at its
   image (`warm_pool_updated`), after its ImageCache with `acs`.
5. Release the Runner (and API/Web) on the new Server image.

## Image pipeline

Build and publish images on `vfs-dev`. The application Dockerfiles start from
these pinned bases in the Shanghai ACR:

| Consumer | Base image |
| --- | --- |
| Server and Web build stage | `welltop/node-base:22-slim-pnpm-10.12.4` |
| Web runtime | `welltop/nginx-base:1.27-alpine` |
| Default `auto-story-v2` sandbox | Clean Shanghai ACS `code-interpreter` image, pinned in `sandbox/auto-story-v2/versions.json` |

Prepare or refresh the bases from the `vfs-dev` checkout:

```bash
ssh vfs-dev \
  'cd ~/workspace/yuzhong/open-managed-agents && deploy/scripts/build-base-images.sh --push'
```

Existing tags are skipped. Add `--force` only when intentionally rebuilding a
base tag. The script accepts `node` or `nginx` to process a subset.

A normal application release starts from a clean, committed checkout:

```bash
ssh vfs-dev \
  'cd ~/workspace/yuzhong/open-managed-agents && bash build.sh --push server web'
```

The default image tag is the build time in Beijing time (Asia/Shanghai),
`YYYYMMDDHHmm`, e.g. `oma-server:202610261444` and `oma-web:202610261444`
(the same tag for every image of one run). Tags never name a deployment:
production and test release the same image. With `--push`, a tag that any of
the images already has is never overwritten: the default becomes
`202610261444-2`, `-3`, …, and an explicit `--tag` that exists is refused.
Each image carries `org.opencontainers.image.revision` (the full Git SHA) and
`org.opencontainers.image.created` labels, and the script prints the SHA with
the tag (`Release images (tag …, git …)`, `GIT_REVISION=`). Tags are for
people; releases still reference digests (`render.mjs … sha256:<digest>`).
Images built before 2026-10-26 keep their Git SHA tags. Local caches under
`.buildx-cache/` keep dependency layers warm across builds. BuildKit also keeps
architecture-specific pnpm stores and npm download caches on the selected
builder. Reuse that builder between releases; deleting it or pruning its cache
requires downloading dependencies again. Cache mounts survive failed installs,
but are not included in the published runtime image or the local layer export.

Web source edits reuse the manifest-only install layer. Server dependencies,
adapter dependencies, and Pi extensions are separate stages, so a Server-only
dependency change does not reinstall Pi extensions. Extensions install in
separate cached steps and prefer already downloaded packages. Check the build
output for `CACHED`; a second unchanged build should perform no installations.
ACR builds disable provenance attestations because this registry rejects the
BuildKit attestation manifest format.

The Web image uses
the same-origin `/api` endpoint by default; override it with `WEB_API_URL` only
when building for a different ingress layout.

Build the default sandbox with the same release entrypoint. Its recipe fetches
checksum-verified upstream releases, builds FFmpeg, and runs offline image
acceptance before pushing:

```bash
ssh vfs-dev \
  'cd ~/workspace/yuzhong/open-managed-agents && \
   deploy/scripts/build-images.sh --push --tag <tag> sandbox'
```

This produces `oma-sandbox:auto-story-v2-<tag>`. The standalone recipe defaults to
its versioned release tag; see [the sandbox recipe](../sandbox/auto-story-v2/README.md)
for preparation, version pins and image checks. `AUTO_STORY_BASE_IMAGE` can
override the clean base for this wrapper; it must satisfy the recipe's checks.

Both build scripts support `--dry-run` (with `--push`, `build-images.sh` still
asks the registry which tag is free). A dirty checkout is rejected unless
`--allow-dirty` is explicit; its default tag ends in `-dirty`
(`202610261444-dirty`) so it cannot be mistaken for a commit's image.

## Deployment scripts

Validate a newly published application release against `agent-platform`:

```bash
deploy/scripts/deploy-app.sh --tag <tag>
```

This performs a server-side dry-run by default. Production mutation requires
both flags deliberately:

```bash
deploy/scripts/deploy-app.sh --tag <tag> --apply --confirm-production
```

The script always renders the image placeholders into a temporary manifest and
validates the complete resource set. Its apply path then patches only the two
Deployment image fields, waits for both rollouts, prints the running images,
and checks `/api/health`. Routine releases therefore cannot accidentally
rewrite the ConfigMap, Services, or Ingress. The rendered manifest is deleted
on exit and is never committed.

SandboxSet validation and deployment use the same safety gate:

```bash
# Default auto-story-v2 pool: dry-run only
deploy/scripts/deploy-sandbox.sh
deploy/scripts/deploy-sandbox.sh --image <immutable-image> --apply --confirm-production

```

Every Sandbox is claimed from the Runner's Warm Pool, `SANDBOX_TEMPLATE`
(production `oma-sandbox`, oma-test `oma-test-sandbox`), a required key,
with the image of its Session's Environment (ADR-0024): a claim of the pool's
own image keeps the warm container, any other swaps it in place. Agent
template selection and a Runner-wide image no longer exist. A Sandbox keeps
the image it was created with until it is reclaimed or rebuilt. The pools
are `sandbox/warm-pool/oma-sandbox.yaml` and `oma-test-sandbox.yaml`; see
`sandbox/README.md`. `deploy-sandbox.sh` handles only the retired
`auto-story-v2`.

### Environment migration (0029)

Migration `0029_environment_migration.sql` binds every Sandboxed Agent to
`env_video_production` (a Tenant copy of it for an Agent that set
`sandbox.env`), freezes existing Sessions to their Agent's Environment and
removes `sandbox.image` / `sandbox.env` from stored Agents and Session
snapshots. Order: Base Images, then oma-image-builder (it upserts and builds
the built-in; wait until `env_video_production` is ready), then the
migration, then API, Runner and Web. The migration refuses to run, changing
nothing, until the built-in serves an image. Record the affected counts
before and after:

```bash
node deploy/scripts/migration-for-env.mjs test deploy/scripts/environment-migration-counts.sql > /tmp/0029-counts.sql
node deploy/scripts/migration-for-env.mjs test deploy/migrations/0029_environment_migration.sql > /tmp/0029-test.sql
```

Run the counts with psql as the migration role before and after the
migration; it prints counts and dropped variable names, never values. The
migration keeps what it changed in `migration_0029_agents` /
`migration_0029_sessions` for `0029_environment_migration.rollback.sql`
(apply it once the previous image runs; it keeps a copy that a Session or
Agent created since references); drop both tables once the release is
accepted. After it, the `oma-auto-story-env` Secret is no longer referenced
and can be deleted.

## What the repository owns

`app/` and `environments/` declare the running split API/Runner, Web and
Ingress for both environments (see [Environments](#environments)); only the test
overlay also creates Redis and the Runner's ScaledObject. `keda/` holds the
cluster's KEDA install parameters and runbook. `k8s.yaml` is the legacy combined-Server manifest.
Neither creates production Redis,
sing-box, RDS, Workspace OSS, Skill Supabase Storage, the ALB controller, or the
ACK sandbox-manager installation.

`OMA_SERVER_IMAGE` and `OMA_WEB_IMAGE` in the manifest are release-time
placeholders rendered by `deploy/scripts/deploy-app.sh`. Do not apply the raw
manifest or commit credentials or rendered manifests.

Production uses `PG_ENSURE_SCHEMA=false`; apply the idempotent SQL files in
`migrations/` with a privileged database operator before rolling out code that
depends on a new migration.

## Cluster access and verification

### Durable delegation release (#133–#141)

See [the production verification report](../docs/verification/durable-delegation-release-2026-09-16.md) and `scripts/verify-durable-delegations.mjs` for the real Pi/Sandbox release checks.

Apply `migrations/0012_durable_delegations.sql` before the Host image. Verify
the application role can read all six `delegation_*` tables and the new
Session/pending-input columns. Update the `server` container image. Production
loads settings and extensions from `/opt/pi-agent-seed` in that image; the
`oma-pi-gateway` Secret mounts `auth.json` and `models.json` there read-only.
There is no seed init container or writable Pi configuration volume.

For the first cutover, stop ingress to the old Host and stop its scheduler;
wait for its active Turns to drain before starting the new image. The release
must not mix the plugin and Host-owned tools. The old implementation's in-memory
child identifiers cannot be migrated. Existing tool summaries remain readable;
queries using those expired identifiers explicitly fail.

New deployments register only `Agent`, `get_subagent_result`, and
`steer_subagent`. `run_in_background` defaults to false for both creation and
resume. `SUBAGENT_MAX_CONCURRENT` (default 4) is a parent Session's limit of
unfinished (queued or running) child executions: an `Agent` call beyond it, new
or resume, gets a tool error instead of a queued child (ADR-0027).
`SUBAGENT_MAX_MODEL_STEPS` defaults to 500 (maximum 1000) model steps per
execution. A waiting parent counts against neither. Delegation transactions lock
their Delegation Family, not one global row (ADR-0027): migration 0031 drops
`delegation_lock` and is contracting. Apply it once no Runner of an earlier image
runs; its rollback recreates the row and must run before an earlier image starts.
The Host assigns its configured budget to each new or resumed execution; the
Agent tool accepts no budget override. Exhaustion returns `budget_exhausted`;
only an explicit resume starts a fresh budget. The live verification script’s
`budget` phase requires a dedicated verification Host configured with
`SUBAGENT_MAX_MODEL_STEPS=1`, also set in the script environment.

Monitor `delegation_executions.record` for `status`, `notificationStatus`,
`pendingEventId`, and the effective model configuration. `queued` inputs use the
ordinary pending-input recovery scan; `running` records are fenced by that
input's owner and generation. An expired child lease becomes
`recovery_required`, never successful partial commentary. Inspect its complete
tool history and external task identifiers before an explicit resume. Saved
Workspace files remain available independently of that status.

`delegation_waits` identifies the original parent Turn and tool call and
records that Turn's model and thinking. With the complete event log, this lets a
replacement Host continue that same Turn; a non-wait tool with an uncertain
outcome is reported and not replayed.

Named subagent roles (#362) release in this order: first migration
`0033_agent_subagents.sql` (test schema first, with
`deploy/scripts/migration-for-env.mjs`), then the API and Runner images, then
the console. The migration only adds the nullable `agents.subagents` column, so
an earlier API image ignores it and an earlier Agent needs no change; a new
Role's fixed model and thinking level are checked by the Runner before a Child
Session is accepted, and an `Agent` call naming a role the Agent no longer
lists fails as a tool error. Existing Child Sessions keep the role frozen on
their `DelegationOrigin`, so this release does not need their rows touched.

`subagent.result` is a visible result notification. Only
`subagent.result_claimed` enters the model's history. An accepted Interrupt is
reported as `requested`; the canonical aborted Turn confirms actual stopping.

After release, validate health and authenticated API reads, then exercise a
synchronous child, an asynchronous child that finishes after its parent,
result wakeup, cross-Host resume, steer, Interrupt, full execution traces and
usage. Check failure and budget-exhaustion results separately from file saves.

### Sandbox binding reconciliation on oma-test (#292)

Live acceptance of [ADR-0023](../docs/adr/0023-sandbox-binding-reconciliation.md) on the
test environment only. `scripts/verify-sandbox-reconcile.mjs` runs in the oma-test API
Pod: it refuses any schema but `oma_test` and any base URL but
`https://agentry-test.welltop.tech/api`, creates its own tenant with a temporary API key
per phase, reads only its own Sessions (plus aggregate counts in `migration`), only
SELECTs inside READ ONLY transactions, and never kills, scales or restarts anything. It
prints `DISRUPT_NOW ...` where the operator acts. `scripts/run-sandbox-reconcile-acceptance.sh`
is the operator side: it copies the script into a fresh `/tmp` directory of the API Pod,
runs one phase without `kubectl exec -i` (output written after stdin's EOF is lost on
these ACS Pods), checks the script's end marker and copies the evidence back (mode 0600)
after every phase. It also finds the Runner Pod that holds a Turn (`owner`), `kill -9`s a
Runner's node process (`kill-runner`) and summarizes `sandbox_sweep` log lines
(`sweep-logs`). The script header lists every assumption about event and API shapes that
must be re-checked once #284–#291 land; they are collected in its `SHAPES` object.

The test Agent runs in `VERIFY_ENVIRONMENT_ID` (default `env_video_production`); to keep
business credentials out of the burst, as the 2026-10-21 one did, bind a ready Tenant
Environment whose variables are inert. Its Sandboxes come from the Runner's Warm Pool; with
5 warm replicas, about 195 of 200 creates are cold starts; check cluster capacity first. Run phases one at a time and do not
interrupt them.

```bash
export KUBECONFIG=~/.kube/agent-platform-config
export OMA_RECONCILE_EVIDENCE=~/oma-292/evidence.json; mkdir -p ~/oma-292
R=deploy/scripts/run-sandbox-reconcile-acceptance.sh

# 1. Read-only sweep report before the release.
deploy/scripts/run-sandbox-sweep-report.sh test > ~/oma-292/report-before.md
# 2. Rollback images, then no Runner: no create may be in flight during the migration.
kubectl -n oma-test get deploy oma-api oma-runner oma-web \
  -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.template.spec.containers[0].image}{"\n"}{end}' | tee ~/oma-292/rollback-images.txt
kubectl -n oma-test annotate scaledobject oma-runner autoscaling.keda.sh/paused-replicas=0 --overwrite
# A stopping Runner hands its Turns over for up to terminationGracePeriodSeconds (2760 s).
kubectl -n oma-test wait --for=delete pod -l app=oma-runner --timeout=2820s
$R migration pre                       # no live claim; records the pending rows
# 3. Migrations 0024 (#284; confirm the file name) and 0025 (#290), reviewed, applied in order by
#    the privileged migration operator as in "Test migrations". Prepare their rollback SQL the same way.
node deploy/scripts/migration-for-env.mjs test deploy/migrations/0024_<name>.sql > ~/oma-292/0024-test.sql
node deploy/scripts/migration-for-env.mjs test deploy/migrations/0025_binding_environment_status.sql > ~/oma-292/0025-test.sql
# 4. The new image, built on vfs-dev from the release commit (see "Image pipeline"), then
#    "Test releases", then resume the Runners: kubectl -n oma-test annotate scaledobject oma-runner
#    autoscaling.keda.sh/paused-replicas-. deploy-app.sh targets production only.
node deploy/scripts/render.mjs test API_VERSION RUNNER_VERSION WEB_VERSION BUILDER_VERSION > /tmp/oma-test.yaml
kubectl diff -f /tmp/oma-test.yaml; kubectl apply -f /tmp/oma-test.yaml
for d in redis oma-api oma-runner oma-web; do kubectl -n oma-test rollout status deploy/$d; done
curl -fsS https://agentry-test.welltop.tech/api/health | jq -e 'select(.status == "ok")'
$R migration post                      # creation_pending gone, every pending row Creating(epoch)
# 5. Burst with a rolling restart during creation.
kubectl -n sandbox-system get sandboxset oma-scale-test-20261021
$R init
$R burst 200                           # on DISRUPT_NOW, in another terminal:
#   date -u +%FT%TZ; kubectl -n oma-test rollout restart deploy/oma-runner && kubectl -n oma-test rollout status deploy/oma-runner
$R mark rollout-restart <time printed by date>
$R check                               # up to 25 min; exit 1 names every failed acceptance check
# 6. kill -9 during creation. A warm claim ends Creating within seconds; emptying the test
#    pool first makes the create a cold start (~110 s). Restore it right after the kill, so a
#    re-create after reconciliation can take a warm Sandbox again.
kubectl -n sandbox-system get sandboxset oma-scale-test-20261021 -o jsonpath='{.spec.replicas}'   # note it
kubectl -n sandbox-system patch sandboxset oma-scale-test-20261021 --type merge -p '{"spec":{"replicas":0}}'
$R kill-start                          # on CLAIMED: $R owner <session>  → OWNER_POD
                                       # on DISRUPT_NOW: $R kill-runner <OWNER_POD>  → KILLED_AT
$R mark kill <KILLED_AT>               # fails if the binding was no longer Creating
kubectl -n sandbox-system patch sandboxset oma-scale-test-20261021 --type merge -p '{"spec":{"replicas":<noted>}}'
$R kill-finish
# 7. After one sweeper period (10 min with jitter) since kill-finish:
deploy/scripts/run-sandbox-sweep-report.sh test > ~/oma-292/report-after.md
node deploy/scripts/verify-sandbox-reconcile.mjs report-rows "$OMA_RECONCILE_EVIDENCE" ~/oma-292/report-after.md
#    then wait for the next round of either Runner and compare it with that report:
$R sweep-logs 90m ~/oma-292/report-after.md
$R migration after-sweep
# 8. Termination reclaims by binding; the report shows what is left on the gateway.
$R cleanup
deploy/scripts/run-sandbox-sweep-report.sh test > ~/oma-292/report-cleanup.md
node deploy/scripts/verify-sandbox-reconcile.mjs report-rows "$OMA_RECONCILE_EVIDENCE" ~/oma-292/report-cleanup.md
$R finish                              # deletes the run directory from the API Pod
```

| #292 acceptance | Evidence |
| --- | --- |
| Old column dropped; pending rows reconciled | `migration post`; `migration after-sweep`; `unresolved` 0 in the report after a period (Creating(epoch) rows without a Sandbox reconcile on first use) |
| 200 + rolling restart: no binding Creating past its deadline, no Turn ending with `sandbox_unavailable` | `check` (also: every Turn completed and used its Sandbox; prepare p50/p95/max, tool error codes, takeovers, `sandbox.state`) |
| No orphan after one sweep | `report-rows` on the report after one period: no `kill` or `adopt` row of this run |
| kill -9 during create: tools again within 180 s of the takeover | `kill-start`, `mark kill`, `kill-finish` (also within 180 s + 60 s of the intent) |
| `sandbox_sweep` periodic and equal to the read-only report | `sweep-logs`: consecutive rounds 5–15 min apart, the first round after the report equals its planned counters |

`sweep-logs` reads the current and previous container of each Runner Pod that exists; Pods
replaced by the rolling restart have taken their logs with them, and a restart resets a
Runner's schedule. Write the result to `docs/verification/sandbox-reconcile-oma-test-<date>.md`
with the evidence JSON. Rollback: Runners to 0, the rollback SQL through
`migration-for-env.mjs test`, then the images in `rollback-images.txt` through `render.mjs test`.

### Platform secrets for Environments

The Runner reads `sandbox-system/base-secret` at startup. Its valid
environment-variable keys are the platform values that an Environment's
platform secret references (`secretRef.source = platform`, which only copies of
a built-in carry) resolve to, injected into each command of a Session in that
Environment (ADR-0024). Nothing is passed at Sandbox creation, so no value is
written into a Sandbox CR. A reference the Secret lacks is left out and logged
once by name.

The existing Secret is the source; no cross-namespace copy is maintained.
`source.env` and other file-like keys are excluded. Values remain in Runner
memory, never in Agent or Environment records or Host `process.env`.
The dedicated Host ServiceAccount can only `get` this one Secret:

```bash
kubectl --kubeconfig ~/.kube/agent-platform-config apply -f deploy/sandbox-base-secret-rbac.yaml
```

The application manifest sets `serviceAccountName: oma-server` and the complete
`SANDBOX_BASE_SECRET_NAMESPACE` / `SANDBOX_BASE_SECRET_NAME` pair. A configured
but unavailable Secret prevents startup; omission of both settings disables the
integration for local development. HTTPS requests use the ServiceAccount CA and
bypass the outbound LLM proxy.

Runners re-read it every 60 s (`PLATFORM_SECRETS_REFRESH_MS`), keeping the
last good values when a read fails, so after a rotation the next command of
every Session gets the new values within a minute, without a restart. Verify
with E2B `commands.run()` and only emit presence/equality booleans, never
values.

Use the dedicated kubeconfig instead of whichever context happens to be the
local default:

```bash
KUBECONFIG=~/.kube/agent-platform-config kubectl get nodes
KUBECONFIG=~/.kube/agent-platform-config kubectl -n oma-infra get deploy,svc,ingress
KUBECONFIG=~/.kube/agent-platform-config kubectl -n sandbox-system get sandboxset
```

After applying a release, verify both application rollouts and the sandbox warm
pool:

```bash
KUBECONFIG=~/.kube/agent-platform-config kubectl -n oma-infra rollout status deploy/oma-server
KUBECONFIG=~/.kube/agent-platform-config kubectl -n oma-infra rollout status deploy/oma-web
KUBECONFIG=~/.kube/agent-platform-config kubectl -n sandbox-system get sandboxset oma-sandbox
```

The Warm Pool manifests, Base Image recipes and Built-in Environments live in
[`sandbox/`](../sandbox/README.md). Shared Workspace infrastructure lives in
[`deploy/oss-workspace/`](oss-workspace/README.md). Retired templates and business
Agent presets are not shipped here; supply business Skills through the platform.

The manifest was aligned with the Shanghai deployment on 2026-09-16, including
its direct Pi gateway mounts, internal E2B endpoints, proxy overrides and Host
4 CPU / 8 GiB limits. Secrets are referenced by name only.

### Promoting an already verified video-production image

Production mounts `sandbox/environments/video-production` through a generated,
content-hashed ConfigMap. This keeps the built-in definition current even when
reusing an older image-builder server image. The production overlay contains the
mount; the test overlay remains independent.

A verified Environment image can be promoted without rebuilding it. An operator
must first verify the immutable digest, matching Base Image and production cache
readiness. With no active builds, pause only the image-builder; lock the target
Environment and atomically update its init script, image, manifest and last-build
reference. Preserve its ID, owner, variables and encrypted secrets. Record an
explicit existing-image promotion (zero build attempts) with a log identifying
the source successful build. Mount the matching definition before restarting the
builder, so startup sees no definition change and queues no rebuild. The normal
warm-pool reconciler then checks the cache and updates the pool.

Do not update only the SandboxSet image: reconciliation follows the Environment.
Do not update only the database script: an older built-in definition would queue
a rebuild at the next builder startup. The 2026-11-19 operator execution and
verification are recorded in `docs/verification/video-production-v0326-promotion.md`.

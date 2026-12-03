import { SHARE_READ_OPERATIONS } from "../lib/share-access.js";
import type { TenantContext } from "../types.js";
import { AgentConflictError, InvalidSkillFileError, SkillBundleTooLargeError, SkillNameConflictError, SkillVersionConflictError } from "@oma-server/store";
import { OpenAPIHono } from "@hono/zod-openapi";
import type { RouteConfig, RouteHandler } from "@hono/zod-openapi";
import type { Env, Handler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { RegisteredOpenApiRoute } from "./routes.js";

const SKILL_VERSION_CONFLICT_MESSAGE =
  "The Skill was changed by another request since this edit read it. Reload the Skill and retry.";

/**
 * Runtime router used by route factories whose method/path registration is
 * also their OpenAPI source of truth.
 */
export function createContractRouter<E extends Env>(): OpenAPIHono<E> {
  const router = new OpenAPIHono<E>({
    defaultHook(result, c) {
      if (!result.success) {
        const error = result.error.issues[0]?.message ??
          "Request does not match the API contract";
        return c.json(
          { error, code: "validation_error" },
          400,
        );
      }
    },
  });
  router.onError((error, c) => {
    // An Agent edit whose expectedUpdatedAt lost to a concurrent one (#362).
    if (error instanceof AgentConflictError) {
      return c.json({ error: error.message, code: error.code }, 409);
    }
    if (error instanceof SkillNameConflictError) {
      return c.json({ error: error.message, code: error.code }, 409);
    }
    // The bundle digests in the message are Host-private storage coordinates.
    if (error instanceof SkillVersionConflictError) {
      return c.json({ error: SKILL_VERSION_CONFLICT_MESSAGE, code: error.code }, 409);
    }
    if (error instanceof SkillBundleTooLargeError) {
      return c.json({ error: error.message, code: error.code }, 413);
    }
    if (error instanceof InvalidSkillFileError) {
      return c.json({ error: error.message, code: error.code }, 400);
    }
    if (
      error instanceof HTTPException &&
      error.status === 400 &&
      error.message === "Malformed JSON in request body"
    ) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (error instanceof HTTPException) return error.getResponse();
    return c.json({ error: "Internal Server Error" }, 500);
  });
  return router;
}

/**
 * Bind one contract to both Hono and the local OpenAPI registry. Hono executes
 * the same Zod request schemas that are emitted to OpenAPI, so a documented
 * request shape cannot silently diverge from runtime behavior.
 */
export function registerContractRoute<E extends Env>(
  router: OpenAPIHono<E>,
  route: RegisteredOpenApiRoute,
  handler: Handler<E, string>,
  options: { runtimePath?: string } = {},
): void {
  const authorizedHandler: Handler<E, string> = (c, next) => {
    const tenant = (c.var as { tenant?: TenantContext }).tenant;
    if (tenant?.share && !SHARE_READ_OPERATIONS.has(route.operationId ?? "")) {
      return c.json({ error: "Share access denied" }, 403);
    }
    return handler(c, next);
  };
  if (!options.runtimePath) {
    router.openapi(route, authorizedHandler as RouteHandler<RouteConfig, E>);
    return;
  }

  // OpenAPI path parameters cannot express Hono's greedy wildcard syntax.
  // Register the public contract unchanged, then validate/serve an equivalent
  // hidden route whose runtime path captures the entire remaining file path.
  router.openAPIRegistry.registerPath(route);
  router.openapi(
    {
      ...route,
      path: options.runtimePath,
      hide: true,
    } as RouteConfig,
    authorizedHandler as RouteHandler<RouteConfig, E>,
  );
}

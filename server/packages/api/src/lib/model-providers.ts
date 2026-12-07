import { createHash, randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type {
  ModelProviderStore,
  ModelProviderRecord,
  SessionStore,
} from "@oma-server/store";
import type {
  discoverCustomProviderModels,
  testCustomProvider,
  CustomProviderDefinition,
  CustomModelDefinition,
  CustomProviderProtocol,
  PiAgentAdapterOptions,
} from "@open-managed-agents/adapter-pi-agent";
import {
  providerAddressError,
  providerBaseUrl,
  providerFetch,
} from "./provider-fetch.js";
import { SecretBox } from "./secret-box.js";

class ProviderError extends HTTPException {
  constructor(status: 400 | 404 | 422 | 503, options: { message: string }) {
    super(status, {
      res: Response.json({ error: options.message }, { status }),
    });
  }
}

export type ProviderInput = Omit<CustomProviderDefinition, "id" | "apiKey"> & {
  id?: string;
  apiKey?: string;
};
export function publicProvider(record: ModelProviderRecord) {
  const { encryptedApiKey: _key, tenantId: _tenant, ...metadata } = record;
  return { ...metadata, hasApiKey: true };
}

export class ModelProviderService {
  private readonly secrets: SecretBox;
  constructor(
    readonly store: ModelProviderStore,
    encryptionKey: string | undefined,
    private readonly probe: typeof testCustomProvider = async (...args) =>
      (
        await import("@open-managed-agents/adapter-pi-agent")
      ).testCustomProvider(...args),
    private readonly discoverModels: typeof discoverCustomProviderModels = async (
      ...args
    ) =>
      (
        await import("@open-managed-agents/adapter-pi-agent")
      ).discoverCustomProviderModels(...args),
  ) {
    this.secrets = new SecretBox(encryptionKey, () => new ProviderError(503, {
      message:
        "Model provider storage requires OMA_PROVIDER_ENCRYPTION_KEY (32 bytes encoded as hex).",
    }));
  }
  async capabilityReferences(api: CustomProviderProtocol, model?: string) {
    const { capabilityReferences } = await import("@open-managed-agents/adapter-pi-agent");
    return capabilityReferences(api, model);
  }
  async previewThinkingOptions(api: CustomProviderProtocol, model: CustomModelDefinition) {
    const { customModelThinkingOptions } = await import("@open-managed-agents/adapter-pi-agent");
    try {
      return await customModelThinkingOptions(api, model);
    } catch {
      throw new ProviderError(422, { message: "Model capability configuration is unavailable or incompatible with this protocol. Select a valid capability reference or clear it." });
    }
  }
  private async definition(
    tenantId: string,
    input: ProviderInput,
  ): Promise<CustomProviderDefinition> {
    this.secrets.assertAvailable();
    const existing = input.id ? await this.store.get(tenantId, input.id) : null;
    if (input.id && !existing)
      throw new ProviderError(404, { message: "Provider not found" });
    const apiKey =
      input.apiKey ||
      (existing
        ? this.secrets.open(existing.encryptedApiKey, `${tenantId}:${existing.id}`)
        : "");
    if (!apiKey)
      throw new ProviderError(400, { message: "API key is required" });
    let baseUrl: string;
    try {
      baseUrl = providerBaseUrl(input.baseUrl);
    } catch {
      throw new ProviderError(400, {
        message:
          "Use a public HTTP or HTTPS provider URL without credentials, query parameters or fragments.",
      });
    }
    const models = input.models.map((model) => ({
      ...model,
      reasoning: model.reasoningSource === "upstream" ? model.reasoning ?? true : true,
      reasoningSource: model.reasoningSource ?? "default" as const,
      capabilityVersion: 1 as const,
    }));
    // Validate against exactly the metadata used for probes, storage and Turns.
    // No request is sent while resolving capability references.
    for (const model of models) await this.previewThinkingOptions(input.api, model);
    return {
      id: existing?.id ?? "custom-probe",
      name: input.name,
      api: input.api,
      baseUrl,
      apiKey,
      models,
    };
  }
  private fingerprint(definition: CustomProviderDefinition) {
    return createHash("sha256")
      .update(JSON.stringify(definition))
      .digest("hex");
  }
  async discover(
    tenantId: string,
    input: Pick<ProviderInput, "id" | "api" | "baseUrl" | "apiKey">,
  ) {
    const definition = await this.definition(tenantId, {
      ...input,
      name: "Model discovery",
      models: [],
    });
    try {
      const data = await this.discoverModels(
        definition,
        providerFetch(definition.baseUrl),
      );
      return { data };
    } catch (error) {
      const { ModelDiscoveryError } = await import(
        "@open-managed-agents/adapter-pi-agent"
      );
      throw new ProviderError(422, {
        message:
          providerAddressError(error)?.message ??
          (error instanceof ModelDiscoveryError
            ? error.message
            : "Could not fetch models from this endpoint. Check the Base URL, protocol and API key."),
      });
    }
  }
  async test(tenantId: string, input: ProviderInput) {
    const definition = await this.definition(tenantId, input);
    const request = providerFetch(definition.baseUrl);
    let diagnostic: string | undefined;
    // Pi returns inference failures as AssistantMessages, dropping the original
    // fetch cause. Capture only Host-owned diagnostics at the transport boundary.
    const observedFetch: typeof fetch = async (url, init) => {
      diagnostic = undefined;
      try {
        const response = await request(url, init);
        if (!response.ok) {
          const { customProviderFailureMessage } = await import("@open-managed-agents/adapter-pi-agent");
          // providerFetch has already bounded and sanitized this body.
          diagnostic = customProviderFailureMessage(response.status, await response.clone().text());
        }
        return response;
      } catch (error) {
        diagnostic = providerAddressError(error)?.message;
        throw error;
      }
    };
    try {
      await this.probe(definition, observedFetch);
    } catch (error) {
      // Only our SDK helper's fixed message is safe to expose.
      const { customProviderFailureMessage } = await import("@open-managed-agents/adapter-pi-agent");
      const thinkingRejection = customProviderFailureMessage(400, "Unsupported thinking parameter");
      const message =
        error instanceof Error &&
        (error.message === thinkingRejection || definition.models.some(
          (model) =>
            error.message ===
            `Model ${model.id} did not complete a test request. Check the protocol, URL, API key and model access.`,
        ))
          ? error.message
          : "Provider test failed. Check the endpoint, protocol, API key and model access.";
      throw new ProviderError(422, { message: diagnostic ?? message });
    }
    const testedAt = new Date().toISOString();
    return {
      testedAt,
      verificationToken: this.secrets.seal(
        JSON.stringify({
          fingerprint: this.fingerprint(definition),
          testedAt,
          expires: Date.now() + 15 * 60_000,
        }),
        `verification:${tenantId}`,
      ),
    };
  }
  async save(
    tenantId: string,
    input: ProviderInput,
    verificationToken: string,
  ) {
    const definition = await this.definition(tenantId, input);
    let testedAt: string;
    try {
      const proof = JSON.parse(
        this.secrets.open(verificationToken, `verification:${tenantId}`),
      );
      if (
        proof.expires < Date.now() ||
        proof.fingerprint !== this.fingerprint(definition)
      )
        throw new Error("stale");
      testedAt = proof.testedAt;
    } catch {
      throw new ProviderError(400, {
        message:
          "Configuration changed or test expired. Test the selected models again before saving.",
      });
    }
    const { apiKey, ...config } = definition;
    const id = input.id ?? `custom-${randomUUID()}`;
    const record: ModelProviderRecord = {
      ...config,
      id,
      tenantId,
      testedAt,
      encryptedApiKey: this.secrets.seal(apiKey, `${tenantId}:${id}`),
    };
    await this.store.save(record);
    return publicProvider(record);
  }
  async thinkingOptions(tenantId: string, model: string, managed: (model: string) => Promise<import("@open-managed-agents/adapter-pi-agent").ThinkingOptions>) {
    const providerId = model.split("/")[0];
    if (!providerId.startsWith("custom-")) return managed(model);
    const record = await this.store.get(tenantId, providerId);
    if (!record) throw new ProviderError(404, { message: "Model provider not found" });
    const { encryptedApiKey: _key, tenantId: _tenant, testedAt: _tested, ...definition } = record;
    const { customThinkingOptions } = await import("@open-managed-agents/adapter-pi-agent");
    try {
      return await customThinkingOptions(model, definition);
    } catch {
      throw new ProviderError(422, { message: "Model capability configuration is unavailable or incompatible with this protocol. Select a valid capability reference or clear it." });
    }
  }

  /**
   * The thinking levels a model natively supports (#362): the raw list, never
   * the display `choices`, which fold equivalent provider efforts and would
   * reject a level the model accepts. Read-only: a custom provider is read from
   * this Tenant's stored metadata, without decrypting its key or calling out.
   */
  async supportedThinkingLevels(tenantId: string, model: string): Promise<string[]> {
    const providerId = model.split("/")[0];
    if (!providerId.startsWith("custom-")) {
      const { managedThinkingLevels } = await import("@open-managed-agents/adapter-pi-agent");
      return managedThinkingLevels(model);
    }
    const record = await this.store.get(tenantId, providerId);
    if (!record) throw new ProviderError(404, { message: "Model provider not found" });
    const { encryptedApiKey: _key, tenantId: _tenant, testedAt: _tested, ...definition } = record;
    const { customThinkingLevels } = await import("@open-managed-agents/adapter-pi-agent");
    return customThinkingLevels(model, definition);
  }

  configureRuntime(
    sessions: SessionStore,
  ): NonNullable<PiAgentAdapterOptions["configureModelRuntime"]> {
    return async (input, runtime) => {
      const providerId = input.agent.model.split("/")[0];
      if (!providerId.startsWith("custom-")) return;
      const session = await sessions.getById(input.sessionId);
      const record =
        session && (await this.store.get(session.tenantId, providerId));
      if (!record)
        throw new Error(
          "Custom model provider is unavailable for this Tenant.",
        );
      const {
        encryptedApiKey,
        tenantId,
        testedAt: _testedAt,
        ...config
      } = record;
      const { registerCustomProvider } = await import(
        "@open-managed-agents/adapter-pi-agent"
      );
      await registerCustomProvider(
        runtime,
        {
          ...config,
          apiKey: this.secrets.open(encryptedApiKey, `${tenantId}:${record.id}`),
        },
        providerFetch(record.baseUrl),
      );
    };
  }
}

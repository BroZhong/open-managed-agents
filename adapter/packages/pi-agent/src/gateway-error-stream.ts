import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
// The package root re-exports this class as a type only.
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** Translate gateway-specific codes into Pi's existing error vocabulary. */
function normalizeGatewayError(message: AssistantMessage): AssistantMessage {
  if (message.stopReason !== "error" || !message.errorMessage) return message;
  const error = message.errorMessage;
  // Account limits must win over HTTP 429 and any transient text in the body.
  // Pi itself treats every HTTP 413 as a request-size overflow.
  const category = /\bAccountQuotaExceeded\b/i.test(error) ? "Quota exceeded"
    : /\bstream_read_error\b/i.test(error) ? "Network error"
    : /\bservice temporarily unavailable\b/i.test(error) ? "Service unavailable"
    : undefined;
  return category ? { ...message, errorMessage: `${category}: ${error}` } : message;
}

/**
 * A pull-through view: no buffering, background pump or second retry loop.
 * Nothing is pushed, so the source stream's own response timing stands.
 */
class GatewayErrorStream extends AssistantMessageEventStream {
  constructor(private readonly source: AssistantMessageEventStream) {
    super();
  }

  override async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
    for await (const event of this.source) {
      yield event.type === "error"
        ? { ...event, error: normalizeGatewayError(event.error) }
        : event;
    }
  }

  override async result(): Promise<AssistantMessage> {
    return normalizeGatewayError(await this.source.result());
  }
}

/**
 * Public per-Agent stream hook; pi-ai remains unmodified. AgentSession owns
 * bounded retry, backoff, abort, context overflow and completed tool history.
 * Keep the original gateway text verbatim after a human-readable category.
 */
export function withGatewayErrors(streamFn: AgentSession["agent"]["streamFunction"]): AgentSession["agent"]["streamFunction"] {
  return async (model, context, options) =>
    new GatewayErrorStream(await streamFn(model, context, options));
}

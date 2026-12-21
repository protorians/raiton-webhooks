import {defineEvent, t} from "raiton/contracts"

const envelope = {
  eventId: t.string(),
  occurredAt: t.string(),
  tenantId: t.optional(t.string()),
  actorId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const WebhooksInstallationCompleted = defineEvent({
  name: "webhooks.installation.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const WebhooksStarted = defineEvent({
  name: "webhooks.started",
  version: 1,
  payload: t.object({
    ...envelope,
    capabilities: t.array(t.string()),
    adapter: t.string(),
  }),
})

export const WebhooksEndpointCreated = defineEvent({
  name: "webhooks.endpoint.created",
  version: 1,
  payload: t.object({
    ...envelope,
    endpointId: t.string(),
    ownerId: t.string(),
    status: t.string(),
  }),
})

export const WebhooksEndpointVerified = defineEvent({
  name: "webhooks.endpoint.verified",
  version: 1,
  payload: t.object({
    ...envelope,
    endpointId: t.string(),
    verifiedAt: t.string(),
  }),
})

export const WebhooksEndpointDisabled = defineEvent({
  name: "webhooks.endpoint.disabled",
  version: 1,
  payload: t.object({
    ...envelope,
    endpointId: t.string(),
    disabledAt: t.string(),
  }),
})

export const WebhooksSubscriptionCreated = defineEvent({
  name: "webhooks.subscription.created",
  version: 1,
  payload: t.object({
    ...envelope,
    subscriptionId: t.string(),
    endpointId: t.string(),
    eventTypes: t.array(t.string()),
  }),
})

export const WebhooksSecretRotated = defineEvent({
  name: "webhooks.secret.rotated",
  version: 1,
  payload: t.object({
    ...envelope,
    secretId: t.string(),
    endpointId: t.string(),
    version: t.number(),
    status: t.string(),
  }),
})

export const WebhooksDeliverySucceeded = defineEvent({
  name: "webhooks.delivery.succeeded",
  version: 1,
  payload: t.object({
    ...envelope,
    deliveryId: t.string(),
    endpointId: t.string(),
    eventId: t.string(),
    eventType: t.string(),
    attemptNumber: t.number(),
    responseCode: t.number(),
    latencyMs: t.number(),
  }),
})

export const WebhooksDeliveryFailed = defineEvent({
  name: "webhooks.delivery.failed",
  version: 1,
  payload: t.object({
    ...envelope,
    deliveryId: t.string(),
    endpointId: t.string(),
    eventId: t.string(),
    attemptNumber: t.number(),
    code: t.string(),
    message: t.string(),
    responseCode: t.optional(t.number()),
    nextAttemptAt: t.optional(t.string()),
  }),
})

export const WebhooksDeliveryDeadLettered = defineEvent({
  name: "webhooks.delivery.dead-lettered",
  version: 1,
  payload: t.object({
    ...envelope,
    deliveryId: t.string(),
    endpointId: t.string(),
    eventId: t.string(),
    attempts: t.number(),
    reason: t.string(),
  }),
})

export const WebhooksReplayRequested = defineEvent({
  name: "webhooks.replay.requested",
  version: 1,
  payload: t.object({
    ...envelope,
    replayId: t.string(),
    scope: t.string(),
    deliveryId: t.optional(t.string()),
    from: t.optional(t.string()),
    to: t.optional(t.string()),
  }),
})

export const WebhooksReplayCompleted = defineEvent({
  name: "webhooks.replay.completed",
  version: 1,
  payload: t.object({
    ...envelope,
    replayId: t.string(),
    scope: t.string(),
    processed: t.number(),
  }),
})

export const WebhooksSecurityRefused = defineEvent({
  name: "webhooks.security.refused",
  version: 1,
  payload: t.object({
    ...envelope,
    reason: t.string(),
    resourceType: t.optional(t.string()),
    resourceId: t.optional(t.string()),
    target: t.optional(t.string()),
  }),
})

export const WebhooksAuditRecorded = defineEvent({
  name: "webhooks.audit.recorded",
  version: 1,
  payload: t.object({
    ...envelope,
    auditId: t.string(),
    resourceType: t.string(),
    resourceId: t.string(),
    action: t.string(),
    decision: t.string(),
  }),
})

export const WEBHOOKS_EVENTS = {
  InstallationCompleted: WebhooksInstallationCompleted,
  Started: WebhooksStarted,
  EndpointCreated: WebhooksEndpointCreated,
  EndpointVerified: WebhooksEndpointVerified,
  EndpointDisabled: WebhooksEndpointDisabled,
  SubscriptionCreated: WebhooksSubscriptionCreated,
  SecretRotated: WebhooksSecretRotated,
  DeliverySucceeded: WebhooksDeliverySucceeded,
  DeliveryFailed: WebhooksDeliveryFailed,
  DeliveryDeadLettered: WebhooksDeliveryDeadLettered,
  ReplayRequested: WebhooksReplayRequested,
  ReplayCompleted: WebhooksReplayCompleted,
  SecurityRefused: WebhooksSecurityRefused,
  AuditRecorded: WebhooksAuditRecorded,
} as const

export interface PublishedWebhooksEvent {
  name: string
  version: number
  occurredAt: string
  payload: Record<string, unknown>
  metadata: {
    actorId?: string | null
    tenantId?: string | null
    correlationId?: string | null
  }
}

type EventListener = (event: PublishedWebhooksEvent) => void | Promise<void>

/**
 * Lifecycle event publisher. It publishes typed, timestamped envelopes to
 * local subscribers and never fails when no listener is registered. An
 * optional host publisher (for example Raiton's EventBus) receives the same
 * contract definition and payload.
 */
export class WebhooksEventPublisher {
  private readonly listeners = new Set<EventListener>()
  private readonly history: PublishedWebhooksEvent[] = []
  private host?: (definition: any, payload: any, metadata: any) => Promise<unknown>

  constructor(
    host?: (definition: any, payload: any, metadata: any) => Promise<unknown>,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {
    this.host = host
  }

  setHost(host: ((definition: any, payload: any, metadata: any) => Promise<unknown>) | undefined): this {
    this.host = host
    return this
  }

  on(listener: EventListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  published(): PublishedWebhooksEvent[] {
    return this.history.map(event => structuredClone(event))
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    metadata: {actorId?: string | null; tenantId?: string | null; correlationId?: string | null} = {},
  ): Promise<PublishedWebhooksEvent> {
    const occurredAt = this.clock()
    const event: PublishedWebhooksEvent = {
      name: definition.name,
      version: definition.version ?? 1,
      occurredAt,
      payload: sanitizeSecrets({...payload, occurredAt}),
      metadata: {...metadata},
    }
    this.history.push(event)
    for (const listener of this.listeners) {
      try {
        await listener(event)
      } catch {
        // A failing consumer never breaks the webhook transition.
      }
    }
    if (this.host) {
      try {
        await this.host(definition, event.payload, metadata)
      } catch {
        // The host bus outage is retried by the host; local consistency remains.
      }
    }
    return event
  }
}

const SECRET_KEY = /pass(word)?|token|secret|pin|api[-_]?key|authorization|cookie|credential|ciphertext|signing[-_]?key/i
const PII_KEY = /^(e-?mail|phone|phoneNumber|mobile|address|street|ssn|socialSecurity|iban|bankAccount|cardNumber|creditCard|passport|birthDate|dateOfBirth|fullName|firstName|lastName)$/i

export function sanitizeSecrets<T>(value: T): T {
  return sanitizeValue(value, SECRET_KEY)
}

export function sanitizeValue<T>(value: T, keyPattern: RegExp): T {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map(item => sanitizeValue(item, keyPattern)) as unknown as T
  if (typeof value !== "object") return value
  const output: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY.test(key) || PII_KEY.test(key) || keyPattern.test(key)) output[key] = "[redacted]"
    else output[key] = sanitizeValue(entry, keyPattern)
  }
  return output as T
}

/** Redact secrets and personal data before logging/emitting. */
export function sanitizePii<T>(value: T): T {
  return sanitizeValue(value, PII_KEY)
}

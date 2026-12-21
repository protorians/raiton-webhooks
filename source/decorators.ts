import "reflect-metadata"

const WEBHOOK_EVENT = Symbol.for("@raiton/webhooks:event-metadata")

export interface WebhookEventOptions {
  eventType: string
  description?: string
  contractVersion?: string
  schemaVersion?: string
  filter?: Record<string, unknown>
}

export interface WebhookEventMetadata extends WebhookEventOptions {
  property?: string
  target: string
}

function className(target: Function): string {
  return target?.name || "Anonymous"
}

function store(target: Function, metadata: WebhookEventMetadata): void {
  const existing = [...(Reflect.getMetadata(WEBHOOK_EVENT, target) ?? [])] as WebhookEventMetadata[]
  existing.push(metadata)
  Reflect.defineMetadata(WEBHOOK_EVENT, existing, target)
}

/**
 * Declare an event handled or emitted by a webhook-aware class or property.
 * Metadata only — it never registers a second event bus or duplicates routes.
 */
export function WebhookEvent(options: WebhookEventOptions): ClassDecorator & PropertyDecorator {
  const decorator = (target: object | Function, propertyKey?: string | symbol): void => {
    if (typeof target === "function") {
      store(target, {...options, target: className(target)})
      return
    }
    if (typeof propertyKey === "string") {
      const owner = (target as any).constructor as Function
      store(owner, {...options, property: propertyKey, target: className(owner)})
      return
    }
    store(target as any, {...options, target: className(target as any)})
  }
  return decorator as ClassDecorator & PropertyDecorator
}

export function webhookEventMetadata(target: Function): WebhookEventMetadata[] {
  return [...(Reflect.getMetadata(WEBHOOK_EVENT, target) ?? [])]
}

export interface WebhookSecretOptions {
  purpose: string
  sensitive?: boolean
}

/** Declare a property holding a masked secret reference (metadata only). */
export function WebhookSecret(options: WebhookSecretOptions): PropertyDecorator {
  return (target: object, propertyKey: string | symbol) => {
    if (typeof propertyKey !== "string") return
    const owner = target.constructor
    const existing = [...(Reflect.getMetadata(WEBHOOK_EVENT, owner) ?? [])] as WebhookEventMetadata[]
    existing.push({
      eventType: `secret:${options.purpose}`,
      property: propertyKey,
      target: className(owner),
      description: "Secret reference (masked in outputs)",
    })
    Reflect.defineMetadata(WEBHOOK_EVENT, existing, owner)
  }
}

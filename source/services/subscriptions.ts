import type {WebhooksKernel} from "../kernel.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "../errors.ts"
import type {
  Endpoint,
  Subscription,
  SubscriptionCreateInput,
  SubscriptionFilter,
  SubscriptionStatus,
  WebhooksOperationContext,
} from "../types.ts"

function getPath(source: unknown, path: string): {found: boolean; value: unknown} {
  const segments = path.split(".")
  let current: any = source
  for (const segment of segments) {
    if (current === null || current === undefined || typeof current !== "object" || !(segment in current)) {
      return {found: false, value: undefined}
    }
    current = current[segment]
  }
  return {found: true, value: current}
}

/** Match an event payload against a declared subscription filter. */
export function matchesSubscriptionFilter(payload: unknown, filter?: SubscriptionFilter | null): boolean {
  if (!filter || Object.keys(filter).length === 0) return true
  for (const [path, expected] of Object.entries(filter)) {
    if (expected === undefined) continue
    const {found, value} = getPath(payload, path)
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      const operators = expected as Record<string, unknown>
      if ("$exists" in operators) {
        if (Boolean(found) !== Boolean(operators.$exists)) return false
        continue
      }
      if ("$in" in operators) {
        if (!Array.isArray(operators.$in) || !operators.$in.includes(value)) return false
        continue
      }
      if ("$ne" in operators) {
        if (value === operators.$ne) return false
        continue
      }
      if ("$eq" in operators) {
        if (value !== operators.$eq) return false
        continue
      }
      if (JSON.stringify(value) !== JSON.stringify(operators)) return false
      continue
    }
    if (Array.isArray(expected)) {
      if (!Array.isArray(value) || JSON.stringify(value) !== JSON.stringify(expected)) return false
    } else if (!found || value !== expected) {
      return false
    }
  }
  return true
}

export interface IngestedWebhookEvent {
  id: string
  type: string
  version?: number
  occurredAt: string
  tenantId?: string | null
  payload: unknown
  contractVersion?: string
  schemaVersion?: string
}

export interface MatchingContext {
  tenantId: string | null
}

export class SubscriptionsService {
  constructor(private readonly kernel: WebhooksKernel) {}

  private assertCapability(): void {
    this.kernel.assertCapability("subscriptions")
  }

  private validateFilter(filter: unknown): SubscriptionFilter | null {
    if (filter === undefined || filter === null) return null
    if (typeof filter !== "object" || Array.isArray(filter)) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID, {
        field: "filter",
        message: "Le filtre doit être un objet.",
      })
    }
    const entries = Object.entries(filter as Record<string, unknown>)
    for (const [key, value] of entries) {
      if (!key.trim()) {
        throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID, {
          field: "filter",
          message: "Les clés de filtre doivent être non vides.",
        })
      }
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const operators = Object.keys(value as Record<string, unknown>)
        const allowed = ["$in", "$ne", "$eq", "$exists"]
        if (operators.some(operator => operator.startsWith("$") && !allowed.includes(operator))) {
          throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID, {
            field: `filter.${key}`,
            message: "Opérateur de filtre non supporté.",
          })
        }
      }
    }
    return {...(filter as Record<string, unknown>)}
  }

  private normalizeEventTypes(input: SubscriptionCreateInput): string[] {
    const values: string[] = []
    if (Array.isArray(input.eventTypes)) values.push(...input.eventTypes.map(String))
    if (typeof input.eventType === "string" && input.eventType.trim()) values.push(input.eventType)
    const unique = [...new Set(values.map(value => value.trim()).filter(Boolean))]
    if (unique.length === 0) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID, {
        field: "eventTypes",
        message: "Au moins un type d'événement est requis (ou \"*\").",
      })
    }
    for (const type of unique) {
      if (type.length > 200 || /[\s,]/.test(type)) {
        throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID, {
          field: "eventTypes",
          value: type,
          message: "Type d'événement invalide.",
        })
      }
    }
    return unique
  }

  async create(input: SubscriptionCreateInput, ctx: WebhooksOperationContext = {}): Promise<Subscription> {
    this.assertCapability()
    if (!input || typeof input !== "object" || typeof input.endpointId !== "string" || !input.endpointId.trim()) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID, {
        field: "endpointId",
        message: "endpointId requis.",
      })
    }
    const tenant = this.kernel.tenantOf(ctx)
    const endpoint = await this.kernel.adapter.endpoints.findById(input.endpointId)
    if (!endpoint || (endpoint.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId: input.endpointId})
    }
    const eventTypes = this.normalizeEventTypes(input)
    const filter = this.validateFilter(input.filter)
    const contractVersion = input.contractVersion === undefined ? null : String(input.contractVersion)
    const schemaVersion = input.schemaVersion === undefined ? null : String(input.schemaVersion)
    const count = await this.kernel.adapter.subscriptions.count({
      endpointId: endpoint.id,
      tenantId: tenant,
      status: "active",
    })
    if (count >= this.kernel.config.quotas.maxSubscriptionsPerEndpoint) {
      throw new WebhooksError(WEBHOOKS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "subscriptions",
        limit: this.kernel.config.quotas.maxSubscriptionsPerEndpoint,
        endpointId: endpoint.id,
        hint: "Augmentez quotas.maxSubscriptionsPerEndpoint ou supprimez un abonnement.",
      })
    }
    const subscription = await this.kernel.adapter.subscriptions.create({
      endpointId: endpoint.id,
      eventTypes,
      filter,
      contractVersion,
      schemaVersion,
      status: "active",
      disabledAt: null,
      disabledReason: null,
      tenantId: tenant,
    })
    await this.kernel.recordAudit("subscription", subscription.id, "subscription.create", "allow", ctx, {
      endpointId: endpoint.id,
      eventTypes,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksSubscriptionCreated, {
      eventId: crypto.randomUUID(),
      subscriptionId: subscription.id,
      endpointId: endpoint.id,
      eventTypes,
    }, ctx)
    return subscription
  }

  async list(filter: {endpointId?: string; eventType?: string; status?: SubscriptionStatus} = {}, ctx: WebhooksOperationContext = {}): Promise<Subscription[]> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const where: Partial<Subscription> = {tenantId: tenant}
    if (filter.endpointId) where.endpointId = filter.endpointId
    if (filter.status) where.status = filter.status
    const records = await this.kernel.adapter.subscriptions.findMany(where, {orderBy: "createdAt", order: "asc"})
    if (filter.eventType) {
      return records.filter(record => record.eventTypes.includes(filter.eventType!) || record.eventTypes.includes("*"))
    }
    return records
  }

  async get(id: string, ctx: WebhooksOperationContext = {}): Promise<Subscription> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.subscriptions.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    return record
  }

  async delete(id: string, ctx: WebhooksOperationContext = {}): Promise<{deleted: boolean; id: string}> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.subscriptions.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    const deleted = await this.kernel.adapter.subscriptions.delete(id)
    await this.kernel.recordAudit("subscription", id, "subscription.delete", "allow", ctx, {
      endpointId: record.endpointId,
    })
    return {deleted, id}
  }

  async setStatus(id: string, status: SubscriptionStatus, ctx: WebhooksOperationContext = {}, reason?: string): Promise<Subscription> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.subscriptions.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    }
    const updated = await this.kernel.adapter.subscriptions.update(id, {
      status,
      disabledAt: status === "disabled" ? this.kernel.iso() : null,
      disabledReason: status === "disabled" ? (reason ?? null) : null,
    })
    if (!updated) throw new WebhooksError(WEBHOOKS_ERRORS.SUBSCRIPTION_NOT_FOUND, {subscriptionId: id})
    await this.kernel.recordAudit("subscription", id, status === "disabled" ? "subscription.disable" : "subscription.enable", "allow", ctx, {
      reason: reason ?? null,
    })
    return updated
  }

  async disable(id: string, ctx: WebhooksOperationContext = {}, reason?: string): Promise<Subscription> {
    return this.setStatus(id, "disabled", ctx, reason)
  }

  async enable(id: string, ctx: WebhooksOperationContext = {}): Promise<Subscription> {
    return this.setStatus(id, "active", ctx)
  }

  /** Pure membership check used by delivery matching. */
  matches(subscription: Subscription, event: IngestedWebhookEvent): boolean {
    if (subscription.status !== "active") return false
    if ((subscription.tenantId ?? null) !== (event.tenantId ?? null)) return false
    const typeMatches = subscription.eventTypes.includes("*") || subscription.eventTypes.includes(event.type)
    if (!typeMatches) return false
    if (subscription.contractVersion && event.contractVersion && subscription.contractVersion !== event.contractVersion) {
      return false
    }
    if (subscription.schemaVersion && event.schemaVersion && subscription.schemaVersion !== event.schemaVersion) {
      return false
    }
    const payload = event.payload && typeof event.payload === "object" ? event.payload : {}
    const view = {
      ...(payload as Record<string, unknown>),
      eventId: event.id,
      eventType: event.type,
      tenantId: event.tenantId ?? null,
      contractVersion: event.contractVersion ?? null,
      schemaVersion: event.schemaVersion ?? null,
    }
    return matchesSubscriptionFilter(view, subscription.filter)
  }

  async matchingSubscriptions(event: IngestedWebhookEvent, ctx: WebhooksOperationContext = {}): Promise<Array<{subscription: Subscription; endpoint: Endpoint}>> {
    this.assertCapability()
    const tenant = event.tenantId ?? this.kernel.tenantOf(ctx)
    const subscriptions = await this.kernel.adapter.subscriptions.findMany({
      tenantId: tenant,
      status: "active",
    })
    const results: Array<{subscription: Subscription; endpoint: Endpoint}> = []
    for (const subscription of subscriptions) {
      if (!this.matches(subscription, {...event, tenantId: tenant})) continue
      const endpoint = await this.kernel.adapter.endpoints.findById(subscription.endpointId)
      if (!endpoint || (endpoint.tenantId ?? null) !== tenant) continue
      results.push({subscription, endpoint})
    }
    return results
  }

  /** Validate a subscription shape without persisting it. */
  validate(input: SubscriptionCreateInput): {valid: boolean; issues: string[]} {
    const issues: string[] = []
    if (!input || typeof input !== "object") return {valid: false, issues: ["subscription must be an object"]}
    if (!input.endpointId) issues.push("endpointId is required")
    try {
      this.normalizeEventTypes(input)
    } catch (error) {
      issues.push((error as Error).message)
    }
    try {
      this.validateFilter(input.filter)
    } catch (error) {
      issues.push((error as Error).message)
    }
    return {valid: issues.length === 0, issues}
  }
}

import crypto from "node:crypto"
import type {WebhooksKernel} from "../kernel.ts"
import {WEBHOOKS_ERRORS, WebhooksError, isWebhooksError} from "../errors.ts"
import {validateWebhookUrl, redactUrl} from "./endpoints.ts"
import type {IngestedWebhookEvent} from "./subscriptions.ts"
import type {
  Attempt,
  AttemptStatus,
  DeliveryLog,
  DeliveryStatus,
  Endpoint,
  EventDelivery,
  WebhookEventInput,
  WebhooksOperationContext,
  WebhooksTransportRequest,
  WebhooksTransportResponse,
} from "../types.ts"

export function buildEventBody(event: {
  id: string
  type: string
  version?: number | null
  occurredAt: string
  payload: unknown
}): string {
  return JSON.stringify({
    id: event.id,
    type: event.type,
    version: event.version ?? 1,
    occurredAt: event.occurredAt,
    data: event.payload ?? null,
  })
}

export function truncateSnippet(value: string | null | undefined, maxBytes: number): string | null {
  if (value === null || value === undefined) return null
  let text = String(value)
  text = text.replace(
    /(token|secret|password|authorization|cookie|api[-_]?key)("?\s*[:=]\s*"?)([^\s,"'}]+)/gi,
    "$1$2[redacted]",
  )
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]")
  const buffer = Buffer.from(text, "utf8")
  if (buffer.length <= maxBytes) return text
  return buffer.subarray(0, maxBytes).toString("utf8")
}

export async function defaultWebhooksTransport(request: WebhooksTransportRequest): Promise<WebhooksTransportResponse> {
  const fetchImpl = (globalThis as any).fetch
  if (typeof fetchImpl !== "function") {
    throw new Error("Aucune implémentation fetch disponible pour la livraison des webhooks.")
  }
  const response = await fetchImpl(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    signal: request.signal,
  })
  const body = await response.text()
  return {status: response.status, body}
}

export interface DeliveryPage {
  items: EventDelivery[]
  total: number
  limit: number
  offset: number
}

export interface DeliveryListFilter {
  endpointId?: string
  subscriptionId?: string
  eventId?: string
  eventType?: string
  status?: DeliveryStatus
  from?: string
  to?: string
}

export interface ProcessDeliveryOptions {
  at?: number
}

export class DeliveryService {
  constructor(private readonly kernel: WebhooksKernel) {}

  private assertCapability(): void {
    this.kernel.assertCapability("delivery")
  }

  private effectiveEventTenant(input: WebhookEventInput, ctx: WebhooksOperationContext): string | null {
    if (!this.kernel.config.multiTenant) return null
    const ctxTenant = ctx.tenantId ?? null
    const eventTenant = input.tenantId ?? ctxTenant
    if (!eventTenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.TENANT_FORBIDDEN, {
        hint: "En mode multi-tenant, l'événement doit porter un tenantId résolu côté serveur.",
      })
    }
    if (ctxTenant && input.tenantId && input.tenantId !== ctxTenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.TENANT_FORBIDDEN, {
        hint: "L'événement appartient à un autre tenant.",
      })
    }
    return eventTenant
  }

  private normalizeEvent(input: WebhookEventInput, ctx: WebhooksOperationContext): IngestedWebhookEvent {
    if (!input || typeof input !== "object") {
      throw new WebhooksError(WEBHOOKS_ERRORS.DELIVERY_INVALID, {field: "event", message: "Événement requis."})
    }
    const id = String(input.id ?? input.eventId ?? crypto.randomUUID())
    const type = String(input.type ?? input.name ?? "").trim()
    if (!type) {
      throw new WebhooksError(WEBHOOKS_ERRORS.DELIVERY_INVALID, {
        field: "type",
        message: "Le type d'événement est requis.",
      })
    }
    const payload = input.payload ?? {}
    const serialized = JSON.stringify(payload ?? null)
    if (Buffer.byteLength(serialized, "utf8") > this.kernel.config.quotas.maxPayloadBytes) {
      throw new WebhooksError(WEBHOOKS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "payload",
        limit: this.kernel.config.quotas.maxPayloadBytes,
        hint: "Réduisez la taille de la charge utile ou augmentez quotas.maxPayloadBytes.",
      })
    }
    const occurredAt = input.occurredAt ? new Date(input.occurredAt).toISOString() : this.kernel.iso()
    const tenantId = this.effectiveEventTenant(input, ctx)
    return {
      id,
      type,
      version: input.version,
      occurredAt,
      tenantId,
      payload,
      contractVersion: input.contractVersion,
      schemaVersion: input.schemaVersion,
    }
  }

  async ingestEvent(input: WebhookEventInput, ctx: WebhooksOperationContext = {}): Promise<{eventId: string; deliveries: EventDelivery[]}> {
    this.assertCapability()
    const event = this.normalizeEvent(input, ctx)
    const matches = await this.kernel.subscriptions.matchingSubscriptions(event, ctx)
    const candidates = matches.filter(match => match.endpoint.status === "active" && match.endpoint.verified)
    const now = this.kernel.now()
    const nowIso = this.kernel.iso(now)
    const deliveries: EventDelivery[] = []
    const tenant = event.tenantId ?? null
    const dayStart = new Date(now)
    dayStart.setUTCHours(0, 0, 0, 0)
    const createdToday = (await this.kernel.adapter.deliveries.findMany({tenantId: tenant}))
      .filter(delivery => Date.parse(delivery.createdAt) >= dayStart.getTime() && !delivery.replayOf).length
    let newCount = 0
    for (const {subscription, endpoint} of candidates) {
      const dedupeKey = `${tenant ?? "global"}:${endpoint.id}:${event.id}`
      const existing = await this.kernel.adapter.deliveries.findOne({dedupeKey})
      if (existing) {
        deliveries.push(existing)
        continue
      }
      if (createdToday + newCount >= this.kernel.config.quotas.maxDeliveriesPerDay) {
        throw new WebhooksError(WEBHOOKS_ERRORS.QUOTA_EXCEEDED, {
          dimension: "deliveries",
          limit: this.kernel.config.quotas.maxDeliveriesPerDay,
          hint: "Augmentez quotas.maxDeliveriesPerDay ou attendez le prochain jour.",
        })
      }
      newCount += 1
      const body = buildEventBody({
        id: event.id,
        type: event.type,
        version: event.version,
        occurredAt: event.occurredAt,
        payload: event.payload,
      })
      const delivery = await this.kernel.adapter.deliveries.create({
        eventId: event.id,
        eventType: event.type,
        eventVersion: event.version ?? null,
        eventOccurredAt: event.occurredAt,
        endpointId: endpoint.id,
        subscriptionId: subscription.id,
        payload: event.payload,
        body,
        idempotencyKey: dedupeKey,
        dedupeKey,
        status: "pending",
        attemptCount: 0,
        maxAttempts: this.kernel.config.delivery.maxAttempts,
        nextAttemptAt: nowIso,
        lastAttemptAt: null,
        lastStatusCode: null,
        lastError: null,
        deliveredAt: null,
        deadLetteredAt: null,
        replayOf: null,
        replayId: null,
        correlationId: ctx.correlationId ?? null,
        actorId: ctx.actorId ?? null,
        tenantId: tenant,
      })
      deliveries.push(delivery)
    }
    return {eventId: event.id, deliveries}
  }

  async deliverEvent(input: WebhookEventInput, ctx: WebhooksOperationContext = {}): Promise<{eventId: string; deliveries: EventDelivery[]}> {
    this.assertCapability()
    const result = await this.ingestEvent(input, ctx)
    const processed: EventDelivery[] = []
    for (const delivery of result.deliveries) {
      if (delivery.status === "pending" || delivery.status === "retrying") {
        processed.push(await this.processDelivery(delivery.id, ctx))
      } else {
        processed.push(delivery)
      }
    }
    return {eventId: result.eventId, deliveries: processed}
  }

  async processDue(ctx: WebhooksOperationContext = {}, options: {limit?: number; at?: number} = {}): Promise<EventDelivery[]> {
    this.assertCapability()
    const at = options.at ?? this.kernel.now()
    const where: Partial<EventDelivery> = {}
    if (this.kernel.config.multiTenant && ctx.tenantId) where.tenantId = ctx.tenantId
    const all = await this.kernel.adapter.deliveries.findMany(where)
    const due = all
      .filter(delivery => (delivery.status === "pending" || delivery.status === "retrying")
        && (!delivery.nextAttemptAt || Date.parse(delivery.nextAttemptAt) <= at))
      .sort((left, right) => {
        const a = left.nextAttemptAt ? Date.parse(left.nextAttemptAt) : 0
        const b = right.nextAttemptAt ? Date.parse(right.nextAttemptAt) : 0
        if (a !== b) return a - b
        return left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : 0
      })
    const limit = Math.max(1, options.limit ?? this.kernel.config.delivery.batchSize)
    const results: EventDelivery[] = []
    for (const delivery of due.slice(0, limit)) {
      results.push(await this.processDelivery(delivery.id, ctx, {at}))
    }
    return results
  }

  private async updateDeliveryLog(
    delivery: EventDelivery,
    outcome: {status: "succeeded" | "failed"; deadLettered?: boolean; retried?: boolean; latencyMs: number},
    at: number,
  ): Promise<void> {
    const date = new Date(at)
    date.setUTCHours(0, 0, 0, 0)
    const periodStart = date.toISOString()
    const periodEnd = new Date(date.getTime() + 86_400_000).toISOString()
    const existing = await this.kernel.adapter.deliveryLogs.findOne({
      endpointId: delivery.endpointId,
      tenantId: delivery.tenantId ?? null,
      periodStart,
    })
    const succeededDelta = outcome.status === "succeeded" ? 1 : 0
    const failedDelta = outcome.status === "failed" ? 1 : 0
    const deadDelta = outcome.deadLettered ? 1 : 0
    const retriedDelta = outcome.retried ? 1 : 0
    if (existing) {
      await this.kernel.adapter.deliveryLogs.update(existing.id, {
        total: existing.total + 1,
        succeeded: existing.succeeded + succeededDelta,
        failed: existing.failed + failedDelta,
        deadLettered: existing.deadLettered + deadDelta,
        retried: existing.retried + retriedDelta,
        totalLatencyMs: existing.totalLatencyMs + outcome.latencyMs,
        maxLatencyMs: Math.max(existing.maxLatencyMs, outcome.latencyMs),
      } satisfies Partial<DeliveryLog>)
    } else {
      await this.kernel.adapter.deliveryLogs.create({
        endpointId: delivery.endpointId,
        period: "day",
        periodStart,
        periodEnd,
        total: 1,
        succeeded: succeededDelta,
        failed: failedDelta,
        deadLettered: deadDelta,
        retried: retriedDelta,
        totalLatencyMs: outcome.latencyMs,
        maxLatencyMs: outcome.latencyMs,
        tenantId: delivery.tenantId ?? null,
      })
    }
  }

  private backoffFor(attemptNumber: number): number {
    const config = this.kernel.config.delivery
    const raw = config.backoffMs * Math.pow(config.backoffMultiplier, Math.max(0, attemptNumber - 1))
    return Math.min(config.maxBackoffMs, Math.round(raw))
  }

  private async createAttempt(input: Omit<Attempt, "id" | "createdAt" | "updatedAt">): Promise<Attempt> {
    return this.kernel.adapter.attempts.create(input)
  }

  private async deadLetter(
    delivery: EventDelivery,
    endpoint: Endpoint,
    input: {
      attemptStatus: AttemptStatus
      code: string
      message: string
      responseCode?: number | null
      responseBodySnippet?: string | null
      latencyMs: number
      at: number
      attemptNumber: number
    },
    ctx: WebhooksOperationContext,
  ): Promise<EventDelivery> {
    const nowIso = this.kernel.iso(input.at)
    const updated = await this.kernel.adapter.deliveries.update(delivery.id, {
      status: "dead-letter",
      attemptCount: input.attemptNumber,
      lastAttemptAt: nowIso,
      lastStatusCode: input.responseCode ?? null,
      lastError: input.code,
      nextAttemptAt: null,
      deadLetteredAt: nowIso,
    })
    const attempt = await this.createAttempt({
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      eventId: delivery.eventId,
      attemptNumber: input.attemptNumber,
      status: input.attemptStatus,
      startedAt: this.kernel.iso(input.at - input.latencyMs),
      finishedAt: nowIso,
      latencyMs: input.latencyMs,
      responseCode: input.responseCode ?? null,
      responseBodySnippet: input.responseBodySnippet ?? null,
      error: {code: input.code, message: input.message},
      nextAttemptAt: null,
      correlationId: ctx.correlationId ?? delivery.correlationId ?? null,
      tenantId: delivery.tenantId ?? null,
    })
    await this.updateDeliveryLog(delivery, {
      status: "failed",
      deadLettered: true,
      latencyMs: input.latencyMs,
    }, input.at)
    await this.kernel.recordAudit("delivery", delivery.id, "delivery.dead-lettered", "allow", ctx, {
      endpointId: endpoint.id,
      attempt: input.attemptNumber,
      code: input.code,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksDeliveryFailed, {
      eventId: crypto.randomUUID(),
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      eventIdOriginal: delivery.eventId,
      attemptNumber: input.attemptNumber,
      code: input.code,
      message: input.message,
      ...(input.responseCode !== undefined && input.responseCode !== null ? {responseCode: input.responseCode} : {}),
    } as Record<string, unknown>, ctx)
    await this.kernel.publish(this.kernel.eventsModule.WebhooksDeliveryDeadLettered, {
      eventId: crypto.randomUUID(),
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      eventIdOriginal: delivery.eventId,
      attempts: input.attemptNumber,
      reason: input.code,
    } as Record<string, unknown>, ctx)
    await this.kernel.notify("delivery.dead-lettered", {
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      tenantId: delivery.tenantId ?? null,
      message: `Livraison ${delivery.id} en DLQ (${input.code}).`,
      details: {attempt: input.attemptNumber, attemptId: attempt.id},
    })
    return updated ?? delivery
  }

  async processDelivery(
    deliveryId: string,
    ctx: WebhooksOperationContext = {},
    options: ProcessDeliveryOptions = {},
  ): Promise<EventDelivery> {
    this.assertCapability()
    const delivery = await this.kernel.adapter.deliveries.findById(deliveryId)
    if (!delivery) throw new WebhooksError(WEBHOOKS_ERRORS.DELIVERY_NOT_FOUND, {deliveryId})
    if (delivery.status === "succeeded" || delivery.status === "dead-letter" || delivery.status === "cancelled") {
      return delivery
    }
    const at = options.at ?? this.kernel.now()
    const nowIso = this.kernel.iso(at)
    const endpoint = await this.kernel.adapter.endpoints.findById(delivery.endpointId)
    if (!endpoint || (endpoint.tenantId ?? null) !== (delivery.tenantId ?? null)) {
      return this.deadLetter(delivery, endpoint ?? ({
        id: delivery.endpointId,
      } as Endpoint), {
        attemptStatus: "blocked",
        code: "endpoint_missing",
        message: "Endpoint introuvable pour cette livraison.",
        latencyMs: 0,
        at,
        attemptNumber: delivery.attemptCount + 1,
      }, ctx)
    }
    if (endpoint.status !== "active" || !endpoint.verified) {
      return this.deadLetter(delivery, endpoint, {
        attemptStatus: "blocked",
        code: endpoint.status === "disabled" ? "endpoint_disabled" : "endpoint_unverified",
        message: "Endpoint désactivé ou non vérifié.",
        latencyMs: 0,
        at,
        attemptNumber: delivery.attemptCount + 1,
      }, ctx)
    }
    try {
      await validateWebhookUrl(endpoint.url, {
        config: this.kernel.config,
        policy: endpoint.securityPolicy,
        resolveHost: this.kernel.dnsLookup,
      })
    } catch (error) {
      if (isWebhooksError(error)) {
        await this.kernel.securityRefused(String(error.details?.reason ?? "ssrf_blocked"), ctx, {
          target: redactUrl(endpoint.url),
          resourceType: "endpoint",
          resourceId: endpoint.id,
          details: error.details,
        })
        return this.deadLetter(delivery, endpoint, {
          attemptStatus: "blocked",
          code: error.code,
          message: error.message,
          latencyMs: 0,
          at,
          attemptNumber: delivery.attemptCount + 1,
        }, ctx)
      }
      throw error
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": this.kernel.config.delivery.userAgent,
      "X-Raiton-Event": delivery.eventType,
      "X-Raiton-Id": delivery.idempotencyKey,
      "X-Raiton-Delivery": delivery.id,
    }
    if (this.kernel.config.capabilities.includes("signing")) {
      try {
        const signingHeaders = await this.kernel.signing.signDeliveryHeaders(
          endpoint.id,
          delivery.tenantId ?? null,
          {
            deliveryId: delivery.idempotencyKey,
            eventType: delivery.eventType,
            body: delivery.body,
            at,
          },
        )
        Object.assign(headers, signingHeaders)
      } catch (error) {
        const code = isWebhooksError(error) ? error.code : "signing_failed"
        const message = (error as Error)?.message ?? String(error)
        return this.failAttempt(delivery, endpoint, {
          attemptStatus: "failed",
          code,
          message,
          latencyMs: 0,
          at,
        }, ctx)
      }
    }

    const transport = this.kernel.transport ?? defaultWebhooksTransport
    const controller = new AbortController()
    const timeoutMs = this.kernel.config.delivery.timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const startedAt = this.kernel.now()
    let response: WebhooksTransportResponse | null = null
    let failure: {code: string; message: string; timeout: boolean} | null = null
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(Object.assign(new Error(`Délai de livraison dépassé (${timeoutMs} ms).`), {code: "timeout"}))
        }, timeoutMs)
      })
      response = await Promise.race([
        transport({
          url: endpoint.url,
          method: "POST",
          headers,
          body: delivery.body,
          timeoutMs,
          signal: controller.signal,
        }),
        timeoutPromise,
      ])
    } catch (error: any) {
      const isTimeout = error?.code === "timeout" || error?.name === "AbortError" || controller.signal.aborted
      failure = {
        code: isTimeout ? "timeout" : "network_error",
        message: error?.message ?? String(error),
        timeout: isTimeout,
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
    const latencyMs = Math.max(0, this.kernel.now() - startedAt)
    const snippet = truncateSnippet(response?.body ?? null, this.kernel.config.delivery.responseSnippetBytes)

    if (!failure && response && response.status >= 200 && response.status < 300) {
      const attemptNumber = delivery.attemptCount + 1
      const updated = await this.kernel.adapter.deliveries.update(delivery.id, {
        status: "succeeded",
        attemptCount: attemptNumber,
        lastAttemptAt: nowIso,
        lastStatusCode: response.status,
        lastError: null,
        nextAttemptAt: null,
        deliveredAt: nowIso,
      })
      const attempt = await this.createAttempt({
        deliveryId: delivery.id,
        endpointId: delivery.endpointId,
        eventId: delivery.eventId,
        attemptNumber,
        status: "succeeded",
        startedAt: this.kernel.iso(startedAt),
        finishedAt: nowIso,
        latencyMs,
        responseCode: response.status,
        responseBodySnippet: snippet,
        error: null,
        nextAttemptAt: null,
        correlationId: ctx.correlationId ?? delivery.correlationId ?? null,
        tenantId: delivery.tenantId ?? null,
      })
      await this.updateDeliveryLog(delivery, {status: "succeeded", latencyMs}, at)
      await this.kernel.recordAudit("delivery", delivery.id, "delivery.succeeded", "allow", ctx, {
        endpointId: delivery.endpointId,
        attempt: attemptNumber,
        responseCode: response.status,
        attemptId: attempt.id,
      })
      await this.kernel.publish(this.kernel.eventsModule.WebhooksDeliverySucceeded, {
        eventId: crypto.randomUUID(),
        deliveryId: delivery.id,
        endpointId: delivery.endpointId,
        eventIdOriginal: delivery.eventId,
        eventType: delivery.eventType,
        attemptNumber,
        responseCode: response.status,
        latencyMs,
      } as Record<string, unknown>, ctx)
      return updated ?? delivery
    }

    if (!failure && response && response.status === 410) {
      const subscription = await this.kernel.adapter.subscriptions.findById(delivery.subscriptionId)
      if (subscription && subscription.status === "active") {
        await this.kernel.adapter.subscriptions.update(subscription.id, {
          status: "disabled",
          disabledAt: nowIso,
          disabledReason: "gone_410",
        })
        await this.kernel.recordAudit("subscription", subscription.id, "subscription.disable", "allow", ctx, {
          endpointId: endpoint.id,
          reason: "gone_410",
          deliveryId: delivery.id,
        })
      }
      return this.deadLetter(delivery, endpoint, {
        attemptStatus: "failed",
        code: "http_410",
        message: "Endpoint a répondu 410 Gone ; l'abonnement est désactivé.",
        responseCode: 410,
        responseBodySnippet: snippet,
        latencyMs,
        at,
        attemptNumber: delivery.attemptCount + 1,
      }, ctx)
    }

    const responseCode = response?.status ?? null
    const code = failure ? failure.code : `http_${responseCode}`
    const message = failure ? failure.message : `Réponse HTTP ${responseCode}.`
    return this.failAttempt(delivery, endpoint, {
      attemptStatus: failure?.timeout ? "timeout" : "failed",
      code,
      message,
      responseCode,
      responseBodySnippet: snippet,
      latencyMs,
      at,
    }, ctx)
  }

  private async failAttempt(
    delivery: EventDelivery,
    endpoint: Endpoint,
    input: {
      attemptStatus: AttemptStatus
      code: string
      message: string
      responseCode?: number | null
      responseBodySnippet?: string | null
      latencyMs: number
      at: number
    },
    ctx: WebhooksOperationContext,
  ): Promise<EventDelivery> {
    const attemptNumber = delivery.attemptCount + 1
    const maxAttempts = delivery.maxAttempts > 0 ? delivery.maxAttempts : this.kernel.config.delivery.maxAttempts
    const exhausted = attemptNumber >= maxAttempts
    if (exhausted) {
      return this.deadLetter(delivery, endpoint, {
        attemptStatus: input.attemptStatus,
        code: input.code,
        message: input.message,
        responseCode: input.responseCode ?? null,
        responseBodySnippet: input.responseBodySnippet ?? null,
        latencyMs: input.latencyMs,
        at: input.at,
        attemptNumber,
      }, ctx)
    }
    const nextAttemptAt = this.kernel.iso(input.at + this.backoffFor(attemptNumber))
    const nowIso = this.kernel.iso(input.at)
    const updated = await this.kernel.adapter.deliveries.update(delivery.id, {
      status: "retrying",
      attemptCount: attemptNumber,
      lastAttemptAt: nowIso,
      lastStatusCode: input.responseCode ?? null,
      lastError: input.code,
      nextAttemptAt,
    })
    await this.createAttempt({
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      eventId: delivery.eventId,
      attemptNumber,
      status: input.attemptStatus,
      startedAt: this.kernel.iso(input.at - input.latencyMs),
      finishedAt: nowIso,
      latencyMs: input.latencyMs,
      responseCode: input.responseCode ?? null,
      responseBodySnippet: input.responseBodySnippet ?? null,
      error: {code: input.code, message: input.message},
      nextAttemptAt,
      correlationId: ctx.correlationId ?? delivery.correlationId ?? null,
      tenantId: delivery.tenantId ?? null,
    })
    await this.updateDeliveryLog(delivery, {status: "failed", retried: true, latencyMs: input.latencyMs}, input.at)
    await this.kernel.recordAudit("delivery", delivery.id, "delivery.failed", "allow", ctx, {
      endpointId: delivery.endpointId,
      attempt: attemptNumber,
      code: input.code,
      nextAttemptAt,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksDeliveryFailed, {
      eventId: crypto.randomUUID(),
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      eventIdOriginal: delivery.eventId,
      attemptNumber,
      code: input.code,
      message: input.message,
      ...(input.responseCode !== undefined && input.responseCode !== null ? {responseCode: input.responseCode} : {}),
      nextAttemptAt,
    } as Record<string, unknown>, ctx)
    return updated ?? delivery
  }

  async list(filter: DeliveryListFilter = {}, ctx: WebhooksOperationContext = {}): Promise<DeliveryPage> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const where: Partial<EventDelivery> = {tenantId: tenant}
    if (filter.endpointId) where.endpointId = filter.endpointId
    if (filter.subscriptionId) where.subscriptionId = filter.subscriptionId
    if (filter.eventId) where.eventId = filter.eventId
    if (filter.eventType) where.eventType = filter.eventType
    if (filter.status) where.status = filter.status
    let items = await this.kernel.adapter.deliveries.findMany(where, {orderBy: "createdAt", order: "desc"})
    if (filter.from) {
      const from = Date.parse(filter.from)
      if (Number.isFinite(from)) items = items.filter(item => Date.parse(item.eventOccurredAt) >= from || Date.parse(item.createdAt) >= from)
    }
    if (filter.to) {
      const to = Date.parse(filter.to)
      if (Number.isFinite(to)) items = items.filter(item => Date.parse(item.eventOccurredAt) <= to || Date.parse(item.createdAt) <= to)
    }
    const limit = Math.min(200, Math.max(1, Number((filter as any).limit ?? 50)))
    const offset = Math.max(0, Number((filter as any).offset ?? 0))
    return {items: items.slice(offset, offset + limit), total: items.length, limit, offset}
  }

  async get(id: string, ctx: WebhooksOperationContext = {}): Promise<EventDelivery> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.deliveries.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.DELIVERY_NOT_FOUND, {deliveryId: id})
    }
    return record
  }

  async createReplayedDelivery(original: EventDelivery, replayId: string, ctx: WebhooksOperationContext = {}): Promise<EventDelivery> {
    const nowIso = this.kernel.iso()
    return this.kernel.adapter.deliveries.create({
      eventId: original.eventId,
      eventType: original.eventType,
      eventVersion: original.eventVersion ?? null,
      eventOccurredAt: original.eventOccurredAt,
      endpointId: original.endpointId,
      subscriptionId: original.subscriptionId,
      payload: original.payload,
      body: original.body,
      idempotencyKey: original.idempotencyKey,
      dedupeKey: `replay:${replayId}:${original.id}`,
      status: "pending",
      attemptCount: 0,
      maxAttempts: original.maxAttempts || this.kernel.config.delivery.maxAttempts,
      nextAttemptAt: nowIso,
      lastAttemptAt: null,
      lastStatusCode: null,
      lastError: null,
      deliveredAt: null,
      deadLetteredAt: null,
      replayOf: original.id,
      replayId,
      correlationId: ctx.correlationId ?? original.correlationId ?? null,
      actorId: ctx.actorId ?? null,
      tenantId: original.tenantId ?? null,
    })
  }
}

import crypto from "node:crypto"
import type {WebhooksKernel} from "../kernel.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "../errors.ts"
import type {
  Endpoint,
  EventDelivery,
  Replay,
  ReplayInput,
  WebhooksOperationContext,
} from "../types.ts"

export interface ReplayResult {
  replay: Replay | null
  deliveries: EventDelivery[]
  dryRun?: boolean
  plannedDeliveryIds?: string[]
}

export interface ReplayListPage {
  items: Replay[]
  total: number
  limit: number
  offset: number
}

function isConfirmed(input: ReplayInput): boolean {
  if (input.confirm === true) return true
  if (typeof input.guard === "string") {
    return ["confirm", "yes", "replay"].includes(input.guard.trim().toLowerCase())
  }
  return false
}

export class ReplayService {
  constructor(private readonly kernel: WebhooksKernel) {}

  private assertCapability(): void {
    this.kernel.assertCapability("replay")
  }

  private dayStart(now: number): number {
    const date = new Date(now)
    date.setUTCHours(0, 0, 0, 0)
    return date.getTime()
  }

  private async replaysToday(tenant: string | null, now: number): Promise<number> {
    const start = this.dayStart(now)
    const replays = await this.kernel.adapter.replays.findMany({tenantId: tenant})
    return replays.filter(replay => Date.parse(replay.requestedAt) >= start).length
  }

  private async assertQuota(tenant: string | null, now: number, requested: number): Promise<void> {
    const limit = this.kernel.config.quotas.maxReplayPerDay
    const used = await this.replaysToday(tenant, now)
    if (used + requested > limit) {
      throw new WebhooksError(WEBHOOKS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "replay",
        limit,
        requested,
        used,
        hint: "Augmentez quotas.maxReplayPerDay ou attendez le prochain jour.",
      })
    }
  }

  private async assertEndpointReplayable(endpointId: string, tenant: string | null, subscriptionId?: string): Promise<Endpoint> {
    const endpoint = await this.kernel.adapter.endpoints.findById(endpointId)
    if (!endpoint || (endpoint.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_REFUSED, {reason: "endpoint_unavailable", endpointId})
    }
    if (endpoint.status === "disabled") {
      throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_REFUSED, {reason: "endpoint_disabled", endpointId})
    }
    if (!endpoint.verified) {
      throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_REFUSED, {reason: "endpoint_unverified", endpointId})
    }
    if (subscriptionId) {
      const subscription = await this.kernel.adapter.subscriptions.findById(subscriptionId)
      if (!subscription || (subscription.tenantId ?? null) !== tenant) {
        throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_REFUSED, {reason: "subscription_unavailable", endpointId})
      }
      if (subscription.status === "disabled") {
        throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_REFUSED, {reason: "subscription_disabled", endpointId})
      }
    }
    return endpoint
  }

  private async refuseGuard(
    resourceId: string,
    ctx: WebhooksOperationContext,
    reason = "replay_guard_required",
  ): Promise<never> {
    await this.kernel.recordAudit("replay", resourceId, "replay.request", "deny", ctx, {reason})
    await this.kernel.publish(this.kernel.eventsModule.WebhooksSecurityRefused, {
      eventId: crypto.randomUUID(),
      reason,
      resourceType: "replay",
      resourceId,
    }, ctx)
    throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_GUARD_REQUIRED, {
      reason,
      hint: "Passez confirm=true ou guard=\"confirm\" pour confirmer le rejeu.",
    })
  }

  async replay(input: ReplayInput, ctx: WebhooksOperationContext = {}): Promise<ReplayResult> {
    this.assertCapability()
    if (!input || typeof input !== "object") {
      throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {field: "replay", message: "Demande de rejeu requise."})
    }
    if (input.scope === "range") {
      return this.replayRange(input, ctx)
    }
    return this.replayDelivery(input, ctx)
  }

  async replayDelivery(input: Extract<ReplayInput, {deliveryId: string}>, ctx: WebhooksOperationContext = {}): Promise<ReplayResult> {
    this.assertCapability()
    const deliveryId = input.deliveryId
    if (!deliveryId) {
      throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {
        field: "deliveryId",
        message: "deliveryId requis pour un rejeu ciblé.",
      })
    }
    const tenant = this.kernel.tenantOf(ctx)
    const original = await this.kernel.adapter.deliveries.findById(deliveryId)
    if (!original || (original.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.DELIVERY_NOT_FOUND, {deliveryId})
    }
    await this.assertEndpointReplayable(original.endpointId, tenant, original.subscriptionId)
    const now = this.kernel.now()
    if (!input.dryRun) await this.assertQuota(tenant, now, 1)
    if (input.dryRun) {
      return {replay: null, deliveries: [], dryRun: true, plannedDeliveryIds: [original.id]}
    }
    if (this.kernel.config.replay.requireConfirmation && !isConfirmed(input)) {
      await this.refuseGuard(original.id, ctx)
    }
    const guard = input.guard ?? (input.confirm ? "confirm" : "none")
    const replay = await this.kernel.adapter.replays.create({
      scope: "delivery",
      deliveryId: original.id,
      from: null,
      to: null,
      eventType: null,
      endpointId: original.endpointId,
      actorId: ctx.actorId ?? null,
      correlationId: ctx.correlationId ?? null,
      status: "pending",
      guard,
      reason: input.reason ?? null,
      requestedAt: this.kernel.iso(now),
      completedAt: null,
      processed: 0,
      createdDeliveryIds: [],
      tenantId: tenant,
    })
    await this.kernel.recordAudit("replay", replay.id, "replay.requested", "allow", ctx, {
      deliveryId: original.id,
      endpointId: original.endpointId,
      scope: "delivery",
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksReplayRequested, {
      eventId: crypto.randomUUID(),
      replayId: replay.id,
      scope: "delivery",
      deliveryId: original.id,
    }, ctx)
    const replayed = await this.kernel.delivery.createReplayedDelivery(original, replay.id, ctx)
    const processed = await this.kernel.delivery.processDelivery(replayed.id, ctx)
    const completed = await this.kernel.adapter.replays.update(replay.id, {
      status: "completed",
      completedAt: this.kernel.iso(),
      processed: 1,
      createdDeliveryIds: [replayed.id],
    })
    await this.kernel.recordAudit("replay", replay.id, "replay.completed", "allow", ctx, {
      deliveryId: original.id,
      createdDeliveryIds: [replayed.id],
      status: processed.status,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksReplayCompleted, {
      eventId: crypto.randomUUID(),
      replayId: replay.id,
      scope: "delivery",
      processed: 1,
    }, ctx)
    return {replay: completed ?? replay, deliveries: [processed]}
  }

  async replayRange(input: Extract<ReplayInput, {scope: "range"}>, ctx: WebhooksOperationContext = {}): Promise<ReplayResult> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const now = this.kernel.now()
    if (!input.from && !input.to && !input.eventType && !input.endpointId) {
      throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {
        field: "range",
        message: "Un rejeu de plage exige from, to, eventType ou endpointId.",
      })
    }
    const fromMs = input.from ? Date.parse(input.from) : null
    const toMs = input.to ? Date.parse(input.to) : null
    if (input.from && (!Number.isFinite(fromMs) || Number.isNaN(fromMs))) {
      throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {field: "from", message: "Date ISO invalide."})
    }
    if (input.to && (!Number.isFinite(toMs) || Number.isNaN(toMs))) {
      throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {field: "to", message: "Date ISO invalide."})
    }
    if (fromMs !== null && toMs !== null) {
      if (fromMs > toMs) {
        throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {
          field: "range",
          message: "from doit précéder to.",
        })
      }
      if (toMs - fromMs > this.kernel.config.replay.maxRangeDays * 86_400_000) {
        throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_LIMIT, {
          dimension: "rangeDays",
          limit: this.kernel.config.replay.maxRangeDays,
          hint: "Réduisez la plage ou augmentez replay.maxRangeDays.",
        })
      }
    }
    const where: Partial<EventDelivery> = {tenantId: tenant}
    if (input.endpointId) where.endpointId = input.endpointId
    if (input.eventType) where.eventType = input.eventType
    let selected = await this.kernel.adapter.deliveries.findMany(where, {orderBy: "eventOccurredAt", order: "asc"})
    selected = selected.filter(delivery => {
      if (delivery.replayOf) return false
      const occurred = Date.parse(delivery.eventOccurredAt)
      const created = Date.parse(delivery.createdAt)
      if (fromMs !== null && occurred < fromMs && created < fromMs) return false
      if (toMs !== null && occurred > toMs && created > toMs) return false
      return true
    })
    if (selected.length === 0) {
      return {replay: null, deliveries: [], dryRun: Boolean(input.dryRun), plannedDeliveryIds: []}
    }
    const max = this.kernel.config.replay.maxDeliveriesPerRequest
    if (selected.length > max) {
      throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_LIMIT, {
        dimension: "deliveries",
        limit: max,
        requested: selected.length,
        hint: "Affinez la plage ou augmentez replay.maxDeliveriesPerRequest.",
      })
    }
    for (const delivery of selected) {
      await this.assertEndpointReplayable(delivery.endpointId, tenant, delivery.subscriptionId)
    }
    if (!input.dryRun) await this.assertQuota(tenant, now, selected.length)
    if (input.dryRun) {
      return {replay: null, deliveries: [], dryRun: true, plannedDeliveryIds: selected.map(delivery => delivery.id)}
    }
    if (this.kernel.config.replay.requireConfirmation && !isConfirmed(input)) {
      await this.refuseGuard(input.endpointId ?? input.eventType ?? "range", ctx)
    }
    const guard = input.guard ?? (input.confirm ? "confirm" : "none")
    const replay = await this.kernel.adapter.replays.create({
      scope: "range",
      deliveryId: null,
      from: input.from ?? null,
      to: input.to ?? null,
      eventType: input.eventType ?? null,
      endpointId: input.endpointId ?? null,
      actorId: ctx.actorId ?? null,
      correlationId: ctx.correlationId ?? null,
      status: "pending",
      guard,
      reason: input.reason ?? null,
      requestedAt: this.kernel.iso(now),
      completedAt: null,
      processed: 0,
      createdDeliveryIds: [],
      tenantId: tenant,
    })
    await this.kernel.recordAudit("replay", replay.id, "replay.requested", "allow", ctx, {
      scope: "range",
      count: selected.length,
      from: input.from ?? null,
      to: input.to ?? null,
      eventType: input.eventType ?? null,
      endpointId: input.endpointId ?? null,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksReplayRequested, {
      eventId: crypto.randomUUID(),
      replayId: replay.id,
      scope: "range",
      ...(input.from ? {from: input.from} : {}),
      ...(input.to ? {to: input.to} : {}),
    }, ctx)
    const processedDeliveries: EventDelivery[] = []
    const createdIds: string[] = []
    for (const original of selected) {
      const replayed = await this.kernel.delivery.createReplayedDelivery(original, replay.id, ctx)
      createdIds.push(replayed.id)
      processedDeliveries.push(await this.kernel.delivery.processDelivery(replayed.id, ctx))
    }
    const completed = await this.kernel.adapter.replays.update(replay.id, {
      status: "completed",
      completedAt: this.kernel.iso(),
      processed: createdIds.length,
      createdDeliveryIds: createdIds,
    })
    await this.kernel.recordAudit("replay", replay.id, "replay.completed", "allow", ctx, {
      scope: "range",
      processed: createdIds.length,
      createdDeliveryIds: createdIds,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksReplayCompleted, {
      eventId: crypto.randomUUID(),
      replayId: replay.id,
      scope: "range",
      processed: createdIds.length,
    }, ctx)
    return {replay: completed ?? replay, deliveries: processedDeliveries}
  }

  async get(id: string, ctx: WebhooksOperationContext = {}): Promise<Replay> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.replays.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.REPLAY_NOT_FOUND, {replayId: id})
    }
    return record
  }

  async list(filter: {status?: string; limit?: number; offset?: number} = {}, ctx: WebhooksOperationContext = {}): Promise<ReplayListPage> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const where: Partial<Replay> = {tenantId: tenant}
    if (filter.status) where.status = filter.status as Replay["status"]
    const items = await this.kernel.adapter.replays.findMany(where, {orderBy: "requestedAt", order: "desc"})
    const limit = Math.min(200, Math.max(1, Number(filter.limit ?? 50)))
    const offset = Math.max(0, Number(filter.offset ?? 0))
    return {items: items.slice(offset, offset + limit), total: items.length, limit, offset}
  }
}

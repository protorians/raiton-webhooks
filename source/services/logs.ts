import type {WebhooksKernel} from "../kernel.ts"
import type {
  Attempt,
  AttemptStatus,
  DeliveryLog,
  WebhooksOperationContext,
} from "../types.ts"

export interface AttemptListFilter {
  deliveryId?: string
  endpointId?: string
  eventId?: string
  status?: AttemptStatus
  from?: string
  to?: string
  limit?: number
  offset?: number
}

export interface AttemptPage {
  items: Attempt[]
  total: number
  limit: number
  offset: number
}

export interface EndpointStats {
  endpointId: string
  total: number
  succeeded: number
  failed: number
  deadLettered: number
  retried: number
  totalLatencyMs: number
  avgLatencyMs: number
  maxLatencyMs: number
  successRate: number
}

export interface StatsTotals {
  total: number
  succeeded: number
  failed: number
  deadLettered: number
  retried: number
  totalLatencyMs: number
  avgLatencyMs: number
  maxLatencyMs: number
  successRate: number
}

export interface LogsStats {
  endpoints: EndpointStats[]
  totals: StatsTotals
}

export interface MetricsReport {
  enabled: boolean
  endpoints: EndpointStats[]
}

export interface LogsQueryInput extends AttemptListFilter {
  from?: string
  to?: string
}

function emptyTotals(): StatsTotals {
  return {
    total: 0,
    succeeded: 0,
    failed: 0,
    deadLettered: 0,
    retried: 0,
    totalLatencyMs: 0,
    avgLatencyMs: 0,
    maxLatencyMs: 0,
    successRate: 0,
  }
}

function finalize(entry: Omit<EndpointStats, "avgLatencyMs" | "successRate">): EndpointStats {
  return {
    ...entry,
    avgLatencyMs: entry.total > 0 ? Math.round((entry.totalLatencyMs / entry.total) * 100) / 100 : 0,
    successRate: entry.total > 0 ? Math.round((entry.succeeded / entry.total) * 10_000) / 100 : 0,
  }
}

export class LogsService {
  constructor(private readonly kernel: WebhooksKernel) {}

  private assertCapability(): void {
    this.kernel.assertCapability("logs")
  }

  async listAttempts(filter: AttemptListFilter = {}, ctx: WebhooksOperationContext = {}): Promise<AttemptPage> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const where: Partial<Attempt> = {tenantId: tenant}
    if (filter.deliveryId) where.deliveryId = filter.deliveryId
    if (filter.endpointId) where.endpointId = filter.endpointId
    if (filter.eventId) where.eventId = filter.eventId
    let items = await this.kernel.adapter.attempts.findMany(where, {orderBy: "startedAt", order: "asc"})
    if (filter.status) items = items.filter(attempt => attempt.status === filter.status)
    if (filter.from) {
      const from = Date.parse(filter.from)
      if (Number.isFinite(from)) items = items.filter(attempt => Date.parse(attempt.startedAt) >= from)
    }
    if (filter.to) {
      const to = Date.parse(filter.to)
      if (Number.isFinite(to)) items = items.filter(attempt => Date.parse(attempt.startedAt) <= to)
    }
    const limit = Math.min(200, Math.max(1, Number(filter.limit ?? 50)))
    const offset = Math.max(0, Number(filter.offset ?? 0))
    return {items: items.slice(offset, offset + limit), total: items.length, limit, offset}
  }

  async attemptsForDelivery(deliveryId: string, ctx: WebhooksOperationContext = {}): Promise<Attempt[]> {
    this.assertCapability()
    await this.kernel.delivery.get(deliveryId, ctx)
    const page = await this.listAttempts({deliveryId, limit: 200}, ctx)
    return page.items
  }

  async listDeliveryLogs(filter: {endpointId?: string; from?: string; to?: string} = {}, ctx: WebhooksOperationContext = {}): Promise<DeliveryLog[]> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const where: Partial<DeliveryLog> = {tenantId: tenant}
    if (filter.endpointId) where.endpointId = filter.endpointId
    let logs = await this.kernel.adapter.deliveryLogs.findMany(where, {orderBy: "periodStart", order: "asc"})
    if (filter.from) {
      const from = Date.parse(filter.from)
      if (Number.isFinite(from)) logs = logs.filter(log => Date.parse(log.periodEnd) > from)
    }
    if (filter.to) {
      const to = Date.parse(filter.to)
      if (Number.isFinite(to)) logs = logs.filter(log => Date.parse(log.periodStart) <= to)
    }
    return logs
  }

  async stats(filter: {endpointId?: string; from?: string; to?: string} = {}, ctx: WebhooksOperationContext = {}): Promise<LogsStats> {
    this.assertCapability()
    const logs = await this.listDeliveryLogs(filter, ctx)
    const byEndpoint = new Map<string, Omit<EndpointStats, "avgLatencyMs" | "successRate">>()
    const totals = emptyTotals()
    for (const log of logs) {
      const entry = byEndpoint.get(log.endpointId) ?? {
        endpointId: log.endpointId,
        total: 0,
        succeeded: 0,
        failed: 0,
        deadLettered: 0,
        retried: 0,
        totalLatencyMs: 0,
        maxLatencyMs: 0,
      }
      entry.total += log.total
      entry.succeeded += log.succeeded
      entry.failed += log.failed
      entry.deadLettered += log.deadLettered
      entry.retried += log.retried
      entry.totalLatencyMs += log.totalLatencyMs
      entry.maxLatencyMs = Math.max(entry.maxLatencyMs, log.maxLatencyMs)
      byEndpoint.set(log.endpointId, entry)
      totals.total += log.total
      totals.succeeded += log.succeeded
      totals.failed += log.failed
      totals.deadLettered += log.deadLettered
      totals.retried += log.retried
      totals.totalLatencyMs += log.totalLatencyMs
      totals.maxLatencyMs = Math.max(totals.maxLatencyMs, log.maxLatencyMs)
    }
    const endpoints = [...byEndpoint.values()].map(finalize)
    return {
      endpoints,
      totals: {
        ...totals,
        avgLatencyMs: totals.total > 0 ? Math.round((totals.totalLatencyMs / totals.total) * 100) / 100 : 0,
        successRate: totals.total > 0 ? Math.round((totals.succeeded / totals.total) * 10_000) / 100 : 0,
      },
    }
  }

  /**
   * Per-endpoint metrics. When observability.metrics is disabled this returns
   * immediately without touching the adapter (zero-cost).
   */
  async metrics(ctx: WebhooksOperationContext = {}): Promise<MetricsReport> {
    if (!this.kernel.config.observability.metrics) {
      return {enabled: false, endpoints: []}
    }
    const computed = await this.stats({}, ctx)
    return {enabled: true, endpoints: computed.endpoints}
  }

  async query(input: LogsQueryInput = {}, ctx: WebhooksOperationContext = {}): Promise<{
    attempts: Attempt[]
    total: number
    limit: number
    offset: number
    stats: EndpointStats[]
    totals: StatsTotals
    metrics: MetricsReport
  }> {
    this.assertCapability()
    const page = await this.listAttempts(input, ctx)
    const computed = await this.stats({
      ...(input.endpointId ? {endpointId: input.endpointId} : {}),
      ...(input.from ? {from: input.from} : {}),
      ...(input.to ? {to: input.to} : {}),
    }, ctx)
    const metrics = await this.metrics(ctx)
    return {
      attempts: page.items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      stats: computed.endpoints,
      totals: computed.totals,
      metrics,
    }
  }
}

import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {WEBHOOKS_ERRORS} from "../source/errors.ts"
import {verifyWebhookSignature} from "../source/services/signing.ts"
import {webhooksHealth} from "../source/plugin.ts"
import {
  createEndpointFixture,
  createFakeTransport,
  createClock,
  context,
  setupKernel,
} from "./helpers.ts"

async function expectCode(promise: Promise<unknown> | (() => unknown), code: string) {
  try {
    if (typeof promise === "function") await promise()
    else await promise
  } catch (error: any) {
    expect(error.code).toBe(code)
    return error
  }
  throw new Error(`Expected ${code}`)
}

describe("delivery", () => {
  it("delivers signed payloads via the injected transport and records attempts, logs and events", async () => {
    const clock = createClock()
    const transport = createFakeTransport({status: 201, body: "accepted"}, clock, 0.05)
    const {kernel, adapter} = setupKernel({clock, transport: transport.transport})
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    const startedAt = clock.now()
    const {eventId, deliveries} = await kernel.delivery.deliverEvent({
      id: "evt-1",
      type: "order.created",
      payload: {orderId: "o-1", total: 42},
    }, ctx)
    expect(eventId).toBe("evt-1")
    expect(deliveries).toHaveLength(1)
    const delivery = deliveries[0]
    expect(delivery.status).toBe("succeeded")
    expect(delivery.attemptCount).toBe(1)
    expect(delivery.deliveredAt).toBeTruthy()
    expect(delivery.idempotencyKey).toBe(`global:${delivery.endpointId}:evt-1`)
    expect(transport.calls).toBe(1)
    const request = transport.requests[0]
    expect(request.url).toBe("https://partner.example.com/hooks")
    expect(request.headers["X-Raiton-Event"]).toBe("order.created")
    expect(request.headers["X-Raiton-Id"]).toBe(delivery.idempotencyKey)
    expect(request.headers["X-Raiton-Timestamp"]).toBeTruthy()
    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: request.headers["X-Raiton-Signature"],
      deliveryId: request.headers["X-Raiton-Id"],
      body: request.body,
      now: clock.now(),
    })).toBe(true)
    const parsedBody = JSON.parse(request.body)
    expect(parsedBody).toEqual({
      id: "evt-1",
      type: "order.created",
      version: 1,
      occurredAt: new Date(startedAt).toISOString(),
      data: {orderId: "o-1", total: 42},
    })

    const attempts = await adapter.attempts.findMany({deliveryId: delivery.id})
    expect(attempts).toHaveLength(1)
    expect(attempts[0].status).toBe("succeeded")
    expect(attempts[0].responseCode).toBe(201)
    expect(attempts[0].responseBodySnippet).toBe("accepted")
    expect(attempts[0].latencyMs).toBe(50)
    expect(attempts[0].attemptNumber).toBe(1)

    const events = kernel.events.published().map(event => event.name)
    expect(events).toContain("webhooks.delivery.succeeded")
    expect(events.some(name => name === "webhooks.audit.recorded")).toBe(true)
    const audits = await adapter.audits.findMany({action: "delivery.succeeded"})
    expect(audits).toHaveLength(1)
    expect(audits[0].decision).toBe("allow")

    const logs = await kernel.logs.query({deliveryId: delivery.id}, ctx)
    expect(logs.attempts).toHaveLength(1)
    expect(logs.total).toBe(1)
    expect(logs.stats).toHaveLength(1)
    expect(logs.stats[0].endpointId).toBe(fixture.endpointId)
    expect(logs.stats[0].total).toBe(1)
    expect(logs.stats[0].succeeded).toBe(1)
    expect(logs.stats[0].totalLatencyMs).toBe(50)
    expect(logs.totals.successRate).toBe(100)
    expect(logs.metrics).toEqual({enabled: false, endpoints: []})
  })

  it("is idempotent on duplicate ingestion and redelivery", async () => {
    const transport = createFakeTransport({status: 200, body: "ok"})
    const {kernel, adapter} = setupKernel({transport: transport.transport})
    const ctx = context()
    await createEndpointFixture(kernel)
    const event = {id: "evt-idem", type: "order.created", payload: {orderId: "o-1"}}
    const first = await kernel.delivery.ingestEvent(event, ctx)
    const second = await kernel.delivery.ingestEvent(event, ctx)
    expect(first.deliveries).toHaveLength(1)
    expect(second.deliveries).toHaveLength(1)
    expect(second.deliveries[0].id).toBe(first.deliveries[0].id)
    expect(await adapter.deliveries.count()).toBe(1)
    const delivered = await kernel.delivery.deliverEvent(event, ctx)
    expect(delivered.deliveries[0].status).toBe("succeeded")
    expect(transport.calls).toBe(1)
    const again = await kernel.delivery.deliverEvent(event, ctx)
    expect(again.deliveries[0].id).toBe(first.deliveries[0].id)
    expect(again.deliveries[0].status).toBe("succeeded")
    expect(transport.calls).toBe(1)
    expect(await adapter.attempts.count()).toBe(1)
    const processed = await kernel.delivery.processDue(ctx)
    expect(processed).toHaveLength(0)
  })

  it("retries with exponential backoff, goes to DLQ and notifies on exhaustion", async () => {
    const clock = createClock()
    const alerts: any[] = []
    const transport = createFakeTransport({status: 500, body: "failure email user@example.com token=abc123"})
    const {kernel, adapter} = setupKernel({
      clock,
      transport: transport.transport,
      config: {delivery: {maxAttempts: 3, backoffMs: 100, backoffMultiplier: 2, maxBackoffMs: 1000, timeoutMs: 1000, responseSnippetBytes: 80}},
      hooks: {notify: {alert: entry => { alerts.push(entry) }}},
    })
    const ctx = context()
    await createEndpointFixture(kernel)
    const generated = await kernel.delivery.deliverEvent({
      id: "evt-retry",
      type: "order.created",
      payload: {x: 1},
    }, ctx)
    let delivery = generated.deliveries[0]
    expect(delivery.status).toBe("retrying")
    expect(delivery.attemptCount).toBe(1)
    expect(Date.parse(delivery.nextAttemptAt!)).toBe(clock.now() + 100)
    expect(transport.calls).toBe(1)
    expect(await kernel.delivery.processDue(ctx)).toHaveLength(0)

    clock.advance(0.2)
    const second = await kernel.delivery.processDue(ctx)
    expect(second).toHaveLength(1)
    delivery = second[0]
    expect(delivery.status).toBe("retrying")
    expect(delivery.attemptCount).toBe(2)
    expect(Date.parse(delivery.nextAttemptAt!)).toBe(clock.now() + 200)

    clock.advance(0.3)
    const third = await kernel.delivery.processDue(ctx)
    delivery = third[0]
    expect(delivery.status).toBe("dead-letter")
    expect(delivery.attemptCount).toBe(3)
    expect(delivery.deadLetteredAt).toBeTruthy()
    expect(delivery.nextAttemptAt).toBeNull()
    expect(transport.calls).toBe(3)

    const attempts = await adapter.attempts.findMany({deliveryId: delivery.id})
    expect(attempts).toHaveLength(3)
    expect(attempts.every(attempt => attempt.status === "failed" && attempt.responseCode === 500)).toBe(true)
    expect(attempts[0].nextAttemptAt).toBeTruthy()
    expect(attempts[2].nextAttemptAt).toBeNull()
    const snippet = attempts[0].responseBodySnippet ?? ""
    expect(snippet).not.toContain("user@example.com")
    expect(snippet).not.toContain("abc123")
    expect(alerts.some(alert => alert.type === "delivery.dead-lettered")).toBe(true)

    const eventNames = kernel.events.published().map(event => event.name)
    expect(eventNames.filter(name => name === "webhooks.delivery.failed")).toHaveLength(3)
    expect(eventNames.filter(name => name === "webhooks.delivery.dead-lettered")).toHaveLength(1)
    expect(await adapter.audits.findMany({action: "delivery.dead-lettered"})).toHaveLength(1)

    const health = await webhooksHealth(kernel)
    expect(health.status).toBe("degraded")
    expect(health.checks.find(check => check.name === "dlq")?.status).toBe("warn")
    expect(health.checks.find(check => check.name === "dlq")?.remediation).toContain("raiton webhooks replay")
  })

  it("times out slow transports using an AbortController", async () => {
    let capturedSignal: AbortSignal | undefined
    const transport = createFakeTransport(async request => {
      capturedSignal = request.signal
      return new Promise(() => {})
    })
    const {kernel, adapter} = setupKernel({
      transport: transport.transport,
      config: {delivery: {timeoutMs: 30, maxAttempts: 1, backoffMs: 0}},
    })
    const ctx = context()
    await createEndpointFixture(kernel)
    const {deliveries} = await kernel.delivery.deliverEvent({
      id: "evt-timeout",
      type: "order.created",
      payload: {},
    }, ctx)
    expect(deliveries[0].status).toBe("dead-letter")
    expect(deliveries[0].lastError).toBe("timeout")
    expect(capturedSignal?.aborted).toBe(true)
    const attempts = await adapter.attempts.findMany({deliveryId: deliveries[0].id})
    expect(attempts[0].status).toBe("timeout")
    expect(attempts[0].error?.code).toBe("timeout")
  })

  it("disables the subscription automatically on HTTP 410", async () => {
    const transport = createFakeTransport({status: 410, body: "gone"})
    const {kernel, adapter} = setupKernel({transport: transport.transport})
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    const {deliveries} = await kernel.delivery.deliverEvent({
      id: "evt-gone",
      type: "order.created",
      payload: {},
    }, ctx)
    expect(deliveries[0].status).toBe("dead-letter")
    expect(deliveries[0].lastError).toBe("http_410")
    const subscription = await kernel.subscriptions.get(fixture.subscriptionId, ctx)
    expect(subscription.status).toBe("disabled")
    expect(subscription.disabledReason).toBe("gone_410")
    expect(await adapter.audits.findMany({action: "subscription.disable"})).toHaveLength(1)
    expect((await adapter.attempts.findMany({deliveryId: deliveries[0].id}))[0].responseCode).toBe(410)
    const refused = await expectCode(kernel.replay.replay({
      deliveryId: deliveries[0].id,
      confirm: true,
    }, ctx), WEBHOOKS_ERRORS.REPLAY_REFUSED.code)
    expect((refused as any).details?.reason).toBe("subscription_disabled")
  })

  it("fails closed when signing is enabled but no secret exists", async () => {
    const transport = createFakeTransport({status: 200, body: "ok"})
    const {kernel} = setupKernel({
      transport: transport.transport,
      config: {delivery: {maxAttempts: 1, backoffMs: 0}},
    })
    const ctx = context()
    await createEndpointFixture(kernel, {createSecret: false})
    const {deliveries} = await kernel.delivery.deliverEvent({
      id: "evt-no-secret",
      type: "order.created",
      payload: {},
    }, ctx)
    expect(deliveries[0].status).toBe("dead-letter")
    expect(deliveries[0].lastError).toBe(WEBHOOKS_ERRORS.SECRET_MISSING.code)
    expect(transport.calls).toBe(0)
  })

  it("respects the processDue batch limit", async () => {
    const transport = createFakeTransport({status: 200, body: "ok"})
    const {kernel, adapter} = setupKernel({
      transport: transport.transport,
      config: {delivery: {batchSize: 1}},
    })
    const ctx = context()
    await createEndpointFixture(kernel)
    await kernel.delivery.ingestEvent({id: "evt-a", type: "order.created", payload: {}}, ctx)
    await kernel.delivery.ingestEvent({id: "evt-b", type: "order.created", payload: {}}, ctx)
    const first = await kernel.delivery.processDue(ctx)
    expect(first).toHaveLength(1)
    expect(first[0].status).toBe("succeeded")
    expect(await adapter.deliveries.count({status: "pending"})).toBe(1)
    const second = await kernel.delivery.processDue(ctx)
    expect(second).toHaveLength(1)
    expect(transport.calls).toBe(2)
  })
})

describe("replay", () => {
  it("replays a targeted delivery with guard, dry-run, audit and stable idempotency key", async () => {
    const transport = createFakeTransport({status: 500, body: "down"})
    const {kernel, adapter, clock} = setupKernel({
      transport: transport.transport,
      config: {delivery: {maxAttempts: 1, backoffMs: 0, timeoutMs: 1000}},
    })
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    const first = await kernel.delivery.deliverEvent({
      id: "evt-replay",
      type: "order.created",
      payload: {orderId: "o-1"},
    }, ctx)
    const original = first.deliveries[0]
    expect(original.status).toBe("dead-letter")
    expect(transport.calls).toBe(1)

    const guardError = await expectCode(kernel.replay.replay({deliveryId: original.id}, ctx), WEBHOOKS_ERRORS.REPLAY_GUARD_REQUIRED.code)
    expect((guardError as any).details?.reason).toBe("replay_guard_required")
    expect(await adapter.deliveries.count()).toBe(1)
    const denied = await adapter.audits.findMany({action: "replay.request", decision: "deny"})
    expect(denied).toHaveLength(1)
    expect(kernel.events.published().some(event => event.name === "webhooks.security.refused")).toBe(true)

    const dryRun = await kernel.replay.replay({deliveryId: original.id, dryRun: true}, ctx)
    expect(dryRun.dryRun).toBe(true)
    expect(dryRun.plannedDeliveryIds).toEqual([original.id])
    expect(dryRun.replay).toBeNull()
    expect(await adapter.deliveries.count()).toBe(1)

    transport.setResponse({status: 200, body: "ok"})
    clock.advance(5)
    const replayed = await kernel.replay.replay({deliveryId: original.id, confirm: true, reason: "partner fixed"}, ctx)
    expect(replayed.replay?.status).toBe("completed")
    expect(replayed.replay?.processed).toBe(1)
    expect(replayed.replay?.createdDeliveryIds).toHaveLength(1)
    expect(replayed.replay?.reason).toBe("partner fixed")
    expect(replayed.deliveries).toHaveLength(1)
    const copy = replayed.deliveries[0]
    expect(copy.id).not.toBe(original.id)
    expect(copy.replayOf).toBe(original.id)
    expect(copy.replayId).toBe(replayed.replay!.id)
    expect(copy.idempotencyKey).toBe(original.idempotencyKey)
    expect(copy.status).toBe("succeeded")
    expect(transport.calls).toBe(2)
    const request = transport.requests[1]
    expect(request.headers["X-Raiton-Id"]).toBe(original.idempotencyKey)
    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: request.headers["X-Raiton-Signature"],
      deliveryId: original.idempotencyKey,
      body: request.body,
      now: clock.now(),
    })).toBe(true)
    expect((await adapter.deliveries.findById(original.id))!.status).toBe("dead-letter")

    const events = kernel.events.published().map(event => event.name)
    expect(events).toContain("webhooks.replay.requested")
    expect(events).toContain("webhooks.replay.completed")
    expect(await adapter.audits.findMany({action: "replay.requested", decision: "allow"})).toHaveLength(1)
    expect(await adapter.audits.findMany({action: "replay.completed", decision: "allow"})).toHaveLength(1)
    expect((await kernel.replay.get(replayed.replay!.id, ctx)).id).toBe(replayed.replay!.id)
    expect((await kernel.replay.list({}, ctx)).total).toBe(1)

    await kernel.endpoints.disable(fixture.endpointId, ctx)
    const disabled = await expectCode(
      kernel.replay.replay({deliveryId: original.id, confirm: true}, ctx),
      WEBHOOKS_ERRORS.REPLAY_REFUSED.code,
    )
    expect((disabled as any).details?.reason).toBe("endpoint_disabled")
    expect(await adapter.replays.count()).toBe(1)
  })

  it("enforces replay quota and refuses foreign deliveries", async () => {
    const transport = createFakeTransport({status: 200, body: "ok"})
    const {kernel, adapter} = setupKernel({
      transport: transport.transport,
      config: {quotas: {maxReplayPerDay: 1}, delivery: {maxAttempts: 1, backoffMs: 0}},
    })
    const ctx = context()
    await createEndpointFixture(kernel)
    const {deliveries} = await kernel.delivery.deliverEvent({id: "evt-q", type: "order.created", payload: {}}, ctx)
    const first = await kernel.replay.replay({deliveryId: deliveries[0].id, confirm: true}, ctx)
    expect(first.replay?.status).toBe("completed")
    const quota = await expectCode(
      kernel.replay.replay({deliveryId: deliveries[0].id, confirm: true}, ctx),
      WEBHOOKS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect((quota as any).details?.dimension).toBe("replay")
    expect(await adapter.replays.count()).toBe(1)
    await expectCode(
      kernel.replay.replay({deliveryId: "missing-delivery", confirm: true}, ctx),
      WEBHOOKS_ERRORS.DELIVERY_NOT_FOUND.code,
    )
  })

  it("replays an event range with validation, limit, guard and new deliveries", async () => {
    const clock = createClock()
    const transport = createFakeTransport({status: 200, body: "ok"})
    const {kernel, adapter} = setupKernel({
      clock,
      transport: transport.transport,
      config: {
        delivery: {maxAttempts: 1, backoffMs: 0},
        replay: {requireConfirmation: true, maxDeliveriesPerRequest: 2, maxRangeDays: 1},
      },
    })
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    for (const [index, type] of ["order.created", "order.created", "order.created"].entries()) {
      await kernel.delivery.deliverEvent({
        id: `evt-range-${index}`,
        type,
        occurredAt: new Date(clock.now() + index * 1000).toISOString(),
        payload: {index},
      }, ctx)
    }
    const from = new Date(clock.now() - 1000).toISOString()
    const to = new Date(clock.now() + 5000).toISOString()
    await expectCode(kernel.replay.replay({scope: "range"}, ctx), WEBHOOKS_ERRORS.VALIDATION_FAILED.code)
    await expectCode(
      kernel.replay.replay({scope: "range", from, to: new Date(clock.now() + 3 * 86_400_000).toISOString(), confirm: true}, ctx),
      WEBHOOKS_ERRORS.REPLAY_LIMIT.code,
    )
    const limit = await expectCode(
      kernel.replay.replay({scope: "range", from, to, confirm: true}, ctx),
      WEBHOOKS_ERRORS.REPLAY_LIMIT.code,
    )
    expect((limit as any).details?.requested).toBe(3)
    await expectCode(
      kernel.replay.replay({scope: "range", from, to, dryRun: true}, ctx),
      WEBHOOKS_ERRORS.REPLAY_LIMIT.code,
    )

    const flexible = setupKernel({
      clock,
      transport: transport.transport,
      config: {
        delivery: {maxAttempts: 1, backoffMs: 0},
        replay: {requireConfirmation: true, maxDeliveriesPerRequest: 10, maxRangeDays: 1},
      },
    })
    const ctx2 = context()
    await createEndpointFixture(flexible.kernel)
    for (const [index] of [0, 1, 2].entries()) {
      await flexible.kernel.delivery.deliverEvent({
        id: `evt-range2-${index}`,
        type: "order.created",
        occurredAt: new Date(clock.now() + index * 1000).toISOString(),
        payload: {index},
      }, ctx2)
    }
    const dryRun = await flexible.kernel.replay.replay({scope: "range", from, to, dryRun: true}, ctx2)
    expect(dryRun.plannedDeliveryIds).toHaveLength(3)
    const guard = await expectCode(
      flexible.kernel.replay.replay({scope: "range", from, to}, ctx2),
      WEBHOOKS_ERRORS.REPLAY_GUARD_REQUIRED.code,
    )
    expect((guard as any).details?.reason).toBe("replay_guard_required")
    const result = await flexible.kernel.replay.replay({scope: "range", from, to, confirm: true}, ctx2)
    expect(result.replay?.scope).toBe("range")
    expect(result.replay?.processed).toBe(3)
    expect(result.deliveries).toHaveLength(3)
    expect(result.deliveries.every(delivery => delivery.status === "succeeded" && delivery.replayOf)).toBe(true)
    expect(await flexible.adapter.deliveries.count()).toBe(6)
    expect(await flexible.adapter.replays.count()).toBe(1)
    expect(result.deliveries.every(delivery => delivery.idempotencyKey)).toBe(true)
    expect((await flexible.adapter.deliveries.findMany()).filter(delivery => !delivery.replayOf)).toHaveLength(3)
    expect(fixture.endpointId).toBeTruthy()
    expect(adapter).toBeTruthy()
  })
})

describe("logs and metrics", () => {
  it("lists attempts with filters and pagination and aggregates stats", async () => {
    const clock = createClock()
    const responses = [
      {status: 500, body: "error"},
      {status: 503, body: "unavailable"},
      {status: 200, body: "ok"},
    ]
    const transport = createFakeTransport(async (_request, index) => responses[index] ?? {status: 200, body: "ok"})
    const {kernel, adapter} = setupKernel({
      clock,
      transport: transport.transport,
      config: {delivery: {maxAttempts: 3, backoffMs: 100, backoffMultiplier: 2, maxBackoffMs: 1000, timeoutMs: 1000}},
      hooks: {},
    })
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    const {deliveries} = await kernel.delivery.deliverEvent({
      id: "evt-logs",
      type: "order.created",
      payload: {},
    }, ctx)
    const delivery = deliveries[0]
    expect(delivery.status).toBe("retrying")
    clock.advance(0.2)
    await kernel.delivery.processDue(ctx)
    clock.advance(0.3)
    await kernel.delivery.processDue(ctx)
    const final = await kernel.delivery.get(delivery.id, ctx)
    expect(final.status).toBe("succeeded")
    expect(final.attemptCount).toBe(3)

    const all = await kernel.logs.listAttempts({deliveryId: delivery.id}, ctx)
    expect(all.total).toBe(3)
    expect(all.items.map(attempt => attempt.attemptNumber)).toEqual([1, 2, 3])
    const page = await kernel.logs.listAttempts({deliveryId: delivery.id, limit: 1, offset: 1}, ctx)
    expect(page.items).toHaveLength(1)
    expect(page.items[0].attemptNumber).toBe(2)
    expect(page.total).toBe(3)
    expect((await kernel.logs.listAttempts({endpointId: fixture.endpointId, status: "failed"}, ctx)).total).toBe(2)
    expect((await kernel.logs.listAttempts({eventId: "evt-logs"}, ctx)).total).toBe(3)
    expect((await kernel.logs.attemptsForDelivery(delivery.id, ctx)).length).toBe(3)
    expect((await kernel.logs.listDeliveryLogs({endpointId: fixture.endpointId}, ctx)).length).toBe(1)

    const query = await kernel.logs.query({deliveryId: delivery.id}, ctx)
    expect(query.attempts).toHaveLength(3)
    expect(query.stats[0]).toMatchObject({
      endpointId: fixture.endpointId,
      total: 3,
      succeeded: 1,
      failed: 2,
      retried: 2,
      deadLettered: 0,
    })
    expect(query.totals.total).toBe(3)
    expect(query.metrics.enabled).toBe(false)

    // Zero cost when observability.metrics is off: the adapter is not queried.
    const originalFindMany = adapter.deliveryLogs.findMany.bind(adapter.deliveryLogs)
    adapter.deliveryLogs.findMany = async () => {
      throw new Error("adapter must not be queried when metrics are disabled")
    }
    expect(await kernel.logs.metrics(ctx)).toEqual({enabled: false, endpoints: []})
    adapter.deliveryLogs.findMany = originalFindMany
  })

  it("exposes per-endpoint metrics when observability is enabled", async () => {
    const clock = createClock()
    const transport = createFakeTransport({status: 200, body: "ok"}, clock, 0.1)
    const {kernel} = setupKernel({
      clock,
      transport: transport.transport,
      config: {observability: {metrics: true}},
    })
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    await kernel.delivery.deliverEvent({id: "evt-metrics", type: "order.created", payload: {}}, ctx)
    const metrics = await kernel.logs.metrics(ctx)
    expect(metrics.enabled).toBe(true)
    expect(metrics.endpoints).toHaveLength(1)
    expect(metrics.endpoints[0]).toMatchObject({
      endpointId: fixture.endpointId,
      total: 1,
      succeeded: 1,
      failed: 0,
      totalLatencyMs: 100,
      successRate: 100,
    })
    const health = await webhooksHealth(kernel)
    expect(health.checks.some(check => check.name === "metrics" && check.status === "pass")).toBe(true)
  })
})

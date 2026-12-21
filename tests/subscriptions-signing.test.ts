import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {WEBHOOKS_ERRORS} from "../source/errors.ts"
import {
  computeHmacSignature,
  parseSignatureHeader,
  timingSafeEqualHex,
  verifySignature,
  verifyWebhookSignature,
} from "../source/services/signing.ts"
import {matchesSubscriptionFilter} from "../source/services/subscriptions.ts"
import {createEndpointFixture, context, createClock, setupKernel} from "./helpers.ts"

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

describe("subscriptions", () => {
  it("creates, filters, lists and deletes subscriptions", async () => {
    const {kernel, adapter} = setupKernel()
    const ctx = context()
    const endpoint = await kernel.endpoints.create({url: "https://partner.example.com/hooks"}, ctx)
    const first = await kernel.subscriptions.create({
      endpointId: endpoint.id,
      eventTypes: ["order.created", "order.updated"],
      filter: {orderId: "o-1"},
      contractVersion: "1.0",
      schemaVersion: "2026-01",
    }, ctx)
    expect(first.eventTypes).toEqual(["order.created", "order.updated"])
    expect(first.status).toBe("active")
    expect(first.filter).toEqual({orderId: "o-1"})
    expect(first.contractVersion).toBe("1.0")

    const wildcard = await kernel.subscriptions.create({
      endpointId: endpoint.id,
      eventType: "*",
    }, ctx)
    expect(wildcard.eventTypes).toEqual(["*"])
    expect((await kernel.subscriptions.list({endpointId: endpoint.id}, ctx)).length).toBe(2)
    expect((await kernel.subscriptions.list({endpointId: endpoint.id, eventType: "order.created"}, ctx)).length).toBe(2)
    expect((await kernel.subscriptions.list({endpointId: endpoint.id, eventType: "other"}, ctx)).map(item => item.id))
      .toEqual([wildcard.id])
    expect((await kernel.subscriptions.get(first.id, ctx)).id).toBe(first.id)

    const deleted = await kernel.subscriptions.delete(first.id, ctx)
    expect(deleted).toEqual({deleted: true, id: first.id})
    expect((await kernel.subscriptions.list({endpointId: endpoint.id}, ctx)).length).toBe(1)
    expect(await adapter.audits.findMany({action: "subscription.delete"})).toHaveLength(1)

    const disabled = await kernel.subscriptions.disable(wildcard.id, ctx, "manual")
    expect(disabled.status).toBe("disabled")
    expect(disabled.disabledReason).toBe("manual")
    expect((await kernel.subscriptions.enable(wildcard.id, ctx)).status).toBe("active")
    expect(kernel.subscriptions.validate({endpointId: endpoint.id, eventType: "order.created"}).valid).toBe(true)
    expect(kernel.subscriptions.validate({endpointId: endpoint.id}).valid).toBe(false)
  })

  it("validates subscriptions and enforces quotas/tenant isolation", async () => {
    const {kernel} = setupKernel({
      config: {multiTenant: true, quotas: {maxSubscriptionsPerEndpoint: 1}},
    })
    const alpha = context({tenantId: "alpha", actorId: "a"})
    const beta = context({tenantId: "beta", actorId: "b"})
    const endpoint = await kernel.endpoints.create({url: "https://alpha.example.com/hook"},
      alpha)
    await expectCode(
      kernel.subscriptions.create({endpointId: endpoint.id}, alpha),
      WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID.code,
    )
    await expectCode(
      kernel.subscriptions.create({endpointId: endpoint.id, eventType: "a", filter: {x: {$gt: 1}} as any}, alpha),
      WEBHOOKS_ERRORS.SUBSCRIPTION_INVALID.code,
    )
    await kernel.subscriptions.create({endpointId: endpoint.id, eventType: "a"}, alpha)
    const quota = await expectCode(
      kernel.subscriptions.create({endpointId: endpoint.id, eventType: "b"}, alpha),
      WEBHOOKS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect((quota as any).details?.dimension).toBe("subscriptions")
    await expectCode(
      kernel.subscriptions.create({endpointId: endpoint.id, eventType: "a"}, beta),
      WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code,
    )
    const sub = (await kernel.subscriptions.list({endpointId: endpoint.id}, alpha))[0]
    await expectCode(kernel.subscriptions.get(sub.id, beta), WEBHOOKS_ERRORS.SUBSCRIPTION_NOT_FOUND.code)
    await expectCode(kernel.subscriptions.delete(sub.id, beta), WEBHOOKS_ERRORS.SUBSCRIPTION_NOT_FOUND.code)
    expect((await kernel.subscriptions.list({}, beta)).length).toBe(0)
  })

  it("matches filters, wildcards, contract/schema versions and tenants", async () => {
    expect(matchesSubscriptionFilter({order: {id: "o-1", total: 42}}, {"order.id": "o-1"})).toBe(true)
    expect(matchesSubscriptionFilter({order: {id: "o-2"}}, {"order.id": "o-1"})).toBe(false)
    expect(matchesSubscriptionFilter({tier: "gold"}, {tier: {$in: ["gold", "vip"]}})).toBe(true)
    expect(matchesSubscriptionFilter({tier: "silver"}, {tier: {$in: ["gold", "vip"]}})).toBe(false)
    expect(matchesSubscriptionFilter({flag: true}, {missing: {$exists: false}})).toBe(true)
    expect(matchesSubscriptionFilter({}, null)).toBe(true)

    const {kernel} = setupKernel()
    const ctx = context()
    const fixture = await createEndpointFixture(kernel, {
      eventType: "order.created",
      filter: {"customer.tier": {$in: ["gold", "vip"]}, orderId: "o-1"},
    })
    const subscription = await kernel.subscriptions.get(fixture.subscriptionId, ctx)
    expect(kernel.subscriptions.matches(subscription, {
      id: "e1",
      type: "order.created",
      occurredAt: kernel.iso(),
      tenantId: null,
      payload: {orderId: "o-1", customer: {tier: "gold"}},
      contractVersion: "1",
    })).toBe(true)
    expect(kernel.subscriptions.matches(subscription, {
      id: "e2",
      type: "order.created",
      occurredAt: kernel.iso(),
      tenantId: null,
      payload: {orderId: "o-2", customer: {tier: "gold"}},
    })).toBe(false)
    expect(kernel.subscriptions.matches(subscription, {
      id: "e3",
      type: "order.updated",
      occurredAt: kernel.iso(),
      tenantId: null,
      payload: {orderId: "o-1", customer: {tier: "gold"}},
    })).toBe(false)
    expect(kernel.subscriptions.matches(subscription, {
      id: "e4",
      type: "order.created",
      occurredAt: kernel.iso(),
      tenantId: "other",
      payload: {orderId: "o-1", customer: {tier: "gold"}},
    })).toBe(false)

    const endpoint = await kernel.endpoints.create({url: "https://versioned.example.com/hook"}, ctx)
    await kernel.endpoints.verify(endpoint.id, ctx)
    const versioned = await kernel.subscriptions.create({
      endpointId: endpoint.id,
      eventType: "invoice.paid",
      contractVersion: "2.0",
      schemaVersion: "v2",
    }, ctx)
    expect(kernel.subscriptions.matches(versioned, {
      id: "e5",
      type: "invoice.paid",
      occurredAt: kernel.iso(),
      tenantId: null,
      payload: {},
      contractVersion: "1.0",
      schemaVersion: "v2",
    })).toBe(false)
    expect(kernel.subscriptions.matches(versioned, {
      id: "e6",
      type: "invoice.paid",
      occurredAt: kernel.iso(),
      tenantId: null,
      payload: {},
      contractVersion: "2.0",
      schemaVersion: "v1",
    })).toBe(false)
    expect(kernel.subscriptions.matches(versioned, {
      id: "e7",
      type: "invoice.paid",
      occurredAt: kernel.iso(),
      tenantId: null,
      payload: {},
      contractVersion: "2.0",
      schemaVersion: "v2",
    })).toBe(true)
  })

  it("never delivers cross-tenant events", async () => {
    const {kernel, adapter} = setupKernel({config: {multiTenant: true}})
    const alpha = context({tenantId: "alpha", actorId: "a"})
    const beta = context({tenantId: "beta", actorId: "b"})
    await createEndpointFixture(kernel, {ctx: alpha, eventType: "order.created"})
    await createEndpointFixture(kernel, {ctx: beta, eventType: "order.created"})

    const alphaResult = await kernel.delivery.ingestEvent({
      id: "evt-alpha",
      type: "order.created",
      tenantId: "alpha",
      payload: {orderId: "a-1"},
    }, alpha)
    expect(alphaResult.deliveries).toHaveLength(1)
    expect(alphaResult.deliveries[0].tenantId).toBe("alpha")

    const betaResult = await kernel.delivery.ingestEvent({
      id: "evt-beta",
      type: "order.created",
      tenantId: "beta",
      payload: {orderId: "b-1"},
    }, beta)
    expect(betaResult.deliveries).toHaveLength(1)
    expect(betaResult.deliveries[0].tenantId).toBe("beta")

    await expectCode(kernel.delivery.ingestEvent({
      id: "evt-cross",
      type: "order.created",
      tenantId: "beta",
      payload: {},
    }, alpha), WEBHOOKS_ERRORS.TENANT_FORBIDDEN.code)
    await expectCode(kernel.delivery.ingestEvent({
      id: "evt-no-tenant",
      type: "order.created",
      payload: {},
    }, {actorId: "nobody"}), WEBHOOKS_ERRORS.TENANT_FORBIDDEN.code)

    const deliveries = await adapter.deliveries.findMany()
    expect(deliveries).toHaveLength(2)
    expect(deliveries.every(delivery => delivery.eventId !== "evt-cross" && delivery.eventId !== "evt-no-tenant")).toBe(true)
  })
})

describe("signing", () => {
  it("creates secrets encrypted at rest, masks outputs and invokes the vault hook", async () => {
    const vaultCalls: Array<{value: unknown; purpose: string}> = []
    const {kernel, adapter} = setupKernel({
      hooks: {
        vault: {
          encrypt(value, input) {
            vaultCalls.push({value, purpose: input.purpose})
            return `vault-ref:${String(value).slice(-4)}`
          },
        },
      },
    })
    const ctx = context()
    const endpoint = await kernel.endpoints.create({url: "https://sign.example.com/hook"}, ctx)
    const created = await kernel.signing.createSecret(endpoint.id, ctx)
    expect(created.secret).toMatch(/^whsec_/)
    expect(created.created).toBe(true)
    expect(created.masked).not.toContain(created.secret!)
    expect(created.masked).toContain(created.secret!.slice(-4))
    expect(vaultCalls).toHaveLength(1)
    expect(vaultCalls[0].purpose).toBe("webhooks.signing-secret")

    const stored = await adapter.secrets.findById(created.id)
    expect(stored).not.toBeNull()
    expect(JSON.stringify(stored)).not.toContain(created.secret!)
    expect(stored!.ciphertext).toBeTruthy()
    expect(stored!.ciphertext).not.toContain(created.secret!)
    expect(stored!.vaultRef).toBe(`vault-ref:${created.secret!.slice(-4)}`)

    const fetched = await kernel.signing.getSecret(created.id, ctx)
    expect((fetched as any).secret).toBeUndefined()
    expect((fetched as any).ciphertext).toBeUndefined()
    const list = await kernel.signing.listSecrets(endpoint.id, ctx)
    expect(list).toHaveLength(1)
    expect(JSON.stringify(list)).not.toContain(created.secret!)
    expect(JSON.stringify(await adapter.audits.findMany())).not.toContain(created.secret!)
    expect(JSON.stringify(kernel.events.published())).not.toContain(created.secret!)
    await expectCode(kernel.signing.createSecret(endpoint.id, ctx), WEBHOOKS_ERRORS.SECRET_CONFLICT.code)
    await expectCode(kernel.signing.getSecret("missing", ctx), WEBHOOKS_ERRORS.SECRET_NOT_FOUND.code)
  })

  it("signs and verifies HMAC-SHA256 headers with timing-safe comparison and tolerance", async () => {
    const {kernel, clock} = setupKernel()
    const ctx = context()
    const fixture = await createEndpointFixture(kernel)
    const deliveryId = "whk_delivery_123"
    const body = JSON.stringify({id: "evt-1", type: "order.created", data: {ok: true}})
    const headers = await kernel.signing.signDeliveryHeaders(fixture.endpointId, null, {
      deliveryId,
      eventType: "order.created",
      body,
      at: clock.now(),
    })
    expect(headers["X-Raiton-Event"]).toBe("order.created")
    expect(headers["X-Raiton-Id"]).toBe(deliveryId)
    const timestamp = Number(headers["X-Raiton-Timestamp"])
    expect(timestamp).toBe(Math.floor(clock.now() / 1000))
    const parsed = parseSignatureHeader(headers["X-Raiton-Signature"])
    expect(parsed?.timestamp).toBe(timestamp)
    expect(parsed?.signatures).toHaveLength(1)
    expect(headers["X-Raiton-Signature"]).toBe(
      `t=${timestamp},v1=${computeHmacSignature(fixture.secret, timestamp, deliveryId, body)}`,
    )

    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(true)
    expect(verifySignature({
      secrets: [fixture.secret],
      signature: parseSignatureHeader(headers["X-Raiton-Signature"])!.signatures[0],
      timestamp,
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(true)
    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body: body + " ",
      now: clock.now(),
    })).toBe(false)
    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: headers["X-Raiton-Signature"],
      deliveryId: "other-id",
      body,
      now: clock.now(),
    })).toBe(false)
    expect(verifyWebhookSignature({
      secrets: "wrong-secret",
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(false)
    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now() + 301_000,
    })).toBe(false)
    expect(verifyWebhookSignature({
      secrets: fixture.secret,
      header: "t=notanumber,v1=zzzz",
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(false)
    expect(timingSafeEqualHex("abcd", "abcd")).toBe(true)
    expect(timingSafeEqualHex("abcd", "abce")).toBe(false)
    expect(timingSafeEqualHex("abcd", "abc")).toBe(false)
    expect(await kernel.signing.verifyEndpointSignature(fixture.endpointId, null, {
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(true)
    expect(await kernel.signing.verifyEndpointSignature(fixture.endpointId, null, {
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body: "tampered",
      now: clock.now(),
    })).toBe(false)
  })

  it("rotates secrets with an overlap window and revokes old material", async () => {
    const clock = createClock()
    const {kernel, adapter} = setupKernel({clock, config: {signing: {overlapSeconds: 60}}})
    const ctx = context()
    const endpoint = await kernel.endpoints.create({url: "https://rotate.example.com/hook"}, ctx)
    const first = await kernel.signing.createSecret(endpoint.id, ctx)
    clock.advance(10)
    const second = await kernel.signing.rotateSecret(endpoint.id, ctx)
    expect(second.version).toBe(2)
    expect(second.secret).toBeTruthy()
    expect(second.secret).not.toBe(first.secret)
    expect(kernel.events.published().some(event => event.name === "webhooks.secret.rotated")).toBe(true)
    const storedFirst = await adapter.secrets.findById(first.id)
    expect(storedFirst!.status).toBe("rotating")
    expect(storedFirst!.overlapUntil).toBeTruthy()
    expect(Date.parse(storedFirst!.overlapUntil!)).toBe(clock.now() + 60_000)

    const body = JSON.stringify({hello: "world"})
    const deliveryId = "idem-1"
    const headers = await kernel.signing.signDeliveryHeaders(endpoint.id, null, {
      deliveryId,
      eventType: "x",
      body,
      at: clock.now(),
    })
    const parsed = parseSignatureHeader(headers["X-Raiton-Signature"])!
    expect(parsed.signatures).toHaveLength(2)
    expect(verifyWebhookSignature({
      secrets: first.secret!,
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(true)
    expect(verifyWebhookSignature({
      secrets: second.secret!,
      header: headers["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(true)

    clock.advance(70)
    const valid = await kernel.signing.resolveSigningSecrets(endpoint.id, null, clock.now())
    expect(valid).toHaveLength(1)
    expect(valid[0].record.id).toBe(second.id)
    const headersAfter = await kernel.signing.signDeliveryHeaders(endpoint.id, null, {
      deliveryId,
      eventType: "x",
      body,
      at: clock.now(),
    })
    expect(parseSignatureHeader(headersAfter["X-Raiton-Signature"])!.signatures).toHaveLength(1)
    expect(verifyWebhookSignature({
      secrets: first.secret!,
      header: headersAfter["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(false)
    expect(verifyWebhookSignature({
      secrets: second.secret!,
      header: headersAfter["X-Raiton-Signature"],
      deliveryId,
      body,
      now: clock.now(),
    })).toBe(true)

    const third = await kernel.signing.rotateSecret(second.id, ctx)
    expect(third.version).toBe(3)
    expect((await adapter.secrets.findById(first.id))!.status).toBe("revoked")
    const revoked = await kernel.signing.revokeSecret(third.id, ctx)
    expect(revoked.status).toBe("revoked")
    expect(revoked.revokedAt).toBeTruthy()
    // The previous secret is still valid inside its overlap window.
    expect(await kernel.signing.resolveSigningSecrets(endpoint.id, null, clock.now())).toHaveLength(1)
    clock.advance(70)
    const none = await kernel.signing.resolveSigningSecrets(endpoint.id, null, clock.now())
    expect(none).toHaveLength(0)
    await expectCode(kernel.signing.signDeliveryHeaders(endpoint.id, null, {
      deliveryId,
      eventType: "x",
      body,
      at: clock.now(),
    }), WEBHOOKS_ERRORS.SECRET_MISSING.code)
    const listed = await kernel.signing.listSecrets(endpoint.id, ctx)
    expect(listed.some(secret => secret.status === "revoked")).toBe(true)
    expect(JSON.stringify(listed)).not.toContain(third.secret!)
  })
})

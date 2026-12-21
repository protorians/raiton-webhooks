import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {WEBHOOKS_ERRORS} from "../source/errors.ts"
import {isPrivateIp, validateWebhookUrl} from "../source/services/endpoints.ts"
import {setupKernel, context, createEndpointFixture, createFakeTransport} from "./helpers.ts"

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

describe("endpoints", () => {
  it("creates, lists, updates, verifies and disables endpoints with audit and events", async () => {
    const {kernel, adapter} = setupKernel()
    const ctx = context()
    const endpoint = await kernel.endpoints.create({
      url: "https://partner.example.com/hooks",
      description: "Primary partner",
    }, ctx)
    expect(endpoint.ownerId).toBe("actor-1")
    expect(endpoint.status).toBe("pending")
    expect(endpoint.verified).toBe(false)
    expect(endpoint.tenantId).toBeNull()
    expect(endpoint.securityPolicy.allowHttp).toBe(false)

    const listed = await kernel.endpoints.list({}, ctx)
    expect(listed.map(item => item.id)).toEqual([endpoint.id])
    expect((await kernel.endpoints.get(endpoint.id, ctx)).id).toBe(endpoint.id)

    const updated = await kernel.endpoints.update(endpoint.id, {
      description: "Updated",
      url: "https://partner.example.com/v2",
    }, ctx)
    expect(updated.description).toBe("Updated")
    expect(updated.url).toBe("https://partner.example.com/v2")
    expect(updated.status).toBe("pending")

    const verified = await kernel.endpoints.verify(endpoint.id, ctx)
    expect(verified.verified).toBe(true)
    expect(verified.status).toBe("active")
    expect(verified.verifiedAt).toBeTruthy()

    const disabled = await kernel.endpoints.disable(endpoint.id, ctx)
    expect(disabled.status).toBe("disabled")
    expect(disabled.disabledAt).toBeTruthy()
    const disabledAgain = await kernel.endpoints.disable(endpoint.id, ctx)
    expect(disabledAgain.status).toBe("disabled")

    const enabled = await kernel.endpoints.update(endpoint.id, {status: "active"}, ctx)
    expect(enabled.status).toBe("active")
    expect(enabled.disabledAt).toBeNull()

    const events = kernel.events.published().map(event => event.name)
    expect(events).toContain("webhooks.endpoint.created")
    expect(events).toContain("webhooks.endpoint.verified")
    expect(events).toContain("webhooks.endpoint.disabled")
    const audits = await adapter.audits.findMany()
    expect(audits.some(audit => audit.action === "endpoint.create" && audit.actorId === "actor-1")).toBe(true)
    expect(audits.some(audit => audit.action === "endpoint.verify")).toBe(true)
    expect(audits.some(audit => audit.action === "endpoint.disable")).toBe(true)
    expect(audits.every(audit => audit.correlationId === "corr-1")).toBe(true)
  })

  it("validates owner, status and URL inputs", async () => {
    const {kernel} = setupKernel()
    await expectCode(kernel.endpoints.create({url: "https://example.com/hook"}, {}), WEBHOOKS_ERRORS.ENDPOINT_INVALID.code)
    await expectCode(
      kernel.endpoints.create({url: "https://example.com/hook", ownerId: "o1", status: "broken" as any}, context()),
      WEBHOOKS_ERRORS.ENDPOINT_INVALID.code,
    )
    await expectCode(
      kernel.endpoints.create({url: "not a url", ownerId: "o1"}, context()),
      WEBHOOKS_ERRORS.ENDPOINT_INVALID.code,
    )
    await expectCode(
      kernel.endpoints.create({url: "", ownerId: "o1"}, context()),
      WEBHOOKS_ERRORS.ENDPOINT_INVALID.code,
    )
    await expectCode(kernel.endpoints.get("missing", context()), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    await expectCode(kernel.endpoints.update("missing", {description: "x"}, context()), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    await expectCode(kernel.endpoints.verify("missing", context()), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    await expectCode(kernel.endpoints.disable("missing", context()), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
  })

  it("blocks SSRF targets: localhost, loopback, private, link-local, metadata, non-http and credentials", async () => {
    const {kernel, adapter} = setupKernel()
    const blocked = [
      "http://example.com/hook",
      "https://localhost/hook",
      "https://sub.localhost/hook",
      "https://127.0.0.1/hook",
      "https://127.1.2.3/hook",
      "https://[::1]/hook",
      "https://0.0.0.0/hook",
      "https://10.0.0.5/hook",
      "https://172.16.4.2/hook",
      "https://192.168.1.10/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://[fe80::1]/hook",
      "https://[fc00::1]/hook",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://service.internal/hook",
      "https://printer.local/hook",
      "https://user:password@example.com/hook",
      "ftp://example.com/hook",
      "file:///etc/passwd",
    ]
    for (const url of blocked) {
      await expectCode(
        kernel.endpoints.create({url, ownerId: "owner-1"}, context()),
        WEBHOOKS_ERRORS.SSRF_BLOCKED.code,
      )
    }
    expect(await adapter.endpoints.count()).toBe(0)
    const refused = kernel.events.published().filter(event => event.name === "webhooks.security.refused")
    expect(refused.length).toBeGreaterThan(0)
    const audits = await adapter.audits.findMany({decision: "deny"})
    expect(audits.length).toBeGreaterThan(0)
    expect(audits.some(audit => audit.action === "security.refused")).toBe(true)
    expect(isPrivateIp("10.0.0.1")).toBe(true)
    expect(isPrivateIp("93.184.216.34")).toBe(false)
  })

  it("supports configurable allowlists and denylists and block actions in update", async () => {
    const {kernel} = setupKernel({
      config: {
        ssrf: {
          allowlist: ["10.0.0.5", "*.allowed.example"],
          denylist: ["blocked.example.com"],
        },
      },
    })
    const ctx = context()
    const allowedIp = await kernel.endpoints.create({url: "https://10.0.0.5/hook"}, ctx)
    expect(allowedIp.id).toBeTruthy()
    const wildcard = await kernel.endpoints.create({url: "https://api.allowed.example/hook"}, ctx)
    expect(wildcard.id).toBeTruthy()
    await expectCode(
      kernel.endpoints.create({url: "https://blocked.example.com/hook", ownerId: "o"}, ctx),
      WEBHOOKS_ERRORS.SSRF_BLOCKED.code,
    )

    const endpoint = await kernel.endpoints.create({url: "https://public.example.com/hook"}, ctx)
    await expectCode(
      kernel.endpoints.update(endpoint.id, {url: "https://127.0.0.1/hook"}, ctx),
      WEBHOOKS_ERRORS.SSRF_BLOCKED.code,
    )
    const other = await kernel.endpoints.create({url: "https://other.example.com/hook"}, ctx)
    const policyBlocked = await kernel.endpoints.update(other.id, {
      securityPolicy: {blockedHosts: ["blocked.policy.example.com"]},
    }, ctx)
    expect(policyBlocked.securityPolicy.blockedHosts).toEqual(["blocked.policy.example.com"])
    await expectCode(
      kernel.endpoints.update(other.id, {url: "https://blocked.policy.example.com/v2"}, ctx),
      WEBHOOKS_ERRORS.SSRF_BLOCKED.code,
    )
  })

  it("uses the injected DNS resolver hook and re-checks SSRF on delivery", async () => {
    let resolveMode: "public" | "private" = "public"
    const {kernel, adapter} = setupKernel({
      dnsLookup: async hostname => hostname === "rebind.example.com"
        ? (resolveMode === "public" ? ["93.184.216.34"] : ["10.1.2.3"])
        : ["93.184.216.34"],
      transport: createFakeTransport().transport,
    })
    await expectCode(
      kernel.endpoints.create({url: "https://localhost/hook", ownerId: "o"}, context()),
      WEBHOOKS_ERRORS.SSRF_BLOCKED.code,
    )
    const ctx = context()
    const endpoint = await kernel.endpoints.create({url: "https://rebind.example.com/hook"}, ctx)
    await kernel.endpoints.verify(endpoint.id, ctx)
    await kernel.subscriptions.create({endpointId: endpoint.id, eventType: "order.created"}, ctx)
    await kernel.signing.createSecret(endpoint.id, ctx)
    resolveMode = "public"
    const transport = createFakeTransport()
    const second = setupKernel({
      dnsLookup: async hostname => resolveMode === "public" ? ["93.184.216.34"] : ["127.0.0.1"],
      transport: transport.transport,
    })
    const ctx2 = context()
    const e2 = await second.kernel.endpoints.create({url: "https://rebind.example.com/hook"}, ctx2)
    await second.kernel.endpoints.verify(e2.id, ctx2)
    await second.kernel.subscriptions.create({endpointId: e2.id, eventType: "order.created"}, ctx2)
    await second.kernel.signing.createSecret(e2.id, ctx2)
    resolveMode = "private"
    const {deliveries} = await second.kernel.delivery.deliverEvent({
      id: "evt-ssrf",
      type: "order.created",
      payload: {ok: true},
    }, ctx2)
    expect(deliveries[0].status).toBe("dead-letter")
    expect(deliveries[0].lastError).toBe("WEBHOOKS_SSRF_BLOCKED")
    expect(transport.calls).toBe(0)
    const attempts = await second.adapter.attempts.findMany({deliveryId: deliveries[0].id})
    expect(attempts[0].status).toBe("blocked")
    expect(await second.adapter.audits.findMany({action: "security.refused"})).not.toHaveLength(0)
    expect(kernel).toBeTruthy()
    expect(adapter).toBeTruthy()
  })

  it("enforces tenant isolation with identical refusal for absent and foreign resources", async () => {
    const {kernel} = setupKernel({config: {multiTenant: true}})
    const alpha = context({tenantId: "alpha", actorId: "a-user"})
    const beta = context({tenantId: "beta", actorId: "b-user"})
    const endpoint = await kernel.endpoints.create({url: "https://example.com/hook"}, alpha)
    expect(endpoint.tenantId).toBe("alpha")
    expect((await kernel.endpoints.list({}, alpha)).length).toBe(1)
    expect((await kernel.endpoints.list({}, beta)).length).toBe(0)

    const foreign = await expectCode(kernel.endpoints.get(endpoint.id, beta), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    const absent = await expectCode(kernel.endpoints.get("does-not-exist", beta), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    expect((foreign as any).code).toBe((absent as any).code)
    await expectCode(kernel.endpoints.verify(endpoint.id, beta), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    await expectCode(kernel.endpoints.disable(endpoint.id, beta), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    await expectCode(kernel.endpoints.update(endpoint.id, {description: "hijack"}, beta), WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND.code)
    await expectCode(kernel.endpoints.list({}, {actorId: "nobody"}), WEBHOOKS_ERRORS.TENANT_FORBIDDEN.code)
    await expectCode(kernel.endpoints.create({url: "https://example.com/hook"}, {actorId: "nobody"}), WEBHOOKS_ERRORS.TENANT_FORBIDDEN.code)
  })

  it("enforces endpoint quotas", async () => {
    const {kernel} = setupKernel({config: {quotas: {maxEndpoints: 1}}})
    await kernel.endpoints.create({url: "https://one.example.com/hook"}, context())
    const error = await expectCode(
      kernel.endpoints.create({url: "https://two.example.com/hook"}, context()),
      WEBHOOKS_ERRORS.QUOTA_EXCEEDED.code,
    )
    expect((error as any).details?.dimension).toBe("endpoints")
  })

  it("exposes validateWebhookUrl for pure checks", async () => {
    const config = (await import("../source/config.ts")).resolveWebhooksConfig({})
    expect((await validateWebhookUrl("https://example.com/hook", {config})).hostname).toBe("example.com")
    await expect(validateWebhookUrl("https://127.0.0.1/hook", {config})).rejects.toMatchObject({code: WEBHOOKS_ERRORS.SSRF_BLOCKED.code})
    expect(createEndpointFixture).toBeDefined()
  })
})

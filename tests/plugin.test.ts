import "reflect-metadata"
import {afterEach, beforeEach, describe, expect, it} from "bun:test"
import {PluginScope, RaitonConfig} from "raiton/core"
import {MemoryWebhooksAdapter} from "../source/adapters/memory.ts"
import {WebhooksPlugin, webhooksHealth} from "../source/plugin.ts"
import {setWebhooksAdapter, subscribeWebhooksEventBus, WebhooksRuntime} from "../source/kernel.ts"
import {ALL_CAPABILITIES, context, setupKernel} from "./helpers.ts"

beforeEach(() => {
  WebhooksRuntime.reset()
  setWebhooksAdapter(null)
  RaitonConfig.reset()
})

afterEach(() => {
  WebhooksRuntime.reset()
  setWebhooksAdapter(null)
  RaitonConfig.reset()
})

describe("WebhooksPlugin", () => {
  it("configures the runtime, adapter, health and lifecycle events", async () => {
    const adapter = new MemoryWebhooksAdapter()
    ;(RaitonConfig.current as any).set("webhooks", {
      enabled: true,
      module: {
        capabilities: [...ALL_CAPABILITIES],
        delivery: {backoffMs: 0, maxAttempts: 1},
      },
    })
    setWebhooksAdapter(adapter)
    const scope = new PluginScope()
    const plugin = new WebhooksPlugin()
    await plugin.setup(scope)
    const kernel = WebhooksRuntime.current!
    expect(kernel).toBeTruthy()
    expect(kernel.adapter.name).toBe("memory")
    expect(kernel.events.published().some(event => event.name === "webhooks.installation.completed")).toBe(true)
    const health = await webhooksHealth(kernel)
    expect(health.status).toBe("healthy")
    expect(health.adapter).toBe("memory")
    expect(health.adapterVersion).toBe("0.1.0-beta.2")
    expect(health.capabilities).toEqual([...ALL_CAPABILITIES])
    expect(health.checks.find(check => check.name === "secret:WEBHOOKS_SIGNING_KEY")?.status).toBe("pass")
    // Re-running on the same scope is idempotent (no duplicate consumers or hooks).
    const before = kernel.events.published().length
    await plugin.setup(scope)
    expect(WebhooksRuntime.current!.events.published().length).toBe(before)
  })

  it("refuses missing secrets when the module is enabled (fail-closed)", async () => {
    const previousSigning = process.env.WEBHOOKS_SIGNING_KEY
    const previousEncryption = process.env.WEBHOOKS_ENCRYPTION_KEY
    delete process.env.WEBHOOKS_SIGNING_KEY
    delete process.env.WEBHOOKS_ENCRYPTION_KEY
    try {
      ;(RaitonConfig.current as any).set("webhooks", {
        enabled: true,
        module: {capabilities: ["endpoints"]},
      })
      await expect(new WebhooksPlugin().setup(new PluginScope())).rejects.toMatchObject({
        code: "WEBHOOKS_SECRET_MISSING",
      })
    } finally {
      process.env.WEBHOOKS_SIGNING_KEY = previousSigning
      process.env.WEBHOOKS_ENCRYPTION_KEY = previousEncryption
    }
  })

  it("reports an unhealthy diagnostic when no kernel is configured", async () => {
    const health = await webhooksHealth(null)
    expect(health.status).toBe("unhealthy")
    expect(health.checks[0].remediation).toContain("WebhooksPlugin")
  })

  it("consumes host events through the optional event bus helper without a second bus", async () => {
    const {kernel} = setupKernel({
      config: {
        capabilities: [...ALL_CAPABILITIES],
        delivery: {backoffMs: 0, maxAttempts: 1},
        observability: {metrics: true},
      },
    })
    const ctx = context()
    const endpoint = await kernel.endpoints.create({url: "https://bus.example.com/hook"}, ctx)
    await kernel.endpoints.verify(endpoint.id, ctx)
    await kernel.subscriptions.create({endpointId: endpoint.id, eventType: "order.created"}, ctx)
    await kernel.signing.createSecret(endpoint.id, ctx)

    const handlers = new Map<string, Array<(event: any) => Promise<void> | void>>()
    const bus = {
      on(event: string, handler: (event: any) => Promise<void> | void) {
        const list = handlers.get(event) ?? []
        list.push(handler)
        handlers.set(event, list)
        return () => {
          handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== handler))
        }
      },
    }
    const unsubscribe = subscribeWebhooksEventBus(kernel, bus, ["order.created"])
    expect(handlers.get("order.created")?.length).toBe(1)
    await handlers.get("order.created")![0]({
      eventId: "host-evt-1",
      name: "order.created",
      payload: {orderId: "o-1"},
      metadata: {tenantId: null, actorId: "host"},
    })
    const deliveries = await kernel.delivery.list({}, ctx)
    expect(deliveries.total).toBe(1)
    expect(deliveries.items[0].eventId).toBe("host-evt-1")
    unsubscribe()
    expect(handlers.get("order.created")?.length).toBe(0)
  })
})

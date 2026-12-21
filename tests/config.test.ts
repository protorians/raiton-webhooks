import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {
  DEFAULT_WEBHOOKS_CONFIG,
  capabilityCode,
  capabilitySummary,
  normalizeCapability,
  resolveCapabilities,
  resolveWebhooksConfig,
  validateCapabilityComposition,
  validateWebhooksSecrets,
} from "../source/config.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "../source/errors.ts"
import {MemoryWebhooksAdapter, validateWebhooksAdapter} from "../source/adapters/memory.ts"
import {createWebhooksKernel, WebhooksRuntime} from "../source/kernel.ts"
import {webhooksHealth} from "../source/plugin.ts"
import {ALL_CAPABILITIES, setupKernel} from "./helpers.ts"

function expectWebhooksError(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(WebhooksError)
    expect((error as WebhooksError).code).toBe(code)
    return
  }
  throw new Error(`Expected ${code}`)
}

describe("configuration and capabilities", () => {
  it("resolves safe fail-closed defaults", () => {
    const resolved = resolveWebhooksConfig({})
    expect(resolved.capabilities).toEqual(["foundation", "endpoints"])
    expect(resolved.multiTenant).toBe(false)
    expect(resolved.delivery.timeoutMs).toBe(10_000)
    expect(resolved.delivery.maxAttempts).toBe(5)
    expect(resolved.delivery.backoffMs).toBe(1_000)
    expect(resolved.delivery.backoffMultiplier).toBe(2)
    expect(resolved.delivery.batchSize).toBe(50)
    expect(resolved.signing.timestampToleranceSeconds).toBe(300)
    expect(resolved.signing.overlapSeconds).toBe(3_600)
    expect(resolved.replay.requireConfirmation).toBe(true)
    expect(resolved.ssrf.allowHttp).toBe(false)
    expect(resolved.ssrf.allowPrivate).toBe(false)
    expect(resolved.quotas.maxEndpoints).toBe(1_000)
    expect(resolved.logs.retentionDays).toBe(30)
    expect(resolved.persistence.dialect).toBe("postgres")
    expect(resolved.persistence.tablePrefix).toBe("webhooks_")
    expect(resolved.secrets.signingKeyEnv).toBe("WEBHOOKS_SIGNING_KEY")
    expect(resolved.secrets.encryptionKeyEnv).toBe("WEBHOOKS_ENCRYPTION_KEY")
    expect(resolved.observability.metrics).toBe(false)
    expect(DEFAULT_WEBHOOKS_CONFIG.persistence.manifest).toBe("raiton-webhooks.persistence.json")
  })

  it("normalizes canonical names, numeric codes and aliases", () => {
    expect(normalizeCapability("002")).toBe("endpoints")
    expect(normalizeCapability("2")).toBe("endpoints")
    expect(normalizeCapability("signature")).toBe("signing")
    expect(normalizeCapability("delivery-logs")).toBe("logs")
    expect(capabilityCode("006")).toBe("006")
    expect(resolveCapabilities(["002", "003", "004"])).toEqual([
      "foundation", "endpoints", "subscriptions", "signing",
    ])
    expect(resolveCapabilities(["002", "003", "005", "006", "007"])).toEqual([
      "foundation", "endpoints", "subscriptions", "delivery", "replay", "logs",
    ])
    expect(resolveCapabilities(["endpoint", "subs", "hmac"])).toEqual([
      "foundation", "endpoints", "subscriptions", "signing",
    ])
    expect(resolveCapabilities(["foundation"])).toEqual(["foundation"])
  })

  it("refuses unknown capabilities and missing dependencies (fail-closed)", () => {
    expectWebhooksError(() => resolveCapabilities(["unknown"]), WEBHOOKS_ERRORS.CAPABILITY_UNKNOWN.code)
    expectWebhooksError(() => resolveCapabilities(["subscriptions"]), WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectWebhooksError(() => resolveCapabilities(["signing"]), WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectWebhooksError(() => resolveCapabilities(["delivery"]), WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectWebhooksError(() => resolveCapabilities(["replay"]), WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectWebhooksError(() => resolveCapabilities(["logs"]), WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code)
    expectWebhooksError(() => resolveCapabilities(["endpoints", "replay"]), WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code)
  })

  it("validates ranges, bounds, dialect and composition", () => {
    expectWebhooksError(() => resolveWebhooksConfig({delivery: {timeoutMs: 0}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({delivery: {maxAttempts: 0}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({delivery: {maxAttempts: 21}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({delivery: {batchSize: 0}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({delivery: {backoffMultiplier: 0.5}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({replay: {maxDeliveriesPerRequest: 0}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({signing: {timestampToleranceSeconds: 0}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({quotas: {maxReplayPerDay: 0}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({ssrf: {allowlist: [""]}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({persistence: {dialect: "oracle" as any}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expectWebhooksError(() => resolveWebhooksConfig({observability: {logLevel: "verbose" as any}}), WEBHOOKS_ERRORS.CONFIG_INVALID.code)
    expect(() => validateCapabilityComposition(resolveWebhooksConfig({capabilities: [...ALL_CAPABILITIES]}))).not.toThrow()
    expectWebhooksError(
      () => validateCapabilityComposition({...DEFAULT_WEBHOOKS_CONFIG, capabilities: ["foundation", "delivery"]}),
      WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY.code,
    )
    expect(capabilitySummary(resolveWebhooksConfig({capabilities: ["endpoints"]})).filter(item => item.enabled).map(item => item.id))
      .toEqual(["foundation", "endpoints"])
  })

  it("fails closed when required secrets are missing", () => {
    const config = resolveWebhooksConfig({})
    expectWebhooksError(() => validateWebhooksSecrets(config, {}), WEBHOOKS_ERRORS.SECRET_MISSING.code)
    expectWebhooksError(
      () => validateWebhooksSecrets(config, {WEBHOOKS_SIGNING_KEY: "a"}),
      WEBHOOKS_ERRORS.SECRET_MISSING.code,
    )
    expect(() => validateWebhooksSecrets(config, {
      WEBHOOKS_SIGNING_KEY: "a",
      WEBHOOKS_ENCRYPTION_KEY: "b",
    })).not.toThrow()
  })

  it("refuses incomplete adapters and names every missing operation", () => {
    expect(() => validateWebhooksAdapter(new MemoryWebhooksAdapter())).not.toThrow()
    expectWebhooksError(() => validateWebhooksAdapter(null), WEBHOOKS_ERRORS.ADAPTER_MISSING.code)
    try {
      validateWebhooksAdapter({
        name: "broken",
        version: "1",
        capabilities: [],
        transaction: async () => undefined,
      })
      throw new Error("expected failure")
    } catch (error) {
      expect((error as WebhooksError).code).toBe(WEBHOOKS_ERRORS.ADAPTER_INCOMPLETE.code)
      expect((error as WebhooksError).details?.missing).toContain("endpoints.findById")
      expect((error as WebhooksError).details?.missing).toContain("deliveries.create")
      expect((error as WebhooksError).details?.missing).toContain("audits.findById")
    }
  })

  it("rejects adapters that do not support active capabilities", () => {
    const adapter = new MemoryWebhooksAdapter()
    ;(adapter as any).capabilities = ["foundation", "endpoints"]
    expect(() => createWebhooksKernel({capabilities: ["foundation", "endpoints", "subscriptions", "delivery"]}, {
      adapter,
      validateSecrets: false,
    })).toThrow(expect.objectContaining({code: WEBHOOKS_ERRORS.ADAPTER_INCOMPLETE.code}))
    WebhooksRuntime.reset()
  })

  it("memory transactions roll back on failure and serialize", async () => {
    const adapter = new MemoryWebhooksAdapter()
    await adapter.endpoints.create({
      ownerId: "o1",
      url: "https://example.com/a",
      status: "active",
      verified: true,
      securityPolicy: {allowHttp: false, allowedHosts: [], blockedHosts: []},
      tenantId: null,
    })
    await expect(adapter.transaction(async tx => {
      await tx.endpoints.create({
        ownerId: "o2",
        url: "https://example.com/b",
        status: "active",
        verified: true,
        securityPolicy: {allowHttp: false, allowedHosts: [], blockedHosts: []},
        tenantId: null,
      })
      throw new Error("rollback")
    })).rejects.toThrow("rollback")
    expect(await adapter.endpoints.count()).toBe(1)
  })

  it("does not mount disabled capabilities and writes no records", async () => {
    const {kernel, adapter} = setupKernel({
      config: {capabilities: ["foundation", "endpoints"]},
    })
    const endpoint = await kernel.endpoints.create({url: "https://example.com/hook"}, {actorId: "u1"})
    expect(endpoint.status).toBe("pending")
    await expect(kernel.subscriptions.create({endpointId: endpoint.id, eventType: "a"}, {actorId: "u1"}))
      .rejects.toMatchObject({code: WEBHOOKS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.subscriptions.list({}, {actorId: "u1"}))
      .rejects.toMatchObject({code: WEBHOOKS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.signing.createSecret(endpoint.id, {actorId: "u1"}))
      .rejects.toMatchObject({code: WEBHOOKS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.delivery.ingestEvent({type: "a", payload: {}}, {actorId: "u1"}))
      .rejects.toMatchObject({code: WEBHOOKS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.replay.replay({deliveryId: "x", confirm: true}, {actorId: "u1"}))
      .rejects.toMatchObject({code: WEBHOOKS_ERRORS.CAPABILITY_DISABLED.code})
    await expect(kernel.logs.query({}, {actorId: "u1"}))
      .rejects.toMatchObject({code: WEBHOOKS_ERRORS.CAPABILITY_DISABLED.code})
    expect(await adapter.subscriptions.count()).toBe(0)
    expect(await adapter.secrets.count()).toBe(0)
    expect(await adapter.deliveries.count()).toBe(0)
  })

  it("reports diagnostics: no kernel, healthy install and pending migrations", async () => {
    WebhooksRuntime.reset()
    const missing = await webhooksHealth(null)
    expect(missing.status).toBe("unhealthy")
    expect(missing.checks[0].remediation).toContain("WebhooksPlugin")

    const {kernel} = setupKernel()
    const healthy = await webhooksHealth(kernel)
    expect(healthy.status).toBe("healthy")
    expect(healthy.adapter).toBe("memory")
    expect(healthy.adapterVersion).toBe("0.1.0-beta.1")
    expect(healthy.capabilities).toEqual([...ALL_CAPABILITIES])
    expect(healthy.pendingMigrations).toEqual([])
    expect(healthy.checks.find(check => check.name === "secret:WEBHOOKS_SIGNING_KEY")?.status).toBe("pass")
    expect(healthy.checks.find(check => check.name === "endpoints")?.status).toBe("pass")
    expect(healthy.checks.find(check => check.name === "dlq")?.status).toBe("pass")
    expect(healthy.checks.find(check => check.name === "replay")?.status).toBe("pass")
    expect(healthy.checks.find(check => check.name === "migrations")?.status).toBe("pass")
    expect(healthy.counts?.endpoints).toBe(0)

    const {kernel: pending} = setupKernel({
      config: {persistence: {orm: "drizzle", manifest: "missing-manifest.json"}},
    })
    const degraded = await webhooksHealth(pending)
    expect(degraded.status).toBe("degraded")
    expect(degraded.pendingMigrations).toEqual(["drizzle:initial"])
    expect(degraded.checks.find(check => check.name === "migrations")?.remediation).toContain("raiton webhooks generate")
  })
})

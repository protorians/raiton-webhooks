import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import fs from "node:fs"
import path from "node:path"
import {resolveArtifacts} from "raiton/core"
import * as pkg from "../source/index.ts"
import * as artifacts from "../source/artifacts.ts"
import "./helpers.ts"

const packageRoot = path.join(import.meta.dir, "..")
const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf-8"))

describe("@raiton/webhooks public surface", () => {
  it("exposes the package barrel and version", () => {
    expect(pkg.PACKAGE_NAME).toBe("@raiton/webhooks")
    expect(pkg.PACKAGE_VERSION).toBe("0.1.0-beta.2")
    expect(manifest.name).toBe("@raiton/webhooks")
    expect(manifest.version).toBe("0.1.0-beta.2")
    expect(manifest.main).toBe("./source/index.ts")
    expect(manifest.types).toBe("./source/index.ts")
    expect(manifest.type).toBe("module")
    expect(manifest.bin["raiton-webhooks"]).toBe("source/bin/index.ts")
    expect(manifest.dependencies.commander).toBe("^14.0.2")
  })

  it("declares raiton CLI and Artifact Bridge entry points", () => {
    expect(manifest.raiton?.artifacts).toBe("./source/artifacts.ts")
    expect(manifest.raiton?.cli).toBe("./main.console.ts")
    expect(fs.existsSync(path.join(packageRoot, manifest.raiton.artifacts))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, manifest.raiton.cli))).toBe(true)
  })

  it("ships every export target and documented file", () => {
    for (const [key, target] of Object.entries(manifest.exports as Record<string, string>)) {
      if (target.includes("*")) continue
      expect(fs.existsSync(path.join(packageRoot, target))).toBe(true)
      expect(key.length).toBeGreaterThan(0)
    }
    for (const required of ["source", "main.console.ts", "README.md", "README.fr.md", "docs", "CHANGELOG.md", "llms.txt", "AGENTS.md"]) {
      expect(manifest.files).toContain(required)
      expect(fs.existsSync(path.join(packageRoot, required))).toBe(true)
    }
    expect(fs.existsSync(path.join(packageRoot, "README.en.md"))).toBe(false)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.md"))).toBe(true)
    expect(fs.existsSync(path.join(packageRoot, "docs/errors.fr.md"))).toBe(true)
  })

  it("has no local or workspace dependencies and keeps optional peers optional", () => {
    const serialized = JSON.stringify(manifest)
    expect(serialized).not.toMatch(/"(workspace:|file:|link:|portal:)/)
    for (const peer of ["@raiton/vault", "@raiton/compliance", "@raiton/auth", "@raiton/notify", "@raiton/studio", "@raiton/agents", "@raiton/ai", "@raiton/workflow"]) {
      expect(manifest.peerDependencies[peer]).toBeDefined()
      expect(manifest.peerDependenciesMeta[peer]?.optional).toBe(true)
    }
    const sourceFiles = fs.readdirSync(path.join(packageRoot, "source"), {recursive: true})
      .filter((entry: any) => String(entry).endsWith(".ts"))
    for (const file of sourceFiles) {
      const content = fs.readFileSync(path.join(packageRoot, "source", String(file)), "utf-8")
      expect(content).not.toMatch(/from\s+["']@raiton\/(vault|compliance|auth|notify|studio|agents|ai|workflow)["']/)
      expect(content).not.toMatch(/from\s+["']\.\.\/raiton-/)
      expect(content).not.toMatch(/from\s+["'](?:@prisma\/client|drizzle-orm|typeorm|kysely|sequelize|mongoose)["']/)
    }
  })

  it("documents both languages with aligned selectors", () => {
    const readme = fs.readFileSync(path.join(packageRoot, "README.md"), "utf-8")
    const readmeFr = fs.readFileSync(path.join(packageRoot, "README.fr.md"), "utf-8")
    expect(readme).toContain("**English** | [Français](./README.fr.md)")
    expect(readmeFr).toContain("[English](./README.md) | **Français**")
    const errors = fs.readFileSync(path.join(packageRoot, "docs/errors.md"), "utf-8")
    const errorsFr = fs.readFileSync(path.join(packageRoot, "docs/errors.fr.md"), "utf-8")
    expect(errors).toContain("**English** | [Français](./errors.fr.md)")
    expect(errorsFr).toContain("[English](./errors.md) | **Français**")
    for (const error of Object.values(pkg.WEBHOOKS_ERRORS)) {
      expect(errors).toContain(error.code)
      expect(errorsFr).toContain(error.code)
    }
  })

  it("exposes services, contracts, surfaces and persistence helpers", () => {
    expect(pkg.WebhooksKernel).toBeDefined()
    expect(pkg.WebhooksRuntime).toBeDefined()
    expect(pkg.MemoryWebhooksAdapter).toBeDefined()
    expect(pkg.WebhooksPlugin).toBeDefined()
    expect(pkg.EndpointsService).toBeDefined()
    expect(pkg.SubscriptionsService).toBeDefined()
    expect(pkg.SigningService).toBeDefined()
    expect(pkg.DeliveryService).toBeDefined()
    expect(pkg.ReplayService).toBeDefined()
    expect(pkg.LogsService).toBeDefined()
    expect(pkg.WebhooksError).toBeDefined()
    expect(pkg.WEBHOOKS_ERRORS.SSRF_BLOCKED.code).toBe("WEBHOOKS_SSRF_BLOCKED")
    expect(pkg.CAPABILITY_DEFINITIONS).toHaveLength(7)
    expect(pkg.CANONICAL_ENTITIES.map(entity => entity.name)).toEqual([
      "Endpoint", "Subscription", "Secret", "EventDelivery", "Attempt", "Replay", "DeliveryLog", "Audit",
    ])
    expect(pkg.WEBHOOKS_AGENT_TOOLS.map(tool => tool.name)).toEqual([
      "webhooks.endpoint", "webhooks.replay", "webhooks.deliveries",
    ])
    expect(Object.keys(pkg.WEBHOOKS_EVENTS)).toHaveLength(14)
    expect(pkg.WEBHOOKS_HTTP_CONTRACTS.length).toBeGreaterThan(15)
    expect(pkg.WEBHOOKS_STUDIO_RESOURCES.length).toBe(7)
  })

  it("declares decorator metadata", () => {
    class Listener {
      @pkg.WebhookEvent({eventType: "order.created", description: "Order created"})
      onOrder!: unknown
    }
    expect(pkg.webhookEventMetadata(Listener)[0].eventType).toBe("order.created")
    expect(pkg.webhookEventMetadata(Listener)[0].property).toBe("onOrder")
  })
})

describe("artifact bridge", () => {
  it("exposes the plugin, health and mountable artifacts", () => {
    expect(artifacts.WebhooksPlugin).toBeDefined()
    expect(typeof artifacts.webhooksHealth).toBe("function")
    expect(artifacts.WebhooksController).toBeDefined()
    expect(artifacts.WebhooksMcpServer).toBeDefined()
    expect(artifacts.WebhooksGraphQLResolver).toBeDefined()
    expect(artifacts.WebhooksStarted).toBeDefined()
    expect(artifacts.WebhooksRuntime).toBeDefined()
    expect(artifacts.WEBHOOKS_AGENT_TOOLS.length).toBeGreaterThan(0)
  })

  it("is mountable by the Raiton bridge classifier", () => {
    const resolved = resolveArtifacts(artifacts)
    expect(resolved.find(artifact => artifact.name === "WebhooksPlugin")?.kind).toBe("plugin")
    expect(resolved.find(artifact => artifact.name === "WebhooksController")?.kind).toBe("controller")
    expect(resolved.find(artifact => artifact.name === "WebhooksMcpServer")?.kind).toBe("mcp")
    expect(resolved.find(artifact => artifact.name === "WebhooksMaintenanceScheduler")?.kind).toBe("scheduler")
  })
})

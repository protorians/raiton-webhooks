import "reflect-metadata"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {afterEach, beforeEach, describe, expect, it} from "bun:test"
import "./helpers.ts"
import {WebhooksCliService} from "../source/cli/service.ts"
import {
  applyPlan,
  buildPlan,
  buildSqlSchema,
  checkAgainstManifest,
  generationCatalog,
  MANIFEST_FILE,
  readManifest,
  writeSqlSchema,
} from "../source/persistence/generator.ts"
import {WebhooksRuntime} from "../source/kernel.ts"
import {createClock, createFakeTransport, context, setupKernel} from "./helpers.ts"

let workdir: string

beforeEach(() => {
  workdir = fs.mkdtempSync(path.join(os.tmpdir(), "raiton-webhooks-"))
  fs.writeFileSync(path.join(workdir, "package.json"), JSON.stringify({name: "fixture", dependencies: {}}))
})

afterEach(() => {
  WebhooksRuntime.reset()
  fs.rmSync(workdir, {recursive: true, force: true})
})

describe("persistence model and generator", () => {
  const capabilities = ["foundation", "endpoints", "subscriptions", "delivery"] as const

  it("generates only entities of active capabilities", () => {
    const plan = buildPlan({
      workdir,
      orm: "drizzle",
      dialect: "postgres",
      capabilities: [...capabilities],
      artifacts: ["schema", "model", "repository", "migration", "adapter"],
    })
    expect(plan.entities).toEqual(["Endpoint", "Subscription", "EventDelivery", "Attempt", "Audit"])
    expect(plan.entities).not.toContain("Secret")
    expect(plan.entities).not.toContain("Replay")
    expect(plan.entities).not.toContain("DeliveryLog")
    expect(plan.files.some(file => file.capability === "signing")).toBe(false)
    const applied = applyPlan({
      workdir,
      orm: "drizzle",
      dialect: "postgres",
      capabilities: [...capabilities],
      artifacts: ["schema", "model", "repository", "migration", "adapter"],
      mode: "create",
    }, plan)
    expect(applied.conflicts).toEqual([])
    expect(applied.applied.length).toBeGreaterThan(0)
    for (const file of plan.files) {
      const absolute = path.join(workdir, file.path)
      expect(fs.existsSync(absolute)).toBe(true)
      expect(fs.readFileSync(absolute, "utf-8")).toContain("@raiton-webhooks-generated")
    }
    const manifest = readManifest(workdir).manifest!
    expect(manifest.orm).toBe("drizzle")
    expect(manifest.capabilities).toEqual([...capabilities])
    expect(manifest.entities.map(entity => entity.name)).toContain("EventDelivery")
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(true)
  })

  it("builds plans for every ORM and dialect without emitting secrets", () => {
    for (const orm of ["prisma", "drizzle", "typeorm", "kysely", "sequelize", "generic"] as const) {
      const plan = buildPlan({
        workdir,
        orm,
        dialect: "postgres",
        capabilities: ["foundation", "endpoints", "subscriptions", "signing", "delivery", "replay", "logs"],
          artifacts: ["schema", "model", "repository", "migration", "adapter"],
      })
      expect(plan.files.length).toBeGreaterThan(0)
      expect(plan.files.every(file => file.content.includes("@raiton-webhooks-generated"))).toBe(true)
      expect(plan.files.some(file => /password\s*[:=]\s*["'][^"']+["']/.test(file.content))).toBe(false)
      expect(plan.files.some(file => /whsec_[A-Za-z0-9_-]{8,}/.test(file.content))).toBe(false)
    }
    const postgres = buildSqlSchema("postgres", ["foundation", "endpoints", "subscriptions", "signing", "delivery"])
    expect(postgres).toContain("CREATE TABLE IF NOT EXISTS webhooks_endpoint")
    expect(postgres).toContain("CREATE TABLE IF NOT EXISTS webhooks_secret")
    expect(postgres).toContain("jsonb")
    expect(postgres).toContain("uuid")
    const mysql = buildSqlSchema("mysql", ["foundation", "endpoints"])
    expect(mysql).toContain("char(36)")
    expect(mysql).toContain("datetime(3)")
    const sqlite = buildSqlSchema("sqlite", ["foundation", "endpoints"])
    expect(sqlite).toContain("webhooks_endpoint")
    expect(sqlite).toContain("text")
    const sqlPath = writeSqlSchema(workdir, "sqlite", ["foundation", "endpoints"])
    expect(fs.existsSync(path.join(workdir, sqlPath))).toBe(true)
  })

  it("preserves extension zones in patch mode, detects unmarked files and checks manifests", () => {
    const base = {
      workdir,
      orm: "drizzle" as const,
      dialect: "postgres" as const,
      capabilities: ["foundation", "endpoints"],
      entities: ["Endpoint"],
      artifacts: ["repository" as const],
      mode: "patch" as const,
    }
    const plan = buildPlan(base)
    applyPlan(base, plan)
    const target = path.join(workdir, plan.files[0].path)
    const existing = fs.readFileSync(target, "utf-8").replace(
      "// Zone d'extension conservée lors des régénérations.",
      "// CUSTOM ENRICHMENT",
    )
    fs.writeFileSync(target, existing, "utf-8")
    const applied = applyPlan(base, buildPlan(base))
    expect(applied.conflicts).toEqual([])
    expect(fs.readFileSync(target, "utf-8")).toContain("// CUSTOM ENRICHMENT")
    fs.writeFileSync(target, "export const manual = true\n", "utf-8")
    const conflict = applyPlan(base, buildPlan(base))
    expect(conflict.conflicts.some(item => item.path === plan.files[0].path)).toBe(true)

    const catalog = generationCatalog(["endpoints", "subscriptions"], "Subscription")
    expect(catalog).toHaveLength(1)
    expect(catalog[0].capability).toBe("subscriptions")
    expect(catalog[0].entities[0].dependencies).toContain("Endpoint")
    expect(() => checkAgainstManifest(workdir, "drizzle")).not.toThrow()
    expect(() => checkAgainstManifest(workdir, "prisma")).toThrow()
  })
})

describe("CLI", () => {
  it("initializes configuration, manifests, plugin entry and persistence plan", async () => {
    const cli = new WebhooksCliService(workdir)
    const dryRun = await cli.init({dryRun: true, capabilities: "endpoints,subscriptions,signing,delivery,replay,logs"})
    expect(dryRun.code).toBe(0)
    expect((dryRun.data as any).dryRun).toBe(true)
    expect((dryRun.data as any).files).toContain("raiton-webhooks.config.json")
    expect(fs.existsSync(path.join(workdir, "raiton-webhooks.config.json"))).toBe(false)

    const init = await cli.init({
      yes: true,
      capabilities: "endpoints,subscriptions,signing,delivery,replay,logs",
      orm: "drizzle",
      dialect: "postgres",
      withPersistence: true,
    })
    expect(init.code).toBe(0)
    const config = JSON.parse(fs.readFileSync(path.join(workdir, "raiton-webhooks.config.json"), "utf-8"))
    expect(config.configVersion).toBe(1)
    expect(config.capabilities).toEqual(["foundation", "endpoints", "subscriptions", "signing", "delivery", "replay", "logs"])
    expect(config.persistence.orm).toBe("drizzle")
    expect(config.persistence.manifest).toBe(MANIFEST_FILE)
    expect(fs.existsSync(path.join(workdir, "main.console.ts"))).toBe(true)
    expect(fs.readFileSync(path.join(workdir, "main.console.ts"), "utf-8")).toContain("@raiton/webhooks")
    expect(fs.existsSync(path.join(workdir, "raiton-webhooks.manifest.json"))).toBe(true)
    expect(fs.existsSync(path.join(workdir, MANIFEST_FILE))).toBe(true)
    expect(fs.existsSync(path.join(workdir, "source/webhooks/persistence/sql/schema.postgres.sql"))).toBe(true)
    const install = JSON.parse(fs.readFileSync(path.join(workdir, "raiton-webhooks.manifest.json"), "utf-8"))
    expect(install.adapter).toBe("memory")
    expect(install.plugin).toBe("WebhooksPlugin")
    expect(install.entities).toContain("Endpoint")
    expect((init.data as any).files).toContain(MANIFEST_FILE)
  })

  it("refuses to overwrite without --force/--yes and validates capabilities", async () => {
    const cli = new WebhooksCliService(workdir)
    expect((await cli.init({yes: true, capabilities: "endpoints"})).code).toBe(0)
    const second = await cli.init({capabilities: "delivery"})
    expect(second.code).toBe(2)
    expect((second.data as any).code).toBe("WEBHOOKS_IDEMPOTENCY_CONFLICT")
    const forced = await cli.init({force: true, capabilities: "endpoints,subscriptions,delivery"})
    expect(forced.code).toBe(0)
    const unknown = await cli.init({force: true, capabilities: "nope"})
    expect(unknown.code).toBe(2)
    expect((unknown.data as any).code).toBe("WEBHOOKS_CAPABILITY_UNKNOWN")
    const missingDependency = await cli.init({force: true, capabilities: "delivery"})
    expect(missingDependency.code).toBe(2)
    expect((missingDependency.data as any).code).toBe("WEBHOOKS_CAPABILITY_DEPENDENCY")
  })

  it("runs doctor, capabilities and generate with actionable diagnostics", async () => {
    const cli = new WebhooksCliService(workdir)
    await cli.init({yes: true, capabilities: "endpoints,subscriptions,delivery", orm: "drizzle"})
    const capabilities = await cli.capabilities({json: true})
    expect(capabilities.code).toBe(0)
    expect((capabilities.data as any[]).length).toBe(7)
    expect((capabilities.data as any[]).find(item => item.id === "endpoints").enabled).toBe(true)
    expect((capabilities.data as any[]).find(item => item.id === "logs").enabled).toBe(false)
    const details = await cli.capabilities({details: true})
    expect((details.data as any[]).find(item => item.id === "replay").routes).toContain("/webhooks/replay")

    const degraded = await cli.doctor({json: true})
    expect(degraded.code).toBe(1)
    expect((degraded.data as any).status).toBe("degraded")
    expect((degraded.data as any).pendingMigrations).toContain("drizzle:initial")
    expect((degraded.data as any).checks.find((check: any) => check.name === "migrations").remediation)
      .toContain("raiton webhooks generate")

    const generated = await cli.generate({orm: "drizzle", dialect: "postgres"})
    expect(generated.code).toBe(0)
    expect((generated.data as any).files.length).toBeGreaterThan(0)
    expect((generated.data as any).files.some((file: string) => file.endsWith("schema.postgres.sql"))).toBe(true)
    expect((generated.data as any).manifest).toBe(MANIFEST_FILE)
    const healthy = await cli.doctor({json: true})
    expect(healthy.code).toBe(0)
    expect((healthy.data as any).status).toBe("healthy")

    const conflict = await cli.generate({orm: "drizzle", dialect: "postgres"})
    expect(conflict.code).toBe(2)
    expect((conflict.data as any).conflicts.length).toBeGreaterThan(0)
    const forced = await cli.generate({orm: "drizzle", dialect: "postgres", force: true})
    expect(forced.code).toBe(0)
    const dryRun = await cli.generate({orm: "drizzle", dialect: "postgres", dryRun: true, force: true})
    expect(dryRun.code).toBe(0)
    expect((dryRun.data as any).dryRun).toBe(true)
  })

  it("manages endpoints from the CLI with JSON, dry-run and confirmations", async () => {
    const cli = new WebhooksCliService(workdir)
    await cli.init({yes: true, capabilities: "endpoints"})
    const dryRun = await cli.endpoint({action: "create", url: "https://cli.example.com/hook", dryRun: true, json: true})
    expect(dryRun.code).toBe(0)
    expect((dryRun.data as any).dryRun).toBe(true)
    expect((await cli.endpoint({action: "list", json: true}) as any).data.items).toHaveLength(0)

    const created = await cli.endpoint({action: "create", url: "https://cli.example.com/hook", description: "CLI endpoint"})
    expect(created.code).toBe(0)
    const endpoint = (created.data as any).endpoint
    expect(endpoint.ownerId).toBe("cli")
    expect(endpoint.status).toBe("pending")
    const verified = await cli.endpoint({action: "verify", id: endpoint.id})
    expect(verified.code).toBe(0)
    expect((verified.data as any).endpoint.status).toBe("active")
    const listed = await cli.endpoint({action: "list", json: true})
    expect(listed.code).toBe(0)
    expect((listed.data as any).items).toHaveLength(1)

    const refusedDisable = await cli.endpoint({action: "disable", id: endpoint.id})
    expect(refusedDisable.code).toBe(1)
    expect((refusedDisable.data as any).code).toBe("WEBHOOKS_CONFIRMATION_REQUIRED")
    expect((await cli.endpoint({action: "get", id: endpoint.id}) as any).data.endpoint.status).toBe("active")
    const disabled = await cli.endpoint({action: "disable", id: endpoint.id, confirm: true})
    expect(disabled.code).toBe(0)
    expect((disabled.data as any).endpoint.status).toBe("disabled")

    const blocked = await cli.endpoint({action: "create", url: "http://127.0.0.1/hook", owner: "o"})
    expect(blocked.code).toBe(1)
    expect((blocked.data as any).code).toBe("WEBHOOKS_SSRF_BLOCKED")
  })

  it("replays deliveries from the CLI with guard, dry-run, quota and audit", async () => {
    const transport = createFakeTransport({status: 200, body: "ok"})
    const clock = createClock()
    const {kernel} = setupKernel({clock, transport: transport.transport})
    const cli = new WebhooksCliService(workdir).useKernel(kernel)
    const ctx = context({actorId: "cli"})
    const endpoint = await kernel.endpoints.create({url: "https://cli-replay.example.com/hook"}, ctx)
    await kernel.endpoints.verify(endpoint.id, ctx)
    await kernel.subscriptions.create({endpointId: endpoint.id, eventType: "order.created"}, ctx)
    await kernel.signing.createSecret(endpoint.id, ctx)
    const {deliveries} = await kernel.delivery.deliverEvent({id: "evt-cli", type: "order.created", payload: {}}, ctx)
    const deliveryId = deliveries[0].id

    const dryRun = await cli.replay({delivery: deliveryId, dryRun: true, json: true})
    expect(dryRun.code).toBe(0)
    expect((dryRun.data as any).dryRun).toBe(true)
    expect((dryRun.data as any).plannedDeliveryIds).toEqual([deliveryId])

    const guarded = await cli.replay({delivery: deliveryId, actorId: "operator"})
    expect(guarded.code).toBe(1)
    expect((guarded.data as any).code).toBe("WEBHOOKS_REPLAY_GUARD_REQUIRED")

    const replayed = await cli.replay({delivery: deliveryId, confirm: true, reason: "cli retry", actorId: "operator"})
    expect(replayed.code).toBe(0)
    expect((replayed.data as any).replay.status).toBe("completed")
    expect((replayed.data as any).deliveries).toHaveLength(1)
    expect((replayed.data as any).deliveries[0].idempotencyKey).toBe(deliveries[0].idempotencyKey)

    const listed = await cli.replay({list: true, json: true})
    expect(listed.code).toBe(0)
    expect((listed.data as any).total).toBe(1)
    const noTarget = await cli.replay({})
    expect(noTarget.code).toBe(1)
    expect((noTarget.data as any).code).toBe("WEBHOOKS_REPLAY_TARGET_REQUIRED")
  })
})

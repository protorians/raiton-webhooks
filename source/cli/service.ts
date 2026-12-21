import fs from "node:fs"
import path from "node:path"
import {
  CONFIG_FILE,
  DEFAULT_WEBHOOKS_CONFIG,
  MANIFEST_FILE,
  capabilitySummary,
  configPath,
  resolveCapabilities,
  resolveWebhooksConfig,
  writeModuleConfig,
} from "../config.ts"
import {isWebhooksError, WEBHOOKS_ERRORS, WebhooksError} from "../errors.ts"
import {MemoryWebhooksAdapter} from "../adapters/memory.ts"
import {createWebhooksKernel, WebhooksRuntime, type WebhooksKernel} from "../kernel.ts"
import {webhooksHealth} from "../plugin.ts"
import {applyPlan, buildPlan, checkAgainstManifest, writeSqlSchema} from "../persistence/generator.ts"
import {entityForCapabilities} from "../persistence/model.ts"
import {CAPABILITY_DEFINITIONS, type WebhooksModuleConfigInput} from "../types.ts"
import {boolean, list, loadModuleConfig, loadResolvedConfig} from "./runtime.ts"

export interface CliResult {
  code: number
  data?: unknown
  message?: string
}

/** Stable CLI exit codes: 0 success, 1 usage/refusal/diagnostic, 2 prerequisite/conflict. */
export const CLI_EXIT_CODES = {success: 0, refused: 1, prerequisite: 2} as const

const EXIT = CLI_EXIT_CODES
const INSTALL_MANIFEST = "raiton-webhooks.manifest.json"

function result(code: number, data?: unknown, message?: string): CliResult {
  return {code, data, message}
}

function errorResult(error: unknown): CliResult {
  if (isWebhooksError(error)) {
    const prerequisite = error.status === 409 || error.status === 500
    const code = prerequisite ? EXIT.prerequisite : EXIT.refused
    return result(code, {error: true, ...error.toJSON()}, error.message)
  }
  const anyError = error as any
  return result(EXIT.refused, {
    error: true,
    code: "WEBHOOKS_INTERNAL_ERROR",
    message: anyError?.message ?? String(error),
  }, anyError?.message ?? String(error))
}

export class WebhooksCliService {
  private kernels = new Map<string, WebhooksKernel>()

  constructor(private readonly workdir: string) {}

  /** Inject a configured kernel (useful for tests and embedded usage). */
  useKernel(kernel: WebhooksKernel): this {
    this.kernels.set(this.workdir, kernel)
    WebhooksRuntime.use(kernel)
    return this
  }

  private async kernel(options: {validateSecrets?: boolean} = {}): Promise<WebhooksKernel> {
    const cached = this.kernels.get(this.workdir)
    if (cached) return cached
    const config = await loadResolvedConfig(this.workdir)
    const kernel = createWebhooksKernel(config, {
      adapter: new MemoryWebhooksAdapter(),
      validateSecrets: options.validateSecrets ?? false,
    })
    this.kernels.set(this.workdir, kernel)
    WebhooksRuntime.use(kernel)
    return kernel
  }

  private ctx(options: Record<string, any>): {actorId: string; tenantId: string | null; correlationId: string | null} {
    return {
      actorId: options.actorId ?? "cli",
      tenantId: options.tenantId ?? null,
      correlationId: options.correlationId ?? null,
    }
  }

  async init(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const existing = configPath(this.workdir)
      const force = boolean(options.force) || boolean(options.yes)
      if (existing && !force) {
        return result(EXIT.prerequisite, {
          error: true,
          code: WEBHOOKS_ERRORS.IDEMPOTENCY_CONFLICT.code,
          file: path.relative(this.workdir, existing),
          message: "Une configuration existe déjà. Relancez avec --yes ou --force pour la fusionner.",
        }, "Une configuration existe déjà. Relancez avec --yes ou --force pour la fusionner.")
      }
      const current = await loadModuleConfig(this.workdir).catch(() => null)
      const capabilities = resolveCapabilities(
        options.capabilities
          ? list(options.capabilities)
          : current?.capabilities ?? DEFAULT_WEBHOOKS_CONFIG.capabilities,
      )
      const orm = options.orm ?? current?.persistence?.orm ?? null
      const dialect = options.dialect ?? current?.persistence?.dialect ?? "postgres"
      const configInput: WebhooksModuleConfigInput = {
        ...(current ?? {}),
        capabilities,
        multiTenant: options.multiTenant !== undefined
          ? boolean(options.multiTenant)
          : Boolean(current?.multiTenant),
        persistence: {
          ...(current?.persistence ?? {}),
          orm,
          dialect,
          directory: options.directory ?? current?.persistence?.directory ?? "source/database",
          tablePrefix: "webhooks_",
          strategy: "row",
          manifest: MANIFEST_FILE,
        },
      }
      const resolved = resolveWebhooksConfig(configInput)
      const dryRun = boolean(options.dryRun)
      const outputs: string[] = []
      const plannedOutputs: string[] = [CONFIG_FILE, INSTALL_MANIFEST]
      if (!dryRun) {
        writeModuleConfig(this.workdir, configInput, true)
        outputs.push(CONFIG_FILE)
      }
      const cliManifest = path.join(this.workdir, "main.console.ts")
      if (!fs.existsSync(cliManifest)) {
        plannedOutputs.push("main.console.ts")
        if (!dryRun) {
          fs.writeFileSync(cliManifest, [
            "import {defineCli} from \"raiton/core\"",
            "",
            "export default defineCli({",
            "  packages: [\"@raiton/webhooks\"],",
            "})",
            "",
          ].join("\n"), "utf-8")
          outputs.push("main.console.ts")
        }
      } else if (!fs.readFileSync(cliManifest, "utf-8").includes("@raiton/webhooks")) {
        plannedOutputs.push("main.console.ts (à compléter: packages: [\"@raiton/webhooks\"])")
      }
      const entities = entityForCapabilities(resolved.capabilities).map(entity => entity.name)
      const migrations = orm ? [`${orm}:initial`] : []
      plannedOutputs.push(INSTALL_MANIFEST)
      if (!dryRun) {
        fs.writeFileSync(path.join(this.workdir, INSTALL_MANIFEST), JSON.stringify({
          schemaVersion: 1,
          package: "@raiton/webhooks",
          version: "0.1.0-beta.1",
          plugin: "WebhooksPlugin",
          adapter: "memory",
          config: CONFIG_FILE,
          capabilities: resolved.capabilities,
          orm,
          dialect,
          entities,
          migrations,
          generatedAt: new Date().toISOString(),
        }, null, 2) + "\n", "utf-8")
        outputs.push(INSTALL_MANIFEST)
      }
      if (boolean(options.withPersistence)) {
        const planOptions = {
          workdir: this.workdir,
          orm: (orm ?? "generic") as any,
          dialect: dialect as any,
          capabilities: resolved.capabilities,
          artifacts: ["schema", "model", "repository", "migration", "adapter"] as any,
          tablePrefix: resolved.persistence.tablePrefix,
          tenantStrategy: resolved.persistence.strategy,
          mode: "create" as const,
        }
        const plan = buildPlan(planOptions)
        const applied = applyPlan(planOptions, plan, dryRun)
        if (applied.conflicts.length) {
          return result(EXIT.prerequisite, {conflicts: applied.conflicts, applied: applied.applied}, "Conflits de génération détectés.")
        }
        outputs.push(...applied.applied.map(file => file.path), MANIFEST_FILE)
        plannedOutputs.push(...plan.files.map(file => file.path), MANIFEST_FILE)
        if (!dryRun) {
          const sqlPath = writeSqlSchema(this.workdir, dialect as any, resolved.capabilities, resolved.persistence.tablePrefix)
          outputs.push(sqlPath)
        }
      }
      const files = dryRun ? plannedOutputs : outputs
      return result(EXIT.success, {
        config: CONFIG_FILE,
        capabilities: resolved.capabilities,
        orm,
        dialect,
        adapter: "memory",
        plugin: "WebhooksPlugin",
        manifest: INSTALL_MANIFEST,
        entities,
        migrations,
        files,
        dryRun,
      }, `Initialisation terminée. Capacités actives: ${capabilities.join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async endpoint(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const action = String(options.action ?? (options.url ? "create" : (options.id || options.endpointId) ? "get" : "list"))
      const dryRun = boolean(options.dryRun)
      const id = options.id ?? options.endpointId
      if (action === "disable" && !boolean(options.confirm) && !boolean(options.yes) && !boolean(options.force)) {
        return result(EXIT.refused, {
          error: true,
          code: "WEBHOOKS_CONFIRMATION_REQUIRED",
          action: "disable",
          hint: "Utilisez --confirm ou --yes pour désactiver un endpoint.",
        }, "La désactivation d'un endpoint exige --confirm.")
      }
      if (dryRun) {
        return result(EXIT.success, {
          dryRun: true,
          action,
          ...(id ? {endpointId: id} : {}),
          ...(options.url ? {url: options.url} : {}),
        }, `Simulation endpoint ${action}.`)
      }
      const kernel = await this.kernel()
      const ctx = this.ctx(options)
      if (action === "create") {
        if (!options.url) {
          return result(EXIT.refused, {error: true, code: WEBHOOKS_ERRORS.ENDPOINT_INVALID.code, field: "url"}, "Indiquez --url <url>.")
        }
        const endpoint = await kernel.endpoints.create({
          url: String(options.url),
          ...(options.owner || options.ownerId ? {ownerId: String(options.owner ?? options.ownerId)} : {}),
          ...(options.description ? {description: String(options.description)} : {}),
          ...(options.status ? {status: options.status} : {}),
        }, ctx)
        return result(EXIT.success, {endpoint}, `Endpoint ${endpoint.id} créé (${endpoint.status}).`)
      }
      if (action === "verify") {
        if (!id) return result(EXIT.refused, {error: true, code: "WEBHOOKS_ENDPOINT_ID_REQUIRED"}, "Indiquez --id <endpoint>.")
        const endpoint = await kernel.endpoints.verify(String(id), ctx)
        return result(EXIT.success, {endpoint}, `Endpoint ${endpoint.id} vérifié.`)
      }
      if (action === "disable") {
        if (!id) return result(EXIT.refused, {error: true, code: "WEBHOOKS_ENDPOINT_ID_REQUIRED"}, "Indiquez --id <endpoint>.")
        const endpoint = await kernel.endpoints.disable(String(id), ctx)
        return result(EXIT.success, {endpoint}, `Endpoint ${endpoint.id} désactivé.`)
      }
      if (action === "get") {
        if (!id) return result(EXIT.refused, {error: true, code: "WEBHOOKS_ENDPOINT_ID_REQUIRED"}, "Indiquez --id <endpoint>.")
        const endpoint = await kernel.endpoints.get(String(id), ctx)
        return result(EXIT.success, {endpoint}, `Endpoint ${endpoint.id}: ${endpoint.status}.`)
      }
      if (action === "list") {
        const items = await kernel.endpoints.list({
          ...(options.status ? {status: options.status} : {}),
          ...(options.owner || options.ownerId ? {ownerId: String(options.owner ?? options.ownerId)} : {}),
        }, ctx)
        return result(EXIT.success, {items, total: items.length}, `${items.length} endpoint(s).`)
      }
      return result(EXIT.refused, {error: true, code: "WEBHOOKS_ACTION_UNKNOWN", action}, `Action endpoint inconnue: ${action}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async replay(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const kernel = await this.kernel()
      const ctx = this.ctx(options)
      if (boolean(options.list)) {
        const page = await kernel.replay.list({limit: 50}, ctx)
        return result(EXIT.success, page, `${page.total} rejeu(x).`)
      }
      const deliveryId = options.delivery ?? options.deliveryId
      const dryRun = boolean(options.dryRun)
      const confirm = boolean(options.confirm) || boolean(options.yes) || boolean(options.force)
      const input = deliveryId
        ? {
          scope: "delivery" as const,
          deliveryId: String(deliveryId),
          ...(confirm ? {confirm: true} : {}),
          ...(options.guard ? {guard: String(options.guard)} : {}),
          ...(options.reason ? {reason: String(options.reason)} : {}),
          ...(dryRun ? {dryRun: true} : {}),
        }
        : {
          scope: "range" as const,
          ...(options.from ? {from: String(options.from)} : {}),
          ...(options.to ? {to: String(options.to)} : {}),
          ...(options.eventType ? {eventType: String(options.eventType)} : {}),
          ...(options.endpoint || options.endpointId ? {endpointId: String(options.endpoint ?? options.endpointId)} : {}),
          ...(confirm ? {confirm: true} : {}),
          ...(options.guard ? {guard: String(options.guard)} : {}),
          ...(options.reason ? {reason: String(options.reason)} : {}),
          ...(dryRun ? {dryRun: true} : {}),
        }
      const rangeInput = input as Record<string, any>
      if (!deliveryId && !rangeInput.from && !rangeInput.to && !rangeInput.eventType && !rangeInput.endpointId) {
        return result(EXIT.refused, {error: true, code: "WEBHOOKS_REPLAY_TARGET_REQUIRED"}, "Indiquez --delivery <id> ou une plage --from/--to/--event-type/--endpoint.")
      }
      const outcome = await kernel.replay.replay(input as any, ctx)
      if (outcome.dryRun) {
        return result(EXIT.success, outcome, `Simulation de rejeu: ${outcome.plannedDeliveryIds?.length ?? 0} livraison(s).`)
      }
      return result(EXIT.success, outcome, `Rejeu terminé: ${outcome.deliveries.length} livraison(s) traitée(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async doctor(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      if (options.orm) config.persistence.orm = options.orm
      const kernel = await this.kernel()
      const health = await webhooksHealth(kernel, this.workdir)
      const code = health.status === "healthy" ? EXIT.success : EXIT.refused
      return result(code, health, `Diagnostic @raiton/webhooks: ${health.status}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async capabilities(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = configPath(this.workdir)
        ? await loadResolvedConfig(this.workdir)
        : resolveWebhooksConfig({})
      const summary = capabilitySummary(config)
      const items = CAPABILITY_DEFINITIONS.map(definition => ({
        ...summary.find(entry => entry.id === definition.id)!,
        summary: definition.summary,
        aliases: [...definition.aliases],
        routes: [...definition.routes],
        commands: [...definition.commands],
        mcpTools: [...definition.mcpTools],
        events: [...definition.events],
      }))
      return result(EXIT.success, options.details ? items : items.map(item => ({
        id: item.id,
        code: item.code,
        label: item.label,
        enabled: item.enabled,
        requires: item.requires,
      })), `Capacités: ${items.filter(item => item.enabled).map(item => item.id).join(", ")}.`)
    } catch (error) {
      return errorResult(error)
    }
  }

  async generate(options: Record<string, any> = {}): Promise<CliResult> {
    try {
      const config = await loadResolvedConfig(this.workdir)
      const orm = (options.orm ?? config.persistence.orm ?? "generic") as any
      const dialect = (options.dialect ?? config.persistence.dialect ?? "postgres") as any
      checkAgainstManifest(this.workdir, orm)
      const dryRun = boolean(options.dryRun)
      const planOptions = {
        workdir: this.workdir,
        orm,
        dialect,
        capabilities: config.capabilities,
        entities: options.entity ? list(options.entity) : undefined,
        artifacts: options.artifact ? list(options.artifact) as any : undefined,
        tablePrefix: config.persistence.tablePrefix,
        tenantStrategy: config.persistence.strategy,
        mode: (options.patch || boolean(options.force) ? "patch" : "create") as "create" | "patch",
        force: boolean(options.force),
      }
      const plan = buildPlan(planOptions)
      const applied = applyPlan(planOptions, plan, dryRun)
      if (applied.conflicts.length) {
        return result(EXIT.prerequisite, {conflicts: applied.conflicts, applied: applied.applied}, "Conflits de génération détectés.")
      }
      const sqlPath = writeSqlSchema(this.workdir, dialect, config.capabilities, config.persistence.tablePrefix, dryRun)
      const files = [...applied.applied.map(file => file.path), sqlPath]
      return result(EXIT.success, {
        orm,
        dialect,
        files,
        manifest: MANIFEST_FILE,
        dryRun,
      }, `${files.length} fichier(s) généré(s).`)
    } catch (error) {
      return errorResult(error)
    }
  }
}

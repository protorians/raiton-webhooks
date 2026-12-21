import "reflect-metadata"
import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {Plugin} from "raiton/framework"
import {Application, EventBus, RaitonConfig, type PluginScope} from "raiton/core"
import {
  loadModuleConfig,
  normalizeCapability,
  resolveWebhooksConfig,
  validateCapabilityComposition,
  validateWebhooksSecrets,
} from "./config.ts"
import {MemoryWebhooksAdapter} from "./adapters/memory.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "./errors.ts"
import {
  createWebhooksKernel,
  getWebhooksAdapter,
  getWebhooksKernel,
  setWebhooksAdapter,
  subscribeWebhooksEventBus,
  WebhooksKernel,
  WebhooksRuntime,
} from "./kernel.ts"
import type {
  CapabilityId,
  WebhooksAdapter,
  WebhooksHealthCheck,
  WebhooksHealthReport,
  WebhooksModuleConfigInput,
} from "./types.ts"

let lastKernel: WebhooksKernel | null = getWebhooksKernel()
let pendingMigrations: string[] = []
let eventBusCleanup: (() => void) | null = null
const mountedScopes = new WeakSet<object>()

async function generatedAdapter(
  config: ReturnType<typeof resolveWebhooksConfig>,
  project: Record<string, any>,
): Promise<WebhooksAdapter | undefined> {
  const orm = config.persistence.orm
  if (!orm) return undefined
  const candidates = [
    path.join("source", "webhooks", "persistence", String(orm), "adapter.ts"),
    path.join(config.persistence.directory, "webhooks", "persistence", String(orm), "adapter.ts"),
    path.join("source", "webhooks", "persistence", "adapter.ts"),
    path.join(config.persistence.directory, "adapter.ts"),
  ]
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const module = await import(pathToFileURL(path.resolve(candidate)).href)
      const factoryName = Object.keys(module).find(key => /^create.*WebhooksAdapter$/.test(key))
      const token = (typeof project.orm === "string" ? project.orm : project.orm?.token) ?? orm
      const provider = Application.container.get(token) as any
      const db = provider?.db ?? provider?.client ?? provider?.connection ?? provider
      if (module.default && typeof module.default.transaction === "function") return module.default as WebhooksAdapter
      if (factoryName && typeof module[factoryName] === "function") {
        if (!db) {
          throw new Error(`Le provider ORM "${token}" est introuvable dans le conteneur.`)
        }
        const adapter = module[factoryName](db)
        if (adapter && typeof adapter.transaction === "function") return adapter as WebhooksAdapter
      }
      throw new Error(`Le fichier ${candidate} n'expose pas de fabrique d'adaptateur.`)
    } catch (error: any) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ADAPTER_INCOMPLETE, {
        file: candidate,
        message: error?.message ?? String(error),
        hint: "Générez l'adaptateur ORM et vérifiez le token du provider.",
      })
    }
  }
  return undefined
}

async function moduleConfig(project: Record<string, any>): Promise<WebhooksModuleConfigInput> {
  const webhooks = project.webhooks ?? {}
  const nested = webhooks.module ?? project.webhooksModule ?? {}
  const adapter = webhooks.adapter
  if (adapter && typeof adapter === "object" && typeof adapter.transaction === "function") {
    setWebhooksAdapter(adapter as WebhooksAdapter)
  }
  let fileConfig: WebhooksModuleConfigInput | null = null
  try {
    fileConfig = await loadModuleConfig(process.cwd())
  } catch (error) {
    if (error instanceof WebhooksError) throw error
    fileConfig = null
  }
  return {...(fileConfig ?? {}), ...nested} as WebhooksModuleConfigInput
}

/**
 * Idempotent module plugin. It configures the webhooks runtime, exposes the
 * health report and publishes lifecycle events. It creates no second router,
 * no second scheduler and no second event bus.
 */
@Plugin({name: "raiton-webhooks"})
export class WebhooksPlugin {
  async setup(scope: PluginScope): Promise<void> {
    if (scope && typeof scope === "object" && mountedScopes.has(scope)) return
    if (scope && typeof scope === "object") mountedScopes.add(scope)
    const project = RaitonConfig.toObject() as Record<string, any>
    const input = await moduleConfig(project)
    const config = resolveWebhooksConfig(input)
    validateCapabilityComposition(config)
    const enabled = Boolean(project.webhooks?.enabled)
    if (enabled) validateWebhooksSecrets(config)

    const configuredAdapter = await generatedAdapter(config, project)
    if (!configuredAdapter && config.persistence.orm && process.env.NODE_ENV === "production") {
      throw new WebhooksError(WEBHOOKS_ERRORS.ADAPTER_MISSING, {
        orm: config.persistence.orm,
        hint: "Générez l'adaptateur ou fournissez-le via webhooks.adapter / setWebhooksAdapter().",
      })
    }
    const adapter = configuredAdapter ?? getWebhooksAdapter()
    const hooks = project.webhooks?.hooks ?? {}
    const kernel = createWebhooksKernel(config, {
      adapter,
      hooks,
      validateSecrets: false,
      transport: project.webhooks?.transport,
      dnsLookup: project.webhooks?.dnsLookup,
    })
    try {
      kernel.events.setHost((definition, payload, metadata) =>
        EventBus.current.publish(definition as any, payload as any, metadata as any) as any,
      )
    } catch {
      // The host event bus may not be configured outside a full Raiton app.
    }
    if (eventBusCleanup) {
      eventBusCleanup()
      eventBusCleanup = null
    }
    const bus = project.webhooks?.eventBus ?? project.webhooks?.bus ?? null
    if (bus) {
      const names = Array.isArray(project.webhooks?.eventNames)
        ? project.webhooks.eventNames.map(String)
        : ["*"]
      eventBusCleanup = subscribeWebhooksEventBus(kernel, bus, names)
    }
    lastKernel = kernel
    WebhooksRuntime.use(kernel)
    pendingMigrations = pendingMigrationList(config)
    await kernel.publish(kernel.eventsModule.WebhooksInstallationCompleted, {
      eventId: crypto.randomUUID(),
      capabilities: config.capabilities,
      adapter: kernel.adapter.name,
    }, {})

    if (typeof (scope as any).use === "function") {
      ;(scope as any).use(async ({context, next}: any) => {
        context.state.webhooksModule = {
          name: "@raiton/webhooks",
          capabilities: config.capabilities,
          adapter: kernel.adapter.name,
        }
        return next()
      })
    }
    scope.addHook("onStart", async () => {
      await kernel.publish(kernel.eventsModule.WebhooksStarted, {
        eventId: crypto.randomUUID(),
        capabilities: config.capabilities,
        adapter: kernel.adapter.name,
      }, {})
    })
  }
}

function pendingMigrationList(config: ReturnType<typeof resolveWebhooksConfig>, workdir = process.cwd()): string[] {
  const orm = config.persistence.orm
  if (!orm) return []
  const manifestPath = path.isAbsolute(config.persistence.manifest)
    ? config.persistence.manifest
    : path.join(workdir, config.persistence.manifest)
  if (!fs.existsSync(manifestPath)) return [`${orm}:initial`]
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"))
    const missing = config.capabilities.filter(capability =>
      !Array.isArray(manifest.capabilities) || !manifest.capabilities.includes(capability),
    )
    return missing.map(capability => `${orm}:${capability}`)
  } catch {
    return [`${orm}:manifest-invalid`]
  }
}

export async function webhooksHealth(
  kernel: WebhooksKernel | null = WebhooksRuntime.current ?? getWebhooksKernel() ?? lastKernel,
  workdir = process.cwd(),
): Promise<WebhooksHealthReport> {
  const checks: WebhooksHealthCheck[] = []
  if (!kernel) {
    return {
      status: "unhealthy",
      adapter: "none",
      adapterVersion: "none",
      capabilities: [],
      pendingMigrations: [],
      checks: [{
        name: "kernel",
        status: "fail",
        message: "Kernel non configuré",
        remediation: "Montez WebhooksPlugin ou appelez WebhooksRuntime.configure().",
      }],
    }
  }
  const supported = kernel.adapter.capabilities.map(capability => normalizeCapability(capability) as CapabilityId)
  for (const capability of kernel.config.capabilities) {
    if (!supported.includes(capability)) {
      checks.push({
        name: `capability:${capability}`,
        status: "fail",
        message: "Capacité non prise en charge par l'adaptateur",
        remediation: "Régénérez l'adaptateur pour cette capacité ou désactivez-la.",
      })
    } else {
      checks.push({name: `capability:${capability}`, status: "pass"})
    }
  }
  for (const [label, name] of [
    ["signature", kernel.config.secrets.signingKeyEnv],
    ["chiffrement", kernel.config.secrets.encryptionKeyEnv],
  ] as const) {
    checks.push(process.env[name]
      ? {name: `secret:${name}`, status: "pass"}
      : {
        name: `secret:${name}`,
        status: "fail",
        message: `Secret de ${label} absent`,
        remediation: `Définissez ${name} dans l'environnement.`,
      })
  }
  const migrations = pendingMigrationList(kernel.config, workdir)
  if (migrations.length) {
    checks.push({
      name: "migrations",
      status: "warn",
      message: `Migrations en attente: ${migrations.join(", ")}`,
      remediation: `Exécutez \`raiton webhooks generate --orm ${kernel.config.persistence.orm ?? "generic"}\` (aucune application automatique en production).`,
    })
  } else {
    checks.push({name: "migrations", status: "pass"})
  }
  const endpoints = await kernel.adapter.endpoints.findMany()
  const disabledEndpoints = endpoints.filter(endpoint => endpoint.status === "disabled").length
  const unverifiedEndpoints = endpoints.filter(endpoint => !endpoint.verified && endpoint.status !== "disabled").length
  if (disabledEndpoints > 0 || unverifiedEndpoints > 0) {
    checks.push({
      name: "endpoints",
      status: "warn",
      message: `${endpoints.length} endpoint(s): ${disabledEndpoints} désactivé(s), ${unverifiedEndpoints} non vérifié(s)`,
      remediation: "Vérifiez ou réactivez les endpoints via `raiton webhooks endpoint --action verify|list`.",
    })
  } else {
    checks.push({name: "endpoints", status: "pass", message: `${endpoints.length} endpoint(s) actif(s)`})
  }
  const deadLetters = await kernel.adapter.deliveries.findMany({status: "dead-letter"})
  if (deadLetters.length > 0) {
    checks.push({
      name: "dlq",
      status: "warn",
      message: `${deadLetters.length} livraison(s) en DLQ`,
      remediation: "Inspectez avec `raiton webhooks doctor --json` puis rejouez via `raiton webhooks replay --delivery <id> --confirm`.",
    })
  } else {
    checks.push({name: "dlq", status: "pass"})
  }
  const replays = await kernel.adapter.replays.findMany()
  const failedReplays = replays.filter(replay => replay.status === "failed").length
  const pendingReplays = replays.filter(replay => replay.status === "pending").length
  if (failedReplays > 0 || pendingReplays > 0) {
    checks.push({
      name: "replay",
      status: "warn",
      message: `${replays.length} rejeu(x): ${failedReplays} en échec, ${pendingReplays} en attente`,
      remediation: "Inspectez les rejeux avec `raiton webhooks replay --list` puis relancez avec confirmation.",
    })
  } else {
    checks.push({name: "replay", status: "pass", message: `${replays.length} rejeu(x) enregistré(s)`})
  }
  if (kernel.config.observability.metrics) {
    const metrics = await kernel.logs.metrics()
    checks.push({
      name: "metrics",
      status: "pass",
      message: `${metrics.endpoints.length} endpoint(s) mesuré(s)`,
    })
  }
  const deliveries = await kernel.adapter.deliveries.findMany()
  const subscriptions = await kernel.adapter.subscriptions.findMany()
  const secrets = await kernel.adapter.secrets.findMany()
  const status = checks.some(check => check.status === "fail")
    ? "unhealthy"
    : checks.some(check => check.status === "warn")
      ? "degraded"
      : "healthy"
  return {
    status,
    adapter: kernel.adapter.name,
    adapterVersion: kernel.adapter.version,
    capabilities: kernel.config.capabilities,
    pendingMigrations: migrations,
    checks,
    counts: {
      endpoints: endpoints.length,
      subscriptions: subscriptions.length,
      deliveries: deliveries.length,
      deadLetters: deadLetters.length,
      replays: replays.length,
      secrets: secrets.length,
    },
  }
}

export {MemoryWebhooksAdapter, setWebhooksAdapter}

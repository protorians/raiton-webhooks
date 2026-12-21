import fs from "node:fs"
import path from "node:path"
import {pathToFileURL} from "node:url"
import {
  CAPABILITIES,
  CAPABILITY_CODES,
  CAPABILITY_DEFINITIONS,
  type CapabilityCode,
  type CapabilityId,
  type CapabilityInput,
  type WebhooksModuleConfig,
  type WebhooksModuleConfigInput,
} from "./types.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "./errors.ts"

export const CONFIG_VERSION = 1
export const CONFIG_FILE = "raiton-webhooks.config.json"
export const MANIFEST_FILE = "raiton-webhooks.persistence.json"
export const MODULE_CONFIG_STEMS = [CONFIG_FILE, "raiton-webhooks.config.mjs", "raiton-webhooks.config.js"]

const DEPENDENCIES: Record<CapabilityId, CapabilityId[]> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.id, [...definition.requires]]),
) as Record<CapabilityId, CapabilityId[]>

const CAPABILITY_ALIASES: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.flatMap(definition => [
    [definition.id, definition.id],
    ...definition.aliases.map(alias => [alias.toLowerCase(), definition.id]),
  ]),
) as Record<string, CapabilityId>

const CAPABILITY_BY_CODE: Record<string, CapabilityId> = Object.fromEntries(
  CAPABILITY_DEFINITIONS.map(definition => [definition.code, definition.id]),
) as Record<string, CapabilityId>

export const DEFAULT_WEBHOOKS_CONFIG: WebhooksModuleConfig = {
  capabilities: ["foundation", "endpoints"],
  multiTenant: false,
  delivery: {
    timeoutMs: 10_000,
    maxAttempts: 5,
    backoffMs: 1_000,
    backoffMultiplier: 2,
    maxBackoffMs: 60_000,
    batchSize: 50,
    responseSnippetBytes: 512,
    userAgent: "raiton-webhooks/0.1.0",
  },
  signing: {
    algorithm: "sha256",
    signatureHeader: "X-Raiton-Signature",
    timestampHeader: "X-Raiton-Timestamp",
    idHeader: "X-Raiton-Id",
    eventHeader: "X-Raiton-Event",
    timestampToleranceSeconds: 300,
    overlapSeconds: 3_600,
    secretPrefix: "whsec_",
  },
  replay: {
    requireConfirmation: true,
    maxDeliveriesPerRequest: 100,
    maxRangeDays: 30,
  },
  ssrf: {
    allowHttp: false,
    allowPrivate: false,
    allowLinkLocal: false,
    allowlist: [],
    denylist: [],
  },
  quotas: {
    maxEndpoints: 1_000,
    maxSubscriptionsPerEndpoint: 100,
    maxDeliveriesPerDay: 100_000,
    maxReplayPerDay: 1_000,
    maxPayloadBytes: 1_048_576,
  },
  logs: {retentionDays: 30},
  persistence: {
    orm: null,
    dialect: "postgres",
    directory: "source/database",
    tablePrefix: "webhooks_",
    strategy: "row",
    manifest: MANIFEST_FILE,
  },
  secrets: {
    signingKeyEnv: "WEBHOOKS_SIGNING_KEY",
    encryptionKeyEnv: "WEBHOOKS_ENCRYPTION_KEY",
  },
  observability: {logLevel: "info", metrics: false, traces: false},
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function mergeDefined<T extends Record<string, any>>(base: T, patch?: Record<string, any>): T {
  if (!patch) return {...base}
  const result: any = {...base}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (isPlainObject(value) && isPlainObject(base[key])) {
      result[key] = mergeDefined(base[key], value)
    } else {
      result[key] = value
    }
  }
  return result
}

/** Normalize a capability spelling (canonical name, legacy code or alias). */
export function normalizeCapability(value: CapabilityInput): CapabilityId {
  const raw = String(value).trim().toLowerCase().replace(/[\s_]+/g, "-")
  if (!raw) {
    throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_UNKNOWN, {
      capability: value,
      available: CAPABILITIES,
    })
  }
  const canonical = CAPABILITY_ALIASES[raw] ?? CAPABILITY_ALIASES[raw.replace(/-/g, "")]
  if (canonical) return canonical
  const padded = /^[0-9]{1,3}$/.test(raw) ? raw.padStart(3, "0") : raw
  const legacy = CAPABILITY_BY_CODE[padded as CapabilityCode]
  if (legacy) return legacy
  throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_UNKNOWN, {
    capability: value,
    available: CAPABILITIES,
    hint: `Utilisez un nom canonique: ${CAPABILITIES.join(", ")}.`,
  })
}

export function capabilityCode(capability: CapabilityInput): CapabilityCode {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!.code
}

export function capabilityDefinition(capability: CapabilityInput) {
  return CAPABILITY_DEFINITIONS.find(definition => definition.id === normalizeCapability(capability))!
}

function detectCycle(graph: Record<CapabilityId, CapabilityId[]>): CapabilityId[] | null {
  const visiting = new Set<CapabilityId>()
  const visited = new Set<CapabilityId>()
  const stack: CapabilityId[] = []
  const visit = (capability: CapabilityId): CapabilityId[] | null => {
    if (visited.has(capability)) return null
    if (visiting.has(capability)) {
      const start = stack.indexOf(capability)
      return [...stack.slice(start), capability]
    }
    visiting.add(capability)
    stack.push(capability)
    for (const dependency of graph[capability] ?? []) {
      const cycle = visit(dependency)
      if (cycle) return cycle
    }
    stack.pop()
    visiting.delete(capability)
    visited.add(capability)
    return null
  }
  for (const capability of CAPABILITIES) {
    const cycle = visit(capability)
    if (cycle) return cycle
  }
  return null
}

/**
 * Resolve a capability list to canonical names in declaration order.
 * `foundation` is always included; missing dependencies are a configuration
 * error, never silently inferred.
 */
export function resolveCapabilities(input?: CapabilityInput[] | string): CapabilityId[] {
  const cycle = detectCycle(DEPENDENCIES)
  if (cycle) {
    throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY, {
      cycle,
      hint: "Corrigez le graphe de dépendances des capacités.",
    })
  }
  const values = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",")
      : []
  const selected = new Set<CapabilityId>(["foundation"])
  for (const value of values) {
    if (value === undefined || value === null || String(value).trim() === "") continue
    selected.add(normalizeCapability(value))
  }
  for (const capability of selected) {
    for (const dependency of DEPENDENCIES[capability]) {
      if (!selected.has(dependency)) {
        throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
  return CAPABILITIES.filter(capability => selected.has(capability))
}

function validateConfigValues(config: WebhooksModuleConfig): void {
  const issues: Array<{field: string; message: string}> = []
  const positiveInteger = (value: number, field: string, min = 1, max = Number.MAX_SAFE_INTEGER) => {
    if (!Number.isInteger(value) || value < min || value > max) {
      issues.push({field, message: `Doit être un entier entre ${min} et ${max}.`})
    }
  }
  const nonNegative = (value: number, field: string) => {
    if (!Number.isFinite(value) || value < 0) issues.push({field, message: "Doit être un nombre positif ou nul."})
  }
  positiveInteger(config.delivery.timeoutMs, "delivery.timeoutMs", 1, 300_000)
  positiveInteger(config.delivery.maxAttempts, "delivery.maxAttempts", 1, 20)
  nonNegative(config.delivery.backoffMs, "delivery.backoffMs")
  if (!Number.isFinite(config.delivery.backoffMultiplier) || config.delivery.backoffMultiplier < 1) {
    issues.push({field: "delivery.backoffMultiplier", message: "Doit être un nombre supérieur ou égal à 1."})
  }
  nonNegative(config.delivery.maxBackoffMs, "delivery.maxBackoffMs")
  positiveInteger(config.delivery.batchSize, "delivery.batchSize", 1, 500)
  positiveInteger(config.delivery.responseSnippetBytes, "delivery.responseSnippetBytes", 1, 65_536)
  if (typeof config.delivery.userAgent !== "string" || !config.delivery.userAgent.trim()) {
    issues.push({field: "delivery.userAgent", message: "Doit être une chaîne non vide."})
  }
  if (config.signing.algorithm !== "sha256") {
    issues.push({field: "signing.algorithm", message: "Seul sha256 est pris en charge."})
  }
  for (const field of ["signatureHeader", "timestampHeader", "idHeader", "eventHeader", "secretPrefix"] as const) {
    if (typeof config.signing[field] !== "string" || !config.signing[field].trim()) {
      issues.push({field: `signing.${field}`, message: "Doit être une chaîne non vide."})
    }
  }
  positiveInteger(config.signing.timestampToleranceSeconds, "signing.timestampToleranceSeconds", 1, 86_400)
  positiveInteger(config.signing.overlapSeconds, "signing.overlapSeconds", 0, 86_400 * 30)
  positiveInteger(config.replay.maxDeliveriesPerRequest, "replay.maxDeliveriesPerRequest", 1, 10_000)
  positiveInteger(config.replay.maxRangeDays, "replay.maxRangeDays", 1, 3_650)
  for (const field of ["allowlist", "denylist"] as const) {
    const value = config.ssrf[field]
    if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) {
      issues.push({field: `ssrf.${field}`, message: "Doit être une liste de chaînes non vides."})
    }
  }
  for (const field of ["maxEndpoints", "maxSubscriptionsPerEndpoint", "maxDeliveriesPerDay", "maxReplayPerDay", "maxPayloadBytes"] as const) {
    positiveInteger(config.quotas[field], `quotas.${field}`, 1, 1_000_000_000)
  }
  positiveInteger(config.logs.retentionDays, "logs.retentionDays", 1, 3_650)
  if (!["postgres", "mysql", "sqlite"].includes(config.persistence.dialect)) {
    issues.push({field: "persistence.dialect", message: "Valeur attendue: postgres, mysql ou sqlite."})
  }
  if (!["row", "schema", "database"].includes(config.persistence.strategy)) {
    issues.push({field: "persistence.strategy", message: "Valeur attendue: row, schema ou database."})
  }
  if (!["debug", "info", "warn", "error", "silent"].includes(config.observability.logLevel)) {
    issues.push({field: "observability.logLevel", message: "Valeur attendue: debug, info, warn, error ou silent."})
  }
  if (!config.secrets.signingKeyEnv || !config.secrets.encryptionKeyEnv) {
    issues.push({field: "secrets", message: "Les noms des variables de secrets sont requis."})
  }
  if (issues.length) {
    throw new WebhooksError(WEBHOOKS_ERRORS.CONFIG_INVALID, {
      issues,
      hint: "Corrigez les champs signalés dans raiton-webhooks.config.json.",
    })
  }
}

export function resolveWebhooksConfig(input: WebhooksModuleConfigInput = {}): WebhooksModuleConfig {
  const rawCapabilities = input.capabilities ?? DEFAULT_WEBHOOKS_CONFIG.capabilities
  const capabilities = resolveCapabilities(rawCapabilities as CapabilityInput[] | string)
  const config: WebhooksModuleConfig = {
    capabilities,
    multiTenant: input.multiTenant ?? DEFAULT_WEBHOOKS_CONFIG.multiTenant,
    delivery: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.delivery, input.delivery),
    signing: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.signing, input.signing),
    replay: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.replay, input.replay),
    ssrf: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.ssrf, input.ssrf),
    quotas: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.quotas, input.quotas),
    logs: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.logs, input.logs),
    persistence: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.persistence, input.persistence),
    secrets: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.secrets, input.secrets),
    observability: mergeDefined(DEFAULT_WEBHOOKS_CONFIG.observability, input.observability),
  }
  validateConfigValues(config)
  validateCapabilityComposition(config)
  return config
}

export function validateCapabilityComposition(config: WebhooksModuleConfig): void {
  const cycle = detectCycle(DEPENDENCIES)
  if (cycle) {
    throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY, {cycle})
  }
  for (const capability of config.capabilities) {
    if (!CAPABILITIES.includes(capability)) {
      throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_UNKNOWN, {capability, available: CAPABILITIES})
    }
    for (const dependency of DEPENDENCIES[capability]) {
      if (!config.capabilities.includes(dependency)) {
        throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_DEPENDENCY, {
          capability,
          dependency,
          hint: `Activez "${dependency}" ou retirez "${capability}".`,
        })
      }
    }
  }
}

export function validateWebhooksSecrets(config: WebhooksModuleConfig, env: NodeJS.ProcessEnv = process.env): void {
  const missing: Array<{name: string; description: string}> = []
  const signingKey = env[config.secrets.signingKeyEnv]
  const encryptionKey = env[config.secrets.encryptionKeyEnv]
  if (!signingKey || !signingKey.trim()) {
    missing.push({name: config.secrets.signingKeyEnv, description: "Clé de signature HMAC des livraisons."})
  }
  if (!encryptionKey || !encryptionKey.trim()) {
    missing.push({name: config.secrets.encryptionKeyEnv, description: "Clé de chiffrement des secrets au repos."})
  }
  if (missing.length) {
    throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_MISSING, {
      missing: missing.map(entry => entry.name),
      issues: missing,
      hint: `Définissez ${missing.map(entry => entry.name).join(" et ")} dans l'environnement.`,
    })
  }
}

/** Alias kept for parity with the `validateSecrets` kernel option. */
export function validateSecrets(config: WebhooksModuleConfig, env: NodeJS.ProcessEnv = process.env): void {
  validateWebhooksSecrets(config, env)
}

export function capabilitySummary(config: WebhooksModuleConfig): Array<{
  id: CapabilityId
  code: CapabilityCode
  label: string
  enabled: boolean
  requires: CapabilityId[]
}> {
  return CAPABILITY_DEFINITIONS.map(definition => ({
    id: definition.id,
    code: definition.code,
    label: definition.label,
    enabled: config.capabilities.includes(definition.id),
    requires: [...definition.requires],
  }))
}

export function configPath(workdir: string): string | null {
  for (const stem of MODULE_CONFIG_STEMS) {
    const target = path.join(workdir, stem)
    if (fs.existsSync(target)) return target
  }
  return null
}

export async function loadModuleConfig(workdir: string): Promise<WebhooksModuleConfigInput | null> {
  const file = configPath(workdir)
  if (!file) return null
  if (file.endsWith(".json")) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf-8"))
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (parsed.configVersion !== undefined && parsed.configVersion !== CONFIG_VERSION) {
          throw new WebhooksError(WEBHOOKS_ERRORS.CONFIG_INVALID, {
            file: path.relative(workdir, file),
            configVersion: parsed.configVersion,
            supported: CONFIG_VERSION,
          })
        }
        return parsed as WebhooksModuleConfigInput
      }
      throw new Error("La configuration doit être un objet JSON.")
    } catch (error) {
      if (error instanceof WebhooksError) throw error
      throw new WebhooksError(WEBHOOKS_ERRORS.CONFIG_INVALID, {
        file: path.relative(workdir, file),
        message: (error as any)?.message ?? String(error),
      })
    }
  }
  const module = await import(pathToFileURL(file).href)
  const value = module?.default ?? module
  return value && typeof value === "object" ? value as WebhooksModuleConfigInput : null
}

export function writeModuleConfig(workdir: string, config: WebhooksModuleConfigInput, force = false): string {
  const existing = configPath(workdir)
  if (existing && !force) {
    throw new WebhooksError(WEBHOOKS_ERRORS.IDEMPOTENCY_CONFLICT, {
      file: path.relative(workdir, existing),
      hint: "Utilisez --force ou --yes pour fusionner la configuration existante.",
    })
  }
  const target = path.join(workdir, CONFIG_FILE)
  fs.writeFileSync(target, JSON.stringify({configVersion: CONFIG_VERSION, ...config}, null, 2) + "\n", "utf-8")
  return target
}

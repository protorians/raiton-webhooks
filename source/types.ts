/**
 * Public domain types of @raiton/webhooks.
 *
 * The package is ORM agnostic: these types are the canonical model consumed by
 * the core, the memory adapter and every generated adapter.
 */

export const CAPABILITIES = [
  "foundation",
  "endpoints",
  "subscriptions",
  "signing",
  "delivery",
  "replay",
  "logs",
] as const

export type CapabilityId = (typeof CAPABILITIES)[number]

export const CAPABILITY_CODES = {
  foundation: "001",
  endpoints: "002",
  subscriptions: "003",
  signing: "004",
  delivery: "005",
  replay: "006",
  logs: "007",
} as const

export type CapabilityCode = (typeof CAPABILITY_CODES)[CapabilityId]

/** Anything accepted on input: canonical name, legacy code, or alias. */
export type CapabilityInput = CapabilityId | CapabilityCode | string

export interface CapabilityDefinition {
  id: CapabilityId
  code: CapabilityCode
  label: string
  summary: string
  requires: readonly CapabilityId[]
  aliases: readonly string[]
  routes: readonly string[]
  commands: readonly string[]
  mcpTools: readonly string[]
  events: readonly string[]
}

export const CAPABILITY_DEFINITIONS: readonly CapabilityDefinition[] = [
  {
    id: "foundation",
    code: "001",
    label: "Socle et configuration",
    summary: "Noyau, configuration, adaptateur de persistance, plugin Raiton, diagnostic et CLI.",
    requires: [],
    aliases: ["core", "socle", "base"],
    routes: ["/webhooks/health"],
    commands: ["raiton webhooks init", "raiton webhooks doctor", "raiton webhooks capabilities"],
    mcpTools: [],
    events: ["webhooks.started", "webhooks.installation.completed", "webhooks.audit.recorded"],
  },
  {
    id: "endpoints",
    code: "002",
    label: "Endpoints",
    summary: "Endpoints clients, URLs, statut, vérification, propriétaire et politique anti-SSRF.",
    requires: ["foundation"],
    aliases: ["endpoint", "targets", "destinations"],
    routes: [
      "/webhooks/endpoints",
      "/webhooks/endpoints/:id",
      "/webhooks/endpoints/:id/verify",
      "/webhooks/endpoints/:id/disable",
    ],
    commands: ["raiton webhooks endpoint"],
    mcpTools: ["webhooks.endpoint"],
    events: ["webhooks.endpoint.created", "webhooks.endpoint.verified", "webhooks.endpoint.disabled"],
  },
  {
    id: "subscriptions",
    code: "003",
    label: "Abonnements",
    summary: "Abonnements par type d'événement, filtre, version de contrat et de schéma.",
    requires: ["foundation", "endpoints"],
    aliases: ["subscription", "subs", "filters"],
    routes: ["/webhooks/subscriptions"],
    commands: [],
    mcpTools: [],
    events: ["webhooks.subscription.created"],
  },
  {
    id: "signing",
    code: "004",
    label: "Signature HMAC",
    summary: "Signature HMAC-SHA256, secrets versionnés, rotation avec fenêtre de chevauchement et révocation.",
    requires: ["foundation", "endpoints"],
    aliases: ["signature", "hmac", "secrets"],
    routes: ["/webhooks/endpoints/:id/secrets", "/webhooks/secrets/:id/rotate", "/webhooks/secrets/:id/revoke"],
    commands: [],
    mcpTools: [],
    events: ["webhooks.secret.rotated"],
  },
  {
    id: "delivery",
    code: "005",
    label: "Livraison",
    summary: "Livraison HTTP signée, timeout, retries, backoff, idempotence et DLQ.",
    requires: ["foundation", "endpoints", "subscriptions"],
    aliases: ["deliver", "dispatch", "retries", "dlq"],
    routes: [
      "/webhooks/events",
      "/webhooks/events/deliver",
      "/webhooks/deliveries",
      "/webhooks/deliveries/:id",
      "/webhooks/deliveries/process-due",
    ],
    commands: [],
    mcpTools: ["webhooks.deliveries"],
    events: [
      "webhooks.delivery.succeeded",
      "webhooks.delivery.failed",
      "webhooks.delivery.dead-lettered",
    ],
  },
  {
    id: "replay",
    code: "006",
    label: "Replay",
    summary: "Rejeu ciblé d'une livraison ou d'une plage d'événements avec garde, quota et audit.",
    requires: ["foundation", "endpoints", "subscriptions", "delivery"],
    aliases: ["rejeu", "retry-delivery"],
    routes: ["/webhooks/replay"],
    commands: ["raiton webhooks replay"],
    mcpTools: ["webhooks.replay"],
    events: ["webhooks.replay.requested", "webhooks.replay.completed"],
  },
  {
    id: "logs",
    code: "007",
    label: "Journal et métriques",
    summary: "Tentatives, réponses, latences, erreurs, statistiques agrégées et métriques par endpoint.",
    requires: ["foundation", "endpoints", "subscriptions", "delivery"],
    aliases: ["log", "attempts", "delivery-logs", "observability"],
    routes: [
      "/webhooks/deliveries/:id/attempts",
      "/webhooks/logs",
      "/webhooks/logs/stats",
      "/webhooks/logs/metrics",
    ],
    commands: [],
    mcpTools: ["webhooks.deliveries"],
    events: [],
  },
] as const

export interface BaseRecord {
  id: string
  createdAt: string
  updatedAt: string
  tenantId?: string | null
}

export type EndpointStatus = "pending" | "active" | "disabled"

export interface EndpointSecurityPolicy {
  allowHttp: boolean
  allowedHosts: string[]
  blockedHosts: string[]
}

export interface Endpoint extends BaseRecord {
  ownerId: string
  url: string
  description?: string | null
  status: EndpointStatus
  verified: boolean
  verifiedAt?: string | null
  disabledAt?: string | null
  securityPolicy: EndpointSecurityPolicy
  metadata?: Record<string, unknown>
}

export type SubscriptionFilter = Record<string, unknown>
export type SubscriptionStatus = "active" | "disabled"

export interface Subscription extends BaseRecord {
  endpointId: string
  eventTypes: string[]
  filter?: SubscriptionFilter | null
  contractVersion?: string | null
  schemaVersion?: string | null
  status: SubscriptionStatus
  disabledAt?: string | null
  disabledReason?: string | null
}

export type SecretStatus = "active" | "rotating" | "revoked"

export interface Secret extends BaseRecord {
  endpointId: string
  version: number
  status: SecretStatus
  masked: string
  ciphertext: string
  vaultRef?: string | null
  rotatedAt?: string | null
  revokedAt?: string | null
  overlapUntil?: string | null
  lastUsedAt?: string | null
}

export type DeliveryStatus = "pending" | "retrying" | "succeeded" | "dead-letter" | "cancelled"

export interface EventDelivery extends BaseRecord {
  eventId: string
  eventType: string
  eventVersion?: number | null
  eventOccurredAt: string
  endpointId: string
  subscriptionId: string
  payload: unknown
  body: string
  idempotencyKey: string
  dedupeKey: string
  status: DeliveryStatus
  attemptCount: number
  maxAttempts: number
  nextAttemptAt?: string | null
  lastAttemptAt?: string | null
  lastStatusCode?: number | null
  lastError?: string | null
  deliveredAt?: string | null
  deadLetteredAt?: string | null
  replayOf?: string | null
  replayId?: string | null
  correlationId?: string | null
  actorId?: string | null
}

export type AttemptStatus = "succeeded" | "failed" | "timeout" | "blocked"

export interface AttemptError {
  code: string
  message: string
  details?: Record<string, unknown>
}

export interface Attempt extends BaseRecord {
  deliveryId: string
  endpointId: string
  eventId: string
  attemptNumber: number
  status: AttemptStatus
  startedAt: string
  finishedAt: string
  latencyMs: number
  responseCode?: number | null
  responseBodySnippet?: string | null
  error?: AttemptError | null
  nextAttemptAt?: string | null
  correlationId?: string | null
}

export type ReplayScope = "delivery" | "range"
export type ReplayStatus = "pending" | "completed" | "refused" | "failed"

export interface Replay extends BaseRecord {
  scope: ReplayScope
  deliveryId?: string | null
  from?: string | null
  to?: string | null
  eventType?: string | null
  endpointId?: string | null
  actorId?: string | null
  correlationId?: string | null
  status: ReplayStatus
  guard: string
  reason?: string | null
  requestedAt: string
  completedAt?: string | null
  processed: number
  createdDeliveryIds: string[]
}

export interface DeliveryLog extends BaseRecord {
  endpointId: string
  period: "day"
  periodStart: string
  periodEnd: string
  total: number
  succeeded: number
  failed: number
  deadLettered: number
  retried: number
  totalLatencyMs: number
  maxLatencyMs: number
}

export interface Audit extends BaseRecord {
  actorId?: string | null
  resourceType: string
  resourceId: string
  action: string
  decision: string
  correlationId?: string | null
  at: string
  metadata?: Record<string, unknown>
}

export interface IdempotencyRecord extends BaseRecord {
  key: string
  operation: string
  status: "completed"
  result?: unknown
}

export interface WebhooksOperationContext {
  actorId?: string | null
  tenantId?: string | null
  correlationId?: string | null
  requestId?: string | null
  ip?: string | null
  metadata?: Record<string, unknown>
}

export interface RepositoryQuery {
  limit?: number
  offset?: number
  orderBy?: string
  order?: "asc" | "desc"
}

export interface Repository<T extends BaseRecord> {
  findById(id: string): Promise<T | null>
  findOne(where: Partial<T>): Promise<T | null>
  findMany(where?: Partial<T>, query?: RepositoryQuery): Promise<T[]>
  count(where?: Partial<T>): Promise<number>
  create(data: Omit<T, "id" | "createdAt" | "updatedAt"> & Partial<Pick<T, "id" | "createdAt" | "updatedAt">>): Promise<T>
  update(id: string, patch: Partial<T>): Promise<T | null>
  delete(id: string): Promise<boolean>
  clear(): Promise<void>
}

export interface WebhooksAdapter {
  readonly name: string
  readonly version: string
  readonly capabilities: CapabilityId[]
  endpoints: Repository<Endpoint>
  subscriptions: Repository<Subscription>
  deliveries: Repository<EventDelivery>
  attempts: Repository<Attempt>
  secrets: Repository<Secret>
  replays: Repository<Replay>
  deliveryLogs: Repository<DeliveryLog>
  audits: Repository<Audit>
  idempotency: Repository<IdempotencyRecord>
  transaction<T>(fn: (adapter: WebhooksAdapter) => Promise<T>): Promise<T>
}

export interface WebhooksDeliveryConfig {
  timeoutMs: number
  maxAttempts: number
  backoffMs: number
  backoffMultiplier: number
  maxBackoffMs: number
  batchSize: number
  responseSnippetBytes: number
  userAgent: string
}

export interface WebhooksSigningConfig {
  algorithm: "sha256"
  signatureHeader: string
  timestampHeader: string
  idHeader: string
  eventHeader: string
  timestampToleranceSeconds: number
  overlapSeconds: number
  secretPrefix: string
}

export interface WebhooksSsrfConfig {
  allowHttp: boolean
  allowPrivate: boolean
  allowLinkLocal: boolean
  allowlist: string[]
  denylist: string[]
}

export interface WebhooksReplayConfig {
  requireConfirmation: boolean
  maxDeliveriesPerRequest: number
  maxRangeDays: number
}

export interface WebhooksQuotasConfig {
  maxEndpoints: number
  maxSubscriptionsPerEndpoint: number
  maxDeliveriesPerDay: number
  maxReplayPerDay: number
  maxPayloadBytes: number
}

export interface WebhooksLogsConfig {
  retentionDays: number
}

export interface WebhooksPersistenceConfig {
  orm?: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic" | null
  dialect: "postgres" | "mysql" | "sqlite"
  directory: string
  tablePrefix: string
  strategy: "row" | "schema" | "database"
  manifest: string
}

export interface WebhooksObservabilityConfig {
  logLevel: "debug" | "info" | "warn" | "error" | "silent"
  metrics: boolean
  traces: boolean
}

export interface WebhooksSecretsConfig {
  signingKeyEnv: string
  encryptionKeyEnv: string
}

export interface WebhooksModuleConfig {
  capabilities: CapabilityId[]
  multiTenant: boolean
  delivery: WebhooksDeliveryConfig
  signing: WebhooksSigningConfig
  replay: WebhooksReplayConfig
  ssrf: WebhooksSsrfConfig
  quotas: WebhooksQuotasConfig
  logs: WebhooksLogsConfig
  persistence: WebhooksPersistenceConfig
  secrets: WebhooksSecretsConfig
  observability: WebhooksObservabilityConfig
}

export interface WebhooksModuleConfigInput {
  capabilities?: CapabilityInput[] | string
  multiTenant?: boolean
  delivery?: Partial<WebhooksDeliveryConfig>
  signing?: Partial<WebhooksSigningConfig>
  replay?: Partial<WebhooksReplayConfig>
  ssrf?: Partial<WebhooksSsrfConfig>
  quotas?: Partial<WebhooksQuotasConfig>
  logs?: Partial<WebhooksLogsConfig>
  persistence?: Partial<WebhooksPersistenceConfig>
  secrets?: Partial<WebhooksSecretsConfig>
  observability?: Partial<WebhooksObservabilityConfig>
  adapter?: unknown
  [key: string]: unknown
}

export interface WebhooksHealthCheck {
  name: string
  status: "pass" | "warn" | "fail"
  message?: string
  remediation?: string
}

export interface WebhooksHealthReport {
  status: "healthy" | "degraded" | "unhealthy"
  adapter: string
  adapterVersion: string
  capabilities: CapabilityId[]
  pendingMigrations: string[]
  checks: WebhooksHealthCheck[]
  counts?: {
    endpoints: number
    subscriptions: number
    deliveries: number
    deadLetters: number
    replays: number
    secrets: number
  }
}

export interface WebhooksHooks {
  vault?: {
    encrypt?(value: unknown, input: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
    decrypt?(value: unknown, input?: {tenantId?: string | null; purpose: string}): Promise<unknown> | unknown
    sign?(value: unknown): Promise<string> | string
  }
  compliance?: {
    evidence?(entry: {
      resourceType: string
      resourceId: string
      action: string
      decision: string
      actorId?: string | null
      tenantId?: string | null
      correlationId?: string | null
      metadata?: Record<string, unknown>
    }): Promise<void> | void
  }
  notify?: {
    alert?(entry: {
      type: string
      deliveryId?: string | null
      endpointId?: string | null
      tenantId?: string | null
      message: string
      details?: Record<string, unknown>
    }): Promise<void> | void
  }
  agents?: {
    resources?(): unknown[]
  }
}

export interface WebhookEventInput {
  id?: string
  eventId?: string
  type?: string
  name?: string
  version?: number
  occurredAt?: string
  tenantId?: string | null
  payload?: unknown
  contractVersion?: string
  schemaVersion?: string
}

export interface WebhooksTransportRequest {
  url: string
  method: "POST"
  headers: Record<string, string>
  body: string
  timeoutMs: number
  signal: AbortSignal
}

export interface WebhooksTransportResponse {
  status: number
  body?: string | null
  headers?: Record<string, string>
}

export type WebhooksTransport = (request: WebhooksTransportRequest) => Promise<WebhooksTransportResponse>

export type DnsLookupHook = (hostname: string) => Promise<string[]> | string[]

export interface EndpointCreateInput {
  url: string
  ownerId?: string
  description?: string
  status?: EndpointStatus
  securityPolicy?: Partial<EndpointSecurityPolicy>
  metadata?: Record<string, unknown>
}

export interface EndpointUpdateInput {
  url?: string
  ownerId?: string
  description?: string | null
  status?: EndpointStatus
  securityPolicy?: Partial<EndpointSecurityPolicy>
  metadata?: Record<string, unknown>
}

export interface SubscriptionCreateInput {
  endpointId: string
  eventType?: string
  eventTypes?: string[]
  filter?: SubscriptionFilter
  contractVersion?: string
  schemaVersion?: string
}

export interface PublicSecret extends Omit<Secret, "ciphertext"> {
  created: boolean
  secret?: string
}

export interface ReplayDeliveryInput {
  scope?: "delivery"
  deliveryId: string
  confirm?: boolean
  guard?: string
  reason?: string
  dryRun?: boolean
}

export interface ReplayRangeInput {
  scope: "range"
  from?: string
  to?: string
  eventType?: string
  endpointId?: string
  confirm?: boolean
  guard?: string
  reason?: string
  dryRun?: boolean
}

export type ReplayInput = ReplayDeliveryInput | ReplayRangeInput

import crypto from "node:crypto"
import {
  resolveWebhooksConfig,
  validateCapabilityComposition,
  validateWebhooksSecrets,
} from "./config.ts"
import {MemoryWebhooksAdapter, validateWebhooksAdapter} from "./adapters/memory.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "./errors.ts"
import * as eventsModule from "./events.ts"
import {WebhooksEventPublisher, sanitizePii, sanitizeSecrets} from "./events.ts"
import {EndpointsService} from "./services/endpoints.ts"
import {SubscriptionsService} from "./services/subscriptions.ts"
import {SigningService} from "./services/signing.ts"
import {DeliveryService} from "./services/delivery.ts"
import {ReplayService} from "./services/replay.ts"
import {LogsService} from "./services/logs.ts"
import type {
  Audit,
  CapabilityId,
  DnsLookupHook,
  WebhookEventInput,
  WebhooksAdapter,
  WebhooksHooks,
  WebhooksModuleConfig,
  WebhooksModuleConfigInput,
  WebhooksOperationContext,
  WebhooksTransport,
} from "./types.ts"

let providedAdapter: WebhooksAdapter | (() => WebhooksAdapter) | null = null
let lastKernel: WebhooksKernel | null = null

export function setWebhooksAdapter(adapter: WebhooksAdapter | (() => WebhooksAdapter) | null): void {
  providedAdapter = adapter
}

export function getWebhooksAdapter(): WebhooksAdapter {
  if (!providedAdapter) return new MemoryWebhooksAdapter()
  return typeof providedAdapter === "function" ? providedAdapter() : providedAdapter
}

export function getWebhooksKernel(): WebhooksKernel | null {
  return lastKernel
}

export interface WebhooksKernelOptions {
  adapter?: WebhooksAdapter
  now?: () => number
  validateSecrets?: boolean
  hooks?: WebhooksHooks
  transport?: WebhooksTransport
  dnsLookup?: DnsLookupHook
}

function isResolvedConfig(value: unknown): value is WebhooksModuleConfig {
  const candidate = value as WebhooksModuleConfig | undefined
  return Boolean(
    candidate
    && candidate.delivery
    && candidate.signing
    && candidate.replay
    && candidate.ssrf
    && candidate.quotas
    && candidate.secrets,
  )
}

export class WebhooksKernel {
  readonly config: WebhooksModuleConfig
  readonly adapter: WebhooksAdapter
  readonly events: WebhooksEventPublisher
  readonly hooks: WebhooksHooks
  readonly transport?: WebhooksTransport
  readonly dnsLookup?: DnsLookupHook
  readonly eventsModule = eventsModule
  readonly endpoints: EndpointsService
  readonly subscriptions: SubscriptionsService
  readonly signing: SigningService
  readonly delivery: DeliveryService
  readonly replay: ReplayService
  readonly logs: LogsService

  constructor(
    config: WebhooksModuleConfig,
    adapter: WebhooksAdapter,
    options: {
      now?: () => number
      hooks?: WebhooksHooks
      transport?: WebhooksTransport
      dnsLookup?: DnsLookupHook
    } = {},
  ) {
    this.clock = options.now ?? (() => Date.now())
    this.hooks = options.hooks ?? {}
    this.transport = options.transport
    this.dnsLookup = options.dnsLookup
    validateWebhooksAdapter(adapter)
    validateCapabilityComposition(config)
    const supported = new Set(adapter.capabilities.map(capability => String(capability)))
    const missingCapabilities = config.capabilities.filter(capability => !supported.has(capability))
    if (missingCapabilities.length) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ADAPTER_INCOMPLETE, {
        adapter: adapter.name,
        missingCapabilities,
        supported: adapter.capabilities,
        hint: "Activez uniquement les capacités prises en charge ou régénérez l'adaptateur.",
      })
    }
    const normalized = isResolvedConfig(config) ? resolveWebhooksConfig(config as unknown as WebhooksModuleConfigInput) : config
    this.config = {...normalized, capabilities: config.capabilities}
    this.adapter = adapter
    this.events = new WebhooksEventPublisher(undefined, () => this.iso())
    this.endpoints = new EndpointsService(this)
    this.subscriptions = new SubscriptionsService(this)
    this.signing = new SigningService(this)
    this.delivery = new DeliveryService(this)
    this.replay = new ReplayService(this)
    this.logs = new LogsService(this)
  }

  private readonly clock: () => number

  now(): number {
    return this.clock()
  }

  iso(at?: number): string {
    return new Date(at ?? this.now()).toISOString()
  }

  /** Effective tenant boundary. Mono-tenant installations store tenantId = null. */
  tenantOf(ctx: WebhooksOperationContext = {}): string | null {
    if (!this.config.multiTenant) return null
    if (!ctx.tenantId) {
      throw new WebhooksError(WEBHOOKS_ERRORS.TENANT_FORBIDDEN, {
        hint: "Le mode multi-tenant exige un tenant résolu côté serveur.",
      })
    }
    return ctx.tenantId
  }

  assertCapability(capability: CapabilityId): void {
    if (!this.config.capabilities.includes(capability)) {
      throw new WebhooksError(WEBHOOKS_ERRORS.CAPABILITY_DISABLED, {
        capability,
        active: this.config.capabilities,
        hint: "Activez la capacité dans la configuration ou via `raiton webhooks init`.",
      })
    }
  }

  async publish(
    definition: {name: string; version?: number},
    payload: Record<string, unknown>,
    ctx: WebhooksOperationContext = {},
  ): Promise<eventsModule.PublishedWebhooksEvent> {
    return this.events.publish(definition, {
      eventId: crypto.randomUUID(),
      occurredAt: this.iso(),
      ...payload,
      ...(ctx.tenantId !== undefined && ctx.tenantId !== null ? {tenantId: ctx.tenantId} : {}),
      ...(ctx.actorId ? {actorId: ctx.actorId} : {}),
      ...(ctx.correlationId ? {correlationId: ctx.correlationId} : {}),
    }, {
      actorId: ctx.actorId ?? null,
      tenantId: ctx.tenantId ?? null,
      correlationId: ctx.correlationId ?? null,
    })
  }

  async recordAudit(
    resourceType: string,
    resourceId: string,
    action: string,
    decision: string,
    ctx: WebhooksOperationContext = {},
    metadata?: Record<string, unknown>,
  ): Promise<Audit> {
    const tenant = this.tenantOf(ctx)
    const safeMetadata = metadata
      ? sanitizeSecrets(sanitizePii(metadata)) as Record<string, unknown>
      : undefined
    const audit = await this.adapter.audits.create({
      actorId: ctx.actorId ?? null,
      tenantId: tenant,
      resourceType,
      resourceId,
      action,
      decision,
      correlationId: ctx.correlationId ?? ctx.requestId ?? null,
      at: this.iso(),
      metadata: safeMetadata,
    })
    await this.publish(eventsModule.WebhooksAuditRecorded, {
      eventId: crypto.randomUUID(),
      auditId: audit.id,
      resourceType,
      resourceId,
      action,
      decision,
    }, ctx)
    if (this.hooks.compliance?.evidence) {
      try {
        await this.hooks.compliance.evidence({
          resourceType,
          resourceId,
          action,
          decision,
          actorId: audit.actorId ?? null,
          tenantId: audit.tenantId ?? null,
          correlationId: audit.correlationId ?? null,
          metadata: audit.metadata,
        })
      } catch {
        // Compliance hook failures are observable by the host without corrupting the transition.
      }
    }
    return audit
  }

  /** Record a security refusal (audit + typed event) without throwing. */
  async securityRefused(
    reason: string,
    ctx: WebhooksOperationContext = {},
    details: {
      target?: string
      resourceType?: string
      resourceId?: string
      details?: Record<string, unknown>
    } = {},
  ): Promise<void> {
    const resourceType = details.resourceType ?? "security"
    const resourceId = details.resourceId ?? details.target ?? reason
    try {
      await this.recordAudit(resourceType, resourceId, "security.refused", "deny", ctx, {
        reason,
        target: details.target,
      })
    } catch {
      // Multi-tenant absence can make audit persistence impossible; the event is still emitted.
    }
    await this.publish(eventsModule.WebhooksSecurityRefused, {
      eventId: crypto.randomUUID(),
      reason,
      resourceType,
      resourceId,
      ...(details.target ? {target: details.target} : {}),
    }, ctx)
    try {
      await this.hooks.notify?.alert?.({
        type: "security.refused",
        tenantId: ctx.tenantId ?? null,
        message: `Refus de sécurité webhooks: ${reason}`,
        details: {resourceType, resourceId},
      })
    } catch {
      // Hook failures never break security failure paths.
    }
  }

  async notify(
    type: string,
    entry: {
      deliveryId?: string | null
      endpointId?: string | null
      tenantId?: string | null
      message: string
      details?: Record<string, unknown>
    },
  ): Promise<void> {
    if (!this.hooks.notify?.alert) return
    try {
      await this.hooks.notify.alert({type, ...entry})
    } catch {
      // Notification hook failures never break delivery processing.
    }
  }

  /** Normalize a host-injected event before ingestion. */
  ingestEvent(event: WebhookEventInput, ctx: WebhooksOperationContext = {}) {
    return this.delivery.ingestEvent(event, ctx)
  }
}

export function createWebhooksKernel(
  input: WebhooksModuleConfigInput | WebhooksModuleConfig = {},
  options: WebhooksKernelOptions = {},
): WebhooksKernel {
  const config = isResolvedConfig(input) ? input : resolveWebhooksConfig(input)
  if (options.validateSecrets !== false) validateWebhooksSecrets(config)
  const adapter = options.adapter ?? getWebhooksAdapter()
  return new WebhooksKernel(config, adapter, {
    now: options.now,
    hooks: options.hooks,
    transport: options.transport,
    dnsLookup: options.dnsLookup,
  })
}

/** Process-wide runtime consumed by handlers, controllers, MCP tools and CLI. */
export class WebhooksRuntime {
  private static _instance: WebhooksKernel | null = null

  static get current(): WebhooksKernel | null {
    return this._instance
  }

  static configure(input: WebhooksModuleConfigInput | WebhooksModuleConfig, options: WebhooksKernelOptions = {}): WebhooksKernel {
    const kernel = createWebhooksKernel(input, options)
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static use(kernel: WebhooksKernel): WebhooksKernel {
    this._instance = kernel
    lastKernel = kernel
    return kernel
  }

  static require(): WebhooksKernel {
    if (!this._instance) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ADAPTER_MISSING, {
        hint: "Montez WebhooksPlugin ou appelez WebhooksRuntime.configure() avant d'utiliser @raiton/webhooks.",
      })
    }
    return this._instance
  }

  static reset(): void {
    this._instance = null
  }
}

export interface HostEventBusLike {
  on?(event: string, handler: (event: any) => void | Promise<void>): (() => void) | void
  subscribe?(event: string, handler: (event: any) => void | Promise<void>): (() => void) | void
  addListener?(event: string, handler: (event: any) => void | Promise<void>): (() => void) | void
  onAny?(handler: (event: any) => void | Promise<void>): (() => void) | void
}

export function normalizeHostEvent(raw: any): WebhookEventInput {
  const envelope = raw?.event ?? raw?.definition ?? {}
  const payload = raw?.payload ?? raw?.data ?? {}
  const type = raw?.name ?? raw?.eventName ?? raw?.type ?? envelope?.name ?? payload?.type
  const id = raw?.eventId ?? raw?.id ?? raw?.metadata?.eventId ?? payload?.eventId
  const tenantId = raw?.tenantId ?? raw?.metadata?.tenantId ?? payload?.tenantId ?? null
  return {
    id: id ? String(id) : undefined,
    type: type ? String(type) : undefined,
    version: raw?.version ?? envelope?.version,
    occurredAt: raw?.occurredAt ?? raw?.metadata?.occurredAt ?? payload?.occurredAt,
    tenantId,
    payload,
    contractVersion: raw?.contractVersion ?? payload?.contractVersion,
    schemaVersion: raw?.schemaVersion ?? payload?.schemaVersion,
  }
}

/**
 * Optional helper for host event buses. It registers a thin listener that
 * forwards host events to `kernel.delivery.ingestEvent` and never creates a
 * second event bus. Returns an unsubscribe function.
 */
export function subscribeWebhooksEventBus(
  kernel: WebhooksKernel,
  bus: HostEventBusLike | null | undefined,
  eventNames: string[] = ["*"],
): () => void {
  if (!bus) return () => undefined
  const cleanups: Array<() => void> = []
  const handler = async (raw: any): Promise<void> => {
    try {
      const input = normalizeHostEvent(raw)
      if (!input.type) return
      const metadata = (raw as any)?.metadata ?? {}
      const ctx: WebhooksOperationContext = {
        tenantId: input.tenantId ?? metadata.tenantId ?? null,
        actorId: metadata.actorId ?? (raw as any)?.actorId ?? null,
        correlationId: metadata.correlationId ?? (raw as any)?.correlationId ?? null,
      }
      if (kernel.config.capabilities.includes("delivery")) {
        await kernel.delivery.ingestEvent(input, ctx)
      }
    } catch {
      // A malformed or cross-tenant host event is ignored, never crashes the bus.
    }
  }
  if (typeof bus.on === "function") {
    for (const name of eventNames) {
      const cleanup = bus.on(name, handler)
      if (typeof cleanup === "function") cleanups.push(cleanup)
    }
  } else if (typeof bus.subscribe === "function") {
    for (const name of eventNames) {
      const cleanup = bus.subscribe(name, handler)
      if (typeof cleanup === "function") cleanups.push(cleanup)
    }
  } else if (typeof bus.addListener === "function") {
    for (const name of eventNames) {
      const cleanup = bus.addListener(name, handler)
      if (typeof cleanup === "function") cleanups.push(cleanup)
    }
  } else if (typeof bus.onAny === "function") {
    const cleanup = bus.onAny(handler)
    if (typeof cleanup === "function") cleanups.push(cleanup)
  }
  return () => {
    for (const cleanup of cleanups) {
      try {
        cleanup()
      } catch {
        // Ignore cleanup errors from foreign buses.
      }
    }
  }
}

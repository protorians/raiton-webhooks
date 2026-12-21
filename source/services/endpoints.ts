import net from "node:net"
import type {WebhooksKernel} from "../kernel.ts"
import {WEBHOOKS_ERRORS, WebhooksError, isWebhooksError} from "../errors.ts"
import type {
  DnsLookupHook,
  Endpoint,
  EndpointCreateInput,
  EndpointSecurityPolicy,
  EndpointStatus,
  EndpointUpdateInput,
  WebhooksModuleConfig,
  WebhooksOperationContext,
} from "../types.ts"
import {sanitizeSecrets} from "../events.ts"

const BLOCKED_HOSTNAMES = [
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]

function stripTrailingDot(value: string): string {
  return value.toLowerCase().replace(/\.$/, "")
}

function isBlockedHostname(hostname: string): boolean {
  const host = stripTrailingDot(hostname)
  if (BLOCKED_HOSTNAMES.includes(host)) return true
  if (host.endsWith(".localhost")) return true
  if (host.endsWith(".local")) return true
  if (host.endsWith(".internal")) return true
  return false
}

function ipv4Parts(ip: string): number[] | null {
  const parts = ip.split(".")
  if (parts.length !== 4) return null
  const values = parts.map(part => Number(part))
  if (values.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return null
  return values
}

export function isPrivateIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, "").toLowerCase()
  if (cleaned.startsWith("::ffff:")) {
    const mapped = cleaned.slice(7)
    if (ipv4Parts(mapped)) return isPrivateIp(mapped)
  }
  const v4 = ipv4Parts(cleaned)
  if (v4) {
    const [a, b] = v4
    if (a === 0) return true
    if (a === 10) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 0) return true
    if (a === 192 && b === 168) return true
    if (a === 198 && (b === 18 || b === 19)) return true
    if (a === 198 && b === 51) return true
    if (a === 203 && b === 0) return true
    if (a >= 224) return true
    return false
  }
  if (net.isIP(cleaned) === 6) {
    if (cleaned === "::" || cleaned === "::1") return true
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) return true
    if (cleaned.startsWith("fe8") || cleaned.startsWith("fe9") || cleaned.startsWith("fea") || cleaned.startsWith("feb")) return true
    if (cleaned.startsWith("ff")) return true
    return false
  }
  return false
}

export function isLinkLocalIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, "").toLowerCase()
  const v4 = ipv4Parts(cleaned)
  if (v4) return v4[0] === 169 && v4[1] === 254
  return cleaned.startsWith("fe8") || cleaned.startsWith("fe9") || cleaned.startsWith("fea") || cleaned.startsWith("feb")
}

function normalizeHostEntry(entry: string): string {
  const trimmed = entry.trim().toLowerCase()
  if (!trimmed) return ""
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed)
      return parsed.port ? `${stripTrailingDot(parsed.hostname)}:${parsed.port}` : stripTrailingDot(parsed.hostname)
    } catch {
      return trimmed
    }
  }
  return trimmed.replace(/\/$/, "")
}

function hostMatches(entry: string, hostname: string, port: string): boolean {
  const normalized = normalizeHostEntry(entry)
  if (!normalized) return false
  const host = stripTrailingDot(hostname)
  const hostWithPort = port ? `${host}:${port}` : host
  if (normalized === host || normalized === hostWithPort) return true
  if (normalized.startsWith("*.")) {
    const suffix = normalized.slice(1)
    return host.endsWith(suffix) && host.length > suffix.length
  }
  if (normalized.includes(":") && !normalized.includes("://")) {
    const [entryHost, entryPort] = normalized.split(":")
    return stripTrailingDot(entryHost) === host && entryPort === port
  }
  return false
}

export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}${parsed.pathname}`
  } catch {
    return "[invalid-url]"
  }
}

export interface UrlCheckOptions {
  config: WebhooksModuleConfig
  policy?: Partial<EndpointSecurityPolicy>
  resolveHost?: DnsLookupHook
}

/**
 * Validate a webhook target URL against the anti-SSRF policy. The function is
 * pure except for the injected DNS resolver hook and is re-run at delivery
 * time to mitigate DNS rebinding.
 */
export async function validateWebhookUrl(url: string, options: UrlCheckOptions): Promise<URL> {
  const {config, policy, resolveHost} = options
  const block = (reason: string, details: Record<string, unknown> = {}): never => {
    throw new WebhooksError(WEBHOOKS_ERRORS.SSRF_BLOCKED, {reason, ...details, target: redactUrl(url)})
  }
  if (typeof url !== "string" || !url.trim()) {
    throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {field: "url", message: "URL requise."})
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {field: "url", message: "URL invalide."})
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    block("protocol_not_allowed", {protocol: parsed.protocol})
  }
  if (parsed.username || parsed.password) {
    block("credentials_in_url")
  }
  if (!parsed.hostname) block("missing_hostname")
  const hostname = stripTrailingDot(parsed.hostname.replace(/^\[|\]$/g, ""))
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80")
  const allowlist = [...config.ssrf.allowlist, ...(policy?.allowedHosts ?? [])]
  const denylist = [...config.ssrf.denylist, ...(policy?.blockedHosts ?? [])]
  if (denylist.some(entry => hostMatches(entry, hostname, port))) {
    block("denylisted_host", {hostname})
  }
  const allowHttp = Boolean(config.ssrf.allowHttp && (policy?.allowHttp ?? true))
  if (parsed.protocol === "http:" && !allowHttp) {
    block("http_not_allowed", {hostname})
  }
  const allowlisted = allowlist.some(entry => hostMatches(entry, hostname, port))
  if (!allowlisted) {
    if (isBlockedHostname(hostname)) {
      block("blocked_hostname", {hostname})
    }
    const literalIp = net.isIP(hostname) > 0 ? hostname : null
    if (literalIp) {
      if (!config.ssrf.allowPrivate && isPrivateIp(literalIp)) {
        block(isLinkLocalIp(literalIp) ? "link_local_ip" : "private_ip", {hostname})
      }
      if (isLinkLocalIp(literalIp) && !config.ssrf.allowLinkLocal && !isPrivateIp(literalIp)) {
        block("link_local_ip", {hostname})
      }
    }
    if (!literalIp && typeof resolveHost === "function") {
      let addresses: string[] = []
      try {
        addresses = await resolveHost(hostname)
      } catch (error) {
        return block("dns_resolution_failed", {hostname, message: (error as Error)?.message ?? String(error)})
      }
      if (!Array.isArray(addresses) || addresses.length === 0) {
        block("dns_resolution_empty", {hostname})
      }
      for (const address of addresses) {
        if (!config.ssrf.allowPrivate && isPrivateIp(address)) {
          block(isLinkLocalIp(address) ? "link_local_ip" : "private_ip", {hostname, address})
        }
        if (!config.ssrf.allowLinkLocal && isLinkLocalIp(address)) {
          block("link_local_ip", {hostname, address})
        }
      }
    }
  }
  return parsed
}

function normalizePolicy(
  config: WebhooksModuleConfig,
  input?: Partial<EndpointSecurityPolicy>,
): EndpointSecurityPolicy {
  const policy: EndpointSecurityPolicy = {
    allowHttp: Boolean(input?.allowHttp && config.ssrf.allowHttp),
    allowedHosts: [],
    blockedHosts: [],
  }
  if (input?.allowedHosts !== undefined) {
    if (!Array.isArray(input.allowedHosts) || input.allowedHosts.some(entry => typeof entry !== "string")) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {
        field: "securityPolicy.allowedHosts",
        message: "Liste de chaînes attendue.",
      })
    }
    policy.allowedHosts = input.allowedHosts.map(entry => entry.trim()).filter(Boolean)
  }
  if (input?.blockedHosts !== undefined) {
    if (!Array.isArray(input.blockedHosts) || input.blockedHosts.some(entry => typeof entry !== "string")) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {
        field: "securityPolicy.blockedHosts",
        message: "Liste de chaînes attendue.",
      })
    }
    policy.blockedHosts = input.blockedHosts.map(entry => entry.trim()).filter(Boolean)
  }
  return policy
}

const ENDPOINT_STATUSES: EndpointStatus[] = ["pending", "active", "disabled"]

export class EndpointsService {
  constructor(private readonly kernel: WebhooksKernel) {}

  private assertCapability(): void {
    this.kernel.assertCapability("endpoints")
  }

  private scopedEndpoint(record: Endpoint | null, tenant: string | null, id: string): Endpoint {
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId: id})
    }
    return record
  }

  async findScoped(id: string, ctx: WebhooksOperationContext = {}): Promise<Endpoint | null> {
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.endpoints.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) return null
    return record
  }

  private async safeUrl(url: string, policy: EndpointSecurityPolicy, ctx: WebhooksOperationContext): Promise<URL> {
    try {
      return await validateWebhookUrl(url, {
        config: this.kernel.config,
        policy,
        resolveHost: this.kernel.dnsLookup,
      })
    } catch (error) {
      if (isWebhooksError(error) && error.code === WEBHOOKS_ERRORS.SSRF_BLOCKED.code) {
        await this.kernel.securityRefused(String(error.details?.reason ?? "ssrf_blocked"), ctx, {
          target: redactUrl(url),
          resourceType: "endpoint",
          details: error.details,
        })
      }
      throw error
    }
  }

  async create(input: EndpointCreateInput, ctx: WebhooksOperationContext = {}): Promise<Endpoint> {
    this.assertCapability()
    if (!input || typeof input !== "object" || typeof input.url !== "string") {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {field: "url", message: "URL requise."})
    }
    const tenant = this.kernel.tenantOf(ctx)
    const ownerId = String(input.ownerId ?? ctx.actorId ?? "").trim()
    if (!ownerId) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {
        field: "ownerId",
        message: "Un propriétaire est requis (ownerId ou acteur authentifié).",
      })
    }
    const status = input.status ?? "pending"
    if (!ENDPOINT_STATUSES.includes(status)) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {
        field: "status",
        message: "Statut attendu: pending, active ou disabled.",
      })
    }
    const securityPolicy = normalizePolicy(this.kernel.config, input.securityPolicy)
    await this.safeUrl(input.url, securityPolicy, ctx)
    const existing = await this.kernel.adapter.endpoints.count({tenantId: tenant})
    if (existing >= this.kernel.config.quotas.maxEndpoints) {
      throw new WebhooksError(WEBHOOKS_ERRORS.QUOTA_EXCEEDED, {
        dimension: "endpoints",
        limit: this.kernel.config.quotas.maxEndpoints,
        hint: "Augmentez quotas.maxEndpoints ou supprimez des endpoints.",
      })
    }
    const endpoint = await this.kernel.adapter.endpoints.create({
      ownerId,
      url: input.url,
      description: input.description ?? null,
      status,
      verified: false,
      verifiedAt: null,
      disabledAt: status === "disabled" ? this.kernel.iso() : null,
      securityPolicy,
      metadata: input.metadata ? sanitizeSecrets(input.metadata) as Record<string, unknown> : undefined,
      tenantId: tenant,
    })
    await this.kernel.recordAudit("endpoint", endpoint.id, "endpoint.create", "allow", ctx, {
      ownerId,
      status,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksEndpointCreated, {
      eventId: crypto.randomUUID(),
      endpointId: endpoint.id,
      ownerId: endpoint.ownerId,
      status: endpoint.status,
    }, ctx)
    return endpoint
  }

  async list(filter: {status?: EndpointStatus; ownerId?: string} = {}, ctx: WebhooksOperationContext = {}): Promise<Endpoint[]> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const where: Partial<Endpoint> = {tenantId: tenant}
    if (filter.status) where.status = filter.status
    if (filter.ownerId) where.ownerId = filter.ownerId
    return this.kernel.adapter.endpoints.findMany(where, {orderBy: "createdAt", order: "desc"})
  }

  async get(id: string, ctx: WebhooksOperationContext = {}): Promise<Endpoint> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.endpoints.findById(id)
    return this.scopedEndpoint(record, tenant, id)
  }

  async update(id: string, patch: EndpointUpdateInput, ctx: WebhooksOperationContext = {}): Promise<Endpoint> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const current = this.scopedEndpoint(await this.kernel.adapter.endpoints.findById(id), tenant, id)
    if (patch.status !== undefined && !ENDPOINT_STATUSES.includes(patch.status)) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {
        field: "status",
        message: "Statut attendu: pending, active ou disabled.",
      })
    }
    if (patch.ownerId !== undefined && !String(patch.ownerId).trim()) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {
        field: "ownerId",
        message: "Le propriétaire ne peut pas être vide.",
      })
    }
    const securityPolicy = patch.securityPolicy
      ? normalizePolicy(this.kernel.config, {...current.securityPolicy, ...patch.securityPolicy})
      : current.securityPolicy
    const url = patch.url ?? current.url
    if (typeof url !== "string" || !url.trim()) {
      throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_INVALID, {field: "url", message: "URL requise."})
    }
    if (patch.url !== undefined || patch.securityPolicy !== undefined) {
      await this.safeUrl(url, securityPolicy, ctx)
    }
    const nextStatus = patch.status ?? current.status
    const update: Partial<Endpoint> = {
      ...(patch.ownerId !== undefined ? {ownerId: patch.ownerId} : {}),
      ...(patch.url !== undefined ? {url} : {}),
      ...(patch.description !== undefined ? {description: patch.description} : {}),
      ...(patch.metadata !== undefined ? {metadata: patch.metadata ? sanitizeSecrets(patch.metadata) as Record<string, unknown> : undefined} : {}),
      status: nextStatus,
      securityPolicy,
      ...(nextStatus === "disabled" && current.status !== "disabled" ? {disabledAt: this.kernel.iso()} : {}),
      ...(nextStatus !== "disabled" ? {disabledAt: null} : {}),
    }
    const updated = await this.kernel.adapter.endpoints.update(id, update)
    if (!updated) throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId: id})
    await this.kernel.recordAudit("endpoint", id, "endpoint.update", "allow", ctx, {
      status: updated.status,
    })
    if (current.status !== "disabled" && updated.status === "disabled") {
      await this.kernel.publish(this.kernel.eventsModule.WebhooksEndpointDisabled, {
        eventId: crypto.randomUUID(),
        endpointId: updated.id,
        disabledAt: updated.disabledAt ?? this.kernel.iso(),
      }, ctx)
    }
    return updated
  }

  async disable(id: string, ctx: WebhooksOperationContext = {}): Promise<Endpoint> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const current = this.scopedEndpoint(await this.kernel.adapter.endpoints.findById(id), tenant, id)
    if (current.status === "disabled") return current
    const disabledAt = this.kernel.iso()
    const updated = await this.kernel.adapter.endpoints.update(id, {status: "disabled", disabledAt})
    if (!updated) throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId: id})
    await this.kernel.recordAudit("endpoint", id, "endpoint.disable", "allow", ctx, {disabledAt})
    await this.kernel.publish(this.kernel.eventsModule.WebhooksEndpointDisabled, {
      eventId: crypto.randomUUID(),
      endpointId: id,
      disabledAt,
    }, ctx)
    return updated
  }

  async verify(id: string, ctx: WebhooksOperationContext = {}): Promise<Endpoint> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const current = this.scopedEndpoint(await this.kernel.adapter.endpoints.findById(id), tenant, id)
    await this.safeUrl(current.url, current.securityPolicy, ctx)
    const verifiedAt = this.kernel.iso()
    const nextStatus: EndpointStatus = current.status === "disabled" ? "disabled" : "active"
    const updated = await this.kernel.adapter.endpoints.update(id, {
      verified: true,
      verifiedAt,
      status: nextStatus,
    })
    if (!updated) throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId: id})
    await this.kernel.recordAudit("endpoint", id, "endpoint.verify", "allow", ctx, {verifiedAt})
    await this.kernel.publish(this.kernel.eventsModule.WebhooksEndpointVerified, {
      eventId: crypto.randomUUID(),
      endpointId: id,
      verifiedAt,
    }, ctx)
    return updated
  }
}

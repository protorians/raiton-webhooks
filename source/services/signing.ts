import crypto from "node:crypto"
import type {WebhooksKernel} from "../kernel.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "../errors.ts"
import type {
  Endpoint,
  PublicSecret,
  Secret,
  WebhooksOperationContext,
} from "../types.ts"

const AAD = Buffer.from("raiton-webhooks:secret:v1")

export function deriveRestKey(keyMaterial: string): Buffer {
  return crypto.createHash("sha256").update(`raiton-webhooks:at-rest:${keyMaterial}`).digest()
}

export function encryptAtRest(raw: string, keyMaterial: string): string {
  const key = deriveRestKey(keyMaterial)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(AAD)
  const encrypted = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return [
    "v1",
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":")
}

export function decryptAtRest(ciphertext: string, keyMaterial: string): string {
  const [version, ivRaw, tagRaw, dataRaw] = ciphertext.split(":")
  if (version !== "v1" || !ivRaw || !tagRaw || !dataRaw) {
    throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_MISSING, {
      reason: "ciphertext_invalid",
      hint: "Le secret stocké est illisible avec la clé de chiffrement courante.",
    })
  }
  const key = deriveRestKey(keyMaterial)
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivRaw, "base64url"))
  decipher.setAAD(AAD)
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"))
  return Buffer.concat([
    decipher.update(Buffer.from(dataRaw, "base64url")),
    decipher.final(),
  ]).toString("utf8")
}

export function buildSignedContent(timestamp: string | number, deliveryId: string, body: string): string {
  return `${timestamp}.${deliveryId}.${body}`
}

export function computeHmacSignature(
  secret: string,
  timestamp: string | number,
  deliveryId: string,
  body: string,
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(buildSignedContent(timestamp, deliveryId, body))
    .digest("hex")
}

export function signPayload(input: {
  secret: string
  timestamp: string | number
  deliveryId: string
  body: string
}): string {
  return computeHmacSignature(input.secret, input.timestamp, input.deliveryId, input.body)
}

export function timingSafeEqualHex(left: string, right: string): boolean {
  const a = Buffer.from(left, "hex")
  const b = Buffer.from(right, "hex")
  if (a.length === 0 || a.length !== b.length) return false
  try {
    return crypto.timingSafeEqual(a, b)
  } catch {
    return false
  }
}

export interface ParsedSignatureHeader {
  timestamp: number
  signatures: string[]
}

export function parseSignatureHeader(header: string): ParsedSignatureHeader | null {
  if (typeof header !== "string" || !header.trim()) return null
  let timestamp: number | null = null
  const signatures: string[] = []
  for (const part of header.split(",")) {
    const [rawKey, ...rest] = part.trim().split("=")
    const key = rawKey?.trim()
    const value = rest.join("=").trim()
    if (!key || !value) continue
    if (key === "t") {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) timestamp = parsed
    } else if (key === "v1") {
      if (/^[0-9a-f]+$/i.test(value)) signatures.push(value.toLowerCase())
    }
  }
  if (timestamp === null || signatures.length === 0) return null
  return {timestamp, signatures}
}

export interface VerifySignatureInput {
  secrets: string | string[]
  header?: string
  signature?: string
  timestamp?: string | number
  deliveryId: string
  body: string
  now?: number
  toleranceSeconds?: number
}

/**
 * Verify an `X-Raiton-Signature` header (`t=<unix>,v1=<hex>[,v1=<hex>]`) or an
 * explicit signature/timestamp pair using timing-safe comparisons. Multiple
 * secrets and multiple `v1` values are accepted during a rotation overlap.
 */
export function verifyWebhookSignature(input: VerifySignatureInput): boolean {
  const secrets = (Array.isArray(input.secrets) ? input.secrets : [input.secrets]).filter(Boolean)
  if (secrets.length === 0) return false
  let timestamp: number | null = null
  let signatures: string[] = []
  if (input.header) {
    const parsed = parseSignatureHeader(input.header)
    if (!parsed) return false
    timestamp = parsed.timestamp
    signatures = parsed.signatures
  } else if (input.signature) {
    if (!input.timestamp) return false
    timestamp = Number(input.timestamp)
    if (!Number.isFinite(timestamp)) return false
    signatures = input.signature.split(",").map(value => value.trim().toLowerCase()).filter(Boolean)
    if (signatures.length === 0) return false
  } else {
    return false
  }
  const tolerance = input.toleranceSeconds ?? 300
  const nowMs = input.now ?? Date.now()
  if (!Number.isFinite(tolerance) || tolerance < 0) return false
  if (Math.abs(Math.floor(nowMs / 1000) - timestamp!) > tolerance) return false
  for (const secret of secrets) {
    const expected = computeHmacSignature(secret, timestamp!, input.deliveryId, input.body)
    for (const signature of signatures) {
      if (timingSafeEqualHex(expected, signature)) return true
    }
  }
  return false
}

export const verifySignature = verifyWebhookSignature

export class SigningService {
  constructor(private readonly kernel: WebhooksKernel) {}

  private assertCapability(): void {
    this.kernel.assertCapability("signing")
  }

  private keyMaterial(): string {
    const env = process.env
    const value = env[this.kernel.config.secrets.encryptionKeyEnv] || env[this.kernel.config.secrets.signingKeyEnv]
    if (!value || !value.trim()) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_MISSING, {
        missing: [this.kernel.config.secrets.encryptionKeyEnv, this.kernel.config.secrets.signingKeyEnv],
        hint: "Définissez WEBHOOKS_ENCRYPTION_KEY et WEBHOOKS_SIGNING_KEY.",
      })
    }
    return value
  }

  private async encryptSecret(raw: string, tenantId: string | null): Promise<{ciphertext: string; vaultRef: string | null}> {
    const ciphertext = encryptAtRest(raw, this.keyMaterial())
    let vaultRef: string | null = null
    if (this.kernel.hooks.vault?.encrypt) {
      const encrypted = await this.kernel.hooks.vault.encrypt(raw, {
        tenantId,
        purpose: "webhooks.signing-secret",
      })
      if (encrypted !== undefined && encrypted !== null) {
        vaultRef = typeof encrypted === "string" ? encrypted : JSON.stringify(encrypted)
      }
    }
    return {ciphertext, vaultRef}
  }

  private decryptSecret(record: Secret): string {
    if (this.kernel.hooks.vault?.decrypt && record.vaultRef) {
      // Vault-based decryption is asynchronous; synchronous local decryption is
      // always possible because the ciphertext is stored encrypted at rest.
    }
    return decryptAtRest(record.ciphertext, this.keyMaterial())
  }

  private mask(raw: string): string {
    const prefix = this.kernel.config.signing.secretPrefix
    const suffix = raw.slice(-4)
    return `${prefix}${"*".repeat(8)}${suffix}`
  }

  private publicSecret(record: Secret, plaintext?: string): PublicSecret {
    const {ciphertext: _ciphertext, ...rest} = record
    return {
      ...rest,
      created: Boolean(plaintext),
      ...(plaintext ? {secret: plaintext} : {}),
    }
  }

  private scopedEndpoint(endpointId: string, tenant: string | null): Promise<Endpoint | null> {
    return this.kernel.adapter.endpoints.findById(endpointId).then(endpoint =>
      endpoint && (endpoint.tenantId ?? null) === tenant ? endpoint : null,
    )
  }

  async createSecret(endpointId: string, ctx: WebhooksOperationContext = {}): Promise<PublicSecret> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const endpoint = await this.scopedEndpoint(endpointId, tenant)
    if (!endpoint) throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId})
    const existing = await this.kernel.adapter.secrets.findMany({endpointId, tenantId: tenant})
    if (existing.some(secret => secret.status === "active")) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_CONFLICT, {
        endpointId,
        hint: "Utilisez la rotation de secret pour remplacer le secret actif.",
      })
    }
    const version = existing.reduce((max, secret) => Math.max(max, secret.version), 0) + 1
    const raw = `${this.kernel.config.signing.secretPrefix}${crypto.randomBytes(24).toString("base64url")}`
    const {ciphertext, vaultRef} = await this.encryptSecret(raw, tenant)
    const record = await this.kernel.adapter.secrets.create({
      endpointId,
      version,
      status: "active",
      masked: this.mask(raw),
      ciphertext,
      vaultRef,
      rotatedAt: null,
      revokedAt: null,
      overlapUntil: null,
      tenantId: tenant,
    })
    await this.kernel.recordAudit("secret", record.id, "secret.create", "allow", ctx, {
      endpointId,
      version,
      masked: record.masked,
    })
    return this.publicSecret(record, raw)
  }

  async listSecrets(endpointId: string, ctx: WebhooksOperationContext = {}): Promise<PublicSecret[]> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const endpoint = await this.scopedEndpoint(endpointId, tenant)
    if (!endpoint) throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId})
    const records = await this.kernel.adapter.secrets.findMany({endpointId, tenantId: tenant})
    return records
      .sort((left, right) => right.version - left.version)
      .map(record => this.publicSecret(record))
  }

  async getSecret(id: string, ctx: WebhooksOperationContext = {}): Promise<PublicSecret> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.secrets.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_NOT_FOUND, {secretId: id})
    }
    return this.publicSecret(record)
  }

  async rotateSecret(endpointOrSecretId: string, ctx: WebhooksOperationContext = {}): Promise<PublicSecret> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    let endpointId = endpointOrSecretId
    const bySecret = await this.kernel.adapter.secrets.findById(endpointOrSecretId)
    if (bySecret) {
      if ((bySecret.tenantId ?? null) !== tenant) {
        throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_NOT_FOUND, {secretId: endpointOrSecretId})
      }
      endpointId = bySecret.endpointId
    }
    const endpoint = await this.scopedEndpoint(endpointId, tenant)
    if (!endpoint) throw new WebhooksError(WEBHOOKS_ERRORS.ENDPOINT_NOT_FOUND, {endpointId})
    const existing = await this.kernel.adapter.secrets.findMany({endpointId, tenantId: tenant})
    const now = this.kernel.now()
    const nowIso = this.kernel.iso(now)
    const overlapUntil = this.kernel.iso(now + this.kernel.config.signing.overlapSeconds * 1000)
    for (const secret of existing) {
      if (secret.status === "active") {
        await this.kernel.adapter.secrets.update(secret.id, {
          status: "rotating",
          rotatedAt: nowIso,
          overlapUntil,
        })
      } else if (secret.status === "rotating" && secret.overlapUntil && Date.parse(secret.overlapUntil) <= now) {
        await this.kernel.adapter.secrets.update(secret.id, {
          status: "revoked",
          revokedAt: nowIso,
          overlapUntil: null,
        })
      }
    }
    const version = existing.reduce((max, secret) => Math.max(max, secret.version), 0) + 1
    const raw = `${this.kernel.config.signing.secretPrefix}${crypto.randomBytes(24).toString("base64url")}`
    const {ciphertext, vaultRef} = await this.encryptSecret(raw, tenant)
    const record = await this.kernel.adapter.secrets.create({
      endpointId,
      version,
      status: "active",
      masked: this.mask(raw),
      ciphertext,
      vaultRef,
      rotatedAt: null,
      revokedAt: null,
      overlapUntil: null,
      tenantId: tenant,
    })
    await this.kernel.recordAudit("secret", record.id, "secret.rotate", "allow", ctx, {
      endpointId,
      version,
      masked: record.masked,
      overlapUntil,
    })
    await this.kernel.publish(this.kernel.eventsModule.WebhooksSecretRotated, {
      eventId: crypto.randomUUID(),
      secretId: record.id,
      endpointId,
      version,
      status: record.status,
    }, ctx)
    return this.publicSecret(record, raw)
  }

  async revokeSecret(id: string, ctx: WebhooksOperationContext = {}): Promise<PublicSecret> {
    this.assertCapability()
    const tenant = this.kernel.tenantOf(ctx)
    const record = await this.kernel.adapter.secrets.findById(id)
    if (!record || (record.tenantId ?? null) !== tenant) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_NOT_FOUND, {secretId: id})
    }
    const updated = await this.kernel.adapter.secrets.update(id, {
      status: "revoked",
      revokedAt: this.kernel.iso(),
      overlapUntil: null,
    })
    if (!updated) throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_NOT_FOUND, {secretId: id})
    await this.kernel.recordAudit("secret", id, "secret.revoke", "allow", ctx, {
      endpointId: updated.endpointId,
      version: updated.version,
    })
    return this.publicSecret(updated)
  }

  /** Resolve currently valid signing secrets (active first, then overlapping rotating ones). */
  async resolveSigningSecrets(endpointId: string, tenantId: string | null, at: number): Promise<Array<{record: Secret; secret: string}>> {
    const records = await this.kernel.adapter.secrets.findMany({endpointId, tenantId})
    const valid = records.filter(record => {
      if (record.status === "active") return true
      if (record.status !== "rotating") return false
      return Boolean(record.overlapUntil && Date.parse(record.overlapUntil) > at)
    }).sort((left, right) => {
      if (left.status === "active" && right.status !== "active") return -1
      if (right.status === "active" && left.status !== "active") return 1
      return right.version - left.version
    })
    return valid.map(record => ({record, secret: this.decryptSecret(record)}))
  }

  async signDeliveryHeaders(
    endpointId: string,
    tenantId: string | null,
    input: {deliveryId: string; eventType: string; body: string; at: number},
  ): Promise<Record<string, string>> {
    const resolved = await this.resolveSigningSecrets(endpointId, tenantId, input.at)
    if (resolved.length === 0) {
      throw new WebhooksError(WEBHOOKS_ERRORS.SECRET_MISSING, {
        endpointId,
        missing: ["active signing secret"],
        hint: "Créez ou faites tourner un secret via signing.createSecret/rotateSecret.",
      })
    }
    const timestamp = Math.floor(input.at / 1000)
    const signatures = resolved.map(entry =>
      computeHmacSignature(entry.secret, timestamp, input.deliveryId, input.body),
    )
    const header = `t=${timestamp}${signatures.map(signature => `,v1=${signature}`).join("")}`
    const config = this.kernel.config.signing
    return {
      [config.signatureHeader]: header,
      [config.timestampHeader]: String(timestamp),
      [config.idHeader]: input.deliveryId,
      [config.eventHeader]: input.eventType,
    }
  }

  async verifyEndpointSignature(
    endpointId: string,
    tenantId: string | null,
    input: {
      header?: string
      signature?: string
      timestamp?: string | number
      deliveryId: string
      body: string
      now?: number
      toleranceSeconds?: number
    },
  ): Promise<boolean> {
    const at = input.now ?? this.kernel.now()
    const resolved = await this.resolveSigningSecrets(endpointId, tenantId, at)
    if (resolved.length === 0) return false
    return verifyWebhookSignature({
      secrets: resolved.map(entry => entry.secret),
      header: input.header,
      signature: input.signature,
      timestamp: input.timestamp,
      deliveryId: input.deliveryId,
      body: input.body,
      now: at,
      toleranceSeconds: input.toleranceSeconds ?? this.kernel.config.signing.timestampToleranceSeconds,
    })
  }
}

/**
 * Stable public error catalogue.
 *
 * Codes are stable across releases and safe to expose to API clients. HTTP
 * statuses are aligned with the Raiton error catalogue.
 */
export interface WebhooksErrorDefinition {
  code: string
  status: number
  message: string
  docsUrl?: string
}

const DOCS = "https://github.com/protorians/raiton-webhooks/blob/main/docs/errors.md"

function define(code: string, status: number, message: string): WebhooksErrorDefinition {
  return {code, status, message, docsUrl: `${DOCS}#${code.toLowerCase()}`}
}

export const WEBHOOKS_ERRORS = {
  CONFIG_INVALID: define("WEBHOOKS_CONFIG_INVALID", 500, "La configuration des webhooks est invalide."),
  CAPABILITY_UNKNOWN: define("WEBHOOKS_CAPABILITY_UNKNOWN", 500, "La capacité demandée est inconnue."),
  CAPABILITY_DEPENDENCY: define("WEBHOOKS_CAPABILITY_DEPENDENCY", 500, "Une dépendance de capacité est manquante."),
  CAPABILITY_DISABLED: define("WEBHOOKS_CAPABILITY_DISABLED", 403, "Cette capacité de webhooks est désactivée."),
  SECRET_MISSING: define("WEBHOOKS_SECRET_MISSING", 500, "Un secret requis est absent de l'environnement."),
  ADAPTER_MISSING: define("WEBHOOKS_ADAPTER_MISSING", 500, "Aucun adaptateur de persistance n'est configuré."),
  ADAPTER_INCOMPLETE: define("WEBHOOKS_ADAPTER_INCOMPLETE", 500, "L'adaptateur de persistance est incomplet."),
  ENDPOINT_INVALID: define("WEBHOOKS_ENDPOINT_INVALID", 422, "L'endpoint de webhook est invalide."),
  ENDPOINT_NOT_FOUND: define("WEBHOOKS_ENDPOINT_NOT_FOUND", 404, "Endpoint de webhook introuvable."),
  ENDPOINT_DISABLED: define("WEBHOOKS_ENDPOINT_DISABLED", 409, "Cet endpoint de webhook est désactivé."),
  SSRF_BLOCKED: define("WEBHOOKS_SSRF_BLOCKED", 403, "L'URL cible est refusée par la politique anti-SSRF."),
  SUBSCRIPTION_INVALID: define("WEBHOOKS_SUBSCRIPTION_INVALID", 422, "L'abonnement de webhook est invalide."),
  SUBSCRIPTION_NOT_FOUND: define("WEBHOOKS_SUBSCRIPTION_NOT_FOUND", 404, "Abonnement de webhook introuvable."),
  SECRET_NOT_FOUND: define("WEBHOOKS_SECRET_NOT_FOUND", 404, "Secret de signature introuvable."),
  SECRET_CONFLICT: define("WEBHOOKS_SECRET_CONFLICT", 409, "Un secret actif existe déjà pour cet endpoint."),
  DELIVERY_NOT_FOUND: define("WEBHOOKS_DELIVERY_NOT_FOUND", 404, "Livraison de webhook introuvable."),
  DELIVERY_INVALID: define("WEBHOOKS_DELIVERY_INVALID", 422, "La demande de livraison est invalide."),
  REPLAY_NOT_FOUND: define("WEBHOOKS_REPLAY_NOT_FOUND", 404, "Rejeu de webhook introuvable."),
  REPLAY_GUARD_REQUIRED: define("WEBHOOKS_REPLAY_GUARD_REQUIRED", 422, "Le rejeu exige une confirmation explicite."),
  REPLAY_LIMIT: define("WEBHOOKS_REPLAY_LIMIT", 422, "Le nombre de livraisons à rejouer dépasse la limite autorisée."),
  REPLAY_REFUSED: define("WEBHOOKS_REPLAY_REFUSED", 409, "Le rejeu a été refusé par la politique de sécurité."),
  SIGNATURE_INVALID: define("WEBHOOKS_SIGNATURE_INVALID", 401, "La signature du webhook est invalide."),
  QUOTA_EXCEEDED: define("WEBHOOKS_QUOTA_EXCEEDED", 429, "Le quota de webhooks est atteint."),
  TENANT_FORBIDDEN: define("WEBHOOKS_TENANT_FORBIDDEN", 403, "Accès refusé."),
  PERMISSION_DENIED: define("WEBHOOKS_PERMISSION_DENIED", 403, "Permission refusée."),
  RATE_LIMITED: define("WEBHOOKS_RATE_LIMITED", 429, "Trop de requêtes."),
  VALIDATION_FAILED: define("WEBHOOKS_VALIDATION_FAILED", 422, "La requête est invalide."),
  IDEMPOTENCY_CONFLICT: define("WEBHOOKS_IDEMPOTENCY_CONFLICT", 409, "Cette opération entre en conflit avec l'état existant."),
  QUEUE_UNAVAILABLE: define("WEBHOOKS_QUEUE_UNAVAILABLE", 503, "La file de traitement est indisponible."),
  NOT_IMPLEMENTED: define("WEBHOOKS_NOT_IMPLEMENTED", 501, "Cette opération n'est pas encore implémentée."),
} as const

export type WebhooksErrorCode = (typeof WEBHOOKS_ERRORS)[keyof typeof WEBHOOKS_ERRORS]["code"]

export class WebhooksError extends Error {
  public readonly code: string
  public readonly status: number
  public readonly details?: Record<string, unknown>
  public readonly docsUrl: string

  constructor(
    definition: WebhooksErrorDefinition | string,
    details?: Record<string, unknown>,
    message?: string,
  ) {
    const resolved = typeof definition === "string"
      ? Object.values(WEBHOOKS_ERRORS).find(error => error.code === definition) ?? WEBHOOKS_ERRORS.NOT_IMPLEMENTED
      : definition
    super(message ?? resolved.message)
    this.name = "WebhooksError"
    this.code = resolved.code
    this.status = resolved.status
    this.details = details
    this.docsUrl = resolved.docsUrl ?? DOCS
  }

  toJSON(): Record<string, unknown> {
    return {
      error: true,
      code: this.code,
      status: this.status,
      message: this.message,
      ...(this.details ? {details: this.details} : {}),
      docsUrl: this.docsUrl,
    }
  }
}

export function isWebhooksError(error: unknown): error is WebhooksError {
  return error instanceof WebhooksError
    || Boolean(error && typeof error === "object" && (error as any).name === "WebhooksError" && typeof (error as any).code === "string")
}

export function webhooksErrorFor(code: string): WebhooksErrorDefinition {
  return Object.values(WEBHOOKS_ERRORS).find(error => error.code === code) ?? WEBHOOKS_ERRORS.NOT_IMPLEMENTED
}

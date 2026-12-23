import "reflect-metadata"
import {Hookable, McpArg, McpServer, McpTool} from "raiton/framework"
import {WebhooksRuntime} from "../kernel.ts"
import type {WebhooksOperationContext} from "../types.ts"

function webhooks() {
  return WebhooksRuntime.require()
}

function ctxOf(actorId?: string, tenantId?: string, correlationId?: string): WebhooksOperationContext {
  return {actorId: actorId ?? null, tenantId: tenantId ?? null, correlationId: correlationId ?? null}
}

/**
 * MCP tools of @raiton/webhooks. Every tool delegates to the exact same service
 * as the REST and GraphQL surfaces. Scopes and rate limiting are enforced by
 * Raiton before the method runs.
 */
@Hookable()
@McpServer({
  name: "webhooks",
  version: "0.1.0-beta.2",
  description: "Outbound webhooks: endpoints, subscriptions, signing, delivery, replay and logs.",
  path: "/mcp/webhooks",
  rateLimitPerMinute: 60,
})
export class WebhooksMcpServer {
  @McpTool({
    name: "webhooks.endpoint",
    description: "Créer, vérifier, désactiver, lister ou inspecter un endpoint de webhook.",
    scopes: ["webhooks:endpoint"],
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false},
  })
  endpoint(
    @McpArg("action", "Action: create, verify, disable, get ou list") action?: string,
    @McpArg("endpointId", "Identifiant de l'endpoint") endpointId?: string,
    @McpArg("url", "URL cible HTTPS publique") url?: string,
    @McpArg("ownerId", "Propriétaire de l'endpoint") ownerId?: string,
    @McpArg("description", "Description") description?: string,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    const kernel = webhooks()
    const ctx = ctxOf(actorId, tenantId, correlationId)
    const resolvedAction = action ?? (url ? "create" : endpointId ? "get" : "list")
    switch (resolvedAction) {
      case "create":
        if (!url) throw new Error("url requis pour créer un endpoint.")
        return kernel.endpoints.create({url, ...(ownerId ? {ownerId} : {}), ...(description ? {description} : {})}, ctx)
      case "verify":
        if (!endpointId) throw new Error("endpointId requis pour vérifier un endpoint.")
        return kernel.endpoints.verify(endpointId, ctx)
      case "disable":
        if (!endpointId) throw new Error("endpointId requis pour désactiver un endpoint.")
        return kernel.endpoints.disable(endpointId, ctx)
      case "get":
        if (!endpointId) throw new Error("endpointId requis pour lire un endpoint.")
        return kernel.endpoints.get(endpointId, ctx)
      case "list":
        return kernel.endpoints.list({ownerId: ownerId || undefined}, ctx)
      default:
        throw new Error(`Action endpoint inconnue: ${resolvedAction}`)
    }
  }

  @McpTool({
    name: "webhooks.replay",
    description: "Rejouer une livraison ciblée ou une plage d'événements avec confirmation et quota.",
    scopes: ["webhooks:replay"],
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false},
  })
  replay(
    @McpArg("deliveryId", "Livraison à rejouer") deliveryId?: string,
    @McpArg("from", "Début de plage ISO") from?: string,
    @McpArg("to", "Fin de plage ISO") to?: string,
    @McpArg("eventType", "Filtre de type d'événement") eventType?: string,
    @McpArg("endpointId", "Filtre d'endpoint") endpointId?: string,
    @McpArg("confirm", "Confirmation explicite") confirm?: boolean,
    @McpArg("guard", "Garde explicite (confirm|yes|replay)") guard?: string,
    @McpArg("reason", "Raison du rejeu") reason?: string,
    @McpArg("dryRun", "Simulation sans écriture") dryRun?: boolean,
    @McpArg("list", "Lister les rejeux au lieu d'en demander un") list?: boolean,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    const kernel = webhooks()
    const ctx = ctxOf(actorId, tenantId, correlationId)
    if (list) {
      return kernel.replay.list({limit: 50}, ctx)
    }
    if (deliveryId) {
      return kernel.replay.replay({
        scope: "delivery",
        deliveryId,
        ...(confirm !== undefined ? {confirm: Boolean(confirm)} : {}),
        ...(guard ? {guard} : {}),
        ...(reason ? {reason} : {}),
        ...(dryRun !== undefined ? {dryRun: Boolean(dryRun)} : {}),
      }, ctx)
    }
    return kernel.replay.replay({
      scope: "range",
      ...(from ? {from} : {}),
      ...(to ? {to} : {}),
      ...(eventType ? {eventType} : {}),
      ...(endpointId ? {endpointId} : {}),
      ...(confirm !== undefined ? {confirm: Boolean(confirm)} : {}),
      ...(guard ? {guard} : {}),
      ...(reason ? {reason} : {}),
      ...(dryRun !== undefined ? {dryRun: Boolean(dryRun)} : {}),
    } as any, ctx)
  }

  @McpTool({
    name: "webhooks.deliveries",
    description: "Lister et inspecter les livraisons, tentatives et statistiques de webhooks.",
    scopes: ["webhooks:read"],
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
  })
  async deliveries(
    @McpArg("deliveryId", "Livraison à inspecter") deliveryId?: string,
    @McpArg("endpointId", "Filtre d'endpoint") endpointId?: string,
    @McpArg("eventId", "Filtre d'événement") eventId?: string,
    @McpArg("eventType", "Filtre de type") eventType?: string,
    @McpArg("status", "Filtre de statut") status?: string,
    @McpArg("limit", "Limite") limit?: number,
    @McpArg("offset", "Décalage") offset?: number,
    @McpArg("actorId", "Acteur") actorId?: string,
    @McpArg("tenantId", "Tenant") tenantId?: string,
    @McpArg("correlationId", "Corrélation") correlationId?: string,
  ) {
    const kernel = webhooks()
    const ctx = ctxOf(actorId, tenantId, correlationId)
    if (deliveryId) {
      const delivery = await kernel.delivery.get(deliveryId, ctx)
      const attemptsPage = kernel.config.capabilities.includes("logs")
        ? await kernel.logs.listAttempts({deliveryId, limit: 200}, ctx)
        : {items: [], total: 0, limit: 200, offset: 0}
      return {delivery, attempts: attemptsPage.items}
    }
    return kernel.delivery.list({
      ...(endpointId ? {endpointId} : {}),
      ...(eventId ? {eventId} : {}),
      ...(eventType ? {eventType} : {}),
      ...(status ? {status} : {}),
      ...(limit !== undefined ? {limit: Number(limit)} : {}),
      ...(offset !== undefined ? {offset: Number(offset)} : {}),
    } as any, ctx)
  }
}

export const WEBHOOKS_MCP_TOOLS = [
  {
    name: "webhooks.endpoint",
    scope: "webhooks:endpoint",
    description: "Créer, vérifier ou désactiver un endpoint.",
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false},
    rateLimitPerMinute: 60,
  },
  {
    name: "webhooks.replay",
    scope: "webhooks:replay",
    description: "Rejouer une livraison ou une plage.",
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false},
    rateLimitPerMinute: 20,
  },
  {
    name: "webhooks.deliveries",
    scope: "webhooks:read",
    description: "Lister et inspecter les livraisons.",
    annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true},
    rateLimitPerMinute: 120,
  },
] as const

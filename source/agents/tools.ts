import {defineTool} from "raiton/framework"
import type {WebhooksOperationContext} from "../types.ts"
import {WebhooksRuntime} from "../kernel.ts"

function kernel() {
  return WebhooksRuntime.require()
}

function ctxOf(input: Record<string, unknown>): WebhooksOperationContext {
  return {
    actorId: (input.actorId as string | undefined) ?? "agent",
    tenantId: (input.tenantId as string | undefined) ?? null,
    correlationId: (input.correlationId as string | undefined) ?? null,
  }
}

/**
 * Agent tools exposed when @raiton/agents or @raiton/ai is active.
 *
 * They are thin adapters over the same kernel services as REST/CLI and never
 * expose signing secrets or delegate business decisions to a model.
 */
export const webhooksEndpointTool = defineTool({
  name: "webhooks.endpoint",
  description: "Créer, vérifier, désactiver ou lister un endpoint de webhook.",
  scopes: ["webhooks:endpoint"],
  inputSchema: {
    type: "object",
    properties: {
      action: {type: "string", enum: ["create", "verify", "disable", "get", "list"]},
      endpointId: {type: "string"},
      url: {type: "string"},
      ownerId: {type: "string"},
      description: {type: "string"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const record = input as Record<string, unknown>
    const ctx = ctxOf(record)
    const action = String(record.action ?? (record.url ? "create" : record.endpointId ? "get" : "list"))
    const kernelInstance = kernel()
    if (action === "create") {
      return kernelInstance.endpoints.create({
        url: String(record.url ?? ""),
        ...(record.ownerId ? {ownerId: String(record.ownerId)} : {}),
        ...(record.description ? {description: String(record.description)} : {}),
      }, ctx)
    }
    if (action === "verify") return kernelInstance.endpoints.verify(String(record.endpointId), ctx)
    if (action === "disable") return kernelInstance.endpoints.disable(String(record.endpointId), ctx)
    if (action === "get") return kernelInstance.endpoints.get(String(record.endpointId), ctx)
    return kernelInstance.endpoints.list(record.ownerId ? {ownerId: String(record.ownerId)} : {}, ctx)
  },
})

export const webhooksReplayTool = defineTool({
  name: "webhooks.replay",
  description: "Rejouer une livraison ou une plage avec confirmation et audit.",
  scopes: ["webhooks:replay"],
  destructive: true,
  inputSchema: {
    type: "object",
    properties: {
      deliveryId: {type: "string"},
      from: {type: "string"},
      to: {type: "string"},
      eventType: {type: "string"},
      endpointId: {type: "string"},
      confirm: {type: "boolean"},
      guard: {type: "string"},
      reason: {type: "string"},
      dryRun: {type: "boolean"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const record = input as Record<string, unknown>
    const ctx = ctxOf(record)
    if (record.deliveryId) {
      return kernel().replay.replay({
        scope: "delivery",
        deliveryId: String(record.deliveryId),
        ...(record.confirm !== undefined ? {confirm: Boolean(record.confirm)} : {}),
        ...(record.guard ? {guard: String(record.guard)} : {}),
        ...(record.reason ? {reason: String(record.reason)} : {}),
        ...(record.dryRun !== undefined ? {dryRun: Boolean(record.dryRun)} : {}),
      }, ctx)
    }
    return kernel().replay.replay({
      scope: "range",
      ...(record.from ? {from: String(record.from)} : {}),
      ...(record.to ? {to: String(record.to)} : {}),
      ...(record.eventType ? {eventType: String(record.eventType)} : {}),
      ...(record.endpointId ? {endpointId: String(record.endpointId)} : {}),
      ...(record.confirm !== undefined ? {confirm: Boolean(record.confirm)} : {}),
      ...(record.guard ? {guard: String(record.guard)} : {}),
      ...(record.reason ? {reason: String(record.reason)} : {}),
      ...(record.dryRun !== undefined ? {dryRun: Boolean(record.dryRun)} : {}),
    } as any, ctx)
  },
})

export const webhooksDeliveriesTool = defineTool({
  name: "webhooks.deliveries",
  description: "Lister ou inspecter les livraisons et tentatives de webhooks.",
  scopes: ["webhooks:read"],
  inputSchema: {
    type: "object",
    properties: {
      deliveryId: {type: "string"},
      endpointId: {type: "string"},
      eventId: {type: "string"},
      status: {type: "string"},
      limit: {type: "number"},
      offset: {type: "number"},
      actorId: {type: "string"},
      tenantId: {type: "string"},
      correlationId: {type: "string"},
    },
  },
  async execute(input) {
    const record = input as Record<string, unknown>
    const ctx = ctxOf(record)
    const kernelInstance = kernel()
    if (record.deliveryId) {
      const delivery = await kernelInstance.delivery.get(String(record.deliveryId), ctx)
      const attempts = kernelInstance.config.capabilities.includes("logs")
        ? await kernelInstance.logs.listAttempts({deliveryId: delivery.id, limit: 200}, ctx)
        : {items: []}
      return {delivery, attempts: attempts.items}
    }
    return kernelInstance.delivery.list({
      ...(record.endpointId ? {endpointId: String(record.endpointId)} : {}),
      ...(record.eventId ? {eventId: String(record.eventId)} : {}),
      ...(record.eventType ? {eventType: String(record.eventType)} : {}),
      ...(record.status ? {status: String(record.status)} : {}),
      ...(record.limit !== undefined ? {limit: Number(record.limit)} : {}),
      ...(record.offset !== undefined ? {offset: Number(record.offset)} : {}),
    } as any, ctx)
  },
})

export const WEBHOOKS_AGENT_TOOLS = [
  webhooksEndpointTool,
  webhooksReplayTool,
  webhooksDeliveriesTool,
] as const

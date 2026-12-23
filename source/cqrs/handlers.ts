import "reflect-metadata"
import {CommandHandler, QueryHandler} from "raiton/cqrs"
import {Hookable} from "raiton/framework"
import {WebhooksRuntime, type WebhooksKernel} from "../kernel.ts"
import {webhooksHealth} from "../plugin.ts"
import {WEBHOOKS_ERRORS, WebhooksError} from "../errors.ts"
import type {WebhooksOperationContext} from "../types.ts"
import * as C from "./contracts.ts"

function kernel(): WebhooksKernel {
  return WebhooksRuntime.require()
}

function ctxOf(payload: Record<string, any>): WebhooksOperationContext {
  return {
    actorId: payload.actorId ?? null,
    tenantId: payload.tenantId ?? null,
    correlationId: payload.correlationId ?? payload.requestId ?? null,
    requestId: payload.requestId ?? null,
  }
}

function eventOf(payload: Record<string, any>) {
  return {
    ...(payload.id !== undefined ? {id: payload.id} : {}),
    ...(payload.eventId !== undefined ? {eventId: payload.eventId} : {}),
    ...(payload.type !== undefined ? {type: payload.type} : {}),
    ...(payload.name !== undefined ? {name: payload.name} : {}),
    ...(payload.version !== undefined ? {version: payload.version} : {}),
    ...(payload.occurredAt !== undefined ? {occurredAt: payload.occurredAt} : {}),
    ...(payload.tenantId !== undefined ? {tenantId: payload.tenantId} : {}),
    ...(payload.payload !== undefined ? {payload: payload.payload} : {}),
    ...(payload.contractVersion !== undefined ? {contractVersion: payload.contractVersion} : {}),
    ...(payload.schemaVersion !== undefined ? {schemaVersion: payload.schemaVersion} : {}),
  }
}

@Hookable()
@CommandHandler(C.CreateEndpointCommand)
export class CreateEndpointHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().endpoints.create({
      url: p.url,
      ...(p.ownerId !== undefined ? {ownerId: p.ownerId} : {}),
      ...(p.description !== undefined ? {description: p.description} : {}),
      ...(p.status !== undefined ? {status: p.status} : {}),
      ...(p.securityPolicy !== undefined ? {securityPolicy: p.securityPolicy} : {}),
      ...(p.metadata !== undefined ? {metadata: p.metadata} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.UpdateEndpointCommand)
export class UpdateEndpointHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().endpoints.update(p.endpointId, {
      ...(p.url !== undefined ? {url: p.url} : {}),
      ...(p.ownerId !== undefined ? {ownerId: p.ownerId} : {}),
      ...(p.description !== undefined ? {description: p.description} : {}),
      ...(p.status !== undefined ? {status: p.status} : {}),
      ...(p.securityPolicy !== undefined ? {securityPolicy: p.securityPolicy} : {}),
      ...(p.metadata !== undefined ? {metadata: p.metadata} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.DisableEndpointCommand)
export class DisableEndpointHandler {
  async handle(message: any) {
    return kernel().endpoints.disable(message.payload.endpointId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.VerifyEndpointCommand)
export class VerifyEndpointHandler {
  async handle(message: any) {
    return kernel().endpoints.verify(message.payload.endpointId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListEndpointsQuery)
export class ListEndpointsHandler {
  async handle(message: any) {
    const p = message.payload
    const items = await kernel().endpoints.list({
      ...(p.status ? {status: p.status} : {}),
      ...(p.ownerId ? {ownerId: p.ownerId} : {}),
    }, ctxOf(p))
    const limit = Math.min(200, Math.max(1, p.limit ?? 50))
    const offset = Math.max(0, p.offset ?? 0)
    return {items: items.slice(offset, offset + limit), total: items.length, limit, offset}
  }
}

@Hookable()
@QueryHandler(C.GetEndpointQuery)
export class GetEndpointHandler {
  async handle(message: any) {
    return kernel().endpoints.get(message.payload.endpointId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.CreateSubscriptionCommand)
export class CreateSubscriptionHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.create({
      endpointId: p.endpointId,
      ...(p.eventType !== undefined ? {eventType: p.eventType} : {}),
      ...(p.eventTypes !== undefined ? {eventTypes: p.eventTypes} : {}),
      ...(p.filter !== undefined ? {filter: p.filter} : {}),
      ...(p.contractVersion !== undefined ? {contractVersion: p.contractVersion} : {}),
      ...(p.schemaVersion !== undefined ? {schemaVersion: p.schemaVersion} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.DeleteSubscriptionCommand)
export class DeleteSubscriptionHandler {
  async handle(message: any) {
    return kernel().subscriptions.delete(message.payload.subscriptionId, ctxOf(message.payload))
  }
}

@Hookable()
@QueryHandler(C.ListSubscriptionsQuery)
export class ListSubscriptionsHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().subscriptions.list({
      ...(p.endpointId ? {endpointId: p.endpointId} : {}),
      ...(p.eventType ? {eventType: p.eventType} : {}),
      ...(p.status ? {status: p.status} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.CreateSecretCommand)
export class CreateSecretHandler {
  async handle(message: any) {
    return kernel().signing.createSecret(message.payload.endpointId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.RotateSecretCommand)
export class RotateSecretHandler {
  async handle(message: any) {
    const p = message.payload
    const target = p.secretId ?? p.endpointId
    if (!target) {
      throw new WebhooksError(WEBHOOKS_ERRORS.VALIDATION_FAILED, {
        field: "endpointId",
        message: "endpointId ou secretId requis.",
      })
    }
    return kernel().signing.rotateSecret(target, ctxOf(p))
  }
}

@Hookable()
@CommandHandler(C.RevokeSecretCommand)
export class RevokeSecretHandler {
  async handle(message: any) {
    return kernel().signing.revokeSecret(message.payload.secretId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.IngestEventCommand)
export class IngestEventHandler {
  async handle(message: any) {
    return kernel().delivery.ingestEvent(eventOf(message.payload), ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.DeliverEventCommand)
export class DeliverEventHandler {
  async handle(message: any) {
    return kernel().delivery.deliverEvent(eventOf(message.payload), ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.ProcessDueDeliveriesCommand)
export class ProcessDueDeliveriesHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().delivery.processDue(ctxOf(p), p.limit !== undefined ? {limit: p.limit} : {})
  }
}

@Hookable()
@QueryHandler(C.ListDeliveriesQuery)
export class ListDeliveriesHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().delivery.list({
      ...(p.endpointId ? {endpointId: p.endpointId} : {}),
      ...(p.subscriptionId ? {subscriptionId: p.subscriptionId} : {}),
      ...(p.eventId ? {eventId: p.eventId} : {}),
      ...(p.eventType ? {eventType: p.eventType} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.from ? {from: p.from} : {}),
      ...(p.to ? {to: p.to} : {}),
      ...(p.limit !== undefined ? {limit: p.limit} : {}),
      ...(p.offset !== undefined ? {offset: p.offset} : {}),
    } as any, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.GetDeliveryQuery)
export class GetDeliveryHandler {
  async handle(message: any) {
    return kernel().delivery.get(message.payload.deliveryId, ctxOf(message.payload))
  }
}

@Hookable()
@CommandHandler(C.ReplayCommand)
export class ReplayHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().replay.replay({
      ...(p.scope === "range" ? {scope: "range" as const} : {scope: "delivery" as const, deliveryId: p.deliveryId}),
      ...(p.from ? {from: p.from} : {}),
      ...(p.to ? {to: p.to} : {}),
      ...(p.eventType ? {eventType: p.eventType} : {}),
      ...(p.endpointId ? {endpointId: p.endpointId} : {}),
      ...(p.confirm !== undefined ? {confirm: p.confirm} : {}),
      ...(p.guard !== undefined ? {guard: p.guard} : {}),
      ...(p.reason !== undefined ? {reason: p.reason} : {}),
      ...(p.dryRun !== undefined ? {dryRun: p.dryRun} : {}),
    } as any, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.ListReplaysQuery)
export class ListReplaysHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().replay.list({
      ...(p.status ? {status: p.status} : {}),
      ...(p.limit !== undefined ? {limit: p.limit} : {}),
      ...(p.offset !== undefined ? {offset: p.offset} : {}),
    }, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.LogsQuery)
export class LogsQueryHandler {
  async handle(message: any) {
    const p = message.payload
    return kernel().logs.query({
      ...(p.deliveryId ? {deliveryId: p.deliveryId} : {}),
      ...(p.endpointId ? {endpointId: p.endpointId} : {}),
      ...(p.eventId ? {eventId: p.eventId} : {}),
      ...(p.status ? {status: p.status} : {}),
      ...(p.from ? {from: p.from} : {}),
      ...(p.to ? {to: p.to} : {}),
      ...(p.limit !== undefined ? {limit: p.limit} : {}),
      ...(p.offset !== undefined ? {offset: p.offset} : {}),
    } as any, ctxOf(p))
  }
}

@Hookable()
@QueryHandler(C.WebhooksHealthQuery)
export class WebhooksHealthHandler {
  async handle(_message: any) {
    return webhooksHealth(kernel())
  }
}

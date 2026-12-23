import "reflect-metadata"
import {Authenticate, CurrentUser, Public, Scopes} from "raiton/auth"
import {Body, Controllable, Delete, Get, HealthCheck, Hookable, Param, Patch, Post, Req} from "raiton/framework"
import {Input, Output} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {WebhooksRuntime} from "../kernel.ts"
import {webhooksHealth} from "../plugin.ts"
import {isWebhooksError, WEBHOOKS_ERRORS, WebhooksError} from "../errors.ts"
import type {WebhooksOperationContext} from "../types.ts"
import {
  EndpointCreateBody,
  EndpointUpdateBody,
  EventBody,
  HealthView,
  ListQuery,
  LogsQueryBody,
  LogsView,
  ProcessDueBody,
  ReplayBody,
  ReplayView,
  SubscriptionCreateBody,
  View,
} from "../http/contracts.ts"

function webhooks() {
  return WebhooksRuntime.require()
}

export async function run<T>(work: () => Promise<T> | T): Promise<T | Record<string, unknown>> {
  try {
    return await work()
  } catch (error) {
    if (isWebhooksError(error)) {
      return {
        error: true,
        code: error.code,
        status: error.status,
        statusCode: error.status,
        message: error.message,
        ...(error.details ? {details: error.details} : {}),
        docsUrl: error.docsUrl,
      }
    }
    throw error
  }
}

function header(req: any, name: string): string | undefined {
  const headers = req?.headers
  if (!headers) return undefined
  if (typeof headers.get === "function") return headers.get(name) ?? undefined
  return headers[name] ?? headers[name.toLowerCase()] ?? undefined
}

export function requestContext(req: any, principal: AuthPrincipal | null = null): WebhooksOperationContext {
  const tenantHeader = header(req, "x-tenant-id") ?? header(req, "x-organization-id")
  const principalTenant = (principal?.attributes as any)?.tenantId ?? (principal?.attributes as any)?.organizationId ?? null
  return {
    actorId: principal?.id ?? null,
    tenantId: tenantHeader ?? principalTenant ?? null,
    correlationId: req?.state?.requestId ?? header(req, "x-correlation-id") ?? null,
    requestId: req?.state?.requestId ?? null,
    ip: req?.ip ?? header(req, "x-forwarded-for") ?? null,
  }
}

export function unauthorized(): never {
  throw Object.assign(
    new WebhooksError(WEBHOOKS_ERRORS.PERMISSION_DENIED, {reason: "unauthenticated"}),
    {status: 401},
  )
}

function principalOrFail(principal: AuthPrincipal | null): AuthPrincipal {
  if (!principal) unauthorized()
  return principal!
}

@Hookable()
@Controllable("/webhooks")
export class WebhooksController {
  @Get("/health")
  @Public()
  @HealthCheck({summary: "Santé de @raiton/webhooks"})
  @Output(HealthView)
  health() {
    return run(() => webhooksHealth())
  }

  @Post("/endpoints")
  @Authenticate("jwt")
  @Scopes("webhooks:endpoint")
  @Input(EndpointCreateBody)
  @Output(View)
  createEndpoint(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().endpoints.create(body, requestContext(req, principal)))
  }

  @Get("/endpoints")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Input({query: ListQuery})
  @Output(View)
  async listEndpoints(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(async () => {
      const items = await webhooks().endpoints.list({
        ...(q.status ? {status: q.status} : {}),
        ...(q.ownerId ? {ownerId: q.ownerId} : {}),
      }, requestContext(req, principal))
      const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50)))
      const offset = Math.max(0, Number(q.offset ?? 0))
      return {items: items.slice(offset, offset + limit), total: items.length, limit, offset}
    })
  }

  @Get("/endpoints/:id")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Output(View)
  getEndpoint(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().endpoints.get(id, requestContext(req, principal)))
  }

  @Patch("/endpoints/:id")
  @Authenticate("jwt")
  @Scopes("webhooks:endpoint")
  @Input(EndpointUpdateBody)
  @Output(View)
  updateEndpoint(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().endpoints.update(id, body, requestContext(req, principal)))
  }

  @Post("/endpoints/:id/verify")
  @Authenticate("jwt")
  @Scopes("webhooks:endpoint")
  @Output(View)
  verifyEndpoint(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().endpoints.verify(id, requestContext(req, principal)))
  }

  @Post("/endpoints/:id/disable")
  @Authenticate("jwt")
  @Scopes("webhooks:endpoint")
  @Output(View)
  disableEndpoint(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().endpoints.disable(id, requestContext(req, principal)))
  }

  @Post("/subscriptions")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Input(SubscriptionCreateBody)
  @Output(View)
  createSubscription(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().subscriptions.create(body, requestContext(req, principal)))
  }

  @Get("/subscriptions")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Input({query: ListQuery})
  @Output(View)
  listSubscriptions(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => webhooks().subscriptions.list({
      ...(q.endpointId ? {endpointId: q.endpointId} : {}),
      ...(q.eventType ? {eventType: q.eventType} : {}),
      ...(q.status ? {status: q.status} : {}),
    }, requestContext(req, principal)))
  }

  @Delete("/subscriptions/:id")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Output(View)
  deleteSubscription(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().subscriptions.delete(id, requestContext(req, principal)))
  }

  @Post("/endpoints/:id/secrets")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Output(View)
  createSecret(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().signing.createSecret(id, requestContext(req, principal)))
  }

  @Get("/endpoints/:id/secrets")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Output(View)
  listSecrets(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().signing.listSecrets(id, requestContext(req, principal)))
  }

  @Post("/secrets/:id/rotate")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Output(View)
  rotateSecret(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().signing.rotateSecret(id, requestContext(req, principal)))
  }

  @Post("/secrets/:id/revoke")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Output(View)
  revokeSecret(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().signing.revokeSecret(id, requestContext(req, principal)))
  }

  @Post("/events")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Input(EventBody)
  @Output(View)
  ingestEvent(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().delivery.ingestEvent(body, requestContext(req, principal)))
  }

  @Post("/events/deliver")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Input(EventBody)
  @Output(View)
  deliverEvent(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().delivery.deliverEvent(body, requestContext(req, principal)))
  }

  @Post("/deliveries/process-due")
  @Authenticate("jwt")
  @Scopes("webhooks:write")
  @Input(ProcessDueBody)
  @Output(View)
  processDue(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().delivery.processDue(requestContext(req, principal), body?.limit !== undefined ? {limit: body.limit} : {}))
  }

  @Get("/deliveries")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Input({query: ListQuery})
  @Output(View)
  listDeliveries(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => webhooks().delivery.list({
      ...(q.endpointId ? {endpointId: q.endpointId} : {}),
      ...(q.subscriptionId ? {subscriptionId: q.subscriptionId} : {}),
      ...(q.eventId ? {eventId: q.eventId} : {}),
      ...(q.eventType ? {eventType: q.eventType} : {}),
      ...(q.status ? {status: q.status} : {}),
      ...(q.from ? {from: q.from} : {}),
      ...(q.to ? {to: q.to} : {}),
      ...(q.limit !== undefined ? {limit: Number(q.limit)} : {}),
      ...(q.offset !== undefined ? {offset: Number(q.offset)} : {}),
    } as any, requestContext(req, principal)))
  }

  @Get("/deliveries/:id")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Output(View)
  getDelivery(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().delivery.get(id, requestContext(req, principal)))
  }

  @Get("/deliveries/:id/attempts")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Output(View)
  deliveryAttempts(@CurrentUser() principal: AuthPrincipal | null, @Param("id") id: string, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().logs.listAttempts({deliveryId: id, limit: 200}, requestContext(req, principal)))
  }

  @Post("/replay")
  @Authenticate("jwt")
  @Scopes("webhooks:replay")
  @Input(ReplayBody)
  @Output(ReplayView)
  replay(@CurrentUser() principal: AuthPrincipal | null, @Body() body: any, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().replay.replay(body, requestContext(req, principal)))
  }

  @Get("/replays")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Input({query: ListQuery})
  @Output(View)
  listReplays(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => webhooks().replay.list({
      ...(q.status ? {status: q.status} : {}),
      ...(q.limit !== undefined ? {limit: Number(q.limit)} : {}),
      ...(q.offset !== undefined ? {offset: Number(q.offset)} : {}),
    }, requestContext(req, principal)))
  }

  @Get("/logs")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Input({query: LogsQueryBody})
  @Output(LogsView)
  logs(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => webhooks().logs.query({
      ...(q.deliveryId ? {deliveryId: q.deliveryId} : {}),
      ...(q.endpointId ? {endpointId: q.endpointId} : {}),
      ...(q.eventId ? {eventId: q.eventId} : {}),
      ...(q.status ? {status: q.status} : {}),
      ...(q.from ? {from: q.from} : {}),
      ...(q.to ? {to: q.to} : {}),
      ...(q.limit !== undefined ? {limit: Number(q.limit)} : {}),
      ...(q.offset !== undefined ? {offset: Number(q.offset)} : {}),
    } as any, requestContext(req, principal)))
  }

  @Get("/logs/stats")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Input({query: ListQuery})
  @Output(View)
  logsStats(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    const q = req?.query ?? {}
    return run(() => webhooks().logs.stats({
      ...(q.endpointId ? {endpointId: q.endpointId} : {}),
      ...(q.from ? {from: q.from} : {}),
      ...(q.to ? {to: q.to} : {}),
    }, requestContext(req, principal)))
  }

  @Get("/logs/metrics")
  @Authenticate("jwt")
  @Scopes("webhooks:read")
  @Output(View)
  logsMetrics(@CurrentUser() principal: AuthPrincipal | null, @Req() req: any) {
    principalOrFail(principal)
    return run(() => webhooks().logs.metrics(requestContext(req, principal)))
  }
}

import "reflect-metadata"
import {Arg, GqlContext, GqlCurrentUser, Mutation, Query, Resolver} from "raiton/graphql"
import {Authenticate} from "raiton/auth"
import {t} from "raiton/contracts"
import type {AuthPrincipal} from "raiton/types"
import {Hookable} from "raiton/framework"
import {WebhooksRuntime} from "../kernel.ts"
import {requestContext} from "../controllers/webhooks.controller.ts"

function webhooks() {
  return WebhooksRuntime.require()
}

function principalId(principal: AuthPrincipal | null): string {
  if (!principal) {
    throw Object.assign(new Error("UNAUTHENTICATED"), {code: "WEBHOOKS_PERMISSION_DENIED", status: 401})
  }
  return principal.id
}

/**
 * Optional GraphQL surface. Every field delegates to the same service and
 * guards as REST, without duplicating business rules. Secrets are always
 * returned masked; raw signing secrets are only returned once at creation.
 */
@Hookable()
@Resolver("WebhooksQuery")
@Authenticate("jwt")
export class WebhooksGraphQLResolver {
  @Query("webhookEndpoint", {result: t.any()})
  endpoint(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.string()) endpointId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().endpoints.get(endpointId, requestContext(context, principal))
  }

  @Query("webhookEndpoints", {result: t.array(t.any())})
  endpoints(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("status", t.optional(t.string())) status: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().endpoints.list({...(status ? {status: status as any} : {})}, requestContext(context, principal))
  }

  @Query("webhookSubscriptions", {result: t.array(t.any())})
  subscriptions(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.optional(t.string())) endpointId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().subscriptions.list({...(endpointId ? {endpointId} : {})}, requestContext(context, principal))
  }

  @Query("webhookDeliveries", {result: t.any()})
  deliveries(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.optional(t.string())) endpointId: string | undefined,
    @Arg("status", t.optional(t.string())) status: string | undefined,
    @Arg("limit", t.optional(t.number())) limit: number | undefined,
    @Arg("offset", t.optional(t.number())) offset: number | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().delivery.list({
      ...(endpointId ? {endpointId} : {}),
      ...(status ? {status: status as any} : {}),
      ...(limit !== undefined ? {limit} : {}),
      ...(offset !== undefined ? {offset} : {}),
    } as any, requestContext(context, principal))
  }

  @Query("webhookDelivery", {result: t.any()})
  delivery(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("deliveryId", t.string()) deliveryId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().delivery.get(deliveryId, requestContext(context, principal))
  }

  @Query("webhookLogs", {result: t.any()})
  logs(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("deliveryId", t.optional(t.string())) deliveryId: string | undefined,
    @Arg("endpointId", t.optional(t.string())) endpointId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().logs.query({
      ...(deliveryId ? {deliveryId} : {}),
      ...(endpointId ? {endpointId} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("createWebhookEndpoint", {result: t.any()})
  createEndpoint(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("url", t.string()) url: string,
    @Arg("ownerId", t.optional(t.string())) ownerId: string | undefined,
    @Arg("description", t.optional(t.string())) description: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().endpoints.create({
      url,
      ...(ownerId ? {ownerId} : {}),
      ...(description ? {description} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("verifyWebhookEndpoint", {result: t.any()})
  verifyEndpoint(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.string()) endpointId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().endpoints.verify(endpointId, requestContext(context, principal))
  }

  @Mutation("disableWebhookEndpoint", {result: t.any()})
  disableEndpoint(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.string()) endpointId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().endpoints.disable(endpointId, requestContext(context, principal))
  }

  @Mutation("createWebhookSubscription", {result: t.any()})
  createSubscription(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.string()) endpointId: string,
    @Arg("eventType", t.string()) eventType: string,
    @Arg("filter", t.optional(t.any())) filter: Record<string, unknown> | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().subscriptions.create({
      endpointId,
      eventType,
      ...(filter ? {filter} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("createWebhookSecret", {result: t.any()})
  createSecret(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.string()) endpointId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().signing.createSecret(endpointId, requestContext(context, principal))
  }

  @Mutation("rotateWebhookSecret", {result: t.any()})
  rotateSecret(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("endpointId", t.string()) endpointId: string,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().signing.rotateSecret(endpointId, requestContext(context, principal))
  }

  @Mutation("ingestWebhookEvent", {result: t.any()})
  ingestEvent(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("type", t.string()) type: string,
    @Arg("payload", t.optional(t.any())) payload: unknown,
    @Arg("eventId", t.optional(t.string())) eventId: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    return webhooks().delivery.ingestEvent({
      type,
      payload,
      ...(eventId ? {eventId} : {}),
    }, requestContext(context, principal))
  }

  @Mutation("replayWebhook", {result: t.any()})
  replay(
    @GqlCurrentUser() principal: AuthPrincipal | null,
    @Arg("deliveryId", t.optional(t.string())) deliveryId: string | undefined,
    @Arg("from", t.optional(t.string())) from: string | undefined,
    @Arg("to", t.optional(t.string())) to: string | undefined,
    @Arg("confirm", t.optional(t.boolean())) confirm: boolean | undefined,
    @Arg("guard", t.optional(t.string())) guard: string | undefined,
    @GqlContext() context: any,
  ) {
    principalId(principal)
    if (deliveryId) {
      return webhooks().replay.replay({
        scope: "delivery",
        deliveryId,
        ...(confirm !== undefined ? {confirm} : {}),
        ...(guard ? {guard} : {}),
      }, requestContext(context, principal))
    }
    return webhooks().replay.replay({
      scope: "range",
      ...(from ? {from} : {}),
      ...(to ? {to} : {}),
      ...(confirm !== undefined ? {confirm} : {}),
      ...(guard ? {guard} : {}),
    } as any, requestContext(context, principal))
  }
}

import "reflect-metadata"
import {describe, expect, it} from "bun:test"
import {validateContract} from "raiton/contracts"
import {CommandBus, QueryBus} from "raiton/core"
import * as C from "../source/cqrs/contracts.ts"
import {
  CreateEndpointHandler,
  IngestEventHandler,
  LogsQueryHandler,
  ReplayHandler,
} from "../source/cqrs/handlers.ts"
import {
  EndpointCreateBody,
  EndpointUpdateBody,
  EventBody,
  ListQuery,
  LogsQueryBody,
  ReplayBody,
  SubscriptionCreateBody,
  WEBHOOKS_HTTP_CONTRACTS,
} from "../source/http/contracts.ts"
import {WebhooksController, run} from "../source/controllers/webhooks.controller.ts"
import {WebhooksMcpServer, WEBHOOKS_MCP_TOOLS} from "../source/mcp/server.ts"
import {WEBHOOKS_AGENT_TOOLS} from "../source/agents/tools.ts"
import {WebhooksGraphQLResolver} from "../source/graphql/resolvers.ts"
import {WEBHOOKS_STUDIO_RESOURCES} from "../source/studio/resources.ts"
import {planWebhooksJobs, WEBHOOKS_JOBS} from "../source/jobs.ts"
import {resolveWebhooksConfig} from "../source/config.ts"
import {ALL_CAPABILITIES, context, createEndpointFixture, setupKernel} from "./helpers.ts"

describe("schema-first contracts", () => {
  it("validates CQRS command and query payloads", () => {
    expect(C.CreateEndpointCommand.validate({url: "https://example.com/h"}).success).toBe(true)
    expect(C.CreateEndpointCommand.validate({}).success).toBe(false)
    expect(C.UpdateEndpointCommand.validate({endpointId: "e1", status: "active"}).success).toBe(true)
    expect(C.DisableEndpointCommand.validate({endpointId: "e1"}).success).toBe(true)
    expect(C.VerifyEndpointCommand.validate({endpointId: "e1"}).success).toBe(true)
    expect(C.ListEndpointsQuery.validate({}).success).toBe(true)
    expect(C.GetEndpointQuery.validate({endpointId: "e1"}).success).toBe(true)
    expect(C.CreateSubscriptionCommand.validate({endpointId: "e1", eventType: "order.created"}).success).toBe(true)
    expect(C.DeleteSubscriptionCommand.validate({subscriptionId: "s1"}).success).toBe(true)
    expect(C.ListSubscriptionsQuery.validate({}).success).toBe(true)
    expect(C.CreateSecretCommand.validate({endpointId: "e1"}).success).toBe(true)
    expect(C.RotateSecretCommand.validate({endpointId: "e1"}).success).toBe(true)
    expect(C.RevokeSecretCommand.validate({secretId: "sec1"}).success).toBe(true)
    expect(C.IngestEventCommand.validate({type: "order.created", payload: {id: 1}}).success).toBe(true)
    expect(C.DeliverEventCommand.validate({type: "order.created"}).success).toBe(true)
    expect(C.ProcessDueDeliveriesCommand.validate({}).success).toBe(true)
    expect(C.ListDeliveriesQuery.validate({limit: 10}).success).toBe(true)
    expect(C.GetDeliveryQuery.validate({deliveryId: "d1"}).success).toBe(true)
    expect(C.ReplayCommand.validate({deliveryId: "d1", confirm: true}).success).toBe(true)
    expect(C.ListReplaysQuery.validate({}).success).toBe(true)
    expect(C.LogsQuery.validate({endpointId: "e1"}).success).toBe(true)
    expect(C.WebhooksHealthQuery.validate({}).success).toBe(true)
  })

  it("validates REST bodies and outputs from the same schema-first contracts", async () => {
    expect((await validateContract(EndpointCreateBody, {url: "https://example.com/h"})).success).toBe(true)
    expect((await validateContract(EndpointCreateBody, {})).success).toBe(false)
    expect((await validateContract(EndpointUpdateBody, {description: "x"})).success).toBe(true)
    expect((await validateContract(SubscriptionCreateBody, {endpointId: "e1", eventType: "a"})).success).toBe(true)
    expect((await validateContract(SubscriptionCreateBody, {})).success).toBe(false)
    expect((await validateContract(EventBody, {type: "order.created", payload: {id: 1}})).success).toBe(true)
    expect((await validateContract(ReplayBody, {deliveryId: "d1", confirm: true})).success).toBe(true)
    expect((await validateContract(ListQuery, {limit: 20})).success).toBe(true)
    expect((await validateContract(LogsQueryBody, {deliveryId: "d1"})).success).toBe(true)
    expect(WEBHOOKS_HTTP_CONTRACTS.every(contract =>
      typeof contract.id === "string"
      && typeof contract.path === "string"
      && contract.path.startsWith("/webhooks")
      && ["GET", "POST", "PATCH", "DELETE"].includes(contract.method)
      && contract.output !== undefined,
    )).toBe(true)
    expect(WEBHOOKS_HTTP_CONTRACTS.some(contract => contract.id === "health" && contract.scope === null)).toBe(true)
    expect(WEBHOOKS_HTTP_CONTRACTS.some(contract => contract.id === "replay" && contract.scope === "webhooks:replay")).toBe(true)
  })

  it("registers one decorated handler per action and executes through the CQRS buses", async () => {
    for (const handler of [
      CreateEndpointHandler, IngestEventHandler, LogsQueryHandler, ReplayHandler,
    ]) {
      expect(typeof new handler().handle).toBe("function")
    }
    const {kernel} = setupKernel()
    const endpoint: any = await CommandBus.current.execute(C.CreateEndpointCommand, {
      url: "https://bus.example.com/hook",
      actorId: "bus-user",
    })
    expect(endpoint.id).toBeTruthy()
    const verified: any = await CommandBus.current.execute(C.VerifyEndpointCommand, {
      endpointId: endpoint.id,
      actorId: "bus-user",
    })
    expect(verified.status).toBe("active")
    const listed: any = await QueryBus.current.execute(C.ListEndpointsQuery, {})
    expect(listed.total).toBe(1)
    const health: any = await QueryBus.current.execute(C.WebhooksHealthQuery, {})
    expect(health.status).toBe("healthy")
    expect(kernel.config.capabilities).toContain("endpoints")
  })
})

describe("REST controller", () => {
  it("exposes a public health check and guarded routes with the expected methods", async () => {
    const {kernel} = setupKernel()
    const controller = new WebhooksController()
    const health = await controller.health() as any
    expect(health.status).toBe("healthy")
    for (const method of [
      "health", "createEndpoint", "listEndpoints", "getEndpoint", "updateEndpoint", "verifyEndpoint",
      "disableEndpoint", "createSubscription", "listSubscriptions", "deleteSubscription", "createSecret",
      "listSecrets", "rotateSecret", "revokeSecret", "ingestEvent", "deliverEvent", "processDue",
      "listDeliveries", "getDelivery", "deliveryAttempts", "replay", "listReplays", "logs", "logsStats", "logsMetrics",
    ]) {
      expect(typeof (WebhooksController.prototype as any)[method]).toBe("function")
    }
    const principal = {id: "user-1"} as any
    const req = {headers: {"x-tenant-id": "t1"}, state: {requestId: "req-1"}}
    const endpoint = await controller.createEndpoint(principal, {url: "https://ctrl.example.com/hook"}, req) as any
    expect(endpoint.ownerId).toBe("user-1")
    const verified = await controller.verifyEndpoint(principal, endpoint.id, req) as any
    expect(verified.status).toBe("active")
    const list = await controller.listEndpoints(principal, {query: {limit: 10}} as any) as any
    expect(list.total).toBe(1)
    const sub = await controller.createSubscription(principal, {endpointId: endpoint.id, eventType: "order.created"}, req) as any
    expect(sub.endpointId).toBe(endpoint.id)
    expect((await controller.listSubscriptions(principal, {query: {endpointId: endpoint.id}} as any) as any[]).length).toBe(1)
    const secret = await controller.createSecret(principal, endpoint.id, req) as any
    expect(secret.secret).toBeTruthy()
    expect(JSON.stringify(await controller.listSecrets(principal, endpoint.id, req))).not.toContain(secret.secret)
    const ingested = await controller.ingestEvent(principal, {eventId: "evt-ctrl", type: "order.created", payload: {}}, req) as any
    expect(ingested.deliveries).toHaveLength(1)
    const deliveryId = ingested.deliveries[0].id
    const deliveries = await controller.listDeliveries(principal, {query: {endpointId: endpoint.id}} as any) as any
    expect(deliveries.total).toBe(1)
    const fetched = await controller.getDelivery(principal, deliveryId, req) as any
    expect(fetched.id).toBe(deliveryId)
    const attempts = await controller.deliveryAttempts(principal, deliveryId, req) as any
    expect(attempts.items).toEqual([])
    const logs = await controller.logs(principal, {query: {deliveryId}} as any) as any
    expect(logs.total).toBe(0)
    const stats = await controller.logsStats(principal, {query: {}} as any) as any
    expect(stats.endpoints).toEqual([])
    expect(await controller.logsMetrics(principal, req)).toEqual({enabled: false, endpoints: []})

    const missing = await controller.getEndpoint(principal, "missing", req) as any
    expect(missing.error).toBe(true)
    expect(missing.code).toBe("WEBHOOKS_ENDPOINT_NOT_FOUND")
    expect((await run(() => Promise.reject(Object.assign(new Error("x"), {name: "WebhooksError", code: "WEBHOOKS_SSRF_BLOCKED", status: 403, details: {}, docsUrl: "d"}))))).toMatchObject({
      error: true,
      code: "WEBHOOKS_SSRF_BLOCKED",
      status: 403,
    })
    let unauthorized: any
    try {
      await controller.listEndpoints(null, {})
    } catch (error) {
      unauthorized = error
    }
    expect(unauthorized?.code).toBe("WEBHOOKS_PERMISSION_DENIED")
    expect(unauthorized?.status).toBe(401)
    expect(kernel).toBeTruthy()
  })
})

describe("GraphQL, MCP, agents and Studio surfaces", () => {
  it("delegates GraphQL resolver fields to the same kernel services", async () => {
    const {kernel} = setupKernel()
    const resolver = new WebhooksGraphQLResolver()
    const principal = {id: "gql-user"} as any
    const gql = {req: {headers: {"x-tenant-id": "t1"}}}
    const endpoint = await resolver.createEndpoint(principal, "https://gql.example.com/hook", "gql-owner", undefined, gql) as any
    expect(endpoint.ownerId).toBe("gql-owner")
    const verified = await resolver.verifyEndpoint(principal, endpoint.id, gql) as any
    expect(verified.status).toBe("active")
    const endpoints = await resolver.endpoints(principal, undefined, gql) as any[]
    expect(endpoints.some(item => item.id === endpoint.id)).toBe(true)
    const subscription = await resolver.createSubscription(principal, endpoint.id, "order.created", undefined, gql) as any
    expect(subscription.status).toBe("active")
    expect((await resolver.subscriptions(principal, endpoint.id, gql) as any[]).length).toBe(1)
    const secret = await resolver.createSecret(principal, endpoint.id, gql) as any
    expect(secret.secret).toBeTruthy()
    const rotated = await resolver.rotateSecret(principal, endpoint.id, gql) as any
    expect(rotated.version).toBe(2)
    const ingested = await resolver.ingestEvent(principal, "order.created", {ok: true}, "evt-gql", gql) as any
    const deliveryId = ingested.deliveries[0].id
    const delivery = await resolver.delivery(principal, deliveryId, gql) as any
    expect(delivery.status).toBe("pending")
    const deliveries = await resolver.deliveries(principal, endpoint.id, undefined, 10, 0, gql) as any
    expect(deliveries.total).toBe(1)
    const logs = await resolver.logs(principal, deliveryId, undefined, gql) as any
    expect(logs.total).toBe(0)
    const guard = await resolver.replay(principal, deliveryId, undefined, undefined, undefined, undefined, gql).catch((error: any) => error)
    expect(guard.code).toBe("WEBHOOKS_REPLAY_GUARD_REQUIRED")
    await resolver.disableEndpoint(principal, endpoint.id, gql)
    let unauthenticated: any
    try {
      await resolver.endpoints(null, undefined, gql)
    } catch (error) {
      unauthenticated = error
    }
    expect(unauthenticated?.code).toBe("WEBHOOKS_PERMISSION_DENIED")
    expect(kernel).toBeTruthy()
  })

  it("declares MCP tools with scopes and delegates to the kernel", async () => {
    expect(WEBHOOKS_MCP_TOOLS.map(tool => ({name: tool.name, scope: tool.scope}))).toEqual([
      {name: "webhooks.endpoint", scope: "webhooks:endpoint"},
      {name: "webhooks.replay", scope: "webhooks:replay"},
      {name: "webhooks.deliveries", scope: "webhooks:read"},
    ])
    const {kernel} = setupKernel()
    const server = new WebhooksMcpServer()
    const endpoint = await server.endpoint("create", undefined, "https://mcp.example.com/hook", undefined, "MCP endpoint", "agent-1", undefined, "corr-mcp") as any
    expect(endpoint.ownerId).toBe("agent-1")
    const verified = await server.endpoint("verify", endpoint.id, undefined, undefined, undefined, "agent-1") as any
    expect(verified.status).toBe("active")
    const listed = await server.endpoint("list", undefined, undefined, undefined, undefined, "agent-1") as any[]
    expect(listed.length).toBe(1)
    await kernel.subscriptions.create({endpointId: endpoint.id, eventType: "order.created"}, context({actorId: "agent-1"}))
    await kernel.signing.createSecret(endpoint.id, context({actorId: "agent-1"}))
    await kernel.delivery.ingestEvent({id: "evt-mcp", type: "order.created", payload: {}}, context({actorId: "agent-1"}))
    const deliveries = await server.deliveries(undefined, endpoint.id, undefined, undefined, undefined, 10, 0, "agent-1", undefined, "corr-mcp") as any
    expect(deliveries.total).toBe(1)
    const page = await kernel.delivery.list({}, context({actorId: "agent-1"}))
    const firstDeliveryId = page.items[0].id
    const inspected = await server.deliveries(firstDeliveryId, undefined, undefined, undefined, undefined, undefined, undefined, "agent-1") as any
    expect(inspected.delivery.id).toBe(firstDeliveryId)
    const guard = await server.replay(firstDeliveryId, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, false, "agent-1").catch((error: any) => error)
    expect(guard.code).toBe("WEBHOOKS_REPLAY_GUARD_REQUIRED")
    const replayList = await server.replay(undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, true, "agent-1") as any
    expect(replayList.total).toBe(0)
    await server.endpoint("disable", endpoint.id, undefined, undefined, undefined, "agent-1", undefined, undefined)
    expect((await kernel.endpoints.get(endpoint.id, context({actorId: "agent-1"}))).status).toBe("disabled")
  })

  it("exposes scoped agent tools delegating to the kernel", async () => {
    expect(WEBHOOKS_AGENT_TOOLS.map(tool => ({name: tool.name, scopes: tool.scopes}))).toEqual([
      {name: "webhooks.endpoint", scopes: ["webhooks:endpoint"]},
      {name: "webhooks.replay", scopes: ["webhooks:replay"]},
      {name: "webhooks.deliveries", scopes: ["webhooks:read"]},
    ])
    const {kernel} = setupKernel()
    const toolCtx = {runId: "run-1"}
    const endpoint: any = await WEBHOOKS_AGENT_TOOLS[0].execute({
      action: "create",
      url: "https://agent.example.com/hook",
      actorId: "agent-1",
    }, toolCtx)
    expect(endpoint.ownerId).toBe("agent-1")
    const listed: any[] = await WEBHOOKS_AGENT_TOOLS[0].execute({action: "list"}, toolCtx) as any[]
    expect(listed.length).toBe(1)
    const deliveries: any = await WEBHOOKS_AGENT_TOOLS[2].execute({endpointId: endpoint.id}, toolCtx)
    expect(deliveries.total).toBe(0)
    let guard: any
    try {
      await WEBHOOKS_AGENT_TOOLS[1].execute({deliveryId: "missing", confirm: true}, toolCtx)
    } catch (error) {
      guard = error
    }
    expect(guard.code).toBe("WEBHOOKS_DELIVERY_NOT_FOUND")
    expect(kernel).toBeTruthy()
  })

  it("generates Studio resources from the same contracts", () => {
    expect(WEBHOOKS_STUDIO_RESOURCES.map(resource => resource.id)).toEqual([
      "webhooks-endpoints", "webhooks-subscriptions", "webhooks-secrets",
      "webhooks-deliveries", "webhooks-replay", "webhooks-logs", "webhooks-health",
    ])
    for (const resource of WEBHOOKS_STUDIO_RESOURCES) {
      expect(resource.capability).toBeTruthy()
      expect(Boolean((resource as any).list || (resource as any).detail || (resource as any).actions?.length > 0)).toBe(true)
    }
    expect(WEBHOOKS_STUDIO_RESOURCES.find(resource => resource.id === "webhooks-secrets")?.sensitive).toBe(true)
  })
})

describe("job planning", () => {
  it("filters job descriptors by active capability with dedupe/retry/DLQ metadata", () => {
    expect(WEBHOOKS_JOBS.map(job => job.name)).toEqual([
      "webhooks.delivery.retry",
      "webhooks.delivery.dlq-sweep",
      "webhooks.secret.rotation-reminder",
      "webhooks.logs.retention",
    ])
    for (const job of WEBHOOKS_JOBS) {
      expect(job.deduplicationKey).toContain("webhooks:")
      expect(job.retry.attempts).toBeGreaterThan(0)
      expect(typeof job.dlq).toBe("boolean")
      expect(job.queue).toBeTruthy()
    }
    const all = planWebhooksJobs(resolveWebhooksConfig({capabilities: [...ALL_CAPABILITIES]}))
    expect(all.jobs).toHaveLength(4)
    expect(all.queues).toEqual(["webhooks-delivery", "webhooks-maintenance"])
    expect(all.outbox).toBe(true)
    expect(all.retentionDays).toBe(30)

    const partial = planWebhooksJobs(resolveWebhooksConfig({
      capabilities: ["foundation", "endpoints", "subscriptions", "signing", "delivery"],
    }))
    expect(partial.jobs.map(job => job.name)).toEqual([
      "webhooks.delivery.retry",
      "webhooks.delivery.dlq-sweep",
      "webhooks.secret.rotation-reminder",
    ])
    expect(partial.outbox).toBe(true)

    const none = planWebhooksJobs(resolveWebhooksConfig({capabilities: ["foundation", "endpoints"]}))
    expect(none.jobs).toEqual([])
    expect(none.queues).toEqual([])
    expect(none.outbox).toBe(false)
  })

  it("still supports fixture helpers through surfaces", async () => {
    const {kernel} = setupKernel()
    const fixture = await createEndpointFixture(kernel, {eventType: "order.created"})
    expect(fixture.secret).toMatch(/^whsec_/)
  })
})

import "reflect-metadata"
import {MemoryWebhooksAdapter} from "../source/adapters/memory.ts"
import {createWebhooksKernel, WebhooksKernel, WebhooksRuntime} from "../source/kernel.ts"
import type {
  DnsLookupHook,
  WebhooksHooks,
  WebhooksModuleConfigInput,
  WebhooksOperationContext,
  WebhooksTransport,
  WebhooksTransportRequest,
  WebhooksTransportResponse,
} from "../source/types.ts"

process.env.WEBHOOKS_SIGNING_KEY = "test-webhooks-signing-key"
process.env.WEBHOOKS_ENCRYPTION_KEY = "test-webhooks-encryption-key"

export const ALL_CAPABILITIES = [
  "foundation",
  "endpoints",
  "subscriptions",
  "signing",
  "delivery",
  "replay",
  "logs",
] as const

export interface TestClock {
  value: number
  now: () => number
  advance: (seconds: number) => void
}

export function createClock(start = Date.parse("2026-01-01T00:00:00.000Z")): TestClock {
  const clock: TestClock = {
    value: start,
    now: () => clock.value,
    advance: (seconds: number) => {
      clock.value += seconds * 1000
    },
  }
  return clock
}

export function context(overrides: WebhooksOperationContext = {}): WebhooksOperationContext {
  return {
    actorId: "actor-1",
    tenantId: null,
    correlationId: "corr-1",
    ...overrides,
  }
}

export interface FakeTransport {
  requests: WebhooksTransportRequest[]
  calls: number
  transport: WebhooksTransport
  respond: (handler: (request: WebhooksTransportRequest, index: number) => Promise<WebhooksTransportResponse>) => void
  setResponse: (response: WebhooksTransportResponse) => void
}

export function createFakeTransport(
  initial: WebhooksTransportResponse | ((request: WebhooksTransportRequest, index: number) => Promise<WebhooksTransportResponse>) = {status: 200, body: "ok"},
  clock?: TestClock,
  advanceSeconds = 0,
): FakeTransport {
  const requests: WebhooksTransportRequest[] = []
  let handler: (request: WebhooksTransportRequest, index: number) => Promise<WebhooksTransportResponse>
  if (typeof initial === "function") {
    handler = initial
  } else {
    handler = async () => initial
  }
  const state: FakeTransport = {
    requests,
    calls: 0,
    async transport(request) {
      state.calls += 1
      requests.push(request)
      if (clock && advanceSeconds) clock.advance(advanceSeconds)
      return handler(request, state.calls - 1)
    },
    respond(next) {
      handler = next
    },
    setResponse(response) {
      handler = async () => response
    },
  }
  return state
}

export function setupKernel(options: {
  config?: WebhooksModuleConfigInput
  adapter?: MemoryWebhooksAdapter
  clock?: TestClock
  transport?: WebhooksTransport
  dnsLookup?: DnsLookupHook
  hooks?: WebhooksHooks
  validateSecrets?: boolean
} = {}): {kernel: WebhooksKernel; adapter: MemoryWebhooksAdapter; clock: TestClock} {
  WebhooksRuntime.reset()
  const adapter = options.adapter ?? new MemoryWebhooksAdapter()
  const clock = options.clock ?? createClock()
  const kernel = createWebhooksKernel({
    capabilities: [...ALL_CAPABILITIES],
    delivery: {backoffMs: 100, maxAttempts: 3, timeoutMs: 1000},
    signing: {overlapSeconds: 60},
    ...options.config,
  }, {
    adapter,
    now: clock.now,
    validateSecrets: options.validateSecrets ?? false,
    transport: options.transport,
    dnsLookup: options.dnsLookup,
    hooks: options.hooks,
  })
  WebhooksRuntime.use(kernel)
  return {kernel, adapter, clock}
}

export interface EndpointFixture {
  endpointId: string
  subscriptionId: string
  secret: string
  secretId: string
}

export async function createEndpointFixture(
  kernel: WebhooksKernel,
  options: {
    url?: string
    eventType?: string
    filter?: Record<string, unknown>
    ctx?: WebhooksOperationContext
    createSecret?: boolean
  } = {},
): Promise<EndpointFixture> {
  const ctx = options.ctx ?? context()
  const endpoint = await kernel.endpoints.create({
    url: options.url ?? "https://partner.example.com/hooks",
  }, ctx)
  await kernel.endpoints.verify(endpoint.id, ctx)
  const subscription = await kernel.subscriptions.create({
    endpointId: endpoint.id,
    eventType: options.eventType ?? "order.created",
    ...(options.filter ? {filter: options.filter} : {}),
  }, ctx)
  let secret = ""
  let secretId = ""
  if (options.createSecret !== false) {
    const created = await kernel.signing.createSecret(endpoint.id, ctx)
    secret = created.secret!
    secretId = created.id
  }
  return {endpointId: endpoint.id, subscriptionId: subscription.id, secret, secretId}
}

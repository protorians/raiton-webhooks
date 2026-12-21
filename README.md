# @raiton/webhooks — Outbound webhooks

**English** | [Français](./README.fr.md)

> Endpoints, subscriptions, HMAC signing, retries/DLQ, replay and logs.

**Family**: Application Services & DX  
**Target framework**: Raiton `6.22.0-beta.48`

## Role

`@raiton/webhooks` provides outbound webhooks for the Raiton framework: endpoint
management with an anti-SSRF policy, event subscriptions with filters and
contract/schema versions, HMAC-SHA256 signing with versioned secrets and
rotation overlap, HTTP delivery with timeout/retries/backoff/idempotency/DLQ,
targeted and range replay with guard/quota/audit, attempt logs, aggregated
statistics and per-endpoint metrics.

It consumes host business events through `ingestEvent()` or the optional event
bus hook and never creates a second event bus. The kernel is ORM-agnostic:
persistence always goes through an explicit `WebhooksAdapter` contract.

## Capabilities

| Capability | Code | Description | Requires | Surfaces |
|---|---|---|---|---|
| `foundation` | `001` | Kernel, configuration, adapter contract, plugin, diagnostics, CLI. | — | REST, CLI |
| `endpoints` | `002` | Client endpoints, URLs, status, verification, owner, security policy. | — | REST, MCP, CLI |
| `subscriptions` | `003` | Subscriptions by event type(s), filter, contract/schema version. | endpoints | REST |
| `signing` | `004` | HMAC-SHA256 signing, versioned secrets, rotation overlap, revocation. | endpoints | REST |
| `delivery` | `005` | Delivery, timeout, retries, backoff, DLQ, idempotency. | subscriptions | REST, MCP, CLI |
| `replay` | `006` | Targeted or range replay with guard, quota and audit. | delivery | REST, MCP, CLI |
| `logs` | `007` | Attempt log, responses, latencies, errors, stats and metrics. | delivery | REST, MCP, CLI |

Each capability is independently toggleable and dependency-checked at startup
(missing dependencies fail closed with `WEBHOOKS_CAPABILITY_DEPENDENCY`).
Disabled capabilities refuse operations with `WEBHOOKS_CAPABILITY_DISABLED`
and write no records. Capability definitions (`CAPABILITY_DEFINITIONS`)
declare routes, commands, MCP tools and events; canonical names, 3-digit codes
(`002`) and aliases are normalized.

## Quick start

```ts
import {
  createWebhooksKernel,
  MemoryWebhooksAdapter,
} from "@raiton/webhooks"

const sent: Array<{headers: Record<string, string>; body: string}> = []
const kernel = createWebhooksKernel({
  capabilities: ["foundation", "endpoints", "subscriptions", "signing", "delivery", "replay", "logs"],
}, {
  adapter: new MemoryWebhooksAdapter(),
  validateSecrets: false, // set WEBHOOKS_SIGNING_KEY / WEBHOOKS_ENCRYPTION_KEY in production
  transport: async ({headers, body}) => {
    sent.push({headers, body})
    return {status: 200, body: "ok"}
  },
})

const ctx = {actorId: "user-1", correlationId: "req-1"}
const endpoint = await kernel.endpoints.create({url: "https://partner.example.com/hooks"}, ctx)
await kernel.endpoints.verify(endpoint.id, ctx)
await kernel.subscriptions.create({endpointId: endpoint.id, eventType: "order.created"}, ctx)
const {secret} = await kernel.signing.createSecret(endpoint.id, ctx)

const result = await kernel.delivery.deliverEvent({
  id: "evt-1",
  type: "order.created",
  payload: {orderId: "o-1"},
}, ctx)

console.log(result.deliveries[0].status) // "succeeded"
console.log(sent[0].headers["X-Raiton-Signature"]) // t=...,v1=...
console.log(await kernel.logs.query({deliveryId: result.deliveries[0].id}, ctx))
```

The signing secret returned once at creation is the only time raw material is
exposed; `getSecret`, `listSecrets`, audit entries, events and logs only return
masked values. Stored secrets are encrypted at rest with AES-256-GCM and the
optional `@raiton/vault` encrypt hook is invoked when present.

In a Raiton application, mount the Bolt through the Artifact Bridge
(`package.json#raiton.artifacts` points to `source/artifacts.ts`); do not
register routes, jobs or MCP tools manually. Configure it under
`raiton.config.*` (`webhooks`) and/or `raiton-webhooks.config.json`:

```json
{
  "capabilities": ["foundation", "endpoints", "subscriptions", "signing", "delivery", "replay", "logs"],
  "multiTenant": false,
  "delivery": {
    "timeoutMs": 10000,
    "maxAttempts": 5,
    "backoffMs": 1000,
    "backoffMultiplier": 2,
    "maxBackoffMs": 60000,
    "batchSize": 50
  },
  "signing": {"overlapSeconds": 3600, "timestampToleranceSeconds": 300},
  "replay": {"requireConfirmation": true, "maxDeliveriesPerRequest": 100, "maxRangeDays": 30},
  "ssrf": {"allowHttp": false, "allowlist": [], "denylist": []},
  "quotas": {"maxEndpoints": 1000, "maxSubscriptionsPerEndpoint": 100, "maxDeliveriesPerDay": 100000, "maxReplayPerDay": 1000},
  "persistence": {"orm": "drizzle", "dialect": "postgres", "directory": "source/database", "tablePrefix": "webhooks_", "strategy": "row", "manifest": "raiton-webhooks.persistence.json"}
}
```

Required secrets when the module is enabled (fail-closed):
`WEBHOOKS_SIGNING_KEY` and `WEBHOOKS_ENCRYPTION_KEY`.

## Signing and headers

Deliveries are signed with HMAC-SHA256 over
`<timestamp>.<idempotencyKey>.<body>`:

| Header | Value |
|---|---|
| `X-Raiton-Signature` | `t=<unix-seconds>,v1=<hex>[,v1=<previous-hex>]` |
| `X-Raiton-Timestamp` | `<unix-seconds>` |
| `X-Raiton-Id` | Stable idempotency key (same across replays) |
| `X-Raiton-Event` | Event type |
| `X-Raiton-Delivery` | Delivery identifier |

`verifyWebhookSignature({secrets, header, deliveryId, body, now})` performs a
timing-safe comparison and enforces `timestampToleranceSeconds` (default 300).
During the rotation overlap window (`signing.overlapSeconds`, default 3600) the
header includes both the new and previous signatures, and the previous secret
remains accepted by the verifier until `overlapUntil`.

## Security and isolation

- Anti-SSRF validation runs on endpoint create/update/verify and is re-checked
  on every delivery. It blocks non-http(s) schemes, credentials in URLs,
  `localhost`, loopback (`127.0.0.1`, `::1`), private (`10/8`, `172.16/12`,
  `192.168/16`, `fc00::/7`), link-local/metadata (`169.254.169.254`, `fe80::/10`)
  and `.local`/`.internal`/metadata hostnames. Configurable `ssrf.allowlist`,
  `ssrf.denylist` and an injected `dnsLookup` hook mitigate DNS rebinding.
- Multi-tenant mode resolves the tenant server-side; foreign and absent
  resources return the same not-found refusal, event tenant mismatches are
  refused and cross-tenant deliveries are never created.
- Replay requires confirmation (`confirm: true` or `guard: "confirm"`), is
  quota-limited, audited, and refuses disabled or unavailable endpoints.
- Delivery responses are truncated and redacted; events and audits are
  sanitized for secrets and personal data.

## Surfaces

- **CQRS**: one command/query contract per action in `source/cqrs/contracts.ts`
  and one decorated handler per contract in `source/cqrs/handlers.ts`.
- **REST**: `/webhooks/*` guarded by `@Authenticate("jwt")` and `@Scopes`
  (`webhooks:endpoint`, `webhooks:write`, `webhooks:read`, `webhooks:replay`)
  plus public `/webhooks/health`.
- **GraphQL**: optional `WebhooksGraphQLResolver` delegating to the same
  services and guards.
- **MCP**: server `webhooks` exposing `webhooks.endpoint`
  (`webhooks:endpoint`), `webhooks.replay` (`webhooks:replay`) and
  `webhooks.deliveries` (`webhooks:read`), plus `WEBHOOKS_AGENT_TOOLS`.
- **CLI**: `raiton webhooks init`, `endpoint`, `replay`, `doctor`,
  `capabilities`, `generate` via `RaitonCommand`/`defineCli` and the standalone
  `raiton-webhooks` binary. Readable and `--json` output, exit codes
  `0` (success), `1` (usage/refusal/diagnostic) and `2` (prerequisite/conflict),
  `--dry-run`, `--force` and confirmation for destructive/replay operations.
- **Studio**: `WEBHOOKS_STUDIO_RESOURCES` generated from the same CQRS
  contracts.

## Delivered implementation

| Area | Files |
|---|---|
| Domain types & capabilities | `source/types.ts` |
| Configuration, validation, capability resolution | `source/config.ts` |
| Stable error catalogue | `source/errors.ts`, `docs/errors.md`, `docs/errors.fr.md` |
| Adapter contract, memory adapter, fail-closed validation | `source/adapters/memory.ts` |
| Kernel, runtime, audit/events/hooks, event bus helper | `source/kernel.ts` |
| Endpoints & anti-SSRF | `source/services/endpoints.ts` |
| Subscriptions & filter matching | `source/services/subscriptions.ts` |
| HMAC signing, secrets, rotation, verification | `source/services/signing.ts` |
| Delivery, retries, backoff, DLQ, 410 handling | `source/services/delivery.ts` |
| Replay targeted/range with guard/audit | `source/services/replay.ts` |
| Logs, stats and metrics | `source/services/logs.ts` |
| Typed lifecycle events (`defineEvent`) | `source/events.ts` |
| Raiton plugin, health & diagnostics | `source/plugin.ts` |
| Artifact Bridge barrel | `source/artifacts.ts` |
| CQRS contracts/handlers | `source/cqrs/` |
| REST, GraphQL, MCP, agents, Studio | `source/controllers/`, `source/graphql/`, `source/mcp/`, `source/agents/`, `source/studio/` |
| Queue processors, scheduler, job plan | `source/jobs.ts` |
| Schema-first HTTP contracts | `source/http/contracts.ts` |
| ORM-agnostic model, SQL and generator | `source/persistence/` |
| CLI service, commands, binary | `source/cli/`, `source/commands/`, `source/bin/` |
| Decorators (`@WebhookEvent`, `@WebhookSecret`) | `source/decorators.ts` |

### Hooks

Optional `WebhooksHooks` can encrypt signing material and sign payloads via
`@raiton/vault`, forward audit evidence to `@raiton/compliance`, alert
operators through `@raiton/notify`, and expose agent resources through
`@raiton/agents`. Optional peer packages are never imported statically and a
failing hook never breaks delivery or audit consistency.

### Jobs

`planWebhooksJobs(config)` filters job descriptors by active capability:
delivery retries (`webhooks.delivery.retry`), DLQ sweep
(`webhooks.delivery.dlq-sweep`), secret rotation reminder
(`webhooks.secret.rotation-reminder`) and log retention
(`webhooks.logs.retention`), each with deduplication key, retries and DLQ flag.

## Documentation

- [Quick start & overview](./README.md) (this file)
- [Error catalogue](./docs/errors.md) — [français](./docs/errors.fr.md)
- [Agent summary](./llms.txt) and [AGENTS.md](./AGENTS.md)

## Testing

```bash
bun install
bun run typecheck
bun test tests
```

The deterministic suite uses an injected clock, `MemoryWebhooksAdapter` and a
fake transport: no network calls and no real secrets.

## Deployment modes

- **Single process / tests**: `MemoryWebhooksAdapter` with an injectable clock
  and transport.
- **Production**: generated ORM adapter (`raiton webhooks generate --orm ...`)
  bound to your ORM client, host queues `webhooks-delivery` and
  `webhooks-maintenance`, and the maintenance scheduler.
- **Multi-tenant**: `multiTenant: true`; the tenant is always resolved
  server-side and absent, unknown and foreign resources produce the same refusal.

## Principles

- ORM-agnostic core; no concrete database client or optional `@raiton/*` module
  imported statically.
- Fail-closed configuration, secrets and adapter validation.
- No secret in logs, events, audits, lists or snapshots.
- One CQRS handler per action; all surfaces delegate to the same services.
- Bilingual documentation: English default (`README.md`, `docs/*.md`) and
  French (`README.fr.md`, `docs/*.fr.md`).

## License

MIT

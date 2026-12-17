# @raiton/webhooks — Webhooks

**English** | [Français](./README.fr.md)

> Endpoints, subscriptions, HMAC signing, retries/DLQ, replay and logs.

**Family** : Application Services & DX  
**Target framework** : Raiton `6.22.0-beta.48`

## Role

`@raiton/webhooks` provides outbound webhooks: endpoint and subscription management, HMAC signing, delivery with retries and DLQ, replay, delivery log and observability. It consumes Raiton business events and relies on `@raiton/vault` for signing secrets.

## Capabilities

| Capability | Description | Depends on |
|---|---|---|
| `endpoints` | Client endpoints, URLs, status, verification and owner. | — |
| `subscriptions` | Subscriptions by event type, filter and schema version. | endpoints |
| `signing` | HMAC signing, secret rotation and client-side verification. | endpoints |
| `delivery` | Delivery, retries, backoff, timeout, DLQ and idempotency. | subscriptions |
| `replay` | Replay of a delivery or an event range with guardrails. | delivery |
| `logs` | Attempt log, responses, latencies and errors. | delivery |

## Surfaces

- **REST**: routes generated from schema-first contracts.
- **GraphQL**: optional surface delegated to the same handlers and guards.
- **MCP**: `webhooks.endpoint`, `webhooks.replay`, `webhooks.deliveries`.
- **CLI**: `raiton webhooks init`, `raiton webhooks endpoint`, `raiton webhooks replay`, `raiton webhooks doctor`.
- **Studio**: admin resources generated from contracts.

## Dependencies

- **Raiton**: events, queues, outbox, observability.
- **`@raiton/vault`**: signing secrets and rotation.
- **`@raiton/auth`**: owners, tenants and scopes.
- **`@raiton/compliance`**: log retention and evidence.
- **`@raiton/studio`**: inspection and replay.

## "Raiton Bolt 2026" standard

- [x] Toggleable capabilities and validated configuration.
- [x] Adapter contract + in-memory + ORM generation.
- [x] Schema-first contracts → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, events, queues, outbox and idempotency.
- [x] CLI, diagnostics, migrations and Studio resources.
- [x] Vault, compliance and AI hooks.
- [x] FR/EN documentation, tests and contract snapshots.

## Getting started with SpecKit

> The `.specify/` scaffold and `.agents/skills/` skills are shared from `raiton-auth`. Copy these folders into the module (or run SpecKit from the module repository) before running the commands.

```bash
# From the module directory
$speckit-clarify specs/001-webhooks-foundation/spec.md
$speckit-plan specs/001-webhooks-foundation/spec.md
$speckit-tasks specs/001-webhooks-foundation/spec.md
```

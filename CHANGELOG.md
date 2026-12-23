# Changelog

All notable changes to `@raiton/webhooks` are documented here.

## 0.1.0-beta.2 — 2026-12-23

### Added

- Decorated mountable artifacts (controllers, CQRS handlers, GraphQL resolvers, MCP servers, schedulers and queue processors) with `@Hookable()` so host applications can observe them with `@HookFor` hooks, plus `tests/hookable.test.ts`.

### Changed

- Raised the Raiton target framework range to `6.23.2-beta.51` across the manifest, configuration and documentation.
- Aligned bilingual documentation with English as the default version.

## 0.1.0-beta.1

### Added

- Foundation kernel, configuration validation, capability resolution with
  fail-closed dependency checks and stable `WEBHOOKS_*` error catalogue.
- ORM-agnostic `WebhooksAdapter` contract with `MemoryWebhooksAdapter`,
  serialized snapshot-rollback transactions and fail-closed adapter validation.
- Endpoints with owner, status, verification, tenant isolation and anti-SSRF
  policy (localhost/private/link-local/metadata/non-http/credentials blocking,
  configurable allowlist/denylist, injected DNS resolver, re-check on delivery).
- Subscriptions with event types, filters, contract/schema versions and
  cross-tenant refusal.
- HMAC-SHA256 signing with headers `X-Raiton-Signature`/`X-Raiton-Timestamp`/
  `X-Raiton-Id`/`X-Raiton-Event`, versioned secrets encrypted at rest, rotation
  overlap window, revocation and timing-safe verification helper.
- Delivery via injected transport: timeout, retries with exponential backoff,
  idempotency/dedupe keys, DLQ, automatic subscription disable on HTTP 410,
  attempt persistence and lifecycle events.
- Targeted and range replay with explicit guard, quotas, audit trail and new
  deliveries preserving the original idempotency key.
- Attempt log queries, aggregated `DeliveryLog` statistics and per-endpoint
  metrics (zero-cost when observability is disabled).
- Typed schema-first events, CQRS contracts/handlers, REST controller with
  health check, GraphQL resolver, MCP tools, agent tools, Studio resources,
  job descriptors/plan/scheduler/processors.
- Optional vault/compliance/notify/agents hooks without static optional peers.
- ORM-agnostic persistence model, multi-dialect SQL and generator for six ORM
  targets.
- CLI (`init`, `endpoint`, `replay`, `doctor`, `capabilities`, `generate`) with
  readable/JSON output, exit codes 0/1/2, dry-run, force and confirmations.
- Bilingual English/French documentation, error catalogue, `llms.txt`,
  `AGENTS.md` and deterministic test suite.

## 0.0.1

### Added

- Initialisation of the `@raiton/webhooks` package and repository.

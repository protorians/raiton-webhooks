# AGENTS.md — @raiton/webhooks

## Invariants

- ORM-agnostic core: never import Prisma, Drizzle, TypeORM, MikroORM, Kysely or
  a concrete SQL client from `source/`. Persistence goes through
  `WebhooksAdapter`.
- No static import of optional `@raiton/*` peers (`vault`, `compliance`,
  `notify`, `agents`, `ai`, `auth`, `studio`, `workflow`). Use `WebhooksHooks`.
- Fail-closed: missing secrets, unknown capabilities, missing dependencies and
  incomplete adapters throw a `WebhooksError` with an actionable hint.
- No permissive defaults for secrets. Never log secrets or personal data; raw
  signing secrets are only returned once at creation and masked elsewhere.
- Every capability is independently toggleable; disabled capabilities fail with
  `WEBHOOKS_CAPABILITY_DISABLED` and write no records.
- Anti-SSRF checks run on create/update/verify and again on every delivery.
- Tenant isolation: in multi-tenant mode the tenant is resolved server-side and
  absent/foreign resources return the same not-found refusal.
- Never create a second event bus: consume host events via `ingestEvent()` or
  `subscribeWebhooksEventBus()`.
- All surfaces (REST, GraphQL, MCP, agents, CLI, CQRS handlers) delegate to the
  same kernel services; never duplicate business rules.
- `specs/` and `.specify/` are local only and never committed.
- Documentation is bilingual: `README.md` / `docs/*.md` in English,
  `README.fr.md` / `docs/*.fr.md` in French. Never create `README.en.md`.

## Commands

```bash
bun install
bun run typecheck
bun test tests
bun run source/bin/index.ts webhooks capabilities --json
```

## Key files

- `source/types.ts` — capabilities, entities, configuration and adapter contract.
- `source/config.ts` — defaults, capability resolution, validation, config file.
- `source/errors.ts` — stable `WEBHOOKS_*` catalogue and `WebhooksError`.
- `source/adapters/memory.ts` — `MemoryWebhooksAdapter` with snapshot transactions.
- `source/kernel.ts` — runtime, audit/events/hooks and event bus helper.
- `source/services/endpoints.ts` — endpoints and anti-SSRF policy.
- `source/services/subscriptions.ts` — subscriptions, filters and version matching.
- `source/services/signing.ts` — HMAC-SHA256, encrypted secrets, rotation overlap.
- `source/services/delivery.ts` — delivery, retries/backoff, DLQ, 410 auto-disable.
- `source/services/replay.ts` — targeted/range replay with guard, quota and audit.
- `source/services/logs.ts` — attempts, stats and metrics.
- `source/plugin.ts` — idempotent Raiton plugin and health report.
- `source/artifacts.ts` — Artifact Bridge barrel.
- `source/cqrs/` — command/query contracts and handlers.
- `source/http/`, `source/controllers/`, `source/graphql/`, `source/mcp/`,
  `source/agents/`, `source/studio/` — public surfaces.
- `source/jobs.ts` — job descriptors, plan, scheduler and queue processors.
- `source/persistence/` — canonical model, SQL and ORM-agnostic generator.
- `source/cli/`, `source/commands/`, `source/bin/`, `main.console.ts` — CLI.
- `tests/` — deterministic suite with clock, memory adapter and fake transport.

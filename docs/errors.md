# Error catalogue

**English** | [Français](./errors.fr.md)

Every public error is a `WebhooksError` with a stable `code`, an HTTP `status`,
a default French message, an actionable `docsUrl` and optional `details`.
Error responses never include secrets or personal data.

| Code | HTTP | Meaning | Remediation |
|---|---|---|---|
| `WEBHOOKS_CONFIG_INVALID` | 500 | Invalid configuration or out-of-range value. | Fix the fields listed in `details.issues` in `raiton-webhooks.config.json`. |
| `WEBHOOKS_CAPABILITY_UNKNOWN` | 500 | Unknown capability name, code or alias. | Use `foundation`, `endpoints`, `subscriptions`, `signing`, `delivery`, `replay` or `logs`. |
| `WEBHOOKS_CAPABILITY_DEPENDENCY` | 500 | A capability dependency is missing. | Enable the dependency (for example `endpoints` for `signing`) or remove the capability. |
| `WEBHOOKS_CAPABILITY_DISABLED` | 403 | The capability is not active in this installation. | Enable it in configuration or keep it disabled. |
| `WEBHOOKS_SECRET_MISSING` | 500 | Required signing/encryption secret or endpoint signing secret is absent. | Set `WEBHOOKS_SIGNING_KEY` and `WEBHOOKS_ENCRYPTION_KEY`, create or rotate an endpoint secret. |
| `WEBHOOKS_ADAPTER_MISSING` | 500 | No persistence adapter or runtime is configured. | Mount `WebhooksPlugin`, call `setWebhooksAdapter()` or `WebhooksRuntime.configure()`. |
| `WEBHOOKS_ADAPTER_INCOMPLETE` | 500 | Adapter is missing operations or capabilities. | Implement every operation named in `details.missing` or regenerate the adapter. |
| `WEBHOOKS_ENDPOINT_INVALID` | 422 | Endpoint input is malformed (URL, owner, status, policy). | Fix the field named in `details.field`. |
| `WEBHOOKS_ENDPOINT_NOT_FOUND` | 404 | Endpoint does not exist or belongs to another tenant. | Check the identifier and tenant boundary. |
| `WEBHOOKS_ENDPOINT_DISABLED` | 409 | Endpoint is disabled. | Re-enable and verify the endpoint before delivering or replaying. |
| `WEBHOOKS_SSRF_BLOCKED` | 403 | Target URL is refused by the anti-SSRF policy. | Use a public HTTPS URL, or adjust `ssrf.allowlist`/`ssrf.allowHttp` explicitly. |
| `WEBHOOKS_SUBSCRIPTION_INVALID` | 422 | Subscription input is malformed (event types, filter). | Provide at least one event type or `*` and a valid filter object. |
| `WEBHOOKS_SUBSCRIPTION_NOT_FOUND` | 404 | Subscription does not exist or belongs to another tenant. | Check the identifier and tenant boundary. |
| `WEBHOOKS_SECRET_NOT_FOUND` | 404 | Signing secret does not exist or belongs to another tenant. | List endpoint secrets and check the identifier. |
| `WEBHOOKS_SECRET_CONFLICT` | 409 | An active signing secret already exists for this endpoint. | Use secret rotation to replace the active secret. |
| `WEBHOOKS_DELIVERY_NOT_FOUND` | 404 | Delivery does not exist or belongs to another tenant. | Check the delivery identifier. |
| `WEBHOOKS_DELIVERY_INVALID` | 422 | Event ingestion request is malformed. | Provide an event type and payload within `quotas.maxPayloadBytes`. |
| `WEBHOOKS_REPLAY_NOT_FOUND` | 404 | Replay record does not exist or belongs to another tenant. | Check the replay identifier. |
| `WEBHOOKS_REPLAY_GUARD_REQUIRED` | 422 | Replay requires explicit confirmation. | Pass `confirm: true`, `guard: "confirm"` or CLI `--confirm`. |
| `WEBHOOKS_REPLAY_LIMIT` | 422 | Replay range or delivery count exceeds the limit. | Narrow the range or raise `replay.maxDeliveriesPerRequest` / `replay.maxRangeDays`. |
| `WEBHOOKS_REPLAY_REFUSED` | 409 | Replay refused (disabled endpoint, disabled subscription, unavailable target). | Re-enable and verify the endpoint/subscription before replaying. |
| `WEBHOOKS_SIGNATURE_INVALID` | 401 | Webhook signature or timestamp is invalid. | Verify the raw body, headers, secret and timestamp tolerance. |
| `WEBHOOKS_QUOTA_EXCEEDED` | 429 | A quota is reached (`endpoints`, `subscriptions`, `deliveries`, `replay`, `payload`). | Wait for the next period or raise the matching `quotas.*` value. |
| `WEBHOOKS_TENANT_FORBIDDEN` | 403 | Tenant is absent or mismatched in multi-tenant mode. | Resolve the tenant server-side from the authenticated context. |
| `WEBHOOKS_PERMISSION_DENIED` | 403 | Caller is not allowed to perform the action. | Grant the required scope (`webhooks:*`) and authenticate. |
| `WEBHOOKS_RATE_LIMITED` | 429 | Too many requests. | Retry after the advertised window. |
| `WEBHOOKS_VALIDATION_FAILED` | 422 | Request payload is invalid. | Fix the fields listed in `details`. |
| `WEBHOOKS_IDEMPOTENCY_CONFLICT` | 409 | Operation conflicts with existing state or key. | Use a new key or inspect the existing record (`--force` for config overwrite). |
| `WEBHOOKS_QUEUE_UNAVAILABLE` | 503 | Required host queue is unavailable. | Restore the Raiton queue runtime and retry. |
| `WEBHOOKS_NOT_IMPLEMENTED` | 501 | Operation is not implemented. | Check the current capability matrix. |

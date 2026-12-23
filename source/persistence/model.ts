import type {CapabilityId} from "../types.ts"

export const MODEL_VERSION = 1
export const GENERATOR_VERSION = "0.1.0-beta.2"

export type EntityArtifact = "schema" | "model" | "repository" | "migration" | "adapter"
export const DEFAULT_ARTIFACTS: EntityArtifact[] = ["schema", "model", "repository", "migration", "adapter"]

export type FieldType = "uuid" | "string" | "text" | "number" | "boolean" | "timestamp" | "json" | "enum"

export interface CanonicalField {
  name: string
  type: FieldType
  nullable?: boolean
  unique?: boolean
  index?: boolean
  reference?: string
  sensitivity?: "public" | "personal" | "encrypted"
}

export interface CanonicalEntity {
  name: string
  table: string
  capability: CapabilityId
  fields: CanonicalField[]
  constraints: string[]
  indexes: string[]
  dependencies: string[]
}

export interface GenerationOptions {
  workdir: string
  orm: "prisma" | "drizzle" | "typeorm" | "kysely" | "sequelize" | "generic"
  dialect: "postgres" | "mysql" | "sqlite"
  capabilities?: string[]
  entities?: string[]
  artifacts?: EntityArtifact[]
  tablePrefix?: string
  tenantStrategy?: "row" | "schema" | "database"
  mode?: "create" | "patch"
  force?: boolean
}

export interface GeneratedFilePlan {
  path: string
  artifact: EntityArtifact
  capability: CapabilityId
  entity: string
  content: string
  hash: string
  status?: "create" | "update" | "conflict"
}

export interface GenerationPlan {
  orm: GenerationOptions["orm"]
  dialect: GenerationOptions["dialect"]
  tablePrefix: string
  capabilities: string[]
  entities: string[]
  files: GeneratedFilePlan[]
}

const base: CanonicalField[] = [
  {name: "id", type: "uuid", unique: true},
  {name: "created_at", type: "timestamp"},
  {name: "updated_at", type: "timestamp"},
  {name: "tenant_id", type: "uuid", nullable: true, index: true},
]

function entity(
  name: string,
  table: string,
  capability: CapabilityId,
  fields: CanonicalField[],
  options: Partial<Pick<CanonicalEntity, "constraints" | "indexes" | "dependencies">> = {},
): CanonicalEntity {
  return {
    name,
    table,
    capability,
    fields: [...base, ...fields],
    constraints: options.constraints ?? [],
    indexes: options.indexes ?? [],
    dependencies: options.dependencies ?? [],
  }
}

export const CANONICAL_ENTITIES: CanonicalEntity[] = [
  entity("Endpoint", "endpoint", "endpoints", [
    {name: "owner_id", type: "string", index: true},
    {name: "url", type: "text", sensitivity: "personal"},
    {name: "description", type: "text", nullable: true},
    {name: "status", type: "enum", index: true},
    {name: "verified", type: "boolean"},
    {name: "verified_at", type: "timestamp", nullable: true},
    {name: "disabled_at", type: "timestamp", nullable: true},
    {name: "security_policy", type: "json"},
    {name: "metadata", type: "json", nullable: true},
  ]),
  entity("Subscription", "subscription", "subscriptions", [
    {name: "endpoint_id", type: "uuid", reference: "Endpoint", index: true},
    {name: "event_types", type: "json"},
    {name: "filter", type: "json", nullable: true},
    {name: "contract_version", type: "string", nullable: true},
    {name: "schema_version", type: "string", nullable: true},
    {name: "status", type: "enum", index: true},
    {name: "disabled_at", type: "timestamp", nullable: true},
    {name: "disabled_reason", type: "string", nullable: true},
  ], {indexes: ["idx_subscription_endpoint_status"], dependencies: ["Endpoint"]}),
  entity("Secret", "secret", "signing", [
    {name: "endpoint_id", type: "uuid", reference: "Endpoint", index: true},
    {name: "version", type: "number"},
    {name: "status", type: "enum", index: true},
    {name: "masked", type: "string"},
    {name: "ciphertext", type: "text", sensitivity: "encrypted"},
    {name: "vault_ref", type: "text", nullable: true},
    {name: "rotated_at", type: "timestamp", nullable: true},
    {name: "revoked_at", type: "timestamp", nullable: true},
    {name: "overlap_until", type: "timestamp", nullable: true, index: true},
    {name: "last_used_at", type: "timestamp", nullable: true},
  ], {constraints: ["uq(tenant_id, endpoint_id, version)"], dependencies: ["Endpoint"]}),
  entity("EventDelivery", "event_delivery", "delivery", [
    {name: "event_id", type: "string", index: true},
    {name: "event_type", type: "string", index: true},
    {name: "event_version", type: "number", nullable: true},
    {name: "event_occurred_at", type: "timestamp"},
    {name: "endpoint_id", type: "uuid", reference: "Endpoint", index: true},
    {name: "subscription_id", type: "uuid", reference: "Subscription", index: true},
    {name: "payload", type: "json", sensitivity: "encrypted"},
    {name: "body", type: "text", sensitivity: "encrypted"},
    {name: "idempotency_key", type: "string", index: true},
    {name: "dedupe_key", type: "string", unique: true},
    {name: "status", type: "enum", index: true},
    {name: "attempt_count", type: "number"},
    {name: "max_attempts", type: "number"},
    {name: "next_attempt_at", type: "timestamp", nullable: true, index: true},
    {name: "last_attempt_at", type: "timestamp", nullable: true},
    {name: "last_status_code", type: "number", nullable: true},
    {name: "last_error", type: "string", nullable: true},
    {name: "delivered_at", type: "timestamp", nullable: true},
    {name: "dead_lettered_at", type: "timestamp", nullable: true},
    {name: "replay_of", type: "uuid", nullable: true},
    {name: "replay_id", type: "uuid", nullable: true, index: true},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "actor_id", type: "string", nullable: true},
  ], {
    indexes: ["idx_delivery_endpoint_status", "idx_delivery_event"],
    dependencies: ["Endpoint", "Subscription"],
  }),
  entity("Attempt", "attempt", "delivery", [
    {name: "delivery_id", type: "uuid", reference: "EventDelivery", index: true},
    {name: "endpoint_id", type: "uuid", reference: "Endpoint", index: true},
    {name: "event_id", type: "string", index: true},
    {name: "attempt_number", type: "number"},
    {name: "status", type: "enum", index: true},
    {name: "started_at", type: "timestamp"},
    {name: "finished_at", type: "timestamp"},
    {name: "latency_ms", type: "number"},
    {name: "response_code", type: "number", nullable: true},
    {name: "response_body_snippet", type: "text", nullable: true, sensitivity: "personal"},
    {name: "error", type: "json", nullable: true},
    {name: "next_attempt_at", type: "timestamp", nullable: true},
    {name: "correlation_id", type: "string", nullable: true},
  ], {constraints: ["uq(delivery_id, attempt_number)"], dependencies: ["EventDelivery", "Endpoint"]}),
  entity("Replay", "replay", "replay", [
    {name: "scope", type: "enum"},
    {name: "delivery_id", type: "uuid", nullable: true, reference: "EventDelivery"},
    {name: "from", type: "timestamp", nullable: true},
    {name: "to", type: "timestamp", nullable: true},
    {name: "event_type", type: "string", nullable: true},
    {name: "endpoint_id", type: "uuid", nullable: true, reference: "Endpoint"},
    {name: "actor_id", type: "string", nullable: true},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "status", type: "enum", index: true},
    {name: "guard", type: "string"},
    {name: "reason", type: "text", nullable: true},
    {name: "requested_at", type: "timestamp"},
    {name: "completed_at", type: "timestamp", nullable: true},
    {name: "processed", type: "number"},
    {name: "created_delivery_ids", type: "json"},
  ], {dependencies: ["EventDelivery", "Endpoint"]}),
  entity("DeliveryLog", "delivery_log", "logs", [
    {name: "endpoint_id", type: "uuid", reference: "Endpoint", index: true},
    {name: "period", type: "enum"},
    {name: "period_start", type: "timestamp", index: true},
    {name: "period_end", type: "timestamp"},
    {name: "total", type: "number"},
    {name: "succeeded", type: "number"},
    {name: "failed", type: "number"},
    {name: "dead_lettered", type: "number"},
    {name: "retried", type: "number"},
    {name: "total_latency_ms", type: "number"},
    {name: "max_latency_ms", type: "number"},
  ], {constraints: ["uq(tenant_id, endpoint_id, period_start)"], dependencies: ["Endpoint"]}),
  entity("Audit", "audit", "foundation", [
    {name: "actor_id", type: "string", nullable: true},
    {name: "resource_type", type: "string"},
    {name: "resource_id", type: "string"},
    {name: "action", type: "string"},
    {name: "decision", type: "string"},
    {name: "correlation_id", type: "string", nullable: true},
    {name: "at", type: "timestamp"},
    {name: "metadata", type: "json", nullable: true, sensitivity: "personal"},
  ], {indexes: ["idx_audit_resource"]}),
]

export function entityForCapabilities(capabilities: string[]): CanonicalEntity[] {
  const set = new Set(capabilities)
  return CANONICAL_ENTITIES.filter(entity => set.has(entity.capability))
}

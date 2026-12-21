import {t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
}

export const EndpointCreateBody = t.object({
  url: t.string().min(1),
  ownerId: t.optional(t.string()),
  description: t.optional(t.string()),
  status: t.optional(t.string()),
  securityPolicy: t.optional(t.any()),
  metadata: t.optional(t.any()),
})

export const EndpointUpdateBody = t.object({
  url: t.optional(t.string()),
  ownerId: t.optional(t.string()),
  description: t.optional(t.string()),
  status: t.optional(t.string()),
  securityPolicy: t.optional(t.any()),
  metadata: t.optional(t.any()),
})

export const SubscriptionCreateBody = t.object({
  endpointId: t.string().min(1),
  eventType: t.optional(t.string()),
  eventTypes: t.optional(t.array(t.string())),
  filter: t.optional(t.any()),
  contractVersion: t.optional(t.string()),
  schemaVersion: t.optional(t.string()),
})

export const SecretCreateBody = t.object({
  endpointId: t.string().min(1),
})

export const SecretRotateBody = t.object({
  endpointId: t.optional(t.string()),
  secretId: t.optional(t.string()),
})

export const EventBody = t.object({
  id: t.optional(t.string()),
  eventId: t.optional(t.string()),
  type: t.optional(t.string()),
  name: t.optional(t.string()),
  version: t.optional(t.number()),
  occurredAt: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  payload: t.optional(t.any()),
  contractVersion: t.optional(t.string()),
  schemaVersion: t.optional(t.string()),
})

export const ProcessDueBody = t.object({
  limit: t.optional(t.number()),
})

export const ReplayBody = t.object({
  scope: t.optional(t.string()),
  deliveryId: t.optional(t.string()),
  from: t.optional(t.string()),
  to: t.optional(t.string()),
  eventType: t.optional(t.string()),
  endpointId: t.optional(t.string()),
  confirm: t.optional(t.boolean()),
  guard: t.optional(t.string()),
  reason: t.optional(t.string()),
  dryRun: t.optional(t.boolean()),
})

export const ListQuery = t.object({
  status: t.optional(t.string()),
  ownerId: t.optional(t.string()),
  endpointId: t.optional(t.string()),
  subscriptionId: t.optional(t.string()),
  eventId: t.optional(t.string()),
  eventType: t.optional(t.string()),
  from: t.optional(t.string()),
  to: t.optional(t.string()),
  limit: t.optional(t.number()),
  offset: t.optional(t.number()),
})

export const LogsQueryBody = t.object({
  deliveryId: t.optional(t.string()),
  endpointId: t.optional(t.string()),
  eventId: t.optional(t.string()),
  status: t.optional(t.string()),
  from: t.optional(t.string()),
  to: t.optional(t.string()),
  limit: t.optional(t.number()),
  offset: t.optional(t.number()),
})

export const EndpointView = t.object({
  id: t.string(),
  ownerId: t.string(),
  url: t.string(),
  status: t.string(),
  verified: t.boolean(),
})

export const SubscriptionView = t.object({
  id: t.string(),
  endpointId: t.string(),
  eventTypes: t.array(t.string()),
  status: t.string(),
})

export const SecretView = t.object({
  id: t.string(),
  endpointId: t.string(),
  version: t.number(),
  status: t.string(),
  masked: t.string(),
  created: t.optional(t.boolean()),
  secret: t.optional(t.string()),
})

export const DeliveryView = t.object({
  id: t.string(),
  eventId: t.string(),
  eventType: t.string(),
  endpointId: t.string(),
  status: t.string(),
  attemptCount: t.number(),
})

export const AttemptView = t.object({
  id: t.string(),
  deliveryId: t.string(),
  attemptNumber: t.number(),
  status: t.string(),
  latencyMs: t.number(),
})

export const ReplayView = t.object({
  replay: t.any(),
  deliveries: t.array(t.any()),
  dryRun: t.optional(t.boolean()),
  plannedDeliveryIds: t.optional(t.array(t.string())),
})

export const ListView = t.object({
  items: t.array(t.any()),
  total: t.number(),
  limit: t.number(),
  offset: t.number(),
})

export const LogsView = t.object({
  attempts: t.array(t.any()),
  total: t.number(),
  limit: t.number(),
  offset: t.number(),
  stats: t.array(t.any()),
  totals: t.any(),
  metrics: t.any(),
})

export const HealthView = t.object({
  status: t.string(),
  adapter: t.string(),
  adapterVersion: t.string(),
  capabilities: t.array(t.string()),
  pendingMigrations: t.array(t.string()),
  checks: t.array(t.any()),
})

export const View = t.any()
export const RequestContextSchema = t.object(ctx)

export interface WebhooksHttpContract {
  id: string
  method: "GET" | "POST" | "PATCH" | "DELETE"
  path: string
  capability: string
  scope: string | null
  body?: unknown
  query?: unknown
  output: unknown
  description: string
}

export const WEBHOOKS_HTTP_CONTRACTS: readonly WebhooksHttpContract[] = [
  {id: "health", method: "GET", path: "/webhooks/health", capability: "foundation", scope: null, output: HealthView, description: "Santé du module."},
  {id: "endpoint.create", method: "POST", path: "/webhooks/endpoints", capability: "endpoints", scope: "webhooks:endpoint", body: EndpointCreateBody, output: EndpointView, description: "Créer un endpoint."},
  {id: "endpoint.list", method: "GET", path: "/webhooks/endpoints", capability: "endpoints", scope: "webhooks:read", query: ListQuery, output: ListView, description: "Lister les endpoints."},
  {id: "endpoint.get", method: "GET", path: "/webhooks/endpoints/:id", capability: "endpoints", scope: "webhooks:read", output: EndpointView, description: "Lire un endpoint."},
  {id: "endpoint.update", method: "PATCH", path: "/webhooks/endpoints/:id", capability: "endpoints", scope: "webhooks:endpoint", body: EndpointUpdateBody, output: EndpointView, description: "Mettre à jour un endpoint."},
  {id: "endpoint.verify", method: "POST", path: "/webhooks/endpoints/:id/verify", capability: "endpoints", scope: "webhooks:endpoint", output: EndpointView, description: "Vérifier un endpoint."},
  {id: "endpoint.disable", method: "POST", path: "/webhooks/endpoints/:id/disable", capability: "endpoints", scope: "webhooks:endpoint", output: EndpointView, description: "Désactiver un endpoint."},
  {id: "subscription.create", method: "POST", path: "/webhooks/subscriptions", capability: "subscriptions", scope: "webhooks:write", body: SubscriptionCreateBody, output: SubscriptionView, description: "Créer un abonnement."},
  {id: "subscription.list", method: "GET", path: "/webhooks/subscriptions", capability: "subscriptions", scope: "webhooks:read", query: ListQuery, output: View, description: "Lister les abonnements."},
  {id: "subscription.delete", method: "DELETE", path: "/webhooks/subscriptions/:id", capability: "subscriptions", scope: "webhooks:write", output: View, description: "Supprimer un abonnement."},
  {id: "secret.create", method: "POST", path: "/webhooks/endpoints/:id/secrets", capability: "signing", scope: "webhooks:write", output: SecretView, description: "Créer un secret de signature."},
  {id: "secret.list", method: "GET", path: "/webhooks/endpoints/:id/secrets", capability: "signing", scope: "webhooks:read", output: View, description: "Lister les secrets masqués."},
  {id: "secret.rotate", method: "POST", path: "/webhooks/secrets/:id/rotate", capability: "signing", scope: "webhooks:write", body: SecretRotateBody, output: SecretView, description: "Faire tourner un secret."},
  {id: "secret.revoke", method: "POST", path: "/webhooks/secrets/:id/revoke", capability: "signing", scope: "webhooks:write", output: SecretView, description: "Révoquer un secret."},
  {id: "event.ingest", method: "POST", path: "/webhooks/events", capability: "delivery", scope: "webhooks:write", body: EventBody, output: View, description: "Ingérer un événement hôte."},
  {id: "event.deliver", method: "POST", path: "/webhooks/events/deliver", capability: "delivery", scope: "webhooks:write", body: EventBody, output: View, description: "Ingérer et livrer un événement."},
  {id: "delivery.process-due", method: "POST", path: "/webhooks/deliveries/process-due", capability: "delivery", scope: "webhooks:write", body: ProcessDueBody, output: View, description: "Traiter les livraisons échues."},
  {id: "delivery.list", method: "GET", path: "/webhooks/deliveries", capability: "delivery", scope: "webhooks:read", query: ListQuery, output: ListView, description: "Lister les livraisons."},
  {id: "delivery.get", method: "GET", path: "/webhooks/deliveries/:id", capability: "delivery", scope: "webhooks:read", output: DeliveryView, description: "Lire une livraison."},
  {id: "delivery.attempts", method: "GET", path: "/webhooks/deliveries/:id/attempts", capability: "logs", scope: "webhooks:read", output: ListView, description: "Lister les tentatives d'une livraison."},
  {id: "replay", method: "POST", path: "/webhooks/replay", capability: "replay", scope: "webhooks:replay", body: ReplayBody, output: ReplayView, description: "Rejouer une livraison ou une plage."},
  {id: "replay.list", method: "GET", path: "/webhooks/replays", capability: "replay", scope: "webhooks:read", query: ListQuery, output: ListView, description: "Lister les rejeux."},
  {id: "logs.query", method: "GET", path: "/webhooks/logs", capability: "logs", scope: "webhooks:read", query: ListQuery, output: LogsView, description: "Consulter le journal et les statistiques."},
  {id: "logs.stats", method: "GET", path: "/webhooks/logs/stats", capability: "logs", scope: "webhooks:read", query: ListQuery, output: View, description: "Statistiques agrégées."},
  {id: "logs.metrics", method: "GET", path: "/webhooks/logs/metrics", capability: "logs", scope: "webhooks:read", output: View, description: "Métriques par endpoint."},
] as const

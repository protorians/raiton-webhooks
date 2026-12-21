import {defineCommand, defineQuery, t} from "raiton/contracts"

const ctx = {
  actorId: t.optional(t.string()),
  tenantId: t.optional(t.string()),
  correlationId: t.optional(t.string()),
  requestId: t.optional(t.string()),
}

export const CreateEndpointCommand = defineCommand({
  name: "webhooks.endpoint.create",
  version: 1,
  description: "Créer un endpoint de webhook avec validation anti-SSRF.",
  payload: t.object({
    url: t.string(),
    ownerId: t.optional(t.string()),
    description: t.optional(t.string()),
    status: t.optional(t.string()),
    securityPolicy: t.optional(t.any()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const UpdateEndpointCommand = defineCommand({
  name: "webhooks.endpoint.update",
  version: 1,
  description: "Mettre à jour un endpoint de webhook.",
  payload: t.object({
    endpointId: t.string(),
    url: t.optional(t.string()),
    ownerId: t.optional(t.string()),
    description: t.optional(t.string()),
    status: t.optional(t.string()),
    securityPolicy: t.optional(t.any()),
    metadata: t.optional(t.any()),
    ...ctx,
  }),
})

export const DisableEndpointCommand = defineCommand({
  name: "webhooks.endpoint.disable",
  version: 1,
  description: "Désactiver un endpoint de webhook.",
  payload: t.object({endpointId: t.string(), ...ctx}),
})

export const VerifyEndpointCommand = defineCommand({
  name: "webhooks.endpoint.verify",
  version: 1,
  description: "Vérifier un endpoint de webhook.",
  payload: t.object({endpointId: t.string(), ...ctx}),
})

export const ListEndpointsQuery = defineQuery({
  name: "webhooks.endpoint.list",
  version: 1,
  payload: t.object({
    status: t.optional(t.string()),
    ownerId: t.optional(t.string()),
    limit: t.optional(t.number()),
    offset: t.optional(t.number()),
    ...ctx,
  }),
})

export const GetEndpointQuery = defineQuery({
  name: "webhooks.endpoint.get",
  version: 1,
  payload: t.object({endpointId: t.string(), ...ctx}),
})

export const CreateSubscriptionCommand = defineCommand({
  name: "webhooks.subscription.create",
  version: 1,
  description: "Abonner un endpoint à un ou plusieurs types d'événements.",
  payload: t.object({
    endpointId: t.string(),
    eventType: t.optional(t.string()),
    eventTypes: t.optional(t.array(t.string())),
    filter: t.optional(t.any()),
    contractVersion: t.optional(t.string()),
    schemaVersion: t.optional(t.string()),
    ...ctx,
  }),
})

export const DeleteSubscriptionCommand = defineCommand({
  name: "webhooks.subscription.delete",
  version: 1,
  description: "Supprimer un abonnement de webhook.",
  payload: t.object({subscriptionId: t.string(), ...ctx}),
})

export const ListSubscriptionsQuery = defineQuery({
  name: "webhooks.subscription.list",
  version: 1,
  payload: t.object({
    endpointId: t.optional(t.string()),
    eventType: t.optional(t.string()),
    status: t.optional(t.string()),
    ...ctx,
  }),
})

export const CreateSecretCommand = defineCommand({
  name: "webhooks.secret.create",
  version: 1,
  description: "Créer le secret de signature HMAC d'un endpoint.",
  payload: t.object({endpointId: t.string(), ...ctx}),
})

export const RotateSecretCommand = defineCommand({
  name: "webhooks.secret.rotate",
  version: 1,
  description: "Faire tourner le secret de signature avec fenêtre de chevauchement.",
  payload: t.object({
    endpointId: t.optional(t.string()),
    secretId: t.optional(t.string()),
    ...ctx,
  }),
})

export const RevokeSecretCommand = defineCommand({
  name: "webhooks.secret.revoke",
  version: 1,
  description: "Révoquer un secret de signature.",
  payload: t.object({secretId: t.string(), ...ctx}),
})

export const IngestEventCommand = defineCommand({
  name: "webhooks.event.ingest",
  version: 1,
  description: "Ingérer un événement hôte et créer les livraisons correspondantes.",
  payload: t.object({
    id: t.optional(t.string()),
    eventId: t.optional(t.string()),
    type: t.optional(t.string()),
    name: t.optional(t.string()),
    version: t.optional(t.number()),
    occurredAt: t.optional(t.string()),
    payload: t.optional(t.any()),
    contractVersion: t.optional(t.string()),
    schemaVersion: t.optional(t.string()),
    ...ctx,
  }),
})

export const DeliverEventCommand = defineCommand({
  name: "webhooks.event.deliver",
  version: 1,
  description: "Ingérer un événement hôte et livrer immédiatement les webhooks correspondants.",
  payload: t.object({
    id: t.optional(t.string()),
    eventId: t.optional(t.string()),
    type: t.optional(t.string()),
    name: t.optional(t.string()),
    version: t.optional(t.number()),
    occurredAt: t.optional(t.string()),
    payload: t.optional(t.any()),
    contractVersion: t.optional(t.string()),
    schemaVersion: t.optional(t.string()),
    ...ctx,
  }),
})

export const ProcessDueDeliveriesCommand = defineCommand({
  name: "webhooks.delivery.process-due",
  version: 1,
  description: "Traiter les livraisons échues (première tentative ou retry).",
  payload: t.object({
    limit: t.optional(t.number()),
    ...ctx,
  }),
})

export const ListDeliveriesQuery = defineQuery({
  name: "webhooks.delivery.list",
  version: 1,
  payload: t.object({
    endpointId: t.optional(t.string()),
    subscriptionId: t.optional(t.string()),
    eventId: t.optional(t.string()),
    eventType: t.optional(t.string()),
    status: t.optional(t.string()),
    from: t.optional(t.string()),
    to: t.optional(t.string()),
    limit: t.optional(t.number()),
    offset: t.optional(t.number()),
    ...ctx,
  }),
})

export const GetDeliveryQuery = defineQuery({
  name: "webhooks.delivery.get",
  version: 1,
  payload: t.object({deliveryId: t.string(), ...ctx}),
})

export const ReplayCommand = defineCommand({
  name: "webhooks.replay",
  version: 1,
  description: "Rejouer une livraison ciblée ou une plage d'événements avec garde.",
  payload: t.object({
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
    ...ctx,
  }),
})

export const ListReplaysQuery = defineQuery({
  name: "webhooks.replay.list",
  version: 1,
  payload: t.object({
    status: t.optional(t.string()),
    limit: t.optional(t.number()),
    offset: t.optional(t.number()),
    ...ctx,
  }),
})

export const LogsQuery = defineQuery({
  name: "webhooks.logs.query",
  version: 1,
  description: "Lister les tentatives et agréger les statistiques de livraison.",
  payload: t.object({
    deliveryId: t.optional(t.string()),
    endpointId: t.optional(t.string()),
    eventId: t.optional(t.string()),
    status: t.optional(t.string()),
    from: t.optional(t.string()),
    to: t.optional(t.string()),
    limit: t.optional(t.number()),
    offset: t.optional(t.number()),
    ...ctx,
  }),
})

export const WebhooksHealthQuery = defineQuery({
  name: "webhooks.health",
  version: 1,
  description: "Diagnostic de santé de @raiton/webhooks.",
  payload: t.object({...ctx}),
})

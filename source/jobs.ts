import "reflect-metadata"
import {Every, Hookable, Scheduler} from "raiton/framework"
import {Process, Processor, QUEUE_PROCESSOR_METADATA} from "raiton/queues"
import type {ProcessorMetadataInterface} from "raiton/types"
import {WebhooksRuntime} from "./kernel.ts"
import type {WebhooksModuleConfig} from "./types.ts"

export interface WebhooksJobDefinition {
  name: string
  queue: string
  capability: string
  description: string
  deduplicationKey: string
  retry: {attempts: number; backoffMs: number}
  dlq: boolean
  timeoutMs: number
  schedule: string | null
}

/**
 * Job descriptors consumed by the host Raiton queue. The module never
 * implements a queue: it declares names, deduplication keys, retries and DLQ
 * semantics, and the host applies its own outbox and retry policy.
 */
export const WEBHOOKS_JOBS: readonly WebhooksJobDefinition[] = [
  {
    name: "webhooks.delivery.retry",
    queue: "webhooks-delivery",
    capability: "delivery",
    description: "Traite les livraisons échues (première tentative, retries et backoff).",
    deduplicationKey: "webhooks:delivery:retry:{tenantId}:{minute}",
    retry: {attempts: 5, backoffMs: 1_000},
    dlq: true,
    timeoutMs: 30_000,
    schedule: "* * * * *",
  },
  {
    name: "webhooks.delivery.dlq-sweep",
    queue: "webhooks-maintenance",
    capability: "delivery",
    description: "Compte et alerte sur les livraisons en DLQ en attente d'opération.",
    deduplicationKey: "webhooks:delivery:dlq:{tenantId}:{quarterHour}",
    retry: {attempts: 3, backoffMs: 60_000},
    dlq: true,
    timeoutMs: 120_000,
    schedule: "*/15 * * * *",
  },
  {
    name: "webhooks.secret.rotation-reminder",
    queue: "webhooks-maintenance",
    capability: "signing",
    description: "Signale les secrets actifs proches de l'expiration de la fenêtre de rotation.",
    deduplicationKey: "webhooks:secret:rotation:{endpointId}:{day}",
    retry: {attempts: 2, backoffMs: 60_000},
    dlq: false,
    timeoutMs: 60_000,
    schedule: "0 * * * *",
  },
  {
    name: "webhooks.logs.retention",
    queue: "webhooks-maintenance",
    capability: "logs",
    description: "Applique la rétention des journaux et tentatives sans supprimer les preuves d'audit.",
    deduplicationKey: "webhooks:logs:retention:{tenantId}:{day}",
    retry: {attempts: 3, backoffMs: 60_000},
    dlq: true,
    timeoutMs: 300_000,
    schedule: "0 3 * * *",
  },
]

export interface WebhooksJobPlan {
  jobs: WebhooksJobDefinition[]
  queues: string[]
  outbox: boolean
  retentionDays: number
}

export function planWebhooksJobs(config: WebhooksModuleConfig): WebhooksJobPlan {
  const enabled = new Set(config.capabilities)
  const jobs = WEBHOOKS_JOBS.filter(job => enabled.has(job.capability as any))
  return {
    jobs: jobs.map(job => ({...job, retry: {...job.retry}})),
    queues: [...new Set(jobs.map(job => job.queue))],
    outbox: enabled.has("delivery"),
    retentionDays: config.logs.retentionDays,
  }
}

function ProcessCompat(name: string) {
  return (target: any, propertyKey: string): void => {
    const construct = target.constructor
    let metadata = Reflect.getMetadata(QUEUE_PROCESSOR_METADATA, construct) as ProcessorMetadataInterface | undefined
    if (!metadata) {
      metadata = {name: construct.name, queue: "default", processes: [], events: []}
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, construct)
      Reflect.defineMetadata(QUEUE_PROCESSOR_METADATA, metadata, target)
    }
    metadata.processes.push({name, propertyKey, options: {}})
  }
}

@Hookable()
@Scheduler({name: "raiton-webhooks-maintenance"})
export class WebhooksMaintenanceScheduler {
  @Every("30s", {name: "webhooks:delivery-retry"})
  async processDeliveries(): Promise<void> {
    const kernel = WebhooksRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("delivery")) return
    await kernel.delivery.processDue()
  }

  @Every("5m", {name: "webhooks:dlq-sweep"})
  async sweepDeadLetters(): Promise<void> {
    const kernel = WebhooksRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("delivery")) return
    const deadLetters = await kernel.adapter.deliveries.count({status: "dead-letter"})
    if (deadLetters > 0) {
      await kernel.notify("delivery.dlq-sweep", {
        message: `${deadLetters} livraison(s) en DLQ.`,
        details: {count: deadLetters},
      })
    }
  }
}

@Hookable()
@Processor("webhooks-delivery", {concurrency: 5, timeoutMs: 30_000})
export class WebhooksDeliveryProcessor {
  @ProcessCompat("delivery")
  async delivery(job: any): Promise<void> {
    const kernel = WebhooksRuntime.current
    if (!kernel || !kernel.config.capabilities.includes("delivery")) return
    if (job?.data?.deliveryId) {
      await kernel.delivery.processDelivery(job.data.deliveryId, {
        tenantId: job.data.tenantId ?? null,
        actorId: job.data.actorId ?? "queue",
        correlationId: job.data.correlationId ?? null,
      })
      return
    }
    await kernel.delivery.processDue({
      tenantId: job?.data?.tenantId ?? null,
      actorId: job?.data?.actorId ?? "queue",
      correlationId: job?.data?.correlationId ?? null,
    })
  }
}

@Hookable()
@Processor("webhooks-maintenance", {concurrency: 2, timeoutMs: 300_000})
export class WebhooksMaintenanceProcessor {
  @ProcessCompat("maintenance")
  async maintenance(job: any): Promise<void> {
    const kernel = WebhooksRuntime.current
    if (!kernel) return
    if (job?.data?.operation === "secret.rotation-reminder" && kernel.config.capabilities.includes("signing")) {
      const active = await kernel.adapter.secrets.findMany({status: "active"})
      if (active.length > 0) {
        await kernel.notify("secret.rotation-reminder", {
          message: `${active.length} secret(s) actif(s) à vérifier pour rotation.`,
          details: {count: active.length},
        })
      }
      return
    }
    if (job?.data?.operation === "logs.retention" && kernel.config.capabilities.includes("logs")) {
      const cutoff = kernel.now() - kernel.config.logs.retentionDays * 86_400_000
      const attempts = await kernel.adapter.attempts.findMany()
      for (const attempt of attempts) {
        if (Date.parse(attempt.startedAt) < cutoff) {
          await kernel.adapter.attempts.delete(attempt.id)
        }
      }
    }
  }
}

export const WEBHOOKS_QUEUE_NAMES = ["webhooks-delivery", "webhooks-maintenance"] as const
export type WebhooksProcessDecorator = ReturnType<typeof Process>

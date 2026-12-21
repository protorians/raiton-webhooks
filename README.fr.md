# @raiton/webhooks — Webhooks sortants

[English](./README.md) | **Français**

> Endpoints, abonnements, signature HMAC, retries/DLQ, replay et logs.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/webhooks` fournit les webhooks sortants pour le framework Raiton :
gestion des endpoints avec politique anti-SSRF, abonnements par type
d'événement avec filtres et versions de contrat/schéma, signature HMAC-SHA256
avec secrets versionnés et chevauchement de rotation, livraison HTTP avec
timeout/retries/backoff/idempotence/DLQ, replay ciblé et de plage avec
garde/quota/audit, journal des tentatives, statistiques agrégées et métriques
par endpoint.

Il consomme les événements métier de l'hôte via `ingestEvent()` ou le hook
optionnel de bus d'événements et ne crée jamais un second bus d'événements. Le
noyau est ORM-agnostique : toute persistance passe par un contrat
`WebhooksAdapter` explicite.

## Capacités

| Capacité | Code | Description | Dépend de | Surfaces |
|---|---|---|---|---|
| `foundation` | `001` | Noyau, configuration, contrat d'adaptateur, plugin, diagnostic, CLI. | — | REST, CLI |
| `endpoints` | `002` | Endpoints clients, URLs, statut, vérification, propriétaire, politique de sécurité. | — | REST, MCP, CLI |
| `subscriptions` | `003` | Abonnements par type(s) d'événement, filtre, version de contrat/schéma. | endpoints | REST |
| `signing` | `004` | Signature HMAC-SHA256, secrets versionnés, chevauchement de rotation, révocation. | endpoints | REST |
| `delivery` | `005` | Livraison, timeout, retries, backoff, DLQ, idempotence. | subscriptions | REST, MCP, CLI |
| `replay` | `006` | Rejeu ciblé ou par plage avec garde, quota et audit. | delivery | REST, MCP, CLI |
| `logs` | `007` | Journal des tentatives, réponses, latences, erreurs, stats et métriques. | delivery | REST, MCP, CLI |

Chaque capacité est activable indépendamment et ses dépendances sont
vérifiées au démarrage (une dépendance manquante échoue en mode fail-closed
avec `WEBHOOKS_CAPABILITY_DEPENDENCY`). Une capacité désactivée refuse les
opérations avec `WEBHOOKS_CAPABILITY_DISABLED` et n'écrit aucun enregistrement.
Les définitions (`CAPABILITY_DEFINITIONS`) déclarent routes, commandes, outils
MCP et événements ; les noms canoniques, codes à 3 chiffres (`002`) et alias
sont normalisés.

## Démarrage rapide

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
  validateSecrets: false, // définir WEBHOOKS_SIGNING_KEY / WEBHOOKS_ENCRYPTION_KEY en production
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

Le secret de signature retourné une seule fois à la création est la seule
exposition du matériel brut ; `getSecret`, `listSecrets`, l'audit, les
événements et les logs ne retournent que des valeurs masquées. Les secrets
stockés sont chiffrés au repos en AES-256-GCM et le hook de chiffrement
optionnel `@raiton/vault` est appelé lorsqu'il est présent.

Dans une application Raiton, montez le Bolt via l'Artifact Bridge
(`package.json#raiton.artifacts` pointe vers `source/artifacts.ts`) ; ne montez
pas routes, jobs ou outils MCP manuellement. Configurez-le sous
`raiton.config.*` (`webhooks`) et/ou `raiton-webhooks.config.json` :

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

Secrets requis quand le module est activé (fail-closed) :
`WEBHOOKS_SIGNING_KEY` et `WEBHOOKS_ENCRYPTION_KEY`.

## Signature et en-têtes

Les livraisons sont signées en HMAC-SHA256 sur
`<timestamp>.<idempotencyKey>.<body>` :

| En-tête | Valeur |
|---|---|
| `X-Raiton-Signature` | `t=<unix-seconds>,v1=<hex>[,v1=<previous-hex>]` |
| `X-Raiton-Timestamp` | `<unix-seconds>` |
| `X-Raiton-Id` | Clé d'idempotence stable (identique lors des rejeux) |
| `X-Raiton-Event` | Type d'événement |
| `X-Raiton-Delivery` | Identifiant de livraison |

`verifyWebhookSignature({secrets, header, deliveryId, body, now})` effectue une
comparaison à temps constant et applique `timestampToleranceSeconds` (300 par
défaut). Pendant la fenêtre de chevauchement (`signing.overlapSeconds`, 3600
par défaut), l'en-tête contient la nouvelle et l'ancienne signature, et
l'ancien secret reste accepté par le vérificateur jusqu'à `overlapUntil`.

## Sécurité et isolation

- La validation anti-SSRF s'exécute à la création/mise à jour/vérification de
  l'endpoint et est revérifiée à chaque livraison. Elle bloque les schémas non
  http(s), les identifiants dans l'URL, `localhost`, la boucle locale
  (`127.0.0.1`, `::1`), les plages privées (`10/8`, `172.16/12`, `192.168/16`,
  `fc00::/7`), link-local/métadonnées (`169.254.169.254`, `fe80::/10`) et les
  hôtes `.local`/`.internal`/métadonnées. `ssrf.allowlist`, `ssrf.denylist` et
  le hook `dnsLookup` injecté atténuent le DNS rebinding.
- Le mode multi-tenant résout le tenant côté serveur ; les ressources
  étrangères et absentes retournent le même refus introuvable, un événement
  dont le tenant diffère est refusé et aucune livraison inter-tenant n'est
  créée.
- Le replay exige une confirmation (`confirm: true` ou `guard: "confirm"`), est
  limité par quota, audité, et refuse les endpoints désactivés ou indisponibles.
- Les réponses de livraison sont tronquées et expurgées ; événements et audits
  sont expurgés des secrets et données personnelles.

## Surfaces

- **CQRS** : un contrat commande/requête par action dans
  `source/cqrs/contracts.ts` et un handler décoré par contrat dans
  `source/cqrs/handlers.ts`.
- **REST** : `/webhooks/*` gardé par `@Authenticate("jwt")` et `@Scopes`
  (`webhooks:endpoint`, `webhooks:write`, `webhooks:read`, `webhooks:replay`)
  plus `/webhooks/health` public.
- **GraphQL** : `WebhooksGraphQLResolver` optionnel déléguant aux mêmes
  services et gardes.
- **MCP** : serveur `webhooks` exposant `webhooks.endpoint`
  (`webhooks:endpoint`), `webhooks.replay` (`webhooks:replay`) et
  `webhooks.deliveries` (`webhooks:read`), plus `WEBHOOKS_AGENT_TOOLS`.
- **CLI** : `raiton webhooks init`, `endpoint`, `replay`, `doctor`,
  `capabilities`, `generate` via `RaitonCommand`/`defineCli` et le binaire
  autonome `raiton-webhooks`. Sortie lisible et `--json`, codes de sortie
  `0` (succès), `1` (usage/refus/diagnostic) et `2` (prérequis/conflit),
  `--dry-run`, `--force` et confirmation pour les opérations
  destructrices/replay.
- **Studio** : `WEBHOOKS_STUDIO_RESOURCES` générées depuis les mêmes contrats
  CQRS.

## Implémentation livrée

| Zone | Fichiers |
|---|---|
| Types de domaine et capacités | `source/types.ts` |
| Configuration, validation, résolution des capacités | `source/config.ts` |
| Catalogue d'erreurs stable | `source/errors.ts`, `docs/errors.md`, `docs/errors.fr.md` |
| Contrat d'adaptateur, adaptateur mémoire, validation fail-closed | `source/adapters/memory.ts` |
| Noyau, runtime, audit/événements/hooks, helper event bus | `source/kernel.ts` |
| Endpoints et anti-SSRF | `source/services/endpoints.ts` |
| Abonnements et correspondance de filtres | `source/services/subscriptions.ts` |
| Signature HMAC, secrets, rotation, vérification | `source/services/signing.ts` |
| Livraison, retries, backoff, DLQ, gestion 410 | `source/services/delivery.ts` |
| Replay ciblé/plage avec garde/audit | `source/services/replay.ts` |
| Logs, stats et métriques | `source/services/logs.ts` |
| Événements de cycle de vie typés (`defineEvent`) | `source/events.ts` |
| Plugin Raiton, santé et diagnostic | `source/plugin.ts` |
| Baril Artifact Bridge | `source/artifacts.ts` |
| Contrats/handlers CQRS | `source/cqrs/` |
| REST, GraphQL, MCP, agents, Studio | `source/controllers/`, `source/graphql/`, `source/mcp/`, `source/agents/`, `source/studio/` |
| Processeurs de queues, scheduler, plan de jobs | `source/jobs.ts` |
| Contrats HTTP schema-first | `source/http/contracts.ts` |
| Modèle ORM-agnostique, SQL et générateur | `source/persistence/` |
| Service CLI, commandes, binaire | `source/cli/`, `source/commands/`, `source/bin/` |
| Décorateurs (`@WebhookEvent`, `@WebhookSecret`) | `source/decorators.ts` |

### Hooks

`WebhooksHooks` optionnel peut chiffrer le matériel de signature et signer des
charges via `@raiton/vault`, transmettre les preuves d'audit à
`@raiton/compliance`, alerter les opérateurs via `@raiton/notify` et exposer
des ressources d'agents via `@raiton/agents`. Les pairs optionnels ne sont
jamais importés statiquement et un hook en échec ne casse jamais la livraison
ni la cohérence de l'audit.

### Jobs

`planWebhooksJobs(config)` filtre les descripteurs de jobs par capacité
active : retries de livraison (`webhooks.delivery.retry`), balayage DLQ
(`webhooks.delivery.dlq-sweep`), rappel de rotation de secret
(`webhooks.secret.rotation-reminder`) et rétention des logs
(`webhooks.logs.retention`), chacun avec clé de déduplication, retries et
drapeau DLQ.

## Documentation

- [Démarrage rapide et vue d'ensemble](./README.fr.md) (ce fichier)
- [Catalogue d'erreurs](./docs/errors.fr.md) — [English](./docs/errors.md)
- [Résumé agents](./llms.txt) et [AGENTS.md](./AGENTS.md)

## Tests

```bash
bun install
bun run typecheck
bun test tests
```

La suite déterministe utilise une horloge injectée, `MemoryWebhooksAdapter` et
un transport factice : aucun appel réseau et aucun vrai secret.

## Modes de déploiement

- **Mono-processus / tests** : `MemoryWebhooksAdapter` avec horloge et transport
  injectables.
- **Production** : adaptateur ORM généré (`raiton webhooks generate --orm ...`)
  lié à votre client ORM, queues hôtes `webhooks-delivery` et
  `webhooks-maintenance`, et scheduler de maintenance.
- **Multi-tenant** : `multiTenant: true` ; le tenant est toujours résolu côté
  serveur et les ressources absentes, inconnues ou étrangères produisent le
  même refus.

## Principes

- Noyau ORM-agnostique ; aucun client de base de données concret ni module
  optionnel `@raiton/*` importé statiquement.
- Validation fail-closed de la configuration, des secrets et de l'adaptateur.
- Aucun secret dans les logs, événements, audits, listes ou snapshots.
- Un handler CQRS par action ; toutes les surfaces délèguent aux mêmes services.
- Documentation bilingue : anglais par défaut (`README.md`, `docs/*.md`) et
  français (`README.fr.md`, `docs/*.fr.md`).

## Licence

MIT

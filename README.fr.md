# @raiton/webhooks — Webhooks

[English](./README.md) | **Français**

> Endpoints, abonnements, signature HMAC, retries/DLQ, replay et logs.

**Famille** : Application Services & DX  
**Framework cible** : Raiton `6.22.0-beta.48`

## Rôle

`@raiton/webhooks` fournit les webhooks sortants : gestion des endpoints et abonnements, signature HMAC, livraison avec retries et DLQ, replay, journal de livraison et observabilité. Il consomme les événements métier Raiton et s'appuie sur `@raiton/vault` pour les secrets de signature.

## Capacités

| Capacité | Description | Dépend de |
|---|---|---|
| `endpoints` | Endpoints clients, URLs, statut, vérification et propriétaire. | — |
| `subscriptions` | Abonnements par type d'événement, filtre et version de schéma. | endpoints |
| `signing` | Signature HMAC, rotation de secret et vérification côté client. | endpoints |
| `delivery` | Livraison, retries, backoff, timeout, DLQ et idempotence. | subscriptions |
| `replay` | Rejeu d'une livraison ou d'une plage d'événements avec garde. | delivery |
| `logs` | Journal des tentatives, réponses, latences et erreurs. | delivery |

## Surfaces

- **REST** : routes générées depuis les contrats schema-first.
- **GraphQL** : surface optionnelle déléguée aux mêmes handlers et gardes.
- **MCP** : `webhooks.endpoint`, `webhooks.replay`, `webhooks.deliveries`.
- **CLI** : `raiton webhooks init`, `raiton webhooks endpoint`, `raiton webhooks replay`, `raiton webhooks doctor`.
- **Studio** : ressources d'administration générées depuis les contrats.

## Dépendances

- **Raiton** : events, queues, outbox, observabilité.
- **`@raiton/vault`** : secrets de signature et rotation.
- **`@raiton/auth`** : propriétaires, tenants et scopes.
- **`@raiton/compliance`** : rétention des logs et preuves.
- **`@raiton/studio`** : inspection et replay.

## Standard « Raiton Bolt 2026 »

- [x] Capacités activables et configuration validée.
- [x] Contrat d'adaptateur + in-memory + génération ORM.
- [x] Contrats schema-first → REST, OpenAPI, client, MCP, structured outputs.
- [x] CQRS, événements, files, outbox et idempotence.
- [x] CLI, diagnostic, migrations et ressources Studio.
- [x] Hooks vault, compliance et IA.
- [x] Documentation FR/EN, tests et snapshots de contrats.

## Démarrer avec SpecKit

> Le scaffold `.specify/` et les skills `.agents/skills/` sont mutualisés depuis `raiton-auth`. Copier ces dossiers dans le module (ou exécuter SpecKit depuis le dépôt du module) avant de lancer les commandes.

```bash
# Depuis le dossier du module
$speckit-clarify specs/001-webhooks-foundation/spec.md
$speckit-plan specs/001-webhooks-foundation/spec.md
$speckit-tasks specs/001-webhooks-foundation/spec.md
```

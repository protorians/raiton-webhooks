# Catalogue d'erreurs

[English](./errors.md) | **Français**

Toute erreur publique est une `WebhooksError` portant un `code` stable, un
`status` HTTP, un message français par défaut, une `docsUrl` actionnable et des
`details` optionnels. Les réponses d'erreur ne contiennent jamais de secret ni
de donnée personnelle.

| Code | HTTP | Signification | Remédiation |
|---|---|---|---|
| `WEBHOOKS_CONFIG_INVALID` | 500 | Configuration invalide ou valeur hors bornes. | Corrigez les champs listés dans `details.issues` de `raiton-webhooks.config.json`. |
| `WEBHOOKS_CAPABILITY_UNKNOWN` | 500 | Nom, code ou alias de capacité inconnu. | Utilisez `foundation`, `endpoints`, `subscriptions`, `signing`, `delivery`, `replay` ou `logs`. |
| `WEBHOOKS_CAPABILITY_DEPENDENCY` | 500 | Une dépendance de capacité est manquante. | Activez la dépendance (par exemple `endpoints` pour `signing`) ou retirez la capacité. |
| `WEBHOOKS_CAPABILITY_DISABLED` | 403 | La capacité n'est pas active dans cette installation. | Activez-la en configuration ou laissez-la désactivée. |
| `WEBHOOKS_SECRET_MISSING` | 500 | Secret de signature/chiffrement ou secret d'endpoint absent. | Définissez `WEBHOOKS_SIGNING_KEY` et `WEBHOOKS_ENCRYPTION_KEY`, créez ou faites tourner un secret d'endpoint. |
| `WEBHOOKS_ADAPTER_MISSING` | 500 | Aucun adaptateur de persistance ou runtime n'est configuré. | Montez `WebhooksPlugin`, appelez `setWebhooksAdapter()` ou `WebhooksRuntime.configure()`. |
| `WEBHOOKS_ADAPTER_INCOMPLETE` | 500 | L'adaptateur ne couvre pas toutes les opérations ou capacités. | Implémentez les opérations listées dans `details.missing` ou régénérez l'adaptateur. |
| `WEBHOOKS_ENDPOINT_INVALID` | 422 | L'entrée endpoint est invalide (URL, propriétaire, statut, politique). | Corrigez le champ indiqué dans `details.field`. |
| `WEBHOOKS_ENDPOINT_NOT_FOUND` | 404 | Endpoint introuvable ou appartenant à un autre tenant. | Vérifiez l'identifiant et la frontière de tenant. |
| `WEBHOOKS_ENDPOINT_DISABLED` | 409 | L'endpoint est désactivé. | Réactivez et vérifiez l'endpoint avant livraison ou rejeu. |
| `WEBHOOKS_SSRF_BLOCKED` | 403 | L'URL cible est refusée par la politique anti-SSRF. | Utilisez une URL HTTPS publique ou ajustez explicitement `ssrf.allowlist`/`ssrf.allowHttp`. |
| `WEBHOOKS_SUBSCRIPTION_INVALID` | 422 | L'abonnement est invalide (types d'événements, filtre). | Fournissez au moins un type d'événement ou `*` et un objet filtre valide. |
| `WEBHOOKS_SUBSCRIPTION_NOT_FOUND` | 404 | Abonnement introuvable ou appartenant à un autre tenant. | Vérifiez l'identifiant et la frontière de tenant. |
| `WEBHOOKS_SECRET_NOT_FOUND` | 404 | Secret de signature introuvable ou appartenant à un autre tenant. | Listez les secrets de l'endpoint et vérifiez l'identifiant. |
| `WEBHOOKS_SECRET_CONFLICT` | 409 | Un secret de signature actif existe déjà pour cet endpoint. | Utilisez la rotation de secret pour remplacer le secret actif. |
| `WEBHOOKS_DELIVERY_NOT_FOUND` | 404 | Livraison introuvable ou appartenant à un autre tenant. | Vérifiez l'identifiant de livraison. |
| `WEBHOOKS_DELIVERY_INVALID` | 422 | La requête d'ingestion d'événement est invalide. | Fournissez un type d'événement et une charge utile sous `quotas.maxPayloadBytes`. |
| `WEBHOOKS_REPLAY_NOT_FOUND` | 404 | Rejeu introuvable ou appartenant à un autre tenant. | Vérifiez l'identifiant de rejeu. |
| `WEBHOOKS_REPLAY_GUARD_REQUIRED` | 422 | Le rejeu exige une confirmation explicite. | Passez `confirm: true`, `guard: "confirm"` ou `--confirm` en CLI. |
| `WEBHOOKS_REPLAY_LIMIT` | 422 | La plage ou le nombre de livraisons à rejouer dépasse la limite. | Réduisez la plage ou augmentez `replay.maxDeliveriesPerRequest` / `replay.maxRangeDays`. |
| `WEBHOOKS_REPLAY_REFUSED` | 409 | Rejeu refusé (endpoint désactivé, abonnement désactivé, cible indisponible). | Réactivez et vérifiez l'endpoint/l'abonnement avant de rejouer. |
| `WEBHOOKS_SIGNATURE_INVALID` | 401 | Signature ou horodatage de webhook invalide. | Vérifiez le corps brut, les en-têtes, le secret et la tolérance d'horodatage. |
| `WEBHOOKS_QUOTA_EXCEEDED` | 429 | Un quota est atteint (`endpoints`, `subscriptions`, `deliveries`, `replay`, `payload`). | Attendez la période suivante ou augmentez la valeur `quotas.*` correspondante. |
| `WEBHOOKS_TENANT_FORBIDDEN` | 403 | Tenant absent ou incohérent en mode multi-tenant. | Résolvez le tenant côté serveur depuis le contexte authentifié. |
| `WEBHOOKS_PERMISSION_DENIED` | 403 | L'appelant n'est pas autorisé à effectuer l'action. | Accordez le scope requis (`webhooks:*`) et authentifiez-vous. |
| `WEBHOOKS_RATE_LIMITED` | 429 | Trop de requêtes. | Réessayez après la fenêtre annoncée. |
| `WEBHOOKS_VALIDATION_FAILED` | 422 | La requête est invalide. | Corrigez les champs listés dans `details`. |
| `WEBHOOKS_IDEMPOTENCY_CONFLICT` | 409 | L'opération entre en conflit avec l'état ou la clé existante. | Utilisez une nouvelle clé ou inspectez l'enregistrement existant (`--force` pour écraser la config). |
| `WEBHOOKS_QUEUE_UNAVAILABLE` | 503 | La file hôte requise est indisponible. | Rétablissez le runtime de queues Raiton et réessayez. |
| `WEBHOOKS_NOT_IMPLEMENTED` | 501 | Opération non implémentée. | Vérifiez la matrice de capacités courante. |

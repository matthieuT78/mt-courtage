# Abonnements & facturation

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `subscriptions` (⚠️ le plan `agence` est déclaré mais rejeté par les deux validateurs de plan — lire avant toute évolution de cette table/type), précédent de dérive à 3 sources sur la limite `landlord_15`.

`lib/billingPlans.ts` (122 lignes), `lib/permissions.ts`/`serverPermissions.ts` (déjà référencés), `lib/useCheckout.ts` (47 lignes), `pages/api/billing/{create-checkout-session,create-portal-session,stripe-webhook,preview-plan-change}.ts`.

## Les 3 plans réellement vendables

| id | Nom marketing | Prix | Limite |
|---|---|---|---|
| `landlord_5` | lokt·one | 6,90 €/mois (69 €/an) | 2 logements actifs |
| `landlord_15` | lokt·plus | 11,90 €/mois (119 €/an) | 15 logements actifs |
| `landlord_unlimited` | "Pro / agence" | pas de prix fixé (`monthlyPrice: null`) | "Module en préparation" |

**`landlord_unlimited` n'est pas réellement vendable aujourd'hui** (`limitLabel` l'indique explicitement) — cohérent avec la décision déjà documentée ailleurs (migration `20261116090000`, [docs/00-data-model.md](00-data-model.md)) de ne pas resserrer `landlord_15` faute d'alternative Pro/agence vendable.

**Piège de nommage à connaître** : l'id `landlord_5` ne limite plus à 5 logements mais à **2** (`limitLabel: "Jusqu'à 2 logements actifs"`, confirmé dans `landlord_property_limit_for_user()` côté serveur) — nom hérité d'un ancien repricing, jamais renommé. Ne pas déduire la limite réelle du nom de l'id.

**Un 6e plan existe dans le type mais pas dans cette liste** : `agence` (distinct de `landlord_unlimited`, voir le gap ⚠️ dans `00-data-model.md`) — pas de prix, pas de checkout, pas accepté par les validateurs de plan. Ne pas confondre avec le libellé marketing "Pro / agence" de `landlord_unlimited`, qui est un plan différent.

## Checkout : redirection avec le plan préservé si pas connecté

`useCheckout().startCheckout(planId, billing)` : si pas de session, redirige vers `/mon-compte?mode=register&redirect=/mon-compte/abonnement?plan=...&billing=...` — passe par `safeRedirect()` ([docs/01-auth-onboarding.md](01-auth-onboarding.md)) côté page de connexion, donc le plan choisi avant inscription n'est pas perdu. Si connecté, appelle `create-checkout-session` et redirige vers l'URL Stripe retournée.

## Résolution plan ↔ prix Stripe

`getStripePriceId(planId, billing)` : cherche d'abord une clé d'env spécifique à l'intervalle (`monthlyEnvPriceKey`/`yearlyEnvPriceKey`), sinon replie sur `envPriceKey` générique (toujours mensuel dans ce cas). `getPlanFromStripePrice(priceId)` fait l'inverse (utilisé par le webhook pour savoir quel plan appliquer à partir du `price_id` Stripe reçu).

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `pages/api/billing/create-checkout-session.ts` | création de la session Stripe Checkout |
| `pages/api/billing/create-portal-session.ts` | portail client Stripe (gestion/résiliation) |
| `pages/api/billing/stripe-webhook.ts` | source de vérité pour `subscriptions` (plan, statut, dates) + parrainage ([docs/06-parrainage.md](06-parrainage.md)) |
| `pages/api/billing/preview-plan-change.ts` | aperçu avant changement de plan (prorata ?), pas creusé ici |

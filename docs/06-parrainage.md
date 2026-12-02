# Parrainage

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `subscriptions`/`profiles` (nouveaux champs `referral_code`, `referred_by`, `referral_rewarded_at`, `referral_reward_pending_since` — à ajouter si une autre section les touche un jour).

`pages/parrainage.tsx` (189 lignes, page dédiée) + `components/landlord/ReferralCard.tsx` (161) + `ReferralBanner.tsx` (22, cockpit) + `pages/api/referral/stats.ts`. Récompense : 3 mois à -50% pour le parrain et le filleul, une fois le filleul abonné.

## 3 bugs réels déjà trouvés et corrigés (2026-09-30), tous documentés en migration

1. **`referral_code` jamais écrit par le code applicatif** — tout nouveau profil se retrouvait avec `referral_code = null`, cassant silencieusement la récompense (le webhook Stripe cherche le parrain via `referral_code = referred_by`, introuvable si vide) — **alors que le lien affiché côté client avait l'air parfaitement valide** (dérivé de l'UUID, jamais vérifié contre la vraie colonne). Corrigé par un trigger `set_referral_code()` à l'insertion + backfill des profils orphelins.
2. **Stats jamais affichées (RLS)** — `ReferralCard.tsx` interrogeait directement `profiles` côté client pour compter les filleuls ; RLS bloque la lecture de la fiche d'un autre utilisateur même via ce filtre → "0 filleul" affiché en permanence, quelle que soit la réalité. Corrigé par `pages/api/referral/stats.ts`, qui passe par le service role.
3. **Récompense du parrain jamais appliquée s'il n'avait pas d'abonnement actif au bon moment** — `applyReferralReward()` cherchait un abonnement Stripe actif pour y appliquer le coupon et abandonnait silencieusement sinon, sans rattrapage. Corrigé par `referral_reward_pending_since` : si le parrain n'a pas d'abonnement actif au moment où son filleul souscrit, la récompense est mémorisée et appliquée automatiquement la prochaine fois que **ce parrain** souscrit (`applyPendingParrainReward()`, vérifiée à chaque événement de souscription Stripe, pas seulement pour les filleuls).

## Mécanisme (webhook Stripe, `pages/api/billing/stripe-webhook.ts`)

À chaque souscription réussie, deux fonctions tournent pour l'utilisateur qui vient de s'abonner — il peut être filleul (`applyReferralReward`) et/ou parrain avec une récompense en attente (`applyPendingParrainReward`), les deux sont vérifiées systématiquement :
- `applyReferralReward(filleulUserId, subscriptionId)` : idempotent (vérifie `referral_rewarded_at`), trouve le parrain via `referral_code = referred_by`, applique le coupon si le parrain a un abonnement actif, sinon pose `referral_reward_pending_since`.
- `applyPendingParrainReward(userId, subscriptionId)` : si l'utilisateur qui s'abonne a une récompense en attente comme parrain, applique le coupon maintenant.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `pages/api/referral/stats.ts` | compteur de filleuls, contourne RLS via service role |
| `pages/api/billing/stripe-webhook.ts` | `applyReferralReward`/`applyPendingParrainReward` |
| `supabase/migrations/20260930090000_referral_code_autogenerate.sql` | fix bug 1 |
| `supabase/migrations/20260930100000_referral_pending_reward.sql` | fix bug 3 |

# Cockpit bailleur — onglet Performance (lokt·plus)

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `transactions` (`performanceCalc.ts`, correctement utilisé ici — c'est l'un des 2 fichiers pour lesquels ce module existe), `leases` (✅ 6e occurrence du piège reconduction tacite trouvée et corrigée ici, `computeOccupancySignals()`), `subscriptions` (`canUsePerformance`, gating premium déjà documenté côté shell).

`components/landlord/sections/SectionPerformance.tsx` (2547 lignes). Fonctionnalité premium (lokt·plus) : rendement, cash-flow, coaching par bien, simulateur de renégociation de crédit.

## ✅ Correctif appliqué le 2026-12-01, consolidé le 2026-12-02 : `computeOccupancySignals()`

Calculait les jours de vacance (`vacancyDays12m`) à partir de `lease.end >= now` brut — un bail actif en reconduction tacite passé son terme d'origine était compté comme vacant, risquant d'afficher à un bailleur un encart "Vacance : X jours → Y€ perdus" pour un logement en réalité occupé. Corrigé le 2026-12-01 avec `computeLeaseWatchInfo().renewalEnabled` en inline (même principe que les 5 autres correctifs du même jour), puis consolidé le 2026-12-02 : appelle maintenant `isLeaseActiveOn()` (`lib/landlord/leaseRenewal.ts`) au lieu de son propre drapeau `stillRenewing` — voir `00-data-model.md`. Au passage : une condition sur `lease.status !== "terminated"` ne correspondait à aucune valeur de statut réellement utilisée (`"ended"` est la vraie valeur) — corrigée en même temps, sans effet fonctionnel préalable (condition inerte).

## Le système de coaching par bien (`actionsFor` / `decisionFor`)

Pour chaque bien, une ligne `PropertyRow` (cashflow, `netYield`, loyer attendu, vacance 12 mois, taux de rotation) alimente deux fonctions :
- `actionsFor(row, referenceRates)` — génère des `FriendlyAction` concrètes selon des seuils de cashflow (ex. `< -300€/mois` → action "trop négatif pour durer" ; `>= 250€/mois` → suggestions de fructification). Inclut les optimisations de renégociation de crédit.
- `decisionFor(row)` — verdict global (ex. `cashflow >= 150 ET netYield >= 3.5%` → signal positif).

Seuils codés en dur dans ces deux fonctions — à ajuster avec prudence si on retouche la logique de coaching, ils sont le cœur de la valeur perçue de l'abonnement premium.

## Simulateur de renégociation de crédit

`buildLoanScenario()` compare le prêt actuel à un scénario basé sur les **taux de marché réels**, récupérés via `fetch("/api/donnees?section=taux_credit_immobilier")` au montage (`referenceRates`, type `RateBucket` : durée, taux moyen/bas/haut). `closestRateBucket()` sélectionne le palier de durée le plus proche de la durée restante du prêt. S'appuie sur `lib/landlord/loanAmortization.ts` (seule source de vérité pour l'amortissement, voir [docs/02g-finance.md](02g-finance.md)) pour chiffrer l'économie/le coût réel du scénario.

**Point à vérifier si on retouche ceci** : `/api/donnees` est un endpoint de données de référence partagé (market rates, probablement aussi DVF/prix m² ailleurs dans le produit) — pas encore documenté comme domaine à part entière. À cataloguer si on le retouche.

## IRL (révision annuelle du loyer)

`irlLateness()` détecte un retard de révision IRL par rapport à la dernière date anniversaire du bail (`lastLeaseAnniversary()`). Alimente probablement les alertes de coaching — lien avec `SectionRevision.tsx` (pas encore documenté) à confirmer.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/performanceCalc.ts` | classification revenu/dépense (voir `00-data-model.md`) |
| `lib/landlord/loanAmortization.ts` | tableau d'amortissement, utilisé par le simulateur de renégociation |
| `lib/landlord/archiveFilters.ts` | `isActivePropertyLike`/`isSelectableLeaseLike` — utilisés correctement ici |
| `pages/api/donnees` (`section=taux_credit_immobilier`) | taux de marché réels, pas encore documenté comme domaine |

# Cockpit bailleur — onglet Alertes

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `leases` (✅ confirmation d'un incident réel déjà corrigé ailleurs, qui valide tout le travail fait aujourd'hui sur ce même piège), `subscriptions` (`planAllowsLandlordAlert`).

`components/landlord/sections/SectionAlertes.tsx` (406 lignes) + `pages/api/cron/landlord-alerts.ts` (le vrai moteur).

## Résout le chevauchement laissé en suspens depuis le Dashboard : il n'y en a pas

Question ouverte depuis [docs/02b-dashboard-home.md](02b-dashboard-home.md) : ce fichier duplique-t-il le moteur `priorityActions` du Dashboard ? **Non — ce sont deux choses différentes :**

- **`SectionAlertes.tsx`** n'est **pas** un flux d'alertes — c'est un écran de **préférences** : 15 types d'alertes email possibles (`ALERTS`, groupées en 4 catégories — Paiements/loyers, Baux/documents, Données manquantes, Dépôt de garantie), chacune avec son calendrier de relance, que le bailleur active/désactive (`LandlordAlertPreferences`), gaté par plan (`planAllowsLandlordAlert`).
- Le calcul et l'envoi réel se font dans le **cron** `pages/api/cron/landlord-alerts.ts`, complètement séparé du moteur `priorityActions` (temps réel, dans le navigateur, cartes actionnables) du Dashboard.

Aucune duplication de règles entre les deux — juste deux systèmes différents (préférences email asynchrones vs cartes live), sans recouvrement direct constaté.

## ✅ Confirmation précieuse : le bug corrigé aujourd'hui avait déjà un précédent réel ici

`landlord-alerts.ts` gère deux types d'alerte directement liés à la fin de bail : `expired_active_lease` ("Bail expiré encore actif") et `lease_end` ("Bail bientôt à échéance"). Le code utilise déjà `computeLeaseWatchInfo()` pour calculer `effectiveEnd`, avec ce commentaire explicite :

> "`end_date` en base reste figé sur la date de fin d'origine : une reconduction tacite ne l'avance jamais. Pour un bail actif, recalculer l'échéance réelle du cycle en cours — sinon un bail qui se reconduit tout seul sans action du bailleur se retrouve alerté 'expiré' ou 'bientôt à échéance' indéfiniment (**incident réel constaté : 7 relances hebdo envoyées à tort**)."

**C'est la confirmation, par un incident réel déjà survenu et déjà corrigé ailleurs dans le code, que la classe de bug trouvée et corrigée aujourd'hui (6 occurrences, cf. `00-data-model.md`) n'était pas hypothétique.** Ce fichier est la référence à suivre pour tout futur calcul de date de fin de bail — avec `SectionBaux.tsx` ([docs/02d-baux.md](02d-baux.md)), ce sont les deux implémentations correctes connues à ce jour.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlordAlertPreferences.ts` | clés de préférence, gating par plan |
| `pages/api/cron/landlord-alerts.ts` | calcul et envoi réel des 15 types d'alerte |

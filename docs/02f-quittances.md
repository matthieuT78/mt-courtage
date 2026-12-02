# Cockpit bailleur — onglet Quittances

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `leases` (✅ bug corrigé le 2026-12-01 : `getLeaseRentPeriod()` et `isLeaseExpectedForMonth()` cassaient silencieusement quittances/relances pour tout bail en reconduction tacite ayant dépassé sa date de fin d'origine — lire l'entrée pour le détail du correctif avant toute nouvelle modification de ce fichier), `subscriptions` (gating client de la quittance automatique).

`components/landlord/sections/SectionQuittances.tsx` (2485 lignes). Génération et suivi des quittances, relances de paiement.

## ✅ Bug corrigé le 2026-12-01 (le plus sérieux trouvé dans cet audit)

Voir le détail complet dans `00-data-model.md` (entrée `leases`). Résumé : pour un bail `furnished_primary`/`empty_primary`/`professional` (les 3 types à reconduction tacite), une fois son `end_date` d'origine dépassée — ce qui est le cours normal des choses si le locataire reste, pas un cas limite — `getLeaseRentPeriod()` retournait `null` et `isLeaseExpectedForMonth()` excluait le bail, **silencieusement**. Pas de quittance, pas de relance, montant à 0€ affiché, sans erreur visible nulle part. Confirmé par traçage de calcul concret puis par un test d'exécution réel sur les modules compilés. Corrigé le 2026-12-01 dans `lib/rentPeriod.ts` (racine commune) + les deux copies de `isLeaseExpectedForMonth()` (`useLandlordDashboard.ts`, `SectionQuittances.tsx`). Consolidé le 2026-12-02 : les deux `isLeaseExpectedForMonth()` délèguent maintenant leur fenêtre de dates à `getLeaseRentPeriod()` au lieu de la réimplémenter (restent deux fonctions séparées pour leurs différences réelles de filtre de statut et `tracking_from_date` — voir `00-data-model.md`).

## Fonctionnement normal (le bug ci-dessus est corrigé, cette description reste valable)

- `scheduleForPeriod()` calcule échéance + date de génération (J+2) selon `payment_type` : `terme_a_echoir` (loyer dû pendant la période qu'il couvre) vs `terme_echu` (dû après, décalé d'un mois — avec replafonnement sur la longueur du mois cible pour éviter qu'un "dû le 31" déborde sur un mois plus court).
- S'appuie sur `getLeasePaymentDueDate()` (`lib/rentSchedule.ts`), lui-même bâti sur `getLeaseRentPeriod()` — donc également affecté par le bug ci-dessus.
- Relances (`ReminderSetting`, `ReminderDraft`) : canal configurable par bail (`email` / `messaging` / `both`), déclenchement manuel ou automatique (`trigger_type`), historisé (`ReminderSend`).
- `canSnoozeReceiptTask()` — une tâche de quittance peut être reportée, pas seulement traitée ou ignorée.

## Workflow quittance automatique (rappel)

Déjà documenté côté `SectionBaux.tsx` ([docs/02d-baux.md](02d-baux.md)) : trois modes (Automatique validé / Manuel / Géré par agence), le premier gaté par `canUseReceiptAutomation` (plan). `SectionQuittances.tsx` est l'endroit où les quittances générées (automatiquement ou manuellement) sont effectivement listées, téléchargées (PDF), renvoyées.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/rentPeriod.ts` | `getLeaseRentPeriod()` — **racine du bug, corrigée** ; calcule le prorata d'une période de loyer |
| `lib/rentSchedule.ts` | `getLeasePaymentDueDate()` — date d'échéance, dépend de `rentPeriod.ts` (bénéficie du correctif sans modification propre) |
| `pages/api/cron/rent-reminders.ts` | relances automatiques — bénéficie du correctif |
| `pages/api/cron/tenant-payment-reminders.ts` | relances côté locataire — bénéficie du correctif |
| `pages/api/cron/free-plan-quittance-reminder.ts` | relance quittance plan gratuit — bénéficie du correctif |
| `pages/api/cron/landlord-alerts.ts` | alertes bailleur — bénéficie du correctif |
| `pages/api/deposits/unpaid-summary.ts` | résumé dépôts impayés — bénéficie du correctif |

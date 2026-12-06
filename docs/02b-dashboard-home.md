# Cockpit bailleur — onglet Dashboard / accueil

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `leases` (✅ `isLeaseCurrent()` consolidée le 2026-12-02 : appelle maintenant `isLeaseActiveOn()` partagé — voir `00-data-model.md`), `properties`/`tenants` (⚠️ divergence connue avec `onboardingStatus.ts`, pas avec ce fichier qui utilise bien `archiveFilters.ts`).

`components/landlord/sections/SectionDashboard.tsx` (2660 lignes). C'est l'écran d'accueil du cockpit — pas un domaine métier en soi, mais un agrégateur qui pioche dans presque tous les autres domaines pour produire une vue d'ensemble. Documentation volontairement à l'altitude "quels panneaux, quelles dépendances, quels pièges" plutôt qu'un détail ligne à ligne vu le volume.

## Panneaux produits (liste des principaux `useMemo`)

- **Bannière de mise en route** (`onboarding`, `shouldHideOnboarding`) — réutilise `computeOnboardingStatus()` (section 1), peut être masquée manuellement par l'utilisateur (`dismissedKey` en storage local).
- **Snapshot d'occupation** (`occupancySnapshot`, `occupancyDaysForWindow`) — jours occupés sur une fenêtre, basé sur `isLeaseUsable`/`isLeaseCurrent` (voir piège ci-dessus dans `00-data-model.md`).
- **Série comptable mensuelle** (`accountingMonths`, `accountingSeries`, `accountingTotals`) — mini P&L, s'appuie sur `lib/landlord/performanceCalc.ts` (`isReceivedIncome`, `isRecurringFlow` — pas encore documenté, lié à la future section Performance/Finance).
- **Cartes de loyer par bail** (`leaseCards`, `rentsToCollect`, `upcomingRents`, `upcomingTotal`, `nextDueDate`, `incompletePayments`) — s'appuie sur `lib/rentPeriod.ts` (`getLeaseRentPeriod`) et `lib/rentSchedule.ts` (`getLeasePaymentDueDate`), pas encore documentés (futurs domaines Quittances/Loyers).
- **Opportunités de renégociation de crédit** (`loanRenegotiationOpportunities`) — lié au futur domaine Finance.
- **Unités LMNP** (`lmnpUnits`) — utilise `lib/landlord/lmnpInventory.ts` (`isLmnpItemCompliant`, `lotRequiresLmnpInventory`, `propertyRequiresLmnpInventory`), pas encore documenté (futur domaine Inventaire LMNP).
- **Suggestions Loky du jour** (`getDailyLokySuggestions`) — pool de 12 suggestions textuelles, non cliquables (volontairement : "trop peu de chances qu'une suggestion générique corresponde exactement à ce que l'utilisateur veut faire"), rotation déterministe par jour de l'année (`dayOfYear % pool.length`) donc stable sur une session mais pas aléatoire.
- **Panneau de transition / départ locataire** (`TransitionPanel.tsx`, importé ici) — cf. l'historique du bug récurrent "deviner qui part au lieu de demander", déjà corrigé côté UI et côté assistant Loky. Pas encore documenté en détail (futur domaine dédié).
- **Bannière de parrainage** (`ReferralBanner.tsx`, importé ici).
- **Moteur d'actions prioritaires** (`priorityActions`, `snoozedActions`, `priorityActionGroups`) — voir ci-dessous, le bloc le plus dense de ce fichier (lignes ~1064–1501).

## Le moteur `priorityActions` (alertes du cockpit)

Génère une liste de cartes d'action (`tone`, `title`, `desc`, `cta`, `onClick` → `onNavigateDeep`) à partir de règles indépendantes parcourant `activeLeases`/`properties`/`tenants`. Exemples de règles identifiées : bail actif sans contrat généré (exclut les biens délégués `bail_edl`), dépôt de garantie non encaissé, email locataire/co-locataire qui ne délivre plus (`email_delivery_issues`, voir [docs/00-data-model.md](00-data-model.md)).

### ✅ 2026-12-06 : une règle peut dépendre d'un fetch asynchrone — pattern à part, pas dans le `useMemo`

Toutes les règles plus haut sont des calculs purement synchrones sur des props déjà chargées. La règle "email qui ne délivre plus" est la première à dépendre d'un appel serveur (`POST /api/landlord/email-health`, qui vérifie les adresses locataire/co-locataire des baux actifs contre `email_delivery_issues`). Plutôt que de rendre le `useMemo` de `priorityActions` lui-même asynchrone, le fetch vit dans son propre `useState`/`useEffect` (`bouncedEmails`, juste avant le `useMemo`), dont le résultat est simplement ajouté aux dépendances du `useMemo` — même pattern que `openPropertyEvents`/`eventsRefreshKey` un peu plus haut dans le fichier. Toute future règle qui dépend d'un appel réseau doit suivre ce même pattern, pas rendre `priorityActions` async.

Points de conception à connaître avant d'ajouter une règle :
- **Ne pas dupliquer l'information déjà couverte par la bannière de mise en route** — un commentaire explicite dans le code signale que ça a déjà produit deux cartes identiques à la suite par le passé (`onboardingIncomplete` n'est volontairement pas remonté en action séparée).
- **Regroupement visuel par bail** (`leaseId` sur chaque action) : deux alertes sur le même bail s'affichent comme une seule carte avec sous-lignes. Ne poser `leaseId` que quand l'alerte concerne sans ambiguïté un seul bail — jamais sur un total agrégé portant sur plusieurs baux.
- `singleLeaseIdForProperty()` ne rattache une alerte "bien" à un bail que s'il n'existe qu'**un seul** bail actif pour ce bien (ambiguïté sinon → pas de rattachement).
- Chaque action a un `onClick` qui route via `onNavigateDeep?.(section, params)` (cf. `navigateDeep` dans [docs/02-espace-bailleur-shell.md](02-espace-bailleur-shell.md)) — ne pas inventer un nouveau mécanisme de navigation pour une nouvelle règle.
- Les actions sont "snoozables" (`snoozedActions`, `alertSnoozeStorageKey`) — un utilisateur peut ignorer une alerte temporairement, stocké en storage local par clé utilisateur.
- **Toutes les actions ne tiennent pas** : `visibleActions.slice(0, 5)` tronque silencieusement au-delà de 5 cartes — pas de liste "voir plus", les actions en trop n'apparaissent nulle part (ni ici ni dans les snoozées). Risque de collision si plusieurs règles produisent beaucoup de cartes en même temps.

### ✅ 2026-12-06 : les dossiers `property_events` ne sont PAS dans `priorityActions` — section séparée, non tronquée

Une première version (2026-12-02) avait ajouté un ton `violet` directement dans `priorityActions` pour représenter les dossiers `property_events` ouverts/en cours. **Abandonnée** : avec plusieurs dossiers ouverts en même temps que d'autres alertes, certains disparaissaient silencieusement derrière `visibleActions.slice(0, 5)` — retour direct de l'utilisateur ("j'ai qu'une seule ligne pour plusieurs evenements"). `priorityActions` garde donc son type `tone` d'origine, `"red" | "amber" | "emerald" | "indigo"`, sans `violet`.

Les dossiers `property_events` ouverts/en cours sont désormais rendus dans un bloc "Dossiers en cours" entièrement séparé, juste après `priorityActionGroups`, chargé via `openPropertyEvents` (requête Supabase directe `property_events` où `status != 'ferme'`) et **jamais tronqué** — une ligne par événement, sans limite. **Volontairement aucun seuil d'âge** : l'objectif est de ne jamais perdre de vue un dossier déclaré, pas de trier par urgence — sinon le statut ne sert jamais à rien puisque personne ne revient le mettre à jour sans rappel.

Chaque ligne a deux zones cliquables indépendantes :
- Le corps de la ligne (titre + bien + date) → `onNavigateDeep?.("biens", { propertyId, lotId, openPropertyEventId })`, qui ouvre le panneau historique du bien **et** la modale d'édition de cet événement précis (titre, description, pièce jointe, lien Finance — tout reste éditable, pas seulement le statut).
- Un stepper à 3 pastilles (ouvert / en cours / fermé) **propre à chaque ligne** — l'étape courante en gras/surlignée, et cliquer n'importe quelle pastille saute **directement** à ce statut (`setPropertyEventStatus(ev.id, step.value)`, pas un simple "avancer d'un cran" comme dans la version abandonnée). Un `stopPropagation()` empêche ce clic de déclencher aussi l'ouverture de la modale.

### ✅ Résolu : pas de chevauchement avec l'onglet "Alertes"

Vérifié en documentant [docs/02n-alertes.md](02n-alertes.md) : `SectionAlertes.tsx` n'est pas un moteur de règles mais un écran de préférences pour les alertes **email** envoyées par le cron `landlord-alerts.ts` — complètement séparé de ce moteur `priorityActions`, qui lui ne produit que des cartes live dans le navigateur. Aucune règle dupliquée entre les deux constatée.

## Fichiers liés (pas encore documentés, référencés ici)

| Fichier | Rôle pressenti |
|---|---|
| `lib/landlord/performanceCalc.ts` | classification des flux financiers (reçu/récurrent) |
| `lib/rentPeriod.ts` | calcul de la période de loyer d'un bail |
| `lib/rentSchedule.ts` | date d'échéance de paiement d'un bail |
| `lib/landlord/lmnpInventory.ts` | conformité de l'inventaire LMNP par bien/lot |
| `lib/landlord/leaseRenewal.ts` | `computeLeaseWatchInfo()` — reconduction tacite (déjà référencé dans `00-data-model.md`) |

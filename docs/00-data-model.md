# Socle technique partagé — à lire avant toute modification touchant une entité listée ici

Ce fichier n'est pas un tour fonctionnel : c'est la carte des entités et fonctions **partagées entre plusieurs sections**. Objectif : avant de modifier une table, une colonne ou une fonction listée ici, savoir immédiatement qui d'autre en dépend, pour ne pas introduire de régression dans une section qu'on n'avait pas en tête.

**Protocole à suivre** :
1. Avant de changer le comportement, le type ou la valeur par défaut d'un champ listé ici → lire la liste des "Consommateurs" et vérifier l'invariant de chacun.
2. Avant d'ajouter un nouveau consommateur d'une entité déjà listée → ajouter une ligne dans sa liste "Consommateurs" ici, dans le même commit.
3. Si l'entité touchée n'est pas encore listée ici mais qu'elle est utilisée par ≥ 2 sections → l'ajouter à cette occasion, même si l'audit section par section n'y est pas encore arrivé.

---

## `subscriptions` (plan payant — gate presque toutes les fonctionnalités premium)

Colonnes clés : `user_id`, `plan`, `status`, `ends_at`, `updated_at`.

- `plan` ∈ `landlord_5`, `landlord_15`, `landlord_unlimited`, `agence` (type `Plan` dans `lib/permissions.ts` liste aussi `calc_blur`/`calc_full` — plans calculette publique, pas abonnement bailleur).
- `status` ∈ `active`, `trialing` (seules valeurs qui comptent comme "abonnement valide" ; tout le reste = pas de plan).
- Un compte gratuit n'a **aucune ligne** dans `subscriptions` — pas une ligne avec `plan = null`, pas de ligne du tout.

### ⚠️ Piège NULL (déjà rencontré, voir `enforce_lease_receipt_automation_plan`)

En SQL, `null not in (...)` vaut `NULL`, pas `TRUE`. Toute fonction qui lit `plan`/`status` via un `select ... into v_plan, v_status` sur un compte sans ligne `subscriptions` récupère `v_plan = NULL`. **Sans un `if v_plan is null then return false; end if;` explicite avant le `not in (...)`, le garde-fou est silencieusement court-circuité** et la fonction appelante (souvent un trigger qui doit bloquer une action) laisse passer des comptes gratuits.

**Toute nouvelle fonction SQL qui vérifie le plan d'un utilisateur via `subscriptions` DOIT commencer par ce garde `v_plan is null`.** Ne pas supposer que l'absence de ligne donnera un résultat "false" naturellement.

### Consommateurs connus

- `public.landlord_user_can_use_receipt_automation()` (migration `20260719130000`) — gate quittance/relance automatique.
- `enforce_property_active_limit` (`20260521_enforce_free_property_limit.sql`, `20260709150000`, `20261116090000` — plusieurs révisions du seuil) — limite de biens actifs selon le plan. **Compte uniquement les lignes `properties`, jamais `property_lots`** — voir le gap ⚠️ dans l'entrée `property_lots` ci-dessous.
- `enforce_tools_plan_server_side` (`20260803090000`) — gate les calculettes/outils réservés aux plans payants.
- Probablement d'autres triggers `enforce_*_plan` — à ajouter ici dès qu'on en touche un non listé.

### Précédent déjà vécu : dérive à 3 sources sur la limite de biens

La migration `20261116090000` documente un incident réel : le repricing du 2026-07-09 avait resserré la limite `landlord_15` à 5 en base, **sans mettre à jour ni `lib/permissions.ts` (resté à 15) ni `lib/billingPlans.ts`** (qui affichait toujours "15" dans l'UI) — un client payant voyait "15 logements" partout mais se faisait bloquer au 6e. Trois sources de vérité pour le même nombre (DB, `lib/permissions.ts`, `lib/billingPlans.ts`), aucune synchronisée. **Avant de changer une limite de plan, grep les trois.**

### Deux chemins de lecture du plan — ne pas les confondre

- **Côté serveur** (triggers SQL ci-dessus) : la vraie frontière de sécurité. S'applique même si le client est contourné.
- **Côté client** : `lib/subscriptions.ts` → `fetchEffectivePlan()` (lit `subscriptions` directement via le client Supabase, gère déjà correctement l'absence de ligne → `DEFAULT_LOGGED_IN_PLAN`) → `PermissionProvider` / `usePermissions()` (expose `plan`, `maxActiveLeases`, `canUsePerformance`, etc.) → consommé par `DashboardShell.tsx` pour afficher `LockedPremiumSection` (aperçu flouté + CTA) sur les onglets premium.

**Le gating client (`LockedPremiumSection`) est seulement de l'UX, jamais la sécurité.** Toute nouvelle fonctionnalité premium doit avoir son propre trigger/RLS côté serveur (comme `enforce_tools_plan_server_side`) — ne jamais considérer qu'un onglet caché côté client suffit à protéger la donnée ou l'action.

### ⚠️ Le plan `agence` est déclaré mais rejeté par les deux validateurs de plan (client ET serveur)

`Plan` (`lib/permissions.ts`) déclare 6 valeurs, dont `"agence"` ("espace agent immobilier"). Mais :
- `lib/subscriptions.ts` → `normalizePlan()` : liste blanche de 5 valeurs, **`"agence"` absent**. Un `subscriptions.plan = "agence"` donnerait `normalizePlan() → null` → repli silencieux sur `DEFAULT_LOGGED_IN_PLAN` (= `calc_full`, gratuit).
- `lib/serverPermissions.ts` → `isPlan()` : même liste de 5 valeurs, **même absence**. Même repli côté serveur dans `getServerUserPlan()`.

**Si ce plan est un jour réellement attribué à un utilisateur (manuellement ou via un futur parcours agence), il serait traité comme un compte gratuit partout dans l'app, sans erreur visible.** Pas de preuve trouvée qu'un compte réel a ce plan aujourd'hui (aucun parcours de checkout dans `lib/billingPlans.ts`/`create-checkout-session.ts` ne l'assigne) — probablement de la scaffolding pour un futur produit agence, pas un bug actif. À corriger (ajouter `"agence"` aux deux listes) avant de l'utiliser pour de vrai.

### Consommateurs connus (suite, côté client)

- `lib/subscriptions.ts` → `fetchEffectivePlan()`
- `components/PermissionProvider.tsx` → `usePermissions()`
- `components/landlord/DashboardShell.tsx` → `lockedSection` (memo qui décide quel onglet afficher verrouillé selon `canUsePerformance` etc.)
- `components/landlord/LockedPremiumSection.tsx` → UI de verrouillage (pas de logique de plan elle-même, reçoit la config en props)
- `components/landlord/sections/SectionBaux.tsx` → `canUseReceiptAutomation` (gate le choix "Automatique validé" dans le `WorkflowChoice` quittance — contrepartie client du trigger `landlord_user_can_use_receipt_automation()` déjà listé ci-dessus)

---

## `useLandlordDashboard()` — hook central de données du cockpit bailleur

`lib/landlord/useLandlordDashboard.ts` (745 lignes). Ce n'est pas une table, mais c'est **le point de passage obligé le plus partagé de tout l'espace bailleur** : un seul hook, appelé une fois dans `pages/espace-bailleur.tsx`, dont le résultat (`d`) est spread (`{...d}`) dans `DashboardShell`, qui le repasse à quasiment tous les `SectionXxx.tsx` (biens, locataires, baux, quittances, finance, performance, inventaire, candidatures...).

Champs exposés (liste non exhaustive, à compléter au fil des sections) : `properties`, `propertyLots`, `photos`, `propertyFinance`, `tenants`, `tenantById` (Map), `leases`, `payments`, `receipts`, `leaseIdsWithContract`, `leaseContractGeneratedAtByLease`, `receiptSnoozeKeys`, `loading`, `error`, `checkingAuth`, `user`/`userId`, `refresh()`.

### ⚠️ Conséquence d'un changement ici : rayon d'effet maximal

**Renommer, retyper ou changer la sémantique d'un champ retourné par ce hook a un impact sur toutes les sections qui le consomment, pas seulement celle qu'on modifie.** Avant de toucher ce fichier : `grep` le nom du champ dans `components/landlord/DashboardShell.tsx` et dans tous les `components/landlord/sections/Section*.tsx` pour lister les consommateurs réels avant de changer sa forme.

### Nuance supplémentaire sur `leases.status` (vient compléter l'entrée `leases` ci-dessus)

`isLeaseExpectedForMonth()` (dans ce même fichier) encode une sémantique de statut utilisée pour décider si un bail doit apparaître dans les alertes/calculs d'un mois donné :
- `draft` → jamais attendu.
- `archived`/`ended` → attendu seulement sur les mois compris dans sa période active (jamais dans le futur), et seulement s'il a un `end_date` (sinon exclu).
- sinon → attendu si `active`, `ended`, `archived`, ou pas de statut du tout mais un `start_date` renseigné.

C'est un exemple de plus de la règle déjà posée dans l'entrée `leases` : **ne jamais traiter le statut d'un bail par une comparaison de date seule** — toujours passer par une fonction dédiée qui connaît ces cas limites.

### Consommateurs connus

- `pages/espace-bailleur.tsx`
- `components/landlord/DashboardShell.tsx` (spread vers tous les `SectionXxx.tsx` actifs)

### ✅ Consolidation 2026-12-02 : "ce bail est-il actif ?" a maintenant une source unique

Historique (pour mémoire) : jusqu'au 2026-12-02, au moins 4 implémentations indépendantes de cette question coexistaient, dont une dupliquée verbatim dans 2 fichiers (`isLeaseCurrent()` dans `SectionDashboard.tsx` ET `SectionBiens.tsx`). Chacune a d'abord été corrigée séparément pour le piège de reconduction tacite (2026-12-01), puis fusionnée :

| Fonction | Fichier(s) avant consolidation | État actuel |
|---|---|---|
| `isLeaseExpectedForMonth()` | `useLandlordDashboard.ts` | délègue sa fenêtre de dates à `getLeaseRentPeriod()` |
| `isLeaseExpectedForMonth()` | `SectionQuittances.tsx` | idem, + `tracking_from_date` propre à ce fichier |
| `isLeaseUsable()` / `isLeaseCurrent()` | `SectionDashboard.tsx`, `SectionBiens.tsx` (copies verbatim) | `isLeaseCurrent()` appelle `isLeaseActiveOn()` |
| `computeOccupancySignals()` | `SectionPerformance.tsx` | appelle `isLeaseActiveOn()` |
| `isSelectableLeaseLike()` / `isEDLSelectableLease()` | `archiveFilters.ts` | inchangées (usage différent : listes déroulantes, pas calcul) |
| `computeLeaseWatchInfo().renewalEnabled` | `lib/landlord/leaseRenewal.ts` | **la brique de base**, inchangée |

**`isLeaseActiveOn(lease, date)`** (`lib/landlord/leaseRenewal.ts`) est la nouvelle source unique pour "ce bail couvre-t-il réellement cette date ?" — un thin wrapper autour de `computeLeaseWatchInfo()`. Tout nouveau code qui a besoin de cette question doit l'appeler, pas réimplémenter une comparaison de dates.

### ✅ CORRIGÉ le 2026-12-01 (était 🚨🚨 confirmé) : `getLeaseRentPeriod()` retournait `null` pour tout bail actif ayant dépassé sa date de fin d'origine — cassait quittances, relances et rappels pour tout bail en reconduction tacite après son terme

`lib/rentPeriod.ts` → `getLeaseRentPeriod(lease, yyyymm)` calculait `periodEnd = lease.end_date < bounds.monthEnd ? lease.end_date : bounds.monthEnd`. Comme `end_date` reste **figé pour toujours** sur la date de fin d'origine pour un bail en reconduction tacite (cf. ci-dessus), dès que le mois demandé était postérieur à cette date d'origine, `periodEnd` (l'ancienne date) devenait antérieur à `periodStart` (le début du mois courant) → la fonction retournait `null`, **y compris pour un bail toujours `status = "active"`**, sans jamais consulter `computeLeaseWatchInfo()`.

**Vérifié par calcul concret avant correction** : bail `furnished_primary` démarré 2025-01-15 (durée 12 mois, reconduction tacite) → `end_date` = 2026-01-14 stocké pour toujours. `getLeaseRentPeriod(lease, "2026-11")` retournait `null` au lieu du mois plein attendu.

**Portée réelle qu'avait le bug** : `getLeaseRentPeriod()` est utilisée par ~15 points d'appel à travers tout le produit — quittances (`SectionQuittances.tsx`), finance (`SectionFinance.tsx`), dashboard (`SectionDashboard.tsx`, `useLandlordDashboard.ts`), l'assistant Loky (`assistantTools.ts`), et **3 crons** (`rent-reminders.ts`, `tenant-payment-reminders.ts`, `landlord-alerts.ts`) plus `pages/api/deposits/unpaid-summary.ts` — `free-plan-quittance-reminder.ts` était également consommateur à l'époque du bug mais a été supprimé le 2026-12-11 (code mort jamais planifié, voir docs/11-crons.md). Touchait tout bail avec reconduction tacite (`furnished_primary` 12 mois, `empty_primary` 36 mois, `professional` 72 mois) dès que le locataire restait au-delà du premier terme — le cas normal et attendu d'un bail qui se reconduit, pas un cas limite rare.

**Nouveau consommateur (2026-12-19)** : `pages/api/widget/summary.ts` (résumé loyers du widget iOS, lecture seule, plans payants) utilise `getLeaseRentPeriod()` et `getLeasePaymentDueDate()` de la même façon que les crons ci-dessus — bénéficie du correctif sans logique propre à vérifier.

**Correctif appliqué** (`lib/rentPeriod.ts`) : `getLeaseRentPeriod()` ignore désormais `end_date` pour le clipping de période quand le bail est toujours `status !== "ended"` **et** `computeLeaseWatchInfo(lease).renewalEnabled` est vrai — dans ce cas précis, `leaseEnd` est traité comme absent (période non clippée), exactement comme un bail sans date de fin. Dès que le bail passe réellement à `ended` (avec une `end_date` mise à jour à la vraie date de sortie, cf. l'invariant plus haut), le clipping normal s'applique de nouveau et prorate correctement le dernier mois.

**Vérifié après correction** (calcul concret, les 3 cas) :
- Bail en 1er terme (2025-06) : période pleine, inchangé.
- Bail toujours actif, après le terme d'origine (2026-11) : **période pleine désormais retournée** (au lieu de `null`).
- Bail réellement terminé le 2026-06-20 : mois de sortie prorata correct (20/30 jours), mois suivant → `null` (normal, le bail est fini).
- Bail d'un type sans reconduction tacite (`furnished_student`) après son terme : `null` toujours retourné (comportement inchangé, correct — ce type n'a pas de reconduction).

**Aggravant, également corrigé** : les deux variantes de `isLeaseExpectedForMonth()` (`useLandlordDashboard.ts` et `SectionQuittances.tsx`, toujours deux copies non partagées) avaient la même garde avant la vérification de reconduction — corrigées séparément dans les deux fichiers avec le même principe (`computeLeaseWatchInfo(lease).renewalEnabled` contourne l'exclusion par `end_date` quand `status === "active"`).

**✅ Consolidé le 2026-12-02** : `lib/landlord/leaseRenewal.ts` expose désormais `isLeaseActiveOn(lease, date)`, une source unique pour "ce bail couvre-t-il réellement cette date ?" — `isLeaseCurrent()` (`SectionDashboard.tsx`, `SectionBiens.tsx`) et `computeOccupancySignals()` (`SectionPerformance.tsx`) ont été réécrites pour l'appeler au lieu de dupliquer la comparaison de dates. Les deux `isLeaseExpectedForMonth()` (`useLandlordDashboard.ts`, `SectionQuittances.tsx`) délèguent maintenant leur fenêtre de dates à `getLeaseRentPeriod()` (déjà corrigée) plutôt que de la réimplémenter — seul le filtre de statut en préfixe (et `tracking_from_date` côté Quittances) reste propre à chaque fichier. Vérifié : `tsc`/`eslint` propres, 56/56 tests (7 nouveaux pour `isLeaseActiveOn` dans `tests/unit/leaseRenewal.test.ts`).

**Ce qui reste dupliqué malgré tout** : les deux `isLeaseExpectedForMonth()` restent deux fonctions séparées (différence réelle : la liste de statuts exclus n'est pas identique, et `tracking_from_date` n'existe que côté Quittances) — fusionner ces deux-là demanderait de décider si cette différence de statuts est voulue ou un oubli, pas fait ici pour ne pas élargir le changement au-delà de ce qui était prévu.

### ⭐ La référence déjà correcte, qui a servi de modèle à la consolidation : `isInTransition()`

`lib/landlord/leaseTransition.ts` → `isInTransition()` (panneau "Logement en transition", départ locataire, voir [docs/02p-transition-depart.md](02p-transition-depart.md)) gérait déjà ce piège correctement **avant** les correctifs du jour — testée (`tests/unit/isInTransition.test.ts`), et va jusqu'à exclure volontairement un bail dont la reconduction tacite est active (pas juste "ne pas planter dessus" : afficher "départ" sur un bail qui se reconduit tout seul serait un faux signal produit). Pas fusionnée avec `isLeaseActiveOn()` : son besoin est différent (fenêtre glissante de ±6 mois autour d'une échéance, pas une simple question de couverture à une date donnée).

### ✅ 5e occurrence trouvée et corrigée le 2026-12-01 en documentant Performance : `computeOccupancySignals()`

Même piège, un endroit de plus : `SectionPerformance.tsx` → `computeOccupancySignals()` calculait les jours de vacance (`vacancyDays12m`) et la coloration "vacance" des encarts de coaching premium (lokt·plus) à partir de `lease.end >= now` brut. Un bail actif en reconduction tacite passé son terme d'origine était donc compté comme **vacant** — risque concret : afficher à un bailleur un message du type "Vacance : X jours → Y€ perdus" pour un logement en réalité toujours occupé.

Corrigé avec le même principe (`computeLeaseWatchInfo(lease).renewalEnabled`, drapeau `stillRenewing` porté dans la ligne mappée). **Bonus trouvé au passage** : la fonction testait aussi `lease.status !== "terminated"` — une valeur de statut qui n'existe nulle part ailleurs dans le code (le vrai statut de fin est `"ended"`, cf. plus haut) ; condition inerte, corrigée en `"ended"` au passage puisqu'elle faisait partie du même bloc édité.

**Compte à jour : 6 occurrences du même piège trouvées, 6 corrigées** (`getLeaseRentPeriod`, 2× `isLeaseExpectedForMonth`, 2× `isLeaseCurrent`, `computeOccupancySignals`). Si un nouvel endroit calcule un statut/une durée de bail à partir de `end_date` brut, vérifier systématiquement contre `computeLeaseWatchInfo().renewalEnabled` avant de l'écrire.

---

## `properties`

Colonnes connues : `id`, `status` (`active` | `archived`), `delegated_services` (array, ex. contient `bail_edl` si une agence gère bail/EDL pour ce bien), plus les colonnes propres (adresse, libellé...).

### Le filtre canonique : `lib/landlord/archiveFilters.ts`

`isActivePropertyLike(item)` exclut `archived`, **`inactive` et `deleted`** (pas seulement `archived`). C'est le filtre utilisé par 9 fichiers : `assistantTools.ts`, `useLandlordDashboard.ts`, `SectionEtatDesLieux`, `SectionPerformance`, `SectionQuittances`, `SectionDossierBail` (⚠️ code mort, jamais monté — voir [docs/02d-baux.md](02d-baux.md)), `SectionBaux`, `SectionDashboard`, `SectionOutils`, `SectionFinance`. **C'est la référence à utiliser pour tout nouveau code qui doit décider si un bien compte comme "géré activement".**

### ⚠️ Divergence déjà repérée : `computeOnboardingStatus()` n'utilise PAS ce filtre

`lib/landlord/onboardingStatus.ts` a sa propre logique inline (`status !== "archived"`), qui ne couvre pas `inactive`/`deleted`. Tant qu'aucun bien n'a jamais ces deux statuts dans les données réelles, ça ne change rien en pratique — mais si un futur flux (import, migration, suppression douce) introduit un statut `inactive` ou `deleted`, l'onboarding comptera ce bien comme actif alors que toutes les autres sections l'excluront. **À uniformiser sur `isActivePropertyLike()` la prochaine fois qu'on touche `onboardingStatus.ts`**, plutôt que de laisser les deux définitions diverger davantage.

### Consommateurs connus

- `lib/landlord/archiveFilters.ts` → `isActivePropertyLike()` (la référence)
- `lib/landlord/onboardingStatus.ts` → `computeOnboardingStatus()` (logique inline divergente, voir ci-dessus — [docs/01-auth-onboarding.md](01-auth-onboarding.md))
- Triggers de limite de plan (`enforce_property_active_limit`, cf. section `subscriptions` ci-dessus) — comptent les biens `active` contre le plafond du plan.
- `components/landlord/sections/SectionDashboard.tsx` (priorityActions, occupancy snapshot — voir [docs/02b-dashboard-home.md](02b-dashboard-home.md))
- `components/landlord/sections/SectionBiens.tsx` (CRUD, limite de plan — voir [docs/02c-biens.md](02c-biens.md))

---

## `property_lots` (lots d'un immeuble en monopropriété)

Colonnes : `id`, `property_id`, `user_id`, `label`, `surface_m2`, `status` (`active`|`archived`), `sort_order`. Un bien de type "immeuble" peut avoir plusieurs lots, chacun loué séparément ; un bien simple (appartement, maison...) n'a jamais de lot — `property_lots` reste vide pour lui.

### Le concept d'"unité" (client uniquement, pas de contrepartie serveur)

`SectionBiens.tsx` introduit la notion d'**unité louable** : pour un bien avec des lots actifs, une unité = un lot ; pour un bien sans lot, une unité = le bien lui-même. C'est ce compte d'unités (pas le simple compte de lignes `properties`) que le client utilise pour appliquer la limite de plan (`activePropertyLimit`) à la création d'un lot.

### ✅ Gap de gating corrigé le 2026-12-01 (était 🚨 ouvert)

Le trigger serveur `enforce_property_active_limit` (cf. `subscriptions` ci-dessus) ne comptait que les lignes `public.properties`, jamais `property_lots` — un compte pouvait dépasser sa limite réelle d'unités en ajoutant des lots directement via l'API, sans jamais toucher `properties`. Même famille de risque que l'audit gating plans payants de 2026-07-19, mais `property_lots` est postérieur à cet audit (migration du 2026-08-26) et n'avait donc jamais été couvert.

**Vérifié en base avant correctif** : seuls 2 immeubles actifs existaient, tous deux chez des comptes `landlord_15` très en dessous de leur limite (5 et 2 unités sur 15) — aucune exploitation réelle du gap à ce jour.

**Corrigé** (`supabase/migrations/20261201120000_enforce_property_unit_limit_via_lots.sql`) : nouvelle fonction `landlord_active_units_excluding_property()` (unités réelles, lots inclus), `enforce_property_active_limit` mis à jour pour l'utiliser (couvre l'ajout d'un nouveau bien), et nouveau trigger `enforce_lot_active_limit` sur `property_lots` (couvre l'ajout/la réactivation d'un lot). Appliqué directement via psql (pas de `db push --include-all`, cf. [feedback_supabase_migration_ledger_desync]) — vérifié par RPC que la nouvelle fonction retourne bien 5 et 2 unités pour les 2 comptes réels concernés, cohérent avec le calcul client.

### Consommateurs connus

- `components/landlord/sections/SectionBiens.tsx` → calcul d'unités, formulaire de création/édition de lot (voir [docs/02c-biens.md](02c-biens.md))

---

## `tenants`

Colonnes connues : `id`, `archived_at` (null = actif), `status`.

### Le filtre canonique

`isActiveTenantLike(item)` (`lib/landlord/archiveFilters.ts`) exclut sur **`archived_at` renseigné ET sur `status` ∈ archived/inactive/deleted** — deux conditions, pas une seule.

### ⚠️ Divergence déjà repérée : `computeOnboardingStatus()` ne vérifie que `archived_at`

Même situation que pour `properties` : la logique inline de l'onboarding (`!tenant.archived_at`) ignore le champ `status`. Un locataire avec `status = "inactive"` mais sans `archived_at` compterait comme actif pour l'onboarding, mais pas pour les autres sections. À corriger en même temps que la divergence `properties` ci-dessus si on retouche ce fichier.

### Consommateurs connus

- `lib/landlord/archiveFilters.ts` → `isActiveTenantLike()` (la référence)
- `lib/landlord/onboardingStatus.ts` → `computeOnboardingStatus()` (logique inline divergente, voir ci-dessus)
- `components/landlord/sections/SectionLocataires.tsx` → `isArchived()` locale, même divergence partielle (ne vérifie que `archived_at`, pas `status`) — voir [docs/02e-locataires.md](02e-locataires.md)
- `pages/api/tenants/anonymize.ts` → anonymisation RGPD (`anonymized_at`), distincte de l'archivage (`archived_at`) — un locataire archivé n'est pas forcément anonymisé

---

## `leases`

Colonnes connues : `id`, `status` (`draft` | `active` | `ended` — **jamais `archived` sur cette table**, voir correction ci-dessous), `lease_kind`, `start_date`, `end_date`, `auto_renewal_enabled`, `deposit_amount`, `deposit_paid_at`, `auto_quittance_enabled`, `auto_reminder_enabled`, `receipts_disabled`, `property_id`, `lot_id`, `tenant_id`, `payment_day`.

### ⚠️ `payment_day` : jamais `null`, et sa source de vérité réelle n'est pas toujours la Location

`payment_day` ne peut structurellement jamais être vide : le formulaire de `SectionBaux.tsx` (`clampInt(form.payment_day, 1, 31, 1)`), l'assistant Loky (`create_lease`) et l'assistant de mise en route (`OnboardingWizard.tsx`, hardcodé `payment_day: 1`, **sans aucun champ visible côté UI** à cette étape) retombent tous sur `1` par défaut si rien n'est précisé. Un bail créé via l'onboarding a donc presque toujours `payment_day = 1` sans que personne ne l'ait jamais confirmé — à ne pas lire comme "vérifié, c'est le 1er".

**✅ Corrigé le 2026-12-06** : le générateur de contrat (`LeaseContractWizard.tsx` et sa variante onboarding `LeaseContractOnboarding.tsx`) préremplit son propre champ "Jour de paiement" depuis `leases.payment_day` au chargement, mais jusqu'ici une modification faite *dans le générateur* (en finalisant les clauses du bail) n'était écrite que dans `lease_contract_documents.form_data` (le texte du PDF) — jamais répercutée sur `leases.payment_day`, qui pilote pourtant seul les relances et les échéances de quittance réelles. Le PDF pouvait donc dire "le 5 de chaque mois" pendant que le système continuait de relancer sur le 1er, sans aucun signal. `pages/api/lease-contracts/index.ts` (action `save`) écrit désormais aussi `leases.payment_day` à chaque sauvegarde du contrat (valeur validée 1-31, uniquement si elle diffère) — le contrat (créé ou régénéré dans lokt) est la source qui fait autorité sur la Location, pas l'inverse.

Un bail **importé** (PDF externe attaché via `confirmExternal`) ne passe par aucune étape de génération : `leases.payment_day` reste alors la seule source, saisie manuellement ou extraite par l'IA (`extract_lease_document`, qui peut échouer à détecter le jour et retomber sur `1` sans le signaler non plus).

### ⚠️ Correction : deux tables différentes ont chacune leur propre "status", ne pas les confondre

- `leases.status` ∈ `draft` / `active` / `ended` (confirmé dans `SectionBaux.tsx` : `isActiveLease`, `isDraftLease`, `isEndedLease`).
- `lease_contract_documents.status` (table séparée, le **document** du bail, pas le bail lui-même) ∈ `draft` / `ready` / `signed` / `archived`.

Une version précédente de cette entrée mélangeait les deux valeurs sous un seul `leases.status` — corrigé ici. Vérifier systématiquement de quelle table on parle avant d'écrire une condition sur un "status" de bail.

### ⚠️ Piège fin de bail / reconduction tacite — maintenant documenté en détail

**Ne jamais comparer `end_date` brut à la date du jour.** `lease.end_date` reste figé sur la date de fin **d'origine** du contrat ; elle n'est jamais avancée lors d'une reconduction tacite silencieuse. Toujours passer par `computeLeaseWatchInfo()` (`lib/landlord/leaseRenewal.ts`), qui déroule `end_date` par cycles de `durationMonths` jusqu'à l'échéance courante.

Règles par `lease_kind` (source de vérité : `DURATION_MONTHS_BY_KIND`/`TACIT_RENEWAL_BY_KIND` dans `leaseRenewal.ts`, dupliquées en miroir dans `leaseKindOptions` de `SectionBaux.tsx` — les deux doivent rester synchrones) :

| `lease_kind` | Durée | Reconduction tacite |
|---|---|---|
| `furnished_primary` | 12 mois | ✅ |
| `furnished_student` | 9 mois | ❌ |
| `mobility` | aucune (durée libre) | ❌ |
| `empty_primary` | 36 mois | ✅ |
| `professional` | 72 mois | ✅ |
| `other` | aucune | ❌ |

`renewalEnabled` n'est vrai que si : le type a `tacitRenewal = true`, **et** une `durationMonths` définie, **et** un `start_date` renseigné, **et** `auto_renewal_enabled !== false` (donc vrai par défaut sauf désactivation explicite).

**`SectionBaux.tsx` fait ça correctement** (`leaseRenewalInfo()` y est un wrapper au-dessus de `computeLeaseWatchInfo()`, pas une réimplémentation) — c'est la référence à suivre pour corriger `isLeaseCurrent()` dans `SectionDashboard.tsx`/`SectionBiens.tsx` le jour où on s'y attaque.

### ⚠️ Invariant critique : passer un bail à `ended` doit désactiver les automatisations

Repéré dans `SectionBaux.tsx` (commentaire explicite citant un incident déjà corrigé) : **toute transition de `status` vers `ended` doit forcer `auto_quittance_enabled = false` ET `auto_reminder_enabled = false`.** Sans ça, les crons de quittance/relance automatique continuent d'agir sur un bail officiellement terminé — "même trou que celui bouché dans les crons rent-reminders / rent-followups / tenant-payment-reminders". Le code ne déclenche cette remise à zéro que sur la transition elle-même (pas à chaque sauvegarde d'un bail déjà terminé) via un flag `justEnded`. **Toute nouvelle route qui peut faire passer un bail à `ended` (API, assistant Loky, import...) doit reproduire cette règle, pas seulement le formulaire de `SectionBaux.tsx`.**

### Consommateurs connus

- `lib/landlord/onboardingStatus.ts` → `computeOnboardingStatus()` (filtre sur `status === "active"` pour le workflow, variable `workflowLeases`)
- `components/landlord/sections/SectionBaux.tsx` → `leaseRenewalInfo()`, formulaire de création/édition, transition de statut (voir [docs/02d-baux.md](02d-baux.md))
- `components/landlord/sections/SectionDossierBail.tsx` → ⚠️ code mort, jamais monté (voir [docs/02d-baux.md](02d-baux.md)) — ne pas compter comme un consommateur actif
- `pages/api/landlord/property-history.ts` → lecture **de tous les baux d'un bien/lot** (`draft`/`active`/`ended` confondus), volontairement sans filtrer sur `status === "active"` contrairement aux autres consommateurs ci-dessus — l'historique doit traverser les changements de locataire, voir [docs/02c-biens.md](02c-biens.md)
- `pages/api/lease-contracts/index.ts` → écrit `payment_day` (voir l'entrée dédiée ci-dessus) en plus de lire tout le bail pour préremplir le générateur de contrat
- `pages/api/cron/rent-reminders.ts` → lecture de `payment_day` pour déclencher la relance (J+1 payant ; le plan gratuit est couvert par `landlord-alerts.ts` depuis le 2026-10-20, pas par un cron dédié)
- (à compléter : signature électronique, départ locataire/`TransitionPanel`, dashboard fin de bail — sections pas encore rédigées)

---

## `rent_payments`

Colonnes connues : `lease_id`, `period_start`, `period_end`, `total_amount`, `paid_at`.

### Consommateurs connus

- `components/landlord/sections/SectionQuittances.tsx` → génération/confirmation de quittance (écriture de `paid_at`)
- `lib/rentPaymentFinance.ts` → `syncReceiptsToTransactions()` (réplication partielle vers `transactions`, voir l'entrée ci-dessous et ses 3 incidents de double comptage)
- Assistant Loky (`list_rent_payments`, voir [docs/05-assistant-loky.md](05-assistant-loky.md))
- `pages/api/landlord/property-history.ts` → lecture seule (`paid_at` non nul uniquement) ; matche aussi chaque paiement à sa ligne `transactions` miroir via `lease_id` + `period_end === transactions.occurred_at` pour fusionner les deux en une seule ligne d'historique (✅ doublon corrigé le 2026-12-02, voir [docs/02c-biens.md](02c-biens.md))

---

## `tenant_payment_reminder_sends`

Colonnes connues : `lease_id`, `sent_at`, `period_start`, `trigger_type` (`manual` | automatique).

### Consommateurs connus

- `components/landlord/sections/SectionQuittances.tsx` → `ReminderSend`, historique de relances par bail
- `pages/api/cron/rent-reminders.ts` / `tenant-payment-reminders.ts` → écriture lors de l'envoi automatique
- `pages/api/landlord/property-history.ts` → lecture seule, voir [docs/02c-biens.md](02c-biens.md)

---

## `rent_receipts` (PDF de quittance)

Colonnes connues : `id`, `lease_id`, `pdf_url` (format strict `rent-receipts-pdfs:<path>`, bucket de storage dédié), `status`.

### Consommateurs connus

- `components/landlord/sections/SectionQuittances.tsx` → génération, envoi, confirmation (voir [docs/02f-quittances.md](02f-quittances.md))
- `pages/api/receipts/*.ts` (generate, confirm-manual, confirm-paid, public, cancel-payment, send, mark-manual-delivered)
- `pages/api/receipts/signed-url.ts` → seul point de passage pour obtenir une URL signée de téléchargement (vérifie `leases.user_id === auth.userId` avant de signer) — **toute nouvelle UI qui veut proposer un téléchargement de quittance doit passer par cet endpoint, jamais lire `pdf_url` directement côté client**
- `components/landlord/sections/SectionBiens.tsx` (historique d'un bien, voir [docs/02c-biens.md](02c-biens.md)) → ne lit pas cette table directement : récupère le `receipt_id` déjà porté par la ligne `transactions` correspondante, puis appelle `signed-url.ts` comme n'importe quel autre consommateur

---

## `property_events` (déclaration manuelle d'événements de suivi — sinistre/réparation/entretien/autre)

Colonnes connues : `id`, `user_id`, `property_id`, `lot_id` (nullable), `kind` ∈ `sinistre`/`reparation`/`entretien`/`autre`, `title`, `description` (nullable), `occurred_at`, `transaction_id` (nullable, lien optionnel vers `transactions`), `status` ∈ `ouvert`/`en_cours`/`ferme` (défaut `ouvert`, ajouté par `20261203100000_property_events_status.sql` — même statut pour tous les `kind`, pas de logique différenciée). Migrations `20261202150000_property_events.sql` + `20261203100000_property_events_status.sql`, appliquées directement via psql (pas via `db push`, cf. [feedback_supabase_migration_ledger_desync]).

### Aucune valeur légale ou contractuelle

Pur suivi manuel — ne modifie jamais `leases` ni aucune autre donnée contractuelle. Rattachée au bien/lot (jamais au bail), même raisonnement que le reste de l'historique : un bien reste, un locataire sort.

### RLS : le lien `transaction_id` doit être vérifié explicitement

La policy `property_events_manage_own` vérifie que la transaction liée (si fournie) appartient bien au même `user_id`, en plus du check habituel sur la ligne elle-même — même garde-fou que `transaction_documents` (`20260614160000_finance_transaction_documents.sql`). Les routes API qui écrivent dans cette table via `supabaseAdmin` (donc en contournant RLS) reproduisent ce même contrôle en code (`pages/api/landlord/property-events.ts`).

### Consommateurs connus

- `pages/api/landlord/property-events.ts` → création (`POST`), mise à jour du statut (`PATCH`), suppression (`DELETE`), avec vérification d'appartenance (bien/lot/transaction liée pour `POST`, propriétaire de la ligne pour `PATCH`/`DELETE`)
- `pages/api/landlord/property-history.ts` → lecture seule, fusionnée avec les 4 autres sources du fil chronologique (source `"event"`)
- `components/landlord/sections/SectionBiens.tsx` → formulaire de déclaration dans le panneau historique d'un bien (contexte bien/lot déjà connu)
- `components/landlord/DashboardShell.tsx` → second formulaire autonome, déclenché par une pastille flottante visible sur tout le cockpit (propre sélecteur bien/lot, pas de contexte préexistant) — état et JSX **dupliqués volontairement** avec `SectionBiens.tsx`, pas partagés entre les deux composants
- `lib/landlord/assistantTools.ts` → outil `declare_property_event` (voir [docs/05-assistant-loky.md](05-assistant-loky.md)), appelle `pages/api/landlord/property-events.ts` via `callInternalApi` plutôt que d'écrire directement, pour ne pas dupliquer la validation déjà faite côté route
- `components/landlord/sections/SectionDashboard.tsx` → lecture directe (`status != 'ferme'`) pour une carte de suivi dans le moteur `priorityActions` (ton `violet`, pas une alerte système — voir [docs/02b-dashboard-home.md](02b-dashboard-home.md)), et écriture via `PATCH` pour avancer le statut d'un cran directement depuis la carte

Voir [docs/02c-biens.md](02c-biens.md) pour le détail fonctionnel complet (UI, décisions de design successives sur l'emplacement du bouton).

---

## `property_event_documents` (pièce jointe libre sur un événement déclaré)

Colonnes connues : `id`, `user_id`, `event_id` (FK `property_events`, cascade), `storage_bucket` (défaut `property-event-documents`), `storage_path`, `file_name`, `mime_type`, `size_bytes` (≤ 10 Mo). Migration `20261204093000_property_event_documents.sql`, bucket de storage privé dédié créé dans la même migration (pdf/jpeg/png/webp uniquement).

### Indépendant de `transaction_id`

Un document peut être attaché même si l'événement n'est lié à aucune écriture Finance — les deux mécanismes (lien `transaction_id`, pièces jointes) sont cumulables et indépendants l'un de l'autre.

### RLS : vérifie l'événement parent, pas seulement la ligne

Même garde-fou que `property_events.transaction_id` et que `transaction_documents` : la policy `pevt_docs_manage_own` vérifie que `event_id` appartient bien à un `property_events` du même `user_id`, en plus du check sur la ligne elle-même. Le bucket de storage a ses propres policies (`(storage.foldername(name))[1] = auth.uid()::text`) qui autoriseraient une signature d'URL côté client — **volontairement pas utilisées ainsi** : toute génération d'URL signée de ce bucket passe par `pages/api/landlord/property-event-document-url.ts` (service role + vérification explicite en code), pour rester cohérent avec le reste du produit (`rent_receipts`/`signed-url.ts`).

### Consommateurs connus

- `components/landlord/sections/SectionBiens.tsx` → upload/liste/suppression dans le panneau historique (upload et suppression de la ligne en direct côté client comme `property_photos`, mais la suppression du fichier de storage et la signature d'URL passent par la route serveur)
- `pages/api/landlord/property-event-document-url.ts` → `POST` signe une URL de téléchargement (10 min), `DELETE ?documentId=` supprime le fichier de storage ET la ligne
- `pages/api/landlord/property-history.ts` → lecture seule, inclut un résumé (`id`/`fileName`/`mimeType`) par événement dans le fil chronologique

---

## `inventory_reports` (états des lieux d'entrée/sortie) + `inventory_rooms`/`inventory_items`/`inventory_photos`

Colonnes connues sur `inventory_reports` : `id`, `user_id`, `lease_id` (nullable), `report_type` ∈ `entry`/`exit`, `status` ∈ `draft`/`ready`/`signed`/`archived`, `attachment_status` ∈ `attached`/`standalone` (défaut `attached`), `property_id`/`tenant_id` (nullable, snapshot pour un report standalone), `property_label`/adresse/`occupant_label`/`occupant_email`/`occupant_phone` (snapshot standalone), `performed_at`, `performed_place`, `counters_json`, `general_notes`, `pdf_url` (format `"bucket:path"`), `document_source` ∈ `generated`/`external`, `original_file_name`. **Pas de colonne `lot_id`** — un report standalone se rattache directement à `property_id`, jamais à un lot précis. Détail fonctionnel complet (wizard, comparaison entrée/sortie, intégration LMNP) : [docs/02q-etat-des-lieux.md](02q-etat-des-lieux.md).

### Verrouillage une fois signé/archivé

Même vocabulaire que `lease_contract_documents.status` (voir plus bas) : une fois `status` à `signed` ou `archived`, le report est verrouillé — RLS (`20260718120000_edl_standalone_and_rls_fix.sql`) et client bloquent toute modification. `pages/api/inventory/pdf-url.ts` applique la même règle à l'inverse : le PDF n'est accessible que si `status` ∈ `ready`/`signed`/`archived` (jamais `draft`, le document n'est pas encore finalisé).

### Consommateurs connus

- `components/landlord/sections/SectionEtatDesLieux.tsx` → assistant de création (wizard 4 étapes), comparaison entrée/sortie au niveau élément (`degradedItemsCount`), upload externe (huissier), lecture/écriture complète
- `pages/api/inventory/pdf.ts` → génère le PDF via Chromium headless, upload storage, met à jour `pdf_url`
- `pages/api/inventory/pdf-url.ts` → URL signée de téléchargement, refuse si `status = draft`
- `pages/api/inventory/send-to-tenant.ts` → email au locataire avec lien vers le PDF, gated par `planAllowsDocumentSharing`
- `pages/api/signatures/create.ts` → signature électronique, même infrastructure que `lease_contract_documents` (voir [docs/04-signature-electronique.md](04-signature-electronique.md))
- `lib/landlord/lmnpInventory.ts` → à la création d'un EDL d'entrée sur un bail qui nécessite l'inventaire LMNP, synchronise automatiquement les éléments obligatoires dans `inventory_items` (`is_lmnp_required`)
- `pages/api/landlord/property-history.ts` → ✅ ajouté le 2026-12-08 (gap trouvé en audit) : lecture seule, source `"inventory"`, reports `lease_id in leaseIds` (scopé par lot via les baux) + reports standalone `property_id = propertyId` uniquement quand `!lotId` (pas de colonne `lot_id` sur cette table). Seuls `ready`/`signed`/`archived` affichés. Voir [docs/02c-biens.md](02c-biens.md)

---

## `property_finance`

Colonnes connues : `property_id`, `purchase_price`, `loan_rate_percent`, `loan_amount`.

### Invariant partagé

`hasFinanceSetup()` (`lib/landlord/onboardingStatus.ts`) exige `purchase_price > 0` **ET** (`loan_rate_percent > 0` OU `loan_amount > 0`). Un bien payé comptant doit donc quand même avoir un `purchase_price` renseigné pour être considéré "configuré" — ne pas supposer qu'un bien sans crédit peut avoir cette étape vide.

### Consommateurs connus

- `lib/landlord/onboardingStatus.ts` → `hasFinanceSetup()`, `computeOnboardingStatus()`

---

## `profiles` (bailleur)

### Invariant partagé

`isLandlordProfileComplete()` (`lib/landlord/profileCompletion.ts`) = nom + adresse minimale. Utilisé comme gate pour quittances, baux, états des lieux (ces documents ont besoin de l'identité du bailleur). Ne pas dupliquer cette règle de complétude ailleurs — toujours appeler cette fonction.

### Consommateurs connus

- `lib/landlord/onboardingStatus.ts` → `computeOnboardingStatus()`

---

## `transactions` (grand livre Finance/Performance)

Colonnes connues : `direction` (`in`|`out`), `category`, `status`, `amount`, `label`, `is_recurring`, `recurrence_parent_id`, `receipt_id`, `property_id`. Alimentée en partie automatiquement depuis `rent_payments`/quittances (`syncReceiptsToTransactions`) et depuis les baux délégués à une agence (`syncDelegatedRentTransaction`, `lib/rentPaymentFinance.ts`).

### Le module `lib/landlord/performanceCalc.ts` — source unique de vérité, née de 3 incidents réels (2026-11)

Ce fichier existe spécifiquement pour que `SectionFinance.tsx` et `SectionPerformance.tsx` ne divergent jamais sur ce qui compte comme revenu/dépense. Son commentaire d'en-tête documente directement 3 bugs déjà corrigés :

1. **Double comptage du loyer pour les baux en gestion déléguée** — un paiement "Loyer (gestion agence)" (`receipts_disabled`) existe à la fois dans `rent_payments` ET dans `transactions` (écrit par `payments/confirm.ts` aux deux endroits) ; `computeLedgerIncome()` exclut explicitement `label === DELEGATED_RENT_LABEL` et les lignes avec `receipt_id` pour ne pas les recompter en plus de `rent_payments`.
2. **Ratio charges/loyer gonflé** — les dépenses ponctuelles ne doivent jamais être sommées brutes sur une fenêtre de plusieurs mois et comparées à un loyer mensuel ; `computeExpenseMonthly()` divise toujours par `monthCount`. Incident réel cité : 172 % affiché au lieu de 110 % sur une fenêtre de 6 mois.
3. **Retenue sur caution comptée comme un revenu locatif** — `deposit_retained` (comme `deposit_collected`/`deposit_returned`) est un mouvement de capital, pas un loyer. `DEPOSIT_TRANSIT_CATEGORIES` exclut les 3 catégories de `isReceivedIncome()` et `computeExpenseMonthly()`.

**Toute nouvelle fonctionnalité qui lit `transactions` pour calculer un revenu, une dépense ou un ratio doit passer par ce module (`isReceivedIncome`, `isRecurringFlow`, `computeLedgerIncome`, `computeExpenseMonthly`), jamais sommer les lignes brutes directement.**

### Consommateurs connus

- `components/landlord/sections/SectionFinance.tsx` / `SectionPerformance.tsx` / `SectionDashboard.tsx` (accountingSeries)
- `lib/rentPaymentFinance.ts` → écriture (`syncReceiptsToTransactions`, `syncDelegatedRentTransaction`)
- `pages/api/deposits/index.ts`
- `pages/api/landlord/property-history.ts` → lecture seule brute (pas de revenu/dépense calculé, juste un libellé + montant affiché dans un fil chronologique) — **ne pas invoquer la règle "toujours passer par `performanceCalc.ts`" ici**, elle ne s'applique qu'au calcul d'un revenu/dépense/ratio, pas à l'affichage d'une ligne telle quelle ; voir [docs/02c-biens.md](02c-biens.md)
- `pages/api/landlord/property-events.ts` → lecture seule, pour vérifier qu'une transaction à lier à un événement manuel appartient bien à l'utilisateur avant d'écrire `property_events.transaction_id` ; voir [docs/02c-biens.md](02c-biens.md)

---

## `tenant_portal_access` (accès du locataire à son espace + messagerie)

Colonnes connues : `tenant_id`, `landlord_user_id`, `status`, `invited_email`, `messaging_enabled`.

### ✅ Précédent déjà corrigé (2026-11-18) — bon exemple d'enforcement serveur, à suivre

`messaging_enabled` n'était vérifié **que côté UI** (onglet masqué dans `espace-locataire/index.tsx`) — jamais côté serveur, donc un appel direct à l'API de messagerie pouvait encore lire/écrire après désactivation (ex. départ du locataire, `restrictPortalMessaging()` — voir [docs/02e-locataires.md](02e-locataires.md)). Corrigé en ajoutant le vrai contrôle dans `requireThreadParticipant()` (`lib/tenantPortal.ts`), le point de passage obligé de l'API messagerie — pas seulement en cachant l'onglet.

**C'est l'inverse du gap encore ouvert sur `property_lots`** (cf. ci-dessus) : ici, le serveur a bien été corrigé pour suivre le client. Bon modèle à citer si on corrige un futur gap de gating client-seul.

### Consommateurs connus

- `lib/tenantPortal.ts` → `requireThreadParticipant()` (contrôle serveur), `getTenantPortalAccess()`
- `pages/api/messaging/messages.ts` / `threads.ts` (voir [docs/02m-messagerie.md](02m-messagerie.md))
- `components/landlord/sections/SectionLocataires.tsx` → `PortalPanel`, `restrictPortalMessaging()` (voir [docs/02e-locataires.md](02e-locataires.md))

---

## `email_delivery_issues` (bounce/plainte Resend — ajouté le 2026-12-06)

Colonnes connues : `email`, `event_type` (`bounced` | `complained` | `failed`), `resend_email_id`, `subject`, `occurred_at`, `raw_payload`.

Resend sait en interne qu'une adresse ne délivre plus (dashboard "Suppressed" après un bounce définitif ou une plainte spam), mais rien ne le remontait au bailleur avant cette table — une quittance ou une relance pouvait échouer indéfiniment sans que personne ne s'en rende compte (repéré sur contact@lokt.fr, quittance jamais reçue par un locataire). **Pas de RLS client** : écrite uniquement par le webhook (service role, signature Svix vérifiée avant insertion), lue uniquement par `email-health.ts` qui ne renvoie qu'un statut oui/non pour des adresses déjà fournies par l'appelant — jamais la liste des adresses elle-même.

Nécessite une étape manuelle côté Resend (hors code) : créer un webhook pointant vers `/api/webhooks/resend`, événements `email.bounced` / `email.complained` / `email.failed`, et renseigner le secret de signature dans `RESEND_WEBHOOK_SECRET`.

### Consommateurs connus

- `pages/api/webhooks/resend.ts` → écriture (vérifie la signature Svix avant tout insert)
- `pages/api/landlord/email-health.ts` → lecture (fenêtre glissante de 90 jours, la plus récente occurrence par adresse)
- `components/landlord/sections/SectionDashboard.tsx` → `priorityActions`, règle "Email qui ne délivre plus" (tone `red`, une carte par lease/email concerné), voir [docs/02b-dashboard-home.md](02b-dashboard-home.md)

---

## Entités pas encore cataloguées ici

Dès qu'une section à rédiger touche une table/fonction utilisée par ≥ 2 domaines (ex. `widget_prospects` / `widget_agencies` pour le widget B2B, les tables de messagerie, le modèle de candidature), l'ajouter dans ce fichier à cette occasion plutôt que de la documenter uniquement dans la section où elle apparaît en premier.

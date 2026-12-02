# Cockpit bailleur — onglet Baux / Locations

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `leases` (⚠️ deux tables différentes ont chacune leur "status", ne pas les confondre ; piège reconduction tacite maintenant détaillé avec la table des durées par `lease_kind` ; invariant critique sur la transition vers `ended`), `subscriptions` (gating client du workflow quittance automatique), `properties`/`property_lots`.

`components/landlord/sections/SectionBaux.tsx` (3852 lignes) + `SectionRevision.tsx` (révision IRL, monté ici via `IrlRevisionPanel` — confirmé). C'est le domaine le plus dense en règles métier rencontré jusqu'ici dans cet audit.

## `leases.status` : draft → active → ended

Trois valeurs seulement (`isActiveLease`, `isDraftLease`, `isEndedLease` dans `SectionBaux.tsx`). Pas de valeur `archived` sur cette table — ne pas confondre avec `lease_contract_documents.status` qui, lui, inclut `archived` (voir `00-data-model.md`).

**La transition manuelle vers `ended`** (champ Statut du formulaire, qui contourne le parcours guidé "Gérer le départ") force `auto_quittance_enabled` et `auto_reminder_enabled` à `false` — règle critique détaillée dans `00-data-model.md`, à reproduire dans tout futur point d'entrée capable de terminer un bail (API, assistant Loky...).

## Reconduction tacite : `SectionBaux.tsx` est la référence à imiter

`leaseRenewalInfo()` (local à ce fichier) est un **wrapper** au-dessus de `computeLeaseWatchInfo()` (`lib/landlord/leaseRenewal.ts`) — il ne réimplémente pas la logique, juste l'habillage UI (libellé, jours restants). C'est le seul endroit du cockpit qui traite ce sujet correctement ; `isLeaseCurrent()` (Dashboard, Biens) compare `end_date` brut et devrait un jour être réécrit sur ce modèle.

`leaseKindOptions` (dans ce fichier) doit rester synchronisé avec `DURATION_MONTHS_BY_KIND`/`TACIT_RENEWAL_BY_KIND` de `leaseRenewal.ts` — deux déclarations séparées pour la même règle (durée + reconduction par type de bail), à vérifier ensemble si on ajoute un type de bail.

`expectedEndDate()` (local) duplique aussi `expectedLeaseEndDate()` de `leaseRenewal.ts` — même règle, deux implémentations ; celle de `leaseRenewal.ts` est utilisée par l'outil `create_lease` de l'assistant Loky (son formulaire conversationnel n'a pas de champ `end_date`). Pas vérifié si les deux restent parfaitement synchrones dans le temps.

## Workflow quittance : 3 choix, un seul gaté par plan

`WorkflowChoice` (composant local) propose, par bail : **Automatique validé** (gaté par `canUseReceiptAutomation`, cf. `subscriptions` dans `00-data-model.md`), **Manuel**, **Géré par agence** (si le bien délègue déjà `gestion_courante` à une agence — redirige vers Biens pour le configurer plutôt que de dupliquer ce réglage ici). "Géré par agence" désactive la quittance auto mais garde le rappel email de confirmation de paiement (Finance) indépendamment réglable.

## Dépôt de garantie

`deposit_amount` / `deposit_paid_at` sur le bail. Une alerte dédiée existe côté Dashboard (`priorityActions` → "Caution non encaissée", voir [docs/02b-dashboard-home.md](02b-dashboard-home.md)) quand un montant est renseigné sans confirmation d'encaissement.

## Révision IRL (`IrlRevisionPanel`, de `SectionRevision.tsx`)

Monté par bail dans la vue détaillée (confirmé : `<IrlRevisionPanel lease={l} ... openTrigger={... deepLink?.openPanel === "irl" ...} />`), relié au deep-link `navigateDeep("baux", { leaseId, openPanel: "irl" })` déjà documenté dans le shell. Workflow en deux temps porté par 3 champs du bail : `irl_sent_at` (notification de révision envoyée au locataire), `irl_apply_on` (date programmée d'application), `irl_applied_at` (révision effectivement appliquée — nouveau loyer en vigueur). API dédiées : `POST /api/landlord/send-revision` et `/cancel-revision`.

## `SectionDossierBail.tsx` : code mort, pas utilisé

Contrairement à une hypothèse précédente, ce fichier (327 lignes, suivi du document de bail) **n'est importé nulle part dans le repo** — même constat que `SectionCompteurs.tsx` ([docs/02i-outils.md](02i-outils.md)). Ne pas supposer qu'il est actif ; vérifier avant d'y toucher s'il a été remonté depuis.

## Export CSV de l'historique

`exportLeaseHistoryCsv()` / `buildLeaseHistory()` — génération d'un export CSV de l'historique d'un bail (ou du parc). Pas creusé en détail ici (fonctionnalité secondaire), à documenter si on la modifie.

## Points encore ouverts (à vérifier quand on les touchera)

- La synchronisation entre `leaseKindOptions` (Baux) et `DURATION_MONTHS_BY_KIND`/`TACIT_RENEWAL_BY_KIND` (leaseRenewal.ts) repose sur la discipline du développeur, pas sur un import partagé — à surveiller si un type de bail est ajouté ou modifié.

Le lien avec `TransitionPanel.tsx` (départ locataire) est résolu : il est monté depuis `SectionDashboard.tsx`, pas depuis ce fichier — voir [docs/02p-transition-depart.md](02p-transition-depart.md).

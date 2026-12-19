# Cockpit bailleur — onglet Boîte à outils

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `properties`/`leases` (`archiveFilters.ts` utilisé correctement, aucune nouvelle occurrence du piège reconduction tacite trouvée ici) ; `getLeaseRentPeriod()`/`getLeasePaymentDueDate()` (nouveau consommateur `pages/api/widget/summary.ts`, voir l'entrée 2026-12-19 dans `00-data-model.md`).

`components/landlord/sections/SectionOutils.tsx` (4105 lignes) + `SectionSimulateursBailleur.tsx` (337 lignes, sous-outil monté ici — **résout une question laissée ouverte dans la doc du shell**).

## 7 outils (`ToolKey`), chacun un calculateur/panneau autonome

| Clé | Titre affiché | Rôle |
|---|---|---|
| `water` | Facturation eau | Répartition d'une facture d'eau entre logements (wizard 4 étapes : setup → facture → relevés → récap), deux méthodes d'allocation (`all_meters` / `principal_residual`) |
| `charges` | Répartition des charges | Répartir une charge par lots |
| `teom` | TEOM récupérable | Calcul de la taxe d'enlèvement des ordures ménagères récupérable auprès du locataire, au prorata |
| `regularization` | Régularisation des charges locatives | Régularisation annuelle charges provisionnées vs réelles |
| `preavis` | Calculateur de préavis | Durée de préavis de départ |
| `simulators` | Simulateurs bailleur | Monte `SectionSimulateursBailleur.tsx` |
| `widget_ios` | Widget iOS | V1 lecture seule, voir section dédiée ci-dessous |

## Widget iOS (2026-12-19) — lecture seule, plans payants uniquement

`WidgetIosTool` (dans `SectionOutils.tsx`) génère un jeton opaque personnel (table `widget_access_tokens`, migration `20261219100000`) — pas de login interactif possible depuis un widget. Gating `planAllowsLandlord(plan)` vérifié **à chaque appel côté API** (pas seulement à la génération du jeton) : un downgrade de plan coupe l'accès immédiatement. Un seul jeton actif par utilisateur (régénérer invalide l'ancien). Volontairement lecture seule en V1 — l'action "valider le loyer" depuis le widget a été explicitement écartée de cette itération (nécessiterait un jeton bien plus restreint scope à une seule action, pas construit ici).

Logique de calcul centralisée dans `lib/landlord/widgetSummary.ts` (`getWidgetSummary(token)`), consommée par deux rendus distincts qui ne doivent jamais diverger :
- `pages/api/widget/summary.ts` — JSON, pour un raccourci iOS Shortcuts (champ `headline` prêt à afficher tel quel).
- `pages/api/widget/card.ts` — HTML autonome (CSS inline, thème clair/sombre, aucune dépendance externe) pensé pour une appli tierce "page web → widget" (Scriptable, Widgy...) — rendu bien plus soigné que le texte brut de Shortcuts, demandé explicitement après retour utilisateur ("c'est moche").

Les deux endpoints sont rate-limités (60/h/jeton) et vérifiés contre un vrai compte avant toute mise en prod (2 baux réels, 1 validé/1 en attente, capture d'écran clair/sombre).

`WidgetSummaryResult` (le type retourné par `getWidgetSummary`) utilise un discriminant en chaîne (`kind: "ok" | "error"`), pas un booléen — **piège TypeScript réel rencontré ici** : sans `strictNullChecks` (désactivé dans ce projet), `tsc` ne rétrécit pas fiablement une union discriminée sur `ok: true`/`false`, confirmé par un cas isolé avant correction. À appliquer à toute nouvelle fonction qui renvoie un type `{ ok: true/false, ... }` dans ce repo.

Chaque outil "facturation/TEOM/eau" génère un aperçu d'email avant envoi (`iframe srcDoc` sandboxée) — pattern cohérent à travers les 3 outils concernés.

## `lib/landlord/dateOverlap.ts` : bon exemple de module partagé sans divergence

`daysInclusive()` / `overlapDaysInclusive()` (bornes incluses) — commentaire explicite : source unique partagée entre ces outils de prorata et les outils équivalents de l'assistant Loky (`assistantTools.ts`), **pour que le même calcul ne soit jamais réimplémenté différemment des deux côtés**. Contrairement à la saga "bail actif" (6 implémentations divergentes, voir `00-data-model.md`), ce module est un exemple à suivre.

## `SectionCompteurs.tsx` : code mort, pas un onglet caché

Résout une autre question laissée ouverte dans la doc du shell : ce fichier (19 lignes) est un **placeholder jamais monté nulle part** (`grep` ne trouve aucun import) — juste un écran "à venir" pour une future table `meter_readings` (index eau/élec/gaz par bien). Pas un sous-onglet actif de Finance ou d'ailleurs.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/dateOverlap.ts` | calcul de chevauchement de périodes, partagé avec l'assistant Loky |
| `components/landlord/sections/SectionSimulateursBailleur.tsx` | sous-outil "simulateurs", pas encore détaillé ici |
| `components/landlord/sections/SectionCompteurs.tsx` | placeholder non utilisé, à ignorer tant que `meter_readings` n'existe pas |

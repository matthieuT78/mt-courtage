# Cockpit bailleur — onglet Boîte à outils

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `properties`/`leases` (`archiveFilters.ts` utilisé correctement, aucune nouvelle occurrence du piège reconduction tacite trouvée ici).

`components/landlord/sections/SectionOutils.tsx` (4105 lignes) + `SectionSimulateursBailleur.tsx` (337 lignes, sous-outil monté ici — **résout une question laissée ouverte dans la doc du shell**).

## 6 outils (`ToolKey`), chacun un calculateur autonome

| Clé | Titre affiché | Rôle |
|---|---|---|
| `water` | Facturation eau | Répartition d'une facture d'eau entre logements (wizard 4 étapes : setup → facture → relevés → récap), deux méthodes d'allocation (`all_meters` / `principal_residual`) |
| `charges` | Répartition des charges | Répartir une charge par lots |
| `teom` | TEOM récupérable | Calcul de la taxe d'enlèvement des ordures ménagères récupérable auprès du locataire, au prorata |
| `regularization` | Régularisation des charges locatives | Régularisation annuelle charges provisionnées vs réelles |
| `preavis` | Calculateur de préavis | Durée de préavis de départ |
| `simulators` | Simulateurs bailleur | Monte `SectionSimulateursBailleur.tsx` |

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

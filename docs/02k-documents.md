# Cockpit bailleur — onglet Documents & modèles

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `subscriptions` (partage de documents avec le locataire géré côté [docs/02e-locataires.md](02e-locataires.md), pas ici).

`components/landlord/sections/SectionDocumentsTemplates.tsx` (906 lignes) + `SectionModeles.tsx` (1945 lignes, sous-onglet — **résout la dernière question de mapping laissée ouverte** dans la doc du shell).

## Deux sous-onglets (`DocTab`)

- **`vault`** (par défaut) — tous les fichiers générés par lokt (quittances, contrats, états des lieux...) centralisés en un seul endroit.
- **`modeles`** — monte `SectionModeles.tsx` : génération de courriers juridiques prêts à envoyer.

## `SectionModeles.tsx` : les modèles sont adossés à de vraies pages SEO publiques

`TEMPLATES` (export, consommé aussi par `SectionDocumentsTemplates.tsx`) liste les courriers disponibles, chacun avec un `category` (`courrier`/`gestion`), un fondement légal précis en sous-titre (ex. "art. 15 loi 89-462"), et pour plusieurs d'entre eux un `seoPath` pointant vers une page publique dédiée :

| Modèle | Fondement légal | Page SEO publique |
|---|---|---|
| Congé bailleur | art. 15 loi 89-462 | `/modele-lettre-conge-bailleur` |
| Mise en demeure loyer impayé | art. 24 loi 89-462 | `/modele-mise-en-demeure-loyer-impaye` |
| Révision du loyer (IRL) | art. 17-1 loi 89-462 | `/modele-notification-revision-loyer` |
| Restitution dépôt de garantie | art. 22 loi 89-462 | `/modele-restitution-depot-garantie` |
| Régularisation charges locatives | art. 23 loi 89-462, décret 87-713 | `/modele-regularisation-charges-locatives` |
| Demande justificatif assurance | art. 7g loi 89-462 | (pas de page dédiée) |
| Déclaration d'entrée / de départ locataire | — | (pas de page dédiée) |

**Lien à garder en tête pour le futur domaine "Simulateurs publics & SEO"** : ces pages publiques sont probablement les pages d'atterrissage qui renvoient vers cette génération de courrier dans le cockpit — à vérifier/documenter quand on abordera ce domaine, plutôt que de traiter les deux comme indépendants.

## Partage de documents avec le locataire : géré ailleurs

Le gating par plan (`planAllowsDocumentSharing`) ne vit pas dans ce fichier — il est appliqué côté [docs/02e-locataires.md](02e-locataires.md) (`SectionLocataires.tsx`), là où le bailleur active concrètement le partage avec un locataire donné. Rien à gater ici côté génération/stockage.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `components/landlord/sections/SectionModeles.tsx` | liste des modèles, génération des courriers |
| `pages/modele-*.tsx` | pages SEO publiques correspondantes (domaine pas encore documenté) |

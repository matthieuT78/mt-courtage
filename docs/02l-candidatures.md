# Cockpit bailleur — onglet Candidatures

> Cette section ne dépend pas de `useLandlordDashboard()` (le hook central documenté dans [docs/00-data-model.md](00-data-model.md)) — elle charge ses propres données (`listings`/`candidatures`) indépendamment. À garder en tête si on fait évoluer le hook central : cette section n'en bénéficiera pas automatiquement.

`components/landlord/sections/SectionCandidatures.tsx` (2024 lignes) + page publique `pages/candidature/[token].tsx`.

## Deux entités : `Listing` (annonce) et `Candidature` (dossier reçu)

Un `Listing` a un `token` public (URL de candidature partageable), un bien/lot associé, un loyer et un `income_ratio` (ratio revenus/loyer exigé). Chaque `Candidature` soumise contre ce token contient un dossier complet façon KYC : identité, 3 bulletins de salaire, avis d'imposition, justificatif de domicile — et le même jeu de pièces pour un garant éventuel (avec cas spécial Visale : `visale_number`, qui ne demande aucune pièce justificative).

Cycle de statut d'une candidature : `submitted` → `accepted` → `converted` (en locataire) — ou refusée (valeur non vue directement mais présumée symétrique).

## Scoring : une seule fonction, utilisée deux fois

`scoreProfile()` (local à ce fichier) est explicitement commenté comme **source unique de vérité** pour le score global ET le détail affiché (`ScoreBreakdown`) — pour ne jamais afficher un score et un détail qui ne correspondent pas. Calcule le revenu requis comme `rent_total × listing.income_ratio`, prend en compte le garant (sauf Visale, qui ne vérifie pas de pièce), seuils de badge : ≥72 "Profil solide", ≥48 "Profil acceptable", en dessous implicitement plus faible.

## Conversion en locataire : la jonction avec Baux

`convertToTenant()` appelle `POST /api/candidature/convert-to-tenant`, qui **dédoublonne par email** (`tenants.email` déjà existant pour ce `user_id` → renvoie le tenant existant, `already_exists: true`, pas de doublon créé). Une fois le tenant obtenu, navigation vers `baux` via `onNavigateDeep` avec `prefillCandidatureEmail`/`prefillTenantId`/`prefillPropertyId`/`prefillLotId` pour pré-remplir directement le formulaire de création de bail.

**Dépendance à surveiller** : cette chaîne Candidatures → Baux repose sur la stabilité des clés de `navigateDeep()` (documentées dans [docs/02-espace-bailleur-shell.md](02-espace-bailleur-shell.md)). Renommer `prefillCandidatureEmail` ou l'un des autres champs casserait ce pré-remplissage sans erreur visible (juste un formulaire vide à la place d'un formulaire pré-rempli).

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `pages/candidature/[token].tsx` | page publique où le candidat soumet son dossier |
| `pages/api/candidature/convert-to-tenant.ts` | conversion candidature → tenant, dédoublonnage par email |

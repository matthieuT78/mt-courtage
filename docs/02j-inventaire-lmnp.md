# Cockpit bailleur — onglet Inventaire LMNP

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `leases` (`lease_kind`, `status` — utilisés correctement ici, pas de piège reconduction tacite dans ce module), `properties` (`delegated_services`).

`components/landlord/sections/SectionInventaire.tsx` (1139 lignes) + `lib/landlord/lmnpInventory.ts` (128 lignes, le module partagé — déjà croisé depuis Dashboard et Finance).

## `lib/landlord/lmnpInventory.ts` : bon exemple de source unique, à citer en référence

Ce module mérite d'être lu avant de le modifier — c'est l'un des mieux commentés du projet sur le "pourquoi", pas juste le "quoi". Points clés :

- **`LMNP_REQUIRED_ITEMS`** : les 18 éléments obligatoires pour un logement meublé (décret n° 2015-981), utilisée à la fois pour l'initialisation de la liste ici et par l'assistant Loky (calcul de ce qui manque) — jamais dupliquée. Quantités vaisselle/ustensiles fixées à 4 par convention sectorielle (le décret ne fixe pas de nombre), documenté comme tel dans le code.
- **Éligibilité déterminée UNIQUEMENT par `lease.lease_kind`** (`FURNISHED_LEASE_KINDS` : `furnished_primary`, `furnished_student`, `mobility`) et `lease.status === "active"` — **explicitement pas** par le régime fiscal choisi en Finance (`property_finance.tax_regime`). Raison documentée dans le code : le régime fiscal est facultatif/souvent non renseigné, le type de bail est obligatoire à la création — une seule source de vérité évite un déclenchement imprévisible selon que Finance a été rempli ou non.
- **Exception déléguée** : un bien dont `delegated_services` contient `bail_edl` n'est jamais soumis à l'inventaire LMNP de lokt — ce n'est pas le bailleur qui gère ce document légal dans ce cas.
- **Variante par lot** (`lotRequiresLmnpInventory`) pour un immeuble multi-lots : chaque lot a sa propre obligation, un lot nu dans un immeuble dont un autre lot est meublé n'est pas concerné.
- `leaseRequiresLmnpInventory()` est le point d'entrée unique recommandé — bascule automatiquement lot vs bien selon que le bail a un `lot_id`.

### Petite incohérence cosmétique repérée (pas un bug)

Un commentaire de ce fichier écrit les valeurs de régime fiscal `lmnp_real`/`nu_real` (anglais), alors que `SectionDeclaration.tsx` ([docs/02g-finance.md](02g-finance.md)) utilise réellement `lmnp_reel`/`nu_reel` (français, `regime.endsWith("reel")`). Le commentaire ne pilote aucun code (ce module n'utilise pas `tax_regime` du tout, volontairement — voir ci-dessus), donc sans conséquence fonctionnelle — juste une note à corriger si on retouche ce commentaire un jour.

## `SectionInventaire.tsx` : suivi par bien, statut par élément

`getLmnpItemStatus()` (dans `lmnpInventory.ts`) retourne `ok`/`missing`/`partial`/`replace` à partir de `actual_quantity` vs `required_quantity` et `condition` — même fonction utilisée pour le détail ici et pour le badge de conformité ailleurs (Dashboard), pour ne jamais afficher deux pourcentages différents sur le même bien.

`calcReplacementBudget()` additionne le coût de remplacement des éléments non conformes — chiffre potentiellement réutilisable pour la déduction d'amortissement mobilier en régime réel ([docs/02g-finance.md](02g-finance.md)), lien pas vérifié ici.

À la création d'un bien/bail concerné, la liste est initialisée depuis `LMNP_REQUIRED_ITEMS` ; une réconciliation (`missingCanonical`) détecte les éléments canoniques absents d'un inventaire déjà existant (ex. liste réglementaire mise à jour après coup).

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/lmnpInventory.ts` | éligibilité LMNP, liste légale, statut de conformité — source unique |
| `lib/landlord/assistantTools.ts` | consomme la même liste côté assistant Loky |

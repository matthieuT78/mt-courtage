# Cockpit bailleur — panneau "Logement en transition" (départ locataire)

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `leases` (**référence à suivre** pour tout calcul de reconduction tacite — voir ci-dessous), `properties` (`status` archivé exclu).

`components/landlord/sections/TransitionPanel.tsx` (457 lignes), monté depuis `SectionDashboard.tsx` (pas depuis `SectionBaux.tsx` — confirmé dans [docs/02-espace-bailleur-shell.md](02-espace-bailleur-shell.md)). Logique pure extraite dans `lib/landlord/leaseTransition.ts` (testée, `tests/unit/isInTransition.test.ts`).

## ⭐ `isInTransition()` : LA référence correcte pour la reconduction tacite — à citer partout ailleurs

En documentant les 6 occurrences du piège "`end_date` brut" trouvées et corrigées aujourd'hui (voir `00-data-model.md`), celle-ci n'en fait pas partie — **elle était déjà correcte**, et sert maintenant de modèle. Points qui en font la référence :

- Calcule l'échéance réelle via `computeLeaseWatchInfo()` pour un bail actif, **jamais** `lease.end_date` brut.
- **Exclut explicitement un bail dont la reconduction tacite est toujours active** (`watchInfo.renewalEnabled`) — pas seulement "ne pas le casser", mais une vraie règle produit : afficher "Départ de locataire" sur un bail qui se reconduit tout seul serait un faux signal, pas juste une imprécision de date.
- Exclut les biens archivés (le propriétaire a sciemment sorti le bien de la gestion active).
- Détecte un successeur déjà en place (bail `ended` + bail `active` suivant sur le même bien) pour arrêter d'afficher la transition une fois le logement relué.
- Compare la fenêtre de détection (`endDate` recalculée) et pas `lease.end_date` brut, avec un commentaire explicite sur pourquoi ça change le résultat pour un bail déjà reconduit plusieurs fois.
- Clampe la fenêtre "6 mois à l'avance" sur le dernier jour réel du mois cible (pas de débordement sur un 31 qui n'existe pas 6 mois plus tard).

**Si on consolide un jour les 6 implémentations corrigées aujourd'hui en un seul module partagé, c'est ce fichier qui devrait servir de base.**

## Les 5 étapes suivies (`StepKey`)

`edl` (état des lieux de sortie), `caution` (restitution), `annonce`, `candidat_retenu`, `nouveau_bail` — correspond aux 3 scénarios de départ déjà documentés côté [docs/02e-locataires.md](02e-locataires.md), vu ici sous l'angle "remise en location" plutôt que "archivage du locataire".

## Délai légal de restitution de caution : les deux seuils affichés, pas un choix automatique

`cautionOneMonthDeadline` / `cautionTwoMonthDeadline` (1 mois si l'EDL de sortie ne révèle aucune dégradation, 2 mois sinon — art. 22, loi du 6 juillet 1989). **Ce panneau-ci ne compare pas automatiquement les EDL entrée/sortie** pour trancher lequel s'applique — décision volontaire de montrer les deux plutôt que de présumer. Lié : `hasEntryReport` prévient explicitement le bailleur si l'EDL d'entrée manque au dossier, avant qu'il ne découvre l'impossibilité de comparer une fois lancé dans le processus.

**Précision apportée en documentant [docs/02q-etat-des-lieux.md](02q-etat-des-lieux.md)** : une comparaison automatique élément par élément (`entryComparisonMap`, `degradedItemsCount`) existe bien, mais côté `SectionEtatDesLieux.tsx`, pendant la création de l'EDL de sortie — elle n'est simplement pas branchée sur l'affichage de ce panneau-ci pour choisir automatiquement entre 1 et 2 mois. Les deux écrans ne se contredisent pas, ils ne sont juste pas connectés entre eux.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/leaseTransition.ts` | `isInTransition()` — logique pure, testée |
| `tests/unit/isInTransition.test.ts` | suite de tests dédiée |

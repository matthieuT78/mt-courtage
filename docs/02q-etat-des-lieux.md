# Cockpit bailleur — onglet États des lieux

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `properties`/`leases` (`isActivePropertyLike`/`isEDLSelectableLease` d'`archiveFilters.ts`, utilisés correctement). Réutilise aussi la signature électronique ([docs/04-signature-electronique.md](04-signature-electronique.md)) et le module LMNP ([docs/02j-inventaire-lmnp.md](02j-inventaire-lmnp.md)) plutôt que de les redéfinir.

`components/landlord/sections/SectionEtatDesLieux.tsx` — **le plus gros fichier du cockpit (5145 lignes)**, documenté en dernier comme convenu. États des lieux d'entrée et de sortie, pièce par pièce, élément par élément, avec photos.

## Modèle de données : Report → Room → Item → Photo

`InventoryReport` (`report_type: "entry"|"exit"`, `status: "draft"|"ready"|"signed"|"archived"` — **même vocabulaire que `lease_contract_documents.status`**, cohérent avec la distinction déjà posée dans `00-data-model.md` entre statut du bail et statut d'un document) → `InventoryRoom` → `InventoryItem` (`condition: "neuf"|"tres_bon"|"bon"|"moyen"|"mauvais"`) → `InventoryPhoto`. `attachment_status: "attached"|"standalone"` distingue un rapport rattaché à un bail d'un rapport autonome.

Assistant de création en 4 étapes (`WizardStep`) : `intro` → `config` → `rooms` → `finalize`. Des presets de pièces (`templateItemsForRoomKey`, `guessPresetKeyFromRoomName`) pré-remplissent une liste d'éléments typiques par type de pièce plutôt que de faire tout saisir à la main.

**Nuance sur les conditions** : `neuf`/`tres_bon` sont traités comme des nuances de "bon" (rien à signaler) dans l'UI de saisie rapide — seuls `moyen`/`mauvais` signalent un problème. `CONDITION_RANK` (neuf=0 → mauvais=4) permet de comparer deux conditions entre elles.

## Comparaison entrée/sortie : existe au niveau élément, mais pas branchée sur le délai légal de caution

Pendant la création d'un EDL de sortie, l'app charge les pièces/éléments de l'EDL d'entrée correspondant (`entryComparisonMap`, clé `pièce|catégorie|libellé` normalisée) et calcule `degradedItemsCount` (éléments dont la condition a empiré). **C'est une vraie comparaison automatique au niveau élément** — à ne pas confondre avec la question différente posée dans [docs/02p-transition-depart.md](02p-transition-depart.md) : le panneau "Logement en transition" affiche encore les deux délais légaux de restitution de caution (1 mois / 2 mois) côte à côte, sans se brancher sur ce `degradedItemsCount` pour en déduire lequel s'applique. **Les deux affirmations sont compatibles, pas contradictoires** — la comparaison existe pour aider à remplir l'EDL de sortie, mais rien ne relie aujourd'hui son résultat à la décision du délai de restitution affichée ailleurs. Connexion possible mais non faite — à garder en tête si on fait évoluer l'un des deux écrans.

## Intégration avec l'inventaire LMNP : même module réutilisé, pas redéfini

Troisième endroit (après `SectionInventaire.tsx` et le Dashboard) à consommer `lib/landlord/lmnpInventory.ts` sans divergence : à la création d'un EDL d'**entrée** pour un bail qui nécessite l'inventaire LMNP (`leaseRequiresLmnpInventory()`), les éléments obligatoires sont synchronisés automatiquement, et `getLmnpItemStatus()` calcule leur conformité — le même calcul que dans l'onglet dédié. L'EDL d'entrée sert donc aussi de point de saisie pour l'inventaire LMNP, pas seulement de constat des lieux.

## Signature : réutilise le système déjà documenté, pas de mécanisme séparé

`POST /api/signatures/create` ([docs/04-signature-electronique.md](04-signature-electronique.md)) — même infrastructure que pour les baux. Une fois `status` à `signed` ou `archived`, le rapport est verrouillé (`isLocked`) : plus aucune modification possible.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/lmnpInventory.ts` | éligibilité/conformité LMNP, réutilisé ici |
| `pages/api/signatures/create.ts` | signature électronique, réutilisée ici |
| `components/RepairsGuideCard.tsx` | guide de répartition des réparations (locataire/bailleur), affiché en contexte |

## ✅ Audit du 2026-12-08 : 2 gaps corrigés

- **Historique du bien** : un EDL signé/archivé n'apparaissait jamais dans `pages/api/landlord/property-history.ts`, contrairement aux courriers et événements manuels. Corrigé — voir l'entrée `inventory_reports` dans [docs/00-data-model.md](00-data-model.md) et le détail dans [docs/02c-biens.md](02c-biens.md).
- **Page publique `/etats-des-lieux-documents`** : son titre/meta promettaient un "modèle" téléchargeable, mais aucun fichier n'était proposé — juste une checklist en texte. Corrigé en ajoutant un vrai modèle PDF vierge téléchargeable sans inscription (`public/documents/modele-etat-des-lieux-lokt.pdf`, généré par `scripts/generate-edl-template-pdf.mjs` — document statique, à relancer manuellement si son contenu doit changer, pas régénéré à la volée).

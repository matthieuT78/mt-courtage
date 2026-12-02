# Documentation fonctionnelle & technique

Ce repo maintient une documentation sous `docs/` (index : `docs/README.md`), sur deux niveaux :
- `docs/00-data-model.md` : entités/fonctions partagées entre plusieurs domaines, avec invariants et liste des consommateurs.
- `docs/NN-*.md` : une section par domaine fonctionnel.

**Avant de modifier une table, une colonne ou une fonction qui apparaît dans `docs/00-data-model.md`** : lire la liste de ses consommateurs dans ce fichier et vérifier l'invariant de chacun avant de changer le comportement. C'est précisément le mécanisme destiné à éviter qu'un changement dans un domaine casse silencieusement un autre domaine qui dépend de la même donnée.

**Règle impérative de mise à jour** (dans le même commit que le changement de code, pas après coup) :
1. Modification d'un domaine déjà documenté sous `docs/NN-*.md` → mettre à jour ce fichier.
2. Modification d'une entité listée dans `docs/00-data-model.md` → vérifier ses consommateurs, puis mettre à jour l'entrée si l'invariant ou les consommateurs changent.
3. Nouvelle utilisation d'une entité déjà cataloguée dans `docs/00-data-model.md` (même depuis un domaine pas encore rédigé) → s'ajouter comme consommateur.
4. Entité touchée par ≥ 2 domaines mais absente de `docs/00-data-model.md` → l'y ajouter à cette occasion, sans attendre que l'audit section par section y arrive.

Un fichier qui diverge du code trompe plus qu'il n'aide. En cas de doute entre la doc et le code, le code fait foi — corriger la doc immédiatement, ne pas la laisser diverger.

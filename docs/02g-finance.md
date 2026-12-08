# Cockpit bailleur — onglet Finance (+ sous-onglet Déclaration)

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `transactions` (le module `performanceCalc.ts`, né de 3 incidents réels — lecture obligatoire avant tout calcul de revenu/dépense), `leases` (`getLeaseRentPeriod()`, maintenant corrigé pour la reconduction tacite), `properties` (`isActivePropertyLike`, correctement utilisé ici).

`components/landlord/sections/SectionFinance.tsx` (4268 lignes) + `SectionDeclaration.tsx` (1496 lignes, embarqué comme sous-onglet).

## Un seul onglet nav, deux vues internes

`navigateDeep(..., { financeTab: "finance" | "declaration" })` (cf. [docs/02-espace-bailleur-shell.md](02-espace-bailleur-shell.md)) permet de cibler directement l'un des deux. `SectionDeclaration` n'est **pas** un onglet séparé dans `navigation.ts` — c'est un composant importé et monté conditionnellement à l'intérieur de `SectionFinance.tsx` selon un state local `FinanceTab`. Ça répond à une question laissée ouverte dans la doc du shell.

## Grand livre (`transactions`) : voir `00-data-model.md` avant de toucher à un calcul

Le point le plus important de cette section n'est pas dans `SectionFinance.tsx` lui-même mais dans `lib/landlord/performanceCalc.ts`, partagé avec Performance et le Dashboard. Trois bugs réels déjà corrigés y sont documentés en commentaire (double comptage loyer agence, ratio charges/loyer gonflé, caution comptée comme revenu) — toute nouvelle fonctionnalité financière doit passer par ses fonctions plutôt que sommer `transactions` à la main.

## Amortissement de prêt (`lib/landlord/loanAmortization.ts`)

Calcule un vrai tableau d'amortissement mois par mois (montant, taux, durée, différé partiel/total) plutôt que de faire saisir une mensualité/intérêts fixes à la main. Raison explicite dans le code : la part d'intérêts d'une mensualité diminue mécaniquement chaque mois même à taux fixe — un montant d'intérêts statique serait faux dès la 2e année, **ce qui fausserait directement la déduction LMNP réel** (régime fiscal dont dépend `SectionDeclaration.tsx`). Seule source de vérité pour ce calcul — ne pas réimplémenter un calcul d'intérêts simplifié ailleurs.

## `SectionDeclaration.tsx` : les régimes fiscaux gérés

5 régimes (`Regime` type) : `lmnp_micro`, `lmnp_reel`, `nu_micro`, `nu_reel`, `pinel`. Dérivés de `property_finance.tax_regime` par bien, groupés en catégories fiscales (`fiscalGroups.lmnp`/`nu`/`pinel`). `isReal`/`isMicro` dérivés du suffixe du régime (`_reel`/`_micro`).

Seuils d'abattement 2026 codés en dur (commentaire explicite dans le fichier) : meublé de tourisme non classé → abattement 30 %, seuil 15 000 € ; meublé de tourisme classé → abattement 50 %. **Ces seuils sont fixés par la loi de finances et réévalués chaque année** — à vérifier/mettre à jour à chaque nouvelle loi de finances, ne pas supposer qu'ils restent valables d'une année sur l'autre (cf. l'article invité rédigé pour Corentin/Indy sur ce même sujet, où ces chiffres ont été volontairement omis faute de certitude sur leur validité 2026 au moment de la rédaction — ils sont confirmés ici dans le code de l'app).

`FURNISHED_LEASE_KINDS` (`lib/landlord/lmnpInventory.ts`) = `furnished_primary`, `furnished_student`, `mobility` — ce sont les `lease_kind` qui comptent comme "meublé" pour la LMNP. `empty_primary`/`professional` n'en font pas partie (location nue / bail professionnel, hors LMNP par définition).

## ✅ Audit du 2026-12-08 : 4 gaps corrigés

- **Plafond du déficit foncier non appliqué** : `realNuBase` (résultat nu réel négatif) était affiché/exporté brut, sans jamais être plafonné au montant réellement imputable sur le revenu global. Corrigé avec `DEFICIT_FONCIER_IMPUTABLE_CAP = 10_700` : le "montant" affiché dans le bloc "ce que vous déclarez" est désormais `min(déficit, 10 700€)`, avec une note explicite sur le surplus reporté 10 ans sur les revenus fonciers (et mention du plafond doublé 21 400€ pour travaux énergétiques, non détecté automatiquement — à vérifier).
- **Pinel multi-biens blendé à tort** : contrairement au nu/LMNP (où agréger plusieurs biens du même régime dans un seul dossier est correct — un seul formulaire 2044/2031 pour tous), **chaque investissement Pinel a sa propre année d'acquisition/prix/durée d'engagement** ; l'ancien code ancrait toujours le calcul sur le 1er bien Pinel tout en import­ant les loyers de tous les biens Pinel dedans. Corrigé : `pinelPropertyId` est maintenant un vrai état sélectionnable, `relevantPropertyIds` ne scope plus que sur le bien sélectionné, et un bandeau avertit explicitement quand il y a ≥2 biens Pinel qu'un seul dossier à la fois est géré.
- **Report d'amortissement LMNP (`lmnpCarryForward`) écrasé sans condition** : à chaque sauvegarde, le dossier N+1 était réécrit avec le report de N, même si l'utilisateur avait déjà saisi/corrigé sa propre valeur pour N+1. Corrigé avec un flag `lmnpCarryForwardAuto` dans `data` : `false` quand l'utilisateur sauvegarde lui-même son dossier (valeur à respecter), `true` quand c'est la propagation automatique qui l'a écrit (valeur qu'il est sûr d'écraser à nouveau plus tard). La propagation reste à un seul cran (N→N+1 uniquement, jamais de cascade vers N+2) — limitation connue, pas corrigée ici.
- **Aucune détection SCI** : l'outil calcule toujours une déclaration à l'impôt sur le revenu (micro-foncier/BIC, abattements personnels), sans jamais vérifier si le bailleur est une société. Corrigé a minima : lecture de `profiles.company_name` (même champ que `landlord_is_company` dans `LeaseContractWizard.tsx`) et bandeau d'avertissement rouge si renseigné — pas de calcul IS, juste un signal pour ne pas se fier aux chiffres dans ce cas.

## ✅ Correction du 2026-12-08 : amortissement immobilier LMNP absent (gap bien plus important que les 4 ci-dessus)

Un commentaire du code affirmait que "l'immobilier n'est pas déductible en LMNP non-professionnel" — **c'est faux**, vérifié par recherche externe : le bâtiment (hors terrain) est amortissable sur 25-40 ans en LMNP non-pro réel, sous la même règle que le mobilier (ne peut jamais créer/aggraver un déficit). Seul `amortizationMobilier` existait ; l'outil sous-estimait donc fortement le résultat réel LMNP pour la quasi-totalité de ses utilisateurs, et pouvait recommander le mauvais régime (micro-BIC vs réel) en conséquence.

**Décision de design (discutée avant implémentation)** : ajout d'un champ `amortizationImmobilier` avec une **estimation automatique suggérée** (jamais imposée — bouton "Appliquer", jamais d'écrasement silencieux du champ), calculée comme `(prix d'achat + frais de notaire + frais d'agence + travaux) × (1 − part terrain) ÷ durée`, avec part terrain (défaut 15 %) et durée (défaut 30 ans) **visibles et modifiables** par l'utilisateur. Réutilise les mêmes données `property_finance` déjà saisies pour le prêt et pour Pinel — jamais une nouvelle donnée redemandée.

**Un seul pool de report (`lmnpCarryForward`), pas deux pools séparés mobilier/immobilier** : répartir un plafonnement entre deux catégories d'actifs quand les amortissements dépassent le résultat disponible est un arbitrage comptable réel (quel actif "consommer" en premier), sans règle légale qui l'impose — lokt ne doit pas se substituer à ce choix (positionnement explicite : *aide* à la déclaration, pas comptable). Le hint du champ `lmnpCarryForward` invite désormais explicitement un nouvel utilisateur arrivant avec un historique fiscal déjà en cours (amortissements déjà partiellement consommés avant lokt) à saisir lui-même son stock de départ.

**Ce qui reste volontairement non fait, évoqué pendant l'audit** : pas de suivi année par année du déficit foncier (nu réel) façon tableau avec origine/expiration — contrairement au LMNP, un déficit foncier excédant 10 700€/an et reporté sur les revenus fonciers des 10 années suivantes n'est tracké nulle part dans l'outil. Gap identifié mais non corrigé à cette occasion.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/performanceCalc.ts` | classification revenu/dépense, partagée Finance/Performance/Dashboard (voir `00-data-model.md`) |
| `lib/landlord/loanAmortization.ts` | tableau d'amortissement de prêt, seule source de vérité |
| `lib/landlord/lmnpInventory.ts` | `FURNISHED_LEASE_KINDS` et logique de conformité d'inventaire LMNP |
| `lib/rentPaymentFinance.ts` | écriture dans `transactions` depuis les paiements/quittances |

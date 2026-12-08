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

## ✅ Correction du 2026-12-08 : registre du déficit foncier reporté (nu réel / Pinel)

Gap signalé juste au-dessus, finalement corrigé le même jour après discussion explicite sur l'exposition légale ("il faut se couvrir au max"). Contrairement au LMNP (report illimité dans le temps → un seul total suffit), le déficit foncier a une vraie règle d'expiration à 10 ans — un simple total blendé aurait laissé lokt afficher comme "disponible" un déficit légalement expiré. D'où un vrai registre (`foncierDeficitLedger: Array<{ year, amount }>`), pas un nombre unique.

**Deux corrections liées, dans le même calcul :**

1. **Exclusion des intérêts du plafond** (bug du 1er correctif du jour, découvert en creusant) : la part du déficit qui vient des **intérêts d'emprunt** n'est jamais imputable sur le revenu global, quel que soit son montant — seule la part venant des *autres* charges (CFE incluse) l'est, plafonnée à 10 700€/an. Règle vérifiée (BOFIP). Calcul en deux étapes : `receiptsTotal - interest` d'abord (ce qui dépasse en négatif = déficit "intérêts", toujours reporté foncier) puis le reste des recettes couvre les autres charges (ce qui dépasse = déficit "autres charges", plafonné puis reporté).
2. **Registre par année d'origine, consommé du plus ancien au plus récent (FIFO)** contre un résultat positif ultérieur, avec expiration des entrées de plus de 10 ans (`foncierLedgerActive`/`foncierLedgerExpired`). Un bandeau rouge liste explicitement les entrées expirées. Bootstrap manuel possible (bouton "+ Ajouter un report antérieur") pour un utilisateur qui arrive avec un historique déjà en cours.

**Propagation N→N+1** : même mécanique de garde-fou que `lmnpCarryForward` (flag `foncierDeficitLedgerAuto`, jamais d'écrasement d'un registre déjà corrigé à la main), appliquée à `nu_reel` et `pinel` indépendamment.

## ✅ Re-audit du 2026-12-08 (demandé explicitement : "vérifie que TOUT est ok") : 1 bug réel trouvé et corrigé

En re-vérifiant le code ligne par ligne (pas juste en relisant ce qui venait d'être écrit) et en exécutant une simulation numérique sur plusieurs années :

- **Bug de propagation à zéro, sur LMNP ET déficit foncier** : la condition de propagation N→N+1 exigeait `amortizationDeferred > 0` (LMNP) / `foncierLedgerNext.length > 0` (foncier) — si un dossier N recalculé consommait intégralement un report auparavant non-nul (déferred/ledger retombant à 0), la propagation était **sautée**, laissant une valeur périmée sur N+1 si elle avait été propagée lors d'une sauvegarde antérieure. Corrigé : on propage toujours (même 0/vide), le garde-fou `*Auto === false` protège déjà les cas à préserver.
- **3 affichages non alignés sur le registre** trouvés et corrigés par cohérence (utilisaient encore `realNuBase` brut au lieu de la valeur après application du registre) : la comparaison visuelle micro/réel, l'alerte "réel semble plus favorable", et `recommendedMode`.
- **Simulation numérique exécutée** (pas juste relue) sur 3 scénarios : déficit intérêts+charges consommé sur 2 ans suivants, expiration à 10 ans, dépassement du plafond 10 700€ sur la part hors-intérêts — les 3 correspondent exactement au calcul attendu manuellement.

## ✅ Vérification end-to-end du 2026-12-08 (compte jetable + Playwright, pas que du code lu)

Au-delà de la relecture + simulation ci-dessus, test complet sur un compte Supabase jetable (créé puis supprimé avec toutes ses données) contre un serveur dev dédié :

- **Registre déficit foncier confirmé en conditions réelles** : scénario 2023 (déficit 6 000€, intérêts+charges) → 2024 (consommation partielle) → re-sauvegarde de 2023 sans déficit → **le registre périmé sur 2024 repasse bien à vide**, preuve directe que le fix de la propagation à zéro fonctionne (pas juste en simulation).
- **Amortissement immobilier LMNP** : suggestion affichée et calculée correctement (167 000€ × 0,85 ÷ 30 = 4 732€, exact), bouton "Appliquer" fonctionnel, report automatique confirmé.
- **Bannière SCI** : confirmée à l'affichage après avoir renseigné `company_name`.
- **Bug réel trouvé en testant le sélecteur Pinel multi-biens** (pas en relisant le code — invisible à la simple lecture) : changer la sélection mettait à jour le dossier ciblé (bon scope de calcul) mais **laissait l'adresse et le prix d'acquisition affichés sur l'ancien bien** — un utilisateur qui ne les corrige pas à la main aurait sauvegardé le mauvais prix d'acquisition pour le nouveau bien. Corrigé en extrayant l'auto-remplissage dans `applyPinelPropertyAutofill()`, appelée aussi bien au chargement initial qu'au changement de sélection.

Non testé en direct (hors de portée du sélecteur d'années, limité aux 4 dernières années) : l'expiration réelle à 10 ans d'une entrée du registre — validée uniquement par simulation numérique (voir ci-dessus).

**Limitation connue, assumée** : `nu_reel` et `pinel` sont deux dossiers séparés dans lokt (deux lignes `tax_declarations` distinctes), chacun avec son propre registre. Légalement, le déficit foncier est unique au niveau du foyer fiscal, toutes propriétés en location nue confondues (Pinel inclus) — un bailleur avec à la fois un bien nu réel ET un Pinel aura donc deux registres distincts dans lokt au lieu d'un seul pot commun. Pas corrigé ici (demanderait de fusionner l'architecture par catégorie fiscale existante, un chantier plus large) — à garder en tête si ce cas de figure devient fréquent.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/landlord/performanceCalc.ts` | classification revenu/dépense, partagée Finance/Performance/Dashboard (voir `00-data-model.md`) |
| `lib/landlord/loanAmortization.ts` | tableau d'amortissement de prêt, seule source de vérité |
| `lib/landlord/lmnpInventory.ts` | `FURNISHED_LEASE_KINDS` et logique de conformité d'inventaire LMNP |
| `lib/rentPaymentFinance.ts` | écriture dans `transactions` depuis les paiements/quittances |

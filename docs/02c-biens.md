# Cockpit bailleur — onglet Biens

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `properties`, `property_lots` (✅ gap de gating corrigé le 2026-12-01 : trigger serveur ajouté sur `property_lots`), `leases` (✅ `isLeaseCurrent` consolidée le 2026-12-02 dans `isLeaseActiveOn()` partagé — voir `00-data-model.md`), `rent_payments`, `tenant_payment_reminder_sends`, `transactions`, `rent_receipts`, `property_events` (ces cinq dernières via l'historique ci-dessous), `subscriptions` (précédent de dérive à 3 sources sur la limite de biens).

`components/landlord/sections/SectionBiens.tsx` (2555 lignes). CRUD des biens du bailleur : création/édition, immeubles multi-lots, photos, DPE/GES, services délégués à une agence.

## Le concept central : immeuble = plusieurs "unités" (lots), bien simple = 1 unité

Un bien de type `building` peut avoir des `property_lots` (chacun loué séparément, avec ses propres surface/pièces/DPE/GES). Un bien simple (appartement, maison, garage...) n'a jamais de lot et se comporte comme une unité unique — "aucune régression possible" dixit le commentaire du code, le calcul d'un bien simple reste inchangé qu'il ait ou non le concept de lot.

Cette notion d'unité sert à deux choses :
1. **Les statistiques de parc** (`parcStats`, occupancy par "unité" plutôt que par bien) — un immeuble à 3 lots compte 3 occupations distinctes possibles, pas une seule.
2. **La limite de plan côté client** (`activePropertyLimit`) — voir le gap ⚠️ documenté dans `00-data-model.md`, cette limite par unité n'a pas d'équivalent serveur.

### Règles de gating client observées (à connaître avant de toucher au formulaire de lots)

- Le 1er lot d'un immeuble ne change rien au total d'unités (il remplace le bien lui-même comme unité) — c'est à partir du **2e lot** que chaque ajout compte comme une unité de plus.
- L'option "Immeuble (plusieurs lots)" dans le formulaire de création n'est proposée que si le plan autorise plus d'un logement actif — affichée grisée (pas masquée) pour rester découvrable, sauf en édition d'un immeuble déjà existant après un downgrade (jamais grisée dans ce cas, pour ne pas bloquer l'édition d'un existant).
- Les lots saisis **avant que le bien lui-même n'existe** (formulaire de création d'immeuble) restent en mémoire locale (`pendingLots`) et sont insérés en une seule fois avec le bien à la validation — pour ne jamais forcer un premier enregistrement juste pour "débloquer" la saisie des lots suivants. La limite de plan sur ces lots en attente est calculée localement (sur `pendingLots.length`), pas en base.

## DPE / GES

Couleurs et plages officielles des classes A→G codées en dur (`DPE_COLORS`, arrêté du 22 décembre 2021) — ne pas réinventer un code couleur différent ailleurs dans le produit pour la même classe énergétique. Le détail de la logique réglementaire (validité du DPE, gel du loyer F/G) vit dans `PropertyDpePanel.tsx` (composant séparé, pas encore documenté en détail ici).

## Services délégués à une agence (`delegated_services`)

`lib/landlord/delegatedServices.ts` liste 3 services (`mise_en_location`, `bail_edl`, `gestion_courante`) — **source unique explicitement commentée dans le code** pour éviter la dérive entre le formulaire du bien (ici), l'onboarding (`OnboardingWizard.tsx`), et le cron d'alertes (`landlord-alerts.ts`). C'est le bon modèle à suivre : contrairement à la logique "bail actif" (dupliquée à plusieurs endroits, cf. `00-data-model.md`), ce concept-ci a bien un seul fichier source importé partout.

## Historique d'un bien (Phase 1 lecture + Phase 2 déclaration manuelle — en cours de validation sur localhost, pas poussé en prod)

Agrège en lecture ce qui existe déjà dans plusieurs tables plutôt que de dupliquer une source : `leases` (création, dépôt, révision IRL, clôture), `rent_payments` (loyers confirmés payés), `tenant_payment_reminder_sends` (relances envoyées), `transactions` (écritures Finance du bien, dont les quittances), `property_events` (déclarations manuelles, voir plus bas). Endpoint de lecture : `pages/api/landlord/property-history.ts` (`GET ?propertyId=&lotId=`).

**Rattaché au bien (ou au lot), jamais au bail.** Décision explicite : "un bien reste, un locataire sort, l'historique c'est ça" — l'historique doit rester continu à travers les baux successifs d'un même bien/lot, pas repartir de zéro à chaque changement de locataire. C'est pour ça que l'endpoint lit **tous** les baux d'un bien/lot (`draft`/`active`/`ended` confondus), à rebours du filtre `status === "active"` qu'on voit ailleurs dans le code sur `leases` (voir l'entrée `leases` dans `00-data-model.md`).

### UI : panneau latéral, pas un modal centré

`SectionBiens.tsx` : état `historyPanel`/`historyPanelVisible`/`openHistoryPanel`/`closeHistoryPanel`. Un modal centré a été essayé puis abandonné sur retour direct ("une popup ne fait pas l'affaire, surtout si elle est longue") — un historique peut facilement dépasser la hauteur d'un modal, qui reste de toute façon de taille contrainte. Le panneau occupe toute la hauteur de l'écran, ancré à droite (`fixed inset-0 ... justify-end`, slide-in via `translate-x`), avec en-tête fixe et liste qui défile seule en dessous — pas de limite pratique sur la longueur de l'historique.

Deux points d'entrée, selon qu'on cible un bien simple ou un lot précis d'un immeuble :
- Tuile du bien (`!archived && !isBuilding`) → bouton "Voir l'historique" direct, pas d'ambiguïté sur quel lot cibler puisqu'il n'y en a pas.
- Panneau "Pilotage occupation" → "Lecture par bien" (une ligne par `row` de `parcStats.rows`, donc déjà au grain lot pour un immeuble) → bouton "Historique" par ligne, avec `lotId` renseigné quand `row.lot` existe. C'est le seul accès à l'historique pour un immeuble multi-lots — la tuile elle-même n'a pas de lot par défaut à cibler.

Les deux pointent vers la même `openHistoryPanel(propertyId, lotId, label)` et le même cache `historyById` (clé = `lotId || propertyId`).

### Lignes cliquables : téléchargement direct de la quittance

Chaque événement de type `finance` dont la `transactions.receipt_id` n'est pas nulle (une quittance confirmée, pas une écriture manuelle) porte ce `receiptId` jusqu'au client. La ligne devient alors un vrai bouton (icône téléchargement, hover, état chargement/erreur) : `downloadReceipt(receiptId)` appelle `POST /api/receipts/signed-url` (même endpoint que `SectionQuittances.tsx`, voir l'entrée `rent_receipts` dans `00-data-model.md`) puis ouvre l'URL signée dans un nouvel onglet. **Toute nouvelle source d'événement qui voudrait proposer un téléchargement doit réutiliser ce même endpoint**, ne jamais construire une URL de storage à la main côté client.

**Relances impayé** : la branche `tenant_payment_reminder_sends` est câblée dès la Phase 1 (pas une extension à venir) — si rien n'apparaît pour un bail donné, c'est qu'aucune relance n'a jamais été déclenchée pour ce bail (loyer toujours payé à l'heure), pas un trou de la fonctionnalité.

### Phase 2 : déclaration manuelle d'événements (`property_events`)

Table dédiée (migration `20261202150000_property_events.sql`, colonnes : `property_id`, `lot_id` nullable, `kind` ∈ `sinistre`/`reparation`/`entretien`/`autre`, `title`, `description` nullable, `occurred_at`, `transaction_id` nullable). **Aucune valeur légale/contractuelle** — pur suivi, ne touche jamais au bail. Rattachée au bien/lot comme le reste de l'historique (même raisonnement que ci-dessus).

- Création/suppression : `pages/api/landlord/property-events.ts` (`POST` crée, `DELETE ?id=` supprime). Vérifie l'appartenance du bien, du lot (si fourni) et de la transaction liée (si fournie) à l'utilisateur authentifié avant d'écrire — même garde-fou que `transaction_documents` pour le lien `transaction_id` (voir `00-data-model.md`).
- Lecture : fusionnée dans `property-history.ts` avec les 4 autres sources, nouvelle `source: "event"` (icône clé à molette violette). Le texte affiché inclut le libellé de la transaction liée si `transaction_id` est renseigné (`"Réparation — Fuite robinet cuisine (lié à : Plombier Dupont)"`). La `description` (optionnelle) est affichée en dessous du texte principal dans une ligne secondaire — oubliée à la première implémentation (saisie et stockée mais jamais réaffichée), corrigée lors de l'audit du 2026-12-02.
- **Lien Finance optionnel, jamais automatique** (option retenue dès le plan initial) : l'utilisateur choisit dans un `<select>` une transaction existante de ce bien (chargée à la demande par une requête Supabase directe côté client sur `transactions`, pas une nouvelle route) — aucune transaction n'est créée depuis ce formulaire.
- UI : formulaire inline dans le panneau latéral (bouton "Déclarer un événement" au-dessus du fil, sous l'en-tête). Les lignes `event` sont supprimables (icône poubelle au survol, `window.confirm` avant suppression, même pattern que la suppression de photo plus bas dans ce fichier) — pas de modification, seulement créer/supprimer.
- **Second point d'entrée, depuis une pastille flottante dédiée** (`components/landlord/DashboardShell.tsx`, pas `SectionDashboard.tsx` — déplacé le 2026-12-02 : un bouton isolé dans la bannière d'accueil faisait "cheveu sur la soupe", et devait de toute façon être accessible depuis n'importe quelle section, pas seulement l'accueil). **Deux essais rejetés avant celui-ci, à ne pas reproduire** : (1) un bouton dans la bannière d'accueil à côté du score — pas intégré, bolté ; (2) un seul bouton flottant fusionnant Loky et cette action derrière un menu — rejeté après retour direct : Loky (chatbot, usage fréquent) et "déclarer un événement" (action ponctuelle) sont deux choses différentes, les cacher derrière le même bouton rendait la déclaration "invisible, apparaît de nulle part" pour qui veut juste ouvrir Loky. Solution retenue : **deux pastilles flottantes indépendantes sur desktop**, empilées en bas à droite (violette au-dessus, Loky en dessous), chacune ouvrant directement son action au clic, sans menu intermédiaire. **Sur mobile, la pastille violette est masquée** (`hidden lg:flex`) : deux pastilles empilées + la barre de navigation à 5 icônes faisaient trop de chrome fixe sur un petit écran, et se superposaient carrément sur des tuiles de contenu (vérifié visuellement sur un viewport 390×844). L'action "Déclarer un événement" vit à la place dans le menu "Plus" déjà existant de `MobileBottomNav` (tuile avec l'icône clé à molette, entre "Inventaire LMNP" et "Aide"). Visible sur tout le cockpit bailleur (pas une section précise) dans les deux cas. La déclaration ouvre un modal autonome avec son propre sélecteur bien/lot (pas de contexte de bien déjà ouvert), qui poste directement vers le même `pages/api/landlord/property-events.ts`. État et formulaire **dupliqués volontairement** entre `DashboardShell.tsx` et le panneau historique de `SectionBiens.tsx` plutôt que partagés (pas d'état commun entre ces deux composants) — si un champ change dans un des deux formulaires, vérifier si l'autre doit suivre. **Différence assumée entre les deux formulaires** : celui de `DashboardShell.tsx` n'a pas le sélecteur "Lier à une écriture Finance" (`transactionId` toujours envoyé à `null`) — simplification volontaire pour un formulaire pensé comme rapide/sans contexte, pas un oubli.
- **Loky** (`lib/landlord/assistantTools.ts`, outil `declare_property_event`, `mutates: true`) peut aussi déclarer un événement par conversation — appelle le même endpoint via `callInternalApi` plutôt que d'écrire directement en base, pour ne pas dupliquer la validation d'appartenance déjà faite côté route. Résout `property_id`/`lot_id` via `list_properties`/`list_lots` avant d'appeler l'outil (jamais d'id inventé, règle générale de l'assistant). Voir [docs/05-assistant-loky.md](05-assistant-loky.md).

## Autres détails utiles

- Verrou de scroll tactile sur la modale de création/édition : sans lui, un geste de scroll sur mobile traverse la modale (pourtant scrollable) et fait défiler la page en arrière-plan — la modale paraît tronquée sans pouvoir atteindre le bouton de validation en bas.
- Les erreurs de validation par champ sont indexées par `formId` (`"create"` ou l'id du bien) — permet d'avoir plusieurs formulaires ouverts (création + édition d'un autre bien) sans que leurs erreurs se mélangent.
- `FREE_PROPERTY_LIMIT = 1` est une constante locale dupliquée (valeur en dur), à ne pas confondre avec la vraie limite dynamique `activePropertyLimit` dérivée du plan — ne sert que de repli/référence rapide dans ce fichier, pas de source de vérité.

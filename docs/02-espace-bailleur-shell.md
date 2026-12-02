# Espace bailleur — shell & navigation

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `useLandlordDashboard()` (hook central, rayon d'effet maximal), `subscriptions` (les deux chemins de lecture du plan, gating client vs serveur), `leases.status`.

Cette section documente le **conteneur** de l'espace bailleur (page, shell, navigation, gating premium) — pas le contenu de chaque onglet. Chaque `SectionXxx.tsx` listé plus bas aura sa propre doc numérotée quand on l'écrira ; ce fichier sert de carte pour s'y retrouver en attendant.

## Hiérarchie des fichiers

```
pages/espace-bailleur.tsx          page Next.js, orchestration haut niveau
  └─ useLandlordDashboard()        hook de données (voir 00-data-model.md)
  └─ OnboardingWizard               si mise en route incomplète (voir 01-auth-onboarding.md)
  └─ DashboardShell.tsx            shell à onglets (1499 lignes)
       └─ SidebarNav.tsx           navigation (350 lignes)
       └─ navigation.ts            source de vérité des onglets (89 lignes)
       └─ LockedPremiumSection.tsx UI de verrouillage premium (113 lignes)
       └─ SectionXxx.tsx           un composant par onglet (voir tableau plus bas)
```

## `pages/espace-bailleur.tsx` : trois bugs de timing déjà corrigés, à ne pas réintroduire

Cette page décide seule si elle affiche l'assistant d'onboarding obligatoire ou le cockpit (`DashboardShell`). Trois subtilités de séquencement React sont déjà résolues dans le code — les comprendre évite de les recasser en touchant ce fichier :

1. **`useLandlordDashboard()` a `loading = false` avant même le premier fetch** (le temps qu'un `useEffect` l'enchaîne). Sans suivi explicite, on pourrait calculer `mandatoryStepsComplete` sur des données encore vides et figer l'assistant sur une étape déjà faite. Solution : deux flags, `dataFetchStarted` puis `dataReadyOnce`, qui n'autorisent la décision qu'après un vrai cycle `loading: true → false`.
2. **`profileLoaded` doit être vrai avant de décider quoi afficher.** Sinon `computeOnboardingStatus()` traite le profil comme "complet" par défaut (c'est un placeholder anti-flash pour la checklist du cockpit), et l'assistant sauterait l'étape "profil" sur cette base fausse.
3. **La décision `showWizard` est prise une seule fois** (`wizardDecided`), pas recalculée à chaque render. Sans ce verrou, dès que la dernière étape de l'assistant écrit ses données et rafraîchit `d`, `mandatoryStepsComplete` deviendrait vrai immédiatement et le cockpit remplacerait l'assistant avant que l'utilisateur voie l'écran "Terminé" — seul un `onComplete()` explicite doit faire sortir de l'assistant.

Un quatrième garde (`stillCheckingWizardGate || !wizardDecided` dans le render) évite un flash d'une frame du cockpit avant que l'effet qui pose `showWizard` n'ait eu la main (les effets tournent après le commit, pas pendant le même render).

Autre détail : le paramètre `?checkout=success` (retour de paiement) affiche une bannière puis nettoie l'URL via `router.replace(..., { shallow: true })` pour qu'elle ne réapparaisse pas au refresh.

## `DashboardShell.tsx` : shell à onglets, pas de routing Next.js par page

Les 15 onglets (voir `navigation.ts`) sont gérés par un seul `useState<LandlordSectionKey>("dashboard")`, pas par des routes Next.js séparées — tout vit sur `/espace-bailleur`. L'onglet actif est synchronisé avec `?tab=` dans l'URL (lecture au montage + `pushTabUrl()` à chaque changement), ce qui permet de partager un lien direct vers un onglet.

`navigateDeep(section, link)` permet de naviguer vers un onglet **et** de lui passer un contexte (`leaseId`, `openPanel: "irl" | "deposit"`, `depositAction`, `openCreate`, `openContract`, `prefillTenantId`, `prefillPropertyId`, `prefillLotId`, `prefillCandidatureEmail`, `propertyId`, `lotId`, `highlightDelegation`, `financeTab`). C'est le mécanisme utilisé pour les liens profonds depuis une alerte, une notification ou un autre onglet (ex. "voir ce bail" depuis une alerte de loyer impayé). Toute nouvelle action inter-onglets doit passer par cette fonction plutôt qu'inventer un nouveau mécanisme de navigation.

Autres détails utiles :
- Cmd/Ctrl+K focus la barre de recherche (`SidebarNav`), même si la sidebar est repliée.
- Le shell reste monté pendant `loading` (refresh de données) — sinon l'onglet actif reviendrait à "dashboard" après un refresh.

### Gating premium (`lockedSection`)

`DashboardShell` calcule un `lockedSection` (memo) qui, si l'onglet actif nécessite un plan que l'utilisateur n'a pas (ex. `performance` nécessite `canUsePerformance`), affiche `LockedPremiumSection` à la place du contenu réel — aperçu flouté, liste de features, CTA vers le checkout. Voir [docs/00-data-model.md](00-data-model.md) pour le rappel important : **ce gating est de l'UX, jamais la sécurité** ; toute donnée réellement sensible doit être protégée côté serveur indépendamment de cet affichage.

## Boutons flottants du shell (visibles sur tout le cockpit, pas un onglet précis)

`DashboardShell.tsx` rend deux pastilles flottantes fixes (bas droite), indépendamment de l'onglet actif :

1. **Loky** (`setAssistantOpen(true)`) — ouvre directement `AssistantChat`, pas de menu intermédiaire.
2. **Déclarer un événement** (`openEventModal`) — ouvre un modal de déclaration (sinistre/réparation/entretien/autre) sur un bien/lot, voir [docs/02c-biens.md](02c-biens.md) pour le détail fonctionnel complet. **Visible uniquement sur desktop** (`hidden lg:flex`).

**Historique de design à ne pas reproduire** (2026-12-02) : un seul bouton fusionnant les deux actions derrière un menu a été essayé puis rejeté après retour direct — Loky (chatbot, usage fréquent) et la déclaration d'événement (action ponctuelle) sont deux choses différentes, les cacher derrière le même bouton rendait la seconde invisible pour qui ne cherche qu'à ouvrir Loky. D'où deux pastilles indépendantes, chacune avec une seule action directe au clic.

**Sur mobile**, la pastille "Déclarer un événement" est masquée : deux pastilles empilées + la barre de navigation à 5 icônes faisaient trop de chrome fixe sur un petit écran et se superposaient sur des tuiles de contenu (vérifié sur un viewport 390×844). L'action vit à la place dans le menu "Plus" de `MobileBottomNav` (tuile avec l'icône clé à molette). Loky reste la seule pastille flottante sur mobile, comportement inchangé.

### `MobileBottomNav` (composant interne à `DashboardShell.tsx`, pas un fichier séparé)

Barre de navigation à 5 icônes (les 4 premiers onglets de `navOrder` + "Plus") sur mobile (`lg:hidden`). Le menu "Plus" (bottom-sheet) liste les onglets restants en grille de 3, plus deux tuiles d'action qui ne sont pas des onglets : "Événement" (déclaration, voir ci-dessus) et "Aide" (`ContactChat`). Toute nouvelle action globale pensée pour mobile devrait suivre ce même modèle (tuile dans "Plus") plutôt qu'une pastille flottante de plus, pour la raison exposée ci-dessus.

## `navigation.ts` : source de vérité des 15 onglets

`LandlordSectionKey` = `dashboard`, `candidatures`, `locataires`, `biens`, `baux`, `documents`, `quittances`, `finance`, `performance`, `outils`, `etat_des_lieux`, `messagerie`, `alertes`, `inventaire`, `parametres`.

`DEFAULT_LANDLORD_NAV_ORDER` définit l'ordre par défaut ; `normalizeLandlordNavOrder()` permet à un bailleur de personnaliser l'ordre tout en garantissant que les onglets manquants ou inconnus sont gérés proprement (onglets connus manquants rajoutés en fin de liste, clés inconnues ignorées).

### Table de correspondance onglet → composant

| Clé | Composant |
|---|---|
| `dashboard` | `SectionDashboard.tsx` (2660 lignes — cockpit/accueil, pas encore documenté en détail) |
| `biens` | `SectionBiens.tsx` (2066 lignes) |
| `locataires` | `SectionLocataires.tsx` (2417 lignes) |
| `baux` | `SectionBaux.tsx` (3852 lignes) |
| `quittances` | `SectionQuittances.tsx` (2485 lignes) |
| `messagerie` | `SectionMessagerie.tsx` (415 lignes) |
| `alertes` | `SectionAlertes.tsx` (406 lignes) |
| `finance` | `SectionFinance.tsx` (4268 lignes) |
| `performance` | `SectionPerformance.tsx` (2547 lignes) |
| `outils` | `SectionOutils.tsx` (4105 lignes) |
| `etat_des_lieux` | `SectionEtatDesLieux.tsx` (5145 lignes) |
| `inventaire` | `SectionInventaire.tsx` (1139 lignes) |
| `documents` | `SectionDocumentsTemplates.tsx` (906 lignes) |
| `candidatures` | `SectionCandidatures.tsx` (2024 lignes) |
| `parametres` | `SectionParametres.tsx` (361 lignes) |

### Composants non mappés directement à un onglet — résolu au fil de l'audit

- `SectionSimulateursBailleur.tsx` → confirmé sous-outil de `outils` (voir [docs/02i-outils.md](02i-outils.md)).
- `SectionCompteurs.tsx` → confirmé **code mort**, jamais monté nulle part (voir [docs/02i-outils.md](02i-outils.md)) — pas un sous-onglet, juste un placeholder oublié.
- `SectionRevision.tsx` → confirmé : son export `IrlRevisionPanel` est monté dans `SectionBaux.tsx` (révision IRL, voir [docs/02d-baux.md](02d-baux.md)).
- `SectionModeles.tsx` → confirmé monté dans `SectionDocumentsTemplates.tsx` (voir [docs/02k-documents.md](02k-documents.md)).
- `SectionDossierBail.tsx` → confirmé **code mort**, jamais importé nulle part dans tout le repo (même constat que `SectionCompteurs.tsx`, voir [docs/02i-outils.md](02i-outils.md)).
- `TransitionPanel.tsx` → confirmé importé par `SectionDashboard.tsx` (voir [docs/02b-dashboard-home.md](02b-dashboard-home.md)), pas par `SectionBaux.tsx` — départ locataire affiché depuis le Dashboard, pas depuis l'onglet Baux.

## Décisions produit à connaître

- Le wizard d'onboarding (section 1) et le cockpit `DashboardShell` sont deux UI complètement séparées sur la même page — pas des onglets l'un de l'autre. Le choix entre les deux se fait une fois, au chargement (voir les 3 gardes ci-dessus), pas en navigation libre.

# Documentation fonctionnelle & technique — lokt.fr

Deux niveaux de documentation, à lire ensemble :

- **[docs/00-data-model.md](00-data-model.md)** — le socle technique partagé : tables, colonnes et fonctions utilisées par plusieurs domaines, leurs invariants, et pour chacune la liste des "consommateurs" (qui en dépend). **C'est le fichier à consulter avant toute modification d'une entité partagée**, pour ne pas casser une section qu'on n'a pas en tête au moment du changement.
- **Les sections ci-dessous** — le tour fonctionnel domaine par domaine : ce que fait chaque partie du site, où vivent les fichiers, les décisions produit à connaître. Chaque section pointe vers `00-data-model.md` pour les entités qu'elle partage avec d'autres domaines.

**Règle de maintenance** (voir aussi `CLAUDE.md`) :
1. Toute modification de code qui touche un domaine déjà documenté doit mettre à jour le fichier de section correspondant, dans le même commit.
2. Toute modification touchant une entité listée dans `00-data-model.md` doit d'abord vérifier chaque consommateur listé, puis mettre à jour ce fichier si l'invariant ou la liste de consommateurs change.
3. Toute nouvelle utilisation d'une entité déjà cataloguée dans `00-data-model.md` doit s'y ajouter comme consommateur, même si elle vit dans une section pas encore rédigée.

Un fichier qui diverge du code devient pire qu'une absence de doc — en cas de doute, se fier au code et corriger le fichier immédiatement.

## Sections

La liste a été recalibrée après la section 2 : le code réel de l'espace bailleur est beaucoup plus granulaire que l'estimation initiale (15 onglets dans le seul cockpit bailleur, certains fichiers de plusieurs milliers de lignes). La liste ci-dessous reflète la structure réelle plutôt qu'un découpage deviné à l'avance.

0. [Socle technique partagé (data model)](00-data-model.md)
1. [Authentification & onboarding](01-auth-onboarding.md)
2. [Espace bailleur — shell & navigation](02-espace-bailleur-shell.md)

### Onglets du cockpit bailleur (détail du shell ci-dessus, un fichier par onglet)

- [Dashboard / accueil](02b-dashboard-home.md) (`SectionDashboard.tsx`)
- [Biens](02c-biens.md) (`SectionBiens.tsx`)
- [Locataires](02e-locataires.md) (`SectionLocataires.tsx`)
- [Baux / locations](02d-baux.md) (`SectionBaux.tsx`, `SectionDossierBail.tsx`)
- [Quittances](02f-quittances.md) (`SectionQuittances.tsx`) ✅ bug critique corrigé le 2026-12-01 — `SectionRevision.tsx` pas encore rattaché, à vérifier
- [Finance + Déclaration](02g-finance.md) (`SectionFinance.tsx`, `SectionDeclaration.tsx` — sous-onglet confirmé, pas un onglet séparé) — `SectionCompteurs.tsx` pas encore rattaché
- [Performance](02h-performance.md) (`SectionPerformance.tsx`) ✅ bug reconduction tacite (6e occurrence) corrigé le 2026-12-01
- [Outils](02i-outils.md) (`SectionOutils.tsx`, `SectionSimulateursBailleur.tsx` confirmé)
- [États des lieux](02q-etat-des-lieux.md) (`SectionEtatDesLieux.tsx`, 5145 lignes — le plus gros fichier du cockpit)
- [Inventaire LMNP](02j-inventaire-lmnp.md) (`SectionInventaire.tsx`)
- [Documents & modèles](02k-documents.md) (`SectionDocumentsTemplates.tsx`, `SectionModeles.tsx` confirmé)
- [Candidatures](02l-candidatures.md) (`SectionCandidatures.tsx`)
- [Messagerie](02m-messagerie.md) (`SectionMessagerie.tsx`)
- [Alertes](02n-alertes.md) (`SectionAlertes.tsx`) — pas de chevauchement avec le Dashboard, confirmé
- [Paramètres](02o-parametres.md) (`SectionParametres.tsx`)
- [Départ locataire / transition](02p-transition-depart.md) (`TransitionPanel.tsx`) ⭐ référence correcte pour la reconduction tacite

### Autres domaines (hors cockpit bailleur)

- [Espace locataire](03-espace-locataire.md) (`pages/espace-locataire/`)
- [Signature électronique](04-signature-electronique.md) (`pages/signer/`)
- [Assistant IA Loky](05-assistant-loky.md) (48 outils — rayon d'effet le plus large du produit)
- [Parrainage](06-parrainage.md) (`pages/parrainage.tsx`)
- [Abonnements & facturation](07-abonnements-facturation.md) (`lib/billingPlans.ts`, `lib/useCheckout.ts`, Stripe)
- [Simulateurs publics & SEO](08-simulateurs-seo.md) (`pages/prix-m2/`, calculateurs, `pages/rendement-locatif/`, `pages/guides/`, `pages/blog/`)
- [Widget B2B agences](09-widget-b2b.md) (`pages/widget.tsx`, `pages/embed/`)
- [Admin interne](10-admin-interne.md) (`pages/admin/`) ⚠️ vérifier qu'`ADMIN_TOKEN` n'est jamais en prod
- [Crons & alertes automatiques](11-crons.md) (`pages/api/cron/`) ⚠️ 2 planificateurs (Vercel + cron-job.org), ne pas confondre
- [RGPD, sécurité, rétention des données](12-rgpd-securite.md) ✅ claims de la politique de confidentialité vérifiés contre le code

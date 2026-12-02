# Simulateurs publics & SEO

Domaine le plus vaste et le plus hétérogène en pages publiques : 7 calculateurs autonomes (`capacite.tsx`, `investissement.tsx`, `investissement-locatif.tsx`, `pret-relais.tsx`, `plus-value-vente-immobiliere.tsx`, `acheter-ou-louer.tsx`, `parc-immobilier.tsx`), le générateur massif `prix-m2/` (~29k pages communes), `rendement-locatif/`, `guides/`, `blog/`. Documentation volontairement inégale : `prix-m2` a un vrai historique d'incidents à connaître par cœur avant d'y toucher ; le reste est traité en survol.

## `prix-m2/[slug].tsx` : le générateur ISR le plus à risque du produit — 3 incidents réels déjà vécus

Ce fichier génère ~29 000 pages (une par commune), avec `fallback: "blocking"` (ISR). Trois leçons déjà payées cher, toutes documentées en commentaire dans le code :

1. **Explosion des écritures ISR (699k écritures pour ~35k communes réelles)** — `parseCitySlug()` n'extrait que les 5 derniers caractères du slug (le code INSEE), donc n'importe quel préfixe devant `-<code INSEE>` était accepté sans vérification. Avec `fallback: "blocking"`, chaque préfixe distinct déclenchait une génération + écriture ISR séparée pour un contenu identique — un bot générant des variantes de préfixe suffisait à faire exploser le compteur. **Corrigé en rejetant (`notFound: true`) tout slug qui ne correspond pas exactement au slug canonique**, plutôt que de rediriger (une redirection aurait quand même mis en cache l'entrée ISR du préfixe arbitraire).
2. **Pics d'écritures périodiques (~tous les 7-8 jours)** — un `revalidate` de 7 jours synchronisait la régénération de tout un lot de pages générées la même semaine. Les données DVF sous-jacentes ne sont rafraîchies que 2×/an (`.github/workflows/dvf-refresh.yml`, 20 avril et 20 octobre) — un revalidate hebdomadaire ne gagnait donc rien en fraîcheur réelle. **Corrigé en passant à `revalidate: 60*60*24*30` (30 jours).**
3. **Pages sans maillage interne entre elles** (audit GSC : ~600 pages avec impression sur 90 jours sur ~29k communes). **Corrigé en ajoutant `nearbyCommunes`** (communes du même département, triées par proximité de prix au m² — pas de coordonnées géo en base, donc proximité de prix utilisée comme proxy) sur chaque page.

**Pré-génération au build** (`getStaticPaths`) : les 3000 villes les plus visitées sont pré-générées au build (testé : +20s de build, +100 Mo de sortie, aucune erreur de connexion Supabase) plutôt que servies via `fallback: "blocking"` — une page pré-générée au build ne consomme pas le quota ISR Writes au déploiement, contrairement à la génération à la première visite. Au-delà de ce lot, le reste se génère toujours à la volée.

**Seuil `noindex`** : `latestNTransactions < 10` → `noindex, follow` (remonté de 5 à 10 le 2026-11-19, cf. mémoire du projet — **ne pas dépasser 20 sans recalcul**, pas vérifié dans ce fichier directement, à confirmer avant tout changement de seuil).

### Avant de toucher à ce fichier

Les 3 leçons ci-dessus sont des contraintes d'infrastructure (quota Vercel ISR Writes), pas des préférences de style — **toute modification de `getStaticPaths`/`getStaticProps`/`revalidate` ici doit explicitement vérifier qu'elle ne réintroduit pas un de ces 3 problèmes**, en particulier la validation stricte du slug canonique (point 1, le plus grave).

## Pages soeurs de `prix-m2/`

`index.tsx`, `comparer.tsx`, `classements.tsx`, `departement/[dept].tsx`, `region/[region].tsx` — pas auditées en détail ici. `departement/[dept].tsx` fournit `getAreaCommunes`, réutilisé par `[slug].tsx` pour le maillage interne (point 3 ci-dessus) plutôt que de dupliquer une source de données.

## Les 7 calculateurs autonomes

Chacun a son propre composant Wizard (`components/CapaciteWizard.tsx`, `InvestissementWizard.tsx`, `PretRelaisWizard.tsx`, `PlusValueWizard.tsx`, `AcheterOuLouerWizard.tsx`, `ParcImmobilierWizard.tsx`) au-dessus d'un socle partagé (`components/calculators/CalculatorWizardShell.tsx`, `CalculatorHero.tsx`, `StepHeader.tsx`). Pas audités individuellement ici (fonctionnellement plus isolés, moins de dépendances croisées que le cockpit bailleur).

**Lien avec le Widget B2B** : ces calculateurs ont des versions embarquables (`pages/embed/`, voir le futur domaine Widget B2B) qui réutilisent `useWidgetAutoResize.ts`/`useWidgetViewPing.ts` (`components/calculators/`) — même logique de calcul, UI adaptée à l'iframe.

## Contenu éditorial : `guides/`, `blog/`, `rendement-locatif/`

Structure simple `index.tsx` + `[slug].tsx` (ou `[ville].tsx`) pour les trois — pas d'historique d'incident connu, pas approfondis ici.

# Admin interne

`pages/admin/*.tsx` (10 pages, 3249 lignes) + `pages/api/admin/**` (même découpage par domaine). Outils internes : comptes utilisateurs, bailleurs, leads, avis/reviews, backlinks, Search Console (GSC), usage/feedback de l'assistant Loky, campagne widget.

## 🚨 Le risque principal : ces fichiers ne doivent JAMAIS être suivis par git (dépôt public)

Dépôt public → `pages/admin/`, `pages/api/admin/`, `components/admin/`, `lib/admin/` sont **volontairement absents du contrôle de version** (`.gitignore` lignes 137-140), gardés uniquement sur disque local. **Ce n'est pas une précaution théorique : un vrai incident a eu lieu** (commit `4f947b9`, mai 2026 — ces fichiers avaient fini pushés en prod malgré une tentative antérieure de les garder locaux, à cause de règles de négation `!pages/admin/leads.tsx` dans le `.gitignore` qui les laissaient repasser). Remédié le 2026-10-13 (`7a2e0da`) : désindexés de git (`git rm --cached`), `.gitignore` nettoyé sans négation.

**Vérifié dans cet audit (2026-12-01)** : `git ls-files pages/admin/ pages/api/admin/` ne retourne rien — l'état actuel est correct. **Si une négation `!pages/admin/...` réapparaît un jour dans `.gitignore`, c'est un signal d'alerte à corriger immédiatement**, pas à suivre.

### Couche de protection secondaire : un seul secret partagé, probablement jamais en prod

Chaque route `pages/api/admin/**` répète son propre `requireAdmin()` (pas de middleware partagé) qui compare un header `x-admin-token`/`?token=` à la variable d'environnement **`ADMIN_TOKEN`** (valeur définie uniquement dans `.env.local`, son nom signale explicitement un usage local). Aucune autre protection (pas de rôle par utilisateur, pas d'IP, pas de 2FA). Dans la pratique, avec les fichiers absents du build de production (point principal ci-dessus), cette couche est secondaire — mais si jamais un de ces fichiers repassait accidentellement en prod, c'est cette variable d'environnement qui resterait la seule barrière. Pas vérifié directement ici (CLI Vercel non authentifié dans cet environnement) — à vérifier par vous-même : `vercel env ls production | grep ADMIN_TOKEN` doit ne rien retourner.

## Les 10 outils

| Page | Domaine |
|---|---|
| `comptes.tsx` | gestion des comptes utilisateurs |
| `bailleurs.tsx` | vue bailleurs |
| `leads.tsx` | leads (calculettes, formulaires) |
| `avis.tsx` | avis clients (Trustpilot ?) |
| `backlinks.tsx` | suivi des backlinks SEO (`backlink_monitoring`) |
| `gsc.tsx` | analytics Search Console |
| `assistant-usage.tsx` | usage de l'assistant Loky (coût, volume) |
| `assistant-feedback.tsx` | retours utilisateurs sur Loky |
| `marketing.tsx` | campagne de prospection widget (voir [docs/09-widget-b2b.md](09-widget-b2b.md)) |
| `index.tsx` | sommaire |

Pas audités individuellement au-delà de ce qui a déjà été croisé ailleurs dans cet audit (ex. `marketing.tsx` / `prospect-widget.ts`).

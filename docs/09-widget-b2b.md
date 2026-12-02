# Widget B2B agences

`pages/widget.tsx` (826 lignes, page de génération du code d'intégration) + `pages/embed/{capacite,investissement,pret-relais,multi}.tsx` (les iframes embarquables) + API `pages/api/tools/capacite/{widget-token,widget-view,notify-agency}.ts` + campagne de prospection (`widget_prospects`, déjà documentée côté usage dans les échanges de prospection — voir aussi `scripts/prospect-agences-immo.mjs` et `pages/api/cron/prospect-widget.ts`).

Produit : des simulateurs gratuits (capacité d'emprunt, prêt relais, investissement) qu'une agence ou un blog immo peut intégrer sur son propre site via un `<iframe>`, avec mention "Propulsé par lokt.fr" (backlink SEO) — et, en option, la remontée des leads qualifiés vers l'agence par email.

## Token opaque : l'email de l'agence ne transite jamais côté client

`POST /api/tools/capacite/widget-token` convertit l'email d'une agence en token opaque (`widget_agencies.token`, 24 caractères hex) — **un seul token par agence** (pas par simulateur), pour qu'une agence avec plusieurs calculettes embarquées reçoive tous ses leads avec le même code. Upsert sur `agency_email` : un email déjà connu renvoie toujours le même token (snippet stable d'une visite à l'autre sur `/widget`). Ce token est ce qui circule dans l'URL de l'iframe — **jamais l'email en clair**, résolu uniquement côté serveur dans `notify-agency.ts`.

## Deux compteurs distincts sur `widget_agencies`, à ne pas confondre

- **`view_count`** (`widget-view.ts`) — s'incrémente à chaque chargement de l'embed, avec ou sans lead. Existe aussi en agrégat anonyme (`widget_embed_views`, par simulateur/jour, sans attribution de site) pour couvrir les embeds sans token (ex. un blog qui n'a pas transmis de leads).
- **`lead_count`** (`notify-agency.ts`) — s'incrémente uniquement quand un visiteur termine la simulation **ET** coche explicitement le consentement à être recontacté. Aucune écriture dans la base de leads lokt.fr dans ce cas — uniquement un email de notification à l'agence.

**Limite déjà constatée dans cet audit (2026-11-27)** : si une agence prospectée par email ne passe jamais par `/widget` pour générer son propre token (ex. elle colle juste le lien générique reçu par email), aucune vue ne peut lui être attribuée — `widget_agencies` resterait à 0 ligne pour elle indéfiniment. Pas corrigé (nécessiterait de générer le token côté serveur et de l'inclure directement dans l'email de prospection plutôt que d'attendre que l'agence passe par `/widget`).

## Anti-abus à deux niveaux sur `notify-agency.ts`

Rate-limit IP en mémoire (5/minute, même principe que `tools/capacite/send.ts`) **et** fenêtre de notification au niveau de l'agence elle-même (`notif_window_start`/`notif_window_count` sur `widget_agencies`) — pour plafonner le nombre d'emails de notification reçus par une agence même si plusieurs visiteurs différents la contactent dans un court intervalle.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `pages/widget.tsx` | génération du snippet d'intégration, formulaire email → token |
| `pages/embed/*.tsx` | iframes embarquables réelles, réutilisent les calculateurs de [docs/08-simulateurs-seo.md](08-simulateurs-seo.md) |
| `pages/api/tools/capacite/widget-token.ts` | email → token opaque, upsert |
| `pages/api/tools/capacite/widget-view.ts` | compteur de vues (par token + agrégat anonyme) |
| `pages/api/tools/capacite/notify-agency.ts` | notification de lead par email, résolution du token côté serveur uniquement |
| `pages/api/cron/prospect-widget.ts` | campagne de prospection email (`widget_prospects`) |

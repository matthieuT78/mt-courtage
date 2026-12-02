# Espace locataire (portail tenant)

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `tenant_portal_access` (contrôle d'accès déjà renforcé côté serveur, voir [docs/02m-messagerie.md](02m-messagerie.md)).

`pages/espace-locataire/index.tsx` (705 lignes, les 5 onglets) + `pages/espace-locataire/connexion.tsx` (248 lignes). Contrepartie locataire du cockpit bailleur — beaucoup plus compact (un seul fichier pour tout, contre 15 fichiers séparés côté bailleur).

## Authentification : invitation, pas auto-inscription

`pages/espace-locataire/connexion.tsx` détecte un lien d'invitation Supabase (`type=invite` dans le hash d'URL) et force la création d'un mot de passe au premier accès — le locataire ne s'inscrit jamais lui-même, il est invité par son bailleur (`PortalPanel` → `/api/tenant-portal/invite`, voir [docs/02e-locataires.md](02e-locataires.md)). Ensuite, connexion classique email + mot de passe via le client `supabaseTenant`.

## 5 onglets (`PortalTab`)

`accueil`, `alertes`, `quittances`, `documents`, `messagerie` — alimentés par un seul endpoint `GET /api/tenant-portal/data`, qui active au passage l'accès (`status: "active", activated_at`) à la première connexion réussie.

## RGPD : canal de demande, pas de suppression automatique

`POST /api/tenant-portal/request-deletion` — commentaire explicite dans le code : **ne supprime rien automatiquement**, le bailleur a un intérêt légitime à conserver quittances/bail pour sa comptabilité. Le canal se contente de notifier le bailleur et `contact@lokt.fr` pour traitement manuel, avec accusé de réception envoyé au locataire. Cohérent avec l'audit RGPD déjà mené sur la rétention des données.

## Messagerie : même point de passage que côté bailleur

Utilise la même route `/api/messaging/messages` et donc le même contrôle `requireThreadParticipant()` ([docs/02m-messagerie.md](02m-messagerie.md)) — pas de logique d'autorisation dupliquée côté locataire.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `pages/api/tenant-portal/data.ts` | données des 5 onglets, active l'accès au premier login |
| `pages/api/tenant-portal/document-url.ts` | URL signée pour consulter un document |
| `pages/api/tenant-portal/acknowledge.ts` | accusé de réception d'un document |
| `pages/api/tenant-portal/request-deletion.ts` | canal RGPD, notification manuelle |

# Cockpit bailleur — onglet Messagerie

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `tenant_portal_access` (✅ précédent de correction serveur bien fait, à citer en référence).

`components/landlord/sections/SectionMessagerie.tsx` (415 lignes) — la plus petite des sections bailleur jusqu'ici. Contrairement à la plupart des autres sections, elle n'utilise pas de requêtes Supabase directes mais une API dédiée avec token Bearer (`authHeaders()` → `supabase.auth.getSession()`), cohérent avec le fait que l'autorisation (qui a le droit de lire/écrire sur quel thread) doit être arbitrée côté serveur, pas par des policies RLS seules.

## API dédiée, pas le hook central

Routes utilisées : `GET/POST /api/messaging/threads`, `GET/POST /api/messaging/messages`, `POST /api/tenant-portal/invite`, `POST /api/tenant-portal/toggle-messaging`. Comme Candidatures, cette section ne consomme pas `useLandlordDashboard()`.

## Le point de passage obligé : `requireThreadParticipant()`

`lib/tenantPortal.ts` → `requireThreadParticipant(userId, threadId)` est LE contrôle d'accès pour toute lecture/écriture de messages : le bailleur propriétaire du thread passe toujours ; le locataire ne passe que si `tenant_portal_access.messaging_enabled !== false`. **Ce contrôle a déjà été renforcé une fois** (2026-11-18, cf. `00-data-model.md`) après qu'un audit a trouvé que seul l'UI masquait l'onglet — l'API elle-même ne vérifiait rien. Toute nouvelle route touchant les messages doit passer par cette fonction, pas réimplémenter son propre contrôle.

## Notification par email

`notifyNewTenantMessage()` (`lib/messagingNotification.ts`) envoie une notification à la réception d'un message — échec de notification capturé séparément (`try/catch` dédié dans `pages/api/messaging/messages.ts`) pour ne jamais faire échouer l'envoi du message lui-même si l'email de notification part en erreur.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `lib/tenantPortal.ts` | `requireThreadParticipant()` — contrôle d'accès central |
| `lib/messagingNotification.ts` | notification email à la réception d'un message |
| `pages/api/tenant-portal/toggle-messaging.ts` | activer/désactiver la messagerie pour un locataire |

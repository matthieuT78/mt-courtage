# RGPD, sécurité, rétention des données

`pages/confidentialite.tsx` est la politique de confidentialité publique — **source déclarative de référence**, vérifiée ci-dessous contre le code réel plutôt que supposée exacte par défaut (cf. l'incident déjà connu où un claim marketing DPE s'est révélé faux une fois vérifié dans le code). Ce fichier consolide des mécanismes déjà croisés ailleurs dans cet audit plutôt que de les redocumenter.

## Vérifié : chaque durée annoncée dans la politique correspond exactement au code

| Donnée | Annoncé (`confidentialite.tsx`) | Code | Vérifié |
|---|---|---|---|
| Leads (calculettes) sans consentement contact | 12 mois puis anonymisation | `anonymize-leads.ts` : 12 mois | ✅ |
| Leads avec consentement contact | 36 mois puis anonymisation | `anonymize-leads.ts` : 36 mois | ✅ |
| Brouillons de candidature abandonnés | 30 jours | `purge-candidature-drafts.ts` : `DRAFT_TTL_DAYS = 30` | ✅ |
| Candidatures refusées/liste d'attente | 60 jours max, même sans clôture de l'annonce | `purge-candidature-drafts.ts` : `DECIDED_TTL_DAYS = 60` | ✅ |
| Feedback assistant Loky (question + réponse) | 90 jours | `purge-assistant-feedback.ts` : confirmé, voir [docs/05-assistant-loky.md](05-assistant-loky.md) | ✅ |
| Données de facturation | obligation légale (art. L.123-22 code de commerce) | `stripe-webhook.ts`/archive facturation (audit RGPD 2026-09) | ✅ (déjà corrigé) |
| Données locataire post-bail | jusqu'à 3 ans (prescription), suppression sur demande | `/api/tenants/anonymize` ([docs/02e-locataires.md](02e-locataires.md)) | ✅ |

**Détail trouvé dans le code, pas explicité dans la politique** : une fois une candidature convertie en locataire ("converted"), elle n'est ni purgée ni limitée dans le temps par défaut — mais `convert-to-tenant.ts` ne recopie que nom/email/téléphone/garant dans la fiche locataire, jamais les pièces jointes ni les données financières (revenu, employeur, date de naissance). Sans borne, ces données resteraient en stockage indéfiniment malgré la conversion. `purge-candidature-drafts.ts` scrube donc ces candidatures après `CONVERTED_SCRUB_TTL_DAYS = 90` jours (pièces jointes + champs sensibles supprimés, **la ligne elle-même est conservée** comme trace pour le bailleur). Les candidatures `submitted`/`accepted` non converties ne sont jamais touchées par ce mécanisme (seulement par le seuil de 60 jours ci-dessus si refusées).

## Pipeline de suppression de compte (jamais confirmé) : 3 étapes

`signup-confirmation-reminder.ts` (relances hebdomadaires) → `account-deletion-notice.ts` (à 30 jours sans confirmation : avertissement final unique + suppression programmée 7 jours plus tard) → `account-deletion-execute.ts` (suppression définitive si toujours pas confirmé). Ne concerne que les comptes **jamais confirmés par email** — pas un canal de suppression pour un compte actif.

## Canaux de suppression/anonymisation pour un compte actif

- **Locataire** : `POST /api/tenant-portal/request-deletion` ([docs/03-espace-locataire.md](03-espace-locataire.md)) — ne supprime rien automatiquement, notifie le bailleur + `contact@lokt.fr` pour traitement manuel (le bailleur a un intérêt légitime à garder quittances/bail pour sa compta).
- **Locataire, déclenché côté bailleur** : `/api/tenants/anonymize` ([docs/02e-locataires.md](02e-locataires.md)) — distinct de l'archivage (`archived_at`).
- **Compte bailleur actif** : "suppression du compte, accessible depuis [le compte]" selon la politique — point d'entrée exact pas vérifié dans cet audit, à localiser si on retouche ce domaine.

## Sécurité : points déjà croisés ailleurs dans cet audit

- Gating premium : UI jamais la sécurité, toujours un trigger/RLS serveur en vérité ([docs/00-data-model.md](00-data-model.md)).
- `tenant_portal_access.messaging_enabled` : déjà renforcé côté serveur après un gap réel (2026-11-18, [docs/02m-messagerie.md](02m-messagerie.md)).
- Gap encore ouvert : limite de plan par "unité" sur `property_lots`, uniquement côté client ([docs/00-data-model.md](00-data-model.md)).
- Gap latent, pas actif : plan `agence` rejeté par les deux validateurs de plan ([docs/07-abonnements-facturation.md](07-abonnements-facturation.md)).
- Admin interne : fichiers volontairement exclus de git (dépôt public), incident réel déjà survenu et corrigé ([docs/10-admin-interne.md](10-admin-interne.md)).

## Cookies / mesure d'audience

Google Analytics 4 et Microsoft Clarity, chargés uniquement après consentement (bandeau cookies), IP anonymisée, aucun cookie publicitaire. Pas vérifié dans le code ici (CMP, `pages/_app.tsx`) — cohérent avec une note déjà en mémoire sur une édition non commitée de `_app.tsx` concernant Clarity, à ne pas pousser sans lien confirmé avec un rapport SEO.

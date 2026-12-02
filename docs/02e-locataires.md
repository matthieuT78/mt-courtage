# Cockpit bailleur — onglet Locataires

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : `tenants` (⚠️ encore une variante partielle du filtre archivage), `leases` (invariant `ended` → automatisations désactivées, respecté ici), `subscriptions` (gating du portail locataire).

`components/landlord/sections/SectionLocataires.tsx` (2417 lignes). Fiche locataire, workflow de départ, portail locataire, anonymisation RGPD.

## Le type `Tenant`

Au-delà des champs de base (nom, email, téléphone, notes) : `is_company`/`company_name`/`siret`/`legal_representative_name` (locataire personne morale), tout un bloc garant (`guarantor_type`, `visale_number`, `guarantor_*`), et deux champs de cycle de vie **distincts à ne pas confondre** :
- `archived_at` / `archived_reason` — le locataire est parti.
- `anonymized_at` — ses données personnelles ont été anonymisées (RGPD). **Un locataire archivé n'est pas automatiquement anonymisé** — ce sont deux actions séparées, l'anonymisation passe par son propre endpoint (`/api/tenants/anonymize`, pas documenté en détail ici).

## Workflow de départ : 3 scénarios, un seul bail à chaque fois

Correspond au correctif déjà connu ("deviner qui part au lieu de demander" — bug récurrent corrigé côté UI puis côté assistant Loky). Le code ici (`completeExitAndArchive`) gère :
1. Le locataire principal part seul.
2. Les deux (principal + colocataire) partent ensemble — **seul cas où `archiveWorkflow.alsoArchiveCoTenantId` est posé**, le colocataire est archivé sans confirmation séparée (pas d'étape EDL/caution propre, c'est le même départ du même bail).
3. (Le colocataire part seul, le principal reste — logique symétrique, pas vérifiée en détail ici.)

Séquence exécutée pour un départ : `leases.status → "ended"` + `end_date` + `auto_reminder_enabled/auto_quittance_enabled → false` (**respecte bien l'invariant documenté dans `00-data-model.md`**), puis `tenants.archived_at/archived_reason`, puis `restrictPortalMessaging(tenantId)` (coupe l'accès messagerie du portail locataire — cf. l'audit "accès locataire en fin de bail" : docs/connexion restent accessibles à vie par choix, seule la messagerie est coupée). Le même traitement est répété pour le co-tenant si `coTenantId` est posé, dans un bloc try/catch séparé (un échec sur le co-tenant n'annule pas l'archivage déjà fait sur le principal).

Validations avant de pouvoir archiver : la date de sortie doit être postérieure au début du bail ; l'état des lieux de sortie doit être confirmé fait, ou explicitement marqué "à finaliser séparément".

`departureProrataSummary()` calcule le prorata (loyer/dépôt ?) associé à la date de sortie — pas creusé en détail.

## Portail locataire (`PortalPanel`)

Donne au locataire un accès personnel (bail, quittances, documents, messagerie) — c'est la contrepartie du client `supabaseTenant` documenté dans [docs/01-auth-onboarding.md](01-auth-onboarding.md). Gaté par `canUsePortal` (plan ≥ lokt·one) — encore un exemple de gating client à vérifier contre un équivalent serveur (pas vérifié ici si `tenant_portal_access` a un trigger serveur ou si le gating n'est que côté UI, cf. le gap déjà trouvé sur `property_lots`).

Détail UX à connaître : à l'invitation, si le portail est **déjà actif**, le réglage de messagerie existant est préservé plutôt que d'utiliser l'état local du formulaire (qui vaut toujours `true` une fois le panel passé en mode "accès actif") — sans cette distinction, ré-inviter un locataire réactiverait silencieusement la messagerie même si le bailleur l'avait désactivée.

## Partage de documents

`planAllowsDocumentSharing` (`lib/permissions.ts`) gate le partage de documents avec le locataire — encore un consommateur du plan à ajouter mentalement à la liste de `00-data-model.md` si on retouche cette fonction.

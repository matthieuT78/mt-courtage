# Authentification & onboarding

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) pour les invariants détaillés et la liste complète des consommateurs : `properties` (status), `tenants` (archived_at), `leases` (status), `property_finance`, `profiles`. Toute modification de ces entités doit être vérifiée contre les deux fichiers, pas seulement celui-ci.

## Deux populations d'utilisateurs, deux clients Supabase distincts

- **Bailleurs** : client `supabase` (`lib/supabaseClient.ts`).
- **Locataires** : client séparé `supabaseTenant` (`lib/supabaseTenantClient.ts`).

Les deux passent par la même page `pages/mon-compte/index.tsx` (onglets "bailleur" / "locataire", type `Role = "bailleur" | "locataire"`), mais s'authentifient contre deux realms Supabase distincts — c'est voulu, pour isoler les données et les permissions des deux profils plutôt que de gérer ça uniquement via des rôles sur une table unique.

`pages/auth.tsx` n'est qu'un redirecteur legacy vers `/mon-compte` (conserve `mode` et `redirect` en query). Ne pas ajouter de logique dedans.

## Méthodes de connexion (bailleur)

- Email + mot de passe (`signInWithPassword`)
- Google OAuth (`signInWithOAuth({ provider: "google" })`), redirige vers `/auth/callback`
- Inscription par email (`signUp`)
- Mot de passe oublié : mode `forgot` sur la même page

`pages/auth/callback.tsx` attend l'événement `SIGNED_IN` de `supabase.auth.onAuthStateChange`, avec un fallback de 5s qui vérifie la session manuellement si l'event ne part pas. Redirige vers `?redirect=` (si chemin interne) ou `/espace-bailleur` par défaut ; vers `/mon-compte` si pas de session.

## Sécurité de la redirection

`safeRedirect()` dans `pages/mon-compte/index.tsx` n'autorise qu'un chemin interne commençant par `/`, et bloque explicitement `/mon-compte` lui-même pour éviter une boucle de redirection. Toujours passer par cette fonction pour tout nouveau point d'entrée avec `redirect=`.

## Onboarding bailleur : source unique de vérité

`lib/landlord/onboardingStatus.ts` → `computeOnboardingStatus()` est **la** fonction qui décide où en est un bailleur dans sa mise en route. Elle est utilisée à la fois par :
- la checklist du cockpit (`SectionDashboard`)
- l'assistant de mise en route obligatoire (`components/landlord/onboarding/OnboardingWizard.tsx`, affiché depuis `pages/espace-bailleur.tsx`)

**Ne jamais dupliquer cette logique ailleurs** — c'était explicitement un point d'attention au moment de sa création (éviter deux définitions divergentes de "c'est fait").

5 étapes suivies : `profil`, `biens`, `locataires`, `baux`, `finance`. Chacune a un `done: boolean` indépendant.

Points non-évidents :
- **Une seule location active suffit** à valider l'étape `baux` (`leaseWorkflowReady = hasLease`) — ce n'est pas un objectif "100% du parc loué". Un bailleur avec plusieurs biens dont certains sont volontairement vacants ne doit pas voir l'onboarding bloqué indéfiniment.
- `mandatoryStepsComplete` = profil + biens + locataires + baux, **sans** Finance. C'est ce booléen (pas `percent === 100`) qui détermine si le wizard obligatoire doit s'afficher (`pages/espace-bailleur.tsx`) — Finance reste une étape "bonus" affichée dans la checklist mais non bloquante.
- Les biens/locataires archivés (`status === "archived"`, `archived_at`) sont exclus du calcul — un bailleur ne doit pas être renvoyé en onboarding parce qu'il a archivé son seul bien.
- `hasFinanceSetup()` exige à la fois un prix d'achat ET (taux de crédit OU montant de crédit) > 0 — un bien payé comptant doit quand même renseigner un prix d'achat pour valider l'étape.
- Si une agence gère le bail/EDL pour un bien (`delegated_services` contient `bail_edl`), le libellé de l'étape change pour préciser que la location doit quand même être renseignée côté finance même si le bail lui-même est géré ailleurs.

## Une ligne `profiles` peut-elle être absente après inscription ?

Oui, structurellement — même si c'est rare en pratique. `public.handle_new_user()` (trigger `on_auth_user_created` sur `auth.users`, dernière définition dans `20261020120000_cgu_acceptance_signup.sql`) insère la ligne `profiles` en `security definer`, mais son `exception when others` avale **toute** erreur (contrainte, RLS, panne transitoire) pour ne jamais faire échouer l'inscription elle-même — au prix de pouvoir laisser un `auth.users` sans `profiles` correspondant, silencieusement.

Le filet de sécurité est l'étape "Bailleur" de l'assistant de mise en route (`OnboardingWizard.submitProfil`) : elle fait un `upsert` (`hooks/useProfile.ts` → `save()`), qui crée la ligne si elle n'existe pas. **Ce filet avait un trou corrigé le 2026-12-05** : `save()` ne rejette jamais sa promesse (poser le state `error` interne et résoudre quand même, pour ne pas casser les pages `mon-compte/*` qui l'appellent en fire-and-forget et lisent ce state directement) — mais `submitProfil` l'appelait dans un `try/catch` qui ne voyait donc jamais l'échec, et appelait `next()` comme si le profil avait été enregistré. Un échec de cet upsert (RLS, contrainte, réseau) passait donc inaperçu, l'utilisateur terminait le reste de l'assistant, et `onComplete()` posait le flag permanent ci-dessous — sans jamais avoir réellement de ligne `profiles`.

Fix : `save()` retourne maintenant `string | null` (message d'erreur ou succès) en plus de poser le state, et `submitProfil` lit cette valeur de retour explicitement avant d'avancer. Les autres appelants (`mon-compte/profil.tsx`, `mon-compte/securite.tsx`) ignorent ce retour sans régression, puisqu'ils se fiaient déjà au state `error`/`ok` du hook, pas à un rejet de promesse.

## Champs obligatoires de l'assistant : audit du 2026-12-05

Chaque étape valide déjà ses champs réellement bloquants avant d'avancer (voir `submitProfil`/`submitBien`/`submitLocataire`/`submitBail` dans `OnboardingWizard.tsx`). Un seul trou trouvé : `start_date` du bail (étape "Location") n'avait **aucune** vérification de non-vide côté client. Les boutons "Continuer" de l'assistant sont des `<button type="button">` (pas de `<form onSubmit>`), donc l'attribut HTML `required` posé sur le champ ne bloque jamais rien en pratique — seule une vérification JS explicite protège. La création d'un nouveau bail était rattrapée côté serveur (`pages/api/landlord/leases.ts` renvoie une erreur propre si `start_date` est vide), mais le chemin "retour en arrière → mise à jour du bail déjà créé" (appel direct à Supabase, sans passer par cette API) n'avait aucun garde-fou, ni client ni serveur. Corrigé par un `if (!startDate.trim()) ...` explicite dans `submitBail`, avant les deux chemins.

Les autres champs non-validés (code postal/ville du bien, SIRET et représentant légal du locataire professionnel, téléphone) sont **volontairement optionnels**, cohérent avec le formulaire complet équivalent (`SectionBiens.tsx`/`SectionLocataires.tsx`, qui ne les exige pas non plus) — ne pas les rendre obligatoires dans l'assistant sans le faire aussi dans le formulaire complet, sous peine de créer une nouvelle divergence. L'email du locataire suit la même logique : volontairement optionnel partout (vérifié seulement en format, jamais en présence) car il ne devient réellement nécessaire qu'au moment d'envoyer le bail en signature électronique — `LeaseContractOnboarding.tsx` gère déjà ce cas explicitement, avec un message clair plutôt qu'un blocage prématuré.

## Le flag "assistant terminé" est permanent — par design

`lib/landlord/useWizardCompletionFlag.ts` pose un flag (`localStorage` + table `app_settings`) qui, une fois vrai, **empêche l'assistant de se réafficher pour toujours** — y compris si le bailleur redevient incomplet plus tard (ex. son seul locataire part). C'est volontaire : dans ce cas, seule la checklist non-bloquante du cockpit doit relancer l'utilisateur, pas l'assistant obligatoire.

Ce choix suppose implicitement que l'assistant n'appelle `onComplete()` qu'après un enregistrement réellement réussi de chaque étape — c'est précisément l'hypothèse que le bug ci-dessus violait pour l'étape "Bailleur". Toute future étape ajoutée à l'assistant doit vérifier explicitement le résultat de son enregistrement avant d'appeler `next()`/`onComplete()`, pas seulement s'appuyer sur un `try/catch` autour de l'appel — certains hooks partagés (comme `useProfile.save()`) ne rejettent pas leur promesse en cas d'échec.

## Fichiers clés

| Fichier | Rôle |
|---|---|
| `pages/mon-compte/index.tsx` | Page login/register bailleur + locataire |
| `pages/mon-compte/securite.tsx` | Changement mot de passe (ré-auth avant modification) |
| `pages/auth.tsx` | Redirecteur legacy vers `/mon-compte` |
| `pages/auth/callback.tsx` | Callback OAuth Google |
| `lib/supabaseClient.ts` | Client Supabase bailleur |
| `lib/supabaseTenantClient.ts` | Client Supabase locataire |
| `lib/authUtils.ts` | `signOutAll()` — déconnexion des deux clients |
| `lib/landlord/onboardingStatus.ts` | Calcul de l'état d'onboarding bailleur |
| `lib/landlord/profileCompletion.ts` | `isLandlordProfileComplete()` — nom + adresse minimale |
| `components/landlord/onboarding/OnboardingWizard.tsx` | Assistant de mise en route obligatoire (1466 lignes) |
| `pages/espace-bailleur.tsx` | Déclenche l'affichage du wizard selon `mandatoryStepsComplete` |

## Décisions produit à connaître

- Le wizard structuré a été **gardé volontairement** plutôt que de passer à un onboarding 100% piloté par l'assistant IA Loky — fiabilité jugée plus importante que le coût marginal (déjà négligeable) de maintenir les deux.

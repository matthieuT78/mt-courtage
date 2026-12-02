# Signature électronique

`pages/signer/[token].tsx` (272 lignes, page publique) + `pages/api/signatures/{create,confirm,status,cancel,document}.ts`.

## Scope fixe à 3 signataires, pas un tableau N — décision produit assumée

Une demande de signature a **au plus 3 parties** : bailleur, locataire principal, colocataire (optionnel) — chacune avec son propre token opaque (`landlord_token`/`tenant_token`/`co_tenant_token`), pas une liste dynamique de signataires. Décision déjà actée (cf. historique produit : un bail à 3 signataires réels a été le déclencheur, pas un besoin générique de N signataires) — ne pas généraliser à un tableau sans réévaluer si le besoin réel change.

`hasCoTenant` (dérivé de la présence de `co_tenant_email`) détermine si la 3e partie existe. Un e-mail de signataire identique à un autre (ex. bailleur = locataire) est explicitement rejeté à la création.

## `pages/api/signatures/confirm.ts` : fichier déjà durci, au moins 10 bugs numérotés corrigés

Ce fichier contient ses propres commentaires `// Bug N fix` directement dans le code — **à lire avant toute modification**, plutôt que de les redécouvrir un par un :

- **Bug 10** : garde atomique (`.is()` sur le champ de signature) pour s'assurer qu'il est toujours `NULL` avant d'écrire — évite une double signature en cas de double-clic/requête concurrente.
- **Bug 1** : le statut passe toujours par `partially_signed` d'abord ; `completed` n'est posé **qu'après** la génération réussie du PDF signé — jamais avant.
- **Bug 5** : la génération du PDF est encapsulée pour qu'un crash ne laisse pas le statut bloqué indéfiniment à `partially_signed`.
- **Bug 7** : les erreurs sont vérifiées sur les 3 mises à jour DB (pas seulement la première).
- **Bug 4** : les échecs d'envoi d'email sont loggés, jamais avalés silencieusement.

Cycle de statut : `pending` → `partially_signed` (dès qu'une partie a signé, y compris s'il n'y a que 2 signataires attendus) → `completed` (PDF signé généré et uploadé) ; `expired` si `expires_at` dépassé.

`landlordDone`/`tenantDone`/`coTenantDone` traitent `!hasCoTenant` comme "terminé" — une demande à 2 signataires n'attend jamais un 3e signataire inexistant.

## Page publique (`[token].tsx`)

Détermine le rôle (`bailleur`/`locataire`/`colocataire`) à partir de la correspondance token ↔ colonne, affiche l'état de signature de toutes les parties (pas seulement la sienne) pour que chaque signataire voie qui a déjà signé.

## Fichiers liés

| Fichier | Rôle |
|---|---|
| `pages/api/signatures/create.ts` | création de la demande, génération des 3 tokens potentiels |
| `pages/api/signatures/confirm.ts` | enregistrement d'une signature, génération du PDF final — fichier durci, voir ci-dessus |
| `pages/api/signatures/status.ts` | état courant pour la page publique |
| `pages/api/signatures/cancel.ts` | annulation d'une demande |

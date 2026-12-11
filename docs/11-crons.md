# Crons & alertes automatiques

23 fichiers sous `pages/api/cron/`, tous protégés par `hasValidCronSecret()` (`lib/cronAuth.ts`, header `x-cron-secret`).

## 🚨 Piège déjà documenté en mémoire, à ne jamais refaire : deux planificateurs différents, pas un seul

**19 crons sont déclarés dans `vercel.json`** (Vercel Cron natif). **3 ne le sont pas** : `one-off-nadia-trial-reminder.ts`, `telegram-alerts.ts`, `tenant-payment-reminders.ts`. Ces 3 ne sont pas orphelins ou oubliés — **ils sont déclenchés par cron-job.org**, un planificateur externe, volontairement en plus de `vercel.json` plutôt qu'à la place (vérifié en live via l'API cron-job.org le 2026-12-11, pas juste lu dans le script local — voir le piège ci-dessous). **Ne jamais supprimer un job cron-job.org en pensant nettoyer un doublon avec `vercel.json` — c'est le planificateur réel pour ces 3 routes précises, pas une redondance.** Pour diagnostiquer un cron sans accès aux logs Vercel, passer par l'API cron-job.org (`EASYCRON_API_KEY`) plutôt que de deviner à partir du code seul.

`prospect-widget.ts` n'est dans aucun des deux planificateurs — déclenchement manuel volontaire (rythme de prospection maîtrisé, pas un oubli).

**Corollaire important (2026-12-11) : l'inverse — "absent de `vercel.json`" ne veut pas dire "forcément sur cron-job.org".** Cette page affirmait auparavant que 5 crons (dont `free-plan-quittance-reminder.ts`) étaient sur cron-job.org "volontairement" — faux pour 2 d'entre eux, jamais vérifié en live, juste supposé par généralisation. `free-plan-quittance-reminder.ts` a été supprimé (jamais planifié nulle part, ni vercel.json ni cron-job.org — vérifié par API live, pas juste par lecture du script local `scripts/configure-cron-job-org.mjs`) : son besoin fonctionnel (relancer les bailleurs plan gratuit + upsell lokt·one) est couvert depuis le 2026-10-20 par l'alerte `late_payment` de `landlord-alerts.ts`. Avant d'affirmer qu'un cron "tourne sur cron-job.org", vérifier en live (API), pas supposer à partir d'une absence dans `vercel.json`.

## `alertCronFailures()` (`lib/cronAlert.ts`) : le filet de sécurité générique

Alerte best-effort (email à `matthieu.turbier@gmail.com` + Telegram) quand un cron d'emails échoue pour au moins un destinataire. Raison d'être explicite dans le code : un échec par utilisateur dans une boucle ne fait planter aucune requête (chaque utilisateur est traité indépendamment) — rien ne remonte cet échec nulle part par défaut. **C'est exactement ce qui a permis à `signup-confirmation-reminder` de rester bloqué plusieurs semaines par un rate-limit Supabase sans que personne ne le remarque**, avant la généralisation de cet alerting (audit crons 2026-08, déjà documenté en mémoire). Tout nouveau cron qui boucle sur des utilisateurs devrait appeler cette fonction sur ses échecs, par défaut.

## Par catégorie

### Loyers / quittances — voir [docs/02f-quittances.md](02f-quittances.md)

`rent-reminders.ts` (abonnés payants), `tenant-payment-reminders.ts`, `rent-followups.ts`, `landlord-alerts.ts` (15 types d'alerte, dont l'alerte `late_payment` qui couvre aussi le plan gratuit avec un upsell lokt·one depuis le 2026-10-20, voir [docs/02n-alertes.md](02n-alertes.md)) — **tous bénéficient du correctif de reconduction tacite appliqué le 2026-12-01** ([docs/00-data-model.md](00-data-model.md)).

### RGPD — pipelines de purge/anonymisation

- `account-deletion-notice.ts` → `account-deletion-execute.ts` : pipeline en 2 étapes pour les comptes jamais confirmés (30 jours sans confirmation → préavis, puis suppression définitive après le délai de grâce).
- `anonymize-leads.ts` : anonymisation des leads anciens (12 mois sans consentement contact — autres seuils pas vérifiés ici).
- `purge-candidature-drafts.ts` : supprime les brouillons de candidature avec leurs pièces jointes (bucket `candidature-documents`).
- `purge-assistant-feedback.ts` : supprime les votes 👍/👎 sur les réponses de Loky (question + réponse en clair) au-delà de 90 jours.

### Données de référence

- `refresh-donnees.ts` : hebdomadaire (lundi 6h) — taux de crédit (mis à jour manuellement en base chaque trimestre) + reste du pipeline de données de référence.
- `sync-irl.ts` : mensuel — récupère les valeurs IRL depuis l'API BDM INSEE (série 001515333, IRL base 100 T1 1998).
- `dvf-refresh-reminder.ts` : annuel (1er novembre) — rappel par email pour rafraîchir `city_market_benchmarks` depuis DVF (processus manuel, pas automatisé — voir le piège multi-lot déjà documenté en mémoire sur `process-dvf.py`).

### Réputation / avis clients

- `review-invitations.ts` : remplace un popup jamais utilisé en 4 mois (0 soumission, décision 2026-11-14) — déclenché par un vrai signal d'usage, une seule fois par utilisateur (`profiles.review_invitation_sent_at`).
- `trustpilot-invitations.ts` : relais 60 jours après `review-invitations.ts`, envoyé à **tout le monde** à cette échéance qu'il ait répondu ou non — jamais filtré par réponse/note ("review gating" explicitement interdit par Trustpilot).

### Veille / supervision technique

- `legal-watch.ts` : hebdomadaire — interroge Légifrance (API PISTE) et alerte sur Telegram tout nouveau texte touchant le droit locatif.
- `api-healthcheck.ts` : quotidien, alerte email si une API externe est en panne.
- `error-digest.ts`, `telegram-alerts.ts` (ce dernier hors `vercel.json`, cursor-based, ~10 min) : supervision/relais d'erreurs vers Telegram.
- `gsc-weekly-report.ts` : rapport hebdomadaire Search Console.

### Marketing / croissance

- `prospect-widget.ts` : campagne de prospection backlinks (voir [docs/09-widget-b2b.md](09-widget-b2b.md)).
- `lifecycle-emails.ts` : séquence lifecycle — clés en base gardent un suffixe historique (`_5d`) même si le calendrier d'envoi a changé depuis, pour ne pas faire repartir l'historique des tentatives déjà enregistrées.
- `signup-confirmation-reminder.ts` : relance de confirmation d'inscription.

### One-off — ne pas généraliser sans qu'on le demande

`one-off-nadia-trial-reminder.ts` : commentaire explicite "PAS un système générique de rappel de fin d'essai" — sert uniquement à prévenir Matthieu avant l'échéance d'un geste commercial ponctuel (3 mois lokt·plus offerts). Exemple concret de la règle déjà en mémoire (one-off vs fix produit) : ce genre de cron à usage unique ne doit pas être pris comme modèle pour un besoin récurrent sans validation explicite.

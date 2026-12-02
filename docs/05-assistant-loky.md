# Assistant IA Loky

> Entités partagées utilisées dans cette section — voir [docs/00-data-model.md](00-data-model.md) : quasiment toutes (c'est le fichier qui touche le plus large rayon du produit). `leases`, `properties`, `property_lots`, `tenants`, `transactions`, `subscriptions`, `tenant_portal_access`, `property_events` — l'assistant peut lire et écrire sur chacune.

`lib/landlord/assistantTools.ts` (60 outils, décompte vérifié par grep le 2026-12-02 — le chiffre précédent de cette doc était déjà périmé avant cette session) + `pages/api/landlord/assistant/chat.ts` (orchestration) + `components/landlord/AssistantChat.tsx` (UI). **Le fichier au rayon d'effet le plus large de tout le produit** — un bug ici peut créer/modifier/supprimer n'importe quelle donnée que l'app elle-même manipule.

## Architecture : boucle d'appels Claude, confirmation obligatoire pour toute écriture

- Modèle par défaut **Claude Haiku 4.5** (`claude-haiku-4-5-20251001`, ajustable via `ANTHROPIC_ASSISTANT_MODEL`) — choisi après avoir déplacé le disclaimer fiscal sur `SectionDeclaration.tsx` plutôt que de le faire répéter par le modèle à chaque réponse (coût/qualité).
- **Conversation gérée côté client** : le tableau complet de messages est renvoyé et retransmis à chaque appel — pas de persistance serveur (v1).
- Boucle de max **8 itérations** par échange.
- Chaque outil a un flag `mutates: boolean`. `mutates: false` (lecture) s'exécute immédiatement dans la boucle. **`mutates: true` ne s'exécute jamais directement** : l'appel s'arrête, l'interface affiche automatiquement un bouton "Confirmer" à partir du `tool_use`, et l'exécution réelle n'a lieu qu'au tour suivant via `confirmedToolUseId` (ou `cancelledToolUseId` pour annuler) renvoyé par le client.
- **Règle imposée au modèle** : dès qu'il a toutes les infos pour un outil mutant, il doit l'appeler IMMÉDIATEMENT dans le même message — jamais attendre une confirmation textuelle, sinon le bouton n'apparaît jamais et la conversation reste bloquée.

## Budget : coût réel par tokens, plafonné à 40 % du prix de l'abonnement

`lib/landlord/assistantCost.ts` calcule le coût réel en USD à partir des tokens effectivement consommés (`input`/`output`/cache write/cache read — tarifs par modèle, avec les multiplicateurs corrects du cache de prompt Anthropic : écriture ×1.25, lecture ×0.1 du tarif input). `landlordAssistantMonthlyBudgetUsd(plan)` = prix d'abonnement (USD approximatif) × `ASSISTANT_COST_SHARE` (**0.40**, relevé de 0.15 le 2026-11-18 après vérification que le coût réel était très inférieur même à l'ancien plafond — ~2$ sur 3 mois tous abonnés confondus). Plans connus : `landlord_5`, `landlord_15`, `landlord_unlimited`, **`agence`** (31.3$, pas encore vu ailleurs dans cet audit).

Quota additionnel : `ASSISTANT_TRIAL_MONTHLY_LIMIT = 15` (messages/mois en essai). Comptes de test exemptés via `ASSISTANT_UNLIMITED_EMAILS` (variable d'env, jamais d'email en dur) — l'usage reste enregistré pour le monitoring, seul le blocage est désactivé.

## Garde-fous de scope imposés par le prompt système

- **Pas un chatbot immobilier généraliste** : pour une question de culture générale (fiscalité, droit locatif, rendement), Loky doit d'abord préciser qu'il n'est ni juriste ni comptable, puis rediriger vers `open_declaration_helper` (régime fiscal — calcule avec les vrais chiffres du compte, n'estime jamais lui-même) ou `find_help_content` (cite uniquement des titres/liens réellement renvoyés par l'outil, n'invente jamais une URL).
- **Jamais d'identifiant inventé** : tout outil de création doit d'abord résoudre l'id via les outils de lecture (`list_properties`, `list_tenants`, `list_leases`, `list_lots`) à partir du nom/adresse donné par l'utilisateur.
- **Jamais de fusion automatique silencieuse** : si un document importé évoque un locataire/bien qui ressemble à un existant, Loky doit demander confirmation avant de réutiliser l'id plutôt que de fusionner tout seul.
- `generate_conge` (congé donné au locataire) : Loky ne devine jamais le motif, le bénéficiaire, le prix de vente ni la date d'effet — toujours demandés explicitement (effet légal fort, délais de préavis stricts).
- Pour une question de cashflow/rentabilité, Loky doit utiliser exclusivement le champ `summary` de `list_finance_transactions` (déjà calculé), jamais resommer les lignes lui-même — et ne jamais présenter un montant `pending` comme déjà reçu.

## Les 60 outils, groupés par domaine déjà documenté

| Domaine | Outils | Doc associée |
|---|---|---|
| Lecture de base | `list_properties`, `list_lots`, `list_tenants`, `list_leases`, `list_rent_payments` | — |
| Biens / locataires | `create_property`, `declare_property_event`, `create_tenant`, `update_tenant`, `delete_tenant`, `restore_tenant`, `invite_tenant_portal`, `toggle_tenant_messaging` | [02c](02c-biens.md), [02e](02e-locataires.md) |
| Baux | `create_lease`, `attach_lease_document`, `terminate_lease`, `send_rent_revision`, `cancel_rent_revision` | [02d](02d-baux.md) |
| Paiements / quittances | `confirm_payment`, `cancel_payment`, `resend_receipt`, `preview_payment_reminder`, `send_payment_reminder`, `get_receipt_download_link`, `list_receipts_for_download`, `open_quittances` | [02f](02f-quittances.md) |
| Finance | `add_finance_transaction`, `update_finance_transaction`, `delete_finance_transaction`, `stop_recurring_transaction`, `update_recurring_transaction`, `attach_invoice_document`, `list_finance_transactions`, `open_finance` | [02g](02g-finance.md) |
| Performance | `open_performance`, `get_occupancy_stats` | [02h](02h-performance.md) |
| Dépôt de garantie | `manage_deposit` | [02d](02d-baux.md) |
| Candidatures | `create_listing`, `list_candidatures` | [02l](02l-candidatures.md) |
| Outils (eau/charges/TEOM/préavis) | `compute_teom_recovery`, `compute_preavis`, `compute_charges_allocation`, `compute_charge_regularization` | [02i](02i-outils.md) |
| Documents/courriers générés | `generate_mise_en_demeure`, `generate_conge`, `generate_attestation`, `generate_restitution_depot`, `generate_regularisation_charges` | [02k](02k-documents.md) |
| Inventaire LMNP | `list_lmnp_inventory_status`, `open_inventaire_lmnp` | [02j](02j-inventaire-lmnp.md) |
| Extraction de documents importés | `extract_lease_document`, `extract_invoice_document`, `extract_property_tax_document` | — |
| Navigation / aide | `open_biens`, `open_lease_contract`, `open_etat_des_lieux`, `get_edl_download_link`, `open_declaration_helper`, `find_help_content`, `update_lease_reminder_email` | — |

## TEOM récupérable : la logique la plus détaillée du prompt système

`compute_teom_recovery` résout lui-même l'occupation depuis les baux (baux terminés inclus), ne suppose jamais un seul locataire sur toute l'année — un changement de locataire en cours d'exercice produit plusieurs `tenant_shares` à présenter séparément, jamais fusionnées. `vacant_days`/`owner_retained_amount` couvrent la vacance locative entre deux baux (à la charge du propriétaire, jamais réclamable). Écriture Finance créée avec `status="expected"` **obligatoire** (sinon vue à tort comme déjà encaissée — cohérent avec `isReceivedIncome()` de `performanceCalc.ts`, [00-data-model.md](00-data-model.md)) et `lease_id` obligatoire (sinon introuvable à la restitution de caution).

## Vérifié : `terminate_lease` respecte les invariants déjà documentés

`terminate_lease` pose bien `status: "ended"` + `auto_reminder_enabled: false` + `auto_quittance_enabled: false` ensemble (invariant critique de [docs/02d-baux.md](02d-baux.md)), et son commentaire renvoie explicitement vers `restrictPortalMessaging()` de `SectionLocataires.tsx` comme même geste à reproduire pour la messagerie. Bon signe sur la cohérence globale — **les 59 autres outils n'ont pas été vérifiés un par un** contre les invariants documentés ailleurs ; à garder en tête vu le rayon d'effet de ce fichier avant de considérer l'audit de cette section comme complet.

-- Supprime deux fonctions SECURITY DEFINER mortes, trouvées lors d'un audit
-- de sécurité de la base : aucun appelant dans le code (le widget prêt relais
-- utilise upsert_lead_v1, le mécanisme générique de capture de leads), et
-- jamais capturées dans une migration trackée (créées directement en base).
-- Ni search_path pinné ni usage réel : suppression plutôt que correctif,
-- plus propre que de patcher du code mort.
drop function if exists public.capture_pret_relais_v1(
  p_email text, p_rev_mensuels numeric, p_autres_mensualites numeric,
  p_taux_endettement_cible numeric, p_valeur_bien_actuel numeric, p_crd_actuel numeric,
  p_pct_retenu numeric, p_taux_relais numeric, p_apport_perso numeric, p_taux_nouveau numeric,
  p_duree_nouveau integer, p_prix_cible numeric, p_montant_relais numeric,
  p_mensualite_nouveau_max numeric, p_capital_nouveau numeric, p_budget_max numeric,
  p_analysis_text text, p_phone text, p_postal_code text, p_city text, p_source text,
  p_utm jsonb, p_payload jsonb
);

drop function if exists public.upsert_lead_pret_relais_v1(
  p_email text, p_phone text, p_postal_code text, p_city text, p_source text, p_utm jsonb,
  p_user_id uuid, p_pr_rev_mensuels numeric, p_pr_autres_mensualites numeric,
  p_pr_taux_endettement_cible numeric, p_pr_valeur_bien_actuel numeric, p_pr_crd_actuel numeric,
  p_pr_pct_retenu numeric, p_pr_taux_relais numeric, p_pr_apport_perso numeric,
  p_pr_taux_nouveau numeric, p_pr_duree_nouveau integer, p_pr_prix_cible numeric,
  p_pr_montant_relais numeric, p_pr_mensualite_nouveau_max numeric, p_pr_capital_nouveau numeric,
  p_pr_budget_max numeric, p_pr_analysis_text text, p_payload jsonb
);

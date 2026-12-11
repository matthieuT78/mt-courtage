-- Supprime la colonne de suivi d'un cron jamais planifié (ni vercel.json, ni
-- cron-job.org — vérifié en live) et depuis supprimé : free-plan-quittance-reminder.ts.
-- Son besoin fonctionnel est couvert depuis le 2026-10-20 par l'alerte
-- late_payment de landlord-alerts.ts. Voir docs/11-crons.md.
alter table public.leases drop column if exists last_free_plan_reminder_period;

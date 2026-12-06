-- Détecte les emails qui ne délivrent plus (bounce définitif, plainte spam),
-- ce que Resend sait déjà (dashboard "Suppressed") mais que rien dans lokt.fr
-- ne remonte au bailleur — une quittance peut échouer indéfiniment sans que
-- personne ne s'en rende compte (constaté sur contact@lokt.fr, quittance
-- Islam Avdiu jamais reçue). Alimentée par pages/api/webhooks/resend.ts.
create table if not exists public.email_delivery_issues (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  event_type text not null check (event_type in ('bounced', 'complained', 'failed')),
  resend_email_id text,
  subject text,
  occurred_at timestamptz not null default now(),
  raw_payload jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_email_delivery_issues_email on public.email_delivery_issues (lower(email));
create index if not exists idx_email_delivery_issues_occurred_at on public.email_delivery_issues (occurred_at desc);

-- Pas de RLS client : jamais interrogée directement depuis le navigateur.
-- Écriture par le webhook (service role, signature Svix vérifiée avant
-- insertion) ; lecture par pages/api/landlord/email-health.ts (service role),
-- qui ne renvoie qu'un statut oui/non pour des adresses déjà connues de
-- l'appelant authentifié — jamais la liste des adresses elles-mêmes.
alter table public.email_delivery_issues enable row level security;

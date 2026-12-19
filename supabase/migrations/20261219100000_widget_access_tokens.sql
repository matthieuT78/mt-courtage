-- Jeton personnel opaque pour le widget iOS (Shortcuts) du cockpit bailleur
-- (lecture seule : loyers en attente/validés) — réservé aux plans payants
-- (landlord_5/landlord_15/landlord_unlimited), vérifié côté API à chaque
-- appel via getServerUserPlan, pas seulement à la génération du jeton (un
-- downgrade de plan doit couper l'accès immédiatement, pas seulement
-- empêcher d'en créer un nouveau).
create table if not exists public.widget_access_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique,
  label text,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create index if not exists widget_access_tokens_user_idx
  on public.widget_access_tokens (user_id);

alter table public.widget_access_tokens enable row level security;

drop policy if exists widget_access_tokens_select_own on public.widget_access_tokens;
create policy widget_access_tokens_select_own
  on public.widget_access_tokens
  for select
  using (auth.uid() = user_id);

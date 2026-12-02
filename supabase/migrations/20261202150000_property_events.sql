-- Déclaration manuelle d'événements non légaux sur un bien ou un lot
-- (sinistre, réparation, entretien, autre) — uniquement pour du suivi,
-- aucune valeur contractuelle, ne modifie jamais le bail. Lien optionnel
-- vers une écriture Finance déjà saisie (option retenue : pas de création
-- automatique de transaction, l'utilisateur relie seulement s'il le veut).
-- Rattaché au bien/lot comme le reste de l'historique (docs/02c-biens.md) :
-- un bien reste, un locataire sort, l'historique continue.

create table if not exists public.property_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  property_id uuid not null references public.properties(id) on delete cascade,
  lot_id uuid references public.property_lots(id) on delete set null,
  kind text not null check (kind in ('sinistre', 'reparation', 'entretien', 'autre')),
  title text not null,
  description text,
  occurred_at date not null,
  transaction_id uuid references public.transactions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists property_events_property_idx on public.property_events (property_id, occurred_at desc);
create index if not exists property_events_lot_idx on public.property_events (lot_id, occurred_at desc);
create index if not exists property_events_user_idx on public.property_events (user_id);

alter table public.property_events enable row level security;

drop policy if exists property_events_select_own on public.property_events;
create policy property_events_select_own
  on public.property_events
  for select
  using (user_id = auth.uid());

-- Le insert/update doit vérifier que la transaction liée (si fournie)
-- appartient bien au même utilisateur — même garde-fou que
-- transaction_documents (20260614160000_finance_transaction_documents.sql).
drop policy if exists property_events_manage_own on public.property_events;
create policy property_events_manage_own
  on public.property_events
  for all
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and (
      transaction_id is null
      or exists (
        select 1 from public.transactions t
        where t.id = transaction_id and t.user_id = auth.uid()
      )
    )
  );

notify pgrst, 'reload schema';

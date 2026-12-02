-- Pièce jointe libre sur un événement déclaré (property_events) — photo du
-- dégât, devis, facture... indépendamment de tout lien vers une écriture
-- Finance existante (transaction_id reste optionnel et distinct de ceci).
-- Même modèle que transaction_documents (20260614160000), bucket dédié
-- plutôt que de réutiliser finance-documents : un document ici n'est pas
-- forcément un justificatif comptable.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'property-event-documents',
  'property-event-documents',
  false,
  10485760,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.property_event_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  event_id uuid not null references public.property_events(id) on delete cascade,
  storage_bucket text not null default 'property-event-documents',
  storage_path text not null,
  file_name text not null,
  mime_type text,
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  created_at timestamptz not null default now(),
  unique (storage_bucket, storage_path)
);

create index if not exists property_event_documents_event_idx
  on public.property_event_documents (event_id, created_at desc);

alter table public.property_event_documents enable row level security;

drop policy if exists pevt_docs_select_own on public.property_event_documents;
create policy pevt_docs_select_own
  on public.property_event_documents
  for select
  using (user_id = auth.uid());

-- Même garde-fou que transaction_documents : vérifie que l'événement parent
-- appartient bien au même utilisateur, pas seulement la ligne elle-même.
drop policy if exists pevt_docs_manage_own on public.property_event_documents;
create policy pevt_docs_manage_own
  on public.property_event_documents
  for all
  using (
    user_id = auth.uid()
    and exists (select 1 from public.property_events e where e.id = event_id and e.user_id = auth.uid())
  )
  with check (
    user_id = auth.uid()
    and storage_bucket = 'property-event-documents'
    and exists (select 1 from public.property_events e where e.id = event_id and e.user_id = auth.uid())
  );

drop policy if exists pevt_docs_storage_select on storage.objects;
create policy pevt_docs_storage_select
  on storage.objects
  for select
  using (
    bucket_id = 'property-event-documents'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists pevt_docs_storage_insert on storage.objects;
create policy pevt_docs_storage_insert
  on storage.objects
  for insert
  with check (
    bucket_id = 'property-event-documents'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists pevt_docs_storage_delete on storage.objects;
create policy pevt_docs_storage_delete
  on storage.objects
  for delete
  using (
    bucket_id = 'property-event-documents'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

notify pgrst, 'reload schema';

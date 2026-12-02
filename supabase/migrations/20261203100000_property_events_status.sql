-- Statut d'un événement déclaré (property_events) : ouvert / en_cours / ferme.
-- Même statut pour tous les types (sinistre/réparation/entretien/autre) —
-- pas de logique différenciée par kind, un entretien déjà terminé se marque
-- juste "fermé" directement plutôt que d'avoir un champ ignoré pour lui.
alter table public.property_events
  add column if not exists status text not null default 'ouvert'
  check (status in ('ouvert', 'en_cours', 'ferme'));

notify pgrst, 'reload schema';

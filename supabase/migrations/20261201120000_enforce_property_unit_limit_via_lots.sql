-- Gap de gating documenté dans docs/00-data-model.md (audit du 2026-12-01) :
-- la limite de plan ("1 bien = 1 unité louable, ou 1 unité par lot actif
-- pour un immeuble", même règle que côté client dans SectionBiens.tsx)
-- n'était vérifiée que côté client. `enforce_property_active_limit` (ci-dessous,
-- migration 20260521) ne compte que les lignes `properties`, jamais
-- `property_lots` — un compte pouvait donc dépasser sa limite réelle d'unités
-- en ajoutant des lots directement via l'API, sans jamais toucher à la table
-- `properties`. Vérifié en base le jour de l'écriture de cette migration :
-- seuls 2 immeubles actifs existent, tous deux chez des comptes landlord_15
-- très en dessous de leur limite — aucune exploitation réelle du gap à ce
-- jour, corrigé par précaution avant que la fonctionnalité ne se répande.

-- Unités actives d'un utilisateur, un bien donné exclu du calcul (pour
-- recompter ce bien à part dans le trigger qui le concerne sans le compter
-- deux fois). Un lot = une unité pour un immeuble qui en a ; un bien sans
-- lot compte pour 1 — même règle que `activeLotsByProperty`/`totalUnits`
-- dans components/landlord/sections/SectionBiens.tsx.
create or replace function public.landlord_active_units_excluding_property(p_user_id uuid, p_exclude_property_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
begin
  select coalesce(sum(greatest(1, lot_counts.active_lots)), 0)
    into v_total
    from public.properties p
    left join lateral (
      select count(*) as active_lots
        from public.property_lots pl
       where pl.property_id = p.id
         and lower(coalesce(pl.status, 'active')) <> 'archived'
    ) lot_counts on true
   where p.user_id = p_user_id
     and lower(coalesce(p.status, 'active')) <> 'archived'
     and (p_exclude_property_id is null or p.id <> p_exclude_property_id);

  return v_total;
end;
$$;

-- Remplace la version de enforce_property_active_limit qui comptait les
-- biens bruts (migration 20260521) : compte maintenant les unités réelles
-- (lots inclus), pour qu'un bien existant déjà multi-lots proche de la
-- limite bloque correctement l'ajout d'un nouveau bien, pas seulement
-- l'ajout d'un nouveau lot (couvert par le trigger ci-dessous).
create or replace function public.enforce_property_active_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer;
  v_new_status text;
  v_other_units integer;
  v_this_property_units integer;
begin
  v_new_status := lower(coalesce(new.status, 'active'));

  if v_new_status = 'archived' then
    return new;
  end if;

  v_limit := public.landlord_property_limit_for_user(new.user_id);
  v_other_units := public.landlord_active_units_excluding_property(new.user_id, new.id);

  -- Un bien tout juste créé n'a jamais encore de lot (ajoutés après coup via
  -- l'UI) : compte pour 1. Une réactivation (update) reprend ses lots actifs
  -- existants le cas échéant, sinon 1.
  select greatest(1, count(*))
    into v_this_property_units
    from public.property_lots
   where property_id = new.id
     and lower(coalesce(status, 'active')) <> 'archived';

  if (v_other_units + v_this_property_units) > v_limit then
    raise exception 'Votre offre actuelle permet % unité(s) louable(s) active(s). Passez à un abonnement pour en ajouter davantage.', v_limit
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- Nouveau : même garde-fou côté property_lots, absent jusqu'ici. Bloque
-- l'ajout/la réactivation d'un lot qui ferait dépasser la limite d'unités
-- de l'utilisateur, même si aucune ligne `properties` n'est touchée.
create or replace function public.enforce_lot_active_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer;
  v_new_status text;
  v_other_units integer;
  v_existing_active_lots integer;
  v_this_property_units integer;
begin
  v_new_status := lower(coalesce(new.status, 'active'));

  if v_new_status = 'archived' then
    return new;
  end if;

  v_limit := public.landlord_property_limit_for_user(new.user_id);
  v_other_units := public.landlord_active_units_excluding_property(new.user_id, new.property_id);

  select count(*)
    into v_existing_active_lots
    from public.property_lots
   where property_id = new.property_id
     and lower(coalesce(status, 'active')) <> 'archived'
     and (tg_op = 'INSERT' or id <> new.id);

  -- +1 pour ce lot lui-même (toujours actif à ce stade, cf. garde ci-dessus).
  v_this_property_units := v_existing_active_lots + 1;

  if (v_other_units + v_this_property_units) > v_limit then
    raise exception 'Votre offre actuelle permet % unité(s) louable(s) active(s). Passez à un abonnement pour en ajouter davantage.', v_limit
      using errcode = 'P0001';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_enforce_lot_active_limit on public.property_lots;

create trigger trg_enforce_lot_active_limit
before insert or update of status on public.property_lots
for each row
execute function public.enforce_lot_active_limit();

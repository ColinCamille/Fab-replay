-- Replays officiels Talishar, envoyés par le grabber de replays
-- (talishar-replay-grabber.user.js → Edge Function ingest-replay).
--
-- Le fichier (paquet JSON gzip : états complets des deux joueurs à chaque
-- action + journal + actions) va dans le bucket PRIVÉ `replays`, sous
-- <user_id>/<game_guid>.json.gz ; la table `replays` en garde la fiche.
-- Écriture : uniquement par ingest-replay (service_role, après validation
-- du code d'appairage). Lecture : chacun ses replays (table et fichiers).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('replays', 'replays', false, 10485760, array['application/gzip'])
on conflict (id) do nothing;

create table public.replays (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  game_guid text not null,                 -- GUID Talishar de la partie (clé de déduplication)
  game_id text,                            -- games.game_id quand le rapprochement (heure + héros) réussit
  player_id smallint,                      -- ma place dans la partie (1 ou 2)
  p1_hero text,
  p2_hero text,
  format text,
  ended_at timestamptz,
  state_count integer,
  size_bytes integer not null,
  storage_path text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, game_guid)
);

create index replays_user_ended_idx on public.replays (user_id, ended_at desc);
create index replays_user_game_idx on public.replays (user_id, game_id);

alter table public.replays enable row level security;

create policy replays_select_own on public.replays
  for select to authenticated using ((select auth.uid()) = user_id);

create policy replays_delete_own on public.replays
  for delete to authenticated using ((select auth.uid()) = user_id);

-- Fichiers : chacun ne lit que son dossier <user_id>/…
create policy replays_files_select_own on storage.objects
  for select to authenticated
  using (bucket_id = 'replays' and (storage.foldername(name))[1] = (select auth.uid())::text);

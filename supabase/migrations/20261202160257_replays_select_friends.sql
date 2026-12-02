-- Replays officiels : un ami ACCEPTÉ peut les LIRE (fiche + fichier), comme ses
-- parties (policy games_select_friends). Écriture/suppression : inchangées.
create policy replays_select_friends on public.replays
  for select to authenticated
  using (public.are_friends((select auth.uid()), user_id));

-- Fichiers <user_id>/<game_guid>.json.gz du bucket `replays`. Le CASE garantit
-- qu'on ne convertit en uuid QUE les dossiers de ce bucket (la policy s'applique
-- à tous les objets du stockage).
create policy replays_files_select_friends on storage.objects
  for select to authenticated
  using (case
    when bucket_id = 'replays' and (storage.foldername(name))[1] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then public.are_friends((select auth.uid()), ((storage.foldername(name))[1])::uuid)
    else false
  end);

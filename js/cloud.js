/* ============================================================
 * Cloud — couche Supabase (auth par lien magique + parties).
 * ------------------------------------------------------------
 * Backend « option C » : login sans mot de passe, parties privées
 * (RLS). Ce module est ADDITIF — il ne remplace pas encore la
 * synchro GitHub ; tant que l'utilisateur n'est pas connecté, l'app
 * fonctionne exactement comme avant (IndexedDB + éventuel GitHub).
 *
 * Dépendances chargées avant ce fichier dans index.html :
 *   - supabase-js (UMD, expose window.supabase)
 *   - window.CLOUD_CONFIG = { url, key }
 *
 * API exposée (window.Cloud) :
 *   available()            → bool (lib + config présentes)
 *   init()                 → crée le client, branche l'écoute d'auth
 *   onChange(cb)           → cb(user|null) à chaque changement de session
 *   getUser()              → user courant (ou null)
 *   signIn(email)          → envoie le lien magique
 *   signOut()              → déconnecte
 *   fetchGames()           → [{game_id, raw, my_hero, opp_hero, format, captured_at}] (index + raw par lots)
 *   fetchGamesIndex(uid?)  → idem SANS `raw` (léger, pas de timeout)
 *   fetchGamesRaw(uid,ids) → `raw` des ids donnés, par lots (≤ RAW_BATCH/requête)
 *   updateRaw(id, raw)     → remplace le log brut d'une partie (compaction)
 *   createPairing(label)   → { token } (appairage 1-clic du grabber, phase 2)
 *   replayForGame(id, uid?)    → fiche `replays` d'une partie (la mienne, ou celle d'un ami `uid`), ou null
 *   loadReplayBundle(id, uid?) → paquet JSON du replay officiel (cache IndexedDB), ou null
 * ============================================================ */
(function (root) {
  'use strict';

  let client = null;
  let currentUser = null;
  const listeners = [];

  function cfg() { return root.CLOUD_CONFIG || null; }
  function available() {
    return !!(root.supabase && root.supabase.createClient && cfg() && cfg().url && cfg().key);
  }

  // URL de retour du lien magique : la page courante SANS le hash (le hash
  // sert aux liens profonds #game=… et au jeton renvoyé par Supabase).
  function redirectTo() {
    return location.origin + location.pathname + location.search;
  }

  function notify() { listeners.forEach(cb => { try { cb(currentUser); } catch (e) { console.error(e); } }); }

  function init() {
    if (client || !available()) return client;
    client = root.supabase.createClient(cfg().url, cfg().key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    // État initial + écoute des changements (connexion via lien, déconnexion,
    // rafraîchissement du jeton…).
    client.auth.getSession().then(({ data }) => {
      currentUser = (data && data.session && data.session.user) || null;
      notify();
    });
    client.auth.onAuthStateChange((_event, session) => {
      currentUser = (session && session.user) || null;
      notify();
    });
    return client;
  }

  function onChange(cb) { if (typeof cb === 'function') { listeners.push(cb); cb(currentUser); } }
  function getUser() { return currentUser; }

  async function signIn(email) {
    if (!available()) throw new Error('Cloud indisponible (config manquante).');
    init();
    const { error } = await client.auth.signInWithOtp({
      email: String(email || '').trim(),
      options: { emailRedirectTo: redirectTo() }
    });
    if (error) throw error;
    return true;
  }

  async function signOut() {
    if (!client) return;
    await client.auth.signOut();
    currentUser = null;
    notify();
  }

  // Le `raw` (log brut) pèse lourd (~350 Ko/partie). Tout ramener d'un coup DÉPASSE
  // le statement_timeout Postgres (8 s pour `authenticated`, 3 s pour `anon`) dès
  // qu'on a beaucoup de parties → « canceling statement due to statement timeout »
  // et plus rien ne s'affiche. On récupère donc le `raw` PAR LOTS, et seulement
  // pour les parties qui en ont besoin (l'app connaît déjà les autres en cache).
  const RAW_BATCH = 12;

  // Index LÉGER des parties d'un utilisateur (SANS `raw`) : ne peut pas expirer
  // (colonnes courtes), sert à savoir quelles parties existent (ids, meta) avant de
  // décider lesquelles télécharger. `userId` optionnel (défaut : utilisateur courant).
  // On filtre EXPLICITEMENT sur user_id : depuis la feature amis, la RLS (policy
  // games_select_friends) autorise aussi la lecture des parties d'un ami — sans ce
  // filtre, elles seraient fusionnées à tort dans MA bibliothèque.
  async function fetchGamesIndex(userId) {
    const uid = userId || (currentUser && currentUser.id);
    if (!client || !uid) return [];
    // PAGINÉ : PostgREST plafonne une réponse (max-rows, 1000 par défaut). Sans
    // pagination, les parties au-delà manqueraient et seraient prises pour
    // « supprimées ailleurs ».
    return pageAll((from, to) => client
      .from('games')
      .select('game_id, my_hero, opp_hero, format, captured_at, meta')
      .eq('user_id', uid)
      .order('captured_at', { ascending: true })
      .order('game_id', { ascending: true })   // ordre total → pages stables
      .range(from, to));
  }

  // Lit TOUTES les pages d'une requête PostgREST. `query(from, to)` renvoie une
  // promesse { data, error }. S'arrête sur une page incomplète. Toute erreur est
  // propagée (jamais de liste tronquée silencieuse).
  const PAGE_SIZE = 1000;
  async function pageAll(query, pageSize) {
    const n = pageSize || PAGE_SIZE;
    const out = [];
    for (let from = 0; ; from += n) {
      const { data, error } = await query(from, from + n - 1);
      if (error) throw error;
      const rows = data || [];
      for (const r of rows) out.push(r);
      if (rows.length < n) return out;
    }
  }

  // Réconciliation PURE bibliothèque locale ↔ compte. On ne retire une partie
  // locale QUE si elle venait du compte (vue lors d'une synchro précédente :
  // `seenIds`) et n'y est plus. Une partie jamais vue dans le compte (import .txt
  // ou sauvegarde, autre compte…) est GARDÉE → `localOnly` (à proposer à l'envoi).
  // `seenIds` null = première synchro après mise à jour → on ne retire rien.
  function reconcile(localIds, cloudIds, seenIds) {
    const cloud = new Set(Array.from(cloudIds || [], String));
    const seen = seenIds ? new Set(Array.from(seenIds, String)) : null;
    const drop = [], localOnly = [];
    for (const raw of localIds || []) {
      const id = String(raw);
      if (cloud.has(id)) continue;
      if (seen && seen.has(id)) drop.push(id);
      else if (isCloudGameId(id)) localOnly.push(id);
    }
    return { drop, localOnly };
  }

  // Ids du compte vus à la dernière synchro (par utilisateur, localStorage).
  function seenKey(uid) { return 'fab_cloud_seen_' + uid; }
  function loadSeenIds(uid) {
    try { const v = root.localStorage && root.localStorage.getItem(seenKey(uid)); return v ? JSON.parse(v) : null; }
    catch (e) { return null; }
  }
  function saveSeenIds(uid, ids) {
    try { root.localStorage.setItem(seenKey(uid), JSON.stringify(Array.from(ids, String))); } catch (e) { /* stockage indisponible */ }
  }

  // Récupère le `raw` (log brut) d'une liste d'ids, PAR LOTS (cf. RAW_BATCH) pour
  // rester sous le statement_timeout. Renvoie les lignes complètes.
  async function fetchGamesRaw(userId, ids) {
    const uid = userId || (currentUser && currentUser.id);
    if (!client || !uid || !ids || !ids.length) return [];
    const list = ids.map(String);
    const out = [];
    for (let i = 0; i < list.length; i += RAW_BATCH) {
      const batch = list.slice(i, i + RAW_BATCH);
      const { data, error } = await client
        .from('games')
        .select('game_id, raw, my_hero, opp_hero, format, captured_at, meta')
        .eq('user_id', uid)
        .in('game_id', batch);
      if (error) throw error;
      for (const r of (data || [])) out.push(r);
    }
    return out;
  }

  // Lecture COMPLÈTE (index + raw par lots) des parties de l'utilisateur connecté.
  // Conservée pour compatibilité ; le chemin de synchro (mergeCloudGames) préfère
  // fetchGamesIndex + fetchGamesRaw pour ne télécharger que le nouveau.
  async function fetchGames() {
    if (!client || !currentUser) return [];
    const idx = await fetchGamesIndex(currentUser.id);
    if (!idx.length) return [];
    return await fetchGamesRaw(currentUser.id, idx.map(r => r.game_id));
  }

  // Remplace le LOG BRUT d'une partie du compte (RLS update_own). Utilisé par la
  // compaction : les logs capturés par le grabber ≤ 1.28 contiennent le chatLog
  // recopié des dizaines de fois (jusqu'à 15 Mo pour une partie). On n'envoie la
  // version compactée qu'après vérification que le record re-parsé est équivalent
  // (cf. TalisharParser.canReplaceRaw).
  async function updateRaw(gameId, raw) {
    if (!client || !currentUser || !raw) return false;
    const { error } = await client.from('games').update({ raw: raw })
      .eq('user_id', currentUser.id).eq('game_id', String(gameId));
    if (error) throw error;
    return true;
  }

  // Met à jour les métadonnées utilisateur (tags/favori) d'une partie du compte.
  // `meta` = { tags, favorite, metaUpdatedAt }. RLS update_own.
  async function updateMeta(gameId, meta) {
    if (!client || !currentUser) return false;
    const { error } = await client.from('games').update({ meta })
      .eq('user_id', currentUser.id).eq('game_id', String(gameId));
    if (error) throw error;
    return true;
  }

  // Appairage du grabber (phase 2) : génère un jeton d'appareil aléatoire et
  // l'enregistre. La RLS (insert_own) garantit qu'il est lié à CET utilisateur.
  async function createPairing(label) {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const token = randomToken();
    // user_id explicite : la policy RLS (insert) vérifie auth.uid() = user_id ;
    // sans lui, la ligne (user_id NULL) est refusée.
    const { error } = await client.from('device_tokens').insert({ token, user_id: currentUser.id, label: label || null });
    if (error) throw error;
    return { token };
  }

  // Migration : envoie une liste de parties locales vers le compte. L'app est
  // authentifiée → insertion directe dans `games` (RLS insert_own : user_id =
  // auth.uid()). Upsert par lots, dédup par (user_id, game_id) → réexécutable
  // sans créer de doublon. `list` = [{game_id, raw, my_hero, opp_hero, format, captured_at}].
  async function uploadGames(list) {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const rows = (list || [])
      .map(g => ({
        user_id: currentUser.id,
        game_id: String(g.game_id || ''),
        raw: g.raw,
        my_hero: g.my_hero || null,
        opp_hero: g.opp_hero || null,
        format: g.format || null,
        captured_at: g.captured_at || null,
        meta: g.meta || null   // tags/favori si présents (migration/import)
      }))
      .filter(r => r.raw && isCloudGameId(r.game_id));   // ids d'import local ignorés
    let done = 0;
    const CHUNK = 20;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const batch = rows.slice(i, i + CHUNK);
      const { error } = await client.from('games').upsert(batch, { onConflict: 'user_id,game_id' });
      if (error) throw error;
      done += batch.length;
    }
    return done;
  }

  // Supprime UNE partie du compte (RLS delete_own). Utilisé quand on supprime
  // une partie dans la bibliothèque, pour que ça se propage à tous les appareils.
  async function deleteGame(gameId) {
    if (!client || !currentUser) return false;
    const { error } = await client.from('games').delete()
      .eq('user_id', currentUser.id).eq('game_id', String(gameId));
    if (error) throw error;
    return true;
  }

  // Supprime PLUSIEURS parties du compte en quelques requêtes (lots de 200,
  // pour garder l'URL du filtre `in` raisonnable). Suppression multiple de l'historique.
  async function deleteGames(gameIds) {
    if (!client || !currentUser) return false;
    const ids = (gameIds || []).map(String);
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await client.from('games').delete()
        .eq('user_id', currentUser.id).in('game_id', ids.slice(i, i + 200));
      if (error) throw error;
    }
    return true;
  }

  // RGPD : supprime le compte + toutes les données (via l'Edge Function
  // delete-account, qui appelle l'API admin ; cascade sur games/device_tokens).
  async function deleteAccount() {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const { data, error } = await client.functions.invoke('delete-account', { method: 'POST' });
    if (error) throw error;
    if (data && data.error) throw new Error(data.error + (data.detail ? ' — ' + data.detail : ''));
    try { await client.auth.signOut(); } catch (e) {}
    currentUser = null; notify();
    return true;
  }

  // ---------- Amis (feature « voir les parties de mes amis ») ----------
  // Toute la logique vit dans des RPC Postgres SECURITY DEFINER (voir
  // supabase/migrations/*friends*). Ici on ne fait que les appeler.

  // Mon profil : { id, display_name, friend_code }. null si non connecté.
  async function myProfile() {
    if (!client || !currentUser) return null;
    const { data, error } = await client.rpc('get_my_profile');
    if (error) throw error;
    return (data && data[0]) || null;
  }

  async function setDisplayName(name) {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const { error } = await client.rpc('set_display_name', { p_name: String(name || '') });
    if (error) throw error;
    return true;
  }

  // Envoie une demande via un code d'ami. Renvoie un statut lisible :
  // 'pending' | 'accepted' | 'already_friends' | 'already_pending' | 'not_found' | 'self'.
  async function sendFriendRequest(code) {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const { data, error } = await client.rpc('send_friend_request', { p_code: String(code || '').trim() });
    if (error) throw error;
    return data;
  }

  // Répond à une demande reçue. accept=true → 'accepted', sinon 'declined'.
  async function respondRequest(requestId, accept) {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const { data, error } = await client.rpc('respond_friend_request', { p_id: requestId, p_accept: !!accept });
    if (error) throw error;
    return data;
  }

  async function removeFriend(friendId) {
    if (!client || !currentUser) throw new Error('Non connecté.');
    const { error } = await client.rpc('remove_friend', { p_friend: friendId });
    if (error) throw error;
    return true;
  }

  // Liste des amis : [{ friend_id, display_name, since }].
  async function listFriends() {
    if (!client || !currentUser) return [];
    const { data, error } = await client.rpc('list_friends');
    if (error) throw error;
    return data || [];
  }

  // Demandes reçues en attente : [{ request_id, requester_id, display_name, created_at }].
  async function pendingRequests() {
    if (!client || !currentUser) return [];
    const { data, error } = await client.rpc('list_pending_requests');
    if (error) throw error;
    return data || [];
  }

  // Parties partagées d'un ami (lecture seule — la RLS garantit qu'on n'y a
  // accès que si l'amitié est acceptée). Même forme que fetchGames. Les parties
  // d'ami ne sont pas mises en cache (consultation en mémoire) → il faut tout le
  // raw, mais PAR LOTS : la policy games_select_friends appelle are_friends() par
  // ligne, donc un SELECT global explose d'autant plus vite le statement_timeout.
  async function fetchFriendGames(friendId) {
    if (!client || !currentUser || !friendId) return [];
    const idx = await fetchGamesIndex(friendId);
    if (!idx.length) return [];
    const rows = await fetchGamesRaw(friendId, idx.map(r => r.game_id));
    // Réordonne selon l'index (captured_at croissant), au cas où les lots reviennent
    // dans un autre ordre.
    const byId = new Map(rows.map(r => [String(r.game_id), r]));
    return idx.map(r => byId.get(String(r.game_id))).filter(Boolean);
  }

  // ---------- Replays officiels Talishar (grabber de replays) ----------
  // Table `replays` (fiche par partie) + bucket privé `replays`
  // (<user_id>/<game_guid>.json.gz). RLS : les miens + ceux d'un ami ACCEPTÉ
  // (lecture seule, migration replays_select_friends).
  // Cache local : base IndexedDB à part (`fab-replays`), octets gzip par game_guid
  // (un replay ne change plus une fois envoyé) → pas de re-téléchargement.
  const RDB = 'fab-replays', RSTORE = 'bundles';
  function replayDb() {
    return new Promise((res, rej) => {
      if (!root.indexedDB) { rej(new Error('IndexedDB indisponible')); return; }
      const rq = root.indexedDB.open(RDB, 1);
      rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(RSTORE)) rq.result.createObjectStore(RSTORE); };
      rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
    });
  }
  // Id de partie du compte : n° Talishar, ou GUID quand la partie a été créée
  // depuis son replay sans n° connu (ingest-replay, cf. js/replay2raw.js).
  function isCloudGameId(id) {
    return /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|h[0-9a-f]{32})$/.test(String(id || ''));
  }

  async function replayCache(guid, bytes) {
    try {
      const db = await replayDb();
      return await new Promise((res) => {
        const tx = db.transaction(RSTORE, bytes ? 'readwrite' : 'readonly');
        const st = tx.objectStore(RSTORE);
        const rq = bytes ? st.put(bytes, guid) : st.get(guid);
        rq.onsuccess = () => res(bytes ? true : (rq.result || null));
        rq.onerror = () => res(null);
      });
    } catch (e) { return null; }
  }

  // Fiche du replay rattaché à une partie (null si aucun). `ownerId` = l'ami dont
  // on regarde la partie ; absent = moi. Filtre EXPLICITE sur le propriétaire : la
  // RLS laisse aussi voir les replays des amis (même piège que fetchGames).
  async function replayForGame(gameId, ownerId) {
    if (!client || !currentUser || gameId == null) return null;
    const { data, error } = await client.from('replays')
      .select('game_guid, game_id, player_id, p1_hero, p2_hero, format, ended_at, state_count, storage_path')
      .eq('user_id', ownerId || currentUser.id).eq('game_id', String(gameId))
      .order('ended_at', { ascending: false }).limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  // Paquet JSON du replay d'une partie (cache local puis bucket), ou null.
  async function loadReplayBundle(gameId, ownerId) {
    const row = await replayForGame(gameId, ownerId);
    if (!row || !row.storage_path) return null;
    // Clé du cache : le GUID pour mes replays ; propriétaire + GUID pour un ami (si
    // on a joué l'un contre l'autre, la MÊME partie a deux replays, un par place).
    const key = ownerId && ownerId !== currentUser.id ? ownerId + '/' + row.game_guid : row.game_guid;
    let bytes = await replayCache(key);
    if (!bytes) {
      const { data, error } = await client.storage.from('replays').download(row.storage_path);
      if (error) throw error;
      bytes = new Uint8Array(await data.arrayBuffer());
      await replayCache(key, bytes);
    }
    const plain = new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')));
    const bundle = JSON.parse(await plain.text());
    // La fiche fait foi pour ma place (calculée à l'envoi) si le paquet ne la porte pas.
    if (bundle && !bundle.playerID && row.player_id) bundle.playerID = row.player_id;
    return bundle;
  }

  function randomToken() {
    const a = new Uint8Array(24);
    (root.crypto || {}).getRandomValues ? root.crypto.getRandomValues(a) : a.forEach((_, i) => a[i] = (i * 40503) & 255);
    return 'dt_' + Array.from(a).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  root.Cloud = {
    available, init, onChange, getUser, signIn, signOut, fetchGames, replayForGame, loadReplayBundle, isCloudGameId, fetchGamesIndex, fetchGamesRaw, reconcile, loadSeenIds, saveSeenIds, _pageAll: pageAll, updateMeta, updateRaw, createPairing, uploadGames, deleteGame, deleteGames, deleteAccount,
    // Amis
    myProfile, setDisplayName, sendFriendRequest, respondRequest, removeFriend, listFriends, pendingRequests, fetchFriendGames
  };
})(typeof self !== 'undefined' ? self : this);

// ==UserScript==
// @name         Talishar Replay Grabber (TEST)
// @namespace    camille.fab.tools.replay
// @version      0.3.0
// @description  Envoie chaque partie terminée à ton compte Fab-replay depuis son replay OFFICIEL Talishar (états complets des deux joueurs) : sauvegarde le replay, télécharge le zip, le recompresse (paquet JSON gzip), l'envoie, puis libère l'emplacement créé. Remplace le Log Grabber.
// @author       ColinCamille
// @match        *://talishar.net/*
// @match        *://www.talishar.net/*
// @run-at       document-idle
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/ColinCamille/Fab-replay/main/talishar-replay-grabber.user.js
// @updateURL    https://raw.githubusercontent.com/ColinCamille/Fab-replay/main/talishar-replay-grabber.user.js
// ==/UserScript==

/* ============================================================
 * Grabber de REPLAYS — remplace le Log Grabber (décommissionné) : Fab-replay
 * crée la partie depuis le replay (Edge Function ingest-replay, js/replay2raw.js).
 * ------------------------------------------------------------
 * Talishar range chaque partie terminée dans « Parties récentes » (24 h,
 * compte connecté). Toutes les 90 s (onglet visible), ce script :
 *   1. lit les parties récentes (APIs/GetRecentGames.php) ;
 *   2. pour une partie pas encore traitée, la sauvegarde en replay
 *      (APIs/SaveRecentGame.php — REFUSE si tes emplacements sont pleins ;
 *      on n'utilise JAMAIS la sauvegarde de fin de partie, qui supprime
 *      ton plus ancien replay dans ce cas) ;
 *   3. télécharge le zip (APIs/DownloadReplay.php) ;
 *   4. le recompresse en un seul paquet JSON gzip (≈ 10× plus petit :
 *      Talishar compresse chaque état séparément) et l'envoie à ton compte
 *      Fab-replay (Edge Function ingest-replay, avec le code d'appairage du
 *      Log Grabber) ; un envoi raté est réessayé au passage suivant, et sans
 *      appairage le paquet est téléchargé sur le poste ;
 *   5. supprime UNIQUEMENT le replay qu'il vient de créer
 *      (APIs/DeleteReplay.php). Un replay que tu as sauvegardé toi-même
 *      est téléchargé mais jamais supprimé.
 * Pendant une partie, il relève aussi dans le store Redux de Talishar le GUID
 * et le n° de la partie (gameInfo.gameGUID / gameID) + l'heure de début : le
 * replay ne porte pas le n° → la partie garde son n° Talishar dans Fab-replay.
 * Appairage : code de compte Fab-replay (clé tlg_sb_token, partagée avec
 * l'ancien Log Grabber), obtenu en 1 clic (pop-up de l'app) ou collé.
 * Les appels passent par ta session Talishar (comme le site lui-même) :
 * aucune clé API.
 *
 * Le cœur (lecture du zip, paquet, gzip) est PUR et testé en Node
 * (tests/run.js) ; la partie navigateur ne tourne que sur talishar.net.
 * ============================================================ */
(function () {
  'use strict';

  const VERSION = '0.3.0';
  const BUNDLE_FORMAT = 'talishar-replay-bundle';
  const BUNDLE_VERSION = 1;

  // ---------- Cœur pur (Node + navigateur) ----------

  async function streamThrough(u8, stream) {
    const out = new Response(new Blob([u8]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
  }
  const inflateRaw = (u8) => streamThrough(u8, new DecompressionStream('deflate-raw'));
  const gunzip = (u8) => streamThrough(u8, new DecompressionStream('gzip'));
  const gzip = (u8) => streamThrough(u8, new CompressionStream('gzip'));

  /** Zip (ArrayBuffer/Uint8Array) → [{name, data: Uint8Array}] ; méthodes 0 (stocké) et 8 (deflate). */
  async function readZip(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip illisible (fin de répertoire absente)');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const entries = [];
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('zip illisible (répertoire central)');
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/')) continue;
      if (dv.getUint32(local, true) !== 0x04034b50) throw new Error('zip illisible (en-tête local de ' + name + ')');
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const raw = u8.subarray(start, start + csize);
      if (method === 0) entries.push({ name, data: raw.slice() });
      else if (method === 8) entries.push({ name, data: await inflateRaw(raw) });
      else throw new Error('zip : méthode de compression ' + method + ' non gérée (' + name + ')');
    }
    return entries;
  }

  // Ordre des fichiers dans le paquet : petits fichiers, puis états de tour,
  // puis états pas à pas dans l'ordre numérique (états voisins = gzip efficace).
  function fileRank(name) {
    let m;
    if ((m = /^replayState_(\d+)\.txt$/.exec(name))) return [3, +m[1], name];
    if ((m = /^turn_(\d)-(\d+)_Gamestate\.txt$/.exec(name))) return [2, +m[2] * 10 + +m[1], name];
    return [1, 0, name];
  }

  /** Entrées du zip → paquet JSON {format, version, meta, files:{nom: texte}} (états .gz décompressés). */
  async function buildBundle(entries, extra) {
    const dec = new TextDecoder();
    const files = [];
    for (const e of entries) {
      let name = e.name, data = e.data;
      if (name.endsWith('.gz')) { data = await gunzip(data); name = name.slice(0, -3); }
      files.push([name, dec.decode(data)]);
    }
    files.sort((a, b) => {
      const ra = fileRank(a[0]), rb = fileRank(b[0]);
      return ra[0] - rb[0] || ra[1] - rb[1] || (ra[2] < rb[2] ? -1 : ra[2] > rb[2] ? 1 : 0);
    });
    let meta = null;
    const metaFile = files.find(f => f[0] === 'replayMetadata.json');
    if (metaFile) { try { meta = JSON.parse(metaFile[1]); } catch (_) { meta = null; } }
    return {
      format: BUNDLE_FORMAT, version: BUNDLE_VERSION, grabberVersion: VERSION,
      ...(extra || {}), meta, files: Object.fromEntries(files)
    };
  }

  /** Paquet → octets gzip. */
  async function packBundle(bundle) {
    return gzip(new TextEncoder().encode(JSON.stringify(bundle)));
  }

  /** Nom du fichier local : date de fin, héros, format. */
  function bundleFileName(meta, endedAt) {
    const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'inconnu';
    const d = new Date((endedAt || (meta && meta.savedAt) || Date.now() / 1000) * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
    return 'talishar-replay-' + stamp + '-' + slug(meta && meta.p1HeroCardId) + '-vs-' + slug(meta && meta.p2HeroCardId)
      + '-' + slug(meta && meta.format) + '.json.gz';
  }

  const Core = { readZip, buildBundle, packBundle, bundleFileName, gunzip, gzip, VERSION };
  if (typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }

  // ---------- Navigateur (talishar.net) ----------

  const API = 'https://api.talishar.net/game/APIs/';
  const SWEEP_MS = 90 * 1000;
  const LS_DONE = 'fabReplayZip_done';      // {token: {at, status}} (borné)
  const LS_LOG = 'fabReplayZip_log';        // dernières lignes de journal
  const LS_PAUSED = 'fabReplayZip_paused';
  const MAX_DONE = 60, MAX_LOG = 30, MAX_TRIES = 3;
  const tries = {};
  let busy = false;

  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* quota partagé avec Talishar : on n'insiste pas */ } };

  function log(msg) {
    const lines = lsGet(LS_LOG, []);
    lines.push(new Date().toLocaleTimeString() + ' ' + msg);
    lsSet(LS_LOG, lines.slice(-MAX_LOG));
    console.log('[Replay Grabber] ' + msg);
    render();
  }
  function markDone(token, status) {
    const done = lsGet(LS_DONE, {});
    done[token] = { at: Date.now(), status };
    const keys = Object.keys(done).sort((a, b) => done[b].at - done[a].at).slice(0, MAX_DONE);
    lsSet(LS_DONE, Object.fromEntries(keys.map(k => [k, done[k]])));
  }

  async function api(path, body) {
    const opt = { method: body ? 'POST' : 'GET', credentials: 'include' };
    if (body) { opt.headers = { 'Content-Type': 'application/json' }; opt.body = JSON.stringify(body); }
    const r = await fetch(API + path, opt);
    let j = null;
    try { j = await r.json(); } catch (_) { /* réponse non JSON */ }
    if (!r.ok || (j && j.error)) throw new Error(path + ' : ' + ((j && j.error) || ('HTTP ' + r.status)));
    return j || {};
  }
  async function downloadZip(replayNumber) {
    const r = await fetch(API + 'DownloadReplay.php', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ replayNumber })
    });
    if (!r.ok || !(r.headers.get('Content-Type') || '').includes('zip')) {
      let m = 'HTTP ' + r.status;
      try { m = (await r.json()).error || m; } catch (_) { /* pas JSON */ }
      throw new Error('DownloadReplay : ' + m);
    }
    return new Uint8Array(await r.arrayBuffer());
  }
  // Les derniers paquets restent aussi dans le navigateur (IndexedDB de talishar.net, quota distinct
  // du localStorage partagé avec Talishar) : le bouton ⬇ les télécharge par un vrai clic, au cas où le
  // navigateur bloque le téléchargement automatique (Firefox).
  const IDB_NAME = 'fabReplayGrabber', IDB_STORE = 'bundles', KEEP = 10;
  // Ouvre la base et crée le magasin s'il manque (une base vide a pu être créée par ailleurs,
  // ex. un diagnostic en console) : on remonte alors la version pour déclencher la création.
  function idb(version) {
    return new Promise((ok, ko) => {
      const rq = version ? indexedDB.open(IDB_NAME, version) : indexedDB.open(IDB_NAME);
      rq.onupgradeneeded = () => {
        if (!rq.result.objectStoreNames.contains(IDB_STORE)) rq.result.createObjectStore(IDB_STORE, { keyPath: 'name' });
      };
      rq.onsuccess = () => {
        const db = rq.result;
        if (db.objectStoreNames.contains(IDB_STORE)) return ok(db);
        const next = db.version + 1;
        db.close();
        idb(next).then(ok, ko);
      };
      rq.onerror = () => ko(rq.error);
    });
  }
  async function idbAll() {
    const db = await idb();
    return new Promise((ok, ko) => {
      const rq = db.transaction(IDB_STORE).objectStore(IDB_STORE).getAll();
      rq.onsuccess = () => ok(rq.result.sort((a, b) => b.at - a.at)); rq.onerror = () => ko(rq.error);
    });
  }
  async function keepBundle(rec) {   // rec = {name, label, bytes, uploaded}
    try {
      const db = await idb(), old = (await idbAll()).filter(o => o.name !== rec.name).slice(KEEP - 1);
      await new Promise((ok, ko) => {
        const tx = db.transaction(IDB_STORE, 'readwrite'), st = tx.objectStore(IDB_STORE);
        st.put({ at: Date.now(), ...rec });
        for (const o of old) st.delete(o.name);
        tx.oncomplete = ok; tx.onerror = () => ko(tx.error);
      });
    } catch (e) { log('⚠ copie locale impossible : ' + e.message); }
  }

  // ---------- Partie en cours : GUID ↔ n° Talishar (store Redux) ----------
  // Même accès que le Log Grabber : le store est dans les props d'une fibre React.
  const LS_GAMES = 'fabReplayZip_games';   // {guid: {id, startedAt}} (borné)
  let reduxStore = null;
  function findStore() {
    if (reduxStore) return reduxStore;
    const root = document.getElementById('root') || document.body;
    if (!root) return null;
    for (const node of [root].concat(Array.from(root.querySelectorAll('*')).slice(0, 200))) {
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$'));
      for (let f = key && node[key], hops = 0; f && hops < 100; f = f.return, hops++) {
        const st = (f.memoizedProps || f.pendingProps || {}).store;
        if (st && typeof st.getState === 'function') return (reduxStore = st);
      }
    }
    return null;
  }
  function noteCurrentGame() {
    if (!/\/game\/play\//.test(location.pathname)) return;
    let gi = null;
    try { const st = findStore(); gi = st && st.getState().game && st.getState().game.gameInfo; } catch (_) { gi = null; }
    const guid = gi && String(gi.gameGUID || '').toLowerCase(), id = gi && String(gi.gameID || '');
    if (!guid || !/^\d+$/.test(id) || id === '0') return;
    const games = lsGet(LS_GAMES, {});
    if (games[guid] && games[guid].id === id) return;
    games[guid] = { id, startedAt: Math.floor(Date.now() / 1000), at: Date.now() };
    const keys = Object.keys(games).sort((a, b) => games[b].at - games[a].at).slice(0, 40);
    lsSet(LS_GAMES, Object.fromEntries(keys.map(k => [k, games[k]])));
  }

  // ---------- Appairage au compte Fab-replay ----------
  const APP_ORIGIN = 'https://colincamille.github.io';
  const APP_PAIR_URL = APP_ORIGIN + '/Fab-replay/#pair';
  function pasteCode() {
    const code = prompt('Colle le CODE D’APPAIRAGE de ton compte Fab-replay\n(dans l’app, une fois connecté : « 🔗 Connecter le grabber »).', '');
    if (code && code.trim()) { try { localStorage.setItem('tlg_sb_token', code.trim()); } catch (_) { /* quota */ } log('🔗 compte Fab-replay connecté.'); sweep(true); }
  }
  function pair() {
    let done = false, popup = null;
    const onMsg = (e) => {
      if (e.origin !== APP_ORIGIN || !(e.data && e.data.fabPairToken)) return;
      done = true;
      try { localStorage.setItem('tlg_sb_token', String(e.data.fabPairToken)); } catch (_) { /* quota */ }
      window.removeEventListener('message', onMsg);
      try { popup && popup.close(); } catch (_) { /* fermée */ }
      log('🔗 compte Fab-replay connecté.');
      sweep(true);
    };
    window.addEventListener('message', onMsg);
    popup = window.open(APP_PAIR_URL, 'fabPair', 'width=460,height=640');
    if (!popup) { window.removeEventListener('message', onMsg); return pasteCode(); }   // pop-up bloquée → collage
    setTimeout(() => {
      if (done || deviceToken()) return;
      window.removeEventListener('message', onMsg);
      if (confirm('Appairage non reçu (fenêtre fermée ou non connecté ?).\n\nOK = coller le code à la main.')) pasteCode();
    }, 90000);
  }

  // ---------- Envoi à Fab-replay ----------
  const SB_INGEST_REPLAY = 'https://alzldgpopmhxnlxafsrl.supabase.co/functions/v1/ingest-replay';
  // Code d'appairage (clé tlg_sb_token du localStorage de talishar.net, reprise de l'ancien Log Grabber).
  const deviceToken = () => { try { return localStorage.getItem('tlg_sb_token') || ''; } catch (_) { return ''; } };
  async function uploadBundle(gz) {
    const r = await fetch(SB_INGEST_REPLAY, {
      method: 'POST', headers: { 'Content-Type': 'application/gzip', 'x-device-token': deviceToken() }, body: gz
    });
    let j = {};
    try { j = await r.json(); } catch (_) { /* pas JSON */ }
    if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }
  async function sendKept(rec) {
    const j = await uploadBundle(rec.bytes);
    await keepBundle({ ...rec, uploaded: true });
    log('☁ ' + rec.label + ' : ' + (!j.game_id ? 'replay envoyé, partie non créée (nouvel essai côté serveur).'
      : j.created ? 'partie ajoutée à Fab-replay' + (/^\d+$/.test(j.game_id) ? ' (n° ' + j.game_id + ').' : '.')
      : 'partie n° ' + j.game_id + ' mise à jour dans Fab-replay.'));
  }
  // Rattrapage serveur des replays déjà envoyés sans partie (une fois par chargement de page).
  let reprocessed = false;
  async function reprocessOld() {
    if (reprocessed || !deviceToken()) return;
    reprocessed = true;
    for (let k = 0; k < 10; k++) {
      const r = await fetch(SB_INGEST_REPLAY + '?reprocess=1', { method: 'POST', headers: { 'x-device-token': deviceToken() } });
      let j = {};
      try { j = await r.json(); } catch (_) { /* pas JSON */ }
      if (!r.ok || !j.ok) { log('⚠ rattrapage des anciens replays impossible (' + (j.error || ('HTTP ' + r.status)) + ').'); return; }
      const made = (j.processed || []).filter(x => x.created).length;
      if (made) log('☁ ' + made + ' partie(s) recréée(s) depuis d’anciens replays.');
      if (!j.remaining) return;
    }
  }
  // Paquets gardés mais pas encore envoyés (envoi raté, ou capturés par une version sans envoi).
  async function retryPending() {
    if (!deviceToken()) return;
    for (const rec of (await idbAll().catch(() => [])).filter(r => r.uploaded !== true)) {
      try { await sendKept({ ...rec, label: rec.label || rec.name }); }
      catch (e) { log('⚠ ' + (rec.label || rec.name) + ' : envoi à Fab-replay impossible (' + e.message + '), nouvel essai au prochain passage.'); }
    }
  }
  async function downloadKept() {
    const all = await idbAll().catch(() => []);
    if (!all.length) { log('aucun paquet gardé pour l’instant.'); return; }
    for (const b of all) saveLocal(b.bytes, b.name);
    log('⬇ ' + all.length + ' paquet(s) téléchargé(s) : ' + all.map(b => b.name).join(', '));
  }

  function saveLocal(bytes, name) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/gzip' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.documentElement.appendChild(a); a.click(); a.remove();   // hors de <body>, que Talishar neutralise
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const ko = (n) => Math.round(n / 1024) + ' Ko';

  const warnedFull = new Set();
  async function processGame(g, slotsFull) {
    const label = (g.p1HeroName || '?') + ' vs ' + (g.p2HeroName || '?') + ' (' + (g.format || '?') + ')';
    let replayNumber = g.savedReplayNumber, created = false;
    if (replayNumber == null) {
      if (slotsFull) {   // on réessaiera au prochain passage (24 h max) ; un seul message par partie
        if (!warnedFull.has(g.token)) log('⏸ ' + label + ' : tes emplacements de replay sont pleins, rien n’est sauvegardé (libère-en un).');
        warnedFull.add(g.token);
        return false;
      }
      const s = await api('SaveRecentGame.php', { token: g.token });
      replayNumber = s.replayNumber; created = true;
      log('💾 ' + label + ' : sauvegardée en replay n° ' + replayNumber + '.');
    }
    try {
      const zip = await downloadZip(replayNumber);
      const bundle = await buildBundle(await readZip(zip), { endedAt: g.endedAt || null, playerID: g.playerID || null });
      // N° Talishar et début relevés pendant la partie (le replay n'a que le GUID).
      const seen = lsGet(LS_GAMES, {})[String((bundle.meta && bundle.meta.gameGUID) || '').toLowerCase()];
      if (seen) { bundle.talisharGameId = seen.id; bundle.startedAt = seen.startedAt; }
      const gz = await packBundle(bundle);
      const rec = { name: bundleFileName(bundle.meta, g.endedAt), label, bytes: gz, uploaded: false };
      log('✔ ' + label + ' : zip ' + ko(zip.length) + ' → paquet ' + ko(gz.length) + ' (' + Object.keys(bundle.files).length + ' fichiers).');
      await keepBundle(rec);
      if (!deviceToken()) {
        saveLocal(gz, rec.name);
        log('⬇ ' + label + ' : téléchargée sur ton poste — grabber pas encore connecté à ton compte Fab-replay (bouton 🔗 Connecter).');
      } else {
        try { await sendKept(rec); }
        catch (e) { log('⚠ ' + label + ' : envoi à Fab-replay impossible (' + e.message + '), nouvel essai au prochain passage.'); }
      }
    } finally {
      if (created) {   // ne supprime QUE le replay créé par ce script
        try { await api('DeleteReplay.php', { replayNumber }); log('🧹 replay n° ' + replayNumber + ' supprimé de Talishar (emplacement libéré).'); }
        catch (e) { log('⚠ suppression du replay n° ' + replayNumber + ' impossible : ' + e.message); }
      }
    }
    return true;
  }

  async function sweep(force) {
    if (busy || (!force && (document.hidden || lsGet(LS_PAUSED, false)))) return;
    busy = true;
    try {
      await retryPending();
      await reprocessOld().catch(e => log('⚠ rattrapage des anciens replays : ' + e.message));
      const rec = await api('GetRecentGames.php');
      if (rec.loggedIn === false) { setStatus('non connecté à Talishar'); return; }
      const done = lsGet(LS_DONE, {});
      const todo = (rec.games || []).filter(g => g.token && !done[g.token]);
      setStatus(todo.length ? todo.length + ' partie(s) à traiter' : 'à jour (' + (rec.usedSlots ?? '?') + '/' + (rec.maxSlots ?? '?') + ' emplacements utilisés)');
      for (const g of todo.sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0))) {
        try {
          if (await processGame(g, rec.slotsFull)) markDone(g.token, 'ok');
        } catch (e) {
          tries[g.token] = (tries[g.token] || 0) + 1;
          log('✖ ' + (g.p1HeroName || '?') + ' vs ' + (g.p2HeroName || '?') + ' : ' + e.message + ' (essai ' + tries[g.token] + '/' + MAX_TRIES + ')');
          if (tries[g.token] >= MAX_TRIES) markDone(g.token, 'échec');
        }
      }
    } catch (e) {
      setStatus('erreur : ' + e.message);
    } finally {
      busy = false;
    }
  }

  // ---------- Widget (bas droite) ----------
  let box = null, statusText = 'démarrage…';
  function setStatus(s) { statusText = s; render(); }
  function render() {
    if (!box) return;
    const paused = lsGet(LS_PAUSED, false);
    box.querySelector('.st').textContent = (paused ? '⏸ en pause — ' : '') + statusText;
    box.querySelector('.lg').textContent = lsGet(LS_LOG, []).slice(-6).join('\n');
    box.querySelector('.pz').textContent = paused ? 'Reprendre' : 'Pause';
    box.querySelector('.pr').style.display = deviceToken() ? 'none' : '';
  }
  function mount() {
    box = document.createElement('div');
    box.id = 'fab-replay-grabber-test';
    box.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:2147483647;max-width:340px;font:12px/1.35 system-ui,sans-serif;'
      + 'background:rgba(20,22,28,.92);color:#e8eaef;border:1px solid #3a3f4b;border-radius:6px;padding:6px 8px;';
    box.innerHTML = '<div style="display:flex;gap:6px;align-items:center;cursor:pointer" class="hd"><b>🎞 Fab-replay Grabber v' + VERSION + '</b>'
      + '<span style="margin-left:auto;opacity:.7" class="tg">▾</span></div>'
      + '<div class="bd"><div class="st" style="margin:4px 0;opacity:.85"></div>'
      + '<pre class="lg" style="margin:0 0 6px;white-space:pre-wrap;max-height:9em;overflow:auto;font:11px/1.3 ui-monospace,monospace;opacity:.85"></pre>'
      + '<button class="pr">🔗 Connecter</button> <button class="go">Vérifier maintenant</button> <button class="dl">⬇ Derniers paquets</button> <button class="pz">Pause</button></div>';
    for (const b of box.querySelectorAll('button')) b.style.cssText = 'font:11px system-ui;padding:2px 6px;cursor:pointer';
    box.querySelector('.hd').onclick = () => {
      const bd = box.querySelector('.bd'); const open = bd.style.display !== 'none';
      bd.style.display = open ? 'none' : ''; box.querySelector('.tg').textContent = open ? '▸' : '▾';
    };
    box.querySelector('.go').onclick = () => sweep(true);
    box.querySelector('.pr').onclick = () => pair();
    box.querySelector('.dl').onclick = () => downloadKept();
    // Talishar met « visibility: hidden » (et bloque les clics) sur ce qui entoure son appli : on force l'affichage et les clics.
    for (const [k, v] of [['visibility', 'visible'], ['display', 'block'], ['opacity', '1'], ['pointer-events', 'auto']]) box.style.setProperty(k, v, 'important');
    const css = document.createElement('style');   // et sur tout le contenu du widget (sélecteur par id, prioritaire)
    css.textContent = '#fab-replay-grabber-test, #fab-replay-grabber-test * { visibility: visible !important; opacity: 1 !important; pointer-events: auto !important; }';
    document.head.appendChild(css);
    box.querySelector('.pz').onclick = () => { lsSet(LS_PAUSED, !lsGet(LS_PAUSED, false)); render(); };
    // Comme le Log Grabber : le widget va sous <html>, pas dans <body> (Talishar masque et rend
    // non cliquable tout ce qui entoure son appli dans <body>). On l'y remet si la page l'enlève.
    document.documentElement.appendChild(box);
    box.style.setProperty('isolation', 'isolate');
    setInterval(() => { if (box.parentNode !== document.documentElement) document.documentElement.appendChild(box); }, 2000);
    render();
  }

  mount();
  setTimeout(() => sweep(false), 5000);
  setInterval(() => sweep(false), SWEEP_MS);
  setInterval(noteCurrentGame, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sweep(false); });
})();

// ==UserScript==
// @name         Talishar Log Grabber
// @namespace    camille.fab.tools
// @version      2.0.0
// @description  v2.0.0 : DÉCOMMISSIONNÉ — remplacé par le grabber de replays (talishar-replay-grabber.user.js) ; ne capte plus rien, désinstalle-le. Historique : capture le log COMPLET des parties Talishar + snapshots main/arsenal/terrain(permanents·tokens des 2 joueurs)/vie/deck à chaque tour + bloc META (héros, format, équipements, pseudos). v1.8 : lit directement le store Redux de Talishar via les fibres React (données exactes, plus de dépendance aux classes CSS), fallback DOM si indisponible. v1.10 : envoi direct de la partie dans le dépôt GitHub (Phase 3, API en CORS). v1.11 : capture des permanents/tokens en jeu (playerX.Permanents/Effects) pour les deux camps. v1.13 : @match sur tout le site + widget limité aux pages de partie — corrige la non-injection quand on charge Talishar sur la page d'accueil (SPA). v1.16 : détecte les captures dégradées (état de partie non lisible, ex. écran replay/résumé) et bloque l'envoi au compte pour ne pas polluer les stats. v1.18 : capte la main d'OUVERTURE dès la fenêtre pré-action (mulligan, log encore vide) via Redux — corrige la main de départ tronquée quand TU commences (1re carte jouée sinon perdue). v1.19 : ignore les parties regardées en SPECTATEUR (playerID 3) — plus de partie parasite dans l'historique. v1.20 : capte l'IMPRESSION (couleur) de chaque carte en main (« Nom (card_id) » dans HAND SNAPSHOTS/TIMELINE) → la vue Table colore la carte en main et en pitch. v1.21 : sur les LONGUES parties, préserve les 1ers tours quand le chatLog (tampon roulant borné) démarre déjà tronqué — l'adoption du chatLog n'efface plus le préfixe accumulé (stitch par n° de tour) + avertit si le journal reste tronqué en tête. v1.22 : FIELD TIMELINE — capte le terrain (permanents/tokens des 2 camps) à CHAQUE changement (pas seulement par tour) → révèle les jetons/auras éphémères créés puis consommés dans un même tour (ex. Ponder de Turn to Mindfire). v1.23 : un adversaire non nommé (« your opponent », pas de jet de dé) ne bloque plus l'envoi — seul du vrai texte d'UI dégradé (« PRIORITY », « Unknown's Turn ») bloque ; les libellés génériques ne sont plus stockés comme pseudos. v1.25 : recoud le chatLog BRUT (couleurs) à travers le tampon roulant borné — comme le journal texte — au lieu de ne garder que la dernière fenêtre → impression (rouge/jaune/bleu) correcte de TOUTES les cartes, y compris les 1ers tours des longues parties. v1.26 : EQUIP COUNTERS — capte les compteurs d'équipement par tour (Tunic 1/2/3, -1 counters, jetons de vapeur…) depuis card.counters → la vue Table les affiche en badge ; le Diag 🔍 dumpe désormais les objets-cartes d'équipement (6 slots, 2 joueurs) pour confirmer le champ. v1.27 : purge LRU du localStorage — ne garde que les 8 parties les plus récentes (les autres sont déjà sur le compte) et réessaie l'écriture après purge si le quota sature → corrige « exceeded the quota » (le grabber accumulait toutes les parties à vie et saturait le quota partagé avec l'app Talishar). v1.28 : SOUL — capte la zone « soul » par tour (nombre de cartes des 2 camps via playerX.SoulCount, + noms si révélés) pour les héros à soul (Boltyn, Breaker of Dawn…) → la vue Table l'affiche. v1.30 : PLAFOND EN OCTETS du localStorage (~1,5 Mo pour nous) appliqué à chaque chargement de talishar.net, même hors partie — le quota (~5 Mo) est PARTAGÉ avec Talishar : quand on le remplit, c'est LUI qui casse (« exceeded the quota » sur sessionRecoveryDismissed_*) pendant que nos écritures passent encore, donc borner un NOMBRE de parties (v1.27) ne suffisait pas ; on ne garde plus que 2 parties (aucune UI ne lit les autres, elles sont déjà sur le compte), taliMeta_ est écrite EN PREMIER (une partie reste toujours purgeable) et les clés orphelines des écritures interrompues sont balayées. v1.31 : compteurs « -1 » de BLOCAGE sur les équipements (battleworn : Nullrune, équipements Shadow de Levia…) — ils vivent dans `defCounters` de l'objet-carte (CoreLogic.php : `$equipCharacter[$i+4] -= 1`), PAS dans `counters` (charges de Tunic) que le grabber était seul à lire : le bloc EQUIP COUNTERS était donc vide/omis et la vue Table n'affichait aucun badge ; les deux familles sont désormais captées séparément (clés `slot` et `slot.def`). v1.31.3 : pseudos repris du chatLog BRUT (couleur du locuteur : bleu = toi, rouge = adversaire ; « Player N (pseudo) won! ») — corrige « me » = pseudo de l'adversaire quand le jet de dé est hors du log (repli DOM à l'ordre non garanti) ; « Player 1/2 » n'est plus stocké comme pseudo. v1.31.5 : un pseudo Redux/DOM contredit par le chatLog (« moi » ≠ celui du chatLog) est réattribué à l'adversaire au lieu d'être perdu — corrige « opponent: (non capté) » quand l'adversaire n'a ni parlé ni gagné (aucune ligne rouge). v1.31.6 : ignore les stats de fin d'une AUTRE partie (cache Talishar conservé en passant au lobby suivant) — plus d'envoi fantôme de la partie précédente sous le numéro de la nouvelle. v1.31.7 : deux filets contre la partie FANTÔME du lobby — (a) des stats de fin alors que le journal ne contient AUCUN tour bloquent l'envoi (on est sur le lobby : les stats viennent de la partie précédente, restées dans le cache RTK), (b) le garde-fou anti-doublon ne condamne plus la VRAIE partie : un envoi déjà fait est refait dès que le journal gagne un tour (sinon #3037097, envoyée vide depuis le lobby avec les stats de #3036827, n'était plus jamais envoyée une fois jouée). Export texte / téléchargement + localStorage.
// @author       ColinCamille
// @match        *://talishar.net/*
// @match        *://www.talishar.net/*
// @run-at       document-idle
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/ColinCamille/Fab-replay/main/talishar-log-grabber.user.js
// @updateURL    https://raw.githubusercontent.com/ColinCamille/Fab-replay/main/talishar-log-grabber.user.js
// ==/UserScript==

(function () {
  'use strict';

  const VERSION = '2.0.0';
  console.log('%c[TLG] userscript v' + VERSION + ' chargé — Alt+Shift+D = télécharger, Alt+Shift+C = copier, Alt+Shift+S = envoyer au compte, Alt+Shift+X = réduire',
              'color:#c9a227;font-weight:bold');

  const POLL_MS = 500;
  const LS_PREFIX = 'taliLog_';
  const LS_HAND_PREFIX = 'taliHand_';
  const LS_HANDTL_PREFIX = 'taliHandTl_';
  const LS_ARSENAL_PREFIX = 'taliArsenal_';
  const LS_OPPARS_PREFIX = 'taliOppArs_';
  const LS_FIELD_PREFIX = 'taliField_';
  const LS_FIELDTL_PREFIX = 'taliFieldTl_';
  const LS_GRAVE_PREFIX = 'taliGrave_';
  const LS_BANISH_PREFIX = 'taliBanish_';
  const LS_SOUL_PREFIX = 'taliSoul_';
  const LS_LIFE_PREFIX = 'taliLife_';
  const LS_META_PREFIX = 'taliMeta_';
  const LS_TS_PREFIX = 'taliTs_';
  const LS_ENDSTATS_PREFIX = 'taliEnd_';
  const LS_CHAIN_PREFIX = 'taliChain_';
  const LS_HEROFORM_PREFIX = 'taliHeroForm_';
  const LS_EQCTR_PREFIX = 'taliEqCtr_';
  const LS_RAWCHAT_PREFIX = 'taliRawChat_';
  const FORCE_SELECTOR = '';
  // TOUS les préfixes par partie (pour purger une partie en bloc). L'ordre n'a
  // pas d'importance ; LS_META_PREFIX sert de clé « d'index » (une partie stockée
  // = une clé taliMeta_ présente) et porte l'horodatage capturedAt (tri LRU).
  const LS_ALL_PREFIXES = [
    LS_PREFIX, LS_HAND_PREFIX, LS_HANDTL_PREFIX, LS_ARSENAL_PREFIX, LS_OPPARS_PREFIX,
    LS_FIELD_PREFIX, LS_FIELDTL_PREFIX, LS_GRAVE_PREFIX, LS_BANISH_PREFIX, LS_SOUL_PREFIX, LS_LIFE_PREFIX,
    LS_META_PREFIX, LS_TS_PREFIX, LS_ENDSTATS_PREFIX, LS_CHAIN_PREFIX, LS_HEROFORM_PREFIX,
    LS_EQCTR_PREFIX, LS_RAWCHAT_PREFIX
  ];
  // Nb de parties récentes conservées en localStorage. Au-delà, les plus
  // anciennes sont purgées (leur source de vérité est déjà le compte Supabase).
  // Borne l'empreinte localStorage pour ne PAS saturer le quota (~5 Mo) partagé
  // avec l'app Talishar elle-même (sinon : « exceeded the quota » côté Talishar).
  // 2 suffit : AUCUNE UI du grabber ne lit une autre partie que la courante
  // (loadExisting ne lit que gameName) ; on garde une partie de marge pour le
  // rechargement/reconnexion d'une partie en cours.
  const KEEP_RECENT_GAMES = 2;
  // Plafond en OCTETS de toutes nos clés tali* (le compte de parties ne suffit
  // pas : une seule partie longue pèse déjà des centaines de Ko). ~1,5 Mo pour
  // nous → il reste ~3,5 Mo du quota (~5 Mo) à Talishar, qui écrit ses propres
  // clés (sessionRecoveryDismissed_*, …) sur la MÊME origine : quand on remplit
  // tout, c'est LUI qui casse (« exceeded the quota »), pas nous.
  const MAX_LS_BYTES = 1500000;
  // La mesure relit toutes nos valeurs → on ne la refait pas à chaque écriture.
  const BUDGET_THROTTLE_MS = 10000;

  let captured = [];
  let lastVisibleSig = '';
  let gameName = '';
  let spectating = false;       // partie regardée en SPECTATEUR (playerID 3) → aucune capture/envoi
  let boxLogged = false;
  let storeLogged = false;
  let logSource = 'dom';        // 'chatlog' (journal structuré) ou 'dom' (repli)
  let chatLogAdopted = false;   // a-t-on déjà basculé cette partie sur le chatLog ?
  let frozenPlayers = null;     // { name1, name2 } figés pour la partie (anti-transformation Arakni)
  let lastRawChatLog = null;    // dernière FENÊTRE chatLog BRUT (verbatim) vue au dernier tick
  let capturedRaw = [];         // chatLog BRUT ACCUMULÉ à travers le tampon roulant (comme `captured` pour le texte) → couleurs COMPLÈTES, tous tours
  let canaryIssues = [];        // hypothèses Talishar cassées détectées à la capture
  let canaryInfo = [];          // avertissements non bloquants (journal tronqué, localStorage plein)
  let captureIssues = [];       // capture dégradée (ex. écran replay/résumé) → upload bloqué
  let lastBudgetAt = 0;         // dernière mesure de l'empreinte localStorage (throttle)
  let overBudget = false;       // empreinte hors budget malgré la purge → persistance locale dégradée

  let handSnapshots = {};
  // TIMELINE de MA main : un instantané { pos, cards } À CHAQUE CHANGEMENT (dédup —
  // rien si la main n'a pas bougé). pos = nombre de lignes de log déjà capturées
  // (position). Permet à la vue Table d'afficher la main fidèle à chaque étape
  // (pioches, filtre du pouvoir de héros, cartes jouées hors main…).
  let handTimeline = [];
  let arsenalSnapshots = {};
  let oppArsenalSnapshots = {};  // clé tour -> nombre de cartes en arsenal ADVERSE (face cachée : compte seul, jamais le nom)
  let fieldSnapshots = {};  // clé tour -> { me: [noms], opp: [noms] } (permanents/tokens en jeu)
  let fieldTimeline = [];   // [{ pos, me, opp }] à CHAQUE changement du terrain (jetons/auras éphémères)
  let graveSnapshots = {};  // clé tour -> { me, opp } (cimetière, zone publique)
  let banishSnapshots = {}; // clé tour -> { me, opp } (banni, zone publique)
  let soulSnapshots = {};   // clé tour -> { me:{count,cards}, opp:{count,cards} } (zone « soul » : Boltyn… — nombre public, noms si révélés)
  let heroFormSnapshots = {}; // clé tour -> { me, opp } (FORME du héros ce tour-là : Arakni se transforme)
  let equipCounterSnapshots = {}; // clé tour -> { me:{slot:val}, opp:{slot:val} } (compteurs d'équipement : Tunic 1/2/3, -1 counters…)
  let lifeSnapshots = {};   // clé tour -> { me, opp, myDeck, oppDeck }
  let chainLinks = [];      // combats : [{turn, card, power, defense, prevent, target, kw:[]}] — attaque/défense EFFECTIVES (buffs compris), lues dans activeChainLink
  let pendingChain = null;  // lien de combat en cours de construction (figé quand la chaîne se ferme)
  let tsBatches = [];       // [{from, to, t}] : lignes captured[from..to] vues à l'epoch t (s)
  let meta = {};
  let endStats = null;       // { myPlayerID, byPlayer: {1:{...},2:{...}} } — stats officielles Talishar
  let endStatsLogged = false;
  let lastTurnKey = null;
  let openingSnapped = false;
  let openingPreAction = false;  // main d'ouverture captée AVANT la 1re action (mulligan) → fiable, à ne pas réécraser
  let autoPushedFor = null;  // gameName déjà auto-envoyé au dépôt (évite les doublons)
  let autoPushedCount = 0;   // nb de camps de stats déjà auto-envoyés (re-envoi si ↑)
  let autoPushedTurns = 0;   // nb de tours du journal lors du dernier auto-envoi (re-envoi si ↑)

  function now() { return Math.floor(Date.now() / 1000); }

  function currentGameName() {
    const m = location.pathname.match(/\/game\/play\/(\d+)/)
           || location.pathname.match(/(\d{5,})/);
    return m ? m[1] : 'unknown';
  }

  // Depuis v1.13, @match couvre tout le site (pour être injecté dès la page
  // d'accueil, Talishar étant une SPA). On restreint la capture ET le widget
  // aux pages de partie — comportement visible identique aux versions ≤ 1.12,
  // et pas de faux gameId tiré d'un nombre présent dans une autre URL.
  function onGamePage() { return /\/game\//.test(location.pathname); }

  // playerID Talishar : 1 = joueur 1, 2 = joueur 2, 3 = SPECTATEUR. Un spectateur
  // reçoit la partie « comme si tu étais J1 » → sans ce garde on capturerait et
  // enverrait la partie d'AUTRUI comme si c'était la nôtre. null/NaN = store pas
  // encore chargé → on ne conclut PAS (pas de blocage à tort au tout début).
  function isSpectating() {
    const g = getGameState();
    const pid = g && g.gameInfo ? Number(g.gameInfo.playerID) : NaN;
    return Number.isFinite(pid) && pid !== 1 && pid !== 2;
  }

  // ============================================================
  // ACCÈS AU STORE REDUX (v1.8)
  // ------------------------------------------------------------
  // Talishar monte son app avec <Provider store={store}> (react-redux).
  // Depuis un userscript, on retrouve le store en remontant les fibres
  // React (__reactFiber$/__reactContainer$) jusqu'à l'élément Provider,
  // dont les props contiennent le store. Données exactes garanties :
  // state.game.playerOne = TOI, state.game.playerTwo = adversaire,
  // state.game.gameInfo = format, héros, turnNo, etc.
  // ============================================================
  let reduxStore = null;

  function findReduxStore() {
    if (reduxStore) return reduxStore;
    const root = document.getElementById('root') || document.body;
    if (!root) return null;
    const nodes = [root].concat(Array.from(root.querySelectorAll('*')).slice(0, 200));
    for (const node of nodes) {
      const fiberKey = Object.keys(node).find(k =>
        k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$'));
      if (!fiberKey) continue;
      let fiber = node[fiberKey];
      let hops = 0;
      while (fiber && hops < 100) {
        const props = fiber.memoizedProps || fiber.pendingProps;
        const st = props && props.store;
        if (st && typeof st.getState === 'function') {
          reduxStore = st;
          if (!storeLogged) { console.log('[TLG] store Redux connecté ✔'); storeLogged = true; }
          return reduxStore;
        }
        fiber = fiber.return;
        hops++;
      }
    }
    return null;
  }

  function getGameState() {
    try {
      const store = findReduxStore();
      if (!store) return null;
      const s = store.getState();
      return (s && s.game) ? s.game : null;
    } catch (e) { return null; }
  }

  function getRootState() {
    try { const store = findReduxStore(); return store ? store.getState() : null; }
    catch (e) { return null; }
  }

  // Stats de fin de partie : Talishar les récupère via l'API GetPopupAPI
  // (popupType "myStatsPopup") et RTK Query les met en cache dans le store à
  // state.api.queries. On les lit là — pas de requête réseau supplémentaire,
  // pas d'URL backend à deviner. Elles n'existent qu'une fois le Game Summary
  // ouvert en fin de partie (c'est ce qui déclenche l'appel côté Talishar).
  function captureEndGameStats() {
    const s = getRootState();
    if (!s || !s.api || !s.api.queries) return;
    const queries = s.api.queries;
    const myPlayerID = (s.game && s.game.gameInfo && s.game.gameInfo.playerID) || null;
    let found = null;
    for (const key of Object.keys(queries)) {
      const entry = queries[key];
      if (!entry || entry.endpointName !== 'getPopUpContent') continue;
      if (entry.status !== 'fulfilled' || !entry.data) continue;
      const d = entry.data;
      // reconnait le bon popup : présence de stats de partie
      const looksLikeStats = d && (d.turnResults || d.totalDamageDealt != null || d.cardResults);
      if (!looksLikeStats) continue;
      // Stats d'une AUTRE partie : le cache RTK survit à la navigation SPA →
      // sur le lobby de la partie suivante, le Game Summary de la précédente
      // déclenchait un envoi sous le NOUVEAU numéro (vu : #2663354 enregistrée
      // comme la défaite contre Oscilio de #2663278 au lieu d'une victoire).
      if (d.gameId != null && /^\d+$/.test(gameName) && String(d.gameId) !== gameName) continue;
      const args = entry.originalArgs || {};
      const popup = args.popupType || (/myStatsPopup/.test(key) ? 'myStatsPopup' : null);
      if (popup && popup !== 'myStatsPopup') continue;
      // identifie le joueur concerné
      let pid = args.playerID != null ? args.playerID : (d.playerID != null ? d.playerID : null);
      if (pid == null) { const m = key.match(/"playerID":(\d+)/); if (m) pid = Number(m[1]); }
      if (pid == null) pid = myPlayerID || 1;
      if (!found) found = { myPlayerID, byPlayer: {} };
      found.byPlayer[pid] = d;
    }
    if (found && Object.keys(found.byPlayer).length) {
      endStats = found;
      if (!endStatsLogged) {
        console.log('[TLG] stats de fin de partie captées ✔ (joueurs: ' + Object.keys(found.byPlayer).join(', ') + ')');
        endStatsLogged = true;
      }
      // Auto-envoi au dépôt (si activé). Se déclenche à l'apparition des stats
      // (tes stats à l'ouverture du Game Summary), puis se RE-déclenche si les
      // stats de l'adversaire arrivent ensuite (après le swap) → le dépôt reçoit
      // la version complète, sans clic. Le garde est posé AVANT l'appel async
      // pour éviter les doublons entre deux ticks.
      // Envoi AUTO vers le COMPTE (Supabase) dès que le compte est appairé.
      // L'envoi GitHub (héritage) a été retiré : tout passe par le compte privé.
      if (sbConfigured()) {
        const nPlayers = Object.keys(found.byPlayer).length;
        const nTurns = recognizedTurnCount();
        // Re-envoi si : autre partie, un camp de stats de plus, OU le journal a
        // gagné un tour depuis le dernier envoi. Ce dernier cas est VITAL : un
        // envoi déclenché depuis le LOBBY (stats de la partie précédente restées
        // en cache, journal vide) condamnait sinon la VRAIE partie à ne jamais
        // être envoyée — le garde-fou la prenait pour un doublon (#3037097 est
        // restée vide côté compte alors qu'elle a bien été jouée).
        if (autoPushedFor !== gameName || nPlayers > autoPushedCount || nTurns > autoPushedTurns) {
          autoPushedFor = gameName;
          autoPushedCount = nPlayers;
          autoPushedTurns = nTurns;
          console.log('[TLG] auto-envoi compte (' + nPlayers + ' camp(s) de stats, ' + nTurns + ' tour(s))');
          pushGameToSupabase(true);
        }
      }
    }
  }

  // L'API Talishar renvoie certains nombres en string ("20") : on coerce.
  function asNum(v) {
    if (typeof v === 'number' && isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
    return null;
  }

  function cardLabel(card) {
    if (!card) return null;
    if (card.cardName) return card.cardName;
    if (card.cardNumber && card.cardNumber !== 'CardBack') return card.cardNumber;
    return null;
  }
  function cardLabelWithId(card) {
    if (!card) return null;
    const name = cardLabel(card);
    if (!name) return null;
    return (card.cardName && card.cardNumber && card.cardNumber !== 'CardBack')
      ? name + ' (' + card.cardNumber + ')' : name;
  }
  // NB : pas de déduplication par nom ici — chaque entrée du tableau
  // Hand/Arsenal est une carte physique distincte. Avoir deux fois
  // "Static Shock" en main est un cas normal (deux copies de la même
  // carte), et doit ressortir comme deux entrées, pas une seule.
  function cardListNames(cards) {
    if (!Array.isArray(cards)) return [];
    const out = [];
    cards.forEach(c => { const n = cardLabel(c); if (n) out.push(n); });
    return out;
  }

  // ============================================================
  // LOG (inchangé, + timestamps sur les batches fusionnés)
  // ============================================================
  function findLogBox() {
    if (FORCE_SELECTOR) return document.querySelector(FORCE_SELECTOR);
    const all = Array.from(document.querySelectorAll('[class*="chatBox"]'));
    let candidates = all.filter(el => {
      const c = el.className || '';
      return /chatBox/i.test(c) && !/Container/i.test(c) && !/Inner/i.test(c);
    });
    if (!candidates.length) candidates = all;
    candidates.sort((a, b) => b.childElementCount - a.childElementCount);
    return candidates[0] || null;
  }

  // Ligne condensée d'une chaîne repliée : quand une chaîne se résout, Talishar
  // remplace ses lignes détaillées par UN résumé collé « Chain Link N<joueur>
  // played …🎯…took N damage… » (sans séparateur). C'est un RE-RENDU de lignes
  // déjà captées en détaillé → illisible pour le parseur ET source de doublons.
  // On l'ignore à la lecture (les vraies parties n'en contiennent jamais).
  const CONDENSED_CHAIN_RE = /^chain link \d+/i;
  function readVisibleLines(box) {
    return Array.from(box.children)
      .map(c => (c.innerText || '').replace(/\s+/g, ' ').trim())
      .filter(l => l && !CONDENSED_CHAIN_RE.test(l));
  }

  // ── Lecture DIRECTE du journal structuré (state.game.chatLog) ──────────────
  // Talishar tient le journal dans un tableau d'état : chaque entrée y figure
  // UNE seule fois. Le panneau DOM, lui, se re-rend en entier à chaque action
  // (source de la duplication géante des logs). On lit donc ce tableau EN
  // PRIORITÉ. Deux traductions suffisent pour retomber pile sur le format que
  // le parseur attend déjà (celui du rendu DOM de Talishar) :
  //   · « Player N »            → nom du héros (substitution que fait Talishar) ;
  //   · « [[TURN_START:n:p]] »  → « <héros>'s turn n has begun. ».
  // Le n° de tour de Talishar est repris tel quel (l'ouverture n'a pas de
  // marqueur → le parseur la place en « Ouverture », comme pour un log normal).
  const TURN_START_RE = /\[\[TURN_START:(\d+):(\d+)\]\]/;
  function stripHtmlText(x) {
    return String(x == null ? '' : x).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  }
  // Fenêtre chatLog BRUT sans les entrées VIDES (texte nul). Le tampon roulant de
  // Talishar démarre, une fois plein, par une entrée « » : jamais vue dans
  // l'accumulé, elle cassait le chevauchement queue/tête de mergeLines → TOUTE
  // la fenêtre (~500 entrées) ré-empilée à chaque action (partie 2562557 :
  // journal brut recopié 28×). chatLogToLines les ignore déjà pour le texte →
  // brut et texte restent alignés. PURE (testée dans tests/run.js).
  function rawChatWindow(arr) {
    return Array.isArray(arr) ? arr.filter(x => stripHtmlText(x)) : [];
  }
  function heroCardOf(pl) {
    if (!pl) return null;
    const h = pl.Hero;
    return Array.isArray(h) ? h[0] : h;
  }
  // Forme COURANTE du héros de chaque camp (lue en live). Certains héros (Arakni)
  // changent de forme en cours de partie → on la relève tour par tour.
  function extractHeroForms() {
    const g = getGameState(); if (!g) return null;
    const me = cardLabel(heroCardOf(g.playerOne));
    const opp = cardLabel(heroCardOf(g.playerTwo));
    if (!me && !opp) return null;
    return { me: me || null, opp: opp || null };
  }
  // PURE (testable en Node) : chatLog brut + noms de héros par n° de joueur de
  // partie (1/2) → lignes texte au format attendu par le parseur.
  function chatLogToLines(rawChatLog, name1, name2) {
    if (!Array.isArray(rawChatLog)) return [];
    const out = [];
    for (const raw of rawChatLog) {
      const txt = stripHtmlText(raw);
      if (!txt) continue;
      const tm = txt.match(TURN_START_RE);
      if (tm) {
        const nm = tm[2] === '1' ? name1 : (tm[2] === '2' ? name2 : null);
        // Sans nom résolu on garde une forme que matchTurnHeader reconnaît quand
        // même (séparateur « Turn n<joueur> ») plutôt que de perdre le tour.
        out.push(nm ? (nm + "'s turn " + tm[1] + ' has begun.') : ('Turn ' + tm[1] + 'Player ' + tm[2]));
        continue;
      }
      let line = txt;
      if (name1) line = line.split('Player 1').join(name1);
      if (name2) line = line.split('Player 2').join(name2);
      out.push(line);
    }
    return out;
  }
  // Lit le journal structuré du store et le traduit ; null si indisponible.
  // Le mapping « Player N » → héros passe par gameInfo.playerID : playerOne du
  // store est le joueur LOCAL (celui dont on voit la perspective), pas forcément
  // « Player 1 » côté partie.
  function readChatLogLines() {
    const g = getGameState();
    if (!g || !Array.isArray(g.chatLog) || !g.chatLog.length) return null;
    const gi = g.gameInfo || {};
    const myNum = Number(gi.playerID) === 2 ? 2 : 1;
    const myHero = cardLabel(heroCardOf(g.playerOne));
    const oppHero = cardLabel(heroCardOf(g.playerTwo));
    // MIROIR (mêmes héros) : « Player 1 » et « Player 2 » deviendraient tous deux
    // « Aurora » → le parseur ne peut plus distinguer les camps (tours, vie et
    // même le VAINQUEUR se mélangent). On désambiguïse avec les PSEUDOS (distincts)
    // ; à défaut on suffixe le n° de joueur (« Aurora J1 » / « Aurora J2 »), en
    // gardant des caractères que le parseur reconnaît (pas de parenthèses).
    let meLabel = myHero, oppLabel = oppHero;
    const same = (a, b) => a && b && a.trim().toLowerCase() === b.trim().toLowerCase();
    if (same(myHero, oppHero)) {
      const myUser = g.playerOne && g.playerOne.Name, oppUser = g.playerTwo && g.playerTwo.Name;
      if (myUser && oppUser && !same(myUser, oppUser)) { meLabel = myUser; oppLabel = oppUser; }
      else { meLabel = myHero + ' J' + myNum; oppLabel = oppHero + ' J' + (myNum === 1 ? 2 : 1); }
    }
    let name1 = myNum === 1 ? meLabel : oppLabel;
    let name2 = myNum === 2 ? meLabel : oppLabel;
    // ANTI-TRANSFORMATION : certains héros (Arakni) CHANGENT de forme en cours de
    // partie → heroCardOf() renvoie un nom différent au fil des ticks. Comme on
    // re-traduit TOUT le chatLog à chaque tick, ce changement modifierait des
    // lignes déjà émises → mergeLines les croit « disjointes » et DUPLIQUE tout le
    // log (partie gonflée, tours multipliés, plusieurs « won! »). On fige donc les
    // libellés à leur 1ʳᵉ valeur valide pour la partie (remis à null au changement
    // de partie dans tick()). La forme de DÉPART sert d'identité — cohérent avec
    // le méta (my_hero) qui, lui aussi, retient le premier héros vu.
    if (!frozenPlayers && name1 && name2) frozenPlayers = { name1: name1, name2: name2 };
    if (frozenPlayers) { name1 = frozenPlayers.name1; name2 = frozenPlayers.name2; }
    lastRawChatLog = g.chatLog;                 // source PURE conservée (verbatim)
    runCanary(g, name1, name2);                 // Talishar a-t-il changé de format ?
    // Sans les DEUX noms de héros, la substitution « Player N » serait bancale →
    // on préfère retomber sur le DOM qu'émettre un log à moitié mappé.
    if (!name1 || !name2) return null;
    return chatLogToLines(g.chatLog, name1, name2);
  }

  // Canari : vérifie à la CAPTURE que les hypothèses sur l'état Talishar tiennent
  // toujours. But : être prévenu le JOUR où Talishar change quelque chose (message
  // dans le widget), avec le chatLog brut conservé pour déboguer — au lieu de le
  // découvrir des semaines plus tard sur une stat bizarre.
  function runCanary(g, name1, name2) {
    const issues = [];
    const gi = g.gameInfo || {};
    // Deux familles : `format` = Talishar a VRAIMENT changé (à remonter) ;
    // `info` = simple avertissement sur CETTE partie (ni la capture ni l'envoi ne
    // sont affectés). Avant, tout s'affichait « format Talishar inattendu » →
    // alarmes pour rien (journal tronqué, localStorage plein).
    const info = [];
    if (gi.playerID == null) issues.push('gameInfo.playerID absent');
    // Marqueur de tour : PLUSIEURS fins de tour SANS aucun [[TURN_START]] ⇒ le
    // format du marqueur a changé. On exige >= 2 fins (une seule = simple bord de
    // tour transitoire au moment de la capture, PAS une anomalie) → évite le faux
    // positif en début de partie / menu de sélection d'équipement. Le nom de héros
    // manquant n'est PAS signalé ici : c'est transitoire (adversaire pas encore
    // chargé), et readChatLogLines retombe déjà sur le DOM dans ce cas.
    const strip = x => String(x == null ? '' : x).replace(/<[^>]+>/g, '');
    let ends = 0, starts = 0;
    for (const e of g.chatLog) { const t = strip(e); if (/Attempting to end turn/.test(t)) ends++; if (TURN_START_RE.test(t)) starts++; }
    if (ends >= 2 && starts === 0) issues.push('marqueur de début de tour [[TURN_START]] introuvable (format changé ?)');
    // Journal tronqué en tête : notre journal ACCUMULÉ démarre au-delà du tour 1
    // (partie ouverte en cours de route, 1ers tours déjà hors du tampon roulant
    // Talishar → irrécupérables). Simple AVERTISSEMENT (ne bloque PAS l'envoi : les
    // instantanés couvrent la partie et le parseur reconstruit ces tours).
    if (Array.isArray(captured) && captured.length) {
      let ft = null;
      for (const l of captured) { const m = String(l).match(/'s turn (\d+) has begun\.$/) || String(l).match(/^turn (\d+)\s*\S/i); if (m) { ft = +m[1]; break; } }
      if (ft != null && ft > 1) info.push('journal tronqué en tête (démarre au tour ' + ft + ' — 1ers tours hors tampon Talishar)');
    }
    // Empreinte localStorage hors budget alors que toutes les AUTRES parties ont
    // déjà été purgées (cf. enforceBudget) : cette seule partie dépasse notre part
    // du quota → la persistance locale est dégradée (et Talishar risque à son tour
    // « exceeded the quota »). La capture en mémoire, l'export ⬇ et l'envoi au
    // compte, eux, ne sont PAS affectés.
    if (overBudget) info.push('localStorage saturé par cette seule partie (persistance locale dégradée)');
    canaryIssues = issues;
    canaryInfo = info;
    if (issues.length && !runCanary._warned) {
      runCanary._warned = true;
      console.warn('[TLG] ⚠ hypothèses Talishar cassées :', issues.join(' · '));
    }
  }

  // Qualité de la capture ACCUMULÉE (`captured`) : détecte les cas où l'état de
  // partie n'a pas pu être lu proprement (typiquement l'écran replay/résumé
  // Talishar, où gameInfo.playerID/les héros ne se résolvent pas → repli DOM sur
  // du texte générique « you »/« your opponent » et des marqueurs de tour non
  // traduits). Repris du même principe que `record.health` côté parseur (test
  // A/B, tests/run.js) : mêmes signaux, calibrés pour un taux de faux positifs
  // quasi nul → seuil PRUDENT, on ne bloque que les cas francs (dans le doute,
  // on laisse passer ; le parseur reste le 2e filet). Un envoi bloqué n'empêche
  // PAS le téléchargement manuel du .txt (⬇ Log brut) : la partie reste
  // récupérable pour déboguer, seul l'upload au compte est coupé.
  // Libellés GÉNÉRIQUES que Talishar affiche quand le vrai pseudo n'est pas
  // exposé (adversaire anonyme, aucune ligne de jet de dé nommant les joueurs).
  // Ce ne sont PAS des pseudos : on ne les stocke jamais (cf. maybeFillMeta) et
  // ils ne doivent JAMAIS bloquer l'envoi — la capture peut être parfaitement
  // complète par ailleurs (cas réel : partie 1946448, « opponent: your opponent »).
  function isPlaceholderName(name) {
    return /^(you|your opponent|opponent|player [12])$/i.test(String(name || '').trim());
  }
  // Texte d'UI Talishar scrapé PAR ERREUR comme pseudo, signe d'une capture
  // vraiment DÉGRADÉE (écran replay/résumé où l'état de partie n'est plus
  // lisible : « Unknown's Turn », « PRIORITY »…) → là, on bloque l'envoi.
  function isUiGarbageName(name) {
    return /^(unknown'?s turn|priority)$/i.test(String(name || '').trim());
  }

  // Lignes de DÉBUT DE TOUR reconnues dans l'accumulé (voir captureQuality).
  // Sert aussi de jauge d'avancement de la partie pour l'auto-envoi.
  function recognizedTurnCount() {
    return captured.filter(l => /'s turn \d+ has begun\.$|^turn \d+\s*\S|\[\[TURN_START/i.test(l)).length;
  }

  function captureQuality() {
    const issues = [];
    const actionLines = captured.filter(l => /\b(?:played|activated|pitched|blocked with)\b|took \d+ damage/.test(l)).length;
    // Tours RECONNUS : format canonique « X's turn N has begun. » OU séparateur
    // DOM « TURN N <joueur> ». INSENSIBLE À LA CASSE + espace optionnel : l'UI
    // Talishar rend parfois le séparateur EN MAJUSCULES avec un espace (« TURN 1
    // your opponent », via text-transform CSS → innerText). Une capture DOM
    // complète n'a JAMAIS de « has begun » ; ses séparateurs « TURN N … »
    // suffisent à la valider. On ne bloque donc plus une telle partie (avant :
    // turnHeaders===0 → envoi bloqué à tort, cf. game 1977204).
    const recognizedTurns = recognizedTurnCount();
    if (actionLines >= 25 && recognizedTurns === 0)
      issues.push('Aucun tour détecté malgré ' + actionLines + ' actions.');
    // Des stats de fin de partie alors que le journal ne contient AUCUN tour ni
    // action : on est sur le LOBBY (le jet de dé seul) et ces stats sont celles
    // d'une AUTRE partie, laissées dans le cache RTK de Talishar. Envoi bloqué —
    // la vraie partie sera envoyée quand elle sera jouée (vu : #3037097
    // enregistrée vide avec les stats de #3036827). Filet indépendant du n° de
    // partie, qui manque dans certains payloads.
    if (endStats && recognizedTurns === 0 && actionLines === 0)
      issues.push('Stats de fin de partie alors que le journal est vide (aucun tour) — elles viennent d’une autre partie, pas de celle-ci.');
    // On ne bloque que sur du VRAI texte d'UI dégradé (isUiGarbageName), pas sur
    // les libellés génériques « you »/« your opponent » : un pseudo adverse
    // inconnu est légitime et ne doit pas empêcher l'envoi.
    const myN = String(meta.myName || '').trim(), oppN = String(meta.oppName || '').trim();
    if (isUiGarbageName(myN)) issues.push('Pseudo « ' + myN + ' » suspect (texte d’UI, pas un joueur).');
    if (isUiGarbageName(oppN)) issues.push('Pseudo « ' + oppN + ' » suspect (texte d’UI, pas un joueur).');
    return issues;
  }

  function recordTsBatch(fromIdx, toIdx) {
    if (toIdx < fromIdx) return;
    const t = now();
    const last = tsBatches[tsBatches.length - 1];
    if (last && last.t === t && last.to === fromIdx - 1) { last.to = toIdx; return; }
    tsBatches.push({ from: fromIdx, to: toIdx, t });
  }

  // Fusion PURE (testable en Node) d'un instantané `visible` du panneau de log
  // dans l'accumulé `captured`. Renvoie { lines, from } où `from` est l'indice
  // de départ du NOUVEAU contenu (pour l'horodatage), ou -1 si rien ajouté.
  //
  // Le panneau peut être rendu de deux façons selon Talishar :
  //   · FENÊTRE glissante : `visible` = dernières lignes → sa TÊTE recouvre la
  //     QUEUE de `captured` (cas historique) ;
  //   · JOURNAL COMPLET re-rendu à chaque action (parfois avec chaînes repliées)
  //     → `visible` recommence au MÊME début que `captured`.
  // L'ancien code ne gérait que le 1er cas : sur le 2e, faute de chevauchement
  // queue/tête, il RÉ-EMPILAIT tout le journal à chaque poll → logs géants
  // dupliqués (parties illisibles). On détecte donc le re-rendu complet et on
  // adopte le rendu le plus complet au lieu de le concaténer.
  // `keyFn` (optionnel) : ce sur quoi on COMPARE deux entrées (par défaut
  // l'entrée elle-même). Indispensable pour le chatLog BRUT (HTML) : Talishar
  // REGÉNÈRE le HTML du journal à chaque poll, et l'URL d'image d'un héros change
  // quand il se transforme (Arakni…) → des entrées déjà vues n'étaient plus
  // égales, aucun chevauchement n'était trouvé et TOUT le journal était ré-empilé
  // (logs de 15 Mo, journal répété 68 fois, app interminable à charger). On
  // compare donc le brut sur son TEXTE (stripHtmlText), stable comme l'est déjà
  // le journal texte.
  function mergeLines(captured, visible, keyFn) {
    if (!visible.length) return { lines: captured, from: -1 };
    if (!captured.length) return { lines: visible.slice(), from: 0 };
    const key = typeof keyFn === 'function' ? keyFn : (x => x);
    const ck = captured.map(key), vk = visible.map(key);
    // Cas 1 — fenêtre glissante : queue(captured) == tête(visible).
    const maxK = Math.min(ck.length, vk.length);
    for (let k = maxK; k > 0; k--) {
      let ok = true;
      for (let i = 0; i < k; i++) {
        if (ck[ck.length - k + i] !== vk[i]) { ok = false; break; }
      }
      if (ok) {
        const added = visible.slice(k);
        return added.length ? { lines: captured.concat(added), from: captured.length } : { lines: captured, from: -1 };
      }
    }
    // Cas 2 — re-rendu complet (même 1re ligne) : on ADOPTE le plus complet,
    // jamais on ne ré-empile (sinon duplication de tout l'historique).
    if (vk[0] === ck[0]) {
      return visible.length > captured.length ? { lines: visible.slice(), from: captured.length } : { lines: captured, from: -1 };
    }
    // Cas 2 bis — la fenêtre est DÉJÀ CONTENUE (en retard d'un cran, ou
    // simplement plus courte) : rien de neuf, surtout ne pas ré-empiler.
    if (containsBlock(ck, vk)) return { lines: captured, from: -1 };
    // Cas 3 — contenu réellement disjoint (ex. début décalé par un repli en
    // tête) : on ajoute.
    return { lines: captured.concat(visible), from: captured.length };
  }

  // `hay` contient-il le bloc CONTIGU `needle` ? (comparaison de clés déjà
  // calculées). Utilisé comme garde anti-duplication dans mergeLines.
  function containsBlock(hay, needle) {
    if (!needle.length || needle.length > hay.length) return false;
    for (let p = hay.length - needle.length; p >= 0; p--) {
      let ok = true;
      for (let i = 0; i < needle.length; i++) { if (hay[p + i] !== needle[i]) { ok = false; break; } }
      if (ok) return true;
    }
    return false;
  }

  function merge(visible) {
    const r = mergeLines(captured, visible);
    captured = r.lines;
    if (r.from >= 0 && r.from <= captured.length - 1) recordTsBatch(r.from, captured.length - 1);
  }

  // Adoption du journal structuré (chatLog) quand un préfixe a DÉJÀ été accumulé
  // (capture DOM antérieure, ou état restauré après un rechargement de page).
  // Le `chatLog` de Talishar est un tampon BORNÉ : sur une longue partie il démarre
  // déjà TRONQUÉ (ex. « turn 5 » — les 1ers tours ont défilé). Avant, on JETAIT tout
  // l'accumulé dès que son 1er élément différait de la fenêtre chatLog → perte
  // définitive des premiers tours (partie « qui commence au tour 5 »). Ici on
  // PRÉSERVE le préfixe des tours que le chatLog ne contient plus, puis on bascule
  // sur le chatLog pour la suite : aucun chevauchement de n° de tour → aucune
  // duplication. Fonction PURE (testée dans tests/run.js).
  function stitchAdopt(captured, visible) {
    if (!captured || !captured.length) return (visible || []).slice();
    if (!visible || !visible.length) return captured.slice();
    // N° de tour d'une ligne, tous formats connus (chatLog « X's turn N has begun »,
    // séparateur DOM « Turn N<joueur> », marqueur brut « [[TURN_START:N:j]] »).
    const turnNoOf = line => {
      const s = String(line);
      let m = s.match(/'s turn (\d+) has begun/); if (m) return +m[1];
      m = s.match(/^turn (\d+)\s*\S/i); if (m) return +m[1];
      m = s.match(/\[\[TURN_START:(\d+):\d+\]\]/); if (m) return +m[1];
      return null;
    };
    // 1er n° de tour repérable dans la fenêtre chatLog.
    let firstVis = null;
    for (const l of visible) { const n = turnNoOf(l); if (n != null) { firstVis = n; break; } }
    if (firstVis == null) return visible.slice();          // pas de tour repérable → adopter
    // 1re ligne de l'accumulé entamant le tour `firstVis` (ou un tour ultérieur).
    // Par défaut, si AUCUN tour de l'accumulé n'atteint firstVis, tout l'accumulé
    // précède la fenêtre → on le conserve intégralement (cut = fin).
    let cut = captured.length;
    for (let i = 0; i < captured.length; i++) { const n = turnNoOf(captured[i]); if (n != null && n >= firstVis) { cut = i; break; } }
    if (cut <= 0) return visible.slice();                  // l'accumulé démarre déjà à firstVis → adopter la fenêtre
    return captured.slice(0, cut).concat(visible);         // préfixe conservé + fenêtre chatLog
  }

  // ============================================================
  // PERSISTANCE
  // ============================================================
  // Noms de toutes les parties stockées (une clé taliMeta_<nom> = une partie).
  function storedGameNames() {
    const names = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf(LS_META_PREFIX) === 0) names.push(k.slice(LS_META_PREFIX.length));
      }
    } catch (e) {}
    return names;
  }
  // Supprime TOUTES les clés d'une partie (log + snapshots + méta).
  function removeGame(gn) {
    if (!gn) return;
    for (const p of LS_ALL_PREFIXES) { try { localStorage.removeItem(p + gn); } catch (e) {} }
  }
  // Horodatage de capture d'une partie stockée (tri LRU). 0 si illisible.
  function capturedAtOf(gn) {
    try { const m = JSON.parse(localStorage.getItem(LS_META_PREFIX + gn) || '{}'); return Date.parse(m.capturedAt) || 0; }
    catch (e) { return 0; }
  }
  // Purge les parties les plus anciennes au-delà de KEEP_RECENT_GAMES, en
  // conservant toujours la partie courante. Tri LRU par meta.capturedAt (ISO).
  // Renvoie le nb de parties purgées.
  function purgeOldGames(keep) {
    const names = storedGameNames().filter(n => n && n !== gameName);
    if (names.length <= 0) return 0;
    names.sort((a, b) => capturedAtOf(b) - capturedAtOf(a));   // plus récentes d'abord
    // On garde `keep` parties en plus de la courante ; le reste part.
    const doomed = names.slice(Math.max(0, keep));
    doomed.forEach(removeGame);
    return doomed.length;
  }

  // ---- Plafond en OCTETS (le nb de parties ne suffit pas) --------------------
  // Le quota localStorage (~5 Mo) est PARTAGÉ avec l'app Talishar : si on le
  // remplit, c'est Talishar qui n'arrive plus à écrire ses propres clés (erreur
  // « exceeded the quota » sur sessionRecoveryDismissed_*), pendant que nos
  // écritures à nous passent encore (clés déjà existantes) — donc sans plafond
  // explicite on ne s'en aperçoit jamais. On se borne à MAX_LS_BYTES.

  // Poids d'une clé (UTF-16 : 2 octets/caractère, comme le comptent les navigateurs).
  function lsBytesOf(key) {
    try { const v = localStorage.getItem(key); return v == null ? 0 : (key.length + v.length) * 2; }
    catch (e) { return 0; }
  }
  // Poids total de TOUTES nos clés tali* (une seule passe sur le localStorage).
  function grabberBytes() {
    let n = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && LS_ALL_PREFIXES.some(p => k.indexOf(p) === 0)) n += lsBytesOf(k);
      }
    } catch (e) {}
    return n;
  }
  // Poids d'une partie (toutes ses clés).
  function gameBytes(gn) {
    if (!gn) return 0;
    let n = 0;
    for (const p of LS_ALL_PREFIXES) n += lsBytesOf(p + gn);
    return n;
  }
  // Purge les parties les plus ANCIENNES jusqu'à repasser sous MAX_LS_BYTES.
  // Épargne toujours (a) la partie courante et (b) la plus récemment capturée →
  // on s'arrête sur elle même si elle dépasse à elle seule le budget (cas signalé
  // par `overBudget` : persistance locale dégradée, capture/export intacts).
  // `throttled` : ne mesure qu'une fois par BUDGET_THROTTLE_MS (la mesure relit
  // toutes nos valeurs) — appel non throttlé pour le démarrage / un quota saturé.
  function enforceBudget(throttled) {
    const now = Date.now();
    if (throttled && now - lastBudgetAt < BUDGET_THROTTLE_MS) return 0;
    lastBudgetAt = now;
    let bytes = grabberBytes();
    if (bytes <= MAX_LS_BYTES) { overBudget = false; return 0; }
    const all = storedGameNames();
    all.sort((a, b) => capturedAtOf(b) - capturedAtOf(a));     // plus récentes d'abord
    const spared = [gameName, all[0]].filter(Boolean);
    const doomed = all.filter(n => spared.indexOf(n) < 0).reverse();   // plus anciennes d'abord
    let purged = 0;
    for (const gn of doomed) {
      bytes -= gameBytes(gn);
      removeGame(gn); purged++;
      if (bytes <= MAX_LS_BYTES) break;
    }
    overBudget = bytes > MAX_LS_BYTES;
    if (purged) console.log('[TLG] budget localStorage : ' + purged + ' partie(s) purgée(s) (~' + Math.round(bytes / 1024) + ' Ko restants) — déjà sauvegardées sur le compte');
    if (overBudget) console.warn('[TLG] ⚠ la partie courante pèse à elle seule ~' + Math.round(bytes / 1024) + ' Ko : persistance locale dégradée (capture et envoi au compte non affectés)');
    return purged;
  }
  // Clés d'une partie SANS sa clé taliMeta_ (= invisible à storedGameNames, donc
  // jamais purgeable). Venait des écritures interrompues par un quota saturé
  // avant v1.30, quand taliMeta_ n'était pas écrite en premier. Renvoie le nb de
  // clés supprimées.
  function sweepOrphanKeys() {
    const keys = [];
    try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k) keys.push(k); } }
    catch (e) { return 0; }
    const known = {};
    for (const gn of storedGameNames()) known[gn] = true;
    let n = 0;
    for (const k of keys) {
      const p = LS_ALL_PREFIXES.find(pref => k.indexOf(pref) === 0);
      if (!p || p === LS_META_PREFIX) continue;
      if (known[k.slice(p.length)]) continue;
      try { localStorage.removeItem(k); n++; } catch (e) {}
    }
    if (n) console.log('[TLG] ' + n + ' clé(s) orpheline(s) supprimée(s) du localStorage');
    return n;
  }

  function save() {
    // 1re tentative ; si elle passe, on vérifie tout de même (throttlé) qu'on
    // reste sous notre part du quota — sans ça on ne verrait jamais qu'on affame
    // Talishar, puisque NOS écritures continuent de réussir.
    if (writeAll()) { enforceBudget(true); return; }
    // Quota saturé : purge des vieilles parties (source de vérité = le compte)
    // et nouvelle tentative.
    purgeOldGames(KEEP_RECENT_GAMES);
    enforceBudget(false);
    if (writeAll()) return;
    // Toujours saturé : purge agressive (ne garder que la partie courante) et
    // dernier essai. En cas d'échec, on abandonne silencieusement (jamais de
    // crash de la page Talishar).
    purgeOldGames(0);
    writeAll();
  }
  function writeAll() {
    try {
      // taliMeta_ EN PREMIER : c'est la clé d'index (storedGameNames) et le tri
      // LRU. Si le quota interrompt l'écriture après elle, la partie reste
      // listée donc purgeable ; écrite en dernier, ses autres clés devenaient
      // des orphelines invisibles à la purge (fuite définitive).
      localStorage.setItem(LS_META_PREFIX + gameName, JSON.stringify(meta));
      localStorage.setItem(LS_PREFIX + gameName, JSON.stringify(captured));
      localStorage.setItem(LS_HAND_PREFIX + gameName, JSON.stringify(handSnapshots));
      localStorage.setItem(LS_HANDTL_PREFIX + gameName, JSON.stringify(handTimeline));
      localStorage.setItem(LS_ARSENAL_PREFIX + gameName, JSON.stringify(arsenalSnapshots));
      localStorage.setItem(LS_OPPARS_PREFIX + gameName, JSON.stringify(oppArsenalSnapshots));
      localStorage.setItem(LS_FIELD_PREFIX + gameName, JSON.stringify(fieldSnapshots));
      localStorage.setItem(LS_FIELDTL_PREFIX + gameName, JSON.stringify(fieldTimeline));
      localStorage.setItem(LS_GRAVE_PREFIX + gameName, JSON.stringify(graveSnapshots));
      localStorage.setItem(LS_BANISH_PREFIX + gameName, JSON.stringify(banishSnapshots));
      localStorage.setItem(LS_SOUL_PREFIX + gameName, JSON.stringify(soulSnapshots));
      localStorage.setItem(LS_HEROFORM_PREFIX + gameName, JSON.stringify(heroFormSnapshots));
      localStorage.setItem(LS_EQCTR_PREFIX + gameName, JSON.stringify(equipCounterSnapshots));
      localStorage.setItem(LS_LIFE_PREFIX + gameName, JSON.stringify(lifeSnapshots));
      localStorage.setItem(LS_TS_PREFIX + gameName, JSON.stringify(tsBatches));
      localStorage.setItem(LS_CHAIN_PREFIX + gameName, JSON.stringify(chainLinks));
      localStorage.setItem(LS_RAWCHAT_PREFIX + gameName, JSON.stringify(capturedRaw));
      if (endStats) localStorage.setItem(LS_ENDSTATS_PREFIX + gameName, JSON.stringify(endStats));
      return true;
    } catch (e) { return false; }
  }
  function loadExisting() {
    const read = (key, fallback) => {
      try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) || fallback) : fallback; }
      catch (e) { return fallback; }
    };
    captured = read(LS_PREFIX + gameName, []);
    handSnapshots = read(LS_HAND_PREFIX + gameName, {});
    handTimeline = read(LS_HANDTL_PREFIX + gameName, []);
    arsenalSnapshots = read(LS_ARSENAL_PREFIX + gameName, {});
    oppArsenalSnapshots = read(LS_OPPARS_PREFIX + gameName, {});
    fieldSnapshots = read(LS_FIELD_PREFIX + gameName, {});
    fieldTimeline = read(LS_FIELDTL_PREFIX + gameName, []);
    graveSnapshots = read(LS_GRAVE_PREFIX + gameName, {});
    banishSnapshots = read(LS_BANISH_PREFIX + gameName, {});
    soulSnapshots = read(LS_SOUL_PREFIX + gameName, {});
    heroFormSnapshots = read(LS_HEROFORM_PREFIX + gameName, {});
    equipCounterSnapshots = read(LS_EQCTR_PREFIX + gameName, {});
    lifeSnapshots = read(LS_LIFE_PREFIX + gameName, {});
    meta = read(LS_META_PREFIX + gameName, {});
    tsBatches = read(LS_TS_PREFIX + gameName, []);
    chainLinks = read(LS_CHAIN_PREFIX + gameName, []); pendingChain = null;
    endStats = read(LS_ENDSTATS_PREFIX + gameName, null);
    capturedRaw = read(LS_RAWCHAT_PREFIX + gameName, []);
  }

  // ============================================================
  // EXTRACTION — Redux d'abord, DOM en secours (héritage v1.7)
  // ============================================================
  function slugToName(filename) {
    let s = filename.replace(/\.(webp|png|jpe?g)(\?.*)?$/i, '');
    s = s.replace(/_(red|yellow|blue)$/i, '');
    return s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }
  // Même remarque que cardListNames : pas de dédoublonnage par nom, chaque
  // <img> correspond à une carte physique distincte dans la zone.
  function extractZoneCardsDOM(selector) {
    const imgs = Array.from(document.querySelectorAll(selector));
    const names = [];
    imgs.forEach(im => {
      const src = im.getAttribute('src') || '';
      const file = src.split('/').pop().split('?')[0];
      if (!file || /cardback/i.test(file)) return;
      names.push(slugToName(file));
    });
    return names;
  }
  // Comme extractZoneCardsDOM mais renvoie « Nom (card_id) » : le card_id (slug du
  // fichier, ex. « meteoric_impact_blue ») porte l'impression → coloration en main.
  function extractZoneCardsWithIdDOM(selector) {
    const imgs = Array.from(document.querySelectorAll(selector));
    const out = [];
    imgs.forEach(im => {
      const src = im.getAttribute('src') || '';
      const file = src.split('/').pop().split('?')[0];
      if (!file || /cardback/i.test(file)) return;
      const id = file.replace(/\.(webp|png|jpe?g)(\?.*)?$/i, '');
      out.push(slugToName(file) + ' (' + id + ')');
    });
    return out;
  }

  function extractMyHandCards() {
    const g = getGameState();
    if (g && g.playerOne && Array.isArray(g.playerOne.Hand)) {
      // « Nom (card_id) » par carte : le card_id porte l'IMPRESSION (…_red/_yellow/
      // _blue) → la vue Table colore la carte EN MAIN (ex. Meteoric Impact bleu vs
      // rouge). Rétro-compatible : le parseur retire « (card_id) » et retombe sur le
      // nom quand l'id est absent (vieux logs / repli DOM).
      const labels = [];
      g.playerOne.Hand.forEach(c => { const n = cardLabelWithId(c); if (n) labels.push(n); });
      if (labels.length) return labels;
    }
    // Fallback DOM (cascade v1.7) : filename → « Nom (card_id) » (l'impression est
    // dans le nom de fichier, ex. meteoric_impact_blue.webp).
    for (const sel of [
      '[class*="playerHand_" i] img, [class*="handRow" i] img',
      '[class*="handZone_" i][class*="isPlayer" i] img',
      '[class*="pOneHands_" i] img'
    ]) {
      const cards = extractZoneCardsWithIdDOM(sel);
      if (cards.length) return cards;
    }
    return [];
  }

  function extractMyArsenal() {
    const g = getGameState();
    if (g && g.playerOne && Array.isArray(g.playerOne.Arsenal)) {
      return cardListNames(g.playerOne.Arsenal);
    }
    return extractZoneCardsDOM('[class*="pOneArsenal_" i] img');
  }

  // Arsenal ADVERSE : la carte y est FACE CACHÉE → Talishar ne révèle jamais son
  // nom. On ne capte donc QUE le NOMBRE de cartes (0 ou 1), information publique,
  // pour afficher un dos de carte sur le plateau. Redux prioritaire, repli DOM.
  function extractOppArsenalCount() {
    const g = getGameState();
    if (g && g.playerTwo && Array.isArray(g.playerTwo.Arsenal)) return g.playerTwo.Arsenal.length;
    return document.querySelectorAll('[class*="pTwoArsenal_" i] img').length;
  }

  // Permanents / tokens en jeu (arène). Zone PUBLIQUE → on lit les DEUX joueurs.
  // Talishar range alliés / items / auras / tokens (ex. Embodiment of Lightning)
  // dans playerX.Permanents (parfois Effects). On renvoie les noms par camp.
  function permanentsOf(player) {
    const out = [];
    if (!player) return out;
    ['Permanents', 'Effects'].forEach(zone => {
      if (Array.isArray(player[zone])) player[zone].forEach(c => { const n = cardLabel(c); if (n) out.push(n); });
    });
    return out;
  }
  function extractField() {
    const g = getGameState();
    if (!g) return null;
    return { me: permanentsOf(g.playerOne), opp: permanentsOf(g.playerTwo) };
  }

  // Cimetière / banni : zones PUBLIQUES → lisibles pour les deux joueurs.
  function zoneNamesOf(player, zone) {
    return (player && Array.isArray(player[zone])) ? cardListNames(player[zone]) : [];
  }
  function extractTwoCamp(zone) {
    const g = getGameState();
    if (!g) return null;
    return { me: zoneNamesOf(g.playerOne, zone), opp: zoneNamesOf(g.playerTwo, zone) };
  }

  // Zone « SOUL » (Boltyn, Breaker of Dawn… : les cartes bannies « to soul »).
  // Le NOMBRE (playerX.SoulCount) est PUBLIC et toujours présent dans state.game
  // → c'est la donnée fiable. Les NOMS (playerX.Soul) ne sont peuplés par Talishar
  // que si la fenêtre « Soul » a été ouverte (requête à part) → souvent absents :
  // on les capte quand ils sont là (bonus), jamais inventés sinon. Renvoie
  // { me:{count,cards}, opp:{count,cards} } ou null si aucune soul des deux côtés
  // (la grande majorité des héros n'en ont pas → pas de zone parasite au plateau).
  function soulOf(player) {
    if (!player) return { count: 0, cards: [] };
    const cards = Array.isArray(player.Soul) ? cardListNames(player.Soul) : [];
    let count = asNum(player.SoulCount);
    if (count == null) count = cards.length;
    return { count: count, cards: cards };
  }
  function extractSoul() {
    const g = getGameState();
    if (!g) return null;
    const me = soulOf(g.playerOne), opp = soulOf(g.playerTwo);
    if (!me.count && !opp.count && !me.cards.length && !opp.cards.length) return null;
    return { me: me, opp: opp };
  }

  function extractLife() {
    const g = getGameState();
    const out = { me: null, opp: null, myDeck: null, oppDeck: null };
    if (g) {
      if (g.playerOne) {
        const h = asNum(g.playerOne.Health); if (h != null) out.me = h;
        const d = asNum(g.playerOne.DeckSize); if (d != null) out.myDeck = d;
      }
      if (g.playerTwo) {
        const h = asNum(g.playerTwo.Health); if (h != null) out.opp = h;
        const d = asNum(g.playerTwo.DeckSize); if (d != null) out.oppDeck = d;
      }
      if (out.me != null || out.opp != null) return out;
    }
    // Fallback DOM : widget central, [adversaire, toi] dans cet ordre
    const widget = document.querySelector('[class*="healthWidget" i], [class*="healthContainer" i]');
    if (widget) {
      const vals = Array.from(widget.querySelectorAll('[class*="health" i]'))
        .map(el => (el.innerText || '').trim())
        .map(t => { const m = t.match(/-?\d+/); return m ? parseInt(m[0], 10) : null; })
        .filter(v => v !== null);
      if (vals.length >= 2) { out.opp = vals[0]; out.me = vals[vals.length - 1]; }
      else if (vals.length === 1) { out.me = vals[0]; }
    }
    return out;
  }

  const EQ_FIELDS = [
    ['head', 'HeadEq'], ['chest', 'ChestEq'], ['arms', 'ArmsEq'],
    ['legs', 'LegsEq'], ['weaponL', 'WeaponLEq'], ['weaponR', 'WeaponREq']
  ];
  function extractEquipment(player) {
    const out = {};
    if (!player) return out;
    EQ_FIELDS.forEach(([key, field]) => {
      const label = cardLabelWithId(player[field]);
      if (label) out[key] = label;
    });
    return out;
  }

  // Compteurs de JEU sur une carte d'ÉQUIPEMENT. DEUX familles, portées par DEUX
  // champs distincts de l'objet-carte (cf. source Talishar) :
  //  - `counters`   = charges (Fyendal's Spring Tunic 1/2/3, vapeur Nitro…),
  //                   index +2 du tableau character côté serveur ;
  //  - `defCounters`= compteurs de BLOCAGE « -1 » (battleworn, guardwell…),
  //                   index +4 : CoreLogic.php fait `$equipCharacter[$i+4] -= 1`,
  //                   BuildGameState.php le sérialise en `defCounters` (négatif).
  // Ne JAMAIS les additionner (natures différentes) ni les confondre : `counters`
  // est même remis à 0 par le serveur quand l'équipement est détruit.
  // Renvoie { n, def } (entiers signés ou null si 0/absent), ou null si rien.
  function equipCounterOf(card) {
    if (!card || typeof card !== 'object') return null;
    const c = asNum(card.counters), d = asNum(card.defCounters);
    const n = (c != null && c !== 0) ? c : null;
    const def = (d != null && d !== 0) ? d : null;
    return (n == null && def == null) ? null : { n: n, def: def };
  }
  // Compteurs d'équipement des DEUX camps (zone publique). { me:{clé:val}, opp:{…} },
  // clé = slot pour les charges (« chest ») et slot + « .def » pour les compteurs
  // de blocage (« chest.def »). Seuls les compteurs ≠ 0 sont inclus. null si aucun
  // compteur nulle part.
  function extractEquipCounters() {
    const g = getGameState(); if (!g) return null;
    const campOf = player => {
      const out = {};
      if (!player) return out;
      EQ_FIELDS.forEach(([key, field]) => {
        const v = equipCounterOf(player[field]);
        if (!v) return;
        if (v.n != null) out[key] = v.n;
        if (v.def != null) out[key + '.def'] = v.def;
      });
      return out;
    };
    const me = campOf(g.playerOne), opp = campOf(g.playerTwo);
    if (!Object.keys(me).length && !Object.keys(opp).length) return null;
    return { me, opp };
  }

  // ============================================================
  // META : rempli progressivement, Redux d'abord.
  // ============================================================
  function maybeFillMeta() {
    if (!meta.captureVersion) meta.captureVersion = VERSION;
    if (!meta.capturedAt) meta.capturedAt = new Date().toISOString();
    // URL : on préfère la page de jeu à celle du lobby
    if (!meta.gameUrl || (/\/game\/play\//.test(location.pathname) && !/\/game\/play\//.test(meta.gameUrl))) {
      meta.gameUrl = location.href;
    }

    // Résolution des pseudos depuis le LOG (source la plus fiable) : le jet
    // de dé nomme explicitement l'adversaire et utilise "you" pour le joueur
    // local. Ça prime sur Redux/DOM, qui peuvent (rarement) capturer deux fois
    // le même nom. On complète aussi avec les en-têtes de tour.
    (function resolveNamesFromLog() {
      let oppFromRoll = null;
      const headerNames = [];
      for (const line of captured) {
        if (!oppFromRoll) {
          let m = line.match(/^🎲\s*(.+?) rolled \d+ and you rolled \d+/);
          if (m) oppFromRoll = m[1].trim();
          else { m = line.match(/^🎲\s*you rolled \d+ and (.+?) rolled \d+/); if (m) oppFromRoll = m[1].trim(); }
        }
        const h = line.match(/^(.+?)'s turn \d+ has begun\.$/);
        if (h && headerNames.indexOf(h[1].trim()) < 0) headerNames.push(h[1].trim());
      }
      if (oppFromRoll) {
        meta.oppName = oppFromRoll;                         // adversaire : autorité
        const other = headerNames.find(n => n !== oppFromRoll);
        if (other) meta.myName = other;                    // moi : l'autre en-tête
      }
    })();

    const g = getGameState();
    if (g) {
      const gi = g.gameInfo || {};
      if (!meta.format && gi.gameFormat) meta.format = gi.gameFormat;
      if (meta.isOpponentAI == null && typeof gi.isOpponentAI === 'boolean') meta.isOpponentAI = gi.isOpponentAI;

      if (!meta.myHero) {
        if (gi.heroName) meta.myHero = gi.heroName + (gi.yourHeroCardNumber ? ' (' + gi.yourHeroCardNumber + ')' : '');
        else if (g.playerOne && g.playerOne.Hero) meta.myHero = cardLabelWithId(g.playerOne.Hero);
      }
      if (!meta.oppHero) {
        if (gi.opponentHeroName) meta.oppHero = gi.opponentHeroName + (gi.opponentHeroCardNumber ? ' (' + gi.opponentHeroCardNumber + ')' : '');
        else if (g.playerTwo && g.playerTwo.Hero) meta.oppHero = cardLabelWithId(g.playerTwo.Hero);
      }

      // Redux ne comble que les trous, et jamais au prix de deux noms égaux.
      if (!meta.myName && g.playerOne && g.playerOne.Name && g.playerOne.Name !== meta.oppName) meta.myName = g.playerOne.Name;
      if (!meta.oppName && g.playerTwo && g.playerTwo.Name && g.playerTwo.Name !== meta.myName) meta.oppName = g.playerTwo.Name;


      if (meta.myStartLife == null || meta.oppStartLife == null
          || meta.myStartDeckSize == null || meta.oppStartDeckSize == null) {
        const l = extractLife();
        if (meta.myStartLife == null && l.me != null) meta.myStartLife = l.me;
        if (meta.oppStartLife == null && l.opp != null) meta.oppStartLife = l.opp;
        if (meta.myStartDeckSize == null && l.myDeck != null && l.myDeck > 0) meta.myStartDeckSize = l.myDeck;
        if (meta.oppStartDeckSize == null && l.oppDeck != null && l.oppDeck > 0) meta.oppStartDeckSize = l.oppDeck;
      }

      // Équipement de départ : on fige le premier relevé par slot
      // (une pièce détruite disparaît de l'état ensuite).
      meta.myEquipment = meta.myEquipment || {};
      meta.oppEquipment = meta.oppEquipment || {};
      const meEq = extractEquipment(g.playerOne), opEq = extractEquipment(g.playerTwo);
      Object.keys(meEq).forEach(k => { if (!meta.myEquipment[k]) meta.myEquipment[k] = meEq[k]; });
      Object.keys(opEq).forEach(k => { if (!meta.oppEquipment[k]) meta.oppEquipment[k] = opEq[k]; });
    }

    // Fallback DOM pour les pseudos si Redux indisponible (jamais deux égaux)
    if (!meta.myName || !meta.oppName) {
      const els = Array.from(document.querySelectorAll('[class*="playerName_" i]'));
      const texts = [];
      els.forEach(el => {
        const t = (el.innerText || '').trim().split('\n')[0].trim();
        if (t && t.length <= 40 && !texts.includes(t)) texts.push(t);
      });
      if (texts.length >= 2) {
        if (!meta.oppName && texts[0] !== meta.myName) meta.oppName = texts[0];
        if (!meta.myName && texts[1] !== meta.oppName) meta.myName = texts[1];
      }
    }

    // Un libellé générique de Talishar (« you », « your opponent »…) n'est PAS
    // un pseudo : on le remet à null plutôt que de stocker une fausse valeur
    // (cf. règle « pas de théâtre d'erreur »). META affichera « (non capté) ».
    reconcileNamesFromRawChat();   // chatLog brut : fait autorité sur Redux/DOM
    if (isPlaceholderName(meta.myName)) meta.myName = null;
    if (isPlaceholderName(meta.oppName)) meta.oppName = null;
  }

  // ============================================================
  // SNAPSHOTS PAR TOUR (main + arsenal + vie/deck)
  // ============================================================
  const TURN_HEADER_RE = /^(.+?)'s turn (\d+) has begun\.$/;
  function maybeSnapshotState() {
    // TIMELINE de MA main : à CHAQUE tick, si ma main a CHANGÉ depuis le dernier
    // enregistrement, on ajoute { pos, cards } (pos = nb de lignes de log capturées).
    // Dédup : rien si inchangée → bloc compact. La vue Table affiche ainsi la main
    // exacte à chaque étape (pioches Sigil/Third Eye, filtre du pouvoir d'Oscilio…).
    if (captured.length > 0) {
      const g = getGameState();
      const reduxHand = !!(g && g.playerOne && Array.isArray(g.playerOne.Hand));   // main fiable (Redux) ?
      const hand = extractMyHandCards();
      // On n'enregistre PAS une main vide NON confirmée (DOM pas encore rendu →
      // faux vide transitoire) : seulement si Redux confirme le vide, ou main pleine.
      if (hand.length > 0 || reduxHand) {
        const last = handTimeline.length ? handTimeline[handTimeline.length - 1].cards : null;
        const changed = !last || last.length !== hand.length || hand.some((c, k) => c !== last[k]);
        if (changed) handTimeline.push({ pos: captured.length, cards: hand });
      }
      // TIMELINE du TERRAIN : à CHAQUE tick, si les permanents (2 camps) ont CHANGÉ,
      // on ajoute { pos, me, opp }. Scanner plus souvent que l'instantané par-tour
      // rattrape les jetons/auras créés PUIS consommés dans un même tour (ex. Ponder
      // de Turn to Mindfire, aura sous effet de carte) — invisibles aux frontières.
      const f = extractField();
      if (f) {
        const lastF = fieldTimeline.length ? fieldTimeline[fieldTimeline.length - 1] : null;
        const same = a => lastF && lastF[a].length === f[a].length && f[a].every((c, k) => c === lastF[a][k]);
        if (!lastF || !(same('me') && same('opp'))) fieldTimeline.push({ pos: captured.length, me: f.me, opp: f.opp });
      }
    }
    // Snapshot d'OUVERTURE — deux régimes.
    //
    // (A) Fenêtre PRÉ-ACTION (log encore vide = mulligan / avant ton 1er clic) :
    //     on lit directement Redux (playerOne.Hand, fiable) et on garde la main
    //     COURANTE — la plus RÉCENTE gagne (simple affectation), pour que le
    //     re-tirage de mulligan (même taille) écrase bien la main initiale. C'est
    //     indispensable quand TU commences : ta 1re action EST la 1re ligne de
    //     log, donc à `captured.length>0` ta main a déjà baissé et la carte jouée
    //     est perdue à jamais (ex. Aethersling). En captant ici on fige la vraie
    //     main de départ. `openingPreAction` mémorise qu'on tient un snapshot sûr.
    if (!openingSnapped && captured.length === 0) {
      const g = getGameState();
      if (g && g.playerOne && Array.isArray(g.playerOne.Hand) && g.playerOne.Hand.length) {
        const hand = extractMyHandCards();
        if (hand.length) {
          handSnapshots['__opening__'] = hand;
          arsenalSnapshots['__opening__'] = extractMyArsenal();
          oppArsenalSnapshots['__opening__'] = extractOppArsenalCount();
          lifeSnapshots['__opening__'] = extractLife();
          const f0 = extractField(); if (f0) fieldSnapshots['__opening__'] = f0;
          const hf0 = extractHeroForms(); if (hf0) heroFormSnapshots['__opening__'] = hf0;
          const ec0 = extractEquipCounters(); if (ec0) equipCounterSnapshots['__opening__'] = ec0;
          const gr0 = extractTwoCamp('Graveyard'); if (gr0) graveSnapshots['__opening__'] = gr0;
          const bn0 = extractTwoCamp('Banish'); if (bn0) banishSnapshots['__opening__'] = bn0;
          const sl0 = extractSoul(); if (sl0) soulSnapshots['__opening__'] = sl0;
          openingPreAction = true;
        }
      }
    }
    // (B) La 1re ligne de log est arrivée. Si on a un snapshot pré-action fiable
    //     (A), on FIGE net : toute variation désormais est un play/pitch/pioche,
    //     pas la main de départ — surtout pas réécraser (B) sur (A). Sinon
    //     (grabber chargé EN COURS de partie, aucune fenêtre pré-action) on garde
    //     le repli historique : garder la PLUS GRANDE main observée avant toute
    //     action, figer à la 1re baisse (1er play/pitch/bloc) ou la 1re fin de
    //     tour (avant la re-pioche). `openingSnapped` sert de verrou (réinitialisé
    //     au changement de partie).
    if (!openingSnapped && captured.length > 0) {
      if (openingPreAction) {
        openingSnapped = true;                              // main pré-action déjà figée → on la garde
      } else {
      const endedTurn = captured.some(l => /Attempting to end turn/.test(l));
      const hand = extractMyHandCards();
      const prev = handSnapshots['__opening__'] || [];
      if (endedTurn) {
        openingSnapped = true;                              // fin de tour → fige (avant la re-pioche)
      } else if (hand.length > prev.length) {
        handSnapshots['__opening__'] = hand;                // la main grandit encore (rendu / pioche d'ouverture)
        arsenalSnapshots['__opening__'] = extractMyArsenal();
        oppArsenalSnapshots['__opening__'] = extractOppArsenalCount();
        lifeSnapshots['__opening__'] = extractLife();
        const f0 = extractField(); if (f0) fieldSnapshots['__opening__'] = f0;
        const hf0 = extractHeroForms(); if (hf0) heroFormSnapshots['__opening__'] = hf0;
        const ec0 = extractEquipCounters(); if (ec0) equipCounterSnapshots['__opening__'] = ec0;
        const gr0 = extractTwoCamp('Graveyard'); if (gr0) graveSnapshots['__opening__'] = gr0;
        const bn0 = extractTwoCamp('Banish'); if (bn0) banishSnapshots['__opening__'] = bn0;
        const sl0 = extractSoul(); if (sl0) soulSnapshots['__opening__'] = sl0;
      } else if (prev.length && hand.length < prev.length) {
        openingSnapped = true;                              // 1re baisse → main d'ouverture figée
      }
      }
    }
    let key = null;
    for (let i = captured.length - 1; i >= 0; i--) {
      const m = captured[i].match(TURN_HEADER_RE);
      if (m) { key = m[1] + '#' + m[2]; break; }
    }
    if (key && key !== lastTurnKey) {
      lastTurnKey = key;
      const hand = extractMyHandCards(), arsenal = extractMyArsenal();
      if (hand.length) handSnapshots[key] = hand;
      arsenalSnapshots[key] = arsenal;
      oppArsenalSnapshots[key] = extractOppArsenalCount();
      const f = extractField(); if (f) fieldSnapshots[key] = f;
      const hf = extractHeroForms(); if (hf) heroFormSnapshots[key] = hf;
      const ec = extractEquipCounters(); if (ec) equipCounterSnapshots[key] = ec;
      const gr = extractTwoCamp('Graveyard'); if (gr) graveSnapshots[key] = gr;
      const bn = extractTwoCamp('Banish'); if (bn) banishSnapshots[key] = bn;
      const sl = extractSoul(); if (sl) soulSnapshots[key] = sl;
      lifeSnapshots[key] = extractLife();
    }
    captureCombatChain();
  }

  // Capture de l'attaque/défense EFFECTIVES (buffs compris) depuis la chaîne de
  // combat Talishar (state.game.activeChainLink.totalPower/totalDefense). On suit
  // le lien actif et on retient sa valeur la plus récente (les pumps s'ajoutent),
  // puis on le FIGE quand la chaîne se ferme (ou qu'un autre attaquant arrive).
  const CHAIN_KW = ['goAgain', 'dominate', 'overpower', 'piercing', 'combo', 'wager', 'phantasm', 'fusion', 'tower', 'highTide', 'confidence'];
  function captureCombatChain() {
    const g = getGameState(); if (!g) return;
    const acl = g.activeChainLink;
    const ac = acl && acl.attackingCard;
    let card = ac && (ac.cardName || ac.cardNumber);
    // « blank » = carte-fantôme de Talishar quand la chaîne est vide/en cours
    // d'initialisation → à ignorer (sinon un lien parasite power=0 pollue).
    if (card && /^blank$/i.test(String(card).trim())) card = null;
    if (card && acl.totalPower != null) {
      const turn = lastTurnKey || '__opening__';
      const kw = CHAIN_KW.filter(k => acl[k]);
      if (!pendingChain || pendingChain.card !== card || pendingChain.turn !== turn) {
        if (pendingChain) chainLinks.push(pendingChain);      // fige le lien précédent
        pendingChain = { turn: turn, card: card, power: acl.totalPower, defense: acl.totalDefense, prevent: acl.damagePrevention || 0, target: acl.attackTarget || null, kw: kw };
      } else {                                                 // même lien → valeur la plus récente
        pendingChain.power = acl.totalPower; pendingChain.defense = acl.totalDefense;
        pendingChain.prevent = acl.damagePrevention || 0; if (kw.length) pendingChain.kw = kw;
      }
    } else if (pendingChain) {                                 // chaîne fermée → fige
      chainLinks.push(pendingChain); pendingChain = null;
    }
  }

  function tick() {
    try {
      ensureUI();
      // Hors d'une page de partie (accueil, deckbuilder…) : le widget est masqué
      // par ensureUI et on n'effectue aucune capture. Le script reste vivant et
      // reprend automatiquement dès qu'on entre dans une partie (navigation SPA).
      if (!onGamePage()) return;
      const gn = currentGameName();
      if (gn !== gameName) {
        gameName = gn; lastVisibleSig = ''; lastTurnKey = null; openingSnapped = false; openingPreAction = false; chatLogAdopted = false; frozenPlayers = null;
        meta = {}; endStats = null; endStatsLogged = false; autoPushedFor = null; autoPushedCount = 0; autoPushedTurns = 0; captureIssues = [];
        loadExisting();
        // Nouvelle partie : on borne l'empreinte localStorage en purgeant les
        // parties anciennes (déjà sauvegardées côté compte) → évite de saturer
        // le quota partagé avec l'app Talishar. Puis plafond en octets (une
        // partie longue pèse à elle seule des centaines de Ko).
        purgeOldGames(KEEP_RECENT_GAMES);
        enforceBudget(false);
        updateUI();
      }
      // SPECTATEUR (playerID 3) : on ne capture ni n'envoie RIEN — sinon la partie
      // regardée atterrit dans l'historique comme si elle était à nous. On purge
      // une éventuelle capture DOM faite avant que le store (donc playerID) soit
      // lisible, puis on sort avant toute capture/snapshot/auto-envoi.
      if (isSpectating()) {
        if (captured.length) { captured = []; capturedRaw = []; tsBatches = []; lastVisibleSig = ''; }
        if (!spectating) { spectating = true; updateUI(); }
        return;
      }
      spectating = false;
      // Priorité au journal structuré (state.game.chatLog) : chaque entrée y
      // figure une seule fois → fini la duplication née du re-rendu du DOM.
      // Repli sur le panneau DOM quand le store n'est pas accessible.
      let visible = readChatLogLines();
      if (visible) {
        logSource = 'chatlog';
        // Première lecture via chatLog pour cette partie : si l'accumulé provient
        // d'une capture DOM antérieure (format différent → pas de chevauchement),
        // on l'abandonne au profit du chatLog, complet et sans doublon. Gardé
        // par chatLogAdopted pour ne se produire qu'UNE fois (sinon un éventuel
        // fenêtrage du chatLog en live passerait pour un changement de format).
        if (!chatLogAdopted) {
          chatLogAdopted = true;
          if (captured.length && captured[0] !== visible[0]) {
            // Avant : on jetait TOUT l'accumulé → perte des 1ers tours quand le
            // chatLog démarre déjà tronqué. Maintenant : on préserve le préfixe des
            // tours absents de la fenêtre chatLog, puis on bascule dessus.
            captured = stitchAdopt(captured, visible); tsBatches = []; lastVisibleSig = '';
          }
        }
      } else {
        logSource = 'dom';
        const box = findLogBox();
        if (box) {
          if (!boxLogged) { console.log('[TLG] panneau log détecté ✔'); boxLogged = true; }
          visible = readVisibleLines(box);
        }
      }
      if (visible) {
        const sig = visible.join('\n');
        if (sig !== lastVisibleSig) {
          lastVisibleSig = sig; merge(visible);
          // Recoud le chatLog BRUT à travers le tampon roulant borné, EXACTEMENT
          // comme `merge` le fait pour le texte (même fonction pure `mergeLines` :
          // chevauchement queue/tête → historique complet). Sans ça, seule la
          // dernière fenêtre était conservée et les couleurs des 1ers tours d'une
          // longue partie étaient perdues. Uniquement en source 'chatlog' :
          // `lastRawChatLog` n'est à jour que là (en repli DOM il serait périmé).
          // Comparaison sur le TEXTE (stripHtmlText) : le HTML, lui, est
          // régénéré par Talishar à chaque poll (cf. mergeLines).
          if (logSource === 'chatlog' && Array.isArray(lastRawChatLog))
            capturedRaw = mergeLines(capturedRaw, rawChatWindow(lastRawChatLog), stripHtmlText).lines;
          save(); updateUI();
        }
      }
      maybeFillMeta();
      maybeSnapshotState();
      captureEndGameStats();
      captureIssues = captureQuality();
    } catch (e) { console.error('[TLG] erreur tick (boucle continue):', e); }
  }

  // ============ UI ============
  let ui = null, counter = null, fullBox = null, miniBox = null;
  let acctBtn = null, toolsRow = null;   // bouton compte contextuel + tiroir d'outils « ⋯ »
  let toolsOpen = false;
  const LS_COLLAPSED = 'tlg_collapsed';
  let collapsed = false;
  try { collapsed = localStorage.getItem(LS_COLLAPSED) === '1'; } catch (e) {}

  function setCollapsed(v) {
    collapsed = v;
    try { localStorage.setItem(LS_COLLAPSED, v ? '1' : '0'); } catch (e) {}
    applyCollapsed();
  }

  function applyCollapsed() {
    if (!ui) return;
    if (fullBox) fullBox.style.display = collapsed ? 'none' : 'block';
    if (miniBox) miniBox.style.display = collapsed ? 'flex' : 'none';
    applyStyle();
  }

  function buildUI() {
    ui = document.createElement('div');
    ui.id = 'tlg-widget';

    // --- Vue réduite : petite pastille tapable ---
    miniBox = document.createElement('div');
    miniBox.id = 'tlg-mini';
    miniBox.style.cssText = 'align-items:center;gap:6px;cursor:pointer';
    miniBox.title = 'Ouvrir le Log Grabber';
    miniBox.innerHTML = '<span style="font-size:14px">📜</span>' +
      '<span id="tlg-mini-count" style="font-weight:700">0</span>';
    miniBox.onclick = () => setCollapsed(false);

    // --- Vue complète ---
    fullBox = document.createElement('div');
    fullBox.id = 'tlg-full';

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700';
    title.textContent = '📜 Log Grabber v' + VERSION;
    const collapseBtn = document.createElement('button');
    collapseBtn.textContent = '–';
    collapseBtn.title = 'Réduire';
    collapseBtn.style.cssText = 'width:22px;height:22px;line-height:1;padding:0;cursor:pointer;' +
      'background:#333;border:1px solid #c9a227;border-radius:5px;color:#eee;font-weight:700;flex-shrink:0';
    collapseBtn.onclick = () => setCollapsed(true);
    header.appendChild(title);
    header.appendChild(collapseBtn);
    fullBox.appendChild(header);

    const count = document.createElement('div');
    count.id = 'tlg-count';
    count.style.cssText = 'margin-bottom:6px;opacity:.85';
    count.textContent = '0 lignes';
    fullBox.appendChild(count);

    // Bouton doré (action principale) ou discret (outil secondaire).
    const mkBtn = (label, fn, subtle) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'margin:0 4px 0 0;padding:3px 8px;cursor:pointer;border-radius:5px;font-weight:700;' +
        (subtle ? 'background:#333;border:1px solid #555;color:#ddd' : 'background:#c9a227;border:0;color:#111');
      b.onclick = fn;
      return b;
    };
    // Rangée PRINCIPALE, minimale : bouton compte (seulement si à connecter, car
    // l'envoi est automatique une fois appairé) + « ⋯ » pour déplier les outils.
    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;align-items:center;gap:4px';
    acctBtn = mkBtn('🔗 Connecter mon compte', () => sbConfigured() ? pushGameToSupabase(false) : pairOneClick());
    const moreBtn = mkBtn('⋯', () => { toolsOpen = !toolsOpen; if (toolsRow) toolsRow.style.display = toolsOpen ? 'flex' : 'none'; }, true);
    moreBtn.title = 'Outils (télécharger, diagnostic, ré-appairer, effacer…)';
    btnRow.appendChild(acctBtn);
    btnRow.appendChild(moreBtn);
    fullBox.appendChild(btnRow);

    // Tiroir d'OUTILS (masqué par défaut) : secours + débogage.
    toolsRow = document.createElement('div');
    toolsRow.style.cssText = 'display:none;flex-wrap:wrap;gap:4px;margin-top:6px';
    toolsRow.appendChild(mkBtn('⤓ Télécharger', downloadLog, true));
    toolsRow.appendChild(mkBtn('⧉ Copier', copyLog, true));
    toolsRow.appendChild(mkBtn('📤 Envoyer au compte', () => sbConfigured() ? pushGameToSupabase(false) : pairOneClick(), true));
    toolsRow.appendChild(mkBtn('🔍 Diag', downloadDiag, true));
    toolsRow.appendChild(mkBtn('⚙ Ré-appairer', () => sbConfigured() ? configurePairing() : pairOneClick(), true));
    toolsRow.appendChild(mkBtn('🗑 Effacer', clearLog, true));
    fullBox.appendChild(toolsRow);

    ui.appendChild(miniBox);
    ui.appendChild(fullBox);
    counter = count;
    applyStyle();
    applyCollapsed();
  }

  function applyStyle() {
    if (!ui) return;
    ui.style.cssText = [
      'position:fixed', 'left:8px', 'bottom:8px', 'z-index:2147483647',
      'font:12px/1.4 system-ui,sans-serif', 'color:#eee',
      'background:rgba(20,20,25,.95)', 'border:1px solid #c9a227',
      'border-radius:8px', collapsed ? 'padding:6px 10px' : 'padding:8px 10px',
      'user-select:none', 'box-shadow:0 2px 12px rgba(0,0,0,.6)',
      'pointer-events:auto', 'isolation:isolate'
    ].join(';');
  }

  function ensureUI() {
    if (!ui) buildUI();
    const root = document.documentElement || document.body;
    if (ui && ui.parentNode !== root && root) root.appendChild(ui);
    applyStyle();
    // Widget visible uniquement sur les pages de partie (cf. onGamePage).
    if (ui) ui.style.display = onGamePage() ? '' : 'none';
    updateUI();
  }

  function updateUI() {
    const nbHands = Object.keys(handSnapshots).length;
    // Mode spectateur : rien n'est capturé ni envoyé → on le dit clairement et on
    // n'affiche pas les compteurs (qui n'auraient aucun sens ici).
    if (spectating) {
      if (counter) {
        counter.innerHTML = '<span style="color:#8ab4ff;font-weight:700">👁 Spectateur — capture désactivée</span>'
          + '<br><span style="opacity:.7">tu regardes cette partie : elle n’est pas ajoutée à ton historique</span>';
      }
      if (acctBtn) acctBtn.style.display = 'none';
      const miniS = ui && ui.querySelector('#tlg-mini-count');
      if (miniS) miniS.textContent = '👁';
      return;
    }
    if (counter) {
      const src = logSource === 'chatlog' ? '⚡ chatLog' : (reduxStore ? '⚡ redux' : '🔍 dom');
      const heroBit = (meta.myHero || '?') + ' vs ' + (meta.oppHero || '?');
      const fmtBit = meta.format ? ' · ' + meta.format : '';
      // Alerte canari : Talishar a change qqch → on prévient ICI, tout de suite.
      // La CAUSE est affichée en clair (le title n'est pas visible sur mobile) et
      // on précise que la capture continue : le canari ne bloque rien.
      const esc = x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const canaryBit = (canaryIssues.length
        ? '<br><span style="color:#ff6b6b;font-weight:700">⚠ format Talishar inattendu : ' + esc(canaryIssues.join(' · ')) + '</span>'
          + '<br><span style="opacity:.7">capture maintenue · envoie le ⬇ Log brut au mainteneur</span>'
        : '')
        + (canaryInfo.length
        ? '<br><span style="color:#e0b44c">ℹ ' + esc(canaryInfo.join(' · ')) + ' — capture et envoi non affectés</span>'
        : '');
      // Capture dégradée : envoi bloqué. On demande le .txt (⬇ Log brut) pour
      // que le mainteneur puisse déboguer le cas — cf. captureQuality().
      const blockedBit = captureIssues.length
        ? '<br><span style="color:#ff3b3b;font-weight:800" title="' + captureIssues.join(' · ').replace(/"/g, '') + '">🚫 Capture incomplète — envoi bloqué. Clique ⬇ Log brut et envoie le .txt au mainteneur.</span>'
        : '';
      counter.innerHTML = captured.length + ' lignes · ' + nbHands + ' mains · ' + src + fmtBit
        + '<br><span style="opacity:.7">' + heroBit + '</span>'
        + (sbConfigured() ? '<br><span style="opacity:.7;color:#7fd18a">✓ compte connecté · envoi automatique</span>' : '') + canaryBit + blockedBit;
    }
    // Bouton « Connecter » : montré UNIQUEMENT tant que le compte n'est pas
    // appairé. Une fois appairé, l'envoi est automatique → plus rien à cliquer
    // (l'envoi manuel reste dispo dans les outils « ⋯ »).
    if (acctBtn) acctBtn.style.display = sbConfigured() ? 'none' : '';
    // Compteur de la vue réduite : nombre de lignes capturées
    const mini = ui && ui.querySelector('#tlg-mini-count');
    if (mini) mini.textContent = captured.length;
  }

  // ============================================================
  // EXPORT — header + log brut + blocs HAND/ARSENAL (format v1.6,
  // compatibles viewer actuel) + LIFE / META / TIMESTAMPS.
  // ============================================================
  function snapshotBlockText(title, snapshots, fmt) {
    const keys = Object.keys(snapshots);
    if (!keys.length) return '';
    const lines = keys.map(k => {
      const label = k === '__opening__' ? 'OUVERTURE' : k.replace('#', ' #');
      return '[' + label + '] ' + fmt(snapshots[k]);
    });
    return '\n=== ' + title + ' ===\n' + lines.join('\n') + '\n';
  }

  // TIMELINE de MA main : un instantané par CHANGEMENT (dédupliqué), clé = position
  // de log. Format : [pos] a, b, c. Le lecteur affiche la main correspondant à la
  // position de chaque étape (vue Table). Vide → bloc omis (rétrocompat).
  function handTimelineBlockText() {
    if (!handTimeline.length) return '';
    const lines = handTimeline.map(e => '[' + e.pos + '] ' + (e.cards.length ? e.cards.join(', ') : '(vide)'));
    return '\n=== HAND TIMELINE (main, à chaque changement | pos = ligne de log) ===\n' + lines.join('\n') + '\n';
  }

  // TIMELINE du TERRAIN : un instantané par CHANGEMENT (dédupliqué), clé = position
  // de log. Format : [pos] me: … | opp: …. Révèle les jetons/auras éphémères d'un
  // même tour (vue Table). Vide → bloc omis (rétrocompat).
  function fieldTimelineBlockText() {
    if (!fieldTimeline.length) return '';
    const fmt = a => (a && a.length) ? a.join(', ') : '(vide)';
    const lines = fieldTimeline.map(e => '[' + e.pos + '] me: ' + fmt(e.me) + ' | opp: ' + fmt(e.opp));
    return '\n=== FIELD TIMELINE (terrain, à chaque changement | pos = ligne de log) ===\n' + lines.join('\n') + '\n';
  }

  // Bloc « 2 camps » (terrain / cimetière / banni) : [tour] me: … | opp: …
  function twoCampBlock(title, snaps) {
    const keys = Object.keys(snaps);
    if (!keys.length) return '';
    const fmt = v => (v && v.length) ? v.join(', ') : '(vide)';
    const lines = keys.map(k => {
      const label = k === '__opening__' ? 'OUVERTURE' : k.replace('#', ' #');
      const s = snaps[k] || {};
      return '[' + label + '] me: ' + fmt(s.me) + ' | opp: ' + fmt(s.opp);
    });
    return '\n=== ' + title + ' ===\n' + lines.join('\n') + '\n';
  }
  // Bloc « forme du héros par tour » : [tour] me: Arakni Orb Weaver | opp: …
  // (valeur = UN nom, pas une liste → jamais de split sur la virgule du nom).
  function heroFormBlockText() {
    const keys = Object.keys(heroFormSnapshots);
    if (!keys.length) return '';
    const fmt = v => v || '(inconnu)';
    const lines = keys.map(k => {
      const label = k === '__opening__' ? 'OUVERTURE' : k.replace('#', ' #');
      const s = heroFormSnapshots[k] || {};
      return '[' + label + '] me: ' + fmt(s.me) + ' | opp: ' + fmt(s.opp);
    });
    return '\n=== HERO FORMS (forme du héros par tour : toi | adversaire) ===\n' + lines.join('\n') + '\n';
  }
  // Bloc « compteurs d'équipement par tour » : [tour] me: chest=1 | opp: legs.def=-1
  // Clé = slot (charges : Tunic 1/2/3…) ou slot + « .def » (compteurs de blocage
  // « -1 » : battleworn…). Valeur = entier signé. Vide → bloc omis (rétrocompat).
  function equipCounterBlockText() {
    const keys = Object.keys(equipCounterSnapshots);
    if (!keys.length) return '';
    const fmt = m => {
      const parts = Object.keys(m || {}).map(k => k + '=' + m[k]);
      return parts.length ? parts.join(', ') : '(aucun)';
    };
    const lines = keys.map(k => {
      const label = k === '__opening__' ? 'OUVERTURE' : k.replace('#', ' #');
      const s = equipCounterSnapshots[k] || {};
      return '[' + label + '] me: ' + fmt(s.me) + ' | opp: ' + fmt(s.opp);
    });
    return '\n=== EQUIP COUNTERS (compteurs d\'équipement par tour : toi | adversaire) ===\n' + lines.join('\n') + '\n';
  }
  function fieldBlockText() { return twoCampBlock('FIELD SNAPSHOTS (permanents/tokens en jeu : toi | adversaire)', fieldSnapshots); }
  function graveBlockText() { return twoCampBlock('GRAVEYARD SNAPSHOTS (cimetière : toi | adversaire)', graveSnapshots); }
  function banishBlockText() { return twoCampBlock('BANISH SNAPSHOTS (banni : toi | adversaire)', banishSnapshots); }
  // Bloc « SOUL » par tour : [tour] me: <nb> (noms si connus) | opp: <nb>
  // Le NOMBRE fait autorité (zone publique) ; les noms entre parenthèses ne sont
  // là que si Talishar les a révélés. Vide → bloc omis (rétro-compat).
  function soulBlockText() {
    const keys = Object.keys(soulSnapshots);
    if (!keys.length) return '';
    const fmt = s => {
      const c = (s && s.count) || 0;
      const names = (s && s.cards && s.cards.length) ? ' (' + s.cards.join(', ') + ')' : '';
      return String(c) + names;
    };
    const lines = keys.map(k => {
      const label = k === '__opening__' ? 'OUVERTURE' : k.replace('#', ' #');
      const s = soulSnapshots[k] || {};
      return '[' + label + '] me: ' + fmt(s.me) + ' | opp: ' + fmt(s.opp);
    });
    return '\n=== SOUL SNAPSHOTS (zone soul : nombre — noms entre parenthèses si révélés : toi | adversaire) ===\n' + lines.join('\n') + '\n';
  }

  function metaBlockText() {
    const eqText = eq => {
      if (!eq) return '(non capté)';
      const parts = EQ_FIELDS.map(([k]) => eq[k] ? k + '=' + eq[k] : null).filter(Boolean);
      return parts.length ? parts.join(' | ') : '(non capté)';
    };
    const val = v => (v == null || v === '') ? '(non capté)' : v;
    const rows = [
      ['schema', 'v1'],
      ['captured_with', 'TLG v' + (meta.captureVersion || VERSION)],
      ['game_url', meta.gameUrl || location.href],
      ['captured_at', val(meta.capturedAt)],
      ['format', val(meta.format)],
      ['vs_ai', meta.isOpponentAI == null ? '(non capté)' : (meta.isOpponentAI ? 'oui' : 'non')],
      ['me', val(meta.myName)],
      ['opponent', val(meta.oppName)],
      ['my_hero', val(meta.myHero)],
      ['opp_hero', val(meta.oppHero)],
      ['my_start_life', val(meta.myStartLife)],
      ['opp_start_life', val(meta.oppStartLife)],
      ['my_start_deck_size', val(meta.myStartDeckSize)],
      ['opp_start_deck_size', val(meta.oppStartDeckSize)],
      ['my_equipment', eqText(meta.myEquipment)],
      ['opp_equipment', eqText(meta.oppEquipment)]
    ];
    return '\n=== META ===\n' + rows.map(([k, v]) => k + ': ' + v).join('\n') + '\n';
  }

  function tsBlockText() {
    if (!tsBatches.length) return '';
    const parts = tsBatches.map(b => b.from + '-' + b.to + ':' + b.t);
    return '\n=== TIMESTAMPS ===\n' + parts.join(',') + '\n';
  }

  function lifeLineFmt(v) {
    if (!v) return 'me=? opp=?';
    let s = 'me=' + (v.me != null ? v.me : '?') + ' opp=' + (v.opp != null ? v.opp : '?');
    if (v.myDeck != null || v.oppDeck != null) {
      s += ' myDeck=' + (v.myDeck != null ? v.myDeck : '?') + ' oppDeck=' + (v.oppDeck != null ? v.oppDeck : '?');
    }
    return s;
  }

  // Réconcilie les HÉROS depuis les stats officielles de fin de partie
  // (endStats), source faisant AUTORITÉ. `gameInfo.heroName` peut rester figé
  // sur une partie PRÉCÉDENTE quand la SPA Talishar ne réinitialise pas bien
  // son store entre deux parties : on a vu « Arakni » ressortir sur une partie
  // Oscilio. Les stats donnent le slot du joueur local (myPlayerID), l'id de
  // héros (yourHero/opponentHero) et un tableau character[] avec les noms
  // lisibles. On écrase donc meta.myHero (et oppHero si le nom est connu).
  function reconcileHeroesFromStats() {
    if (!endStats || !endStats.byPlayer) return;
    const bp = endStats.byPlayer;
    const mine = bp[endStats.myPlayerID] || bp[1] || bp[Object.keys(bp)[0]];
    if (!mine) return;
    const nameOfId = (stats, id) => {
      if (!id || !stats || !Array.isArray(stats.character)) return null;
      const hit = stats.character.find(c => c && c.cardId === id);
      return hit ? hit.cardName : null;
    };
    const label = (name, id) => name ? (id ? name + ' (' + id + ')' : name) : null;
    // Mon héros : id yourHero + nom lisible depuis MON character[] (1re entrée).
    const myId = mine.yourHero;
    const myName = nameOfId(mine, myId) || (mine.character && mine.character[0] && mine.character[0].cardName) || null;
    const myLabel = label(myName, myId);
    if (myLabel) meta.myHero = myLabel;
    // Héros adverse : on n'écrase QUE si on a un vrai nom lisible (le camp
    // adverse a été capté) — sinon on garde meta.oppHero déjà résolu (gi),
    // pour ne pas régresser sur un simple id brut.
    const oppId = mine.opponentHero;
    const otherPid = Object.keys(bp).find(k => String(k) !== String(endStats.myPlayerID));
    const oppName = nameOfId(otherPid ? bp[otherPid] : null, oppId)
      || (otherPid && bp[otherPid] && bp[otherPid].character && bp[otherPid].character[0] && bp[otherPid].character[0].cardName) || null;
    if (oppName) meta.oppHero = label(oppName, oppId);
    // Sans nom lisible : si l'id des stats CONTREDIT celui du META, le héros
    // déjà résolu (gi) est figé d'une partie précédente (vu : « Tuffnut » sur
    // une partie contre Puffin) → libellé dérivé de l'id, plutôt qu'un faux.
    else if (oppId && /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(oppId)
             && (meta.oppHero || '').indexOf('(' + oppId + ')') < 0) {
      const title = oppId.split('_').filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      meta.oppHero = label(title, oppId);
    }
  }

  // Réconcilie les PSEUDOS quand l'ancre fiable (le jet de dé « you rolled »)
  // est absente du log : dans ce cas resolveNamesFromLog n'a rien pu fixer et
  // on est retombé sur Redux, dont la perspective peut être inversée (on a vu
  // « me » = l'adversaire). La main capturée (DOM) est TOUJOURS la nôtre : le
  // joueur dont les cartes « played » figurent dans notre main est « moi ».
  function reconcileNamesFromHand() {
    if (captured.some(l => /rolled \d+/.test(l))) return;   // jet de dé présent → déjà fiable
    const headerNames = [];
    const played = {};
    for (const line of captured) {
      let m = line.match(/^(.+?)'s turn \d+ has begun\.$/);
      if (m && headerNames.indexOf(m[1].trim()) < 0) headerNames.push(m[1].trim());
      m = line.match(/^(.+?) played (.+?)(?: from arsenal)?$/);
      if (m) { const n = m[1].trim(); (played[n] = played[n] || []).push(m[2].trim().toLowerCase()); }
    }
    if (headerNames.length < 2) return;
    const myCards = new Set();
    Object.keys(handSnapshots).forEach(k => (handSnapshots[k] || []).forEach(c => myCards.add(String(c).toLowerCase())));
    if (!myCards.size) return;
    const score = n => (played[n] || []).reduce((s, c) => s + (myCards.has(c) ? 1 : 0), 0);
    const ranked = headerNames.slice().sort((a, b) => score(b) - score(a));
    const meName = ranked[0], oppName = ranked.find(n => n !== meName);
    if (meName && score(meName) > score(oppName)) {   // « moi » sans ambiguïté
      meta.myName = meName;
      if (oppName) meta.oppName = oppName;
    }
  }

  // Pseudos lus dans le chatLog BRUT — source SANS AMBIGUÏTÉ, qui prime sur tout
  // le reste (Redux n'a les noms qu'au chargement initial, `initialLoad`, et
  // l'ordre du repli DOM n'est pas garanti : game 2607518, jet de dé hors du log
  // → « me » = pseudo de l'ADVERSAIRE). Talishar colore chaque message selon le
  // point de vue du capteur (WriteLog.php LogForViewer : BLEU = joueur local,
  // ROUGE = adversaire ; spectateur/modo = autre couleur → ignoré) :
  //   · chat : « <span style='font-weight:bold; color:BLEU;'>[badges]Pseudo: </span>… » (SubmitChat.php)
  //   · fin  : « <span style='color:ROUGE;'>Player 2 (Pseudo) won! 🎉</span> » (CoreLogic.php)
  function pseudosFromRawChat(raw) {
    const out = { me: null, opp: null };
    if (!Array.isArray(raw)) return out;
    const strip = x => String(x).replace(/<[^>]+>/g, '').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').trim();
    const put = (color, name) => {
      const n = strip(name), c = color.toLowerCase();
      const side = c === '#128ee5' ? 'me' : c === '#cb0202' ? 'opp' : null;
      if (side && n && n.length <= 40 && !out[side]) out[side] = n;
    };
    for (const e of raw) {
      const s = String(e == null ? '' : e);
      let m = s.match(/^<span style='font-weight:bold; color:(#[0-9a-f]{6});'>(.+?): <\/span>/i);
      if (m) { put(m[1], m[2]); continue; }
      m = s.match(/<span style='color:(#[0-9a-f]{6});'>Player [12] \((.+?)\) won!/i);
      if (m) put(m[1], m[2]);
    }
    if (out.me && out.me === out.opp) out.opp = null;
    return out;
  }
  // Fusion PURE (testée en Node) des pseudos Redux/DOM (`cur`) avec ceux du
  // chatLog brut (`p`, autorité). Un pseudo Redux/DOM contredit par le chatLog
  // n'est pas jeté : les deux seuls noms à l'écran sont les deux joueurs, donc
  // si le chatLog dit « moi » = Ehecalt alors que le DOM avait mis « moi » =
  // winry, winry est l'ADVERSAIRE. Cas réel (game 2654423, v1.31.3) :
  // adversaire muet et perdant → aucune ligne rouge → « opponent » restait
  // « (non capté) » alors que son pseudo avait été lu (au mauvais endroit).
  function mergePseudos(cur, p) {
    let me = (cur && cur.me) || null, opp = (cur && cur.opp) || null;
    const ok = n => !!n && !isPlaceholderName(n);
    if (p.me) {
      if (opp === p.me) opp = (ok(me) && me !== p.me) ? me : null;   // perspective inversée : on échange
      else if (ok(me) && me !== p.me && !ok(opp)) opp = me;           // l'ancien « moi » est l'autre joueur
      me = p.me;
    }
    if (p.opp) {
      if (me === p.opp) me = (ok(opp) && opp !== p.opp) ? opp : null;
      else if (ok(opp) && opp !== p.opp && !ok(me)) me = opp;
      opp = p.opp;
    }
    return { me, opp };
  }
  function reconcileNamesFromRawChat() {
    const src = (Array.isArray(capturedRaw) && capturedRaw.length) ? capturedRaw : lastRawChatLog;
    const r = mergePseudos({ me: meta.myName, opp: meta.oppName }, pseudosFromRawChat(src));
    meta.myName = r.me; meta.oppName = r.opp;
  }

  function logText() {
    reconcileHeroesFromStats();
    reconcileNamesFromHand();
    reconcileNamesFromRawChat();   // en DERNIER : fait autorité
    return '=== Talishar game ' + gameName + ' — ' + new Date().toLocaleString() + ' ===\n\n'
      + captured.join('\n') + '\n'
      + snapshotBlockText('HAND SNAPSHOTS (ta main, captée depuis le DOM — jamais celle de l\'adversaire)', handSnapshots,
          v => v.length ? v.join(', ') : '(vide)')
      + handTimelineBlockText()
      + snapshotBlockText('ARSENAL SNAPSHOTS (ton arsenal, capté depuis le DOM — jamais celui de l\'adversaire)', arsenalSnapshots,
          v => v.length ? v.join(', ') : '(vide)')
      + snapshotBlockText('OPP ARSENAL COUNT (arsenal adverse : NOMBRE de cartes face cachée — le nom reste inconnu)', oppArsenalSnapshots,
          v => String(v == null ? 0 : v))
      + fieldBlockText()
      + fieldTimelineBlockText()
      + graveBlockText()
      + banishBlockText()
      + soulBlockText()
      + heroFormBlockText()
      + equipCounterBlockText()
      + snapshotBlockText('LIFE SNAPSHOTS (vie et taille de deck : toi / adversaire)', lifeSnapshots, lifeLineFmt)
      + metaBlockText()
      + tsBlockText()
      + chainBlockText()
      + endStatsBlockText()
      + rawChatLogBlockText();
  }

  // Combats : attaque/défense EFFECTIVES (buffs compris) lues dans la chaîne de
  // combat Talishar. Une ligne JSON par lien, dans l'ordre du jeu → le lecteur
  // les apparie aux combats du log (par tour + carte). Le lien en cours (non
  // encore figé) est inclus pour ne pas perdre le dernier combat à l'export.
  function chainBlockText() {
    const all = pendingChain ? chainLinks.concat([pendingChain]) : chainLinks;
    if (!all.length) return '';
    return '\n=== COMBAT CHAIN (attaque/défense effectives, buffs compris) ===\n'
      + all.map(l => JSON.stringify(l)).join('\n') + '\n';
  }

  // Journal STRUCTURÉ brut (state.game.chatLog) conservé verbatim, sur une seule
  // ligne JSON. C'est la SOURCE PURE : si un jour la traduction chatLog→texte se
  // trompe (changement Talishar), on peut ré-analyser à partir d'ici sans re-capture.
  function rawChatLogBlockText() {
    // Priorité à l'ACCUMULÉ (partie complète) ; repli sur la dernière fenêtre si
    // l'accumulation n'a jamais tourné (ex. capture 100 % DOM, sans source chatlog).
    const src = (Array.isArray(capturedRaw) && capturedRaw.length) ? capturedRaw : lastRawChatLog;
    if (!Array.isArray(src) || !src.length) return '';
    let json; try { json = JSON.stringify(src); } catch (e) { return ''; }
    return '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' + json + '\n';
  }

  // Bloc JSON des stats officielles Talishar, si captées. Une seule ligne JSON
  // pour rester compatible avec le parsage par blocs (le lecteur fait un
  // JSON.parse du corps du bloc).
  function endStatsBlockText() {
    if (!endStats || !endStats.byPlayer || !Object.keys(endStats.byPlayer).length) return '';
    let json;
    try { json = JSON.stringify(endStats); } catch (e) { return ''; }
    return '\n=== END GAME STATS (Talishar, JSON) ===\n' + json + '\n';
  }
  function flash(msg) { if (counter) { counter.textContent = msg; setTimeout(updateUI, 1500); } }

  function copyLog() {
    navigator.clipboard.writeText(logText())
      .then(() => { flash('Copié ✔'); console.log('[TLG] log copié'); })
      .catch(() => flash('Copie refusée — Alt+Shift+D'));
  }
  function downloadLog() {
    const blob = new Blob([logText()], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
    const a = document.createElement('a');
    a.href = url; a.download = 'talishar_' + gameName + '_' + ts + '.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    flash('Téléchargé ✔');
    console.log('[TLG] log téléchargé');
  }

  // DIAGNOSTIC (mobile-friendly) : décrit la structure du store Redux de Talishar
  // et repère les tableaux qui ressemblent au journal de partie. Sert à savoir si
  // le log est disponible en données STRUCTURÉES (fiable) plutôt que gratté du DOM
  // (fragile face aux re-rendus). Téléchargé en .txt → l'utilisateur l'envoie.
  function reduxDiag() {
    const s = getRootState();
    if (!s) return 'store Redux introuvable (ouvre bien une PARTIE).';
    const g = s.game || {};
    const strip = x => String(x == null ? '' : x).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const zone = (pl, z) => { const a = pl && pl[z]; return Array.isArray(a) ? (a.map(c => c && (c.cardName || c.cardNumber)).filter(Boolean).join(', ') || '(vide)') : '(absent)'; };
    const out = [];
    out.push('STATE keys: ' + Object.keys(s).join(', '));
    out.push('GAME keys: ' + Object.keys(g).join(', '));
    try { out.push('', 'gameInfo: ' + JSON.stringify(g.gameInfo)); } catch (e) { /* ignore */ }
    // chatLog COMPLET, HTML retiré → est-ce le journal (avec tours/dégâts) ?
    if (Array.isArray(g.chatLog)) {
      out.push('', 'CHATLOG (' + g.chatLog.length + ' entrées, HTML retiré):');
      g.chatLog.forEach((e, i) => out.push('  [' + i + '] ' + strip(e)));
      // Dump VERBATIM (HTML NON retiré) des entrées carte (played/blocked/pitched)
      // → pour voir quel identifiant/couleur d'impression y est encodé.
      const rawHits = [];
      g.chatLog.forEach((e, i) => {
        const t = String(e == null ? '' : e);
        if (/\b(played|blocked with|pitched|activated)\b/i.test(strip(t)) && rawHits.length < 6) rawHits.push('  [' + i + '] ' + t);
      });
      if (rawHits.length) out.push('', 'CHATLOG BRUT (verbatim, entrées carte — HTML CONSERVÉ):', ...rawHits);
    } else out.push('', 'chatLog: ABSENT');
    // events structurés (peut contenir les tours / la structure de combat).
    if (g.events !== undefined) { try { out.push('', 'events: ' + JSON.stringify(g.events).slice(0, 1200)); } catch (e) { out.push('', 'events: (non sérialisable)'); } }
    out.push('', 'turnPlayer=' + g.turnPlayer + ' turnPhase=' + g.turnPhase + ' amIActivePlayer=' + g.amIActivePlayer);
    // Mains/arsenals des 2 joueurs → info cachée (main adverse) disponible ?
    ['playerOne', 'playerTwo'].forEach(pk => {
      const pl = g[pk];
      if (!pl) { out.push('', pk + ': absent'); return; }
      out.push('', pk + ' keys: ' + Object.keys(pl).join(', '));
      out.push('  Hand: ' + zone(pl, 'Hand'));
      out.push('  Arsenal: ' + zone(pl, 'Arsenal'));
    });
    // OBJET-CARTE COMPLET : tous les champs d'une carte (y a-t-il attaque/défense/
    // pitch/coût ?). On prend la 1re carte trouvée dans une zone quelconque.
    const firstCard = (() => {
      for (const pk of ['playerOne', 'playerTwo']) {
        const pl = g[pk]; if (!pl) continue;
        for (const z of ['Hand', 'Arsenal', 'Deck', 'Graveyard', 'Banish', 'Permanents']) {
          const a = pl[z]; if (Array.isArray(a) && a.length && typeof a[0] === 'object') return { where: pk + '.' + z, card: a[0] };
        }
      }
      return null;
    })();
    if (firstCard) { try { out.push('', 'CARTE COMPLÈTE (' + firstCard.where + '[0], TOUS les champs):', JSON.stringify(firstCard.card)); } catch (e) {} }
    // ÉQUIPEMENT COMPLET : objets-cartes des 6 slots (HeadEq/ChestEq/… = objets
    // simples, jamais des tableaux → absents du dump « CARTE COMPLÈTE » ci-dessus).
    // C'est ICI que vivent les compteurs d'équipement (charges de Tunic, -1
    // counters…) : sert à confirmer QUEL champ porte la valeur (`counters` attendu
    // vs `lifeCounters`/`defCounters`/`atkCounters`). Dump des 2 joueurs.
    ['playerOne', 'playerTwo'].forEach(pk => {
      const pl = g[pk]; if (!pl) return;
      ['HeadEq', 'ChestEq', 'ArmsEq', 'LegsEq', 'WeaponLEq', 'WeaponREq'].forEach(slot => {
        const c = pl[slot];
        if (c && typeof c === 'object') { try { out.push('', pk + '.' + slot + ': ' + JSON.stringify(c)); } catch (e) {} }
      });
    });
    // CHAÎNE DE COMBAT : c'est là que Talishar affiche la puissance EFFECTIVE
    // (attaque buffée) et la défense. Objectif : voir si atk/def/power y figurent.
    ['activeChainLink', 'oldCombatChain', 'activeLayers', 'combatChain', 'chainLinks'].forEach(k => {
      if (g[k] === undefined) return;
      try { out.push('', k + ': ' + JSON.stringify(g[k]).slice(0, 2000)); } catch (e) { out.push('', k + ': (non sérialisable)'); }
    });
    return out.join('\n');
  }
  function downloadDiag() {
    const txt = '=== TLG REDUX DIAG — grabber v' + VERSION + ' — ' + new Date().toISOString() + ' ===\n\n' + reduxDiag() + '\n';
    const blob = new Blob([txt], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'tlg-diag_' + gameName + '.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    flash('Diagnostic téléchargé ✔');
  }
  function clearLog() {
    if (!confirm('Effacer le log, les snapshots et les métadonnées capturés de cette partie ?')) return;
    captured = []; capturedRaw = []; lastVisibleSig = ''; handSnapshots = {}; handTimeline = []; arsenalSnapshots = {}; oppArsenalSnapshots = {};
    fieldSnapshots = {}; fieldTimeline = []; graveSnapshots = {}; banishSnapshots = {}; soulSnapshots = {}; lifeSnapshots = {}; equipCounterSnapshots = {}; tsBatches = []; meta = {};
    chainLinks = []; pendingChain = null;
    lastTurnKey = null; openingSnapped = false; openingPreAction = false;
    save(); updateUI();
  }

  // ============================================================
  // SYNCHRO DÉPÔT GITHUB (Phase 3)
  // ------------------------------------------------------------
  // Dépose le .txt brut dans data/raw/<id>.txt et met à jour le
  // manifeste data/raw/index.json. Le viewer l'ingère et le parse
  // au chargement (source unique du parseur = talishar-parser.js).
  // L'API GitHub est compatible CORS → simple fetch, aucun GM_*,
  // le script reste en contexte page (capture Redux intacte).
  // Config stockée en localStorage (token limité à ce dépôt).
  // ============================================================
  const SYNC = { owner: 'tlg_sync_owner', repo: 'tlg_sync_repo', branch: 'tlg_sync_branch', token: 'tlg_sync_token', auto: 'tlg_sync_auto' };
  function cfg(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function syncConfigured() { return !!(cfg(SYNC.owner) && cfg(SYNC.repo) && cfg(SYNC.token)); }

  // --- Compte Supabase (option C) : envoi privé via l'Edge Function ingest,
  // authentifié par un CODE D'APPAIRAGE généré dans l'app (pas de token GitHub).
  const SB_INGEST = 'https://alzldgpopmhxnlxafsrl.supabase.co/functions/v1/ingest';
  const SB = { token: 'tlg_sb_token' };
  function sbConfigured() { return !!cfg(SB.token); }
  // Appairage 1-clic : on ouvre l'app (même origine que ta session) qui nous
  // renvoie le code par postMessage. APP_ORIGIN sert à valider l'expéditeur.
  const APP_ORIGIN = 'https://colincamille.github.io';
  const APP_PAIR_URL = APP_ORIGIN + '/Fab-replay/#pair';

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function base64ToUtf8(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function ghHeaders() {
    return { 'Authorization': 'Bearer ' + cfg(SYNC.token), 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  }
  function ghUrl(path) { return 'https://api.github.com/repos/' + cfg(SYNC.owner) + '/' + cfg(SYNC.repo) + path; }

  async function ghDefaultBranch() {
    if (cfg(SYNC.branch)) return cfg(SYNC.branch);
    try { const r = await fetch(ghUrl(''), { headers: ghHeaders() }); if (r.ok) { const j = await r.json(); return j.default_branch || 'main'; } } catch (e) {}
    return 'main';
  }
  // Lit {sha, json} d'un fichier du dépôt ; {sha:null} si absent (404).
  async function ghReadContents(filePath, branch) {
    const r = await fetch(ghUrl('/contents/' + filePath + '?ref=' + encodeURIComponent(branch)), { headers: ghHeaders() });
    if (r.status === 404) return { sha: null, json: null };
    if (!r.ok) throw new Error('lecture ' + filePath + ': HTTP ' + r.status);
    const j = await r.json();
    let json = null;
    try { json = JSON.parse(base64ToUtf8(j.content)); } catch (e) {}
    return { sha: j.sha || null, json: json };
  }
  async function ghPut(filePath, contentText, message, sha, branch) {
    const body = { message: message, content: utf8ToBase64(contentText), branch: branch };
    if (sha) body.sha = sha;
    return fetch(ghUrl('/contents/' + filePath), { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
  }

  // Envoie la partie courante dans le dépôt. silent = pas d'ouverture auto
  // de la config si non configuré (utilisé par l'auto-envoi).
  async function pushGameToRepo(silent) {
    if (!syncConfigured()) {
      if (silent) return;
      configureSync();
      if (!syncConfigured()) { alert('Synchro non configurée : owner, repo ET token sont requis (le token n’a pas été enregistré ?).'); return; }
      // Configuré à l'instant → on enchaîne directement sur l'envoi (pas besoin de recliquer).
    }
    if (!captured.length) { flash('Rien à envoyer'); if (!silent) alert('Aucune ligne de log capturée pour cette partie.'); return; }
    const id = gameName;
    // Garde-fou anti-doublon fantôme : sans numéro de partie dans l'URL
    // (page fermée/périmée, /game/ sans id → gameName === 'unknown'), on
    // refuse d'envoyer. Une telle capture crée un enregistrement « unknown »
    // aux données corrompues qui se ré-injecte à chaque synchro et ne peut
    // pas être supprimé proprement par gameId. En auto (silencieux) on ignore
    // sans bruit ; en manuel on explique.
    if (!id || !/^\d+$/.test(String(id))) {
      if (silent) return;
      flash('Partie sans id — envoi ignoré');
      alert('Impossible d’identifier la partie : aucun numéro dans l’URL Talishar.\n\nOuvre la partie depuis talishar.net/game/play/<numéro> (partie en cours), puis réessaie. Une page fermée ou le lobby ne permettent pas un envoi fiable.');
      return;
    }
    const text = logText();
    flash('Envoi au dépôt…');
    console.log('[TLG] envoi: début — partie ' + id + ', dépôt ' + cfg(SYNC.owner) + '/' + cfg(SYNC.repo));
    try {
      const branch = await ghDefaultBranch();
      console.log('[TLG] envoi: branche = ' + branch);

      // 1. Dépose (ou écrase) le .txt brut.
      const rawPath = 'data/raw/' + id + '.txt';
      const existing = await ghReadContents(rawPath, branch);
      const rawRes = await ghPut(rawPath, text, 'grabber: log ' + id, existing.sha, branch);
      if (!rawRes.ok) throw new Error('dépôt du log: HTTP ' + rawRes.status + ' ' + (await rawRes.text().catch(() => '')).slice(0, 160));
      console.log('[TLG] envoi: log brut déposé (HTTP ' + rawRes.status + ')');

      // 2. Met à jour le manifeste (read-modify-write, retry sur conflit 409).
      const idxPath = 'data/raw/index.json';
      for (let attempt = 0; attempt < 3; attempt++) {
        const cur = await ghReadContents(idxPath, branch);
        const arr = Array.isArray(cur.json) ? cur.json : ((cur.json && cur.json.raw) || []);
        const rest = arr.filter(e => String((e && (e.gameId || e.id)) || e) !== String(id));
        rest.push({ gameId: id, uploadedAt: new Date().toISOString(), me: meta.myName || null, opponent: meta.oppName || null, oppHero: meta.oppHero || null, format: meta.format || null });
        const idxRes = await ghPut(idxPath, JSON.stringify(rest), 'grabber: index +' + id, cur.sha, branch);
        if (idxRes.ok) { flash('Envoyé au dépôt ✔'); console.log('[TLG] partie ' + id + ' envoyée au dépôt'); return; }
        if (idxRes.status === 409 && attempt < 2) continue;
        throw new Error('mise à jour index: HTTP ' + idxRes.status);
      }
    } catch (e) {
      console.error('[TLG] envoi dépôt échoué:', e);
      flash('Envoi échoué (voir console)');
      if (!silent) alert('Envoi au dépôt échoué : ' + e.message
        + '\n\n(Si « Failed to fetch », c’est probablement la CSP de Talishar qui bloque l’appel — dis-le-moi, je passe le grabber en GM_xmlhttpRequest.)');
    }
  }

  // Envoi de la partie vers le COMPTE (Supabase) via l'Edge Function ingest.
  // Authentifié par le code d'appairage. Coexiste avec l'envoi GitHub le temps
  // de la transition.
  async function pushGameToSupabase(silent) {
    if (!sbConfigured()) { if (silent) return; configurePairing(); if (!sbConfigured()) return; }
    // Refus explicite si on regarde la partie en spectateur (le gate de tick a déjà
    // vidé `captured`, mais on rend le refus clair et on couvre un éventuel résidu).
    if (isSpectating()) {
      if (!silent) alert('Tu es SPECTATEUR de cette partie — envoi désactivé (elle n’est pas à toi et fausserait tes stats).');
      return;
    }
    if (!captured.length) { if (!silent) alert('Aucune ligne de log capturée pour cette partie.'); return; }
    const badCapture = captureQuality();
    if (badCapture.length) {
      captureIssues = badCapture;
      flash('Capture incomplète — envoi bloqué');
      if (!silent) {
        alert('Capture incomplète : la partie n’a pas pu être lue proprement (souvent l’écran replay/résumé Talishar). '
          + 'Envoi au compte bloqué pour ne pas polluer tes stats.\n\n' + badCapture.join('\n')
          + '\n\n👉 Clique sur ⬇ Log brut pour télécharger le .txt et envoie-le au mainteneur — ça l’aide à corriger le grabber.');
      }
      return;
    }
    const id = gameName;
    if (!id || !/^\d+$/.test(String(id))) {
      if (silent) return;
      flash('Partie sans id — envoi ignoré');
      alert('Impossible d’identifier la partie (aucun numéro dans l’URL Talishar). Ouvre la partie depuis talishar.net/game/play/<numéro> puis réessaie.');
      return;
    }
    flash('Envoi au compte…');
    try {
      const res = await fetch(SB_INGEST, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          device_token: cfg(SB.token),
          game_id: String(id),
          raw: logText(),
          my_hero: meta.myHero || null,     // MON héros (symétrique de opp_hero) — source du dashboard
          opp_hero: meta.oppHero || null,
          format: meta.format || null,
          captured_at: meta.capturedAt || new Date().toISOString()
        })
      });
      if (res.ok) { flash('Envoyé au compte ✔'); console.log('[TLG] partie ' + id + ' envoyée au compte'); return; }
      const t = await res.text().catch(() => '');
      throw new Error('HTTP ' + res.status + ' ' + t.slice(0, 180));
    } catch (e) {
      console.error('[TLG] envoi compte échoué:', e);
      flash('Envoi compte échoué');
      if (!silent) alert('Envoi au compte échoué : ' + e.message
        + '\n\nVérifie que : (1) l’Edge Function « ingest » est déployée avec JWT verification désactivée, (2) le code d’appairage est correct (régénère-le dans l’app → 🔗 Connecter le grabber).');
    }
  }

  // Appairage 1-CLIC : ouvre l'app en pop-up (elle partage ta session) → elle
  // génère un code et nous le renvoie par postMessage. Aucun copier-coller. Si
  // la pop-up est bloquée, on retombe sur la saisie manuelle du code.
  function pairOneClick() {
    let popup = null, done = false;
    const onMsg = (e) => {
      if (e.origin !== APP_ORIGIN) return;
      const t = e.data && e.data.fabPairToken;
      if (!t) return;
      done = true;
      try { localStorage.setItem(SB.token, String(t)); } catch (err) {}
      window.removeEventListener('message', onMsg);
      try { popup && popup.close(); } catch (err) {}
      flash('Compte connecté ✔ (envoi auto activé)');
      updateUI();
    };
    window.addEventListener('message', onMsg);
    popup = window.open(APP_PAIR_URL, 'fabPair', 'width=460,height=640');
    if (!popup) { window.removeEventListener('message', onMsg); return configurePairing(); }   // bloqué → repli collage
    flash('Fenêtre d’appairage ouverte…');
    setTimeout(() => {   // filet : si rien reçu, on nettoie et on propose le collage
      if (done || sbConfigured()) return;
      window.removeEventListener('message', onMsg);
      if (confirm('Appairage non reçu (fenêtre fermée ou non connecté ?).\n\nOK = coller le code à la main · Annuler = abandonner.')) configurePairing();
    }, 90000);
  }

  // Appairage MANUEL (repli) : coller le code généré dans l'app.
  function configurePairing() {
    const has = !!cfg(SB.token);
    const code = prompt('Colle le CODE D’APPAIRAGE de ton compte.\n\nGénère-le dans l’app (une fois connecté) : bouton « 🔗 Connecter le grabber ».'
      + (has ? '\n\n(Un code est déjà enregistré — laisse vide pour le garder.)' : ''), '');
    if (code == null) return;
    if (code.trim()) { try { localStorage.setItem(SB.token, code.trim()); } catch (e) {} }
    // Appairer = vouloir l'envoi auto : le compte est toujours envoyé en fin de
    // partie (pas de drapeau à gérer ici). Le bouton 🔗 Compte reste dispo pour
    // un envoi manuel immédiat.
    flash(sbConfigured() ? 'Compte connecté ✔ (envoi auto activé)' : 'Code manquant');
    updateUI();
  }

  function configureSync() {
    const owner = prompt('Propriétaire du dépôt GitHub (ex : colincamille) :', cfg(SYNC.owner));
    if (owner == null) return;
    const repo = prompt('Nom du dépôt (ex : fab-replay) :', cfg(SYNC.repo) || 'fab-replay');
    if (repo == null) return;
    const hasTok = !!cfg(SYNC.token);
    const token = prompt('Token GitHub « fine-grained » (Contents = Read and write, limité à ce dépôt).'
      + (hasTok ? '\n(Un token est déjà enregistré — laisse vide pour le conserver.)' : ''), '');
    if (token == null) return;   // Annuler = ne rien changer
    try {
      localStorage.setItem(SYNC.owner, owner.trim());
      localStorage.setItem(SYNC.repo, repo.trim());
      if (token.trim()) localStorage.setItem(SYNC.token, token.trim());
    } catch (e) {}
    const auto = confirm('Envoyer AUTOMATIQUEMENT la partie à l’ouverture du Game Summary de fin ?\n\nOK = auto · Annuler = manuel (bouton ☁ ou Alt+Shift+S)');
    try { localStorage.setItem(SYNC.auto, auto ? '1' : '0'); } catch (e) {}
    console.log('[TLG] config synchro:', { owner: cfg(SYNC.owner), repo: cfg(SYNC.repo), tokenPresent: !!cfg(SYNC.token), auto: cfg(SYNC.auto) });
    if (!syncConfigured()) alert('Config incomplète : le token n’a pas été enregistré. Reclique ⚙ et colle bien le token.');
    flash(syncConfigured() ? 'Synchro configurée ✔' : 'Config incomplète (token ?)');
    updateUI();
  }

  // ============ Raccourcis clavier ============
  window.addEventListener('keydown', (e) => {
    if (!e.altKey || !e.shiftKey) return;
    const k = e.key.toLowerCase();
    if (k === 'd') { e.preventDefault(); downloadLog(); }
    else if (k === 'c') { e.preventDefault(); copyLog(); }
    else if (k === 's') { e.preventDefault(); pushGameToSupabase(false); }
    else if (k === 'x') { e.preventDefault(); setCollapsed(!collapsed); }
  }, true);

  // ============ Décommissionnement (v2.0.0) ============
  const RETIRED = true;
  const REPLAY_GRABBER_URL = 'https://raw.githubusercontent.com/ColinCamille/Fab-replay/main/talishar-replay-grabber.user.js';
  function retiredNotice() {
    try { if (localStorage.getItem('tlg_retired_dismissed') === VERSION) return; } catch (e) { /* stockage bloqué */ }
    const box = document.createElement('div');
    box.id = 'tlg-retired';
    box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;max-width:330px;font:12px/1.4 system-ui,sans-serif;'
      + 'background:rgba(20,22,28,.94);color:#e8eaef;border:1px solid #c9a227;border-radius:6px;padding:8px 10px;';
    box.innerHTML = '<b>Talishar Log Grabber : remplacé</b><br>Fab-replay crée maintenant tes parties depuis le replay officiel Talishar. '
      + 'Installe le <a href="' + REPLAY_GRABBER_URL + '" target="_blank" style="color:#e0b44c">grabber de replays</a> '
      + '(ton appairage est conservé), puis désinstalle ce script.<br><button style="margin-top:6px;font:11px system-ui;cursor:pointer">OK, compris</button>';
    box.querySelector('button').onclick = () => { try { localStorage.setItem('tlg_retired_dismissed', VERSION); } catch (e) { /* idem */ } box.remove(); };
    for (const [k, v] of [['visibility', 'visible'], ['display', 'block'], ['opacity', '1'], ['pointer-events', 'auto']]) box.style.setProperty(k, v, 'important');
    document.documentElement.appendChild(box);   // hors de <body>, que Talishar neutralise
  }

  // ============ Démarrage ============
  gameName = currentGameName();
  // Ménage AVANT tout : orphelines, parties anciennes, plafond en octets. Fait à
  // CHAQUE chargement de page talishar.net (même hors partie : accueil,
  // deckbuilder…) → un utilisateur dont le localStorage est déjà saturé par nos
  // vieilles clés est débloqué immédiatement, sans attendre une nouvelle partie.
  sweepOrphanKeys();
  purgeOldGames(KEEP_RECENT_GAMES);
  enforceBudget(false);

  // v2.0.0 — DÉCOMMISSIONNÉ : Fab-replay crée désormais chaque partie depuis son
  // replay OFFICIEL Talishar (grabber de replays, plus complet). On ne capte et
  // n'envoie plus rien (sinon doublons) ; le ménage ci-dessus reste fait. Le code
  // d'appairage (tlg_sb_token) est GARDÉ : le grabber de replays le réutilise.
  // Un bandeau (refermable) invite à installer le nouveau grabber et retirer celui-ci.
  if (RETIRED) { retiredNotice(); return; }
  loadExisting();
  ensureUI();

  try {
    const obs = new MutationObserver(() => {
      const root = document.documentElement || document.body;
      if (ui && ui.parentNode !== root) ensureUI();
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) { console.error('[TLG] observer KO:', e); }

  setInterval(tick, POLL_MS);
})();

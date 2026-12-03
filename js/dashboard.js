/* ============================================================
 * DASHBOARD — tableau de bord multi-parties.
 * ------------------------------------------------------------
 * Deux parties nettement séparées :
 *   1. Un CŒUR D'AGRÉGATION pur (aggregate) — aucune dépendance
 *      au DOM, exportable en Node → testé unitairement.
 *   2. Une couche de RENDU (mount/refresh) qui lit les filtres,
 *      appelle aggregate et peint les sections.
 *
 * Toutes les agrégations sont dérivées du record parsé (voir §7
 * de la passation). On travaille sur des « entrées » de la DB :
 *   { gameId, record, ... }  (voir js/db.js)
 * ============================================================ */
(function (root) {
  'use strict';

  const norm = s => {
    if (root.TalisharParser && root.TalisharParser.normName) return root.TalisharParser.normName(s);
    return String(s || '').trim().toLowerCase();
  };

  // Clé de RECHERCHE (historique, cartes) : minuscules, sans accents, lettres
  // nordiques translittérées (« Vetreidi » trouve « Jarl Vetreiði »).
  const searchKey = s => String(s == null ? '' : s).toLowerCase()
    .replace(/ð/g, 'd').replace(/þ/g, 'th').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ø/g, 'o').replace(/ß/g, 'ss').replace(/ł/g, 'l')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();

  // ---------- Extracteurs élémentaires ----------

  // Issue de la partie du point de vue du joueur local : true/false/null.
  // result.iWon fait autorité ; à défaut on retombe sur endStats.me.won.
  function outcome(rec) {
    if (rec.result && rec.result.iWon != null) return !!rec.result.iWon;
    if (rec.endStats && rec.endStats.me && rec.endStats.me.won != null) return !!rec.endStats.me.won;
    return null;
  }
  // Nulle (« Offer/Claim Draw ») : outcome() reste null → exclue du winrate
  // comme une partie non décidée, mais affichée « Nul » (pas « En cours »).
  function isDraw(rec) {
    return !!((rec.result && rec.result.draw) || (rec.endStats && rec.endStats.me && rec.endStats.me.draw));
  }
  function isVsAI(rec) { return rec.vsAI === true; }
  // Un même héros arrive sous plusieurs orthographes : nom officiel (« Ser
  // Boltyn, Breaker of Dawn ») ou libellé reconstruit depuis l'id par le
  // grabber (« Ser Boltyn Breaker Of Dawn »). On les fusionne par clé
  // (minuscules, sans ponctuation) et on affiche la variante officielle
  // (avec virgule, sinon la plus fréquente) → une seule ligne par MU.
  const heroKey = n => String(n).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  let _heroCanon = {};
  function setHeroCanon(entries) {
    const variants = {};
    (entries || []).forEach(e => {
      const p = e && e.record && e.record.players;
      if (!p) return;
      [p.me && p.me.hero, p.opp && p.opp.hero].forEach(n => {
        if (!n) return;
        const v = variants[heroKey(n)] = variants[heroKey(n)] || {};
        v[n] = (v[n] || 0) + 1;
      });
    });
    _heroCanon = {};
    Object.keys(variants).forEach(k => {
      _heroCanon[k] = Object.keys(variants[k]).sort((a, b) =>
        (b.indexOf(',') >= 0) - (a.indexOf(',') >= 0) || variants[k][b] - variants[k][a] || a.localeCompare(b))[0];
    });
  }
  const canonHero = n => n ? (_heroCanon[heroKey(n)] || n) : null;
  function oppHeroOf(rec) { return canonHero(rec.players && rec.players.opp && rec.players.opp.hero); }
  function myHeroOf(rec) { return canonHero(rec.players && rec.players.me && rec.players.me.hero); }
  // Axe temporel : capturedAt (ISO, triable) prioritaire, sinon parsedAt.
  function dateOf(rec) {
    const src = rec.source || {};
    return src.capturedAt || src.parsedAt || null;
  }
  function firstPlayerOf(rec) {
    if (rec.endStats && rec.endStats.me && rec.endStats.me.firstPlayer != null) return !!rec.endStats.me.firstPlayer;
    return null;
  }

  // Instants « cyclés » par un pouvoir de héros de défausse (Oscilio, Constella
  // Intelligence : défausser un instant de la main pour piocher). Sur MES tours,
  // une activation de MA carte-héros (« <moi> activated Oscilio[, Constella…] »)
  // suivie d'un « Card chosen: <instant> » = l'instant DÉFAUSSÉ pour piocher.
  // Détection PURE depuis le log parsé (source de vérité), même motif que celui
  // déjà exploité par la vue Table (js/boardreplay.js). Renvoie
  // { normNom: { name, cycled } }. Générique : un héros sans ce pouvoir ne
  // produit jamais ce motif → {} (donc colonne masquée hors Oscilio).
  // Matching carte↔héros tolérant au préfixe : couvre Oscilio blitz (« Oscilio »)
  // et Constellation adulte (« Oscilio, Constella Intelligence »), dont le
  // CardName loggé peut différer du libellé de héros selon la version jouée.
  function heroCardMatch(cardName, heroName) {
    // Virgule traitée comme une frontière de mot : « Oscilio » (forme blitz)
    // doit préfixer « Oscilio, Constella Intelligence » (forme adulte).
    const clean = s => norm(s).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
    const a = clean(cardName), b = clean(heroName);
    if (!a || !b) return false;
    return a === b || (b + ' ').indexOf(a + ' ') === 0 || (a + ' ').indexOf(b + ' ') === 0;
  }
  function countHeroPowerCycles(rec) {
    const out = {};
    const myName = rec.myName, myHero = myHeroOf(rec);
    if (!myName || !myHero || !Array.isArray(rec.turns)) return out;
    rec.turns.forEach(t => {
      const evs = t.events || [];
      for (let i = 0; i < evs.length; i++) {
        const e = evs[i];
        if (e.type !== 'activated' || e.player !== myName || !heroCardMatch(e.card, myHero)) continue;
        // La carte choisie (défaussée) suit l'activation, avant toute prochaine
        // ACTION (played/activated/pitched/blocked). Cf. boardreplay ligne ~716.
        for (let j = i + 1; j < evs.length; j++) {
          const f = evs[j];
          if (f.type === 'played' || f.type === 'activated' || f.type === 'pitched' || f.type === 'blocked') break;
          if (f.type === 'cardChosen' && f.card) {
            const key = norm(f.card);
            const agg = out[key] || (out[key] = { name: f.card, cycled: 0 });
            agg.cycled++;
            break;
          }
        }
      }
    });
    return out;
  }

  // Clé de comparaison d'un tag (insensible à la casse/espaces).
  const tagKey = t => String(t == null ? '' : t).trim().toLowerCase();
  function entryTags(e) { return Array.isArray(e && e.tags) ? e.tags : []; }
  function entryHasTag(e, tag) {
    if (!tag) return true;
    const k = tagKey(tag);
    return entryTags(e).some(t => tagKey(t) === k);
  }

  function passesFilters(rec, f) {
    if (!f.includeAI && isVsAI(rec)) return false;
    if (f.format && (rec.format || null) !== f.format) return false;
    if (f.myHero && myHeroOf(rec) !== f.myHero) return false;
    if (f.oppHero && oppHeroOf(rec) !== f.oppHero) return false;
    if (f.period && f.period !== 'all') {
      const d = dateOf(rec);
      if (!d) return false;
      const days = { '7d': 7, '30d': 30, '90d': 90 }[f.period];
      if (days) {
        const t = Date.parse(d);
        if (!isFinite(t)) return false;
        if (Date.now() - t > days * 86400000) return false;
      }
    }
    return true;
  }

  function winrate(wins, decided) { return decided > 0 ? Math.round(wins / decided * 100) : null; }

  // Moyenne glissante (pure) : items = [{ date, o }] en ordre chrono, o = true/
  // false/null (null = non décidée, ignorée). Un point par partie décidée :
  // winrate des `win` dernières décidées (moins au début : fenêtre = n).
  const TREND_WINDOW = 20;
  function rollingTrend(items, win) {
    const res = [], last = [];
    let n = 0, w = 0;
    (items || []).forEach(it => {
      if (it.o == null) return;
      n++; last.push(it.o ? 1 : 0); if (it.o) w++;
      if (last.length > win) w -= last.shift();
      res.push({ date: it.date, winrate: Math.round(w / last.length * 100), n, window: last.length, wins: w });
    });
    return res;
  }

  // Libellés lisibles des formats Talishar (codes bruts du serveur). Un code
  // inconnu est renvoyé tel quel (jamais de libellé inventé).
  // Table reprise de Talishar-FE (src/utils/formatUtils.ts, getReadableFormatName),
  // traduite en français.
  const FORMAT_LABELS = {
    cc: 'Classic Constructed', compcc: 'CC compétitif', futurecc: 'CC futur', opencc: 'CC ouvert', openformatcc: 'CC ouvert',
    blitz: 'Blitz', compblitz: 'Blitz compétitif', openblitz: 'Blitz ouvert', openformatblitz: 'Blitz ouvert',
    sage: 'Silver Age', compsage: 'Silver Age compétitif', futuresage: 'Silver Age futur', openformatsage: 'Silver Age ouvert',
    llcc: 'Living Legend', compllcc: 'Living Legend compétitif', futurell: 'Living Legend futur', openllcc: 'Living Legend ouvert', openformatllcc: 'Living Legend ouvert',
    commoner: 'Commoner', gage: 'Golden Age', clash: 'Clash', draft: 'Draft', sealed: 'Scellé', precon: 'Decks préconstruits', open: 'Ouvert'
  };
  function formatLabel(code) {
    if (code == null || code === '') return '';
    const k = String(code).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(FORMAT_LABELS, k) ? FORMAT_LABELS[k] : String(code);
  }

  // ---------- Cœur d'agrégation ----------
  // entries : [{ gameId, record }] ; filters : { includeAI, format, oppHero, period }
  function aggregate(entries, filters) {
    setHeroCanon(entries);
    const f = Object.assign({ includeAI: false, format: null, myHero: null, oppHero: null, period: 'all', tag: null }, filters || {});

    // Parties mal analysées (health.ok=false côté parseur — ex. capture
    // dégradée où l'adversaire/les tours ne se résolvent pas) : on les exclut
    // de TOUTE agrégation (facettes comprises), sinon un log corrompu fausse
    // le winrate/matchups avec un faux héros adverse et un « tour » géant.
    // Elles restent listées à part (excluded) pour être visibles, ouvrables et
    // supprimables depuis le tableau de bord, avec la raison (health.issues).
    const isBad = e => !!(e.record && e.record.health && e.record.health.ok === false);
    const excluded = entries.filter(isBad).map(e => ({ gameId: e.gameId, entry: e, record: e.record, issues: (e.record.health.issues || []).slice() }))
      .sort((a, b) => (Date.parse(dateOf(b.record) || '') || 0) - (Date.parse(dateOf(a.record) || '') || 0));
    entries = entries.filter(e => !isBad(e));

    // Facettes (listes de valeurs) calculées sur TOUT, pour peupler les filtres.
    const formats = new Set(), oppHeroes = new Set(), myHeroes = new Set();
    const tagMap = new Map();   // clé insensible à la casse → 1ʳᵉ graphie vue
    entries.forEach(e => {
      if (e.record.format) formats.add(e.record.format);
      const oh = oppHeroOf(e.record); if (oh) oppHeroes.add(oh);
      const mh = myHeroOf(e.record); if (mh) myHeroes.add(mh);
      entryTags(e).forEach(t => { const k = tagKey(t); if (k && !tagMap.has(k)) tagMap.set(k, t); });
    });

    const kept = entries.filter(e => passesFilters(e.record, f) && entryHasTag(e, f.tag));

    // Tri chronologique (ancien → récent) pour la tendance ;
    // l'affichage de la liste se fait ensuite en ordre inverse.
    kept.sort((a, b) => {
      const da = Date.parse(dateOf(a.record) || '') || 0;
      const db = Date.parse(dateOf(b.record) || '') || 0;
      return da - db;
    });

    // Global
    let wins = 0, decided = 0;
    kept.forEach(e => { const o = outcome(e.record); if (o != null) { decided++; if (o) wins++; } });

    // Accumulateur héros → { games, wins, decided, first/second }, chaque entrée
    // portant aussi le détail 1er vs 2e joueur (pour l'avantage d'initiative).
    function heroBreakdown(heroPick) {
      const map = {};
      kept.forEach(e => {
        const hero = heroPick(e.record) || '(inconnu)';
        const o = outcome(e.record);
        const fp = firstPlayerOf(e.record);
        const m = map[hero] || (map[hero] = { hero, games: 0, wins: 0, decided: 0, lastPlayed: 0, first: { games: 0, wins: 0 }, second: { games: 0, wins: 0 } });
        m.games++;
        // Date de la partie la plus récente avec ce héros (tri « récemment joué »).
        const ts = Date.parse(dateOf(e.record) || '') || 0;
        if (ts > m.lastPlayed) m.lastPlayed = ts;
        if (o != null) {
          m.decided++; if (o) m.wins++;
          if (fp != null) { const s = fp ? m.first : m.second; s.games++; if (o) s.wins++; }
        }
      });
      return Object.values(map)
        .map(m => ({
          hero: m.hero, games: m.games, wins: m.wins, losses: m.decided - m.wins, decided: m.decided, winrate: winrate(m.wins, m.decided),
          lastPlayed: m.lastPlayed || null,
          first: { games: m.first.games, wins: m.first.wins, winrate: winrate(m.first.wins, m.first.games) },
          second: { games: m.second.games, wins: m.second.wins, winrate: winrate(m.second.wins, m.second.games) }
        }))
        .sort((a, b) => b.games - a.games || (b.winrate || 0) - (a.winrate || 0));
    }

    // Par matchup (héros adverse) et par héros joué (« tes decks »).
    const byMatchup = heroBreakdown(oppHeroOf);
    const byMyHero = heroBreakdown(myHeroOf);

    // Meilleurs / pires matchups : on classe par winrate, en excluant les héros
    // inconnus et en exigeant un minimum de parties décidées pour éviter le
    // bruit d'un 1-0 ou 0-1. Le seuil s'abaisse à 1 s'il n'y a pas assez de
    // données, pour toujours montrer quelque chose d'utile.
    // IMPORTANT : « meilleurs » = winrate > 50 % SEULEMENT, « pires » = < 50 %
    // seulement. Un matchup gagné (p.ex. 100 %) ne doit jamais tomber côté
    // « pires » sous prétexte qu'il est un peu moins bon que les autres ; les
    // matchups à exactement 50 % n'apparaissent dans aucune des deux colonnes.
    const rankable0 = byMatchup.filter(m => m.hero !== '(inconnu)' && m.winrate != null);
    const minGames = rankable0.some(m => m.decided >= 2) ? 2 : 1;
    const rankable = rankable0.filter(m => m.decided >= minGames);
    const bestMatchups = rankable.filter(m => m.winrate > 50)
      .sort((a, b) => b.winrate - a.winrate || b.decided - a.decided).slice(0, 5);
    const worstMatchups = rankable.filter(m => m.winrate < 50)
      .sort((a, b) => a.winrate - b.winrate || b.decided - a.decided).slice(0, 5);

    // 1er vs 2e joueur
    const fs = { first: { games: 0, wins: 0 }, second: { games: 0, wins: 0 } };
    kept.forEach(e => {
      const fp = firstPlayerOf(e.record);
      const o = outcome(e.record);
      if (fp == null || o == null) return;
      const slot = fp ? fs.first : fs.second;
      slot.games++; if (o) slot.wins++;
    });
    const firstSecond = {
      first: { games: fs.first.games, wins: fs.first.wins, winrate: winrate(fs.first.wins, fs.first.games) },
      second: { games: fs.second.games, wins: fs.second.wins, winrate: winrate(fs.second.wins, fs.second.games) }
    };

    // Tendance : winrate en MOYENNE GLISSANTE sur les TREND_WINDOW dernières
    // parties décidées (ordre chrono). Le cumul s'aplatissait avec le volume
    // (≈ 70 % stable alors que les 20 dernières étaient à 45 %). Tant qu'il y a
    // moins de TREND_WINDOW parties, chaque point couvre toutes les parties
    // depuis le début (fenêtre = n) — l'UI l'indique (point.window).
    const trend = rollingTrend(kept.map(e => ({ date: dateOf(e.record), o: outcome(e.record) })), TREND_WINDOW);

    // Performance des cartes agrégée (endStats.me.cards sommé sur toutes les parties)
    const cardMap = {};
    const num = v => Number(v) || 0;   // défensif : d'anciennes parties peuvent avoir des compteurs en string
    kept.forEach(e => {
      const cards = (e.record.endStats && e.record.endStats.me && e.record.endStats.me.cards) || [];
      const o = outcome(e.record);
      const seenThisGame = new Set();  // une carte ne compte qu'une fois par partie
      cards.forEach(c => {
        const key = norm(c.name);
        const agg = cardMap[key] || (cardMap[key] = { name: c.name, played: 0, blocked: 0, pitched: 0, discarded: 0, timesHit: 0, cycled: 0, charged: 0, games: 0, gamesWon: 0, gamesLost: 0 });
        agg.played += num(c.played); agg.blocked += num(c.blocked); agg.pitched += num(c.pitched);
        agg.discarded += num(c.discarded); agg.timesHit += num(c.timesHit); agg.charged += num(c.charged);
        if (!seenThisGame.has(key)) {
          agg.games++;
          if (o === true) agg.gamesWon++; else if (o === false) agg.gamesLost++;
          seenThisGame.add(key);
        }
      });
      // Instants cyclés par le pouvoir de héros (Oscilio). Un instant TOUJOURS
      // cyclé peut être absent de endStats.me.cards (jamais joué) → on crée
      // l'entrée au besoin pour ne pas perdre le compteur.
      const cyc = countHeroPowerCycles(e.record);
      Object.keys(cyc).forEach(key => {
        const c = cyc[key];
        const agg = cardMap[key] || (cardMap[key] = { name: c.name, played: 0, blocked: 0, pitched: 0, discarded: 0, timesHit: 0, cycled: 0, charged: 0, games: 0, gamesWon: 0, gamesLost: 0 });
        agg.cycled += c.cycled;
        if (!seenThisGame.has(key)) {
          agg.games++;
          if (o === true) agg.gamesWon++; else if (o === false) agg.gamesLost++;
          seenThisGame.add(key);
        }
      });
    });
    const cardPerf = Object.values(cardMap).sort((a, b) => b.played - a.played);

    // Winrate par carte : pour chaque carte présente dans au moins une partie
    // décidée, winrate des parties où elle était DANS LE DECK (cardResults de
    // Talishar = toute la liste de départ, même jamais piochée — cf.
    // replay2raw.js, port de PopulateCardStatResults). Trié par winrate (les
    // « cartes qui gagnent » en tête), avec un seuil dynamique de parties
    // décidées pour limiter le bruit statistique.
    const cwlAll = cardPerf.map(c => {
      const dec = c.gamesWon + c.gamesLost;
      return { name: c.name, gamesWon: c.gamesWon, gamesLost: c.gamesLost, decided: dec, winrate: winrate(c.gamesWon, dec) };
    }).filter(c => c.decided > 0);
    const cwlMin = cwlAll.some(c => c.decided >= 3) ? 3 : (cwlAll.some(c => c.decided >= 2) ? 2 : 1);
    // Liste COMPLÈTE triée (le filtrage par seuil est laissé à l'UI).
    const cardWinLossAll = cwlAll.slice().sort((a, b) => b.winrate - a.winrate || b.decided - a.decided || a.name.localeCompare(b.name));
    const cardWinLoss = cardWinLossAll.filter(c => c.decided >= cwlMin);

    // Moyennes offensives : moyenne des moyennes/totaux Talishar sur les
    // parties qui ont un bloc de stats officielles.
    const offRecs = kept.map(e => e.record.endStats && e.record.endStats.me).filter(Boolean);
    const avgOf = (arr, pick) => {
      const vals = arr.map(pick).map(Number).filter(v => isFinite(v));
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    };
    const round1 = v => v == null ? null : Math.round(v * 10) / 10;
    const offAverages = offRecs.length ? {
      games: offRecs.length,
      dealtPerTurn: round1(avgOf(offRecs, o => o.averages && o.averages.dealtPerTurn)),
      threatenedPerTurn: round1(avgOf(offRecs, o => o.averages && o.averages.threatenedPerTurn)),
      threatenedPerCard: round1(avgOf(offRecs, o => o.averages && o.averages.threatenedPerCard)),
      value: round1(avgOf(offRecs, o => o.averages && o.averages.value)),
      dealt: round1(avgOf(offRecs, o => o.totals && o.totals.dealt)),
      threatened: round1(avgOf(offRecs, o => o.totals && o.totals.threatened)),
      blocked: round1(avgOf(offRecs, o => o.totals && o.totals.blocked))
    } : null;

    return {
      filters: f,
      facets: { formats: Array.from(formats).sort(), myHeroes: Array.from(myHeroes).sort(), oppHeroes: Array.from(oppHeroes).sort(), tags: Array.from(tagMap.values()).sort((a, b) => a.localeCompare(b)) },
      kept,                                   // ordre chrono (ancien → récent)
      global: { games: kept.length, decided, wins, losses: decided - wins, winrate: winrate(wins, decided) },
      byMatchup, byMyHero, firstSecond, bestMatchups, worstMatchups, cardWinLoss, cardWinLossAll, cwlMin, trend, trendWindow: TREND_WINDOW, cardPerf, offAverages,
      excluded                                // parties mal analysées (hors stats), récentes d'abord
    };
  }

  // ============================================================
  // RENDU (navigateur uniquement) — tableau de bord héros-centré.
  // Tout le DOM est construit dans #dashboardBody ; le CSS est scopé
  // sous #dashboardBody pour ne jamais entrer en collision avec le
  // reste de l'app (replay, header…).
  // ============================================================
  let _entries = [], _onOpen = null, _onDelete = null, _onDeleteMany = null, _onMeta = null, _built = false, _A = null, _L = null, _trendGeom = null;
  // Lecture seule (vue « parties d'un ami ») : masque favori / tags / suppression.
  let _readOnly = false;
  const DEFAULT_ACCENT = '#c9a227';
  const state = {
    hero: null, format: '', opp: '', period: 'all', includeAI: false, tag: '',
    tab: 'stats', sub: 'overview', res: 'all', fav: false, q: '',
    cardQ: '', cardMode: 'total', cardCap: 20, cardSort: { key: 'played', dir: 'desc' }, cwlMin: 3,
    muSort: 'games', badOpen: false,
    // Historique chargé par tranches (18 000 px sur iPhone d'un coup) ; remis à
    // HIST_PAGE quand les filtres changent (histKey).
    histLimit: 40, histKey: '',
    // Mode sélection de l'historique (suppression multiple) : ids cochés + ancre du Maj+clic.
    selMode: false, sel: new Set(), selAnchor: null
  };
  const CARD_COLS = [
    { key: 'name', label: 'Carte' },
    { key: 'games', label: 'Parties', count: true, tip: 'Parties où la carte était dans ton deck (jouée ou non)' },
    { key: 'played', label: 'Jouée' },
    { key: 'blocked', label: 'Défense', tip: 'Fois utilisée pour bloquer' },
    { key: 'pitched', label: 'Pitch' },
    { key: 'cycled', label: 'Cyclée', tip: 'Instant défaussé via le pouvoir de héros (Oscilio) pour piocher' },
    { key: 'charged', label: 'Soul', tip: 'Fois où la carte a été chargée depuis la main, donc envoyée dans la soul (Ser Boltyn, Breaker of Dawn…)' },
    { key: 'timesHit', label: 'Coups', hit: true, tip: 'Coups portés (attaque non bloquée)' }
  ];
  const MUTED = '<span class="muted">·</span>';

  const D = (typeof document !== 'undefined') ? document : null;
  const esc2 = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const wrCls = w => w == null ? '' : (w >= 55 ? 'good' : (w <= 45 ? 'bad' : 'mid'));
  function hexA(hex, a) { const n = parseInt(hex.slice(1), 16); return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')'; }
  function hexRgb(hex) { const n = parseInt(hex.slice(1), 16); return (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255); }
  function avBg(color) { return 'radial-gradient(circle at 50% 22%,' + hexA(color, .95) + ',' + hexA(color, .3) + ' 68%,rgba(8,10,16,.95))'; }
  const heroColor = name => (root.CardImages && root.CardImages.heroColorSync) ? root.CardImages.heroColorSync(name) : '#7a7f96';
  const fmtDate = d => { const t = new Date(d); return isNaN(t) ? '?' : t.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' }); };
  const fmtDay = d => { const t = new Date(d); return isNaN(t) ? '?' : t.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); };
  const turnsOf = rec => (rec.turns && rec.turns.length) || 0;

  // Avatars : dégradé coloré (repli) + illustration réelle chargée en fond (async).
  function avatarHTML(name, cls) {
    const c = heroColor(name);
    return '<div class="' + cls + '" data-hero-bg="' + esc2(name) + '" style="background-image:' + avBg(c) + '"><span class="mono">' + esc2((name || '?').charAt(0)) + '</span></div>';
  }
  function hydrateBg(scope) {
    if (!root.CardImages) return;
    (scope || D).querySelectorAll('[data-hero-bg]').forEach(el => {
      const h = el.getAttribute('data-hero-bg');
      if (!h || h === '(inconnu)' || el._hy) return;
      el._hy = 1;
      const resolve = root.CardImages.resolveHeroCardImage || root.CardImages.resolveCardImage;
      resolve(h).then(url => { if (url) { el.style.backgroundImage = 'url("' + url + '")'; el.classList.add('has-img'); } });
    });
  }

  // ---------- Theming ----------
  function applyAccent(color) {
    const s = D.documentElement.style;
    s.setProperty('--accent', color); s.setProperty('--accent-rgb', hexRgb(color)); s.setProperty('--accent-dim', color);
  }
  // Fond de page : full-art Marvel du héros sélectionné, très transparent (fixe).
  function ensureHeroBg() {
    let el = D.getElementById('heroBg');
    if (!el) { el = D.createElement('div'); el.id = 'heroBg'; el.className = 'hero-bg'; D.body.insertBefore(el, D.body.firstChild); }
    return el;
  }
  // Applique le thème (accent + fond full-art) pour un héros donné (ou neutre si null).
  // Réutilisé par le replay via l'export, pour rester cohérent avec le dashboard.
  let _themedHero = null;
  function themeFor(hero) {
    const bg = ensureHeroBg();
    _themedHero = hero || null;
    if (!hero) { applyAccent(DEFAULT_ACCENT); if (bg) bg.style.opacity = '0'; return; }
    applyAccent(heroColor(hero));                        // couleur déterministe instantanée
    if (root.CardImages && root.CardImages.resolveHeroColor) {
      root.CardImages.resolveHeroColor(hero).then(col => { if (col && _themedHero === hero) { applyAccent(col); if (_A) renderTrend(); } });
    }
    if (bg && root.CardImages && root.CardImages.resolveHeroCardImage) {
      root.CardImages.resolveHeroCardImage(hero).then(url => {
        if (_themedHero !== hero) return;
        if (url) { bg.style.backgroundImage = 'url("' + url + '")'; bg.style.opacity = '0.14'; }
        else bg.style.opacity = '0';
      });
    }
  }
  function themeHero() { themeFor(state.hero); }

  // ---------- Agrégations ----------
  function statsAgg() { return aggregate(_entries, { includeAI: state.includeAI, format: state.format || null, myHero: state.hero || null, oppHero: state.opp || null, period: state.period, tag: state.tag || null }); }
  // Agrégat « contexte » : alimente le carrousel des héros et la liste « tes
  // decks ». Il applique les filtres de TRANCHE (format · période · tag · IA)
  // mais PAS la sélection héros/adversaire (le carrousel EST le sélecteur de
  // héros ; l'adversaire est une dimension de matchup interne). Ainsi, filtrer
  // p.ex. « Classic Constructed » retire du carrousel les héros non joués dans
  // ce format. Les facettes (formats/tags) restent complètes : dans aggregate,
  // elles sont calculées sur toutes les entrées, pas sur les parties filtrées.
  function lifeAgg() { return aggregate(_entries, { includeAI: state.includeAI, format: state.format || null, period: state.period, tag: state.tag || null }); }

  // ---------- Squelette ----------
  function buildSkeleton(host) {
    host.innerHTML =
      '<div class="hxwrap">' +
      '<div class="caro-head"><span class="lbl">Choisis ton héros</span><span class="cur" id="hxCur">Tous les héros</span></div>' +
      '<div class="caro" id="hxCaro"></div>' +
      '<div class="filters-row">' +
        '<span class="fchip"><select id="hxFormat"></select></span>' +
        '<span class="fchip"><select id="hxOpp"></select></span>' +
        '<span class="fchip" id="hxTagChip" hidden><select id="hxTag"></select></span>' +
        '<div class="pseg" id="hxPeriod">' +
          '<button data-p="all" aria-pressed="true">Tout</button>' +
          '<button data-p="30d" aria-pressed="false">30 j</button>' +
          '<button data-p="90d" aria-pressed="false">90 j</button></div>' +
        '<button class="fai" id="hxAI" aria-pressed="false" title="Par défaut, les parties contre l\'IA sont exclues des stats.">🤖 IA exclue</button>' +
        '<button class="freset" id="hxReset" hidden>↺ Réinitialiser</button>' +
        '<div class="hxbad" id="hxBad" hidden></div>' +
      '</div>' +
      '<div class="tabs" id="hxTabs">' +
        '<button data-tab="stats" aria-pressed="true">📊 Statistiques</button>' +
        '<button data-tab="hist" aria-pressed="false">🗒 Historique <span id="hxHistCount" class="dcount"></span></button>' +
      '</div>' +
      '<section class="panel active" id="hxPanelStats">' +
        '<div class="substat" id="hxSubstat">' +
          '<button data-sub="overview" aria-pressed="true">Vue d\'ensemble</button>' +
          '<button data-sub="matchups" aria-pressed="false">Matchups</button>' +
          '<button data-sub="cards" aria-pressed="false">Cartes</button></div>' +
        '<div class="subpanel active" id="hxSubOverview">' +
          '<div class="idcard"><div id="hxIdBody"></div><div class="kpis" id="hxKpis"></div></div>' +
          '<div class="card trendcard"><h2 id="hxTrendTitle">Tendance du winrate</h2><div class="cbody">' +
            '<div class="trend-holder" id="hxTrendHolder">' +
              '<svg class="trend-svg" id="hxTrendSvg" viewBox="0 0 400 150" preserveAspectRatio="none"></svg>' +
              '<div class="trend-yax" id="hxTrendYax"></div>' +
              '<div class="trend-guide" id="hxTrendGuide"></div>' +
              '<div class="trend-dot" id="hxTrendDot"></div>' +
              '<div class="trend-tip" id="hxTrendTip"></div>' +
            '</div>' +
            '<div class="trend-leg" id="hxTrendLeg"></div></div></div>' +
        '</div>' +
        '<div class="subpanel" id="hxSubMatchups">' +
          '<div class="card"><h2>Winrate par matchup <span class="scope" id="hxMuScope"></span><button class="hx-expand" data-max="mu" title="Agrandir" aria-label="Agrandir le panneau matchups">⤢</button></h2>' +
          '<div class="cbody"><div class="cards-controls"><span class="minlbl">Trier par</span>' +
            '<span class="musort" id="hxMuSort" role="group" aria-label="Trier les matchups"><button data-s="games" aria-pressed="true" title="Les plus joués d\'abord, puis winrate">Parties</button><button data-s="winrate" aria-pressed="false" title="Meilleur winrate d\'abord">Winrate</button></span></div>' +
            '<div id="hxMuBody"></div></div></div></div>' +
        '<div class="subpanel" id="hxSubCards">' +
          '<div class="hxcards-hd"><h2>🃏 Cartes<button class="hx-expand" data-max="cards" title="Agrandir" aria-label="Agrandir le panneau cartes">⤢</button></h2>' +
            '<div class="ctoggle" id="hxCardToggle">' +
              '<button data-cv="wl" aria-pressed="true">Cartes qui gagnent</button>' +
              '<button data-cv="perf" aria-pressed="false">Performance</button></div></div>' +
          '<div class="card" id="hxCardWL"><h2>Winrate par carte du deck <span class="scope" id="hxCwlScope"></span></h2><div class="cbody">' +
            '<div class="cards-controls"><span class="minlbl">Afficher dès</span>' +
              '<span class="fchip"><select id="hxCwlMin">' +
                '<option value="1">1 partie</option><option value="2">2 parties</option><option value="3" selected>3 parties</option><option value="5">5 parties</option><option value="10">10 parties</option>' +
              '</select></span></div>' +
            '<div id="hxCwlBody"></div></div></div>' +
          '<div class="card" id="hxCardPerf"><h2>Performance des cartes</h2><div class="cbody">' +
            '<div class="cards-controls">' +
              '<input class="search" id="hxCardSearch" type="search" placeholder="Filtrer une carte…">' +
              '<span class="fchip"><select id="hxCardMode"><option value="total">Total</option><option value="pergame">Par partie</option><option value="pct">%</option></select></span>' +
              '<span class="fchip"><select id="hxCardCap"><option value="20">Top 20</option><option value="50">Top 50</option><option value="100">Top 100</option><option value="0">Tout</option></select></span>' +
              '<span class="cards-count" id="hxCardCount"></span></div>' +
            '<div class="tbl-scroll" id="hxCardTbl"></div></div></div>' +
        '</div>' +
      '</section>' +
      '<section class="panel" id="hxPanelHist">' +
        '<div class="hxhist-hd"><h2>🗒 Historique des parties</h2><button class="hx-expand" data-max="hist" title="Agrandir" aria-label="Agrandir le panneau historique">⤢</button></div>' +
        '<div class="controls">' +
          '<input class="search" id="hxSearch" type="search" placeholder="Rechercher (adversaire, format…)">' +
          '<button class="chip selbtn" id="hxSelBtn" aria-pressed="false" title="Sélectionner plusieurs parties pour les supprimer" hidden>☑ Sélectionner</button>' +
        '</div>' +
        '<div class="resfilter" id="hxRes">' +
          '<button class="chip" data-res="all" aria-pressed="true">Toutes</button>' +
          '<button class="chip win" data-res="win" aria-pressed="false">Victoires</button>' +
          '<button class="chip loss" data-res="loss" aria-pressed="false">Défaites</button>' +
          '<button class="chip fav" id="hxFav" aria-pressed="false" title="N\'afficher que les parties en favori">☆ Favoris</button></div>' +
        '<div class="listmeta" id="hxMeta"></div>' +
        '<div class="hxselbar" id="hxSelBar" hidden>' +
          '<span class="selcount" id="hxSelCount"></span>' +
          '<button class="chip" id="hxSelAll" title="Sélectionner toutes les parties affichées (filtres compris)">Tout</button>' +
          '<button class="chip" id="hxSelNone">Aucune</button>' +
          '<button class="chip seldel" id="hxSelDel" disabled>🗑 Supprimer</button>' +
          '<button class="chip" id="hxSelDone">Terminer</button></div>' +
        '<div id="hxList" class="grouped"></div>' +
      '</section>' +
      '</div>';
  }
  function ensureToast() { if (!D.getElementById('hxToast')) { const t = D.createElement('div'); t.id = 'hxToast'; t.className = 'hx-toast'; D.body.appendChild(t); } }
  let _toastT = null;
  function toast(msg, ms) {
    ensureToast();
    const t = D.getElementById('hxToast'); if (!t) return;
    clearTimeout(_toastT);
    if (!msg) { t.classList.remove('show'); return; }
    t.textContent = msg; t.classList.add('show');
    _toastT = setTimeout(() => t.classList.remove('show'), ms || 1600);
  }

  // ---------- Carrousel ----------
  function hcardHTML(o) {
    const wr = o.wr == null ? 0 : o.wr, wl = o.wins + '–' + o.losses;
    let frame;
    if (o.all) {
      frame = '<div class="frame all"><span class="mono">Σ</span>';
    } else {
      frame = '<div class="frame" data-hero-bg="' + esc2(o.name) + '" style="background-image:' + avBg(heroColor(o.name)) + '"><span class="mono">' + esc2(o.name.charAt(0)) + '</span>';
    }
    frame += '<div class="rec"><div class="wr ' + wrCls(o.wr) + '">' + (o.wr == null ? '—' : wr + '%') + '</div><div class="wl">' + wl + '</div></div></div>';
    return '<button class="hcard' + (o.all ? ' isall' : '') + '" data-key="' + esc2(o.key) + '" aria-pressed="' + o.sel + '" title="' + esc2(o.name) + '">' + frame + '<div class="name">' + esc2(o.name) + '</div>' +
      // PC : winrate + bilan À CÔTÉ de la vignette (sur la vignette, ils masquaient l'illustration).
      '<div class="rec2"><div class="wr ' + wrCls(o.wr) + '">' + (o.wr == null ? '—' : wr + '%') + '</div><div class="wl">' + wl + '</div></div></button>';
  }
  function renderCarousel() {
    // Ordre du carrousel : du héros joué le plus récemment au plus ancien
    // (à défaut de date, on retombe sur le nombre de parties).
    const rows = _L.byMyHero.filter(m => m.hero !== '(inconnu)' && m.games > 0)
      .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || b.games - a.games);
    const g = _L.global;
    let html = hcardHTML({ all: true, name: 'Tous', wins: g.wins, losses: g.losses, wr: g.winrate, sel: !state.hero, key: '__all__' });
    rows.forEach(m => html += hcardHTML({ all: false, name: m.hero, wins: m.wins, losses: m.losses, wr: m.winrate, sel: state.hero === m.hero, key: m.hero }));
    const host = D.getElementById('hxCaro'); host.innerHTML = html; hydrateBg(host);
    D.getElementById('hxCur').textContent = state.hero || 'Tous les héros';
  }

  // Verdict de tendance (pur) : winrate cumulé à mi-parcours vs à la fin.
  // En dessous de TREND_MIN parties décidées, pas de verdict (null) : sur 2 ou
  // 3 parties, « ▲ en progrès » ne veut rien dire.
  const TREND_MIN = 10;
  function trendVerdict(t) {
    if (!t || t.length < TREND_MIN) return null;
    const half = Math.floor(t.length / 2), early = t[half - 1].winrate, late = t[t.length - 1].winrate;
    if (Math.abs(late - early) < 6) return 'flat';
    return late > early ? 'up' : 'down';
  }

  // Tri des matchups (pur) : par défaut le plus joué d'abord (puis winrate) —
  // sinon 26 matchups à 1 partie gagnée passaient avant ceux à 30 parties ;
  // « winrate » = meilleur winrate d'abord (puis volume).
  function sortMatchups(rows, mode) {
    const wr = r => r.winrate == null ? -1 : r.winrate;
    return rows.slice().sort(mode === 'winrate'
      ? (a, b) => wr(b) - wr(a) || b.decided - a.decided || b.games - a.games || String(a.hero).localeCompare(String(b.hero))
      : (a, b) => b.games - a.games || b.decided - a.decided || wr(b) - wr(a) || String(a.hero).localeCompare(String(b.hero)));
  }

  // ---------- Parties mal analysées (hors stats) ----------
  // Bandeau compteur + liste dépliable : raison (health.issues), Ouvrir, Supprimer.
  // Toujours sur TOUTE la bibliothèque (les filtres ne s'appliquent pas : le
  // héros/format d'une partie mal analysée n'est justement pas fiable).
  function renderExcluded() {
    const host = D.getElementById('hxBad'); if (!host) return;
    const xs = (_L && _L.excluded) || [];
    host.hidden = !xs.length;
    if (!xs.length) { host.innerHTML = ''; state.badOpen = false; return; }
    const n = xs.length;
    const head = '<button class="hxbad-hd" id="hxBadToggle" aria-expanded="' + state.badOpen + '">⚠ <b>' + n + '</b> partie' + (n > 1 ? 's' : '') + ' mal analysée' + (n > 1 ? 's' : '') +
      ' <span class="hxbad-sub">— hors statistiques</span><span class="hxbad-arr">' + (state.badOpen ? 'Masquer ▲' : 'Voir ▼') + '</span></button>';
    if (!state.badOpen) { host.innerHTML = head; return; }
    const rows = xs.map(x => {
      const rec = x.record || {}, me = myHeroOf(rec) || '?', op = oppHeroOf(rec) || '?';
      const sub = [formatLabel(rec.format), fmtDate(dateOf(rec)), x.gameId ? '#' + x.gameId : null].filter(Boolean).join(' · ');
      const why = x.issues.length ? x.issues : ['Raison non précisée par le contrôle de santé.'];
      return '<div class="hxbad-row" data-bad="' + esc2(x.gameId) + '"><div class="hxbad-body">' +
        '<div class="mu"><span class="me">' + esc2(me) + '</span><span class="vs">vs</span><span class="op">' + esc2(op) + '</span></div>' +
        '<div class="gsub">' + esc2(sub) + '</div>' +
        '<ul class="hxbad-why">' + why.map(t => '<li>' + esc2(t) + '</li>').join('') + '</ul></div>' +
        '<div class="hxbad-acts"><button class="chip" data-bad-open="' + esc2(x.gameId) + '">Ouvrir</button>' +
        (_readOnly || !_onDelete ? '' : '<button class="chip seldel" data-bad-del="' + esc2(x.gameId) + '" title="Supprimer cette partie">✕ Supprimer</button>') +
        '</div></div>';
    }).join('');
    host.innerHTML = head + '<div class="hxbad-list"><div class="note">Le contrôle de santé du parseur a écarté ces parties (log incomplet ou format non reconnu) : elles ne comptent dans aucune statistique. Tu peux les ouvrir pour vérifier, ou les supprimer.</div>' + rows + '</div>';
  }

  // ---------- Vue d'ensemble : identité + KPIs ----------
  function renderId() {
    const g = _A.global, ongoing = g.games - g.decided;
    const tr = trendVerdict(_A.trend);
    const trend = tr === 'up' ? '<span class="trend up">▲ en progrès</span>'
      : tr === 'down' ? '<span class="trend down">▼ en baisse</span>'
      : tr === 'flat' ? '<span class="trend flat">— stable</span>' : '';
    const hero = state.hero;
    const full = hero || 'Toutes les parties';
    const sub = hero ? '' : (_L.byMyHero.filter(m => m.hero !== '(inconnu)').length + ' héros joués');
    const avatar = hero
      ? '<div class="idavatar" data-hero-bg="' + esc2(hero) + '" style="background-image:' + avBg(heroColor(hero)) + '"><span class="mono">' + esc2(hero.charAt(0)) + '</span></div>'
      : '<div class="idavatar isall"><span class="mono">Σ</span></div>';
    const wm = '<div class="idwm">' + esc2(hero ? hero.charAt(0) : 'Σ') + '</div>';
    D.getElementById('hxIdBody').innerHTML =
      '<div class="idtop">' + wm + avatar +
        '<div class="idmeta"><div class="iname">' + esc2(full) + '</div>' + (sub ? '<div class="icls">' + esc2(sub) + '</div>' : '<div class="icls">deck</div>') +
        '<div class="irec"><b class="green">' + g.wins + 'V</b> · <b class="red">' + g.losses + 'D</b> · ' + g.games + ' parties' + (ongoing ? ' · ' + ongoing + ' en cours' : '') + '</div></div>' +
        '<div class="idwr"><div class="big ' + (g.winrate >= 50 ? 'good' : 'bad') + '">' + (g.winrate == null ? '—' : g.winrate + '%') + '</div><div class="cap">winrate</div>' + trend + '</div></div>';
    hydrateBg(D.getElementById('hxIdBody'));

    const fs = _A.firstSecond;
    let streak = 0, sign = null;
    for (let i = _A.kept.length - 1; i >= 0; i--) { const o = outcome(_A.kept[i].record); if (o == null) continue; if (sign === null) { sign = o; streak = 1; } else if (o === sign) streak++; else break; }
    let ts = 0, tc = 0; _A.kept.forEach(e => { const n = turnsOf(e.record); if (n) { ts += n; tc++; } });
    const avgT = tc ? Math.round(ts / tc) : '—';
    const kpi = (v, cls, k, sub) => '<div class="kpi"><div class="v ' + (cls || '') + '">' + v + '</div><div class="k">' + k + '</div>' + (sub ? '<div class="ksub">' + sub + '</div>' : '') + '</div>';
    const cnt = s => s.games ? s.wins + '/' + s.games : '';
    D.getElementById('hxKpis').innerHTML =
      kpi(fs.first.winrate == null ? '—' : fs.first.winrate + '<small>%</small>', 'violet', 'Winrate premier', cnt(fs.first)) +
      kpi(fs.second.winrate == null ? '—' : fs.second.winrate + '<small>%</small>', 'violet', 'Winrate second', cnt(fs.second)) +
      kpi(g.decided ? streak + (sign ? ' V' : ' D') : '—', sign ? 'green' : 'red', 'Série en cours') +
      kpi(avgT + (tc ? '<small> t</small>' : ''), '', 'Durée moyenne');
  }

  // ---------- Tendance ----------
  function renderTrend() {
    const raw = _A ? _A.trend : [], pts = raw.map(p => p.winrate);
    const svg = D.getElementById('hxTrendSvg'), leg = D.getElementById('hxTrendLeg'), dot = D.getElementById('hxTrendDot');
    if (!svg) return;
    _trendGeom = null; if (dot) dot.style.display = 'none';
    const WIN = (_A && _A.trendWindow) || 20, rolling = pts.length > WIN;
    const ttl = D.getElementById('hxTrendTitle');
    if (ttl) ttl.textContent = rolling ? 'Winrate sur les ' + WIN + ' dernières parties' : 'Winrate cumulé';
    if (pts.length < 3) { svg.innerHTML = ''; if (leg) leg.textContent = 'Trop peu de parties décidées pour une tendance fiable (' + pts.length + ').'; return; }
    const W = 400, H = 150, padL = 26, padR = 8, padT = 10, padB = 14, plotW = W - padL - padR, plotH = H - padT - padB;
    const x = i => padL + i / (pts.length - 1) * plotW, y = v => padT + plotH - (v / 100) * plotH;
    const line = pts.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ');
    const area = line + ' L' + x(pts.length - 1).toFixed(1) + ',' + (padT + plotH) + ' L' + padL + ',' + (padT + plotH) + ' Z';
    // Gridlines dans le SVG (les traits sont OK étirés) ; les CHIFFRES de l'axe
    // sont posés en HTML (hxTrendYax) pour ne PAS être déformés par le
    // preserveAspectRatio="none" (sinon ils apparaissent « écrasés »).
    const grid = [0, 50, 100].map(v => '<line x1="' + padL + '" y1="' + y(v).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y(v).toFixed(1) + '" stroke="#262c3d"/>').join('');
    const yax = D.getElementById('hxTrendYax');
    if (yax) yax.innerHTML = [0, 50, 100].map(v => '<span style="top:' + (y(v) / H * 100).toFixed(2) + '%">' + v + '</span>').join('');
    // Couleur d'accent courante (réelle si posée sur :root, sinon table du héros).
    const acc = (D.documentElement.style.getPropertyValue('--accent') || '').trim();
    const col = acc[0] === '#' ? acc : (state.hero ? heroColor(state.hero) : DEFAULT_ACCENT);
    // vector-effect : le trait garde une épaisseur constante malgré l'étirement horizontal (fini l'aspect « tassé »).
    svg.innerHTML = grid + '<line x1="' + padL + '" y1="' + y(50).toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y(50).toFixed(1) + '" stroke="rgba(139,107,255,.4)" stroke-dasharray="3,4"/>' +
      '<path d="' + area + '" fill="' + hexA(col, .16) + '" stroke="none"/>' +
      '<path d="' + line + '" fill="none" stroke="' + col + '" stroke-width="2" vector-effect="non-scaling-stroke"/>';
    // Géométrie pour l'overlay HTML (point + survol) — coordonnées en % (x) et px (y, hauteur = 150).
    // Position en % (x ET y) : le conteneur adopte le ratio du viewBox, donc les
    // pourcentages restent exacts quelle que soit la hauteur rendue (pas d'étirement).
    _trendGeom = { pts: pts.map((v, i) => ({ leftPct: x(i) / W * 100, topPct: y(v) / H * 100, wr: Math.round(v), n: raw[i].n, w: raw[i].window, wins: raw[i].wins })), col };
    if (dot) { const l = _trendGeom.pts[_trendGeom.pts.length - 1]; dot.style.display = 'block'; dot.style.left = l.leftPct + '%'; dot.style.top = l.topPct + '%'; dot.style.background = col; }
    const lastP = raw[raw.length - 1];
    if (leg) leg.textContent = rolling
      ? 'Moyenne glissante : chaque point = winrate des ' + WIN + ' dernières parties décidées à ce moment-là (ancien → récent, ' + pts.length + ' parties) · actuel ' + lastP.winrate + ' % (' + lastP.wins + 'V sur les ' + WIN + ' dernières)'
      : 'Moins de ' + (WIN + 1) + ' parties décidées : chaque point = winrate cumulé depuis la 1re partie · actuel ' + lastP.winrate + ' % sur ' + pts.length + ' parties';
  }
  // Survol du graphe de tendance : point + repère + infobulle (overlay HTML, non déformé).
  function trendHover(clientX) {
    if (!_trendGeom) return;
    const holder = D.getElementById('hxTrendHolder'); if (!holder) return;
    const rect = holder.getBoundingClientRect(); if (!rect.width) return;
    const relPct = (clientX - rect.left) / rect.width * 100;
    let best = _trendGeom.pts[0], bd = 1e9;
    for (const p of _trendGeom.pts) { const d = Math.abs(p.leftPct - relPct); if (d < bd) { bd = d; best = p; } }
    const dot = D.getElementById('hxTrendDot'), guide = D.getElementById('hxTrendGuide'), tip = D.getElementById('hxTrendTip');
    dot.style.display = 'block'; dot.style.left = best.leftPct + '%'; dot.style.top = best.topPct + '%'; dot.style.background = _trendGeom.col;
    guide.style.left = best.leftPct + '%'; guide.classList.add('show');
    tip.style.left = best.leftPct + '%'; tip.style.top = best.topPct + '%';
    tip.innerHTML = '<b>' + best.wr + '%</b> · ' + (best.w > 1 ? 'parties ' + (best.n - best.w + 1) + '–' + best.n + ' (' + best.wins + '/' + best.w + ')' : 'partie ' + best.n); tip.classList.add('show');
    tip.classList.toggle('flipL', best.leftPct > 78);
  }
  function trendLeave() {
    if (!_trendGeom) return;
    const dot = D.getElementById('hxTrendDot'), l = _trendGeom.pts[_trendGeom.pts.length - 1];
    if (l) { dot.style.left = l.leftPct + '%'; dot.style.top = l.topPct + '%'; }
    D.getElementById('hxTrendGuide').classList.remove('show');
    D.getElementById('hxTrendTip').classList.remove('show');
  }

  // ---------- Matchups (best/worst + liste triée) ----------
  function renderMatchups() {
    const rows = sortMatchups(_A.byMatchup.filter(m => m.hero !== '(inconnu)' && m.winrate != null), state.muSort);
    const ms = D.getElementById('hxMuSort');
    if (ms) ms.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === state.muSort));
    D.getElementById('hxMuScope').textContent = state.hero ? ('· en ' + state.hero) : '· tous héros';
    const host = D.getElementById('hxMuBody');
    if (!rows.length) { host.innerHTML = '<div class="empty">Aucun matchup.</div>'; return; }
    const best = (_A.bestMatchups || [])[0], worst = (_A.worstMatchups || [])[0];
    const hl = (r, kind) => '<div class="hl ' + kind + '">' + avatarHTML(r.hero, 'mu-av') +
      '<div class="info"><div class="htag">' + (kind === 'best' ? '✅ Meilleur' : '⚠️ Pire') + '</div><div class="hnm" title="' + esc2(r.hero) + '">' + esc2(r.hero) + '</div></div>' +
      '<div class="hrt"><div class="hpc">' + r.winrate + '%</div><div class="hvl">' + r.wins + '/' + r.decided + '</div></div></div>';
    const highlight = (best && worst && best.hero !== worst.hero) ? '<div class="muhl">' + hl(best, 'best') + hl(worst, 'worst') + '</div>' : '';
    const hasLow = rows.some(r => r.decided < 2);
    const note = hasLow ? '<div class="note">Les matchups à <b>une seule partie décidée</b> sont grisés : un seul résultat (0 % ou 100 %) n\'est pas un vrai winrate. Ils se « réveillent » dès la 2<sup>e</sup> partie contre ce héros.</div>' : '';
    host.innerHTML = highlight + rows.map(r =>
      '<div class="mu-row' + (r.decided < 2 ? ' mu-low' : '') + '">' + avatarHTML(r.hero, 'mu-av') +
      '<div class="mu-nm" title="' + esc2(r.hero) + '">' + esc2(r.hero) + '</div><div class="mu-track"><div class="fill" style="width:' + r.winrate + '%"></div><div class="mid"></div></div>' +
      '<div class="mu-pc ' + wrCls(r.winrate) + '">' + r.winrate + '%</div><div class="mu-vl">' + r.wins + '/' + r.decided + '</div></div>').join('') + note;
    hydrateBg(host);
  }

  // ---------- Cartes ----------
  function renderCardsWL() {
    const all = _A.cardWinLossAll || [];
    const list = all.filter(c => c.decided >= state.cwlMin);
    D.getElementById('hxCwlScope').textContent = (state.hero ? ('· en ' + state.hero) : '· tous héros') + ' · ' + list.length + (list.length !== all.length ? ' / ' + all.length : '') + ' cartes';
    const host = D.getElementById('hxCwlBody');
    if (!all.length) { host.innerHTML = '<div class="empty">Pas de données de cartes (nécessite les stats officielles Talishar).</div>'; return; }
    if (!list.length) { host.innerHTML = '<div class="empty">Aucune carte avec au moins ' + state.cwlMin + ' partie(s). Baisse le seuil ci-dessus.</div>'; return; }
    host.innerHTML = list.map(c => {
      const d = c.winrate - 50, pos = d >= 0, segW = Math.min(50, Math.abs(d) / 50 * 50);
      return '<div class="dv' + (c.decided < 3 ? ' mu-low' : '') + '"><div class="dv-nm" data-card="' + esc2(c.name) + '">' + esc2(c.name) + '</div>' +
        '<div class="dv-track"><div class="mid"></div><div class="dv-seg ' + (pos ? 'pos' : 'neg') + '" style="width:' + segW + '%"></div></div>' +
        '<div class="dv-pc ' + (pos ? 'good' : 'bad') + '">' + c.winrate + '%</div><div class="dv-vl">' + c.gamesWon + 'V·' + c.gamesLost + 'D</div></div>';
    }).join('') + '<div class="note">Winrate des parties où la carte était <b>dans ton deck</b> (stats officielles Talishar : toute la liste de départ, que la carte ait été jouée, bloquée, pitchée ou jamais piochée). Les faibles échantillons (&lt; 3 parties) sont grisés — ajuste le seuil ci-dessus.</div>';
  }
  const pct1 = v => Math.round(v * 10) / 10 + '%';
  // Valeur numérique d'une cellule DANS LE MODE COURANT (total / par partie / %).
  // Fonction PURE (testable en Node) qui sert à l'affichage ET AU TRI : en mode
  // « % », trier sur « Jouée » doit classer par pourcentage et non par nombre
  // brut — sinon, en cherchant les cartes qu'on joue le moins (celles qu'on ne
  // fait que pitcher/bloquer), on ne voyait que les cartes rarement piochées.
  // Renvoie null quand la valeur n'existe pas (dénominateur nul).
  function cardCellValue(col, c, mode, totalGames) {
    const raw = c[col.key] || 0;
    if (col.count || mode === 'total') return raw;
    if (mode === 'pergame') return totalGames ? raw / totalGames : 0;
    if (col.key === 'timesHit') { const p = c.played || 0; return p ? raw / p * 100 : null; }
    // Taux de cyclage : part de l'instant défaussée via le pouvoir plutôt que
    // gardée/jouée → « toujours cyclé » (proche 100 %) vs « gardé » (proche 0 %).
    if (col.key === 'cycled') { const denom = (c.cycled || 0) + (c.played || 0); return denom ? raw / denom * 100 : null; }
    // La charge est une UTILISATION de la carte au même titre que jouer / bloquer
    // / pitcher (elle part de la main) → elle entre dans le dénominateur pour que
    // la ligne continue de faire ≈ 100 %. Héros sans soul : charged = 0, rien ne
    // change.
    const usage = (c.played || 0) + (c.blocked || 0) + (c.pitched || 0) + (c.charged || 0);
    return usage ? raw / usage * 100 : null;
  }
  function fmtCell(col, c) {
    const v = cardCellValue(col, c, state.cardMode, _A.global.games || 0);
    if (!v) return MUTED;
    if (col.count || state.cardMode === 'total') return String(v);
    if (state.cardMode === 'pergame') return String(Math.round(v * 100) / 100);
    return pct1(v);
  }
  function renderCardPerf() {
    // Colonne « Cyclée » (pouvoir d'Oscilio) : seulement quand un héros est
    // sélectionné ET qu'il y a réellement des cyclages (donc, en pratique,
    // Oscilio) — jamais affichée pour les autres héros (pas de colonne à zéro).
    const showCycled = !!state.hero && (_A.cardPerf || []).some(c => c.cycled > 0);
    // Colonne « Soul » : même règle, seulement quand il y a réellement des cartes
    // chargées (donc un héros à soul, Ser Boltyn en tête) — jamais de colonne à zéro.
    const showCharged = (_A.cardPerf || []).some(c => c.charged > 0);
    const cols = CARD_COLS.filter(col => (col.key !== 'cycled' || showCycled) && (col.key !== 'charged' || showCharged));
    const total = (_A.cardPerf || []).filter(c => c.played || c.blocked || c.timesHit || c.cycled || c.charged);
    const qn = searchKey(state.cardQ);
    const filtered = qn ? total.filter(c => searchKey(c.name).indexOf(qn) >= 0) : total;
    // Tri sur la valeur RÉELLEMENT AFFICHÉE (donc sur le % en mode « % ») ; à
    // égalité, ordre alphabétique. Les valeurs absentes passent sous zéro.
    const dir = state.cardSort.dir === 'desc' ? -1 : 1;
    const sortCol = cols.find(col => col.key === state.cardSort.key) || { key: state.cardSort.key };
    const tg = _A.global.games || 0;
    const num = c => { const v = cardCellValue(sortCol, c, state.cardMode, tg); return v == null ? -1 : v; };
    const sorted = filtered.slice().sort((a, b) => state.cardSort.key === 'name'
      ? dir * String(a.name).localeCompare(String(b.name))
      : dir * (num(a) - num(b)) || String(a.name).localeCompare(String(b.name)));
    const shown = state.cardCap > 0 ? sorted.slice(0, state.cardCap) : sorted;
    const cntEl = D.getElementById('hxCardCount');
    if (cntEl) cntEl.textContent = filtered.length === total.length ? total.length + ' cartes' : filtered.length + ' / ' + total.length + ' cartes';
    const host = D.getElementById('hxCardTbl');
    if (!total.length) { host.innerHTML = '<div class="empty">Aucune stat de carte agrégée (nécessite les stats officielles Talishar).</div>'; return; }
    if (!shown.length) { host.innerHTML = '<div class="empty">Aucune carte ne correspond.</div>'; return; }
    const head = cols.map(col => {
      const arrow = state.cardSort.key === col.key ? (state.cardSort.dir === 'desc' ? ' ▼' : ' ▲') : '';
      return '<th class="sortable" data-key="' + col.key + '"' + (col.tip ? ' title="' + esc2(col.tip) + '"' : '') + '>' + esc2(col.label) + arrow + '</th>';
    }).join('');
    const body = shown.map(c => '<tr>' + cols.map(col => col.key === 'name' ? '<td data-card="' + esc2(c.name) + '">' + esc2(c.name) + '</td>' : '<td' + (col.hit && c.timesHit ? ' class="hit"' : '') + '>' + fmtCell(col, c) + '</td>').join('') + '</tr>').join('');
    const cycNote = showCycled ? ' <b>Cyclée</b> = part défaussée via le pouvoir (cyclée ÷ (cyclée + jouée)) : proche de 100 % = instant que tu cycles toujours, proche de 0 % = que tu gardes.' : '';
    const soulNote = showCharged ? ' <b>Soul</b> = part envoyée dans la soul (carte chargée depuis la main).' : '';
    const note = state.cardMode === 'pct' ? '<div class="note">Par ligne : <b>Jouée + Défense + Pitch' + (showCharged ? ' + Soul' : '') + ' ≈ 100 %</b> (à quoi sert la carte). <b>Coups</b> = taux de coups portés (touché ÷ jouée).' + cycNote + soulNote + '</div>' : '';
    host.innerHTML = '<table class="tbl"><tr>' + head + '</tr>' + body + '</table>' + note;
  }

  // ---------- Historique ----------
  function verdictCls(o, draw) { return draw ? 'draw' : o == null ? 'pending' : (o ? 'win' : 'loss'); }
  function verdictLbl(o, draw) { return draw ? 'Nul' : o == null ? 'En cours' : (o ? 'Victoire' : 'Défaite'); }
  const favBtnHTML = e => '<button class="gfav' + (e.favorite ? ' on' : '') + '" data-fav="' + esc2(e.gameId) + '" title="' + (e.favorite ? 'Retirer des favoris' : 'Mettre en favori') + '" aria-pressed="' + (!!e.favorite) + '" aria-label="Favori">' + (e.favorite ? '★' : '☆') + '</button>';
  const tagBtnHTML = e => '<button class="gtagbtn' + (entryTags(e).length ? ' has' : '') + '" data-tag="' + esc2(e.gameId) + '" title="Modifier les tags" aria-label="Modifier les tags">🏷</button>';
  // Bloc d'actions par partie (favori / tags / suppression) — vide en lecture seule.
  // En mode sélection, les actions individuelles laissent place à une case à cocher.
  const gactsHTML = e => _readOnly ? '' : state.selMode
    ? '<span class="gchk' + (state.sel.has(String(e.gameId)) ? ' on' : '') + '" aria-hidden="true"></span>'
    : '<div class="gacts">' + favBtnHTML(e) + tagBtnHTML(e) +
    '<button class="gdel" data-del="' + esc2(e.gameId) + '" title="Supprimer cette partie" aria-label="Supprimer">✕</button></div>';
  const selCls = e => state.selMode && state.sel.has(String(e.gameId)) ? ' selected' : '';
  function tagsRowHTML(e) {
    const tags = entryTags(e);
    if (!tags.length) return '';
    return '<div class="gtags">' + tags.map(t => '<span class="gtag">' + esc2(t) + '</span>').join('') + '</div>';
  }
  function gcardHTML(e) {
    const rec = e.record, me = myHeroOf(rec) || '?', op = oppHeroOf(rec) || '?', o = outcome(rec), dr = isDraw(rec), cls = verdictCls(o, dr);
    const sub = [formatLabel(rec.format), fmtDate(dateOf(rec)), turnsOf(rec) + ' t', firstPlayerOf(rec) === false ? '2e' : (firstPlayerOf(rec) ? 'init.' : null)].filter(Boolean).concat(isVsAI(rec) ? ['🤖'] : []).join(' · ');
    return '<div class="gcard ' + cls + (e.favorite ? ' isfav' : '') + selCls(e) + '" data-id="' + esc2(e.gameId) + '" tabindex="0" aria-label="' + esc2(me + ' contre ' + op + ', ' + verdictLbl(o, dr).replace(/<[^>]*>/g, '') + ', ' + sub) + '"><div class="duo">' + avatarHTML(me, 'mini') + avatarHTML(op, 'mini opp') + '</div>' +
      '<div class="body"><div class="mu" title="' + esc2(me + ' vs ' + op) + '"><span class="me">' + esc2(me) + '</span><span class="vs">vs</span><span class="op">' + esc2(op) + '</span></div>' +
      '<div class="gsub">' + esc2(sub) + '</div>' + tagsRowHTML(e) + '</div>' +
      '<div class="verdict ' + cls + '">' + verdictLbl(o, dr) + '</div>' +
      gactsHTML(e) + '</div>';
  }
  function histList() {
    const qn = searchKey(state.q);
    return _A.kept.slice().sort((a, b) => (Date.parse(dateOf(b.record) || '') || 0) - (Date.parse(dateOf(a.record) || '') || 0)).filter(e => {
      const o = outcome(e.record);
      if (state.res === 'win' && o !== true) return false;
      if (state.res === 'loss' && o !== false) return false;
      if (state.fav && !e.favorite) return false;
      if (qn) { const hay = searchKey([myHeroOf(e.record), oppHeroOf(e.record), e.record.format, formatLabel(e.record.format)].concat(entryTags(e)).filter(Boolean).join(' ')); if (hay.indexOf(qn) < 0) return false; }
      return true;
    });
  }
  function renderHistory() {
    const list = D.getElementById('hxList'), gs = histList();
    const favBtn = D.getElementById('hxFav');
    if (favBtn) { favBtn.setAttribute('aria-pressed', state.fav); favBtn.textContent = (state.fav ? '★' : '☆') + ' Favoris'; }
    const w = gs.filter(e => outcome(e.record) === true).length, l = gs.filter(e => outcome(e.record) === false).length, nul = gs.filter(e => isDraw(e.record)).length, ong = gs.filter(e => outcome(e.record) == null && !isDraw(e.record)).length;
    D.getElementById('hxMeta').textContent = gs.length + ' partie' + (gs.length > 1 ? 's' : '') + (gs.length ? '  ·  ' + w + 'V / ' + l + 'D' + (nul ? ' / ' + nul + 'N' : '') + (ong ? ' · ' + ong + ' en cours' : '') : '');
    const hc = D.getElementById('hxHistCount'); if (hc) hc.textContent = '(' + _A.kept.length + ')';
    renderSelBar(gs);
    if (!gs.length) { list.innerHTML = '<div class="empty">Aucune partie ne correspond.</div>'; return; }
    // Chargement progressif : on n'affiche que les `histLimit` premières parties
    // (filtres/recherche changés → on repart d'une page).
    const key = [state.hero, state.format, state.opp, state.period, state.includeAI, state.tag, state.res, state.fav, state.q].join('|');
    if (key !== state.histKey) { state.histKey = key; state.histLimit = HIST_PAGE; }
    const shown = gs.slice(0, state.histLimit), rest = gs.length - shown.length;
    const grp = {}, order = [];
    shown.forEach(e => { const k = new Date(dateOf(e.record)).toDateString(); if (!grp[k]) { grp[k] = []; order.push(k); } grp[k].push(e); });
    list.innerHTML = order.map(k => { const a = grp[k], ww = a.filter(e => outcome(e.record) === true).length, ll = a.filter(e => outcome(e.record) === false).length;
      return '<div class="daygroup"><div class="dayhead"><span>' + esc2(fmtDay(dateOf(a[0].record))) + '</span><span>' + ww + 'V · ' + ll + 'D</span></div>' + a.map(gcardHTML).join('') + '</div>'; }).join('') +
      (rest > 0 ? '<button class="hx-more" id="hxMore">Afficher ' + Math.min(rest, HIST_PAGE) + ' parties de plus <span class="muted">(' + rest + ' restante' + (rest > 1 ? 's' : '') + ')</span></button>' : '');
    hydrateBg(list);
    watchMore();
  }
  const HIST_PAGE = 40;
  function showMore() { state.histLimit += HIST_PAGE; renderHistory(); }
  // Défilement infini : le bouton « Afficher plus » se déclenche tout seul quand
  // il approche du bas de l'écran (il reste cliquable / atteignable au clavier).
  let _moreObs = null;
  function watchMore() {
    if (_moreObs) { _moreObs.disconnect(); _moreObs = null; }
    const b = D.getElementById('hxMore');
    if (!b || typeof IntersectionObserver !== 'function') return;
    _moreObs = new IntersectionObserver(es => {
      if (!es.some(x => x.isIntersecting)) return;
      const pv = D.getElementById('hxPanelHist');
      if (pv && !pv.offsetParent) return;   // onglet/vue masqué : on n'empile pas
      showMore();
    }, { rootMargin: '600px 0px' });
    _moreObs.observe(b);
  }
  // Position de l'historique (pour la retrouver au retour d'une partie) : nombre
  // de parties affichées, rendu à l'identique avant de re-défiler.
  // Sur PC, la liste défile DANS son panneau (#hxList) : on garde aussi ce défilement.
  function getHistState() { const l = D.getElementById('hxList'); return { limit: state.histLimit, listTop: l ? l.scrollTop : 0 }; }
  function setHistState(st) {
    if (!st) return;
    if (st.limit > state.histLimit) { state.histLimit = st.limit; if (_built) renderHistory(); }
    const l = D.getElementById('hxList');
    if (l && st.listTop) { l.scrollTop = st.listTop; requestAnimationFrame(() => { l.scrollTop = st.listTop; }); }
  }

  // ---------- Sélection multiple (suppression groupée) ----------
  function renderSelBar(gs) {
    const btn = D.getElementById('hxSelBtn'), bar = D.getElementById('hxSelBar');
    if (!btn || !bar) return;
    if (_readOnly || !_onDeleteMany) state.selMode = false;
    btn.hidden = _readOnly || !_onDeleteMany;
    btn.setAttribute('aria-pressed', state.selMode);
    bar.hidden = !state.selMode;
    if (!state.selMode) return;
    // On oublie les ids qui ne sont plus dans la bibliothèque (supprimés ailleurs).
    const known = new Set(_entries.map(e => String(e.gameId)));
    state.sel.forEach(id => { if (!known.has(id)) state.sel.delete(id); });
    const n = state.sel.size, vis = gs.length;
    D.getElementById('hxSelCount').textContent = n + ' sélectionnée' + (n > 1 ? 's' : '');
    D.getElementById('hxSelAll').textContent = 'Tout (' + vis + ')';
    const del = D.getElementById('hxSelDel');
    del.textContent = '🗑 Supprimer (' + n + ')'; del.disabled = n === 0;
  }
  function setSelMode(on) {
    state.selMode = on; state.sel.clear(); state.selAnchor = null;
    renderHistory();
  }
  // Clic sur une partie en mode sélection : bascule ; Maj+clic = plage depuis l'ancre
  // (dans l'ordre affiché, donc filtres/recherche respectés).
  function toggleSel(id, shift) {
    if (shift && state.selAnchor != null) {
      const ids = histList().map(e => String(e.gameId));
      const a = ids.indexOf(state.selAnchor), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) {
        const on = !state.sel.has(id) || state.sel.has(state.selAnchor);
        ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => { if (on) state.sel.add(x); else state.sel.delete(x); });
        state.selAnchor = id; renderHistory(); return;
      }
    }
    if (state.sel.has(id)) state.sel.delete(id); else state.sel.add(id);
    state.selAnchor = id;
    renderHistory();
  }
  async function deleteSelected() {
    if (!_onDeleteMany || !state.sel.size) return;
    const ids = Array.from(state.sel);
    const done = await _onDeleteMany(ids);
    if (done) setSelMode(false);
  }

  // ---------- Facettes / synchro contrôles ----------
  function updateOppFacets() {
    const sel = D.getElementById('hxOpp'); if (!sel) return;
    // Adversaires proposés = ceux présents dans la tranche courante (héros
    // sélectionné + format + période + tag + IA), pour ne jamais offrir une
    // combinaison qui donnerait 0 partie.
    const f = { includeAI: state.includeAI, format: state.format || null, myHero: state.hero || null, period: state.period, tag: state.tag || null };
    const set = new Set();
    _entries.forEach(e => { if (passesFilters(e.record, f) && entryHasTag(e, f.tag)) { const o = oppHeroOf(e.record); if (o) set.add(o); } });
    const opps = Array.from(set).sort();
    if (state.opp && opps.indexOf(state.opp) < 0) state.opp = '';
    sel.innerHTML = '<option value="">Tous adversaires</option>' + opps.map(o => '<option value="' + esc2(o) + '">' + esc2(o) + '</option>').join('');
    sel.value = state.opp;
  }
  function updateFormatFacets() {
    const sel = D.getElementById('hxFormat'); if (!sel) return;
    const fmts = _L.facets.formats;
    sel.innerHTML = '<option value="">Tous formats</option>' + fmts.map(f => '<option value="' + esc2(f) + '">' + esc2(formatLabel(f)) + '</option>').join('');
    sel.value = state.format;
  }
  // Filtre « tag » : masqué tant qu'aucune partie n'est étiquetée (n'encombre
  // pas les filtres pour qui n'utilise pas les tags). Le <datalist> partagé
  // alimente l'auto-complétion de l'éditeur de tags.
  function updateTagFacets() {
    const chip = D.getElementById('hxTagChip'), sel = D.getElementById('hxTag'); if (!sel || !chip) return;
    const tags = _L.facets.tags || [];
    chip.hidden = tags.length === 0;
    if (state.tag && tags.map(tagKey).indexOf(tagKey(state.tag)) < 0) state.tag = '';
    sel.innerHTML = '<option value="">Tous tags</option>' + tags.map(t => '<option value="' + esc2(t) + '">' + esc2(t) + '</option>').join('');
    sel.value = state.tag;
    chip.classList.toggle('active', !!state.tag);
    let dl = D.getElementById('hxTagList');
    if (!dl) { dl = D.createElement('datalist'); dl.id = 'hxTagList'; D.body.appendChild(dl); }
    dl.innerHTML = tags.map(t => '<option value="' + esc2(t) + '"></option>').join('');
  }
  function syncFilters() {
    const ff = D.getElementById('hxFormat'); if (ff) { ff.value = state.format; ff.parentElement.classList.toggle('active', !!state.format); }
    const fo = D.getElementById('hxOpp'); if (fo) fo.parentElement.classList.toggle('active', !!state.opp);
    const ft = D.getElementById('hxTag'); if (ft) { ft.value = state.tag; const chip = D.getElementById('hxTagChip'); if (chip) chip.classList.toggle('active', !!state.tag); }
    D.getElementById('hxPeriod').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.p === state.period));
    const ai = D.getElementById('hxAI'); if (ai) { ai.setAttribute('aria-pressed', state.includeAI); ai.textContent = '🤖 IA ' + (state.includeAI ? 'incluse' : 'exclue'); }
    const active = !!state.format || !!state.opp || !!state.tag || state.period !== 'all' || state.includeAI;
    const r = D.getElementById('hxReset'); if (r) r.hidden = !active;
    // Résultat (Toutes / Victoires / Défaites) : remis à « Toutes » au changement
    // de héros → les boutons doivent suivre l'état.
    const rs = D.getElementById('hxRes'); if (rs) rs.querySelectorAll('button[data-res]').forEach(x => x.setAttribute('aria-pressed', x.dataset.res === state.res));
  }

  // ---------- Orchestration ----------
  function renderStats() { renderId(); renderTrend(); renderMatchups(); renderCardsWL(); renderCardPerf(); }
  function renderAll() {
    _L = lifeAgg();
    const heroes = _L.byMyHero.filter(m => m.hero !== '(inconnu)' && m.games > 0).map(m => m.hero);
    if (state.hero && heroes.indexOf(state.hero) < 0) state.hero = null;
    // Facettes AVANT l'agrégat : elles retirent un adversaire / tag devenu absent
    // de la tranche (ex. héros changé) ; sinon les stats seraient calculées avec
    // ce filtre fantôme (« 0 partie ») alors que le sélecteur affiche « Tous ».
    updateFormatFacets(); updateOppFacets(); updateTagFacets();
    _A = statsAgg();
    themeHero(); syncFilters();
    renderCarousel(); renderStats(); renderHistory(); renderExcluded();
  }

  // ---------- Métadonnées : favori + tags (édition depuis l'historique) ----------
  const normTags = arr => (root.FabDB && root.FabDB.normalizeTags) ? root.FabDB.normalizeTags(arr) : (Array.isArray(arr) ? arr.slice() : []);

  // Applique une modification de méta EN LOCAL (optimiste) puis délègue la
  // persistance + synchro au conteneur via _onMeta. On mute l'objet d'entrée
  // en place (même référence que la DB au prochain reload) et on re-rend :
  //   - tags → renderAll (peut changer les facettes et les stats filtrées) ;
  //   - favori → historique seul (n'entre dans aucune agrégation de stats).
  function applyMeta(id, patch) {
    const e = _entries.find(x => String(x.gameId) === String(id));
    if (!e) return;
    if ('tags' in patch) e.tags = normTags(patch.tags);
    if ('favorite' in patch) e.favorite = !!patch.favorite;
    try { e.metaUpdatedAt = new Date().toISOString(); } catch (err) { /* env sans Date */ }
    if ('tags' in patch) renderAll(); else renderHistory();
    if (_onMeta) {
      try { const r = _onMeta(id, { tags: e.tags || [], favorite: !!e.favorite }); if (r && typeof r.catch === 'function') r.catch(err => console.error(err)); }
      catch (err) { console.error(err); }
    }
  }
  function toggleFav(id) {
    const e = _entries.find(x => String(x.gameId) === String(id));
    if (!e) return;
    const willFav = !e.favorite;
    applyMeta(id, { favorite: willFav });
    toast(willFav ? '★ Ajouté aux favoris' : 'Favori retiré');
  }

  // Éditeur de tags : petite fenêtre modale (overlay hors #dashboardBody, donc
  // survit à un renderAll). Auto-complétion via le <datalist> partagé #hxTagList.
  let _tagEscHandler = null;
  function closeTagEditor() {
    const b = D.getElementById('tagedBack'); if (b) b.remove();
    if (_tagEscHandler) { D.removeEventListener('keydown', _tagEscHandler); _tagEscHandler = null; }
  }
  function openTagEditor(id) {
    const e = _entries.find(x => String(x.gameId) === String(id));
    if (!e) return;
    const rec = e.record, me = myHeroOf(rec) || '?', op = oppHeroOf(rec) || '?';
    let tags = normTags(entryTags(e));
    closeTagEditor();
    const back = D.createElement('div');
    back.className = 'taged-back'; back.id = 'tagedBack';
    back.innerHTML =
      '<div class="taged" role="dialog" aria-modal="true" aria-label="Modifier les tags">' +
        '<div class="taged-hd"><span>🏷 Tags — ' + esc2(me) + ' <i>vs</i> ' + esc2(op) + '</span>' +
        '<button class="taged-x" aria-label="Fermer">✕</button></div>' +
        '<div class="taged-chips" id="tagedChips"></div>' +
        '<form class="taged-add" id="tagedForm">' +
          '<input id="tagedInput" list="hxTagList" placeholder="Ajouter un tag… (ex. gone, spell)" maxlength="40" autocomplete="off">' +
          '<button type="submit">Ajouter</button></form>' +
        '<div class="taged-hint">Entrée pour ajouter · touche un tag pour le retirer.</div>' +
      '</div>';
    D.body.appendChild(back);
    const chipsEl = back.querySelector('#tagedChips'), input = back.querySelector('#tagedInput');
    function renderChips() {
      chipsEl.innerHTML = tags.length
        ? tags.map(t => '<button type="button" class="taged-chip" data-t="' + esc2(t) + '">' + esc2(t) + ' <span class="x">✕</span></button>').join('')
        : '<span class="taged-empty">Aucun tag pour l\'instant.</span>';
    }
    const commit = () => applyMeta(id, { tags: tags.slice() });
    renderChips();
    setTimeout(() => { try { input.focus(); } catch (e) { /* ignore */ } }, 30);
    chipsEl.addEventListener('click', ev => {
      const c = ev.target.closest('[data-t]'); if (!c) return;
      const k = tagKey(c.dataset.t);
      tags = tags.filter(t => tagKey(t) !== k);
      renderChips(); commit();
    });
    back.querySelector('#tagedForm').addEventListener('submit', ev => {
      ev.preventDefault();
      const v = input.value.trim();
      if (v) { tags = normTags(tags.concat(v)); renderChips(); commit(); }
      input.value = ''; input.focus();
    });
    back.querySelector('.taged-x').addEventListener('click', closeTagEditor);
    back.addEventListener('click', ev => { if (ev.target === back) closeTagEditor(); });
    _tagEscHandler = ev => { if (ev.key === 'Escape') closeTagEditor(); };
    D.addEventListener('keydown', _tagEscHandler);
  }

  // ---------- Desktop : mode focus + bascule des vues Cartes ----------
  // Agrandir un panneau (historique / matchups / cartes) : marque .hxwrap avec
  // data-max ; le CSS desktop redistribue la grille pour lui donner toute la zone
  // basse. Sans effet sur mobile (les boutons ⤢ y sont masqués). Re-cliquer le
  // même bouton réduit.
  function setMax(host, p) {
    const wrap = host.querySelector('.hxwrap'); if (!wrap) return;
    const next = (wrap.getAttribute('data-max') === p) ? '' : p;
    if (next) wrap.setAttribute('data-max', next); else wrap.removeAttribute('data-max');
    host.querySelectorAll('.hx-expand').forEach(b => {
      const on = !!next && b.dataset.max === next;
      b.textContent = on ? '⤡' : '⤢';
      b.title = on ? 'Réduire' : 'Agrandir';
      b.setAttribute('aria-pressed', on);
    });
  }
  // Bascule Cartes : « Cartes qui gagnent » (défaut) ↔ « Performance ». Desktop
  // seulement ; sur mobile les deux cartes restent empilées (cf. CSS).
  function setCard(host, which) {
    const sc = host.querySelector('#hxSubCards'); if (!sc) return;
    sc.classList.toggle('show-perf', which === 'perf');
    const t = host.querySelector('#hxCardToggle');
    if (t) t.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.cv === which));
  }

  // ---------- Survol : aperçu grande carte (section Cartes, desktop) ----------
  // Les noms de cartes portent data-card ; au survol on résout l'image (paresseux
  // + cache) et on affiche un aperçu. L'aperçu vit sur <body> (le tableau de bord
  // n'a pas de plein écran natif → aucun risque qu'il soit hors sous-arbre rendu).
  function setupCardPreview(host) {
    if (!root.CardImages || !root.CardImages.resolveCardImage || !D) return;
    let pv = D.getElementById('hx-cardpop');
    if (!pv) { pv = D.createElement('div'); pv.id = 'hx-cardpop'; pv.className = 'br-preview'; D.body.appendChild(pv); }
    const PW = 224, PH = 313, cache = {};
    function place(el) {
      const r = el.getBoundingClientRect();
      let left = r.left + r.width / 2 - PW / 2;
      let top = r.top - PH - 10;
      if (top < 8) top = Math.min(r.bottom + 10, window.innerHeight - PH - 8);
      left = Math.max(8, Math.min(left, window.innerWidth - PW - 8));
      pv.style.left = left + 'px'; pv.style.top = Math.max(8, top) + 'px';
    }
    function show(el) {
      const name = el.getAttribute('data-card'); if (!name) return;
      const url = cache[name];
      if (url === null) return;                       // image inconnue → rien
      if (url) { pv.style.backgroundImage = 'url("' + url + '")'; place(el); pv.classList.add('show'); return; }
      root.CardImages.resolveCardImage(name).then(u => {
        cache[name] = u || null;
        if (!u || pv._cur !== el) return;             // n'affiche que si on survole toujours cette carte
        pv.style.backgroundImage = 'url("' + u + '")'; place(el); pv.classList.add('show');
      });
    }
    host.addEventListener('mouseover', e => { const t = e.target.closest('[data-card]'); if (t) { pv._cur = t; show(t); } });
    host.addEventListener('mouseout', e => { const t = e.target.closest('[data-card]'); if (t) { pv._cur = null; pv.classList.remove('show'); } });
  }

  // ---------- Câblage (une seule fois) ----------
  function wire(host) {
    setupCardPreview(host);
    host.querySelector('#hxTabs').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      state.tab = b.dataset.tab; host.querySelector('#hxTabs').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      host.querySelector('#hxPanelStats').classList.toggle('active', state.tab === 'stats');
      host.querySelector('#hxPanelHist').classList.toggle('active', state.tab === 'hist'); window.scrollTo(0, 0);
    }));
    host.querySelector('#hxSubstat').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      state.sub = b.dataset.sub; host.querySelector('#hxSubstat').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b));
      host.querySelector('#hxSubOverview').classList.toggle('active', state.sub === 'overview');
      host.querySelector('#hxSubMatchups').classList.toggle('active', state.sub === 'matchups');
      host.querySelector('#hxSubCards').classList.toggle('active', state.sub === 'cards');
    }));
    host.querySelector('#hxCaro').addEventListener('click', e => {
      const c = e.target.closest('.hcard'); if (!c) return;
      const k = c.dataset.key; state.hero = (k === '__all__') ? null : (state.hero === k ? null : k);
      state.res = 'all'; renderAll();
    });
    // Format / période / tag = filtres de tranche : ils redéfinissent aussi le
    // carrousel des héros et la liste des adversaires → re-rendu complet.
    host.querySelector('#hxFormat').addEventListener('change', e => { state.format = e.target.value; renderAll(); });
    // L'adversaire ne change ni le carrousel ni sa propre liste → re-rendu partiel.
    host.querySelector('#hxOpp').addEventListener('change', e => { state.opp = e.target.value; syncFilters(); _A = statsAgg(); renderStats(); renderHistory(); });
    host.querySelector('#hxTag').addEventListener('change', e => { state.tag = e.target.value; renderAll(); });
    host.querySelector('#hxPeriod').querySelectorAll('button').forEach(b => b.addEventListener('click', () => { state.period = b.dataset.p; renderAll(); }));
    host.querySelector('#hxAI').addEventListener('click', () => { state.includeAI = !state.includeAI; renderAll(); });
    host.querySelector('#hxReset').addEventListener('click', () => { state.format = ''; state.opp = ''; state.tag = ''; state.period = 'all'; state.includeAI = false; renderAll(); });
    host.querySelector('#hxCardSearch').addEventListener('input', e => { state.cardQ = e.target.value; renderCardPerf(); });
    host.querySelector('#hxCardMode').addEventListener('change', e => { state.cardMode = e.target.value; renderCardPerf(); });
    host.querySelector('#hxCardCap').addEventListener('change', e => { state.cardCap = Number(e.target.value) || 0; renderCardPerf(); });
    host.querySelector('#hxCwlMin').addEventListener('change', e => { state.cwlMin = Number(e.target.value) || 1; renderCardsWL(); });
    host.querySelector('#hxCardTbl').addEventListener('click', e => {
      const th = e.target.closest('th.sortable'); if (!th) return; const k = th.dataset.key;
      if (state.cardSort.key === k) state.cardSort.dir = state.cardSort.dir === 'desc' ? 'asc' : 'desc';
      else { state.cardSort.key = k; state.cardSort.dir = k === 'name' ? 'asc' : 'desc'; }
      renderCardPerf();
    });
    const th = host.querySelector('#hxTrendHolder');
    if (th) {
      th.addEventListener('mousemove', e => trendHover(e.clientX));
      th.addEventListener('mouseleave', trendLeave);
      th.addEventListener('touchstart', e => { if (e.touches[0]) trendHover(e.touches[0].clientX); }, { passive: true });
      th.addEventListener('touchmove', e => { if (e.touches[0]) trendHover(e.touches[0].clientX); }, { passive: true });
      th.addEventListener('touchend', trendLeave);
    }
    host.querySelector('#hxRes').querySelectorAll('button[data-res]').forEach(b => b.addEventListener('click', () => { state.res = b.dataset.res; host.querySelectorAll('#hxRes button[data-res]').forEach(x => x.setAttribute('aria-pressed', x === b)); renderHistory(); }));
    host.querySelector('#hxFav').addEventListener('click', () => { state.fav = !state.fav; renderHistory(); });
    host.querySelector('#hxSearch').addEventListener('input', e => { state.q = e.target.value; renderHistory(); });
    host.querySelector('#hxSelBtn').addEventListener('click', () => setSelMode(!state.selMode));
    host.querySelector('#hxSelDone').addEventListener('click', () => setSelMode(false));
    host.querySelector('#hxSelNone').addEventListener('click', () => { state.sel.clear(); state.selAnchor = null; renderHistory(); });
    host.querySelector('#hxSelAll').addEventListener('click', () => { histList().forEach(e => state.sel.add(String(e.gameId))); renderHistory(); });
    host.querySelector('#hxSelDel').addEventListener('click', deleteSelected);
    host.querySelector('#hxList').addEventListener('keydown', e => {
      // Clavier : Entrée (ou Espace) sur une ligne de partie = l'ouvrir
      // (ou la cocher en mode sélection). Les boutons internes gardent la main.
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const it = e.target.closest('.gcard[data-id]');
      if (!it || e.target !== it) return;
      e.preventDefault(); it.click();
    });
    host.querySelector('#hxList').addEventListener('click', e => {
      if (e.target.closest('#hxMore')) { showMore(); return; }
      if (state.selMode) {
        const it = e.target.closest('[data-id]');
        if (it) { e.preventDefault(); toggleSel(it.dataset.id, e.shiftKey); }
        return;
      }
      const fav = e.target.closest('[data-fav]');
      if (fav) { e.stopPropagation(); toggleFav(fav.dataset.fav); return; }
      const tag = e.target.closest('[data-tag]');
      if (tag) { e.stopPropagation(); openTagEditor(tag.dataset.tag); return; }
      const del = e.target.closest('[data-del]');
      if (del) { e.stopPropagation(); if (_onDelete) _onDelete(del.dataset.del); return; }
      const item = e.target.closest('[data-id]');
      if (item) { const en = _entries.find(x => String(x.gameId) === item.dataset.id); if (en && _onOpen) _onOpen(en); }
    });
    host.querySelector('#hxMuSort').addEventListener('click', e => {
      const b = e.target.closest('button[data-s]'); if (!b) return;
      e.stopPropagation(); state.muSort = b.dataset.s; renderMatchups();
    });
    host.querySelector('#hxBad').addEventListener('click', e => {
      if (e.target.closest('#hxBadToggle')) { state.badOpen = !state.badOpen; renderExcluded(); return; }
      const op = e.target.closest('[data-bad-open]');
      if (op) { const x = ((_L && _L.excluded) || []).find(y => String(y.gameId) === op.dataset.badOpen); if (x && _onOpen) _onOpen(x.entry); return; }
      const del = e.target.closest('[data-bad-del]');
      if (del && _onDelete) _onDelete(del.dataset.badDel);
    });
    // Desktop : agrandir un panneau (⤢) + bascule Cartes qui gagnent / Performance.
    host.querySelectorAll('.hx-expand').forEach(b => b.addEventListener('click', () => setMax(host, b.dataset.max)));
    const ctog = host.querySelector('#hxCardToggle');
    if (ctog) ctog.querySelectorAll('button').forEach(b => b.addEventListener('click', () => setCard(host, b.dataset.cv)));
  }

  function mount(opts) {
    _entries = (opts && opts.entries) || [];
    setHeroCanon(_entries);
    _onOpen = (opts && opts.onOpen) || null;
    _onDelete = (opts && opts.onDelete) || null;
    _onDeleteMany = (opts && opts.onDeleteMany) || null;
    _onMeta = (opts && opts.onMeta) || null;
    _readOnly = !!(opts && opts.readOnly);
    // Changement de contexte (bascule ma biblio ↔ celle d'un ami) : on peut
    // (ré)initialiser le héros sélectionné pour ne pas rester sur un héros
    // absent de la nouvelle liste.
    if (opts && 'hero' in opts) state.hero = opts.hero;
    const host = D.getElementById('dashboardBody');
    if (!host) return;
    if (!_built) { buildSkeleton(host); wire(host); ensureToast(); _built = true; }
    renderAll();
  }
  function refresh() { if (_built) renderAll(); }

  // Exports : cœur d'agrégation (Node + navigateur) + API de rendu (navigateur).
  root.Dashboard = { aggregate, cardCellValue, searchKey, trendVerdict, rollingTrend, sortMatchups, formatLabel, toast, outcome, oppHeroOf, dateOf, mount, refresh, getHistState, setHistState, getHero: function () { return state.hero; }, applyHeroTheme: themeFor, restoreTheme: function () { themeFor(state.hero); } };
  if (typeof module === 'object' && module.exports) module.exports = root.Dashboard;
})(typeof self !== 'undefined' ? self : this);

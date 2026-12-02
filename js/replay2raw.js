/* ============================================================
 * Replay2Raw — replay OFFICIEL Talishar → log brut au format du Log Grabber
 * (pur, testable en Node, importé tel quel par l'Edge Function ingest-replay).
 * ------------------------------------------------------------
 * Le replay remplace le Log Grabber : une partie qui n'a QUE son replay doit
 * exister partout comme une partie captée. On génère donc un `raw` que le
 * parseur, les vues, report-read et game-read lisent sans changement :
 *   - journal : `replayLog.txt` = les MÊMES lignes HTML que le chatLog
 *     (WriteLog.php), couleurs <PLAYERnCOLOR> résolues du point de vue de ma
 *     place (LogForViewer), traduites comme le grabber (chatLogToLines) ;
 *   - snapshots par tour (main, arsenal, terrain, cimetière, banni, soul, PV,
 *     formes de héros) depuis les états `turn_<P>-<N>_Gamestate.txt` ;
 *   - END GAME STATS reconstitué depuis l'état final (CardStats / TurnStats,
 *     comme SerializeGameResult / PopulateTurnStatsAndAggregates de Talishar
 *     includes/functions.inc.php ; constantes de Libraries/StatFunctions.php) ;
 *   - bloc RAW CHATLOG (couleurs des cartes par occurrence).
 *   - COMBAT CHAIN (attaque/défense effectives) depuis l'état de chaîne des états pas à pas ;
 * Le replay ne porte pas le n° de partie Talishar : le grabber de replays le
 * relève pendant la partie (store Redux) et l'envoie avec le paquet ; à défaut
 * la clé est le GUID de la partie.
 *
 * API (window.Replay2Raw / module.exports) :
 *   convert(paquet, { gameId, startedAt }) → { game_id, raw, my_hero, opp_hero, format, captured_at }
 *   endStats(paquet) → objet END GAME STATS ({ myPlayerID, byPlayer })
 *   SOURCE           → valeur de `captured_with` (repère une partie générée depuis un replay)
 *   CONVERTER        → version de la conversion, écrite dans `captured_with` (« replay v2 … ») ;
 *                      converterVersion(captured_with ou raw) la relit (1 si absente) → l'app
 *                      regénère depuis le replay les parties d'une version antérieure.
 * ============================================================ */
(function (root) {
  'use strict';

  const RB = (typeof module === 'object' && module.exports) ? require('./replaybundle.js') : root.ReplayBundle;
  const SOURCE = 'replay';
  // v2 : équipement de départ (META my/opp_equipment) + compteurs d'équipement par tour.
  const CONVERTER = 2;
  const BLUE = '#128ee5', RED = '#cb0202';   // LogForViewer : bleu = moi, rouge = adversaire

  // ---------- Journal ----------
  function stripHtmlText(x) { return String(x == null ? '' : x).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }
  const TURN_START_RE = /\[\[TURN_START:(\d+):(\d+)\]\]/;
  // Même traduction que le grabber (talishar-log-grabber.user.js, chatLogToLines).
  function chatLogToLines(raw, name1, name2) {
    const out = [];
    for (const r of raw) {
      const txt = stripHtmlText(r);
      if (!txt) continue;
      const tm = txt.match(TURN_START_RE);
      if (tm) {
        const nm = tm[2] === '1' ? name1 : (tm[2] === '2' ? name2 : null);
        out.push(nm ? (nm + "'s turn " + tm[1] + ' has begun.') : ('Turn ' + tm[1] + 'Player ' + tm[2]));
        continue;
      }
      out.push(txt.split('Player 1').join(name1).split('Player 2').join(name2));
    }
    return out;
  }
  function viewerLog(text, me) {
    const c1 = me === 1 ? BLUE : RED, c2 = me === 2 ? BLUE : RED;
    return String(text || '').split(/\r?\n/)
      .map(l => l.split('<PLAYER1COLOR>').join(c1).split('<PLAYER2COLOR>').join(c2))
      .filter(l => stripHtmlText(l));
  }

  // ---------- États bruts (lignes non décodées par ReplayBundle) ----------
  function lines(text) { return typeof text === 'string' ? text.split(/\r?\n/) : []; }
  function extraLine(L, k) {   // ligne « 57+N+k » : décalée par le nombre de maillons de chaîne
    const n = parseInt(String(L[56] || '').trim(), 10) || 0;
    return L[k + n];
  }
  const nums = s => String(s || '').trim().split(' ').filter(x => x !== '');
  function jsonLine(s) { try { const v = JSON.parse(String(s || '').trim()); return v && typeof v === 'object' ? v : null; } catch (_) { return null; } }

  // ---------- END GAME STATS (port de SerializeGameResult) ----------
  const CSP = 10, TSP = 15;
  const CS = { played: 1, blocked: 2, pitched: 3, hits: 4, charged: 5, discarded: 6, activated: 7, passiveTriggered: 8, katsuDiscard: 9 };
  const TS = { threatened: 0, dealt: 1, offense: 2, defense: 3, pitched: 4, cardsBlocked: 5, resUsed: 6, resLeft: 7,
    cardsLeft: 8, dmgBlocked: 9, lifeGained: 11, prevented: 12, lifeLost: 13, discarded: 14 };
  const HAND_SIZE = 4;   // StatsHandSize() retombe sur 4 quand le héros est inconnu
  const r2 = x => Math.round(x * 100) / 100;

  function usedBlocks(ts) {
    const out = [];
    for (let i = 0; i + TSP <= ts.length; i += TSP) {
      for (let j = 0; j < TSP; j++) if (ts[i + j] !== 0) { out.push(i); break; }
    }
    return out;
  }
  function playerStats(L, p, me, names, startChar, startDeck, winner, first) {
    const base = p === 1 ? 0 : 18;
    const cs = nums(L[base + 14]), ts = nums(L[base + 15]).map(Number);
    const ots = nums(L[(p === 1 ? 18 : 0) + 15]).map(Number);
    const life = jsonLine(extraLine(L, p === 1 ? 80 : 81)) || {}, oLife = jsonLine(extraLine(L, p === 1 ? 81 : 80)) || {};
    const turnCount = parseInt(String(extraLine(L, p === 1 ? 85 : 86) || '').trim(), 10);
    const nm = id => (names[id] || RB.guessName(id));
    const d = {};
    d.turns = isFinite(turnCount) ? turnCount : null;
    d.result = p === winner ? 1 : 0;
    if (winner != null) d.winner = winner;
    d.firstPlayer = p === first ? 1 : 0;
    const myChar = startChar[p] || [], oppChar = startChar[p === 1 ? 2 : 1] || [];
    if (myChar[0]) d.yourHero = myChar[0];
    if (oppChar[0]) { d.opponentHero = oppChar[0]; d.opposingHero = oppChar[0]; }
    // Comme PopulateCardStatResults : les cartes du DECK (liste de départ, copies
    // comptées, même jamais jouées) dans cardResults ; hors deck → arenaCardResults
    // (personnage/équipement/arme, ou activée/déclenchée/pitchée), sinon tokenResults.
    const deckIds = startDeck[p] || [], charIds = new Set(startChar[p] || []);
    const entry = (id, st) => ({ cardId: id, played: st('played'), blocked: st('blocked'), pitched: st('pitched'), hits: st('hits'),
      discarded: st('discarded'), charged: st('charged'), cardName: nm(id), pitchValue: RB.pitchOfId(id) || 0,
      katsuDiscard: st('katsuDiscard'), activated: st('activated'), passiveTriggered: st('passiveTriggered') });
    const copies = {};
    deckIds.forEach(id => { copies[id] = (copies[id] || 0) + 1; });
    d.cardResults = Object.keys(copies).map(id => Object.assign(entry(id, () => 0), { numCopies: copies[id] }));
    d.arenaCardResults = []; d.tokenResults = [];
    for (let i = 0; i + CSP <= cs.length; i += CSP) {
      const id = cs[i], st = k => +cs[i + CS[k]] || 0, e = entry(id, st);
      const inDeck = d.cardResults.find(c => c.cardId === id);
      if (inDeck) { Object.assign(inDeck, e, { numCopies: inDeck.numCopies }); continue; }
      if (charIds.has(id) || st('activated') > 0 || st('passiveTriggered') > 0 || st('pitched') > 0) d.arenaCardResults.push(e);
      else d.tokenResults.push(e);
    }
    const counts = {};
    myChar.forEach(id => { counts[id] = (counts[id] || 0) + 1; });
    d.character = Object.keys(counts).map(id => ({ cardId: id, cardName: nm(id), numCopies: counts[id] }));
    const used = usedBlocks(ts), last = used.length ? used[used.length - 1] : -1;
    d.turnResults = {};
    for (let i = 0, t = 0; i <= last; i += TSP, t++) {
      const v = k => ts[i + TS[k]] || 0;
      d.turnResults['turn_' + t] = {
        cardsUsed: v('offense') + v('defense'), cardsBlocked: v('cardsBlocked'), cardsPitched: v('pitched'),
        cardsDiscarded: v('discarded'), resourcesUsed: v('resUsed'), resourcesLeft: v('resLeft'), cardsLeft: v('cardsLeft'),
        damageThreatened: v('threatened'), damageDealt: v('dealt'), damageBlocked: v('dmgBlocked'), damagePrevented: v('prevented'),
        damageTaken: ots[i + TS.dealt] || 0, lifeGained: v('lifeGained'), lifeLost: v('lifeLost'),
        lifeAtTurnEnd: life[t] != null ? +life[t] : null, opponentLifeAtTurnEnd: oLife[t] != null ? +oLife[t] : null, turnNo: t
      };
    }
    // Agrégats (PopulateAggregateStats, variante sans exclusion).
    const tot = { threatened: 0, dealt: 0, resUsed: 0, cardsLeft: 0, defCards: 0, blocked: 0, gained: 0, prevented: 0, lost: 0 };
    used.forEach(i => {
      tot.threatened += ts[i + TS.threatened] || 0; tot.dealt += ts[i + TS.dealt] || 0;
      tot.resUsed += ts[i + TS.resUsed] || 0; tot.cardsLeft += ts[i + TS.cardsLeft] || 0;
      tot.defCards += (ts[i + TS.defense] || 0) + (ts[i + TS.cardsBlocked] || 0);
      tot.blocked += ts[i + TS.dmgBlocked] || 0; tot.gained += ts[i + TS.lifeGained] || 0;
      tot.prevented += ts[i + TS.prevented] || 0; tot.lost += ts[i + TS.lifeLost] || 0;
    });
    const n = Math.max(1, used.length), off = Math.max(1, HAND_SIZE * n - tot.defCards);
    const combat = tot.threatened + tot.blocked, value = combat + tot.gained + tot.lost + tot.prevented;
    Object.assign(d, {
      totalDamageThreatened: tot.threatened, totalDamageDealt: tot.dealt, totalLifeGained: tot.gained,
      totalDamageBlocked: tot.blocked, totalDamagePrevented: tot.prevented, totalLifeLost: tot.lost,
      averageDamageThreatenedPerTurn: r2(tot.threatened / n), averageDamageDealtPerTurn: r2(tot.dealt / n),
      averageDamageThreatenedPerCard: r2(tot.threatened / off), averageResourcesUsedPerTurn: r2(tot.resUsed / n),
      averageCardsLeftOverPerTurn: r2(tot.cardsLeft / n), averageCombatValuePerTurn: r2(combat / n), averageValuePerTurn: r2(value / n)
    });
    const t1 = +String(extraLine(L, 66) || '').trim() || 0, t2 = +String(extraLine(L, 67) || '').trim() || 0;
    d.yourTime = p === 1 ? t1 : t2; d.totalTime = t1 + t2;
    return d;
  }

  function finalStateText(bundle) {
    const ks = Object.keys(bundle.files).map(f => { const m = /^replayState_(\d+)\.txt$/.exec(f); return m ? +m[1] : null; })
      .filter(k => k != null).sort((a, b) => a - b);
    return ks.length ? bundle.files['replayState_' + ks[ks.length - 1] + '.txt'] : null;
  }
  const startState = d => d.initial() || (d.turns[0] && d.turnState(d.turns[0].turn, d.turns[0].player));
  function startCharacters(d) {
    const st = startState(d);
    const ids = p => (st ? st.players[p].character.map(c => c.id) : []);
    return { 1: ids(1), 2: ids(2) };
  }
  // Liste de deck de départ (deck + main + arsenal de l'état initial).
  function startDecks(d) {
    const st = startState(d);
    const ids = p => (st ? [].concat(st.players[p].deck, st.players[p].hand.map(c => c.id), st.players[p].arsenal.map(c => c.id)) : []);
    return { 1: ids(1), 2: ids(2) };
  }

  // Noms des cartes : journal, + héros des métadonnées (jamais nommés dans le journal
  // s'ils ne sont pas ciblés : « Arakni, Web of Deceit » plutôt que deviné).
  function decodeNamed(bundle) {
    const d = RB.decode(bundle), meta = d.meta || {};
    [1, 2].forEach(p => {
      const id = meta['p' + p + 'HeroCardId'], nm = meta['p' + p + 'HeroName'];
      if (id && nm && !d.names[id]) d.names[id] = nm;
    });
    return d;
  }

  function endStats(bundle) {
    const d = decodeNamed(bundle);
    const me = d.playerID;
    const L = lines(finalStateText(bundle));
    if (!me || L.length < 60) return null;
    const winner = parseInt(String(L[38] || '').trim(), 10);
    const first = parseInt(String(L[39] || '').trim(), 10);
    // 0 = pas (encore) de vainqueur, sauf partie terminée → nulle (PlayerWon(0)).
    const w = (winner === 1 || winner === 2) ? winner : (winner === 0 && finalOver(L) ? 0 : null);
    const sc = startCharacters(d), sd = startDecks(d);
    return {
      myPlayerID: me, source: SOURCE,
      byPlayer: { 1: playerStats(L, 1, me, d.names, sc, sd, w, first), 2: playerStats(L, 2, me, d.names, sc, sd, w, first) }
    };
  }
  function finalOver(L) { return String(extraLine(L, 61) || '').trim() === '2'; }

  // ---------- Chaîne de combat (attaque/défense EFFECTIVES) ----------
  // Comme le bloc COMBAT CHAIN du Log Grabber (activeChainLink.totalPower/totalDefense),
  // mais lu dans les états pas à pas : ligne 44 = chaîne (pièce 0 = attaquant),
  // ligne 45 = état de chaîne, valeurs mises en cache par EvaluateCombatChain
  // (CombatChain.php ; indices $CCS_* de Constants.php). On garde la DERNIÈRE valeur
  // de chaque lien (les pumps s'ajoutent). Vérifié identique au Log Grabber (27/27 liens).
  const CCS = { power: 22, block: 23, dominate: 27, overpower: 31, goAgain: 48 };
  function combatChain(bundle, names, turnKey, heroOf) {
    const ks = Object.keys(bundle.files).map(f => (/^replayState_(\d+)\.txt$/.exec(f) || [])[1])
      .filter(Boolean).map(Number).sort((a, b) => a - b);
    const links = [];
    let cur = null;
    for (const k of ks) {
      const L = lines(bundle.files['replayState_' + k + '.txt']);
      if (L.length < 60) continue;
      const id = nums(L[44])[0];
      if (!id || id === '-') { if (cur) { links.push(cur); cur = null; } continue; }
      const ccs = nums(L[45]), main = parseInt(String(L[54]).trim(), 10), turn = parseInt(String(L[41]).trim(), 10);
      const key = turnKey(main, turn), card = names[id] || RB.guessName(id);
      const kw = ['goAgain', 'dominate', 'overpower'].filter(w => ccs[CCS[w]] === '1');
      const o = { turn: key, card, power: +ccs[CCS.power] || 0, defense: +ccs[CCS.block] || 0, prevent: 0, target: heroOf(L, main === 1 ? 2 : 1), kw };
      if (!cur || cur.card !== card || cur.turn !== key) { if (cur) links.push(cur); cur = o; } else Object.assign(cur, o);
    }
    if (cur) links.push(cur);
    return links;
  }

  // ---------- Snapshots par tour ----------
  const withId = c => c.name + ' (' + c.id + ')';
  const list = (arr, f) => (arr && arr.length) ? arr.map(f || (c => c.name)).join(', ') : '(vide)';
  function block(title, rows) { return rows.length ? '\n=== ' + title + ' ===\n' + rows.join('\n') + '\n' : ''; }

  // ---------- Équipement ----------
  // Emplacement d'une pièce = pièce 15 de la zone personnage du gamestate → clés du Log Grabber.
  const EQ_SLOT = { Head: 'head', Chest: 'chest', Arms: 'arms', Legs: 'legs', LWep: 'weaponL', RWep: 'weaponR' };
  const EQ_ORDER = ['head', 'chest', 'arms', 'legs', 'weaponL', 'weaponR'];
  function equipOf(pl) {
    const out = {};
    (pl ? pl.character.slice(1) : []).forEach(c => { const k = EQ_SLOT[c.slot]; if (k && !out[k] && c.id) out[k] = c; });
    return out;
  }
  // « head=Prey Spotters (prey_spotters) | … » comme le Log Grabber. La 2e copie d'une arme
  // (identifiant « _r ») garde son « R » : le parseur s'en sert pour distinguer les deux copies.
  function equipText(pl) {
    const e = equipOf(pl);
    const parts = EQ_ORDER.filter(k => e[k]).map(k => {
      const c = e[k], nm = c.name + (/_r$/.test(c.id) && !/\sR$/.test(c.name) ? ' R' : '');
      return k + '=' + nm + ' (' + c.id + ')';
    });
    return parts.length ? parts.join(' | ') : '(non capté)';
  }
  // Compteurs ≠ 0 : charges (`chest=2`) et compteurs de blocage « -1 » (`chest.def=-1`), jamais additionnés.
  function equipCounters(pl) {
    const e = equipOf(pl), parts = [];
    EQ_ORDER.forEach(k => {
      const c = e[k]; if (!c) return;
      if (c.counters) parts.push(k + '=' + c.counters);
      if (c.defCounters) parts.push(k + '.def=' + c.defCounters);
    });
    return parts.join(', ');
  }

  function convert(bundle, opts) {
    opts = opts || {};
    const d = decodeNamed(bundle);
    const meta = d.meta || {};
    const me = d.playerID, opp = me === 1 ? 2 : me === 2 ? 1 : null;
    if (!opp) throw new Error('place du joueur inconnue');
    const heroName = p => meta['p' + p + 'HeroName'] || RB.guessName(meta['p' + p + 'HeroCardId']) || ('Player ' + p);
    const heroId = p => meta['p' + p + 'HeroCardId'] || '';
    const pseudo = p => String(meta['p' + p + 'DisplayName'] || '').trim() || null;
    // Libellés des joueurs dans le journal (comme le grabber) ; miroir → pseudos, sinon « Héros J1/J2 ».
    let n1 = heroName(1), n2 = heroName(2);
    if (n1.toLowerCase() === n2.toLowerCase()) {
      if (pseudo(1) && pseudo(2) && pseudo(1) !== pseudo(2)) { n1 = pseudo(1); n2 = pseudo(2); }
      else { n1 += ' J1'; n2 += ' J2'; }
    }
    const label = p => (p === 1 ? n1 : n2);
    const guid = String(meta.gameGUID || '').toLowerCase();
    const gameId = opts.gameId != null && String(opts.gameId) !== '' ? String(opts.gameId) : guid;
    if (!gameId) throw new Error('partie sans identifiant');
    const endedSec = Number(bundle.endedAt) || Number(meta.endedAt) || Number(meta.savedAt) || null;
    const startedSec = Number(opts.startedAt) || endedSec;
    const capturedAt = startedSec ? new Date(startedSec * 1000).toISOString() : null;

    const raw = viewerLog(bundle.files['replayLog.txt'], me);
    const text = chatLogToLines(raw, n1, n2);

    // États de début de tour, dans l'ordre du jeu (manche, puis 1er joueur d'abord).
    const init = d.initial();
    const firstPlayer = (init && init.firstPlayer) || (d.turns[0] && d.turns[0].player) || 1;
    const turns = d.turns.slice().sort((a, b) => a.turn - b.turn || (a.player === firstPlayer ? 0 : 1) - (b.player === firstPlayer ? 0 : 1));
    const snaps = [];
    turns.forEach((t, k) => {
      const st = d.turnState(t.turn, t.player);
      if (!st) return;
      if (k === 0) snaps.push({ key: 'OUVERTURE', st });
      snaps.push({ key: label(t.player) + ' #' + t.turn, st });
    });
    const rows = f => snaps.map(s => '[' + s.key + '] ' + f(s.st));
    const two = f => rows(st => 'me: ' + f(st.players[me], true) + ' | opp: ' + f(st.players[opp], false));
    const field = pl => list([].concat(pl.items, pl.auras, pl.allies, pl.permanents));
    const banish = (pl, mine) => list(pl.banish.filter(c => mine || !c.faceDown));
    const soul = pl => String(pl.soul.length) + (pl.soul.length ? ' (' + pl.soul.map(c => c.name).join(', ') + ')' : '');
    const hero = pl => (pl.character[0] ? pl.character[0].name : '(inconnu)');
    const stats = endStats(bundle);
    // Tour 0 = tour du 1er joueur, jamais marqué dans le journal → « Ouverture ».
    const chainTurnKey = (main, turn) => (turn === 0 || !(main === 1 || main === 2)) ? '__opening__' : label(main) + '#' + turn;
    const chainHero = (L, p) => { const id = nums(L[p === 1 ? 3 : 21])[0]; return id ? (d.names[id] || RB.guessName(id)) : null; };
    const chain = combatChain(bundle, d.names, chainTurnKey, chainHero);

    const startSt = init || (snaps[0] && snaps[0].st);
    const startLife = p => (startSt ? startSt.life[p] : null);
    const startDeck = p => (startSt ? startSt.players[p].deckCount + startSt.players[p].hand.length : null);
    const val = v => (v == null || v === '') ? '(non capté)' : v;
    const metaRows = [
      ['schema', 'v1'], ['captured_with', SOURCE + ' v' + CONVERTER + ' (Talishar, format ' + val(meta.formatVersion) + ')'],
      ['game_url', /^\d+$/.test(gameId) ? 'https://talishar.net/game/play/' + gameId : '(non capté)'],
      ['game_guid', val(guid)], ['captured_at', val(capturedAt)], ['format', val(meta.format)], ['vs_ai', '(non capté)'],
      ['me', val(pseudo(me))], ['opponent', val(pseudo(opp))],
      ['my_hero', heroName(me) + (heroId(me) ? ' (' + heroId(me) + ')' : '')],
      ['opp_hero', heroName(opp) + (heroId(opp) ? ' (' + heroId(opp) + ')' : '')],
      ['my_start_life', val(startLife(me))], ['opp_start_life', val(startLife(opp))],
      ['my_start_deck_size', val(startDeck(me))], ['opp_start_deck_size', val(startDeck(opp))],
      ['my_equipment', startSt ? equipText(startSt.players[me]) : '(non capté)'],
      ['opp_equipment', startSt ? equipText(startSt.players[opp]) : '(non capté)']
    ];
    // Compteurs d'équipement par tour : bloc omis s'il n'y en a jamais eu (comme le Log Grabber).
    const ctrRows = rows(st => 'me: ' + (equipCounters(st.players[me]) || '(aucun)') + ' | opp: ' + (equipCounters(st.players[opp]) || '(aucun)'));
    const anyCtr = snaps.some(s => equipCounters(s.st.players[me]) || equipCounters(s.st.players[opp]));
    const date = capturedAt ? new Date(capturedAt).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '';
    const out = '=== Talishar game ' + gameId + ' — ' + date + ' ===\n\n'
      + text.join('\n') + '\n'
      + block('HAND SNAPSHOTS (ta main, lue dans le replay officiel)', rows(st => list(st.players[me].hand, withId)))
      + block('ARSENAL SNAPSHOTS (ton arsenal, lu dans le replay officiel)', rows(st => list(st.players[me].arsenal, withId)))
      + block('OPP ARSENAL COUNT (arsenal adverse : NOMBRE de cartes)', rows(st => String(st.players[opp].arsenal.length)))
      + block('FIELD SNAPSHOTS (permanents/tokens en jeu : toi | adversaire)', two(field))
      + block('GRAVEYARD SNAPSHOTS (cimetière : toi | adversaire)', two(pl => list(pl.discard)))
      + block('BANISH SNAPSHOTS (banni : toi | adversaire)', two(banish))
      + block('SOUL SNAPSHOTS (zone soul : nombre — noms entre parenthèses si révélés : toi | adversaire)', two(soul))
      + block('HERO FORMS (forme du héros par tour : toi | adversaire)', two(hero))
      + block('EQUIP COUNTERS (compteurs d\'équipement par tour : toi | adversaire)', anyCtr ? ctrRows : [])
      + block('LIFE SNAPSHOTS (vie et taille de deck : toi / adversaire)', rows(st =>
          'me=' + st.life[me] + ' opp=' + st.life[opp] + ' myDeck=' + st.players[me].deckCount + ' oppDeck=' + st.players[opp].deckCount))
      + '\n=== META ===\n' + metaRows.map(([k, v]) => k + ': ' + v).join('\n') + '\n'
      + block('COMBAT CHAIN (attaque/défense effectives, buffs compris)', chain.map(l => JSON.stringify(l)))
      + (stats ? '\n=== END GAME STATS (Talishar, JSON) ===\n' + JSON.stringify(stats) + '\n' : '')
      + (raw.length ? '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' + JSON.stringify(raw) + '\n' : '');

    const heroLabel = p => heroName(p) + (heroId(p) ? ' (' + heroId(p) + ')' : '');
    return { game_id: gameId, raw: out, my_hero: heroLabel(me), opp_hero: heroLabel(opp), format: meta.format || null, captured_at: capturedAt };
  }

  // Le raw a-t-il été généré depuis un replay (et donc remplaçable par un replay plus récent) ?
  const isGenerated = raw => /^captured_with: replay\b/m.test(String(raw || ''));
  // Version de conversion d'un raw généré (ou de sa valeur `captured_with`) ; 0 si non généré.
  function converterVersion(x) {
    const m = /(?:^|\n)(?:captured_with: )?replay(?: v(\d+))?\b/.exec(String(x || ''));
    return m ? (m[1] ? +m[1] : 1) : 0;
  }

  const api = { SOURCE, CONVERTER, convert, endStats, isGenerated, converterVersion, chatLogToLines };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.Replay2Raw = api;
})(typeof self !== 'undefined' ? self : this);

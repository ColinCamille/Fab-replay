/* ============================================================
 * ReplayBundle — lecture des replays OFFICIELS Talishar (pur, testable en Node).
 * ------------------------------------------------------------
 * Le grabber de replays (talishar-replay-grabber.user.js) envoie un « paquet »
 * JSON : { format:'talishar-replay-bundle', version:1, playerID (ma place 1/2),
 * meta (replayMetadata.json), files:{ nom: texte } }. Ses fichiers d'état
 * (`turn_<joueur>-<tour>_Gamestate.txt`, `replayState_<étape>.txt`) sont des
 * gamestates Talishar COMPLETS : mains et arsenal des deux joueurs, ordre du
 * deck… Grille des lignes : `ParseGamestate.php` (serveur Talishar) ; largeur
 * des zones (« pièces » par carte) : constantes `*Pieces()` de `Constants.php`.
 *
 * - `turn_<P>-<N>_Gamestate.txt` est écrit par MakeStartTurnBackup() au DÉBUT
 *   du tour N de P (= 1er replayState de ce tour, vérifié sur un vrai replay).
 *   N est un numéro de MANCHE ($currentTurn, celui du marqueur [[TURN_START:N:P]]) :
 *   les DEUX joueurs ont un tour N (turn_1-3 ET turn_2-3) ; le 1er joueur ouvre en
 *   tour 0. Clé d'un tour = joueur + N, jamais N seul.
 * - `replayState_<k>.txt` = état après chaque action, dans l'ordre.
 *
 * API (window.ReplayBundle / module.exports) :
 *   parseState(texte, noms?)   → état décodé (null si illisible)
 *   cardNameMap(replayLog)     → { cardId: nom } depuis le journal HTML
 *   decode(paquet)             → { meta, playerID, names, turns[], stepCount, state(k), turnState(n) }
 *   forRecord(paquet)          → pièce jointe compacte pour le record (GAME.replay)
 *   turnKey(camp, n)           → clé de byTurn ('me#3' / 'opp#3')
 *   summaryText(paquet, opts?) → résumé TEXTE compact pour l'analyse (game-read)
 * ============================================================ */
(function (root) {
  'use strict';

  const FORMAT = 'talishar-replay-bundle';
  const IMG_BASE = 'https://images.talishar.net/public/cardimages/english/';

  // Lignes d'un joueur (J1 ; J2 = +18) et largeur de pièce par zone.
  const ZONES = {
    hand: [1, 1], deck: [2, 1], character: [3, 16], arsenal: [5, 7], items: [6, 14],
    auras: [7, 15], discard: [8, 3], pitch: [9, 2], banish: [10, 3], soul: [13, 1],
    allies: [16, 15], permanents: [17, 4]
  };
  const P2_OFFSET = 18;

  function words(line) { line = String(line == null ? '' : line).trim(); return line ? line.split(' ') : []; }
  function chunks(arr, n) { const out = []; for (let i = 0; i + n <= arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }

  // Couleur de l'impression portée par l'identifiant (cf. CLAUDE.md §7).
  function pitchOfId(id) {
    const m = /_(red|yellow|blue)$/.exec(String(id || ''));
    return m ? ({ red: 1, yellow: 2, blue: 3 })[m[1]] : null;
  }
  // Nom DEVINÉ depuis l'identifiant (carte jamais nommée dans le journal) :
  // « art_of_war_yellow » → « Art Of War ». Marqué `guessed` — l'image, elle, vient
  // de l'identifiant exact (CDN Talishar), donc jamais de mauvaise carte affichée.
  function guessName(id) {
    return String(id || '').replace(/_(red|yellow|blue)$/, '').split('_').filter(Boolean)
      .map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  function card(id, names) {
    const known = names && names[id];
    return { id, name: known || guessName(id), pitch: pitchOfId(id), guessed: !known, img: IMG_BASE + id + '.webp' };
  }

  // Identifiants → noms tels que Talishar les écrit dans le journal :
  // <span … ShowDetail(event,'…/<cardId>.webp')…>Nom</span>.
  const SHOWDETAIL_RE = /ShowDetail\([^)]*?\/([a-z0-9_]+)\.webp[^)]*\)[^>]*>([^<]+)</gi;
  function cardNameMap(log) {
    const out = {};
    const text = Array.isArray(log) ? log.join('\n') : String(log || '');
    SHOWDETAIL_RE.lastIndex = 0;
    let m;
    while ((m = SHOWDETAIL_RE.exec(text))) { if (!out[m[1]]) out[m[1]] = m[2].trim(); }
    return out;
  }

  function decodePlayer(lines, base, names) {
    const z = k => chunks(words(lines[base + ZONES[k][0]]), ZONES[k][1]);
    const ids = k => z(k).map(p => p[0]).filter(id => id && id !== '-');
    return {
      hand: ids('hand').map(id => card(id, names)),
      deckCount: words(lines[base + ZONES.deck[0]]).length,
      deck: ids('deck'),   // ordre de pioche (identifiants seuls : léger)
      // Personnage/équipement : statut 2 = prêt, 1 = utilisé, 0 = détruit ; pièce 15 = emplacement.
      character: z('character').map(p => Object.assign(card(p[0], names), {
        status: +p[1], counters: +p[2] || 0, powerCounters: +p[3] || 0, defCounters: +p[4] || 0,
        destroyed: p[1] === '0', slot: p[15] && p[15] !== '-' ? p[15] : null
      })),
      arsenal: z('arsenal').map(p => Object.assign(card(p[0], names), { faceUp: p[1] === 'UP' })),
      items: ids('items').map(id => card(id, names)),
      auras: ids('auras').map(id => card(id, names)),
      allies: ids('allies').map(id => card(id, names)),
      permanents: ids('permanents').map(id => card(id, names)),
      discard: z('discard').map(p => Object.assign(card(p[0], names), { faceDown: p[2] === 'DOWN' })),
      pitch: ids('pitch').map(id => card(id, names)),
      banish: z('banish').map(p => Object.assign(card(p[0], names), { faceDown: p[1] === 'DOWN' })),
      soul: ids('soul').map(id => card(id, names))
    };
  }

  /** Gamestate texte → état décodé. null si ce n'est pas un gamestate Talishar. */
  function parseState(text, names) {
    if (typeof text !== 'string') return null;
    const lines = text.split(/\r?\n/);
    if (lines.length < 60) return null;
    const life = words(lines[0]).map(Number);
    if (life.length < 2 || life.some(n => !isFinite(n))) return null;
    const num = i => { const v = parseInt(String(lines[i] || '').trim(), 10); return isFinite(v) ? v : null; };
    const nLinks = num(56) || 0;
    return {
      life: { 1: life[0], 2: life[1] },
      players: { 1: decodePlayer(lines, 0, names), 2: decodePlayer(lines, P2_OFFSET, names) },
      winner: num(38), firstPlayer: num(39), currentPlayer: num(40), turn: num(41),
      mainPlayer: num(54), status: num(61 + nLinks)   // 0 début, 1 en jeu, 2 terminée
    };
  }

  function isBundle(b) { return !!(b && b.format === FORMAT && b.files && typeof b.files === 'object'); }

  /** Paquet → accès aux états (décodage paresseux des états pas à pas). */
  function decode(bundle) {
    if (!isBundle(bundle)) throw new Error('paquet de replay invalide');
    const files = bundle.files, meta = bundle.meta || {};
    const names = cardNameMap(files['replayLog.txt']);
    const playerID = +(bundle.playerID || meta.savedByPlayerID) || null;
    const turns = [], steps = [];
    Object.keys(files).forEach(f => {
      let m;
      if ((m = /^turn_([12])-(\d+)_Gamestate\.txt$/.exec(f))) turns.push({ player: +m[1], turn: +m[2], file: f });
      else if ((m = /^replayState_(\d+)\.txt$/.exec(f))) steps.push({ k: +m[1], file: f });
    });
    turns.sort((a, b) => a.turn - b.turn || a.player - b.player);
    steps.sort((a, b) => a.k - b.k);
    const cache = {};
    const read = f => (cache[f] !== undefined ? cache[f] : (cache[f] = parseState(files[f], names)));
    return {
      meta, playerID, names, turns, stepCount: steps.length,
      state: i => (steps[i] ? read(steps[i].file) : null),
      // État au début du tour n du joueur `player` (1/2).
      turnState: (n, player) => { const t = turns.find(x => x.turn === n && x.player === player); return t ? read(t.file) : null; },
      initial: () => read('origGamestate.txt'),
      final: () => (steps.length ? read(steps[steps.length - 1].file) : null)
    };
  }

  // Vue d'UN joueur, réduite à ce que les vues affichent (léger, sérialisable).
  const slim = c => ({ id: c.id, name: c.name, pitch: c.pitch, img: c.img, guessed: c.guessed || undefined });
  function sideView(st, place) {
    const p = st.players[place];
    return {
      life: st.life[place], hand: p.hand.map(slim), arsenal: p.arsenal.map(c => Object.assign(slim(c), { faceUp: c.faceUp })),
      deckCount: p.deckCount, soulCount: p.soul.length
    };
  }

  const turnKey = (side, n) => side + '#' + n;
  /**
   * Pièce jointe pour le record parsé (GAME.replay) : pour chaque tour (camp actif
   * + numéro de manche), l'état des DEUX camps au début du tour, du point de vue de
   * `playerID`. { playerID, oppPlace, heroes:{me,opp}, stepCount,
   * byTurn:{ 'me#3' | 'opp#3': { mainSide, turn, me, opp } } }
   */
  function forRecord(bundle) {
    const d = decode(bundle);
    const me = d.playerID, opp = me === 1 ? 2 : me === 2 ? 1 : null;
    if (!opp) return null;   // ma place inconnue → on n'invente pas le camp
    const meta = d.meta || {};
    const byTurn = {};
    d.turns.forEach(t => {
      const st = d.turnState(t.turn, t.player);
      if (!st) return;
      const side = t.player === me ? 'me' : 'opp';
      byTurn[turnKey(side, t.turn)] = { mainSide: side, turn: t.turn, me: sideView(st, me), opp: sideView(st, opp) };
    });
    return {
      source: 'talishar-replay', playerID: me, oppPlace: opp, stepCount: d.stepCount,
      heroes: { me: meta['p' + me + 'HeroName'] || null, opp: meta['p' + opp + 'HeroName'] || null },
      byTurn
    };
  }

  // ---------- Résumé compact pour l'analyse (Edge Function game-read) ----------
  // Le paquet brut pèse jusqu'à ~20 Mo : on n'en garde que ce qui sert à juger les
  // décisions. Pour chaque tour : état complet des deux camps au DÉBUT du tour
  // (PV, main, arsenal face cachée comprise, équipement + compteurs, permanents,
  // soul, dessus du deck), puis une ligne par action qui change quelque chose
  // (cartes qui quittent/entrent en main, arsenal, pitch, cimetière, banni, PV,
  // équipement utilisé/détruit/compteurs). Texte et non JSON : c'est un LLM qui lit.
  const COLOR = { 1: 'R', 2: 'J', 3: 'B' };
  const lbl = c => c.name + (COLOR[c.pitch] ? ' (' + COLOR[c.pitch] + ')' : '');
  const list = cs => (cs.length ? cs.map(lbl).join(', ') : '—');
  function equipLbl(c) {
    const bits = [];
    if (c.destroyed) bits.push('détruit');
    else if (c.status === 1) bits.push('utilisé');
    if (c.defCounters) bits.push('déf ' + (c.defCounters > 0 ? '+' : '') + c.defCounters);
    if (c.powerCounters) bits.push('puiss ' + (c.powerCounters > 0 ? '+' : '') + c.powerCounters);
    if (c.counters) bits.push(c.counters + ' compteur(s)');
    return c.name + (c.slot ? ' [' + c.slot + ']' : '') + (bits.length ? ' {' + bits.join(', ') + '}' : '');
  }
  function sideLines(st, place, tag, deckTop, names) {
    const p = st.players[place];
    const ars = p.arsenal.map(c => lbl(c) + (c.faceUp ? '' : ' ↓caché'));
    const perm = [].concat(p.items, p.auras, p.allies, p.permanents);
    const out = [
      tag + ' PV ' + st.life[place] + ' · deck ' + p.deckCount + ' · cimetière ' + p.discard.length + ' · banni ' + p.banish.length + ' · soul ' + p.soul.length,
      '  main : ' + list(p.hand),
      '  arsenal : ' + (ars.length ? ars.join(', ') : '—'),
      '  équipement : ' + (p.character.length > 1 ? p.character.slice(1).map(equipLbl).join(' ; ') : '—')
    ];
    if (perm.length) out.push('  en jeu : ' + list(perm));
    if (p.soul.length) out.push('  soul : ' + list(p.soul));
    if (deckTop > 0 && p.deck.length) out.push('  dessus du deck : ' + p.deck.slice(0, deckTop).map(id => lbl(card(id, names))).join(', '));
    return out;
  }
  // Différence multiensemble d'identifiants : ce qui est dans a et pas dans b.
  function minus(a, b) {
    const n = {};
    b.forEach(c => { n[c.id] = (n[c.id] || 0) + 1; });
    return a.filter(c => (n[c.id] ? (n[c.id]--, false) : true));
  }
  function sideDiff(a, b, place) {
    const pa = a.players[place], pb = b.players[place], out = [];
    const zone = (k, nom) => {
      const lost = minus(pa[k], pb[k]), got = minus(pb[k], pa[k]);
      if (lost.length) out.push(nom + ' −' + list(lost));
      if (got.length) out.push(nom + ' +' + list(got));
    };
    zone('hand', 'main'); zone('arsenal', 'arsenal'); zone('pitch', 'pitch');
    zone('discard', 'cimetière'); zone('banish', 'banni'); zone('soul', 'soul');
    const permA = [].concat(pa.items, pa.auras, pa.allies, pa.permanents);
    const permB = [].concat(pb.items, pb.auras, pb.allies, pb.permanents);
    const pl = minus(permA, permB), pg = minus(permB, permA);
    if (pl.length) out.push('en jeu −' + list(pl));
    if (pg.length) out.push('en jeu +' + list(pg));
    pb.character.forEach((c, i) => {
      const o = pa.character[i];
      if (!o || o.id !== c.id || i === 0) return;
      if (c.destroyed && !o.destroyed) out.push(c.name + ' détruit');
      else if (c.status === 1 && o.status === 2) out.push(c.name + ' utilisé');
      if (c.defCounters !== o.defCounters) out.push(c.name + ' déf ' + o.defCounters + '→' + c.defCounters);
      if (c.counters !== o.counters) out.push(c.name + ' compteurs ' + o.counters + '→' + c.counters);
    });
    if (a.life[place] !== b.life[place]) out.push('PV ' + a.life[place] + '→' + b.life[place]);
    return out;
  }

  /**
   * Résumé texte (bloc `=== REPLAY SUMMARY ===`). opts.deckTop = cartes du dessus
   * du deck montrées par tour (défaut 5) ; opts.maxSteps = garde-fou du nombre de
   * lignes d'action (défaut 1500).
   */
  function summaryText(bundle, opts) {
    opts = opts || {};
    const deckTop = opts.deckTop == null ? 5 : opts.deckTop;
    const maxSteps = opts.maxSteps || 1500;
    const d = decode(bundle);
    const me = d.playerID, opp = me === 1 ? 2 : me === 2 ? 1 : null;
    if (!opp) return '';
    const meta = d.meta || {};
    const side = pl => (pl === me ? 'MOI' : 'ADV');
    const L = [
      '=== REPLAY SUMMARY ===',
      '# Replay officiel Talishar (info COMPLÈTE, y compris cachée). MOI = J' + me + ' (' + (meta['p' + me + 'HeroName'] || '?') + '), ADV = J' + opp + ' (' + (meta['p' + opp + 'HeroName'] || '?') + ').',
      '# Couleurs R/J/B. « ↓caché » = face cachée. Dessus du deck : 1ʳᵉ = prochaine pioche.',
      '# Pour juger une décision de MOI : n\'utiliser que MA main/arsenal et ce qui est visible. Main/arsenal/deck ADV = info cachée (a posteriori).',
      '# Lignes « k. » = état après l\'action k : seules les zones qui changent.'
    ];
    // États pas à pas groupés par tour (camp actif + n° de manche).
    let prev = null, prevKey = null, shown = 0, cut = 0;
    const turnHeader = (s, key) => {
      L.push('');
      L.push('--- Tour ' + s.turn + ' de ' + side(s.mainPlayer) + ' ---');
      const t = d.turnState(s.turn, s.mainPlayer);
      const base = t || s;
      L.push(...sideLines(base, me, 'MOI', deckTop, d.names));
      L.push(...sideLines(base, opp, 'ADV', deckTop, d.names));
      return t || s;
    };
    for (let k = 0; k < d.stepCount; k++) {
      const s = d.state(k);
      if (!s) continue;
      const key = s.mainPlayer + '#' + s.turn;
      if (key !== prevKey) { const base = turnHeader(s, key); prevKey = key; prev = base === s ? s : base; }
      if (prev && prev !== s) {
        const parts = [];
        const dm = sideDiff(prev, s, me), da = sideDiff(prev, s, opp);
        if (dm.length) parts.push('MOI ' + dm.join(' ; '));
        if (da.length) parts.push('ADV ' + da.join(' ; '));
        if (parts.length) {
          if (shown < maxSteps) { L.push('  ' + (k + 1) + '. ' + parts.join(' | ')); shown++; } else cut++;
        }
      }
      prev = s;
    }
    const fin = d.final();
    if (fin) {
      L.push('');
      L.push('--- Fin : PV MOI ' + fin.life[me] + ' · ADV ' + fin.life[opp] + (fin.winner ? ' · vainqueur ' + side(fin.winner) : '') + ' ---');
    }
    if (cut) L.push('# (' + cut + ' lignes d\'action coupées : limite ' + maxSteps + ')');
    return L.join('\n') + '\n';
  }

  const api = { FORMAT, turnKey, parseState, cardNameMap, decode, forRecord, summaryText, pitchOfId, guessName, isBundle };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ReplayBundle = api;
})(typeof self !== 'undefined' ? self : this);

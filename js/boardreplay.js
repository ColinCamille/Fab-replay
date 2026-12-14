/* ============================================================
 * BOARD REPLAY — rejeu d'une partie sur une « table » façon Talishar,
 * avec une timeline (slider) qui déroule les actions une à une.
 *
 * API : BoardReplay.mount(container, GAME) → construit la table + la
 * timeline pour le record parsé courant. buildTimeline(GAME) reconstruit
 * l'état du plateau à chaque étape (main / pitch / arsenal / cimetière /
 * PV) à partir des événements du log.
 *
 * Deux garde-fous importants :
 *  - toutes les classes sont préfixées « br- » (le site a déjà .verdict,
 *    .card, .slot… : aucune collision possible) ;
 *  - la PROPRIÉTÉ d'une carte suit e.player (pas le joueur du tour) :
 *    une carte jouée en réaction par l'adversaire lui est bien attribuée.
 * ============================================================ */
(function (root) {
  'use strict';
  const CI = root.CardImages || {};
  const TP = root.TalisharParser || {};
  const norm = s => (TP.normName ? TP.normName(s) : String(s || '').trim().toLowerCase());
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- Images (cache local ; CardImages cache déjà côté réseau) ----------
  const _img = {};
  function resolveImg(name, hero, pitch) {
    pitch = (pitch === 1 || pitch === 2 || pitch === 3) ? pitch : null;
    const k = (hero ? 'H:' : '') + norm(name) + (pitch ? '#p' + pitch : '');
    if (_img[k] !== undefined) return Promise.resolve(_img[k]);
    const fn = hero ? (CI.resolveHeroCardImage || CI.resolveCardImage) : CI.resolveCardImage;
    if (!fn) return Promise.resolve(null);
    // Le héros n'a qu'une impression → on ne lui passe jamais de pitch.
    return fn(name, hero ? undefined : pitch).then(u => (_img[k] = u || null)).catch(() => (_img[k] = null));
  }
  // ---------- Repli : CDN Talishar par identifiant EXACT ----------
  // goagain n'a pas toujours les sets les plus récents (ex. Dr. Mortimer, Inertia
  // Trap → tuile texte). Le log Talishar, lui, porte l'identifiant de chaque carte
  // (<span … ShowDetail(event,'…/<cardId>.webp')>Nom</span>, cardId coloré
  // _red/_yellow/_blue) → on construit nom → [cardIds] pour la partie et, quand
  // goagain ne renvoie rien, on prend l'image du CDN Talishar. Seulement si
  // l'identifiant est SANS ambiguïté (théâtre d'erreur : pas d'image > mauvaise).
  const TALISHAR_IMG = 'https://images.talishar.net/public/cardimages/english/';
  const COLOR_SUFFIX = { 1: '_red', 2: '_yellow', 3: '_blue' };
  const unent = s => String(s).replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
  function collectCardIds(GAME) {
    const map = {};
    const add = (name, id) => {
      if (!name || !id || !/^[a-z0-9_]+$/.test(id)) return;
      const k = norm(unent(name)); if (!k) return;
      const arr = map[k] || (map[k] = []);
      if (arr.indexOf(id) < 0) arr.push(id);
    };
    const re = /ShowDetail\(event,\s*'(?:[^']*\/)?([A-Za-z0-9_]+)\.webp'\)[^>]*>([^<]+)</g;
    (Array.isArray(GAME.rawChatLog) ? GAME.rawChatLog : []).forEach(line => {
      let m; re.lastIndex = 0;
      while ((m = re.exec(String(line)))) add(m[2], m[1]);
    });
    (GAME.turns || []).forEach(t => (t.events || []).forEach(e => {
      if (e.card && e.cardId) add(e.card, e.cardId);
      if (Array.isArray(e.cards) && Array.isArray(e.cardIds)) e.cards.forEach((c, k) => add(c, e.cardIds[k]));
    }));
    ['me', 'opp'].forEach(sd => {
      const pl = (GAME.players && GAME.players[sd]) || {};
      const eqp = pl.equipment || {};
      Object.keys(eqp).forEach(k => { const it = eqp[k]; if (it) add(it.name, it.id); });
    });
    const es = GAME.endStats && GAME.endStats.me;
    if (es) {
      if (GAME.players && GAME.players.me) add(GAME.players.me.hero, es.heroId);
      if (GAME.players && GAME.players.opp) add(GAME.players.opp.hero, es.oppHeroId);
    }
    return map;
  }
  // Identifiant à utiliser pour (nom, pitch) : avec un pitch connu, seule
  // l'impression de cette couleur (ou une carte mono-impression sans suffixe) ;
  // sans pitch, seulement si la partie n'a vu qu'UN identifiant pour ce nom.
  function pickCardId(map, name, pitch) {
    const ids = map && map[norm(name)];
    if (!ids || !ids.length) return null;
    const colored = id => /_(red|yellow|blue)$/.test(id);
    if (pitch === 1 || pitch === 2 || pitch === 3) {
      const m = ids.filter(id => id.slice(-COLOR_SUFFIX[pitch].length) === COLOR_SUFFIX[pitch]);
      if (m.length === 1) return m[0];
      const plain = ids.filter(id => !colored(id));
      return plain.length === 1 ? plain[0] : null;
    }
    return ids.length === 1 ? ids[0] : null;
  }
  let CUR_IDS = {};   // table de la partie montée (une seule Table à la fois)

  function paintArt(scope) {
    scope.querySelectorAll('.br-art[data-card]').forEach(art => {
      if (art.dataset.painted) return;
      const name = art.getAttribute('data-card');
      if (!name) return;
      art.dataset.painted = '1';
      const pv = parseInt(art.getAttribute('data-pitch'), 10);
      const apply = u => {
        // Forme du héros changée entre-temps (setHeroForm) → image périmée.
        if (art.getAttribute('data-card') !== name) return;
        art.style.backgroundImage = 'url("' + u + '")';
        art.classList.add('has-img');
        // La carte porte déjà son nom imprimé → on masque le nom en
        // surimpression (marqueur sur la tuile parente ; cf. CSS .br-imgok).
        const tile = art.closest('.br-gcard,.br-zcard,.br-pcard,.br-tok');
        if (tile) tile.classList.add('br-imgok');
      };
      // Candidats testés dans l'ordre (chacun doit CHARGER avant d'être posé,
      // sinon tuile noire au nom masqué) : image exacte par identifiant (replay
      // officiel) → goagain par nom/couleur → CDN Talishar par l'identifiant du
      // log. Rien ne charge → la tuile garde son nom.
      const direct = art.getAttribute('data-img');
      const id = pickCardId(CUR_IDS, name, pv);
      const cands = [direct, () => resolveImg(name, art.hasAttribute('data-hero'), pv), id ? TALISHAR_IMG + id + '.webp' : null];
      const pick = CI.firstLoadingImage ? CI.firstLoadingImage(cands) : Promise.resolve(null);
      pick.then(u => { if (u) apply(u); }).catch(() => {});
    });
  }

  // ============================================================
  // RECONSTRUCTION — GAME parsé → liste d'étapes { turn, actor, stage, state }
  // ============================================================
  function equipSet(pl) { const s = {}; const e = (pl && pl.equipment) || {}; Object.keys(e).forEach(k => { if (e[k] && e[k].name) s[norm(e[k].name)] = 1; }); return s; }
  // Noms normalisés des ARMES uniquement (slots weaponL/weaponR) — pour les
  // exclure du grisé « utilisé » (une arme qui attaque n'est pas « épuisée »).
  function weaponSet(pl) { const s = {}; const e = (pl && pl.equipment) || {}; ['weaponL', 'weaponR'].forEach(k => { if (e[k] && e[k].name) s[norm(e[k].name)] = 1; }); return s; }
  // Clé d'IDENTITÉ d'une pièce d'équipement : le nom BRUT (avant retrait du
  // suffixe « R » dual-wield par le parseur) si connu, sinon le nom affiché.
  // Sert à distinguer deux copies d'une même arme (ex. deux « Hunter's Klaive »
  // en weaponL/weaponR) — le cimetière nomme la copie détruite avec son « R »,
  // ce que le nom affiché (stripé) ne porte plus. Pièce à nom unique : identique
  // à norm(name) → comportement inchangé.
  function rawKey(it) { return it ? norm(it.rawName || it.name) : null; }
  // Set des clés d'identité (rawKey) de tout l'équipement d'un joueur — miroir
  // de equipSet() mais indexé pour matcher le cimetière/banni (qui peut nommer
  // une pièce avec son suffixe dual-wield).
  function equipRawSet(pl) { const s = {}; const e = (pl && pl.equipment) || {}; Object.keys(e).forEach(k => { const k2 = rawKey(e[k]); if (k2) s[k2] = 1; }); return s; }

  function buildTimeline(GAME) {
    const MY = GAME.myName, OPP = GAME.oppName;
    const HERO = { me: (GAME.players.me && GAME.players.me.hero) || MY, opp: (GAME.players.opp && GAME.players.opp.hero) || OPP };
    // Forme COURANTE du héros (certains — Arakni — se transforment en cours de
    // partie). Mise à jour tour par tour depuis t.heroForm ; chaque étape en
    // garde une copie pour que le plateau affiche la bonne forme.
    const curForm = { me: HERO.me, opp: HERO.opp };
    // Dernière cause de perte de PV par camp (attaque, sort, effet, Blood Debt…) :
    // c'est elle le « coup fatal » de la bannière de fin, pas la dernière carte
    // jouée (souvent sans rapport : un blocage, un sort sans dégâts…).
    const lastHurt = { me: null, opp: null };
    const MIRROR = norm(HERO.me).replace(/[^a-z0-9]/g, '') === norm(HERO.opp).replace(/[^a-z0-9]/g, '');
    const LBL = MIRROR ? { me: HERO.me + ' (toi)', opp: HERO.opp + ' (adv.)' } : HERO;
    // Même héros ? Comparaison qui ignore virgule/apostrophe/casse/espaces :
    // « Arakni, Marionette » (méta) == « Arakni Marionette » (forme captée) →
    // pas de FAUSSE transformation au 1er tour. (norm() seul ne retire pas la virgule.)
    const sameHero = (a, b) => norm(a).replace(/[^a-z0-9]/g, '') === norm(b).replace(/[^a-z0-9]/g, '');
    const EQ = { me: equipSet(GAME.players.me), opp: equipSet(GAME.players.opp) };
    const WPN = { me: weaponSet(GAME.players.me), opp: weaponSet(GAME.players.opp) };
    // Clés d'identité (nom brut, avec suffixe dual-wield) : pour distinguer au
    // cimetière laquelle des deux copies d'une même arme a été détruite.
    const EQRAW = { me: equipRawSet(GAME.players.me), opp: equipRawSet(GAME.players.opp) };
    const sideOf = p => (p === MY ? 'me' : 'opp');
    // ------------------------------------------------------------------
    // ARMES CRÉÉES EN JEU (ex. Graphene Chelicera, pouvoir Arakni, Orb-Weaver) :
    // absentes de l'équipement de départ (META), elles n'apparaissent nulle part
    // sur un plateau construit une fois pour toutes depuis ce seul instantané.
    // Détection heuristique, la COMBAT CHAIN faisant autorité sur l'attaquant
    // (cf. CLAUDE.md §7) : une carte ACTIVÉE par un camp, absente de son
    // équipement connu ET de toutes ses formes de héros (Arakni…), qui apparaît
    // comme ATTAQUANT dans la chaîne de combat de CE tour ET n'est JAMAIS vue au
    // cimetière (sinon ce serait une carte-action jouée puis défaussée, pas une
    // arme qui reste en jeu) → traitée comme une arme créée. Une fois détectée,
    // fusionnée dans EQ/WPN/EQRAW : la destruction (cimetière/banni, ligne
    // « was destroyed ») et le non-grisage « arme active » la couvrent ensuite
    // automatiquement, comme n'importe quelle arme d'équipement.
    // ------------------------------------------------------------------
    const FORMS = { me: {}, opp: {} };
    const formKey = s => norm(s).replace(/[^a-z0-9]/g, '');
    const addForm = (sd, nm) => { if (nm) FORMS[sd][formKey(nm)] = 1; };
    addForm('me', HERO.me); addForm('opp', HERO.opp);
    (GAME.turns || []).forEach(t => { if (t.heroForm) { addForm('me', t.heroForm.me); addForm('opp', t.heroForm.opp); } });
    const everGrave = { me: {}, opp: {} };
    (GAME.turns || []).forEach(t => {
      if (!t.grave) return;
      (t.grave.me || []).forEach(c => { everGrave.me[norm(c)] = 1; });
      (t.grave.opp || []).forEach(c => { everGrave.opp[norm(c)] = 1; });
    });
    const createdWeapons = { me: [], opp: [] };
    const createdKeys = { me: {}, opp: {} };
    (GAME.turns || []).forEach(t => {
      const chainCards = {};
      (t.chain || []).forEach(c => { if (c && c.card) chainCards[norm(c.card)] = 1; });
      (t.events || []).forEach(e => {
        if (e.type !== 'activated' || !e.player) return;
        const sd = sideOf(e.player), k = norm(e.card);
        if (createdKeys[sd][k] || EQ[sd][k] || FORMS[sd][formKey(e.card)] || everGrave[sd][k] || !chainCards[k]) return;
        createdKeys[sd][k] = 1;
        createdWeapons[sd].push({ name: e.card, key: k });
      });
    });
    ['me', 'opp'].forEach(sd => {
      createdWeapons[sd].forEach(cw => { EQ[sd][cw.key] = 1; WPN[sd][cw.key] = 1; EQRAW[sd][cw.key] = 1; });
    });
    const isEquip = (side, card) => !!EQ[side][norm(card)];
    const ls = GAME.lifeSeries || { me: [], opp: [] };

    // Impression (1/2/3|null) parallèle à cards, alignée sur la longueur des noms.
    const padPitches = (cards, pitches) => { const p = (pitches || []).slice(0, cards.length); while (p.length < cards.length) p.push(null); return p; };
    const st = {
      meHandCards: [], meHandPitches: [], meHandCount: 0, meFaceUp: false, oppHandCount: 4,
      // Main / arsenal ADVERSES réels (replay officiel Talishar, GAME.replay) :
      // [{ nm, cp, img }] ; null = inconnus (compteur seul, comme avant).
      oppHandCards: null, oppArsenalCards: null,
      mePitch: [], oppPitch: [], meArsenal: [], oppArsenalCount: 0,
      meGrave: [], oppGrave: [], meBanish: [], oppBanish: [], meTokens: [], oppTokens: [],
      meSoul: [], oppSoul: [], meSoulCount: 0, oppSoulCount: 0,
      meEquipGone: [], oppEquipGone: [], meEquipUsed: [], oppEquipUsed: [], meBorn: [], oppBorn: [],
      meEquipCounters: {}, oppEquipCounters: {}, life: { me: 0, opp: 0 },
      // Taille du deck au DÉBUT du tour (LIFE SNAPSHOTS du grabber) ; null = inconnue.
      deck: { me: null, opp: null }
    };
    const steps = [];
    // Position de log de l'étape courante (index de ligne de l'événement en cours) :
    // sert à corréler chaque étape à la HAND TIMELINE (main fidèle par position).
    let curIdx = 0;
    let curTi = 0;   // index du tour (GAME.turns) de l'étape poussée → synchro avec le Déroulé
    // Suffixe « R » de la 2e copie d'une arme double (« Orbitoclast R ») : il
    // sert d'IDENTITÉ en interne (cimetière ↔ emplacement, cf. rawKey) mais ne
    // doit JAMAIS s'afficher (ce n'est pas un nom de carte, aucune image). On le
    // retire des copies d'état et des étapes poussées.
    const dn = x => (typeof x === 'string') ? x.replace(/\s+R$/, '')
      : (x && typeof x === 'object' && typeof x.nm === 'string') ? Object.assign({}, x, { nm: x.nm.replace(/\s+R$/, '') }) : x;
    const dl = a => a.map(dn);
    const dnStage = sg => {
      if (!sg) return sg;
      const o = Object.assign({}, sg);
      if (o.card) o.card = dn(o.card);
      if (o.atk) o.atk = dn(o.atk);
      ['pumps', 'blocks', 'reactions'].forEach(k => { if (Array.isArray(o[k])) o[k] = dl(o[k]); });
      if (typeof o.text === 'string') o.text = o.text.replace(/ R(?=$|[,.)·])/g, '');
      return o;
    };
    const snap = () => ({
      meHandCards: st.meHandCards.slice(), meHandPitches: st.meHandPitches.slice(), meHandCount: st.meHandCount, meFaceUp: st.meFaceUp, oppHandCount: st.oppHandCount,
      oppHandCards: st.oppHandCards ? st.oppHandCards.slice() : null, oppArsenalCards: st.oppArsenalCards ? st.oppArsenalCards.slice() : null,
      mePitch: st.mePitch.slice(), oppPitch: st.oppPitch.slice(), meArsenal: st.meArsenal.slice(), oppArsenalCount: st.oppArsenalCount,
      meGrave: dl(st.meGrave), oppGrave: dl(st.oppGrave), meBanish: dl(st.meBanish), oppBanish: dl(st.oppBanish),
      meTokens: dl(st.meTokens), oppTokens: dl(st.oppTokens),
      meSoul: dl(st.meSoul), oppSoul: dl(st.oppSoul), meSoulCount: st.meSoulCount, oppSoulCount: st.oppSoulCount,
      meEquipGone: st.meEquipGone.slice(), oppEquipGone: st.oppEquipGone.slice(),
      meEquipUsed: st.meEquipUsed.slice(), oppEquipUsed: st.oppEquipUsed.slice(),
      meBorn: st.meBorn.slice(), oppBorn: st.oppBorn.slice(),
      meEquipCounters: Object.assign({}, st.meEquipCounters), oppEquipCounters: Object.assign({}, st.oppEquipCounters),
      life: { me: st.life.me, opp: st.life.opp },
      deck: { me: st.deck.me, opp: st.deck.opp }
    });
    const push = (turn, actor, stage, hit) => steps.push({ turn, actor, ti: curTi, stage: dnStage(stage), hit: hit || null, _idx: curIdx, form: { me: curForm.me, opp: curForm.opp }, state: snap() });
    const rm = (a, n) => { const k = a.findIndex(x => norm(x) === norm(n)); if (k >= 0) { a.splice(k, 1); return true; } return false; };
    // Retrait main : splice le nom ET son impression au MÊME index (alignement).
    const rmHand = n => { const k = st.meHandCards.findIndex(x => norm(x) === norm(n)); if (k >= 0) { st.meHandCards.splice(k, 1); st.meHandPitches.splice(k, 1); return true; } return false; };
    // Clé souple (sans ponctuation) : un nom DEVINÉ depuis l'identifiant du replay
    // (« Hunters Klaive ») retrouve le nom du journal (« Hunter's Klaive »).
    const loose = s => norm(s).replace(/[^a-z0-9]/g, '');
    const rmLoose = (a, n) => { const k = a.findIndex(x => loose(x.nm) === loose(n)); if (k >= 0) { a.splice(k, 1); return true; } return false; };
    const removeCard = (side, card, fromArsenal) => {
      if (side === 'me') { if (st.meFaceUp) { if (!rmHand(card)) rm(st.meArsenal, card); } else st.meHandCount = Math.max(0, st.meHandCount - 1); }
      else if (st.oppHandCards) {
        // Main adverse CONNUE (replay) : on retire la carte nommée de l'arsenal ou
        // de la main. Introuvable (carte piochée en cours de tour…) → rien retiré.
        if (!(fromArsenal && st.oppArsenalCards && rmLoose(st.oppArsenalCards, card))) rmLoose(st.oppHandCards, card);
        st.oppHandCount = st.oppHandCards.length;
        if (st.oppArsenalCards) st.oppArsenalCount = st.oppArsenalCards.length;
      }
      else st.oppHandCount = Math.max(0, st.oppHandCount - 1);
    };
    // Pitch : on garde le NOM ET l'impression (cp = 1 rouge / 2 jaune / 3 bleu,
    // détectée par occurrence par le parseur, cf. evt.pitch). Sans cp, l'image de
    // la carte pitchée retombait sur l'impression par défaut (rouge) — ex. Meteoric
    // Impact BLEU pitché pour Save the Thought affiché en rouge.
    const addPitch = (side, c, cp) => (side === 'me' ? st.mePitch : st.oppPitch).push({ nm: c, cp: (cp === 1 || cp === 2 || cp === 3) ? cp : null });
    const toGrave = (side, c) => (side === 'me' ? st.meGrave : st.oppGrave).push(c);

    // Reconstruction de MA main pour les tours SANS instantané (t.hand null — arrive
    // quand le grabber est démarré/rechargé EN COURS de partie : les instantanés DOM
    // par tour ne couvrent alors que les derniers tours). La HAND TIMELINE, elle, garde
    // tout l'historique de la main, MAIS ses positions peuvent être inexploitables
    // (agglutinées sur une même valeur quand le grabber « adopte » d'un coup le chatLog
    // déjà présent) → impossible de corréler par position (la surcharge par pos, plus
    // bas, saute ces étapes). On retrouve donc la main de DÉBUT de tour par CONTENU : la
    // 1re entrée timeline (curseur qui avance de tour en tour) qui CONTIENT toutes les
    // cartes que je joue/pitche DEPUIS LA MAIN ce tour-ci. À défaut : ces seules cartes
    // (main partielle mais honnête — jamais « main vide »). Les cartes jouées depuis
    // l'arsenal sont retirées (le log fait autorité : elles vivent en zone arsenal).
    const HTsrc = Array.isArray(GAME.handTimeline) ? GAME.handTimeline : [];
    let htCursor = 0;
    const reconstructMyHand = t => {
      const need = {}, arsK = {};
      (t.events || []).forEach(e => {
        if (e.player !== MY || !e.card) return;
        if (e.type === 'played' && e.fromArsenal) { const k = norm(e.card); arsK[k] = (arsK[k] || 0) + 1; return; }
        // Provenance connue (Talishar ≥ 11/12/2026) : une carte jouée du cimetière,
        // du bannissement ou du deck n'était pas en main.
        if (e.from && e.from !== 'hand') return;
        if (e.type === 'played' || e.type === 'pitched') { const k = norm(e.card); (need[k] = need[k] || { nm: e.card, n: 0 }).n++; }
      });
      // Retire les cartes d'arsenal (évite qu'une carte apparaisse en main ET en arsenal).
      const stripArs = (cards, pitches) => {
        const oc = [], op = [], seen = {};
        (cards || []).forEach((c, i) => {
          const k = norm(c);
          if ((arsK[k] || 0) > (seen[k] || 0)) { seen[k] = (seen[k] || 0) + 1; return; }
          oc.push(c); op.push(pitches && pitches[i] != null ? pitches[i] : null);
        });
        return { cards: oc, pitches: op };
      };
      const needKeys = Object.keys(need);
      if (needKeys.length) {
        for (let h = htCursor; h < HTsrc.length; h++) {
          const cards = HTsrc[h].cards || [];
          if (!cards.length) continue;
          const cnt = {};
          cards.forEach(c => { const k = norm(c); cnt[k] = (cnt[k] || 0) + 1; });
          if (needKeys.every(k => (cnt[k] || 0) >= need[k].n)) { htCursor = h + 1; return stripArs(cards, HTsrc[h].pitches); }
        }
      }
      const flat = [];
      needKeys.forEach(k => { for (let m = 0; m < need[k].n; m++) flat.push(need[k].nm); });
      return { cards: flat, pitches: [] };
    };

    let prevTurn = null;   // { label, side, ti } du tour précédent (transformations de fin de tour)
    (GAME.turns || []).forEach((t, idx) => {
      curTi = idx;
      const attacker = t.player;
      // Position de log du début de tour (1er événement) : les bannières/transfos de
      // début de tour montrent la main d'avant les actions du tour.
      curIdx = (t.events && t.events[0] && t.events[0]._idx != null) ? t.events[0]._idx : curIdx;
      if (ls.me[idx] != null) st.life.me = ls.me[idx];
      if (ls.opp[idx] != null) st.life.opp = ls.opp[idx];
      st.mePitch = []; st.oppPitch = [];   // le pitch part au deck en fin de tour
      st.meEquipUsed = []; st.oppEquipUsed = [];   // « équipement utilisé » se réarme à chaque tour
      // Compteurs d'équipement (Tunic 1/2/3, -1 counters…) : instantané par tour
      // capté par le grabber. Absent (t.equipCounters null : vieux log / aucun
      // compteur ce tour) → vidé (pas de badge). { slot: entier signé }.
      if (t.equipCounters) {
        st.meEquipCounters = Object.assign({}, t.equipCounters.me || {});
        st.oppEquipCounters = Object.assign({}, t.equipCounters.opp || {});
      } else { st.meEquipCounters = {}; st.oppEquipCounters = {}; }

      // t.hand / t.arsenal sont TOUJOURS les instantanés du joueur (moi), quel
      // que soit le tour. Mon arsenal est donc toujours à jour — y compris une
      // carte mise en arsenal en fin de mon tour, visible dès le tour suivant.
      st.meArsenal = (t.arsenal || []).slice();
      // Arsenal SANS instantané (t.arsenal null — grabber démarré en cours de partie) :
      // on infère son contenu depuis les cartes que JE joue « depuis l'arsenal » ce
      // tour-ci — une carte jouée from arsenal y était forcément au début du tour (le
      // log fait autorité, cf. §7). Rend visible la carte arsenalée (ex. Comet Storm)
      // au lieu d'un arsenal vide. Jamais inventé : seulement ce que le log prouve.
      if (t.arsenal == null) {
        (t.events || []).forEach(e => {
          if (e.type === 'played' && e.fromArsenal && e.player === MY && e.card
            && !st.meArsenal.some(c => norm(c) === norm(e.card))) st.meArsenal.push(e.card);
        });
      }
      // Tokens/permanents en jeu : UNIQUEMENT les données réelles du terrain
      // captées par le grabber. On n'invente plus de tokens « par héros » : ça
      // affichait des auras (Embodiments de Briar…) dès le tour 0 alors qu'elles
      // ne sont créées qu'en jouant → trompeur. Sans capture : aucun token.
      if (t.field) { st.meTokens = (t.field.me || []).slice(); st.oppTokens = (t.field.opp || []).slice(); }
      else { st.meTokens = []; st.oppTokens = []; }
      { const dk = v => (typeof v === 'number' && v >= 0) ? v : null; st.deck = { me: dk(t.life && t.life.myDeck), opp: dk(t.life && t.life.oppDeck) }; }
      // Jetons Runechant fiables : la capture FIELD est prise par tour et affiche
      // souvent le Runechant avec un tour de retard. Preuve directe qu'un Runechant
      // agit CE tour-ci : un « … is dealing N arcane damage from Runechant ». On
      // garantit alors au moins un jeton Runechant côté lanceur, dès le début du
      // tour, sans jamais retirer ce que le snapshot montre déjà (plancher prouvé).
      (t.events || []).forEach(e => {
        if (e.type !== 'arcaneDamage' || !e.actual || !/^runechant$/i.test(String(e.source || '').trim())) return;
        const sd = e.dealer ? sideOf(e.dealer) : 'opp';
        const arr = sd === 'me' ? st.meTokens : st.oppTokens;
        if (!arr.some(c => /^runechant$/i.test(String(c || '').trim()))) arr.push('Runechant');
      });
      // Cimetière/banni réels (2 camps) si captés : on cale l'état exact en début
      // de tour ; le cimetière continue de grandir via le log pendant le tour.
      // Sinon (vieux logs), on garde la reconstruction cumulée depuis le récit.
      if (t.grave) { st.meGrave = (t.grave.me || []).slice(); st.oppGrave = (t.grave.opp || []).slice(); }
      if (t.banish) { st.meBanish = (t.banish.me || []).slice(); st.oppBanish = (t.banish.opp || []).slice(); }
      // Zone « soul » (Boltyn…) : instantané par tour capté par le grabber. Le
      // NOMBRE fait autorité (zone publique) ; les NOMS ne sont là que si Talishar
      // les a révélés (sinon dos de carte + compteur). Absent → zone conservée en
      // l'état (cumulatif) pour ne pas « clignoter » à un tour sans capture.
      if (t.soul) {
        st.meSoulCount = (t.soul.me && t.soul.me.count) || 0; st.meSoul = (t.soul.me && t.soul.me.cards || []).slice();
        st.oppSoulCount = (t.soul.opp && t.soul.opp.count) || 0; st.oppSoul = (t.soul.opp && t.soul.opp.cards || []).slice();
      }

      // Détection AUTOMATIQUE des équipements détruits (sans liste de cartes) :
      // un équipement détruit part au cimetière (ou banni). Dès qu'une pièce
      // connue y apparaît, on la retire du plateau — de façon cumulative, donc
      // définitive. Couvre tout ce qui « casse » (Crown en bloquant, Nullrune,
      // armures…). Complète l'événement « was destroyed » (utile aux vieux logs
      // sans cimetière capté). NB : détecté en DÉBUT de tour → une pièce cassée
      // ce tour-ci reste visible pendant le tour, puis disparaît au suivant.
      // On matche par rawKey (nom brut, avec suffixe dual-wield le cas échéant) :
      // le cimetière nomme la copie détruite d'une arme dual-wield avec son « R »
      // (ex. « Hunter's Klaive R »), ce qui identifie SPÉCIFIQUEMENT cette copie —
      // sans quoi les deux copies (même nom affiché) seraient masquées ensemble.
      [['me', st.meGrave, st.meBanish, st.meEquipGone], ['opp', st.oppGrave, st.oppBanish, st.oppEquipGone]].forEach(([sd, grave, banish, gone]) => {
        (grave || []).concat(banish || []).forEach(c => { const k = norm(c); if (EQRAW[sd][k] && gone.indexOf(k) < 0) gone.push(k); });
      });

      // Joueur actif. Le tour d'ouverture (1er joueur) n'a souvent pas d'en-tête
      // → player=null : on déduit l'acteur (celui qui joue le plus ce tour-là).
      const opening = !attacker;
      let actor = attacker;
      if (opening) {
        // 1er joueur = le 1er à jouer (l'adversaire ne fait que réagir ensuite) ;
        // la majorité serait trompeuse s'il bloque beaucoup pendant l'ouverture.
        const first = (t.events || []).find(e => (e.type === 'played' || e.type === 'activated') && e.player);
        actor = first ? first.player : null;
      }
      const atkSide = actor === MY ? 'me' : 'opp';
      // Replay officiel : état EXACT des deux camps au début de ce tour. Clé =
      // camp actif + numéro de MANCHE (marqueur [[TURN_START:N:P]] : les deux
      // joueurs ont un tour N). Sans acteur connu → rien (jamais une fausse main).
      const RT = (GAME.replay && GAME.replay.byTurn && actor) ? GAME.replay.byTurn[atkSide + '#' + t.turnNumber] : null;
      const rtOk = !!(RT && RT.mainSide === atkSide && RT.opp);
      const rCard = c => ({ nm: c.name, cp: c.pitch || null, img: c.img || null });
      if (rtOk) {
        st.oppHandCards = (RT.opp.hand || []).map(rCard); st.oppHandCount = st.oppHandCards.length;
        st.oppArsenalCards = (RT.opp.arsenal || []).map(rCard); st.oppArsenalCount = st.oppArsenalCards.length;
      } else { st.oppHandCards = null; st.oppArsenalCards = null; }
      // Miroir (même héros) : les libellés « <héros> — Tour N » des deux camps
      // seraient IDENTIQUES → la barre de lecture fusionnait leurs tours. On
      // distingue par camp (LBL), sans toucher au nom du héros (images).
      const label = String(t.label || '').replace(MY, LBL.me).replace(OPP, LBL.opp);

      // Transformation de héros (Arakni) : si la forme relevée en début de ce tour
      // diffère de la forme courante, on la met à jour ET on annonce le changement
      // par une étape dédiée (visible dans la timeline + le plateau qui suit).
      // On met à jour la FORME courante tôt (pour que tout ce tour affiche la bonne
      // forme), mais on DIFFÈRE l'étape « Transformation » : poussée maintenant, elle
      // porterait la main de FIN du tour précédent (la main de CE tour n'est posée
      // qu'à la bannière, plus bas) et serait ensuite écrasée par un instantané
      // intermédiaire de la HAND TIMELINE → « flicker » du compte de main. On la
      // pousse APRÈS la bannière, avec la main de début de tour, comme la bannière.
      const startTransforms = [];
      if (t.heroForm) {
        ['me', 'opp'].forEach(sd => {
          const nf = t.heroForm[sd];
          if (nf && !sameHero(nf, curForm[sd])) {
            const prev = curForm[sd];
            curForm[sd] = nf;
            // Étape SEULEMENT si une forme antérieure était déjà connue (vraie
            // transformation). Sinon (forme initiale pas encore résolue au 1er
            // instantané) on l'établit en silence — pas de « null → X » parasite.
            // Forme changée chez le joueur qui N'EST PAS actif : elle a changé
            // pendant SON tour précédent (Viserai usurpe, Arakni redevient Web of
            // Deceit en fin de tour, Levia → Blasmophet…), pas au début de ce tour
            // adverse → étape rangée en FIN du tour précédent (avant la bannière).
            if (prev && sd !== atkSide && prevTurn && prevTurn.side === sd) { curTi = prevTurn.ti; push(prevTurn.label, sd, { type: 'transform', side: sd, big: '🕷 Transformation', sub: prev + ' → ' + nf }); curTi = idx; }
            else if (prev) startTransforms.push({ sd, prev, nf });
          }
        });
      }

      // Arsenal ADVERSE (dos de carte face cachée — nom inconnu par règle FaB) :
      //  · compte capté par le grabber (playerTwo.Arsenal) si disponible → fiable ;
      //  · sinon (vieux logs) inféré : si l'adversaire joue « depuis l'arsenal » ce
      //    tour, il en avait forcément une → on l'affiche jusqu'à ce qu'il la joue.
      if (rtOk) {
        // Replay : arsenal adverse exact (déjà posé ci-dessus) → prioritaire.
      } else if (t.oppArsenalCount != null) {
        st.oppArsenalCount = t.oppArsenalCount;
      } else {
        const oppFromArsenal = (t.events || []).some(e => e.type === 'played' && e.fromArsenal && e.player && e.player !== MY);
        st.oppArsenalCount = oppFromArsenal ? 1 : 0;
      }

      // Tour RECONSTRUIT (journal tronqué par Talishar) : aucun texte d'action à
      // rejouer. On pose une bannière explicite + l'état (main/vie/arsenal issus des
      // instantanés, déjà calés ci-dessus) puis on passe au tour suivant. Le tour
      // dont seule la FIN a été captée (truncatedTail) garde ses événements et suit
      // le flux normal ci-dessous.
      if (t.reconstructed && !(t.events && t.events.length)) {
        if (actor === MY) { st.meFaceUp = true; st.meHandCards = (t.hand || []).slice(); st.meHandPitches = padPitches(st.meHandCards, t.handPitches); if (!rtOk) st.oppHandCount = 4; }
        else if (t.hand && t.hand.length) { st.meFaceUp = true; st.meHandCards = t.hand.slice(); st.meHandPitches = padPitches(st.meHandCards, t.handPitches); }
        else { st.meFaceUp = false; st.meHandCount = 4; }
        const es = t.endStatsTurn;
        const sub = (es && (es.dealt || es.taken))
          ? ('reconstruit · ⚔ ' + (es.dealt || 0) + ' · 🩸 ' + (es.taken || 0) + ' · Toi ' + st.life.me + ' · Adv ' + st.life.opp + ' PV')
          : ('reconstruit — texte indisponible · Toi ' + st.life.me + ' · Adv ' + st.life.opp + ' PV');
        push(label, atkSide, { type: 'banner', side: atkSide, big: actor === MY ? 'Ton tour (reconstruit)' : 'Tour adverse (reconstruit)', sub });
        return;
      }

      if (opening) {
        // Bannière de début PUIS on rejoue les actions du 1er tour (comme le
        // Déroulé) au lieu de sauter le tour. Main de départ affichée.
        // Reconstitution : le snapshot d'ouverture peut avoir été pris un peu
        // TARD (après tes 1ers plays) → des cartes jouées ce tour-là manquaient
        // (ex. Scar for a Scar joué après Nimblism). On rajoute les cartes venues
        // de TA main ce tour-ci (plays hors-arsenal + pitches) si elles manquent,
        // pour que la main de départ soit complète et visible AVANT d'être jouée.
        let hand0 = (t.hand || []).slice();
        // Rattrapage RÉSERVÉ aux vieux logs SANS HAND TIMELINE : la timeline (grabber
        // v1.15.3+) donne déjà la main fidèle par position → inutile, et surtout
        // DANGEREUX ici, car il ré-ajoute des cartes PITCHÉES qui n'étaient PAS dans
        // la main de départ mais y sont entrées ensuite (ex. Consign To Cosmos via le
        // pouvoir d'Oscilio) → main d'ouverture gonflée (5 au lieu de 4).
        if (actor === MY && !(Array.isArray(GAME.handTimeline) && GAME.handTimeline.length)) {
          const cnt = {};
          (t.events || []).forEach(ev => {
            if (sideOf(ev.player) !== 'me') return;
            if (ev.from && ev.from !== 'hand') return;   // jouée hors de la main (provenance connue)
            if ((ev.type === 'played' && !ev.fromArsenal) || ev.type === 'pitched') { const k = norm(ev.card); (cnt[k] = cnt[k] || { nm: ev.card, n: 0 }).n++; }
          });
          Object.keys(cnt).forEach(k => { const have = hand0.filter(c => norm(c) === k).length; for (let m = have; m < cnt[k].n; m++) hand0.push(cnt[k].nm); });
        }
        st.meFaceUp = !!hand0.length;
        if (st.meFaceUp) { st.meHandCards = hand0; st.meHandPitches = padPitches(hand0, t.handPitches); }
        if (actor === MY && !rtOk) st.oppHandCount = 4;
        push(t.label || 'Ouverture', atkSide, { type: 'banner', side: 'me', big: 'Début de la partie', sub: HERO.me + ' vs ' + HERO.opp });
        if (!actor || !(t.events || []).some(e => e.type === 'played' || e.type === 'activated')) return;   // ouverture sans action → juste la bannière
      } else {
        // Règle FaB : on repioche à la FIN de son tour, pas au début. La main
        // adverse est donc remise à 4 au début de MON tour (l'adversaire a
        // repioché en fin du sien) — mais PAS au début du tour adverse : il
        // garde ce qu'il lui reste après ses blocs, et ne repioche qu'à la fin.
        // L'arsenal adverse n'est pas connu de façon fiable → on ne l'invente pas.
        if (actor === MY) {
          st.meFaceUp = true;
          if (t.hand) { st.meHandCards = t.hand.slice(); st.meHandPitches = padPitches(st.meHandCards, t.handPitches); }
          else { const r = reconstructMyHand(t); st.meHandCards = r.cards; st.meHandPitches = padPitches(r.cards, r.pitches); }
          if (!rtOk) st.oppHandCount = 4;
        }
        else {
          // Tour adverse : MA main m'est connue (instantané capté au début de
          // son tour) → je l'affiche face visible plutôt que des dos de cartes.
          // Repli sur un compteur (dos) seulement si l'instantané manque.
          if (t.hand && t.hand.length) { st.meFaceUp = true; st.meHandCards = t.hand.slice(); st.meHandPitches = padPitches(st.meHandCards, t.handPitches); }
          else { st.meFaceUp = false; st.meHandCount = 4; }
        }
        // Sous-titre COMPACT (PV seuls) : le nom du héros est déjà dans les
        // encarts de PV latéraux et la pastille de tour ; le répéter 3× ici
        // (surtout en miroir « Aurora, Legacy of Tempest ») faisait une ligne
        // énorme qui gonflait la largeur mesurée du plateau et poussait tout
        // vers la droite sur mobile.
        // Tour SANS aucun jeu (que des passes) : on le signale explicitement pour
        // lever l'ambiguïté « bug d'affichage » vs « le joueur a réellement passé ».
        const noAction = !(t.events || []).some(e => e.type === 'played' || e.type === 'activated');
        push(label, atkSide, { type: 'banner', side: atkSide, big: actor === MY ? 'Ton tour' : 'Tour adverse',
          sub: 'Toi ' + st.life.me + ' · Adv ' + st.life.opp + ' PV' + (noAction ? ' · passe (aucune action)' : '')
            + (t.truncatedTail ? ' · fin de tour seulement (journal tronqué)' : '') });
      }

      // Transformations de DÉBUT de tour (différées ci-dessus) : poussées APRÈS la
      // bannière → elles portent la main de début de tour (snap() à jour). Marquées
      // startOfTurn:true pour que la surcharge par HAND TIMELINE les laisse tranquilles
      // (comme les bannières) au lieu d'y coller une main intermédiaire.
      prevTurn = { label: label, side: atkSide, ti: idx };
      startTransforms.forEach(({ sd, prev, nf }) => {
        push(t.label || label, sd, { type: 'transform', side: sd, startOfTurn: true, big: '🕷 Transformation', sub: prev + ' → ' + nf });
      });

      // D — Réordonner les activations d'ARME-buff (ex. Volzar, Meteor Storm) juste
      // AVANT le sort qu'elles renforcent. Le log les logue APRÈS le sort (juste avant
      // sa RÉSOLUTION), parfois séparées de lui par un autre jeu (ex. game 1930124 T8 :
      // Meteoric joué, puis Sigil, puis Volzar activé, puis Meteoric résout) → la
      // timeline les affichait « derrière » le sort. On identifie le sort buffé par la
      // 1re ligne d'arcane qui SUIT l'activation (sa source = le sort) et on déplace
      // l'activation (avec son pitch de paiement) juste avant le `played` de ce sort,
      // pour un ordre de lecture correct : « active l'arme → le sort inflige plus ».
      const evs = (function reorderWeaponBuffs(src) {
        const arr = src.slice();
        // Comparaison tolérante (le log écrit « Volzar, Meteor Storm » avec virgule,
        // l'équipement « Volzar Meteor Storm » sans — norm() ne retire pas la virgule).
        const loose = s => norm(s).replace(/[^a-z0-9]/g, '');
        const isWpn = (side, card) => { const w = WPN[side] || {}; const lc = loose(card); return Object.keys(w).some(k => loose(k) === lc); };
        for (let i = 0; i < arr.length; i++) {
          const a = arr[i];
          if (a.type !== 'activated' || !a.player || !isWpn(sideOf(a.player), a.card)) continue;
          // Sort buffé = source de la 1re ligne d'arcane qui suit cette activation.
          let srcCard = null;
          for (let j = i + 1; j < arr.length; j++) { const f = arr[j]; if (f.type === 'arcaneDamage' && f.source) { srcCard = norm(f.source); break; } if (f.type === 'combatResult') break; }
          if (!srcCard || loose(srcCard) === loose(a.card)) continue;   // pas de sort buffé identifiable (ou l'arme elle-même)
          // `played` de ce sort, par le MÊME joueur, situé AVANT l'activation.
          let target = -1;
          for (let j = i - 1; j >= 0; j--) { const f = arr[j]; if (f.type === 'played' && f.player === a.player && norm(f.card) === srcCard) { target = j; break; } }
          if (target < 0) continue;
          // Bloc à déplacer : l'activation + ses pitches de paiement immédiats.
          let end = i + 1;
          while (end < arr.length && arr[end].type === 'pitched' && arr[end].player === a.player) end++;
          // On CLONE (superficiel) les événements déplacés pour leur donner le `_idx`
          // du sort ciblé — SANS muter le record parseur (partagé avec la vue Déroulé).
          // Sans ça, l'activation garderait son `_idx` d'origine (postérieur au sort),
          // rendant la suite des `_idx` non monotone → la main affichée (corrélée par
          // `_idx`) « sautait » d'une étape à l'autre (ex. game 1930124 Oscilio T2).
          const tIdx = arr[target]._idx;
          const block = arr.splice(i, end - i).map(ev => (tIdx != null ? Object.assign({}, ev, { _idx: tIdx }) : ev));
          arr.splice(target, 0, ...block);
          i = target + block.length - 1;   // reprendre après le bloc réinséré
        }
        return arr;
      })(t.events || []);
      const consumed = {};
      // Liens de combat de ce tour (attaque/défense EFFECTIVES, buffs compris),
      // consommés dans l'ordre au fil des attaques (appariés par nom de carte).
      const chainQ = (t.chain || []).slice();
      // Appariement : par nom de carte d'abord ; sinon 1er lien restant (repli
      // d'ordre — utile quand une carte de pump jouée PAR-DESSUS l'attaque devient
      // l'« attaquant » affiché alors que le lien porte la vraie carte d'attaque).
      const takeChain = nm => { const k = norm(nm); let i = chainQ.findIndex(c => norm(c.card) === k); if (i < 0 && chainQ.length) i = 0; return i >= 0 ? chainQ.splice(i, 1)[0] : null; };
      let openAtk = null, curBlocks = [], curReactions = [];
      let lastAction = null, ended = false;   // dernière carte jouée/activée (cause du coup fatal) ; fin de partie atteinte
      // Transformations survenues PENDANT un combat (ex. Mask of Deceit, trigger
      // de blocage) : le log les écrit avant « Combat resolved » mais elles ne
      // doivent apparaître qu'APRÈS l'échange qu'elles affectent. Mises en
      // attente ici, matérialisées par flushTransforms() une fois le clash poussé.
      let pendingTransforms = [];
      const flushTransforms = () => {
        pendingTransforms.forEach(({ sd, to }) => {
          if (!sameHero(to, curForm[sd])) {
            const prev = curForm[sd]; curForm[sd] = to;
            push(label, sd, { type: 'transform', side: sd, big: '🕷 Transformation', sub: prev + ' → ' + to });
          }
        });
        pendingTransforms = [];
      };
      // MODE CHAÎNE (v1.15.0+) : quand la chaîne de combat est captée, elle est
      // AUTORITAIRE sur l'attaquant. On met les cartes de l'attaquant du combat
      // courant en attente (atkBuf), et au combat on prend l'attaquant = carte de
      // la chaîne ; les cartes AVANT lui = actions préalables (cartes seules), les
      // cartes APRÈS lui = renforts (pumps/réactions d'attaque, ex. Tarantula Toxin
      // sur la dague — même sans qu'elles ciblent l'attaque). Sinon (vieux logs
      // sans chaîne) on garde l'ancien modèle openAtk.
      const hasChain = chainQ.length > 0;
      // Y a-t-il un VRAI combat ce tour (au moins un « Combat resolved ») ? Un tour
      // 100 % sorts (arcane, ouverture, tours d'Oscilio…) n'en a pas : on n'y
      // « diffère » alors PAS les jeux comme des attaques (openAtk) — sinon un sort
      // qui ne résout jamais de combat AVALE les réactions adverses (main qui saute).
      const hasCombat = evs.some(e => e.type === 'combatResult');
      // Dégâts d'ARCANE réels du tour (« … is dealing N arcane damage from <src> »),
      // indexés pour appariement PAR SOURCE dans l'ordre du log. Chaque carte-sort les
      // « prend » à sa résolution (takeArcane) ; ce qui reste (jetons type Runechant)
      // est montré en étape autonome au fil du log (tours sans combat).
      const arcList = [];
      evs.forEach((e, idx) => { if (e.type === 'arcaneDamage' && e.actual && (e.amount || 0) > 0) arcList.push({ i: idx, src: norm(e.source), amount: e.amount, used: false }); });
      // Dégâts d'arcane MENACÉS (avant prévention) : « <src> is dealing N arcane
      // damage » SANS « from » (actual=false). Sert à montrer le montant PROPOSÉ
      // (buffs compris) et à révéler la prévention adverse (menacé − réel).
      const arcThreat = [];
      evs.forEach((e, idx) => { if (e.type === 'arcaneDamage' && !e.actual && (e.amount || 0) > 0) arcThreat.push({ i: idx, src: norm(e.source), amount: e.amount, used: false }); });
      // Gains de vie du tour (« <joueur> gained N life ») : appariés PAR CAMP à la
      // carte/capacité qui les provoque (fenêtre du jeu → prochain jeu du même camp),
      // pour afficher « +N vie » sur l'étape ET tenir le compteur de vie à jour EN
      // COURS de tour (sinon un Sigil ne se voyait qu'au snapshot du tour suivant).
      const healList = [];
      evs.forEach((e, idx) => { if (e.type === 'lifeGained' && (e.amount || 0) > 0) healList.push({ i: idx, player: e.player, amount: e.amount, used: false }); });
      const takeHeal = (evIdx, side) => {
        let total = 0, nextSame = evs.length;
        for (let j = evIdx + 1; j < evs.length; j++) { const f = evs[j]; if ((f.type === 'played' || f.type === 'activated') && sideOf(f.player) === side) { nextSame = j; break; } }
        healList.forEach(h => { if (h.used || h.i <= evIdx || h.i >= nextSame || sideOf(h.player) !== side) return; h.used = true; total += h.amount; });
        if (total > 0) st.life[side] += total;
        return total > 0 ? total : undefined;
      };
      const dtUsed = {};   // damageTaken déjà appliqués par une étape d'arcane → le handler damageTaken les saute (pas de double comptage)
      // Somme les dégâts d'arcane réels imputables à la carte jouée/activée à l'index
      // evIdx (lignes « from <carte> » jusqu'au prochain jeu de la MÊME carte),
      // applique la vie via le damageTaken apparié (montant égal), renvoie
      // { amount, victim } ou null. La vie est ainsi À JOUR sur l'étape du sort
      // (comme un clash), sans double compte.
      const takeArcane = (cardNm, evIdx, dealerSide) => {
        const k = norm(cardNm), victim = dealerSide === 'me' ? 'opp' : 'me';
        let total = 0, nextSame = evs.length, lastActual = -1;
        for (let j = evIdx + 1; j < evs.length; j++) { const f = evs[j]; if ((f.type === 'played' || f.type === 'activated') && norm(f.card) === k) { nextSame = j; break; } }
        arcList.forEach(a => {
          if (a.used || a.src !== k || a.i <= evIdx || a.i >= nextSame) return;
          a.used = true; total += a.amount; if (a.i > lastActual) lastActual = a.i;
          if (a.amount > 0) lastHurt[victim] = cardNm;
          for (let j = a.i; j < evs.length; j++) { const f = evs[j]; if (f.type === 'damageTaken' && !dtUsed[j] && sideOf(f.player) === victim && (f.amount || 0) === a.amount) { dtUsed[j] = 1; st.life[victim] = Math.max(0, st.life[victim] - (f.amount || 0)); break; } }
        });
        // Menacé (buffs compris) : somme des lignes « is dealing N arcane damage »
        // (sans « from ») de la même source dans la fenêtre du sort. On retient aussi
        // l'index de la 1re ligne menacée (borne basse de la prévention). Calculé AVANT
        // le court-circuit total<=0 : une carte TOTALEMENT prévenue (réel 0, ex. Snapback
        // pitché à mort) n'a aucune entrée arcList (filtrée >0) mais doit quand même
        // révéler son montant menacé + la prévention adverse (comme la vue Déroulé).
        let threat = 0, firstThreat = -1;
        arcThreat.forEach(a => { if (a.used || a.src !== k || a.i <= evIdx || a.i >= nextSame) return; a.used = true; threat += a.amount; if (firstThreat < 0 || a.i < firstThreat) firstThreat = a.i; });
        // Prévention TOTALE (aucun dégât réel > 0) : pas de lastActual via arcList (les
        // lignes « 0 arcane » y sont exclues). On borne alors la fenêtre à la 1re ligne
        // « is dealing 0 arcane damage from <carte> » qui suit la menace.
        if (lastActual < 0 && firstThreat >= 0) {
          for (let j = firstThreat + 1; j < nextSame; j++) { const f = evs[j]; if (f.type === 'arcaneDamage' && f.actual && norm(f.source) === k) { lastActual = j; break; } }
        }
        if (total <= 0 && threat <= 0) return null;   // vraiment aucun arcane lié à cette carte
        // Prévention adverse : les pitches du DÉFENSEUR ENTRE la ligne « menacé » et
        // la dernière ligne de dégâts réels. Borner au bloc menacé→réel est crucial :
        // sinon un pitch payant un AUTRE effet adverse dans le même intervalle (ex.
        // Leave Them Hanging joué en réponse, game 1923349 T7) serait pris à tort
        // pour de la prévention. Sans ligne menacée (firstThreat<0) → pas de prévention.
        const prevent = [];
        if (firstThreat >= 0) {
          const upper = lastActual >= 0 ? lastActual : nextSame;
          for (let j = firstThreat + 1; j < upper; j++) { const f = evs[j]; if (f.type === 'pitched' && sideOf(f.player) === victim) prevent.push(f.card); }
        }
        return { amount: total, victim: victim, threat: threat > total ? threat : null, prevent: prevent };
      };
      const arcDmg = arc => (arc && arc.amount > 0) ? arc.amount : undefined;
      const arcHit = arc => (arc && arc.amount > 0) ? arc.victim : null;
      // Montant MENACÉ (affiché seulement s'il dépasse le réel = prévention) + les
      // cartes pitchées par l'adversaire pour prévenir.
      const arcThr = arc => (arc && arc.threat && arc.threat > (arc.amount || 0)) ? arc.threat : undefined;
      const arcPrev = arc => (arc && arc.prevent && arc.prevent.length) ? arc.prevent.slice() : undefined;
      let atkBuf = [];
      const looseNorm = s => norm(s).replace(/[^a-z0-9]/g, '');   // tolère apostrophe/ponctuation (« Hunter's Klaive » vs « Hunters Klaive »)
      // Cartes révélées par l'attaque ET par ses renforts : les renforts sont
      // rendus en petites cartes DANS l'échange (sans pill à eux) → on remonte
      // leurs révélations sur l'attaque pour ne rien perdre.
      const allReveals = (main, after) => {
        let out = (main && main.reveals) ? main.reveals.slice() : [];
        (after || []).forEach(x => { if (x && x.reveals && x.reveals.length) out = out.concat(x.reveals); });
        return out;
      };
      const bufEntryStep = x => ({ type: 'play', side: atkSide, card: { nm: x.nm, cp: x.cp }, act: !!x.act, pitch: x.pitch, discards: x.discards, reveals: x.reveals, dmg: arcDmg(x.arc), threat: arcThr(x.arc), prevent: arcPrev(x.arc), heal: x.heal, text: HERO[atkSide] + (x.act ? ' active ' : ' joue ') + x.nm + (x.pTxt || '') });
      // Matérialise une carte en « carte seule » MAINTENANT (photo de la main
      // prise à cet instant → les cartes jouées ENSUITE y sont encore visibles).
      const materialize = x => { push(label, atkSide, bufEntryStep(x), arcHit(x.arc)); if (!isEquip(atkSide, x.nm)) toGrave(atkSide, x.nm); };
      const flushBuf = () => { atkBuf.forEach(materialize); atkBuf = []; };
      // La carte du PROCHAIN lien de combat = l'attaquant du combat en cours.
      const nextAtkCard = () => (chainQ.length ? chainQ[0].card : null);
      const isAtkCard = nm => { const nc = nextAtkCard(); return nc && looseNorm(nm) === looseNorm(nc); };
      // Affiche en carte SEULE une carte de l'attaquant restée sans combat
      // (action hors-combat). Une vraie carte d'ATTAQUE, elle, n'est montrée que
      // dans l'échange (clash) → plus de doublon « carte seule » puis « échange ».
      const flushAtk = () => {
        if (!openAtk) return;
        push(label, openAtk.side, { type: 'play', side: openAtk.side, card: { nm: openAtk.nm, cp: openAtk.cp }, pitch: openAtk.pitch, discards: openAtk.discards, reveals: openAtk.reveals, dmg: arcDmg(openAtk.arc), threat: arcThr(openAtk.arc), prevent: arcPrev(openAtk.arc), heal: openAtk.heal, text: HERO[openAtk.side] + ' joue ' + openAtk.nm + openAtk.pTxt }, arcHit(openAtk.arc));
        // Renforts éventuels (attaque hors-combat) : affichés à part pour ne pas les perdre.
        (openAtk.pumps || []).forEach(p => push(label, openAtk.side, { type: 'play', side: openAtk.side, card: { nm: p.nm, cp: p.cp }, reaction: true, text: HERO[openAtk.side] + ' joue ' + p.nm + (p.pTxt || '') }));
        openAtk = null;
      };
      // Combat NON résolu (abandon EN PLEIN combat, journal tronqué…) : aucun
      // « Combat resolved » ne fermera l'échange. L'attaquant en attente et SURTOUT
      // les bloqueurs (dont un bloc ÉQUIPEMENT, ex. Crown of Providence) + la
      // puissance effective de la chaîne (ex. Kiss of Death à 11) seraient perdus.
      // On matérialise alors un échange « interrompu » (sans nombre de dégâts).
      // Ne se déclenche QUE s'il y a un attaquant en attente ET au moins un bloc /
      // une réaction en attente (sinon flushAtk/flushBuf gèrent la carte seule).
      const flushPendingCombat = () => {
        const pendingAtk = hasChain ? (atkBuf.length ? atkBuf[0] : null) : openAtk;
        if (!pendingAtk || (!curBlocks.length && !curReactions.length)) return;
        const link = hasChain ? (chainQ.shift() || null) : takeChain(pendingAtk.nm);
        const after = hasChain ? atkBuf.slice(1) : (openAtk.pumps || []);
        if (!isEquip(atkSide, pendingAtk.nm)) toGrave(atkSide, pendingAtk.nm);
        after.forEach(x => { if (!isEquip(atkSide, x.nm)) toGrave(atkSide, x.nm); });
        curBlocks.forEach(b => { if (!b.eq) toGrave(b.owner, b.card); });
        curReactions.forEach(r => toGrave(r.owner, r.card));
        const defSide = atkSide === 'me' ? 'opp' : 'me';
        const defCards = curBlocks.map(b => ({ nm: b.card, cp: b.cp }));
        const reactions = curReactions.filter(r => r.owner === defSide).map(r => ({ nm: r.card, cp: r.cp }));
        const blockWho = curBlocks.length ? curBlocks[0].owner : defSide;
        const blkTxt = defCards.length ? ((blockWho === 'me' ? 'Tu défends' : HERO.opp + ' défend') + ' : ' + defCards.map(b => b.nm).join(', ')) : 'non bloqué';
        push(label, atkSide, { type: 'clash', atk: { nm: pendingAtk.nm, cp: pendingAtk.cp, who: atkSide, power: link ? link.power : null, def: link && typeof link.defense === 'number' ? link.defense : null, kw: link ? link.kw : [], discards: pendingAtk.discards, reveals: allReveals(pendingAtk, after) }, pumps: after.map(x => ({ nm: x.nm, cp: x.cp })), blocks: defCards, reactions, blockWho, verdict: 'interrupted', result: 'combat interrompu' , text: blkTxt });
        atkBuf = []; openAtk = null; curBlocks = []; curReactions = [];
      };
      // Défausses provoquées par une carte (ex. Golden Tipple : « discard a card »
      // en coût de jeu → « <Carte> was discarded »). La ligne ne nomme PAS de
      // joueur et suit la RÉSOLUTION du played/activated responsable, avant le
      // prochain jeu/activation. On ramasse donc les `discarded` de cette fenêtre
      // pour les annoter sur la carte responsable (petite pill, cf. rendu) et les
      // envoyer au cimetière du camp qui a joué la carte, dès l'action (le snapshot
      // t.grave du tour suivant les recouvre → pas de double comptage).
      const collectDiscards = start => {
        const out = [];
        for (let j = start + 1; j < evs.length; j++) {
          const f = evs[j];
          if (f.type === 'played' || f.type === 'activated') break;
          if (f.type === 'discarded' && !consumed[j]) { out.push(f.card); consumed[j] = 1; }
        }
        return out;
      };
      // Cartes RÉVÉLÉES par une carte (ex. Ravenous Rabble : révèle le dessus du
      // deck à la déclaration d'attaque pour en retirer la valeur de pitch en
      // puissance ; clash…). La ligne « <joueur> reveals <Carte> » NOMME le
      // révélateur (contrairement à la défausse) et suit la résolution du
      // played/activated responsable → on la ramasse pour l'annoter sur la carte
      // responsable (petite pill, cf. rendu). Le révélateur peut être l'ADVERSAIRE
      // (clash, deck adverse révélé) → on préfixe alors son héros.
      const collectReveals = (start, actSide) => {
        const out = [];
        for (let j = start + 1; j < evs.length; j++) {
          const f = evs[j];
          if (f.type === 'played' || f.type === 'activated') break;
          if (f.type === 'revealed' && !consumed[j] && f.card) {
            consumed[j] = 1;
            // Sans joueur (« X is revealed ») : propriétaire inconnu (dessus du deck
            // OU main adverse selon la carte) → nom seul, sans préfixe de camp.
            if (!f.player) { (f.cards || [f.card]).forEach(c => out.push(c)); continue; }
            const rs = sideOf(f.player);
            out.push(rs === actSide ? f.card : HERO[rs] + ' : ' + f.card);
          }
        }
        return out;
      };
      // Combat EN COURS autour de l'index i : attaque en attente, ou « Combat
      // resolved » avant la prochaine action (dégâts de combat portés par le clash).
      const inCombat = i => {
        if (hasChain ? atkBuf.length : openAtk) return true;
        for (let j = i + 1; j < evs.length; j++) {
          const f = evs[j];
          if (f.type === 'combatResult') return true;
          if (f.type === 'played' || f.type === 'activated' || f.type === 'chainLinkResolved' || f.type === 'chainClosed') return false;
        }
        return false;
      };
      // Source d'une perte de PV : « is about to take N damage from <src> » ou
      // « Processing hit effect for <carte> » juste avant (même tour).
      const hurtSource = (i, who) => {
        for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
          const f = evs[j];
          if (f.type === 'damageAnnounced' && f.player === who && f.source) return f.source;
          if (f.type === 'hitEffect' && f.card) return f.card;
          if (f.type === 'played' || f.type === 'activated') break;
        }
        return null;
      };
      evs.forEach((e, i) => {
        if (consumed[i] || ended) return;
        if (e._idx != null) curIdx = e._idx;
        if (e.type === 'played') {
          lastAction = e.card;
          const side = sideOf(e.player); removeCard(side, e.card, e.fromArsenal);
          // Carte jouée depuis l'arsenal adverse → l'arsenal adverse se vide.
          if (e.fromArsenal && side === 'opp' && !st.oppArsenalCards) st.oppArsenalCount = Math.max(0, st.oppArsenalCount - 1);
          const pitches = [];
          for (let j = i + 1; j < evs.length; j++) { const f = evs[j]; if (f.type === 'played') break; if (f.type === 'pitched' && f.player === e.player) { pitches.push(f.card); consumed[j] = 1; addPitch(side, f.card, f.pitch); removeCard(side, f.card); } }
          const pTxt = pitches.length ? ' (pitch ' + pitches.join(', ') + ')' : '';
          const discards = collectDiscards(i);       // cartes défaussées par cet effet (ex. Golden Tipple)
          const reveals = collectReveals(i, side);   // cartes révélées par cet effet (ex. Ravenous Rabble)
          discards.forEach(c => toGrave(side, c));    // au cimetière du camp qui a joué la carte
          const arc = takeArcane(e.card, i, side);   // dégâts d'arcane réels imputables à cette carte
          const heal = takeHeal(i, side);            // gain de vie provoqué par cette carte (ex. Sigil of Solace)
          if (side === atkSide && hasChain) {
            const entry = { nm: e.card, cp: e.pitch, pitch: pitches.join(', '), discards: discards, reveals: reveals, pTxt: pTxt, act: false, arc: arc, heal: heal };
            if (atkBuf.length === 0 && isAtkCard(e.card)) atkBuf.push(entry);       // c'est l'attaquant
            else if (atkBuf.length > 0) atkBuf.push(entry);                          // renfort (joué APRÈS l'attaquant)
            else materialize(entry);                                                 // action PRÉ-attaque → carte seule, photo prise MAINTENANT
          } else if (side === atkSide && !hasCombat) {
            // Tour SANS combat : ce « jeu » n'est pas une attaque (sort d'arcane,
            // ouverture…) → carte seule IMMÉDIATE avec ses dégâts d'arcane, sans
            // différé openAtk (qui avalerait les réactions adverses).
            push(label, side, { type: 'play', side: side, card: { nm: e.card, cp: e.pitch }, pitch: pitches.join(', '), discards: discards, reveals: reveals, dmg: arcDmg(arc), threat: arcThr(arc), prevent: arcPrev(arc), heal: heal, text: HERO[side] + ' joue ' + e.card + pTxt }, arcHit(arc));
            if (!isEquip(side, e.card)) toGrave(side, e.card);
          } else if (side === atkSide) {
            // (vieux logs sans chaîne) Cette carte est-elle un RENFORT sur l'attaque
            // en cours (pump/réaction ciblant l'attaque, ex. Lightning Press sur Fry)
            // ou une NOUVELLE attaque ? Signal : « <camp>'s <attaque> was targeted ».
            let isReinforce = false;
            if (openAtk) {
              for (let j = i + 1; j < evs.length; j++) {
                const f = evs[j];
                if (f.type === 'played' || f.type === 'combatResult') break;
                if (f.type === 'targetedSecondary' && norm(f.card) === norm(openAtk.nm)) { isReinforce = true; break; }
              }
            }
            if (isReinforce) {
              (openAtk.pumps = openAtk.pumps || []).push({ nm: e.card, cp: e.pitch, pTxt: pTxt, reveals: reveals });
            } else {
              flushAtk();   // attaque précédente restée sans combat → carte seule
              openAtk = { nm: e.card, side, cp: e.pitch, pitch: pitches.join(', '), discards: discards, reveals: reveals, pTxt: pTxt, pumps: [], arc: arc, heal: heal };
            }
          } else {
            // Réaction du DÉFENSEUR. Elle devient une ÉTAPE PROPRE (avec ses dégâts
            // d'arcane / son gain de vie) quand : hors combat, OU hors attaque en
            // cours, OU quand elle a un EFFET visible (arcane/soin) MÊME pendant un
            // clash — ex. Echoflash/Constella d'Oscilio qui BRÛLENT l'attaquant,
            // Sigil of Solace qui rend de la vie : sinon leurs chiffres se perdaient
            // dans la rangée « réactions » NUE de l'échange (dégâts/soins invisibles).
            // Une réaction purement défensive (sans effet) reste, elle, rangée côté
            // DÉFENSE du clash (curReactions) pour ne pas apparaître AVANT l'attaque.
            const hasEffect = !!arcHit(arc) || !!heal;
            if (!hasCombat || (!atkBuf.length && !openAtk) || hasEffect) {
              push(label, side, { type: 'play', side, card: { nm: e.card, cp: e.pitch }, reaction: true, pitch: pitches.join(', '), discards: discards, reveals: reveals, dmg: arcDmg(arc), threat: arcThr(arc), prevent: arcPrev(arc), heal: heal, text: HERO[side] + ' joue ' + e.card + ' en réaction' + pTxt }, arcHit(arc));
              // Montrée en étape propre → elle NE passe PAS par curReactions : on
              // l'envoie donc au cimetière ici (sauf équipement), au lieu de laisser
              // combatResult s'en charger (il ne la verra pas).
              if (!isEquip(side, e.card)) toGrave(side, e.card);
            } else {
              curReactions.push({ card: e.card, owner: side, cp: e.pitch });
            }
          }
        } else if (e.type === 'activated') {
          // Activation d'une capacité (arme, héros, item/permanent, ex. Grasp of
          // the Arknight) : la carte reste en jeu → pas de removeCard ni toGrave.
          // Ce n'est pas une attaque → on l'affiche en carte seule immédiatement,
          // sans passer par le différé de combat (openAtk).
          lastAction = e.card;
          const side = sideOf(e.player);
          // Naissance d'une arme CRÉÉE en jeu (cf. prescan createdKeys, ex.
          // Graphene Chelicera) : apparaît sur le plateau à partir de CETTE
          // étape précise (cumulatif, jamais annulé).
          if (createdKeys[side][norm(e.card)]) { const b = side === 'me' ? st.meBorn : st.oppBorn; const bk = norm(e.card); if (b.indexOf(bk) < 0) b.push(bk); }
          // Si la carte activée est une pièce d'équipement NON-ARME (armure/item),
          // on la marque « utilisée » pour ce tour → grisée sur le plateau
          // (réarmée au tour suivant). Les armes et les activations de héros ne
          // sont pas grisées (une arme qui attaque n'est pas « épuisée »).
          if (EQ[side][norm(e.card)] && !WPN[side][norm(e.card)]) { const u = side === 'me' ? st.meEquipUsed : st.oppEquipUsed; if (u.indexOf(norm(e.card)) < 0) u.push(norm(e.card)); }
          const pitches = [];
          for (let j = i + 1; j < evs.length; j++) { const f = evs[j]; if (f.type === 'played' || f.type === 'activated') break; if (f.type === 'pitched' && f.player === e.player) { pitches.push(f.card); consumed[j] = 1; addPitch(side, f.card, f.pitch); removeCard(side, f.card); } }
          const pTxt = pitches.length ? ' (pitch ' + pitches.join(', ') + ')' : '';
          // Carte choisie par la capacité (ex. pouvoir d'Oscilio : « Card chosen: X »).
          // Rattachée à CETTE activation → annotée sur l'étape, et retirée de MA main
          // affichée si elle y est (rm() no-ope sinon) : sans ça, une carte bannie de
          // la main par un pouvoir « traîne » jusqu'au snapshot du tour suivant.
          let chosen = null;
          for (let j = i + 1; j < evs.length; j++) { const f = evs[j]; if (f.type === 'played' || f.type === 'activated') break; if (f.type === 'cardChosen') { chosen = f.card; consumed[j] = 1; if (side === 'me') removeCard('me', f.card); break; } }
          // Une ARME activée par l'attaquant EST une attaque (ex. Hunter's Klaive) :
          // en mode chaîne on la met en attente pour qu'elle devienne l'attaquant
          // du combat (au lieu d'une carte seule que la 1re réaction remplacerait).
          const discardsA = collectDiscards(i);       // défausse provoquée par la capacité (ex. pouvoir de Gravy Bones)
          const revealsA = collectReveals(i, side);   // révélation provoquée par la capacité
          discardsA.forEach(c => toGrave(side, c));
          const arcA = takeArcane(e.card, i, side);   // capacité qui inflige de l'arcane (ex. pouvoir d'Oscilio)
          const healA = takeHeal(i, side);            // capacité qui soigne (rare, mais possible)
          const wpnEntry = { nm: e.card, cp: e.pitch, pitch: pitches.join(', '), discards: discardsA, reveals: revealsA, pTxt: pTxt, act: true, arc: arcA, heal: healA };
          if (hasChain && side === atkSide && atkBuf.length > 0) {
            // Activation PENDANT l'attaque en cours (ex. Flick Knives, une réaction
            // sur la dague déjà déclarée) → c'est un RENFORT : il apparaît DANS
            // l'échange, plus en étape isolée AVANT l'attaque.
            atkBuf.push(wpnEntry);
          } else if (hasChain && side === atkSide && WPN[side][norm(e.card)] && (atkBuf.length === 0 ? (isAtkCard(e.card) || !nextAtkCard()) : true)) {
            atkBuf.push(wpnEntry);              // arme = attaquant
          } else {
            push(label, side, { type: 'play', side, card: { nm: e.card, cp: e.pitch }, act: true, chosen: chosen, pitch: pitches.join(', '), discards: discardsA, reveals: revealsA, dmg: arcDmg(arcA), threat: arcThr(arcA), prevent: arcPrev(arcA), heal: healA, text: HERO[side] + ' active ' + e.card + pTxt + (chosen ? ' → ' + chosen : '') }, arcHit(arcA));
          }
        } else if (e.type === 'destroyed') {
          // Un ÉQUIPEMENT détruit (armure/Nullrune cassée…) est retiré du plateau
          // à partir d'ici (effet cumulatif, jamais annulé). On identifie le camp
          // par correspondance avec l'équipement connu (META). La ligne ne nomme
          // pas le joueur ; si la même pièce est portée des deux côtés (rare), on
          // attribue au défenseur (l'autre camp que l'attaquant du tour). Les
          // cartes détruites hors-équipement (ex. « … from the arsenal ») ne
          // correspondent à aucune pièce → naturellement ignorées ici.
          const k = norm(e.card), inMe = !!EQ.me[k], inOpp = !!EQ.opp[k];
          const gside = (inMe && !inOpp) ? 'me' : (inOpp && !inMe) ? 'opp' : (inMe && inOpp) ? (atkSide === 'me' ? 'opp' : 'me') : null;
          if (gside) {
            const arr = gside === 'me' ? st.meEquipGone : st.oppEquipGone;
            const eq = (GAME.players[gside] && GAME.players[gside].equipment) || {};
            // Résout la COPIE exacte détruite (dual-wield, ex. deux dagues
            // identiques) : nom brut si la ligne le porte déjà (rawKey exact,
            // ex. « ...R »), sinon la 1re copie de ce nom affiché pas encore
            // marquée détruite. Pièce à copie unique : inchangé (rawKey===k).
            let key = k;
            if (!EQRAW[gside][k]) {
              const slot = Object.keys(eq).find(sk => norm(eq[sk] && eq[sk].name) === k && arr.indexOf(rawKey(eq[sk])) < 0);
              if (slot) key = rawKey(eq[slot]);
            }
            if (arr.indexOf(key) < 0) arr.push(key);
          }
        } else if (e.type === 'pitched') {
          const s = sideOf(e.player); addPitch(s, e.card, e.pitch); removeCard(s, e.card);
        } else if (e.type === 'banished') {
          // Bannissement (« <Carte> was banished. ») : Vynnset bannit une carte en
          // début de tour (moteur de Runechant), ou un effet bannit une carte. La
          // ligne ne nomme pas le joueur → camp = MOI si la carte est dans ma main
          // affichée, sinon le joueur actif du tour. Étape dédiée + zone Banni.
          const s = (st.meFaceUp && st.meHandCards.some(c => norm(c) === norm(e.card))) ? 'me' : atkSide;
          if (s === 'me') removeCard('me', e.card);
          const bz = s === 'me' ? st.meBanish : st.oppBanish;
          if (bz.indexOf(e.card) < 0) bz.push(e.card);
          push(label, s, { type: 'play', side: s, card: { nm: e.card }, banish: true, text: HERO[s] + ' bannit ' + e.card });
        } else if (e.type === 'charged') {
          // Charge (« <Carte> was charged. ») : la carte quitte la MAIN pour la
          // zone « soul » (Boltyn, Breaker of Dawn…). La ligne ne nomme pas le
          // joueur → camp = MOI si la carte est dans ma main affichée, sinon le
          // joueur actif du tour (même règle que le bannissement). Sans cette
          // étape, la carte restait affichée en main jusqu'au tour suivant.
          // Le CONTENU de la soul reste celui de l'instantané par tour (source
          // publique qui fait autorité) : on n'ajoute rien à la zone ici.
          const s = (st.meFaceUp && st.meHandCards.some(c => norm(c) === norm(e.card))) ? 'me' : atkSide;
          removeCard(s, e.card);
          push(label, s, { type: 'play', side: s, card: { nm: e.card }, soul: true, text: HERO[s] + ' charge ' + e.card + ' dans sa soul' });
        } else if (e.type === 'intimidate') {
          // Intimidation : le camp ciblé bannit une carte FACE CACHÉE (nom masqué)
          // qui revient en fin de tour. On explique la « disparition » d'une carte de
          // la main (la HAND TIMELINE la retire déjà à cette position).
          const s = sideOf(e.player);
          push(label, s, { type: 'intimidate', side: s, big: '↯ Intimidation', sub: (s === 'me' ? 'Tu bannis' : HERO.opp + ' bannit') + ' 1 carte face cachée — elle revient en fin de tour' });
        } else if (e.type === 'transform') {
          // Transformation de héros (ex. Arakni) AU MOMENT EXACT où elle survient
          // dans le log (« <forme> becomes <nouvelle forme> »), pas seulement au
          // tour suivant. On identifie le camp par la forme de départ.
          // Si elle survient PENDANT un combat (trigger de blocage, ex. Mask of
          // Deceit) → mise en attente : elle ne doit s'afficher qu'APRÈS le clash
          // qu'elle affecte, alors que le log l'écrit avant « Combat resolved ».
          const sd = sameHero(e.from, curForm.me) ? 'me' : (sameHero(e.from, curForm.opp) ? 'opp' : null);
          if (sd) {
            const inCombat = !!(openAtk || atkBuf.length || curBlocks.length);
            if (inCombat) {
              pendingTransforms.push({ sd, to: e.to });
            } else {
              flushAtk(); flushBuf();
              if (e.to && !sameHero(e.to, curForm[sd])) {
                const prev = curForm[sd]; curForm[sd] = e.to;
                push(label, sd, { type: 'transform', side: sd, big: '🕷 Transformation', sub: prev + ' → ' + e.to });
              }
            }
          }
        } else if (e.type === 'blocked') {
          const s = sideOf(e.player);
          (e.cards || []).forEach((c, ci) => { const eq = isEquip(s, c); if (!eq) removeCard(s, c); curBlocks.push({ card: c, owner: s, eq, cp: (e.pitches && e.pitches[ci]) || null }); });
        } else if (e.type === 'damageTaken') {
          if (dtUsed[i]) return;   // déjà appliqué par une étape d'arcane (takeArcane / jeton) → pas de double
          const s = sideOf(e.player), amt = e.amount || 0;
          st.life[s] = Math.max(0, st.life[s] - amt);
          if (amt > 0) {
            const src = hurtSource(i, e.player);
            lastHurt[s] = src || lastAction;
            // Dégâts HORS combat (Bloodrot Pox en fin de tour, effet de coup…) : sans
            // étape, les PV sautaient sans explication. En combat, le clash les porte.
            if (!inCombat(i)) push(label, s, { type: 'play', side: s, card: { nm: src || HERO[s] }, hurt: amt, text: HERO[s] + ' subit ' + amt + ' dégât' + (amt > 1 ? 's' : '') + (src ? ' (' + src + ')' : '') }, s);
          }
        } else if (e.type === 'lifeLost') {
          // Perte de vie (Blood Debt, Kiss of Death…) : ni dégâts ni prévention.
          // Étape explicite pour que le compteur de PV bouge de façon expliquée.
          const s = sideOf(e.player), amt = e.amount || 0;
          if (!(amt > 0)) return;
          st.life[s] = Math.max(0, st.life[s] - amt);
          const src = e.source || hurtSource(i, e.player);
          lastHurt[s] = src || lastAction;
          const isCard = src && !/^blood debt$/i.test(src);
          push(label, s, { type: 'play', side: s, card: { nm: isCard ? src : HERO[s] }, hurt: amt, loss: true, text: HERO[s] + ' perd ' + amt + ' PV' + (src ? ' (' + src + ')' : '') }, s);
        } else if (e.type === 'lifeGained') {
          // Gain de vie NON rattaché à un jeu (déclenché : effet, jeton…) → non pris
          // par takeHeal. On applique la vie et on le montre en étape autonome pour
          // que le compteur bouge de façon expliquée.
          const h = healList.find(x => x.i === i);
          if (!h || h.used || !(e.amount > 0)) return;
          h.used = true;
          const s = sideOf(e.player); st.life[s] += e.amount;
          push(label, s, { type: 'play', side: s, card: { nm: HERO[s] }, heal: e.amount, text: HERO[s] + ' — +' + e.amount + ' vie' });
        } else if (e.type === 'arcaneDamage') {
          // Dégâts d'arcane RÉELS non rattachés à une carte jouée = un JETON
          // (ex. Runechant). Dans un tour SANS combat (partie de sorts), on les
          // montre en étape autonome — sinon (tour de combat) on laisse la vie se
          // faire au fil des damageTaken, le clash portant déjà les gros dégâts.
          if (!e.actual || !(e.amount > 0) || hasCombat) return;
          const a = arcList.find(x => x.i === i);
          if (!a || a.used) return;   // déjà pris par une carte
          a.used = true;
          const victim = e.dealer ? (sideOf(e.dealer) === 'me' ? 'opp' : 'me') : null;
          if (victim) { for (let j = i; j < evs.length; j++) { const f = evs[j]; if (f.type === 'damageTaken' && !dtUsed[j] && sideOf(f.player) === victim && (f.amount || 0) === a.amount) { dtUsed[j] = 1; st.life[victim] = Math.max(0, st.life[victim] - a.amount); break; } } }
          const dSide = e.dealer ? sideOf(e.dealer) : atkSide;
          if (victim) lastHurt[victim] = e.source;
          push(label, dSide, { type: 'play', side: dSide, card: { nm: e.source }, token: true, dmg: a.amount, text: HERO[dSide] + ' — ' + e.source }, victim);
        } else if (e.type === 'combatResult' && hasChain) {
          // MODE CHAÎNE : l'attaquant est la carte du lien de combat (autoritaire).
          // Les actions PRÉ-attaque ont déjà été affichées « en carte seule » au
          // moment où elles ont été jouées (photo correcte) → atkBuf ne contient
          // que l'attaquant (index 0) puis ses renforts.
          const dmg = e.hit ? (e.amount || 0) : 0;
          const link = chainQ.shift() || null;                 // un lien par combat, dans l'ordre
          const attacker = atkBuf[0] || (link ? { nm: link.card } : null);
          const after = atkBuf.slice(1);                        // renforts (pumps/réactions)
          if (attacker && !isEquip(atkSide, attacker.nm)) toGrave(atkSide, attacker.nm);
          after.forEach(x => { if (!isEquip(atkSide, x.nm)) toGrave(atkSide, x.nm); });
          curBlocks.forEach(b => { if (!b.eq) toGrave(b.owner, b.card); });
          curReactions.forEach(r => toGrave(r.owner, r.card));
          if (attacker) {
            const defSide = atkSide === 'me' ? 'opp' : 'me';
            if (dmg > 0) lastHurt[defSide] = attacker.nm;
            // DÉFENSE = seules les cartes loggées « blocked with » (vrais bloqueurs).
            // Les cartes « played » en réaction par le défenseur (instants sans
            // valeur de défense, ex. sigils) NE sont PAS des blocs → rangée à part.
            const defCards = curBlocks.map(b => ({ nm: b.card, cp: b.cp }));
            const reactions = curReactions.filter(r => r.owner === defSide).map(r => ({ nm: r.card, cp: r.cp }));
            const blockWho = curBlocks.length ? curBlocks[0].owner : defSide;
            const vt = dmg > 0 ? 'through' : 'blocked';
            // 0 dégât SANS bloqueur : prévenu (réaction, jeton, effet), pas « bloqué »
            // — sinon « 0 dégât — bloqué » s'affichait à côté de « Non bloqué ».
            const rtxt = dmg > 0 ? (dmg + ' dégât' + (dmg > 1 ? 's' : '') + ' pass' + (dmg > 1 ? 'ent' : 'e')) : (defCards.length ? '0 dégât — bloqué' : '0 dégât — prévenu');
            const blkTxt = defCards.length ? ((blockWho === 'me' ? 'Tu défends' : HERO.opp + ' défend') + ' : ' + defCards.map(b => b.nm).join(', ')) : 'non bloqué';
            push(label, atkSide, { type: 'clash', atk: { nm: attacker.nm, cp: attacker.cp, who: atkSide, power: link ? link.power : null, def: link && typeof link.defense === 'number' ? link.defense : null, kw: link ? link.kw : [], discards: attacker.discards, reveals: allReveals(attacker, after) }, pumps: after.map(x => ({ nm: x.nm, cp: x.cp })), blocks: defCards, reactions, blockWho, verdict: vt, result: rtxt, text: blkTxt }, dmg > 0 ? defSide : null);
          }
          flushTransforms();   // transfo déclenchée par ce combat (ex. Mask of Deceit) → juste après le clash
          atkBuf = []; curBlocks = []; curReactions = [];
        } else if (e.type === 'combatResult') {
          const dmg = e.hit ? (e.amount || 0) : 0;
          if (openAtk) { toGrave(openAtk.side, openAtk.nm); (openAtk.pumps || []).forEach(p => toGrave(openAtk.side, p.nm)); }
          curBlocks.forEach(b => { if (!b.eq) toGrave(b.owner, b.card); });
          curReactions.forEach(r => toGrave(r.owner, r.card));
          if (openAtk) {
            const defSide = openAtk.side === 'me' ? 'opp' : 'me';
            if (dmg > 0) lastHurt[defSide] = openAtk.nm;
            // DÉFENSE = seuls les vrais bloqueurs (« blocked with ») ; les réactions
            // « played » du défenseur (instants) vont dans une rangée à part.
            const defCards = curBlocks.map(b => ({ nm: b.card, cp: b.cp }));
            const reactions = curReactions.filter(r => r.owner === defSide).map(r => ({ nm: r.card, cp: r.cp }));
            const blockWho = curBlocks.length ? curBlocks[0].owner : defSide;
            const vt = dmg > 0 ? 'through' : 'blocked';
            // 0 dégât SANS bloqueur : prévenu (réaction, jeton, effet), pas « bloqué »
            // — sinon « 0 dégât — bloqué » s'affichait à côté de « Non bloqué ».
            const rtxt = dmg > 0 ? (dmg + ' dégât' + (dmg > 1 ? 's' : '') + ' pass' + (dmg > 1 ? 'ent' : 'e')) : (defCards.length ? '0 dégât — bloqué' : '0 dégât — prévenu');
            const blkTxt = defCards.length ? ((blockWho === 'me' ? 'Tu défends' : HERO.opp + ' défend') + ' : ' + defCards.map(b => b.nm).join(', ')) : 'non bloqué';
            const lk = takeChain(openAtk.nm);   // attaque/défense effectives (buffs) de CETTE attaque
            const pumps = (openAtk.pumps || []).map(p => ({ nm: p.nm, cp: p.cp }));
            push(label, openAtk.side, { type: 'clash', atk: { nm: openAtk.nm, cp: openAtk.cp, who: openAtk.side, power: lk ? lk.power : null, def: lk && typeof lk.defense === 'number' ? lk.defense : null, kw: lk ? lk.kw : [], discards: openAtk.discards, reveals: allReveals(openAtk, openAtk.pumps) }, pumps: pumps, blocks: defCards, reactions, blockWho, verdict: vt, result: rtxt, text: blkTxt }, dmg > 0 ? defSide : null);
          }
          flushTransforms();   // transfo déclenchée par ce combat (ex. Mask of Deceit) → juste après le clash
          openAtk = null; curBlocks = []; curReactions = [];
        } else if (e.type === 'gameWon' || e.type === 'conceded') {
          // Fin de partie : on pousse une étape TERMINALE explicite. Beaucoup de
          // parties se finissent hors combat (dégâts d'arcane, effet, discard) —
          // le coup fatal n'apparaissait alors nulle part. On affiche le vainqueur,
          // les PV finaux (perdant à 0 sur une mort, PV réels sur un abandon) et
          // la dernière carte jouée/activée comme « coup fatal ».
          flushPendingCombat();   // combat en cours au moment de l'abandon → échange interrompu (bloc équipement + puissance conservés)
          flushAtk(); flushBuf(); flushTransforms();
          const conceded = e.type === 'conceded';
          // Vainqueur : le résultat du parser (GAME.result, basé sur les stats
          // officielles par n° de joueur quand elles existent) fait AUTORITÉ ;
          // le nom porté par la ligne n'est qu'un repli (ambigu en miroir, et
          // faussé par un préfixe emoji « 🏳️ » sur les vieux records).
          const R = GAME.result;
          const winnerSide = (R && R.draw) ? null
            : (R && typeof R.iWon === 'boolean') ? (R.iWon ? 'me' : 'opp')
            : conceded ? (sideOf(e.player) === 'me' ? 'opp' : 'me') : (e.player ? sideOf(e.player) : null);
          // Fin SANS mort : abandon (ligne « conceded ») ou forfait pour
          // inactivité (GAME.result.byForfeit) → PV réels, jamais 0 inventé.
          // Talishar loggue parfois le forfait APRÈS une vraie mort (perdant déjà
          // à 0) : c'est alors une mort, avec son coup fatal.
          const loserSide = winnerSide ? (winnerSide === 'me' ? 'opp' : 'me') : null;
          const deadAlready = loserSide && st.life[loserSide] <= 0;
          const forfeit = !!(R && R.byForfeit) && !deadAlready;
          const noDeath = conceded || forfeit || (!!(R && R.byConcession) && !deadAlready);
          // Mort : le perdant est à 0. On aligne aussi l'état (colonne PV) sur la
          // bannière — un effet non journalisé ne doit pas laisser « 1 PV » à côté.
          if (!noDeath && loserSide) st.life[loserSide] = 0;
          const meLife = st.life.me, oppLife = st.life.opp;
          const fatal = loserSide ? (lastHurt[loserSide] || lastAction) : lastAction;
          const cause = forfeit ? ' · forfait (inactivité)' : noDeath ? ' · abandon' : (fatal ? ' · coup fatal : ' + fatal : '');
          const big = winnerSide ? ('🏆 ' + LBL[winnerSide] + ' gagne') : 'Fin de la partie';
          const sub = LBL.me + ' ' + meLife + ' PV · ' + LBL.opp + ' ' + oppLife + ' PV' + cause;
          push(label, winnerSide || atkSide, { type: 'end', side: winnerSide || 'me', big: big, sub: sub });
          ended = true;
        }
      });
      flushPendingCombat();   // combat jamais résolu (journal tronqué en plein échange) → échange interrompu
      flushAtk(); flushBuf(); flushTransforms();   // fin de tour : dernière action hors-combat / transfo orpheline affichée
    });

    // MA main FIDÈLE via la HAND TIMELINE (grabber v1.15.3+ : un instantané à chaque
    // changement, clé = position de log). On remplace, pour CHAQUE étape, ma main
    // affichée par le dernier instantané dont la position ≤ celle de l'étape — ce qui
    // rend visibles pioches (Sigil, pouvoir d'Oscilio, Third Eye…) et jeux hors-main.
    // Absent (vieux logs) → on garde la reconstruction « snapshot − cartes jouées ».
    // JOURNAL TRONQUÉ : quand Talishar a fait défiler les premiers tours hors du
    // tampon, les POSITIONS de la HAND TIMELINE (compteur de lignes du grabber) ne
    // s'alignent plus sur le log retenu (renuméroté) → des mains anciennes (ex.
    // instantané #1 : Sigil of Aether, Shelter) « saignaient » sur des tours bien
    // plus tardifs (tour 5). On DÉSACTIVE alors la surcharge par position et on
    // retombe sur la main-instantané par tour (t.hand, clé « joueur#tour », fiable)
    // moins les cartes jouées — comme les vieux logs sans timeline.
    const HT = (Array.isArray(GAME.handTimeline) && !GAME.truncated) ? GAME.handTimeline : [];
    if (HT.length) {
      const firstPos = HT[0].pos;
      // Renvoie l'ENTRÉE timeline courante (nom + impression) pour colorer la main.
      const entryAt = idx => {
        let e = HT[0];
        for (let h = 0; h < HT.length; h++) { if (HT[h].pos <= idx + 1) e = HT[h]; else break; }
        return e;
      };
      // Départs de MA main (cartes que J'AI jouées depuis la main ou pitchées), avec
      // leur position de log. Sert à RÉCONCILIER l'instantané timeline : le grabber
      // peut RATER une prise (ex. une réaction de DÉFENSE en tour adverse — game
      // 1930124 T4 : Shelter jouée mais aucun instantané entre `[282]` et `[302]`),
      // laissant une carte déjà partie « collée » en main. Une carte jouée/pitchée
      // APRÈS le dernier instantané retenu (et jusqu'à l'étape courante) est retirée.
      const myDepart = [];
      (GAME.turns || []).forEach(t => (t.events || []).forEach(e => {
        if (e._idx == null || e.player !== MY) return;
        if ((e.type === 'played' && !e.fromArsenal) || e.type === 'pitched') myDepart.push({ idx: e._idx, card: e.card });
      }));
      // Retire une copie par départ situé dans ]fromPos, toIdx] (coord. pos↔_idx
      // approx., comme entryAt). Ne retire QUE si la carte est encore listée → un
      // instantané qui reflète déjà le départ (cas normal) reste intact (no-op).
      const reconcile = (cards, pitches, fromPos, toIdx) => {
        const cs = cards.slice(), ps = (pitches || []).slice();
        while (ps.length < cs.length) ps.push(null);
        myDepart.forEach(d => {
          if (d.idx <= fromPos || d.idx > toIdx) return;
          const k = cs.findIndex(c => norm(c) === norm(d.card));
          if (k >= 0) { cs.splice(k, 1); ps.splice(k, 1); }
        });
        return { cards: cs, pitches: ps };
      };
      steps.forEach(s => {
        // Bannière de DÉBUT de tour : elle porte déjà la main FIABLE (instantané
        // `t.hand` capté sur l'en-tête de tour, ou `hand0` reconstruit à l'ouverture).
        // La HAND TIMELINE, elle, corrèle par `pos` (compteur du grabber) et non par
        // `_idx` (ligne du parseur) : ces deux compteurs dérivent, si bien qu'un
        // instantané post-action peut se retrouver « avant » l'en-tête de tour et
        // tronquer la main de départ (ex. game 1906591 : tour 0 à 3 cartes au lieu de
        // 4, tour 1 à 2 au lieu de 3). On NE surcharge donc PAS les bannières — la
        // timeline ne sert qu'à révéler les changements PENDANT le tour.
        const idx = s._idx == null ? 0 : s._idx;
        // Bannière OU transfo de DÉBUT de tour : même traitement (main de début de
        // tour fiable, pas de surcharge par position — seed-si-vide seulement).
        if (s.stage && (s.stage.type === 'banner' || (s.stage.type === 'transform' && s.stage.startOfTurn))) {
          // On NE surcharge PAS une bannière qui porte déjà une main fiable
          // (instantané `t.hand`). Exception : si cette main est VIDE (instantané
          // parasite écarté à l'assainissement, ex. Oscilio T5/T8), on la seede en
          // repli sur la timeline propre à la position de début de tour — mieux
          // qu'une main vide.
          if ((s.state.meHandCards || []).length === 0 && idx + 1 >= firstPos) {
            const e = entryAt(idx);
            if (e && e.cards && e.cards.length) {
              const r = reconcile(e.cards, e.pitches, e.pos, idx);
              if (r.cards.length) { s.state.meFaceUp = true; s.state.meHandCards = r.cards; s.state.meHandPitches = padPitches(r.cards, r.pitches); }
            }
          }
          return;
        }
        // Étape ANTÉRIEURE au 1er instantané de la timeline : on garde la main déjà
        // reconstruite (snapshot d'ouverture). Sinon on la rétrograderait vers HT[0],
        // qui peut être une capture POST-action — carte déjà pitchée/jouée d'entrée
        // puis re-captée tardivement à cause d'un undo (ex. Persuasive Prognosis
        // pitchée à la 1re action, vraie main à 4 cartes taguée bien plus loin dans
        // le log) → main de départ affichée tronquée (3 au lieu de 4).
        if (idx + 1 < firstPos) return;
        const e = entryAt(idx);
        if (e && e.cards) { const r = reconcile(e.cards, e.pitches, e.pos, idx); s.state.meFaceUp = true; s.state.meHandCards = r.cards; s.state.meHandPitches = padPitches(r.cards, r.pitches); }
      });
    }

    // TERRAIN FIDÈLE via la FIELD TIMELINE (grabber v1.22.0+ : le terrain capté à
    // CHAQUE changement, pas seulement aux frontières de tour). Révèle les jetons/auras
    // ÉPHÉMÈRES créés PUIS consommés dans un même tour (ex. Ponder de Turn to Mindfire),
    // que l'instantané par-tour rate. On surcharge, pour chaque étape, les tokens des
    // deux camps par le dernier instantané dont la position ≤ celle de l'étape. Absent
    // (vieux logs) ou journal tronqué → on garde le terrain par-tour (t.field) + le
    // plancher Runechant, aucun changement.
    const FT = (Array.isArray(GAME.fieldTimeline) && !GAME.truncated) ? GAME.fieldTimeline : [];
    if (FT.length) {
      const fieldAt = idx => { let e = null; for (let h = 0; h < FT.length; h++) { if (FT[h].pos <= idx + 1) e = FT[h]; else break; } return e; };
      steps.forEach(s => {
        const e = fieldAt(s._idx == null ? 0 : s._idx);
        if (e) { s.state.meTokens = dl(e.me || []); s.state.oppTokens = dl(e.opp || []); }
      });
    }

    // Clone superficiel des joueurs (on ne mute JAMAIS GAME.players, potentiellement
    // partagé/réutilisé ailleurs — ex. dashboard) pour y accrocher les armes créées
    // en jeu, lues par buildZone().
    const players = {
      me: Object.assign({}, GAME.players.me || {}, { createdWeapons: createdWeapons.me }),
      opp: Object.assign({}, GAME.players.opp || {}, { createdWeapons: createdWeapons.opp })
    };
    // Qui utilise une zone « soul » (Boltyn…) ? Calculé PAR CAMP : chaque joueur
    // n'a l'emplacement que s'il a LUI-MÊME une soul. Un drapeau commun à la
    // partie collait une zone vide à vie sur le plateau d'en face quand un seul
    // des deux jouait Boltyn. La grande majorité des héros n'en ont pas → aucune
    // zone parasite. Piloté par la DONNÉE captée, jamais par un nom de héros :
    // un futur héros à soul est couvert sans toucher au code.
    const soulSideUsed = sd => (GAME.turns || []).some(t => {
      const s = t.soul && t.soul[sd];
      return !!s && (((s.count || 0) > 0) || !!(s.cards && s.cards.length));
    });
    const usesSoul = { me: soulSideUsed('me'), opp: soulSideUsed('opp') };
    return { players, myName: MY, oppName: OPP, hero: HERO, steps, usesSoul, cardIds: collectCardIds(GAME) };
  }

  // ============================================================
  // RENDU
  // ============================================================
  // Les deux badges de compteur d'une tuile équipement/arme : charges (.br-counter)
  // et compteurs de blocage « -1 » (.br-counter-def). Vides par défaut, remplis (ou
  // pas) par applyEquipCounters() à chaque étape.
  function counterBadges() {
    return '<span class="br-counter" aria-hidden="true"></span>' +
      '<span class="br-counter br-counter-def" aria-hidden="true"></span>';
  }
  function gcard(side, slot, name, hero) {
    // data-equip = clé normalisée d'une pièce d'équipement (armure) : permet à
    // render() de la masquer quand elle est détruite. Le héros n'en porte pas.
    // data-slot = emplacement (head/chest/arms/legs) : render() y pose les badges
    // de compteur captés par tour — charges (Tunic 1/2/3) en haut à droite et
    // compteurs de blocage « -1 » (battleworn) en bas à droite.
    const equipped = !hero && name && name !== '—';
    const eqAttr = equipped ? ' data-equip="' + esc(norm(name)) + '"' : '';
    const slotAttr = equipped ? ' data-slot="' + esc(slot) + '"' : '';
    return '<div class="br-gcard br-' + side + ' p-' + slot + (hero ? ' br-hero' : '') + '"' + eqAttr + slotAttr + '>' +
      '<div class="br-art" data-card="' + esc(name) + '"' + (hero ? ' data-hero' : '') + '></div>' +
      (equipped ? counterBadges() : '') +
      '<div class="br-lab">' + esc(name) + '</div></div>';
  }
  // Nom court d'un héros (colonne Partie, libellés du combat, barre de lecture) :
  // « Dr. Mortimer, Blight of the Pits » → « Dr. Mortimer », « Dorinthea Ironsong »
  // → « Dorinthea ». Le nom complet reste affiché en dessous.
  function shortHero(name) {
    const s = String(name || '').trim();
    if (!s) return '?';
    if (s.indexOf(',') > 0) return s.split(',')[0].trim();
    const w = s.split(/\s+/);
    return (w.length > 1 && w[0].length <= 3) ? w.slice(0, 2).join(' ') : w[0];
  }

  // Champ d'un joueur — disposition COMPACTE en 2 rangées (cartes ~1,5× plus
  // grandes qu'avec les 3 rangées du tapis officiel) :
  //   bloc équipement 2×2 (tête, torse / bras, jambes) · arme G, HÉROS, arme D ·
  //   la MAIN dans le vide central · pitch/deck/banni/cimetière en 2×2 ;
  //   rangée côté combat : soul, arsenal (devant le héros), permanents.
  // Le placement vit dans le CSS (grid-template-areas par camp et par largeur) :
  // chaque case ne porte que son nom de zone (--a). Sur mobile la main passe sur
  // sa propre rangée, pleine largeur (côté joueur). Les IDs des emplacements
  // dynamiques sont conservés pour render().
  function buildZone(side, pl, hasSoul, handHtml) {
    const e = pl.equipment || {};
    const nm = k => (e[k] && e[k].name) || '—';
    const S = side === 'me' ? 'm' : 'o';
    const at = (area, html, cls) => '<div class="br-cell' + (cls ? ' ' + cls : '') + '" style="grid-area:' + area + '">' + html + '</div>';
    // Emplacement de zone : libellé TOUJOURS visible (vide = texte dans le cadre
    // pointillé ; rempli = étiquette « Cimetière 7 » posée sur la carte).
    const slot = (id, cls, label) => '<div class="br-slot ' + cls + '" id="br-' + id + '" data-label="' + label + '">' + label + '</div>';
    // Arme(s) : weaponL ET weaponR (main + off-hand, ex. « Arcane Lantern »), en
    // sautant les slots vides. data-equip = rawKey (nom BRUT, suffixe dual-wield
    // compris) : identifie la copie exacte — deux dagues identiques ne partagent
    // pas la même clé (une destruction n'en masque qu'une).
    const wpnTile = (it, slotK) => (it && it.name)
      ? '<div class="br-gcard br-' + side + ' br-wpn" data-equip="' + esc(rawKey(it)) + '" data-slot="' + esc(slotK) + '"><div class="br-art" data-card="' + esc(it.name) + '"></div>' + counterBadges() + '<div class="br-lab">' + esc(it.name) + '</div></div>'
      : '';
    // Armes CRÉÉES en jeu (ex. Graphene Chelicera, Arakni Orb-Weaver) : masquées
    // tant que non « nées » (br-unborn, cf. applyBornState).
    const bornTile = cw => '<div class="br-gcard br-' + side + ' br-wpn br-unborn" data-equip="' + esc(cw.key) + '" data-born="' + esc(cw.key) + '"><div class="br-art" data-card="' + esc(cw.name) + '"></div><div class="br-lab">' + esc(cw.name) + '</div></div>';
    const createdWpns = (pl.createdWeapons || []).map(bornTile).join('');
    return (
      at('head', gcard(side, 'head', nm('head'))) +
      at('chest', gcard(side, 'chest', nm('chest'))) +
      at('arms', gcard(side, 'arms', nm('arms'))) +
      at('legs', gcard(side, 'legs', nm('legs'))) +
      at('wl', wpnTile(e.weaponL, 'weaponL')) +
      at('hero', gcard(side, 'hero', pl.hero || '?', true)) +
      at('wr', '<div class="br-wpns">' + wpnTile(e.weaponR, 'weaponR') + createdWpns + '</div>', 'br-cell-start') +
      at('pitch', slot(S + 'Pitch', 'p-pitch', 'Pitch')) +
      at('deck', '<div class="br-deck p-deck" title="Deck (taille au début du tour)"><span class="br-slot-tag" id="br-' + S + 'Deck">Deck</span></div>') +
      at('grave', slot(S + 'Grave', 'p-grave', 'Cimetière')) +
      at('ban', slot(S + 'Banish', 'p-banish', 'Banni')) +
      at('ars', slot(S + 'Arsenal', 'br-arsenal', 'Arsenal')) +
      (hasSoul ? at('soul', slot(S + 'Soul', 'p-soul', 'Soul')) : '') +
      at('perm', '<div class="br-perm"><span class="br-zl">Permanents</span><div class="br-tokrow" id="br-' + (side === 'me' ? 'meTok' : 'oppTok') + '"></div></div>') +
      (handHtml ? at('hand', handHtml, 'br-handcell') : '')
    );
  }

  // Arrête la lecture automatique d'un plateau monté (démontage, changement de
  // partie, retour au tableau de bord). Sans ça, le minuteur de l'ancien montage
  // continuait sur le NOUVEAU plateau (autre partie) et levait une erreur à
  // chaque tic.
  function stopPlayback(container) {
    if (container && typeof container.__brStop === 'function') container.__brStop();
  }

  // opts.turnIndex : ouvre la Table au DÉBUT de ce tour (index dans GAME.turns)
  // → on garde le même tour en passant du Déroulé à la Table.
  function mount(container, GAME, opts) {
    if (!container || !GAME || !GAME.turns) return;
    opts = opts || {};
    stopPlayback(container);   // minuteur d'un montage précédent
    container.__brStop = null;
    const data = buildTimeline(GAME), steps = data.steps, P = data.players;
    CUR_IDS = data.cardIds || {};
    if (!steps.length) { container.innerHTML = '<div class="br-empty">Pas d\'action à rejouer pour cette partie.</div>'; return; }

    // Icônes (SVG au trait, héritent de la couleur du texte).
    const ICON = {
      restart: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 20 9 12l10-8v16z"/><path d="M5 19V5"/></svg>',
      prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
      next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
      prevTurn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m18 18-6-6 6-6"/><path d="m11 18-6-6 6-6"/></svg>',
      nextTurn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 18 6-6-6-6"/><path d="m13 18 6-6-6-6"/></svg>',
      play: '<svg viewBox="0 0 24 24" aria-hidden="true" class="br-ico-fill"><path d="M7 4v16l13-8z"/></svg>',
      pause: '<svg viewBox="0 0 24 24" aria-hidden="true" class="br-ico-fill"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
      flag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><path d="M4 22v-7"/></svg>'
    };
    // Carte « Partie » d'un joueur (colonne de droite sur PC, ligne au-dessus /
    // au-dessous de son champ sur mobile) : nom court, nom complet, PV, écart du
    // tour, main/arsenal/deck.
    const plCard = side => {
      const S = side === 'me' ? 'm' : 'o';
      return '<div class="br-pl br-' + side + '" id="br-' + S + 'Pl">' +
        '<div class="br-pl-top"><span class="br-pl-name">' + esc(shortHero(data.hero[side])) + (side === 'me' ? '<span class="br-pl-you"> · toi</span>' : '') + '</span><span class="br-pl-tag" id="br-' + S + 'Tag"></span></div>' +
        '<div class="br-pl-full">' + esc(data.hero[side]) + '</div>' +
        '<div class="br-pl-life"><span class="br-life-n" id="br-' + S + 'LifeTok">0</span><span class="br-pl-delta" id="br-' + S + 'Delta"></span></div>' +
        '<div class="br-pl-meta" id="br-' + S + 'Meta"></div>' +
      '</div>';
    };

    container.innerHTML =
      '<div class="br-wrap">' +
        '<div class="br-mat">' +
          '<div class="br-field br-opp" id="br-fOpp">' + buildZone('opp', P.opp, data.usesSoul.opp, GAME.replay ? '<div class="br-handrow br-opprow"><span class="br-zl" title="Main adverse réelle au début de chaque tour (replay officiel Talishar)">Sa main · replay</span><div class="br-hand br-opp" id="br-oppHand"></div></div>' : '') + '</div>' +
          '<div class="br-mid"><div class="br-lane" id="br-stage"></div></div>' +
          '<div class="br-field br-me br-active" id="br-fMe">' + buildZone('me', P.me, data.usesSoul.me, '<div class="br-handrow"><span class="br-zl">Ta main</span><div class="br-hand br-me" id="br-myHand"></div></div>') + '</div>' +
        '</div>' +
        '<aside class="br-panel" aria-label="Partie">' +
          plCard('opp') +
          '<div class="br-chain"><div class="br-chain-h" id="br-turnPill"> </div><div class="br-chain-list" id="br-chainList"></div></div>' +
          plCard('me') +
        '</aside>' +
        '<div class="br-player">' +
          '<div class="br-toolbar" role="group" aria-label="Contrôles de lecture">' +
            '<button class="br-tool" data-act="restart" title="Recommencer" aria-label="Recommencer">' + ICON.restart + '</button>' +
            '<button class="br-tool" data-act="prevTurn" title="Tour précédent (Maj+←)" aria-label="Tour précédent">' + ICON.prevTurn + '</button>' +
            '<button class="br-tool" data-act="prev" title="Étape précédente (←)" aria-label="Étape précédente">' + ICON.prev + '</button>' +
            '<button class="br-tool br-play" data-act="play" title="Lecture automatique" aria-label="Lecture automatique">' + ICON.play + '</button>' +
            '<button class="br-tool" data-act="next" title="Étape suivante (→)" aria-label="Étape suivante">' + ICON.next + '</button>' +
            '<button class="br-tool" data-act="nextTurn" title="Tour suivant (Maj+→)" aria-label="Tour suivant">' + ICON.nextTurn + '</button>' +
          '</div>' +
          '<div class="br-track">' +
            '<div class="br-segs" id="br-segs"></div>' +
            '<div class="br-marks" id="br-marks"></div>' +
            '<input type="range" id="br-slider" min="0" max="' + (steps.length - 1) + '" value="0" aria-label="Position dans la partie">' +
          '</div>' +
          '<div class="br-info"><span class="br-info-turn" id="br-turnLbl"> </span>' +
            '<span class="br-info-step">étape <b id="br-stepN">1</b>/<b id="br-stepTot">' + steps.length + '</b><span class="br-kbd"> · ← → · Maj : tour</span></span></div>' +
        '</div>' +
      '</div>';

    // Barre de lecture : un segment par TOUR (couleur du joueur dont c'est le
    // tour), un point aux dégâts (rouge : tu perds des PV ; vert : l'adversaire),
    // un drapeau à la fin. Positions alignées sur le pouce du curseur : la piste
    // est en retrait de la moitié du pouce, étape k à k/(N-1) de sa largeur.
    const N = steps.length, frac = k => (N > 1 ? k / (N - 1) : 0);
    const pct = v => (Math.max(0, Math.min(1, v)) * 100).toFixed(3) + '%';
    const turnGroups = [];
    steps.forEach((st0, k) => {
      const g = turnGroups[turnGroups.length - 1];
      if (g && g.turn === st0.turn) g.b = k;
      else turnGroups.push({ turn: st0.turn, a: k, b: k, side: st0.actor === 'me' ? 'me' : 'opp' });
    });
    const segLabel = g => {
      const m = /Tour\s+(\d+)/.exec(g.turn || '');
      if (!m) return /ouverture/i.test(g.turn || '') ? 'Ouv.' : '';
      return shortHero(data.hero[g.side]).replace(/^(Dr\.|Ser)\s+/, '').charAt(0) + m[1];
    };
    container.querySelector('#br-segs').innerHTML = turnGroups.map((g, gi) => {
      const l = frac(g.a - 0.5), r = frac(g.b + 0.5);
      return '<div class="br-seg br-' + g.side + '" data-g="' + gi + '" title="' + esc(g.turn) + '" style="left:' + pct(l) + ';width:' + pct(r - l) + '"><span class="br-seg-l">' + esc(segLabel(g)) + '</span></div>';
    }).join('');
    let marks = '';
    for (let k = 1; k < N; k++) {
      const v = steps[k].hit; if (v !== 'me' && v !== 'opp') continue;
      const d = steps[k].state.life[v] - steps[k - 1].state.life[v];
      const who = shortHero(data.hero[v]);
      marks += '<span class="br-mark br-mark-' + v + '" style="left:' + pct(frac(k)) + '" title="' + esc((d < 0 ? d + ' PV · ' : 'Dégâts · ') + who) + '"></span>';
    }
    const lastStage = steps[N - 1].stage;
    if (lastStage && lastStage.type === 'end') marks += '<span class="br-flag" title="' + esc(String(lastStage.big || 'Fin').replace(/^🏆\s*/, '')) + '">' + ICON.flag + '</span>';
    container.querySelector('#br-marks').innerHTML = marks;

    paintArt(container);   // équipement + héros (statique)

    const $ = s => container.querySelector(s);
    const slider = $('#br-slider'), stage = $('#br-stage');
    let i = 0, playing = false, timer = null; const prevCounts = {};

    // Libellés courts des mots-clés FaB portés par l'attaque (chaîne de combat).
    const KW_LABEL = { goAgain: 'Go again', dominate: 'Dominate', overpower: 'Overpower', piercing: 'Piercing', combo: 'Combo', wager: 'Wager', phantasm: 'Phantasm', fusion: 'Fusion', tower: 'Tower', highTide: 'High Tide', confidence: 'Confidence' };
    // Badge de puissance EFFECTIVE (buffs compris) affiché sur la carte d'attaque.
    const pwBadge = c => (c && c.power != null) ? '<span class="br-pw" title="Attaque effective (buffs compris)">' + c.power + '</span>' : '';
    const pitchAttr = c => (c && (c.cp === 1 || c.cp === 2 || c.cp === 3)) ? ' data-pitch="' + c.cp + '"' : '';
    const pcard = (c, side, lg, cls) => '<div class="br-pcard br-' + side + (lg ? ' br-lg' : '') + (cls ? ' ' + cls : '') + '" data-card="' + esc(c.nm) + '"><div class="br-art" data-card="' + esc(c.nm) + '"' + pitchAttr(c) + '></div><div class="br-nm">' + esc(c.nm) + '</div>' + pwBadge(c) + '</div>';
    const kwLine = c => (c && c.kw && c.kw.length) ? '<div class="br-kwline">' + c.kw.map(k => '<span class="br-kw">' + esc(KW_LABEL[k] || k) + '</span>').join('') + '</div>' : '';
    // Cartes défaussées PAR cette carte (ex. Golden Tipple) : petite pill façon
    // « pitch », pour montrer ce qui a quitté la main en coût/effet de jeu.
    const discardLine = d => (d && d.length) ? '<span class="br-discard-pill">🗑 défausse ' + esc(d.join(', ')) + '</span>' : '';
    // Cartes RÉVÉLÉES par cette carte (ex. Ravenous Rabble, qui révèle le dessus
    // du deck) : petite pill sous la carte, pour donner le NOM de ce qui a été vu.
    const revealLine = r => (r && r.length) ? '<span class="br-reveal-pill">👁 révèle ' + esc(r.join(', ')) + '</span>' : '';
    const SWORD = '<svg class="br-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="m13 19 6-6"/><path d="m16 16 4 4"/><path d="m19 21 2-2"/></svg>';
    const SHIELD = '<svg class="br-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
    function buildStage(s) {
      if (s.type === 'banner') return '<div class="br-banner br-' + s.side + '"><div class="br-big">' + esc(s.big) + '</div><div class="br-sub">' + esc(s.sub) + '</div></div>';
      if (s.type === 'end') return '<div class="br-banner br-end br-' + s.side + '"><div class="br-big">' + esc(s.big) + '</div><div class="br-sub">' + esc(s.sub) + '</div></div>';
      if (s.type === 'transform') return '<div class="br-banner br-transform br-' + s.side + '"><div class="br-big">' + esc(s.big) + '</div><div class="br-sub">' + esc(s.sub) + '</div></div>';
      if (s.type === 'intimidate') return '<div class="br-banner br-intimidate br-' + s.side + '"><div class="br-big">' + esc(s.big) + '</div><div class="br-sub">' + esc(s.sub) + '</div></div>';
      if (s.type === 'play') {
        // Prévention d'arcane : l'adversaire a pitché pour réduire les dégâts →
        // on montre le montant MENACÉ (buffs compris), le réel, et les cartes
        // pitchées. Visible même si tout est prévenu (dmg=0).
        const prevented = (s.threat && s.threat > (s.dmg || 0)) ? (s.threat - (s.dmg || 0)) : 0;
        const preventLine = ((s.prevent && s.prevent.length) || prevented > 0)
          ? '<div class="br-arc-prevent">🛡 ' + (s.threat ? ('menacé ' + s.threat + ' → ' + (s.dmg || 0)) : 'prévention') + (prevented > 0 ? ' (−' + prevented + ')' : '') + (s.prevent && s.prevent.length ? ' · adv pitch ' + esc(s.prevent.join(', ')) : '') + '</div>'
          : '';
        // Carte en grand + ses pastilles (regroupées : sur PC elles passent à
        // DROITE de la carte → bande de combat moins haute).
        return '<div class="br-playone br-' + s.side + '">' + pcard(s.card, s.side, true) + '<div class="br-playmeta">' + (s.act ? '<span class="br-act">⚡ activé</span>' : '') + (s.reaction ? '<span class="br-react">↩ réaction</span>' : '') + (s.token ? '<span class="br-act">✨ jeton</span>' : '') + (s.banish ? '<span class="br-react">🗑 banni</span>' : '') + (s.soul ? '<span class="br-react">📿 chargée (soul)</span>' : '') + (s.chosen ? '<span class="br-chosen">🃏 ' + esc(s.chosen) + ' choisie</span>' : '') + (s.pitch ? '<span class="br-pitch-pill">🔷 pitch ' + esc(s.pitch) + '</span>' : '') + discardLine(s.discards) + revealLine(s.reveals) + (s.dmg > 0 ? '<div class="br-verdict br-through">💥 ' + s.dmg + ' dégât' + (s.dmg > 1 ? 's' : '') + ' d\'arcane</div>' : '') + (s.hurt > 0 ? '<div class="br-verdict br-through">' + (s.loss ? '🩸 −' + s.hurt + ' PV' : '💥 ' + s.hurt + ' dégât' + (s.hurt > 1 ? 's' : '')) + '</div>' : '') + (s.heal > 0 ? '<div class="br-verdict br-heal">❤️ +' + s.heal + ' vie</div>' : '') + preventLine + '</div></div>';
      }
      if (s.type === 'clash') {
        const aw = s.atk.who === 'me' ? 'me' : 'opp';
        const dw = s.blockWho || (aw === 'me' ? 'opp' : 'me');
        // Attaque : la puissance EFFECTIVE est affichée en grand au centre → pas
        // de pastille sur la carte (copie sans power).
        const atkCard = pcard(Object.assign({}, s.atk, { power: null }), aw, false, 'br-atkcard');
        // Renforts (pumps/réactions d'attaque, ex. Jagged Edge) : petites cartes
        // à côté de l'attaque.
        const pumps = (s.pumps && s.pumps.length) ? '<div class="br-pumps"><div class="br-cardrow">' + s.pumps.map(p => pcard(p, aw)).join('') + '</div><span class="br-pumps-lbl">+ renfort</span></div>' : '';
        // Défense : vrais bloqueurs (« blocked with ») PUIS cartes jouées par le
        // défenseur pendant le combat (réactions de défense depuis l'arsenal, ex.
        // Viral Diffusion, sigils…), étiquetées « réaction ». Plus de « Non bloqué »
        // quand une réaction a défendu (la défense effective le confirme).
        const reacts = s.reactions || [];
        const defCards = s.blocks.map(b => pcard(b, dw)).join('') +
          reacts.map(r => '<div class="br-tagged">' + pcard(r, dw) + '<span class="br-tag">réaction</span></div>').join('');
        const defBody = (s.blocks.length || reacts.length) ? '<div class="br-cardrow">' + defCards + '</div>'
          : '<span class="br-noblock">' + (s.atk.def > 0 ? 'Pas de bloqueur' : 'Non bloqué') + '</span>';
        // Duel chiffré : attaque contre défense effectives (chaîne de combat).
        const hasPw = s.atk.power != null, hasDef = s.atk.def != null;
        const nums = hasPw
          ? '<div class="br-nums"><span class="br-num br-' + aw + '" title="Attaque effective (buffs compris)">' + SWORD + s.atk.power + '</span>' +
            (hasDef ? '<span class="br-vs">contre</span><span class="br-num br-' + dw + '" title="Défense effective">' + s.atk.def + SHIELD + '</span>' : '') + '</div>'
          : '';
        const mark = s.verdict === 'blocked' ? '✓ ' : s.verdict === 'interrupted' ? '⚔ ' : '💥 ';
        return '<div class="br-duel">' +
          '<div class="br-side br-atkside"><span class="br-duel-who br-' + aw + '">Attaque · ' + esc(shortHero(data.hero[aw])) + '</span>' +
            '<div class="br-atkrow">' + atkCard + pumps + '</div>' + kwLine(s.atk) + discardLine(s.atk.discards) + revealLine(s.atk.reveals) + '</div>' +
          '<div class="br-score">' + nums + '<div class="br-verdict br-' + s.verdict + '">' + mark + esc(s.result) + '</div></div>' +
          '<div class="br-side br-defside"><span class="br-duel-who br-' + dw + '">Défense · ' + esc(shortHero(data.hero[dw])) + '</span>' + defBody + '</div>' +
        '</div>';
      }
      return '';
    }
    function fillSlot(sel, label, cards, side, mode, zone) {
      const el = $(sel); if (!el) return; const n = cards ? cards.length : 0, key = sel;
      if (!n) { el.classList.remove('br-filled', 'br-clickable'); el.removeAttribute('data-zone'); el.innerHTML = ''; el.textContent = label; prevCounts[key] = 0; return; }
      el.classList.add('br-filled');
      // Une entrée peut être un simple nom (arsenal/cimetière) ou un objet
      // { nm, cp } (pitch, avec impression) → on lit le nom et l'éventuel pitch.
      const top = cards[cards.length - 1];
      const topNm = (top && typeof top === 'object') ? top.nm : top;
      const topCp = (top && typeof top === 'object' && (top.cp === 1 || top.cp === 2 || top.cp === 3)) ? top.cp : null;
      const topImg = (top && typeof top === 'object' && top.img) ? ' data-img="' + esc(top.img) + '"' : '';
      let inner = '<span class="br-slot-tag">' + label + ' ' + n + '</span>';
      inner += mode === 'back' ? '<div class="br-zcard br-back"></div>'
        : '<div class="br-zcard br-' + side + (mode === 'grave' ? ' br-grave' : '') + '"><div class="br-art" data-card="' + esc(topNm) + '"' + (topCp ? ' data-pitch="' + topCp + '"' : '') + topImg + '></div><div class="br-nm">' + esc(topNm) + '</div></div>';
      el.innerHTML = inner;
      // Zone à cartes NOMMÉES (cimetière/banni/pitch/mon arsenal) → cliquable pour
      // voir TOUT le contenu (l'arsenal adverse est face cachée « back » → non).
      if (zone && mode !== 'back') { el.classList.add('br-clickable'); el.setAttribute('data-zone', zone); el.setAttribute('data-side', side); }
      else { el.classList.remove('br-clickable'); el.removeAttribute('data-zone'); }
      if (prevCounts[key] != null && n > prevCounts[key]) { el.classList.remove('br-bump'); void el.offsetWidth; el.classList.add('br-bump'); }
      prevCounts[key] = n;
    }
    // Remplit un emplacement « soul ». Noms connus → face visible + cliquable
    // (zone 'soul' → zoneCards lit stt.meSoul/oppSoul). Sinon compte seul → dos
    // de carte + badge ×N (mode 'back', non cliquable). Vide → placeholder « Soul ».
    function fillSoul(sel, cards, count, side) {
      if (cards && cards.length) { fillSlot(sel, 'Soul', cards, side, 'grave', 'soul'); return; }
      const n = count || 0;
      if (n > 0) { const backsArr = []; for (let k = 0; k < n; k++) backsArr.push('?'); fillSlot(sel, 'Soul', backsArr, side, 'back'); }
      else fillSlot(sel, 'Soul', [], side, 'up');
    }
    function backs(el, count, emptyTxt) {
      el.innerHTML = '';
      const n = Math.min(count, 8);
      for (let k = 0; k < n; k++) { const b = document.createElement('div'); b.className = 'br-back'; el.appendChild(b); }
      if (!count) el.innerHTML = '<span class="br-handempty">' + emptyTxt + '</span>';
    }
    // Main trop large pour le vide central (6-7 cartes) : les cartes se
    // CHEVAUCHENT (éventail) au lieu de défiler hors de vue — toutes restent
    // visibles, survol/toucher pour les lire. Recalculé à chaque rendu et
    // re-disposition (la place dépend de la largeur).
    function fitHands() {
      container.querySelectorAll('.br-hand').forEach(el => {
        const cards = [...el.children].filter(c => !c.classList.contains('br-handempty'));
        cards.forEach(c => { c.style.marginLeft = ''; });
        if (cards.length < 2) return;
        const over = el.scrollWidth - el.clientWidth;
        if (over <= 0) return;
        const w = cards[0].offsetWidth || 0;
        const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
        const m = Math.min(Math.ceil(over / (cards.length - 1)) + gap, w * 0.7);
        cards.slice(1).forEach(c => { c.style.marginLeft = -Math.round(m - gap) + 'px'; });
      });
    }
    function renderHands(s) {
      const oh = $('#br-oppHand');
      if (oh) {
        // Main adverse RÉELLE (replay officiel) : face visible. Inconnue pour ce
        // tour (pas d'état) → dos de carte + compteur, comme sans replay.
        if (s.oppHandCards) {
          oh.innerHTML = '';
          if (!s.oppHandCards.length) oh.innerHTML = '<span class="br-handempty">main vide</span>';
          s.oppHandCards.forEach(c => { const cp = (c.cp === 1 || c.cp === 2 || c.cp === 3) ? c.cp : null; const d = document.createElement('div'); d.className = 'br-pcard br-opp br-inhand'; d.innerHTML = '<div class="br-art" data-card="' + esc(c.nm) + '"' + (cp ? ' data-pitch="' + cp + '"' : '') + (c.img ? ' data-img="' + esc(c.img) + '"' : '') + '></div><div class="br-nm">' + esc(c.nm) + '</div>'; oh.appendChild(d); });
        } else backs(oh, s.oppHandCount, 'main vide');
      }
      const mh = $('#br-myHand');
      if (s.meFaceUp) {
        mh.innerHTML = '';
        if (!s.meHandCards.length) { mh.innerHTML = '<span class="br-handempty">main vide</span>'; fitHands(); return; }
        const hp = s.meHandPitches || [];
        s.meHandCards.forEach((c, k) => { const cp = (hp[k] === 1 || hp[k] === 2 || hp[k] === 3) ? hp[k] : null; const d = document.createElement('div'); d.className = 'br-pcard br-me br-inhand'; d.innerHTML = '<div class="br-art" data-card="' + esc(c) + '"' + (cp ? ' data-pitch="' + cp + '"' : '') + '></div><div class="br-nm">' + esc(c) + '</div>'; mh.appendChild(d); });
      } else backs(mh, s.meHandCount, 'main vide');
      fitHands();
    }
    function applyEquipState(zoneSel, goneArr, usedArr) {
      const zone = $(zoneSel); if (!zone) return;
      const gone = goneArr || [], used = usedArr || [];
      zone.querySelectorAll('[data-equip]').forEach(el => {
        const k = el.getAttribute('data-equip'), broken = gone.indexOf(k) >= 0;
        el.classList.toggle('br-broken', broken);                       // détruit → masqué
        el.classList.toggle('br-used', !broken && used.indexOf(k) >= 0); // activé ce tour → grisé
      });
    }
    // Compteurs d'équipement captés par tour, DEUX familles jamais mélangées :
    // charges (clé « chest », badge haut-droite, Tunic 1/2/3…) et compteurs de
    // BLOCAGE (clé « chest.def », badge bas-droite, « -1 » de battleworn).
    // 0/absent → pas de badge (théâtre d'erreur : pas de fausse valeur).
    // Réversible en scrubbant, comme applyEquipState().
    function applyEquipCounters(zoneSel, ctrMap) {
      const zone = $(zoneSel); if (!zone) return;
      const m = ctrMap || {};
      const paint = (badge, v) => {
        if (!badge) return;
        if (v == null || v === 0) {
          badge.textContent = '';
          badge.classList.remove('br-counter--on', 'br-counter--neg');
        } else {
          badge.textContent = String(v);              // « 3 » (Tunic) ou « -1 » (blocage)
          badge.classList.add('br-counter--on');
          badge.classList.toggle('br-counter--neg', v < 0);
        }
      };
      zone.querySelectorAll('[data-slot]').forEach(el => {
        const slot = el.getAttribute('data-slot');
        paint(el.querySelector('.br-counter:not(.br-counter-def)'), m[slot]);
        paint(el.querySelector('.br-counter-def'), m[slot + '.def']);
      });
    }
    // Armes CRÉÉES en jeu (ex. Graphene Chelicera) : masquées (br-unborn) tant
    // qu'elles ne sont pas encore apparues à l'étape courante ; réversible en
    // scrubbant la timeline en arrière, comme applyEquipState().
    function applyBornState(zoneSel, bornArr) {
      const zone = $(zoneSel); if (!zone) return;
      const born = bornArr || [];
      zone.querySelectorAll('[data-born]').forEach(el => {
        el.classList.toggle('br-unborn', born.indexOf(el.getAttribute('data-born')) < 0);
      });
    }
    // Applique la forme courante du héros (Arakni se transforme) : nom dans le
    // panneau de vie + libellé/image de la carte-héros. paintArt() (fin de render)
    // repeint l'image de la nouvelle forme.
    function setHeroForm(side, name, fieldSel) {
      if (!name) return;
      const S = side === 'me' ? 'm' : 'o';
      const full = $('#br-' + S + 'Pl .br-pl-full');
      if (full && full.textContent !== name) full.textContent = name;
      const shortEl = $('#br-' + S + 'Pl .br-pl-name');
      if (shortEl && shortEl.firstChild && shortEl.firstChild.nodeType === 3 && shortEl.firstChild.nodeValue !== shortHero(name)) shortEl.firstChild.nodeValue = shortHero(name);
      const field = $(fieldSel); if (!field) return;
      const hero = field.querySelector('.br-hero'); if (!hero) return;
      const lab = hero.querySelector('.br-lab'); if (lab && lab.textContent !== name) lab.textContent = name;
      const art = hero.querySelector('.br-art');
      if (art && art.getAttribute('data-card') !== name) {
        art.setAttribute('data-card', name);
        delete art.dataset.painted;            // force le repaint de la nouvelle forme
        art.style.backgroundImage = ''; art.classList.remove('has-img');
        const tile = art.closest('.br-gcard'); if (tile) tile.classList.remove('br-imgok');
      }
    }
    function render(prev) {
      const s = steps[i], stt = s.state;
      stage.innerHTML = buildStage(s.stage);
      // Étape terminale (victoire) : la carte de fin occupe TOUTE la bande centrale
      // (on masque les 2 compteurs de PV latéraux, déjà repris dans son sous-titre)
      // → centrée, elle exploite l'espace à gauche et ne pousse plus le plateau à
      // droite sur mobile (cf. CSS .br-mid--end).
      const mid = container.querySelector('.br-mid');
      if (mid) mid.classList.toggle('br-mid--end', !!(s.stage && s.stage.type === 'end'));
      $('#br-mLifeTok').textContent = stt.life.me; $('#br-oLifeTok').textContent = stt.life.opp;
      // Tour courant : premier index du tour, joueur dont c'est le tour.
      let g0 = turnGroups.findIndex(g => i >= g.a && i <= g.b); if (g0 < 0) g0 = 0;
      const grp = turnGroups[g0], k0 = grp.a;
      const tm = /Tour\s+(\d+)/.exec(s.turn || '');
      const turnTitle = tm ? ('Tour ' + tm[1] + ' · ' + shortHero(data.hero[grp.side])) : (s.turn || '');
      $('#br-turnPill').textContent = turnTitle;
      // PV : écart depuis le début du tour (−3 en rouge, +2 en vert).
      ['me', 'opp'].forEach(sd => {
        const S = sd === 'me' ? 'm' : 'o';
        const d = stt.life[sd] - steps[k0].state.life[sd];
        const dEl = $('#br-' + S + 'Delta');
        dEl.textContent = d ? (d > 0 ? '+' + d : String(d).replace('-', '−')) : '';
        dEl.className = 'br-pl-delta' + (d < 0 ? ' br-neg' : d > 0 ? ' br-pos' : '');
        $('#br-' + S + 'Pl').classList.toggle('br-pl-active', grp.side === sd);
        $('#br-' + S + 'Tag').textContent = grp.side === sd ? 'joue' : '';
        const dk = stt.deck ? stt.deck[sd] : null;
        const dEl2 = $('#br-' + S + 'Deck'); if (dEl2) dEl2.textContent = dk != null ? 'Deck ' + dk : 'Deck';
      });
      const myHandN = stt.meFaceUp ? stt.meHandCards.length : stt.meHandCount;
      const metaTxt = (h, a, dk) => 'main ' + h + ' · arsenal ' + a + (dk != null ? ' · deck ' + dk : '');
      $('#br-oMeta').textContent = metaTxt(stt.oppHandCount, stt.oppArsenalCount || 0, stt.deck ? stt.deck.opp : null);
      $('#br-mMeta').textContent = metaTxt(myHandN, (stt.meArsenal || []).length, stt.deck ? stt.deck.me : null);
      // Chaîne du tour : chaque combat du tour jusqu'à l'étape courante, avec son issue.
      let links = '';
      for (let k = k0, n = 0; k <= i; k++) {
        const c = steps[k].stage; if (!c || c.type !== 'clash') continue;
        n++;
        const dv = c.atk.who === 'me' ? 'opp' : 'me';
        const lost = k > 0 ? steps[k].state.life[dv] - steps[k - 1].state.life[dv] : 0;
        // Nom (+ renforts) sur 2 lignes max, nom complet en infobulle ; la
        // puissance a sa propre pastille → jamais masquée par la coupe du nom.
        const whatTxt = c.atk.nm + (c.pumps && c.pumps.length ? ' + ' + c.pumps.map(x => x.nm).join(' + ') : '');
        const what = esc(whatTxt);
        const pw = c.atk.power != null ? '<span class="br-link-p" title="Attaque effective">' + SWORD + esc(c.atk.power) + '</span>' : '';
        const res = c.verdict === 'through' ? ('touché' + (lost < 0 ? ' · ' + String(lost).replace('-', '−') + ' PV' : ''))
          : c.verdict === 'interrupted' ? 'interrompu'
          : ('bloqué' + (c.atk.def != null ? ' · ' + c.atk.def + ' en défense' : ''));
        links += '<div class="br-link' + (k === i ? ' br-link-cur' : '') + '"><span class="br-link-n">' + n + '</span><div class="br-link-b"><span class="br-link-t" title="' + what + '">' + what + '</span><span class="br-link-r br-' + c.verdict + '">' + res + '</span></div>' + pw + '</div>';
      }
      $('#br-chainList').innerHTML = links || '<span class="br-chain-empty">Pas d\'attaque ce tour (pour l\'instant)</span>';
      container.querySelectorAll('.br-seg').forEach((el, gi) => {
        el.classList.toggle('br-seg-past', turnGroups[gi].a <= i);
        el.classList.toggle('br-seg-cur', gi === g0);
      });
      renderHands(stt);
      fillSlot('#br-mPitch', 'Pitch', stt.mePitch, 'me', 'up', 'pitch');
      fillSlot('#br-oPitch', 'Pitch', stt.oppPitch, 'opp', 'up', 'pitch');
      fillSlot('#br-mArsenal', 'Arsenal', stt.meArsenal, 'me', 'up', 'arsenal');
      if (stt.oppArsenalCards) fillSlot('#br-oArsenal', 'Arsenal', stt.oppArsenalCards, 'opp', 'up', 'arsenal');
      else fillSlot('#br-oArsenal', 'Arsenal', stt.oppArsenalCount > 0 ? ['?'] : [], 'opp', 'back');
      fillSlot('#br-mGrave', 'Cimetière', stt.meGrave, 'me', 'grave', 'grave');
      fillSlot('#br-oGrave', 'Cimetière', stt.oppGrave, 'opp', 'grave', 'grave');
      fillSlot('#br-mBanish', 'Banni', stt.meBanish, 'me', 'grave', 'banish');
      fillSlot('#br-oBanish', 'Banni', stt.oppBanish, 'opp', 'grave', 'banish');
      // Zone « soul » (Boltyn…) : si les NOMS sont connus (révélés par Talishar) →
      // carte du dessus visible + zone cliquable (voir tout). Sinon on connaît
      // seulement le NOMBRE (zone publique) → dos de carte + badge ×N, non cliquable
      // (théâtre d'erreur : on ne devine jamais une carte cachée).
      fillSoul('#br-mSoul', stt.meSoul, stt.meSoulCount, 'me');
      fillSoul('#br-oSoul', stt.oppSoul, stt.oppSoulCount, 'opp');
      // Tokens/permanents : on regroupe les exemplaires identiques en UNE tuile
      // avec un badge « ×N » (ordre de 1ʳᵉ apparition), au lieu d'empiler N
      // copies côte à côte (ex. Oscilio : plusieurs « Seismic Surge »).
      const tokHtml = (cards, side) => {
        const order = [], count = {};
        (cards || []).forEach(c => { const k = norm(c); if (count[k] == null) { count[k] = 0; order.push({ k: k, nm: c }); } count[k]++; });
        return order.map(o => '<div class="br-tok br-' + side + '" data-card="' + esc(o.nm) + '"><div class="br-art" data-card="' + esc(o.nm) + '"></div><div class="br-nm">' + esc(o.nm) + '</div>' + (count[o.k] > 1 ? '<span class="br-badge">×' + count[o.k] + '</span>' : '') + '</div>').join('');
      };
      const otk = $('#br-oppTok'); if (otk) otk.innerHTML = tokHtml(stt.oppTokens, 'opp');
      const mtk = $('#br-meTok'); if (mtk) mtk.innerHTML = tokHtml(stt.meTokens, 'me');
      // Équipements détruits : masqués à partir de l'étape courante (réversible en
      // scrubbant la timeline — on repositionne la classe selon l'état de l'étape).
      applyEquipState('#br-fMe', stt.meEquipGone, stt.meEquipUsed);
      applyEquipState('#br-fOpp', stt.oppEquipGone, stt.oppEquipUsed);
      applyBornState('#br-fMe', stt.meBorn);
      applyBornState('#br-fOpp', stt.oppBorn);
      applyEquipCounters('#br-fMe', stt.meEquipCounters);
      applyEquipCounters('#br-fOpp', stt.oppEquipCounters);
      $('#br-fMe').classList.toggle('br-active', s.actor === 'me');
      $('#br-fOpp').classList.toggle('br-active', s.actor === 'opp');
      slider.value = i; slider.style.setProperty('--pct', (steps.length > 1 ? i / (steps.length - 1) * 100 : 0) + '%');
      $('#br-stepN').textContent = i + 1; $('#br-turnLbl').textContent = turnTitle;
      container.querySelector('[data-act="prev"]').disabled = (i === 0);
      container.querySelector('[data-act="next"]').disabled = (i === steps.length - 1);
      container.querySelector('[data-act="prevTurn"]').disabled = (i === 0);
      container.querySelector('[data-act="nextTurn"]').disabled = (g0 >= turnGroups.length - 1);
      if (s.hit && prev != null && prev < i) { const el = $(s.hit === 'me' ? '#br-mLifeTok' : '#br-oLifeTok'); if (el) { el.classList.remove('br-hit'); void el.offsetWidth; el.classList.add('br-hit'); } }
      if (s.form) { setHeroForm('me', s.form.me, '#br-fMe'); setHeroForm('opp', s.form.opp, '#br-fOpp'); }
      paintArt(container);
    }
    function go(n, prev) { i = Math.max(0, Math.min(steps.length - 1, n)); render(prev); container.__brIndex = i; }
    const playBtn = $('.br-play');
    function stop() { playing = false; clearInterval(timer); timer = null; if (playBtn) { playBtn.innerHTML = ICON.play; playBtn.title = 'Lecture automatique'; } }
    function play() {
      if (i >= steps.length - 1) go(0);
      playing = true; if (playBtn) { playBtn.innerHTML = ICON.pause; playBtn.title = 'Pause'; }
      clearInterval(timer);
      timer = setInterval(() => {
        // Plateau remplacé (autre partie) ou retiré de la page : on s'arrête.
        if (container.__brStop !== stop || !playBtn.isConnected) { stop(); return; }
        if (i >= steps.length - 1) { stop(); return; }
        go(i + 1, i);
      }, 1150);
    }
    container.__brStop = stop;

    container.querySelector('[data-act="next"]').addEventListener('click', () => { stop(); go(i + 1, i); });
    container.querySelector('[data-act="prev"]').addEventListener('click', () => { stop(); go(i - 1, i); });
    container.querySelector('[data-act="restart"]').addEventListener('click', () => { stop(); go(0, null); });
    // Saut de TOUR (longues parties, ~110 étapes) : début du tour suivant, ou
    // début du tour courant (puis du précédent si on y est déjà).
    const groupAt = k => { const g = turnGroups.findIndex(x => k >= x.a && k <= x.b); return g < 0 ? 0 : g; };
    const jumpTurn = d => {
      stop();
      const g = groupAt(i);
      const tgt = d > 0 ? Math.min(turnGroups.length - 1, g + 1) : (i > turnGroups[g].a ? g : Math.max(0, g - 1));
      go(turnGroups[tgt].a, null);
    };
    container.querySelector('[data-act="prevTurn"]').addEventListener('click', () => jumpTurn(-1));
    container.querySelector('[data-act="nextTurn"]').addEventListener('click', () => jumpTurn(1));
    $('.br-play').addEventListener('click', () => { playing ? stop() : play(); });
    slider.addEventListener('input', () => { stop(); go(parseInt(slider.value, 10), i); });
    // Clavier : ← → pour reculer/avancer d'une étape (onglet Table visible, hors
    // champ de saisie et hors zoom de zone). Posé UNE fois par conteneur ; il
    // passe par container.__brNav, réaffecté à chaque montage (pas de i périmé).
    container.__brNav = { step: d => { stop(); go(i + d, i); }, turn: jumpTurn };
    if (!container.__brKeyBound) {
      container.__brKeyBound = true;
      document.addEventListener('keydown', e => {
        if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey) return;
        if (!container.offsetParent && !container.classList.contains('br-fs')) return;
        const t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;   // le curseur gère ← → lui-même
        const z = container.__brZoom; if (z && z.el && !z.el.hidden) return;
        const nav = container.__brNav; if (!nav) return;
        e.preventDefault();
        const d = e.key === 'ArrowLeft' ? -1 : 1;
        if (e.shiftKey && nav.turn) nav.turn(d); else nav.step(d);
      });
    }

    // ---- Survol : aperçu de la carte en grand (lisibilité ; desktop) ----
    // L'aperçu vit DANS le conteneur : en plein écran NATIF (requestFullscreen
    // sur #boardReplay) seul le sous-arbre du conteneur est rendu — un aperçu
    // placé ailleurs (ex. <body>) n'apparaîtrait pas. Le conteneur n'est pas
    // transformé (seul .br-wrap l'est, et l'aperçu en est un frère), donc
    // position:fixed reste relative à la fenêtre. Recréé à chaque montage
    // (container.innerHTML l'a effacé) ; les écouteurs sont posés une seule fois
    // et retrouvent l'aperçu courant dynamiquement (pas de closure périmée).
    container.querySelectorAll('.br-preview').forEach(e => e.remove());   // pas de doublon résiduel
    const preview = document.createElement('div');
    preview.className = 'br-preview';
    container.appendChild(preview);
    const PW = 224, PH = 313;
    function showPreview(tile) {
      const pv = container.querySelector('.br-preview'); if (!pv) return;
      const art = tile.matches('.br-art') ? tile : tile.querySelector('.br-art');
      if (!art || !art.classList.contains('has-img') || !art.style.backgroundImage) return;
      pv.style.backgroundImage = art.style.backgroundImage;
      const r = tile.getBoundingClientRect();
      let left = r.left + r.width / 2 - PW / 2;
      let top = r.top - PH - 10;
      if (top < 8) top = Math.min(r.bottom + 10, window.innerHeight - PH - 8);
      left = Math.max(8, Math.min(left, window.innerWidth - PW - 8));
      pv.style.left = left + 'px';
      pv.style.top = Math.max(8, top) + 'px';
      pv.classList.add('show');
    }
    // Toucher (téléphone, tablette) : pas de survol → un TAP sur une carte
    // l'affiche en GRAND au centre (.br-touch) ; le tap suivant, n'importe où,
    // la ferme. Les zones (cimetière, banni…) gardent leur liste au tap.
    function showTouchPreview(tile) {
      const pv = container.querySelector('.br-preview'); if (!pv) return false;
      const art = tile.matches('.br-art') ? tile : tile.querySelector('.br-art');
      if (!art || !art.classList.contains('has-img') || !art.style.backgroundImage) return false;
      pv.style.backgroundImage = art.style.backgroundImage;
      pv.style.left = ''; pv.style.top = '';
      pv.classList.add('show', 'br-touch');
      return true;
    }
    if (!container.__brHoverBound) {
      container.__brHoverBound = true;
      let lastPtr = 'mouse';
      container.addEventListener('pointerdown', e => { lastPtr = e.pointerType || 'mouse'; }, true);
      container.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') lastPtr = 'mouse'; });
      container.addEventListener('click', e => {
        const pv = container.querySelector('.br-preview');
        if (pv && pv.classList.contains('br-touch')) { pv.classList.remove('show', 'br-touch'); e.stopPropagation(); return; }
        if (lastPtr === 'mouse') return;
        if (e.target.closest('.br-slot.br-clickable, button, input')) return;   // zones : liste ; contrôles
        const t = e.target.closest('[data-card]');
        if (t && showTouchPreview(t)) e.stopPropagation();
      }, true);
      container.addEventListener('mouseover', e => { if (lastPtr !== 'mouse') return; const t = e.target.closest('[data-card]'); if (t) showPreview(t); });
      container.addEventListener('mouseout', e => { const t = e.target.closest('[data-card]'); if (t) { const pv = container.querySelector('.br-preview'); if (pv && !pv.classList.contains('br-touch')) pv.classList.remove('show'); } });
      // Aperçu tactile ouvert : le tap suivant, où qu'il soit, le ferme.
      document.addEventListener('click', e => {
        const pv = container.querySelector('.br-preview');
        if (pv && pv.classList.contains('br-touch') && !container.contains(e.target)) pv.classList.remove('show', 'br-touch');
      }, true);
    }

    // ---- Clic sur une zone (Cimetière / Banni / Pitch / Arsenal) : overlay qui
    // liste TOUTES les cartes de la zone à l'étape courante (les emplacements ne
    // montrent que la carte du dessus + « ×N »). L'overlay vit DANS le conteneur
    // (comme l'aperçu) pour survivre au plein écran natif. Les écouteurs sont
    // posés une seule fois et passent par container.__brZoom, réaffecté à chaque
    // montage, pour ne jamais lire un `steps`/`i` périmé d'un montage précédent.
    container.querySelectorAll('.br-zoom').forEach(e => e.remove());
    const zoom = document.createElement('div');
    zoom.className = 'br-zoom';
    zoom.hidden = true;
    container.appendChild(zoom);
    const ZONE_LABEL = { grave: 'Cimetière', banish: 'Banni', pitch: 'Pitch', arsenal: 'Arsenal', soul: 'Soul' };
    // zone+side → tableau d'état de l'étape courante (meGrave, oppBanish, mePitch…).
    const zoneCards = (zone, side) => {
      const stt = steps[i].state;
      const arr = (side === 'opp' && zone === 'arsenal') ? (stt.oppArsenalCards || [])
        : (stt[side + zone.charAt(0).toUpperCase() + zone.slice(1)] || []);
      return arr.map(c => (c && typeof c === 'object') ? { nm: c.nm, cp: c.cp } : { nm: c });
    };
    function openZoom(zone, side) {
      const cards = zoneCards(zone, side);
      if (!cards.length) { zoom.hidden = true; return; }
      const who = side === 'me' ? data.hero.me : data.hero.opp;
      const grave = (zone === 'grave' || zone === 'banish');
      // Doublons regroupés en « ×N » (ordre de 1re apparition), comme les jetons.
      const order = [], grp = {};
      cards.forEach(c => { const k = norm(c.nm) + '#' + (c.cp || ''); if (grp[k] == null) { grp[k] = order.length; order.push({ nm: c.nm, cp: c.cp, n: 0 }); } order[grp[k]].n++; });
      const tiles = order.map(o => '<div class="br-zcard br-' + side + (grave ? ' br-grave' : '') + '" data-card="' + esc(o.nm) + '"><div class="br-art" data-card="' + esc(o.nm) + '"' + ((o.cp === 1 || o.cp === 2 || o.cp === 3) ? ' data-pitch="' + o.cp + '"' : '') + '></div><div class="br-nm">' + esc(o.nm) + '</div>' + (o.n > 1 ? '<span class="br-badge">×' + o.n + '</span>' : '') + '</div>').join('');
      zoom.innerHTML = '<div class="br-zoom-panel"><div class="br-zoom-head"><span class="br-zoom-title">' + esc(ZONE_LABEL[zone] || zone) + ' · ' + esc(who) + ' · ' + cards.length + ' carte' + (cards.length > 1 ? 's' : '') + '</span><button class="br-zoom-close" type="button" aria-label="Fermer">✕</button></div><div class="br-zoom-grid">' + tiles + '</div></div>';
      zoom.hidden = false;
      paintArt(container);
    }
    function closeZoom() { zoom.hidden = true; zoom.innerHTML = ''; }
    container.__brZoom = { open: openZoom, close: closeZoom, el: zoom };
    if (!container.__brZoomBound) {
      container.__brZoomBound = true;
      container.addEventListener('click', e => {
        const z = container.__brZoom; if (!z) return;
        const slot = e.target.closest('.br-slot.br-clickable');
        if (slot && container.contains(slot)) { z.open(slot.getAttribute('data-zone'), slot.getAttribute('data-side')); return; }
        // Clic sur la croix ou hors de la grille (fond) → fermeture.
        if (e.target.closest('.br-zoom-close') || (e.target.classList && e.target.classList.contains('br-zoom'))) z.close();
      });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') { const z = container.__brZoom; if (z) z.close(); } });
    }

    // ---- Hauteur du stage figée : sinon la « carte d'action » change de taille
    // d'une étape à l'autre (bannière courte vs carte jouée haute vs combat) et
    // fait sauter la mise en page — sur mobile les boutons au-dessus finissaient
    // hors écran. On mesure le contenu le plus haut parmi TOUTES les étapes (les
    // dimensions sont fixées par le CSS, indépendamment du chargement des images)
    // et on fige cette hauteur. Recalculé si la largeur change (rotation, bascule
    // mobile/desktop) car le passage à la ligne des cartes dépend de la largeur.
    function stabilizeStage() {
      if (!stage.offsetParent) return;             // onglet caché → pas de layout fiable
      // Sur desktop, la piste est bornée à la LARGEUR du plus grand contenu pour
      // que les PV (à sa gauche) restent collés au combat au lieu de flotter au
      // bord ; sur mobile elle remplit l'espace restant (flex) → largeur libre.
      const wide = !!(window.matchMedia && window.matchMedia('(min-width: 900px)').matches);
      // L'étape TERMINALE masque la colonne PV (.br-mid--end) → la piste y est
      // plus large, donc les passages à la ligne y sont différents. Si on mesure
      // toutes les étapes avec cette classe active (rotation de l'écran alors
      // qu'on est sur la dernière étape), les hauteurs sont sous-estimées et le
      // contenu est rogné en revenant en arrière. On mesure donc TOUJOURS dans
      // la géométrie « étape normale » ; le render(null) final repose la classe
      // selon l'étape courante.
      const midEl = container.querySelector('.br-mid');
      if (midEl) midEl.classList.remove('br-mid--end');
      const savedH = stage.style.height, savedMin = stage.style.minHeight;
      stage.style.height = 'auto'; stage.style.minHeight = '0'; stage.style.width = 'auto';
      let maxH = 0, maxW = 0;
      for (const s of steps) { stage.innerHTML = buildStage(s.stage); if (stage.offsetHeight > maxH) maxH = stage.offsetHeight; if (stage.offsetWidth > maxW) maxW = stage.offsetWidth; }
      if (!maxH) { stage.style.height = savedH; stage.style.minHeight = savedMin; stage.style.width = ''; render(null); return; }
      stage.style.minHeight = '0';
      // PLAFOND (mobile) : une seule étape exceptionnellement haute (gros combat
      // avec beaucoup de blocs) ne doit pas réserver un centre géant qui gâche
      // l'espace sur les étapes courantes (bannières/plays) et écrase le plateau.
      // On borne la hauteur figée à une fraction de la fenêtre ; la rare étape
      // plus haute défile alors à l'intérieur (overflow). Desktop : pas de
      // plafond (la place verticale y est suffisante).
      const cap = wide ? maxH : Math.min(maxH, Math.round(window.innerHeight * 0.40));
      stage.style.height = cap + 'px';
      stage.style.overflowY = cap < maxH ? 'auto' : '';
      stage.style.width = '';                      // la piste remplit la bande (plus de PV à coller à sa gauche)
      render(null);                                // ré-affiche l'étape courante dans la boîte figée
    }

    // ---- Ajustement à l'écran : on met TOUT le plateau à l'échelle pour qu'il
    // tienne dans la fenêtre (fini le zoom manuel). Le contenu vertical (2 mains
    // + 2 champs + combat + timeline) est trop dense pour tenir en réduisant
    // seulement les cartes ; on applique donc une échelle globale (comme un zoom
    // navigateur) — l'aperçu au survol reste pour lire une carte en détail.
    function fitBoard() {
      const wrap = container.querySelector('.br-wrap');
      if (!wrap || !wrap.offsetParent) return;
      const fs = container.classList.contains('br-fs');   // plein écran → toute la fenêtre
      wrap.style.transform = ''; wrap.style.marginRight = ''; wrap.style.marginBottom = ''; wrap.style.width = ''; container.style.height = '';   // remise à zéro pour mesurer
      // On prend l'EMPREINTE RÉELLE du contenu (scrollWidth/Height) et pas juste
      // offsetWidth : sur mobile la table peut être plus large que son cadre
      // (sinon, en plein écran, l'arsenal de droite était rogné).
      let natW = Math.max(wrap.offsetWidth, wrap.scrollWidth);
      let natH = Math.max(wrap.offsetHeight, wrap.scrollHeight);
      if (!natW || !natH) return;
      // On VERROUILLE la largeur mesurée : sinon la marge droite négative (ci-
      // dessous, qui retire le fantôme de transform) ré-élargit un wrap en largeur
      // auto (auto = conteneur − marges → +416px), le contenu se re-dispose plus
      // large et DÉBORDE une fois mis à l'échelle (bug PC/plein écran). Largeur
      // figée → la marge négative ne fait que retirer le fantôme, sans élargir.
      wrap.style.width = natW + 'px';
      const top = fs ? 0 : container.getBoundingClientRect().top;
      const availH = (fs ? window.innerHeight : window.innerHeight - top) - 12;
      // Largeur dispo = largeur de CONTENU (on retire le padding du conteneur,
      // ex. 6px en plein écran) → le plateau remplit pile la zone sans déborder.
      const _cs = window.getComputedStyle(container);
      const availW = container.clientWidth - (parseFloat(_cs.paddingLeft) || 0) - (parseFloat(_cs.paddingRight) || 0);
      const wide = !!(window.matchMedia && window.matchMedia('(min-width: 900px)').matches);
      let scale;
      if (wide) {
        // PC (fenêtré ET plein écran) : le plateau est FLUIDE en largeur mais de
        // hauteur fixe (rangées de tuiles de 56px) → sur un grand écran il
        // s'étalait en largeur avec des cartes minuscules. On le ZOOME pour qu'il
        // remplisse la HAUTEUR de l'écran : disposé sur une largeur réduite
        // d'autant (availW / k), puis mis à l'échelle ×k → pleine largeur, cartes,
        // textes et chaîne agrandis ensemble. Hauteur visée : l'écran entier en plein écran (en
        // fenêtré, ce qui reste sous l'en-tête de la page).
        // Fenêtré : jamais plus petit qu'avant (k ≥ 1). Bornes : ZOOM_MAX, et la
        // largeur incompressible du contenu (re-mesurée après re-disposition).
        // Le tapis se comprime en largeur (colonne minmax(0,1fr)) au lieu de
        // déborder de son cadre : sous ~960px de mise en page, ses zones se
        // chevauchent sans que la largeur mesurée le montre → plancher + contrôle
        // des débordements (seulement s'il n'y en avait pas en pleine largeur).
        const ZOOM_MAX = 2.2, MIN_LAYOUT_W = 960;
        // Hauteur visée : plein écran = la fenêtre ; fenêtré = ce qui reste SOUS
        // l'en-tête de la page (position du plateau page remontée en haut) → la
        // barre de lecture reste visible à l'ouverture, sans défiler.
        const docTop = container.getBoundingClientRect().top + (window.scrollY || window.pageYOffset || 0);
        const fullH = fs ? window.innerHeight - 12 : window.innerHeight - docTop - 12;
        const lo = fs ? 0 : 1;
        const ovf = () => [...wrap.querySelectorAll('.br-mat, .br-field, .br-lane')].some(e => e.scrollWidth > e.clientWidth + 2);
        const ovf0 = ovf();
        let k = Math.max(lo, Math.min(fullH / natH, ZOOM_MAX, availW / MIN_LAYOUT_W));
        for (let pass = 0; pass < 8; pass++) {
          wrap.style.width = Math.floor(availW / k) + 'px';
          natW = Math.max(wrap.offsetWidth, wrap.scrollWidth);
          natH = Math.max(wrap.offsetHeight, wrap.scrollHeight);
          const kFit = Math.min(availW / natW, fullH / natH);   // ce qui tient VRAIMENT une fois re-disposé
          let next = Math.min(k, fs ? kFit : Math.max(Math.min(1, availW / natW), kFit));
          if (k > 1 && !ovf0 && ovf()) next = Math.min(next, Math.max(1, k * 0.92));
          if (next >= k - 0.005) break;
          k = next;
        }
        wrap.style.width = natW + 'px';
        scale = k;
      } else {
        // Mobile (fenêtré) : on remplit la LARGEUR, quitte à défiler un peu
        // verticalement — dépendre de la hauteur rendait le plateau étroit à
        // l'ouverture (barre d'adresse visible), puis pleine largeur après un
        // scroll. SEUL le plein écran cale aussi sur la hauteur (tout tient,
        // centré).
        scale = fs ? Math.min(availW / natW, availH / natH, 1) : Math.min(availW / natW, 1);
      }
      const sw = natW * scale, sh = natH * scale;
      const dx = Math.max(0, (availW - sw) / 2);
      // Plein écran : on centre aussi VERTICALEMENT (on exploite l'espace en bas).
      // Hors plein écran : calé en haut (dy=0) — le plateau tient déjà dans la zone.
      const dy = fs ? Math.max(0, (availH - sh) / 2) : 0;
      wrap.style.transformOrigin = 'top left';
      wrap.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + scale + ')';
      // transform NE change PAS la taille de LAYOUT : le conteneur verrait sinon
      // une largeur/hauteur « fantôme » (= taille NON réduite) → barre de scroll
      // horizontale en plein écran + flux vertical faux. On retire cet espace
      // fantôme par des marges négatives : l'empreinte de layout = taille VISIBLE.
      wrap.style.marginRight = Math.round(sw - natW) + 'px';
      wrap.style.marginBottom = Math.round(sh - natH) + 'px';
    }
    // Ordre : figer la piste (hauteur stable), PUIS mettre à l'échelle l'ensemble.
    // Libellé de tour (« D2 ») masqué s'il ne tient pas dans son segment (tour
    // d'une seule étape) : sinon les libellés voisins se chevauchent (« OuA1 »).
    function fitSegLabels() {
      container.querySelectorAll('.br-seg-l').forEach(l => { l.style.visibility = ''; if (l.scrollWidth > l.clientWidth + 1) l.style.visibility = 'hidden'; });
    }
    function relayout() { const w = container.querySelector('.br-wrap'); if (w) w.style.transform = ''; stabilizeStage(); fitBoard(); fitHands(); fitSegLabels(); }

    if (window.ResizeObserver) {
      let raf = 0, lastW = -1;
      const ro = new ResizeObserver(() => {
        // Ne réagir qu'aux changements de LARGEUR : figer le stage change la
        // hauteur du conteneur, ce qui re-déclencherait l'observateur en boucle.
        const w = Math.round(container.clientWidth);
        if (w === lastW) return;
        lastW = w;
        if (raf) return;
        raf = requestAnimationFrame(() => { raf = 0; relayout(); });
      });
      ro.observe(container);
    }
    // Changements de hauteur du viewport (rotation, barre d'URL mobile, fenêtre) :
    let rraf = 0;
    window.addEventListener('resize', () => { if (rraf) return; rraf = requestAnimationFrame(() => { rraf = 0; relayout(); }); });

    // ---- Plein écran : agrandit le plateau pour la lisibilité (PC + mobile) ----
    // On combine l'API Fullscreen native (quand dispo : masque la barre du
    // navigateur) avec un repli CSS (.br-fs = position:fixed) qui, lui, marche
    // partout (dont iOS). Dans les deux cas fitBoard récupère toute la fenêtre.
    const fsBtn = document.createElement('button');
    fsBtn.className = 'br-tool br-fsbtn'; fsBtn.type = 'button';
    fsBtn.title = 'Plein écran'; fsBtn.setAttribute('aria-label', 'Plein écran');
    const FS_ON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
    const FS_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
    fsBtn.innerHTML = FS_ON;
    $('.br-player').appendChild(fsBtn);   // dans la barre de lecture
    const inFs = () => container.classList.contains('br-fs');
    function paintFsBtn() { const on = inFs(); fsBtn.innerHTML = on ? FS_OFF : FS_ON; fsBtn.title = on ? 'Quitter le plein écran' : 'Plein écran'; fsBtn.setAttribute('aria-pressed', on); }
    function setFs(on) { container.classList.toggle('br-fs', on); paintFsBtn(); requestAnimationFrame(relayout); }
    function toggleFs() {
      if (!inFs()) {
        setFs(true);
        const req = container.requestFullscreen || container.webkitRequestFullscreen;
        if (req) { try { const r = req.call(container); if (r && r.catch) r.catch(() => {}); } catch (e) { /* repli CSS */ } }
      } else {
        setFs(false);
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if ((document.fullscreenElement || document.webkitFullscreenElement) && exit) { try { exit.call(document); } catch (e) { /* ignore */ } }
      }
    }
    fsBtn.addEventListener('click', toggleFs);
    // Sortie du plein écran natif (Échap, geste système) → on retire aussi la classe.
    const onFsChange = () => { if (!(document.fullscreenElement || document.webkitFullscreenElement) && inFs()) container.classList.remove('br-fs'); paintFsBtn(); requestAnimationFrame(relayout); };
    const onKey = e => { if (e.key === 'Escape' && inFs() && !(document.fullscreenElement || document.webkitFullscreenElement)) setFs(false); };
    // On nettoie les écouteurs du montage précédent (le plateau est reconstruit à
    // chaque partie ouverte) pour ne pas les empiler.
    if (container.__brFsCleanup) container.__brFsCleanup();
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('keydown', onKey);
    container.__brFsCleanup = () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('keydown', onKey);
    };

    // Tour demandé (synchro Déroulé → Table) : 1ʳᵉ étape de ce tour (ou du
    // suivant qui en a une). Tour d'ouverture / sans demande → début de partie.
    container.__brTurn = () => (steps[i] && steps[i].ti != null ? steps[i].ti : 0);
    container.__brGoTurn = ti => { stop(); go(ti > 0 ? startStepForTurn(steps, ti) : 0, null); };
    go(opts.turnIndex > 0 ? startStepForTurn(steps, opts.turnIndex) : 0, null);
    relayout();
  }

  // Index de la 1ʳᵉ étape du tour ti (ou du premier tour suivant qui a des
  // étapes ; à défaut la dernière). Pur → testé en Node.
  function startStepForTurn(steps, ti) {
    for (let k = 0; k < steps.length; k++) if (steps[k].ti != null && steps[k].ti >= ti) return k;
    return Math.max(0, steps.length - 1);
  }
  // Tour (index dans GAME.turns) de l'étape affichée par la Table montée.
  function currentTurn(container) { return container && typeof container.__brTurn === 'function' ? container.__brTurn() : null; }
  // Place la Table montée au début du tour ti (sans la reconstruire).
  function goTurn(container, ti) { if (container && typeof container.__brGoTurn === 'function') container.__brGoTurn(ti); }

  root.BoardReplay = { mount, stop: stopPlayback, buildTimeline, pickCardId, collectCardIds, startStepForTurn, currentTurn, goTurn };
  if (typeof module === 'object' && module.exports) module.exports = root.BoardReplay;
})(typeof self !== 'undefined' ? self : this);

/* ============================================================
 * Résolution d'images de cartes (goagain.dev) — module partagé
 * ------------------------------------------------------------
 * Extrait du viewer standalone (inchangé sur le fond). Utilisé à
 * la fois par le replay (visuels de cartes/héros/équipement) et
 * par le dashboard (avatars de héros des matchups).
 *
 * Cache local (localStorage) pour ne pas re-questionner l'API à
 * chaque rendu — les métadonnées d'une carte ne changent pas.
 * ============================================================ */
(function (root) {
  'use strict';

  // Hôtes d'images MORTS que goagain renvoie encore (constaté le 02/12/2026) :
  // l'ancien CDN CloudFront de Legend Story n'a plus d'enregistrement DNS et son
  // bucket S3 répond 403. Leurs URL « existent » mais ne chargent pas → fond vide
  // (surtout les full-arts Marvel « -MV_BACK » des héros). On les ignore partout.
  const DEAD_IMG_HOST = /^https?:\/\/(d2wlb52bya4y8z|dhhim4ltzu1pj)\.cloudfront\.net\//i;
  const isLiveUrl = u => typeof u === 'string' && !DEAD_IMG_HOST.test(u);

  const cardMetaCache = (function () {
    let c = {};
    // V3 : la V2 contenait des images d'une AUTRE carte (ancien « dernier recours »)
    // et des métas vides mémorisées pendant une panne de goagain → repart de zéro.
    try { localStorage.removeItem('fabCardMetaCacheV2'); } catch (e) {}
    try { c = JSON.parse(localStorage.getItem('fabCardMetaCacheV3') || '{}') || {}; }
    catch (e) { return {}; }
    // Purge des entrées mémorisées avec une URL morte → nouvelle résolution.
    for (const k of Object.keys(c)) { if (c[k] && c[k].image && !isLiveUrl(c[k].image)) delete c[k]; }
    return c;
  })();
  function saveMetaCache() {
    try { localStorage.setItem('fabCardMetaCacheV3', JSON.stringify(cardMetaCache)); } catch (e) {}
  }

  function findImageUrl(obj, depth) {
    depth = depth || 0;
    if (!obj || depth > 5) return null;
    if (typeof obj === 'string') {
      if (/^https?:\/\//.test(obj) && /\.(png|jpe?g|webp|avif)(\?.*)?$/i.test(obj) && isLiveUrl(obj)) return obj;
      return null;
    }
    if (Array.isArray(obj)) { for (const it of obj) { const r = findImageUrl(it, depth + 1); if (r) return r; } return null; }
    if (typeof obj === 'object') {
      const keys = Object.keys(obj);
      const priority = keys.filter(k => /image|img|art|photo|picture|thumbnail/i.test(k));
      for (const k of priority) { const r = findImageUrl(obj[k], depth + 1); if (r) return r; }
      for (const k of keys) { if (priority.includes(k)) continue; const r = findImageUrl(obj[k], depth + 1); if (r) return r; }
    }
    return null;
  }

  // Cherche l'image FULL ART des Marvel : c'est la face « _BACK » d'une
  // impression « -MV » (ex. ROS254-MV_BACK.png), la pleine illustration sans
  // cadre. On accepte aussi le tag art_variations « FA » quand il est présent.
  function findFullArtImageUrl(obj, depth) {
    depth = depth || 0;
    if (!obj || depth > 6) return null;
    if (Array.isArray(obj)) {
      for (const it of obj) { const r = findFullArtImageUrl(it, depth + 1); if (r) return r; }
      return null;
    }
    if (typeof obj === 'object') {
      const av = obj.art_variations;
      const isFA = Array.isArray(av) && av.some(v => /^fa$|full/i.test(String(v)));
      const url = obj.image_url || obj.image || null;
      if (isLiveUrl(url)) {
        const file = url.split('/').pop() || '';
        // La pleine illustration est la FACE ARRIÈRE (_BACK) d'une Marvel (-MV).
        // NB : sur les sets récents (OMN), l'avant ET l'arrière sont tagués FA,
        // et l'avant vient en premier — on exige donc explicitement « _BACK ».
        if (/_BACK/i.test(file) && (/-MV/i.test(file) || isFA)) return url;
      }
      for (const k of Object.keys(obj)) { const r = findFullArtImageUrl(obj[k], depth + 1); if (r) return r; }
    }
    return null;
  }

  // Cherche l'image de la version « Marvel » (full-art premium). Sur le CDN
  // fabmaster, ces impressions ont un nom de fichier suffixé « -MV » (ex.
  // ROS254-MV.png) ; on écarte les dos de carte (« _BACK »). Renvoie la 1re
  // face avant Marvel trouvée, sinon null.
  function findMarvelImageUrl(obj, depth) {
    depth = depth || 0;
    if (!obj || depth > 6) return null;
    if (Array.isArray(obj)) {
      for (const it of obj) { const r = findMarvelImageUrl(it, depth + 1); if (r) return r; }
      return null;
    }
    if (typeof obj === 'object') {
      const url = obj.image_url || obj.image || null;
      if (isLiveUrl(url)) {
        const file = url.split('/').pop() || '';
        if (/-MV(\.|_|$)/i.test(file) && !/_BACK/i.test(file)) return url;   // face avant Marvel
      }
      for (const k of Object.keys(obj)) { const r = findMarvelImageUrl(obj[k], depth + 1); if (r) return r; }
    }
    return null;
  }

  const EQUIPMENT_RE = /\bequipment\b|\bhead\b|\bchest\b|\barms?\b|\blegs?\b|\boff-?hand\b|\bweapon\b/i;
  function findCardTypeInfo(obj, depth) {
    depth = depth || 0;
    if (!obj || depth > 5) return { isEquipment: false, label: null };
    if (typeof obj === 'object' && !Array.isArray(obj)) {
      const typeKeys = Object.keys(obj).filter(k => /^(type|types|category|categories|class|classes|slot)$/i.test(k));
      for (const k of typeKeys) {
        const v = obj[k];
        const asText = Array.isArray(v) ? v.join(' ') : String(v || '');
        if (EQUIPMENT_RE.test(asText)) return { isEquipment: true, label: asText };
      }
      for (const k of Object.keys(obj)) {
        if (typeKeys.includes(k)) continue;
        const r = findCardTypeInfo(obj[k], depth + 1);
        if (r.isEquipment) return r;
      }
    }
    if (Array.isArray(obj)) { for (const it of obj) { const r = findCardTypeInfo(it, depth + 1); if (r.isEquipment) return r; } }
    return { isEquipment: false, label: null };
  }

  // pitch (optionnel) = 1 (rouge) / 2 (jaune) / 3 (bleu). Beaucoup de cartes
  // existent en 3 impressions de MÊME nom : sans le pitch on renvoyait toujours
  // la 1re (rouge). Fourni, on choisit l'impression dont le pitch correspond.
  function cardPitch(c) {
    const v = (c && (c.pitch != null ? c.pitch : (c.pitchValue != null ? c.pitchValue : c.pitch_value)));
    const n = Number(v);
    return isFinite(n) ? n : null;
  }
  async function resolveCardMeta(name, pitch) {
    if (!name) return { image: null, isEquipment: false };
    pitch = (pitch === 1 || pitch === 2 || pitch === 3) ? pitch : null;
    // Clé de cache distincte par pitch → les 3 couleurs coexistent sans s'écraser.
    const cacheKey = pitch ? (name + '#p' + pitch) : name;
    if (cardMetaCache[cacheKey]) return cardMetaCache[cacheKey];
    const strip = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');   // ignore ponctuation/espaces/casse
    const target = strip(name);
    // Panne réseau / HTTP : on le note → résultat NON mis en cache (sinon une
    // panne passagère de goagain laisserait la carte sans image pour toujours).
    let netError = false;
    const query = async q => {
      try {
        const res = await fetch('https://api.goagain.dev/v1/cards?name=' + encodeURIComponent(q) + '&limit=30');
        if (!res.ok) { netError = true; return []; }
        const json = await res.json();
        return json.data || json.cards || json.results || [];
      } catch (e) { netError = true; return []; }
    };
    // Correspondance EXACTE (ponctuation ignorée). Si un pitch est demandé et
    // qu'une impression de ce pitch existe, on la privilégie ; sinon on retombe
    // sur la 1re impression du bon nom (comportement historique).
    const exact = list => {
      const matches = list.filter(c => strip(c.name) === target);
      if (!matches.length) return null;
      if (pitch) { const byPitch = matches.find(c => cardPitch(c) === pitch); if (byPitch) return byPitch; }
      return matches[0];
    };
    try {
      // Le grabber perd parfois la ponctuation du nom (« Fyendal's Spring Tunic »
      // stocké « Fyendals Spring Tunic », « Scorpio, Comet Tail » → « Scorpio
      // Comet Tail »). On cherche donc une correspondance EXACTE (ponctuation
      // ignorée) via plusieurs requêtes : nom brut, variante possessive (apostrophe
      // restituée), variante tiret→espace (« Under the Trap-Door » → « Under the
      // Trap Door » — la recherche goagain elle-même est sensible au tiret), puis
      // 1er mot seul. On n'accepte JAMAIS une carte proche mais différente : mieux vaut
      // pas d'image qu'une mauvaise.
      const firstList = await query(name);
      let best = exact(firstList);
      if (!best) {
        const variants = [];
        const poss = name.replace(/^(\S+?)s(\b)/, "$1's$2");     // Fyendals → Fyendal's
        if (poss !== name) variants.push(poss);
        // Ponctuation retirée : la recherche goagain est sensible aux caractères
        // spéciaux (« Booze! » → 0 résultat). On retente avec le nom nettoyé
        // (« Booze »). La comparaison exact() ignore déjà la ponctuation → pas de
        // faux positif (on n'accepte qu'un nom identique une fois strippé).
        const noPunct = name.replace(/[^A-Za-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        if (noPunct && noPunct !== name) variants.push(noPunct);
        if (/-/.test(name)) variants.push(name.replace(/-/g, ' '));       // Trap-Door → Trap Door
        const base = name.split(/[\s,]+/)[0];                     // Scorpio, Volzar, Fyendal…
        if (base && strip(base) !== target) variants.push(base);
        for (const v of variants) { best = exact(await query(v)); if (best) break; }
      }
      // Pas de correspondance exacte → PAS d'image (jamais « la 1re carte venue » :
      // Olé! s'affichait comme Azalea, T-Bone comme Cast Bones). L'appelant se
      // replie sur le CDN Talishar ou sur le nom.
      const image = best ? findImageUrl(best) : null;
      const typeInfo = best ? findCardTypeInfo(best) : { isEquipment: false, label: null };
      const meta = { image: image || null, isEquipment: typeInfo.isEquipment, typeLabel: typeInfo.label };
      if (best || !netError) { cardMetaCache[cacheKey] = meta; saveMetaCache(); }
      return meta;
    } catch (e) {
      console.warn('[images] métadonnées introuvables pour', name, e);
      return { image: null, isEquipment: false, typeLabel: null };   // pas de cache : on réessaiera
    }
  }
  async function resolveCardImage(name, pitch) { return (await resolveCardMeta(name, pitch)).image; }

  // Image de héros pour le carrousel/avatars : privilégie la version « Marvel »
  // (full-art) si l'API en renvoie une, sinon l'illustration standard, sinon la
  // carte du CDN Talishar (héros absents de goagain : Dr. Mortimer, Zane…). Cache dédié.
  // Version de cache : à bumper quand la logique de choix d'image héros change,
  // pour invalider les entrées mémorisées dans le navigateur.
  const HERO_IMG_CACHE_V = 'fa8';
  const TALISHAR_IMG = 'https://images.talishar.net/public/cardimages/english/';
  // Identifiant Talishar d'un héros à partir de son nom : minuscules, accents et
  // ponctuation retirés, espaces → « _ » (« Dr. Mortimer, Blight of the Pits » →
  // dr_mortimer_blight_of_the_pits, « Jarl Vetreiði » → jarl_vetreidi, « Dash I/O » → dash_io).
  function talisharHeroId(name) {
    const id = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/ð/gi, 'd').replace(/æ/gi, 'ae').toLowerCase()
      .replace(/[^a-z0-9\s]/g, '').trim().replace(/\s+/g, '_');
    return id || null;
  }
  // Vérifie qu'une image se charge VRAIMENT (le fond CSS n'a pas d'onerror : une
  // URL morte donnerait un avatar vide). Hors navigateur (tests Node) : pas de vérif.
  function probeImage(url, ms) {
    if (typeof Image === 'undefined') return Promise.resolve(true);
    return new Promise(resolve => {
      const img = new Image();
      let done = false;
      const end = ok => { if (!done) { done = true; resolve(ok); } };
      img.onload = () => end(img.naturalWidth > 0);
      img.onerror = () => end(false);
      setTimeout(() => end(false), ms || 8000);
      img.src = url;
    });
  }
  // Résultat du test de chargement, par URL (une carte affichée 30 fois = 1 test).
  const probeMemo = {};
  function probeOnce(url) {
    if (!probeMemo[url]) probeMemo[url] = probeImage(url).then(ok => { if (!ok) delete probeMemo[url]; return ok; });
    return probeMemo[url];
  }
  // 1re image qui charge VRAIMENT parmi des candidats, dans l'ordre. Un candidat
  // est une URL, une promesse d'URL ou une fonction (évaluée seulement si les
  // précédents ont échoué → pas de requête goagain quand l'image exacte charge).
  // Aucun ne charge → null (l'appelant garde le NOM : jamais de tuile noire).
  async function firstLoadingImage(cands) {
    for (let c of cands || []) {
      try { if (typeof c === 'function') c = c(); c = await c; } catch (e) { c = null; }
      if (c && isLiveUrl(c) && await probeOnce(c)) return c;
    }
    return null;
  }
  // Image d'une carte : goagain par nom + couleur, puis CDN Talishar par
  // l'identifiant exact tiré du log (`cardId`, coloré) — chacune testée.
  function resolveCardImageChecked(name, pitch, cardId) {
    const tal = cardId ? TALISHAR_IMG + cardId + '.webp' : null;
    return firstLoadingImage([() => resolveCardImage(name, pitch), tal]);
  }
  // Toutes les URL vivantes d'une carte goagain (impressions), dans l'ordre.
  function allImageUrls(obj, out, depth) {
    out = out || []; depth = depth || 0;
    if (!obj || depth > 6) return out;
    if (typeof obj === 'string') {
      if (/^https?:\/\//.test(obj) && /\.(png|jpe?g|webp|avif)(\?.*)?$/i.test(obj) && isLiveUrl(obj) && out.indexOf(obj) < 0) out.push(obj);
    } else if (Array.isArray(obj)) obj.forEach(it => allImageUrls(it, out, depth + 1));
    else if (typeof obj === 'object') Object.keys(obj).forEach(k => allImageUrls(obj[k], out, depth + 1));
    return out;
  }
  // Mots « vides » ignorés pour comparer des noms de héros multi-formes.
  const HERO_STOP = new Set(['the', 'of', 'and', 'a', 'de', 'le', 'la', 'du', 'des']);
  // Accents et lettres nordiques ramenés à l'ASCII (« Jarl Vetreiði » = « Jarl Vetreidi »).
  const asciiName = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ð/gi, 'd').replace(/æ/gi, 'ae').toLowerCase();
  const heroTokens = s => asciiName(s).split(/[^a-z0-9]+/).filter(t => t && !HERO_STOP.has(t));
  const stripName = s => asciiName(s).replace(/[^a-z0-9]/g, '');   // ignore ponctuation/espaces/casse/accents
  // Requêtes en cours : un même héros affiché 30 fois (historique) ne lance
  // qu'UNE résolution (sinon des centaines d'appels goagain à froid).
  const heroInflight = {};
  function resolveHeroCardImage(name) {
    if (!name) return Promise.resolve(null);
    const key = 'H:' + HERO_IMG_CACHE_V + ':' + name;
    if (cardMetaCache[key]) return Promise.resolve(cardMetaCache[key].image);
    if (!heroInflight[key]) heroInflight[key] = resolveHeroUncached(name, key);
    return heroInflight[key];
  }
  async function resolveHeroUncached(name, key) {
    let list = [], apiOk = true;
    try {
      // On requête sur le NOM DE BASE (1er mot) : plus fiable que le nom complet
      // qui peut différer (« Kayo Underhanded Cheat » vs « Kayo, Underhanded Cheat »).
      const base = name.split(/[\s,]+/)[0] || name;
      // limit élevé : certains héros ont BEAUCOUP de formes (ex. Arakni) → la bonne
      // forme peut être au-delà des 20 premières.
      const res = await fetch('https://api.goagain.dev/v1/cards?name=' + encodeURIComponent(base) + '&limit=50');
      if (!res.ok) throw new Error('http ' + res.status);
      const json = await res.json();
      // /hero/i (et pas === 'Hero') → on garde AUSSI les « Demi-Hero » (formes
      // transformées d'Arakni : Black Widow, Funnel Web…).
      list = (json.data || json.cards || json.results || []).filter(c => !c.types || (c.types || []).some(t => /hero/i.test(t)));
    } catch (e) { apiOk = false; }
    const target = stripName(name);
    // 1) correspondance EXACTE (ponctuation ignorée).
    const exact = list.find(c => stripName(c.name) === target);
    // 2) à défaut, une forme qui contient TOUS les mots distinctifs du nom (hors
    // 1er mot, commun à toutes les formes) : « Kayo Underhanded Cheat » → « Kayo,
    // Underhanded Cheat ». Jamais une forme voisine ni la 1re carte venue
    // (Dr. Mortimer affichait Cindra) : mieux vaut pas d'image qu'une fausse.
    let near = null;
    const tgt = heroTokens(name).slice(1);
    if (!exact && tgt.length) {
      near = list.find(c => { const ct = new Set(heroTokens(c.name)); return tgt.every(t => ct.has(t)); }) || null;
    }
    // Candidats par priorité : forme exacte goagain (full art → Marvel → autres
    // impressions) → carte du CDN Talishar (identifiant exact tiré du nom) →
    // forme approchée goagain. On garde la 1re qui charge VRAIMENT (certains
    // fichiers d'un hôte vivant répondent 403).
    const cands = [];
    const push = u => { if (u && isLiveUrl(u) && cands.indexOf(u) < 0) cands.push(u); };
    const addCard = c => { if (c) { push(findFullArtImageUrl(c)); push(findMarvelImageUrl(c)); allImageUrls(c).forEach(push); } };
    addCard(exact);
    const tid = talisharHeroId(name);
    if (tid) push(TALISHAR_IMG + tid + '.webp');
    addCard(near);
    for (const u of cands) {
      if (await probeImage(u)) {
        // goagain injoignable → image Talishar de secours, non mémorisée (on
        // retentera le full art au prochain chargement).
        if (apiOk) { cardMetaCache[key] = { image: u }; saveMetaCache(); }
        return u;
      }
    }
    return null;   // rien ne charge (hors ligne ?) : pas mémorisé, on retentera au prochain chargement
  }

  // ============================================================
  // Couleur d'accent par héros (pour le theming du tableau de bord)
  // ------------------------------------------------------------
  // Stratégie : extraction de la teinte dominante de l'illustration
  // via <canvas> (bornée en HSL pour rester lisible), avec repli
  // déterministe sur une teinte dérivée du nom si l'extraction échoue
  // (image absente ou canvas « tainted » faute de CORS). Mise en cache
  // dans localStorage, comme les métadonnées de cartes.
  // ============================================================
  const heroColorCache = (function () {
    try { return JSON.parse(localStorage.getItem('fabHeroColorV1') || '{}'); }
    catch (e) { return {}; }
  })();
  function saveHeroColorCache() {
    try { localStorage.setItem('fabHeroColorV1', JSON.stringify(heroColorCache)); } catch (e) {}
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0; const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h /= 6;
    }
    return [h * 360, s, l];
  }
  function hslToHex(h, s, l) {
    h /= 360;
    const f = n => {
      const k = (n + h * 12) % 12;
      const a = s * Math.min(l, 1 - l);
      const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
      return Math.round(255 * c).toString(16).padStart(2, '0');
    };
    return '#' + f(0) + f(8) + f(4);
  }
  // Borne saturation/luminosité pour garantir un accent lisible sur fond sombre.
  function clampAccent(h, s, l) {
    return hslToHex(h, Math.min(0.78, Math.max(0.42, s)), Math.min(0.64, Math.max(0.5, l)));
  }
  // Table héros → couleur d'accent (fait AUTORITÉ). Choisie d'après l'identité
  // visuelle de chaque héros/classe. Clé = fragment en minuscules cherché dans
  // le nom du héros (« Briar, Warden of Thorns » → « briar »). Facile à ajuster :
  // change simplement la valeur hex correspondante.
  const HERO_COLORS = {
    // Runeblade (terre / arcane)
    briar: '#46b56a', verdance: '#57c06f', viserai: '#8b6bff', chane: '#7d5cc4',
    // Draconic / élémentaire tempête
    aurora: '#57b6ef', dromai: '#c93b3b',
    // Wizard
    kano: '#d6483c', iyslander: '#74cdeb',
    // Illusionist
    prism: '#e2cf7e', enigma: '#9b7bff', dana: '#e0b24a',
    // Assassin
    uzuri: '#a566cc', arakni: '#7a8098', nuu: '#c2415f',
    // Ninja
    fai: '#e65a34', katsu: '#dd5560', zen: '#45bcae', benji: '#e5843f', ira: '#e6546a',
    // Brute
    kayo: '#cf7a3a', rhinar: '#bf7a34',
    // Guardian
    oldhim: '#5fa6a8', bravo: '#8894ac',
    // Warrior
    dorinthea: '#d6b84f', boltyn: '#eccf5f', victor: '#d6c452',
    // Ranger
    azalea: '#cf6152', lexi: '#4fb6c9',
    // Mechanologist
    dash: '#cf9440', maxx: '#e6b13f', teklovossen: '#45ad93',
    // Pugilist / autres
    betsy: '#d6a03f', florian: '#5cbf6e', oscilio: '#63aede'
  };
  function lookupHeroColor(name) {
    const n = String(name || '').toLowerCase();
    for (const k in HERO_COLORS) { if (n.indexOf(k) >= 0) return HERO_COLORS[k]; }
    return null;
  }
  // Couleur immédiate (synchrone) : table si connue, sinon repli déterministe.
  function heroColorSync(name) { return lookupHeroColor(name) || fallbackColor(name); }

  // Repli déterministe : teinte dérivée du nom (stable, distincte par héros).
  function fallbackColor(name) {
    let hash = 0;
    const str = String(name || '');
    for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) | 0;
    const hue = ((hash % 360) + 360) % 360;
    return clampAccent(hue, 0.55, 0.56);
  }
  function extractDominant(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const S = 24;
          const cv = document.createElement('canvas');
          cv.width = S; cv.height = S;
          const ctx = cv.getContext('2d');
          ctx.drawImage(img, 0, 0, S, S);
          const data = ctx.getImageData(0, 0, S, S).data;   // lève une erreur si canvas « tainted »
          let r = 0, g = 0, b = 0, wsum = 0;
          for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3]; if (a < 200) continue;
            const [, sat, lum] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
            if (lum < 0.12 || lum > 0.9) continue;           // ignore quasi-noir / quasi-blanc
            const w = sat * sat + 0.05;                       // privilégie les pixels vifs
            r += data[i] * w; g += data[i + 1] * w; b += data[i + 2] * w; wsum += w;
          }
          if (!wsum) return reject(new Error('no vivid pixels'));
          const [h, s, l] = rgbToHsl(r / wsum, g / wsum, b / wsum);
          resolve(clampAccent(h, s, l));
        } catch (e) { reject(e); }
      };
      img.onerror = () => reject(new Error('image load error'));
      img.src = url;
    });
  }
  async function resolveHeroColor(name) {
    if (!name) return fallbackColor(name);
    const tbl = lookupHeroColor(name);           // la table fait autorité
    if (tbl) return tbl;
    if (heroColorCache[name]) return heroColorCache[name];
    let color;
    try {
      const url = await resolveCardImage(name);
      color = url ? await extractDominant(url) : fallbackColor(name);
    } catch (e) {
      color = fallbackColor(name);
    }
    heroColorCache[name] = color;
    saveHeroColorCache();
    return color;
  }

  root.CardImages = { resolveCardMeta, resolveCardImage, resolveCardImageChecked, firstLoadingImage, TALISHAR_IMG, resolveHeroCardImage, talisharHeroId, isLiveUrl, findImageUrl, findMarvelImageUrl, findFullArtImageUrl, findCardTypeInfo, resolveHeroColor, heroColorSync, lookupHeroColor, fallbackColor };
})(typeof self !== 'undefined' ? self : this);

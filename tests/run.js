/* ============================================================
 * Harnais de tests Node — SANS dépendance externe.
 * ------------------------------------------------------------
 * Vérifie :
 *   1. le parseur sur une fixture .txt fidèle au grabber ;
 *   2. le cœur d'agrégation du dashboard sur des records forgés ;
 *   3. la clé de déduplication de la couche DB.
 *
 * Lancement : `node tests/run.js` (ou `npm test`).
 * ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; }
  else { failed++; console.error('  ✗ ' + msg); }
}
function eq(a, b, msg) { assert(a === b, msg + ' (attendu ' + JSON.stringify(b) + ', obtenu ' + JSON.stringify(a) + ')'); }

// ---------- 1. Parseur ----------
const Parser = require('../talishar-parser.js');
const raw = fs.readFileSync(path.join(__dirname, 'fixture-sample.txt'), 'utf8');
const rec = Parser.parse(raw);

console.log('Parseur —');
eq(rec.myName, 'Ehecalt', 'identité: myName');
eq(rec.oppName, 'Opponent', 'identité: oppName');
eq(rec.matchup, 'Briar vs Briar', 'matchup (miroir)');
eq(rec.format, 'blitz', 'format');
eq(rec.vsAI, false, 'vsAI');
eq(rec.source.gameId, '908070', 'gameId depuis en-tête');
assert(rec.result && rec.result.iWon === true, 'result.iWon = true');
assert(rec.result && rec.result.byConcession === true, 'result.byConcession = true (abandon)');
eq(rec.warnings.length, 0, 'aucun warning (identité cohérente)');
assert(rec.endStats && rec.endStats.me, 'endStats.me présent');
eq(rec.endStats.me.firstPlayer, true, 'endStats.me.firstPlayer');
eq(rec.endStats.me.won, true, 'endStats.me.won');
eq(rec.endStats.me.cards.length, 3, 'endStats.me.cards (3 cartes)');
assert(rec.endStats.opp && rec.endStats.opp.cards.length === 1, 'endStats.opp présent');
eq(rec.timeline.durationSec, 180, 'durée globale (timestamps)');

// Reconnaissance de la destruction (équipement/carte) — utilisée par la Table.
const dEq = Parser.classifyLine('Helm of Might and Magic was destroyed and prevented 1 arcane damage.');
eq(dEq.type, 'destroyed', 'classifyLine: type destroyed');
eq(dEq.card, 'Helm of Might and Magic', 'classifyLine: nom de l\'équipement détruit');
eq(Parser.classifyLine('Lightning Surge was destroyed from the arsenal').type, 'destroyed', 'classifyLine: destroyed (arsenal) aussi capté');
eq(Parser.classifyLine('Nimblism was banished.').type !== 'destroyed', true, 'classifyLine: « banished » ≠ destroyed');
// Provenance des cartes jouées (format Talishar du 11/12/2026 : « … from hand »…).
{
  const c = (l) => Parser.classifyLine(l);
  const h = c('Olympia Prized Fighter played Heads Up from hand');
  eq(h.type + '|' + h.card + '|' + h.from + '|' + h.fromArsenal, 'played|Heads Up|hand|false', 'PROVENANCE : « from hand » retiré du nom, from=hand');
  eq(c('Olympia Prized Fighter pitched Golden Company from hand').card, 'Golden Company', 'PROVENANCE : pitch « from hand »');
  const g = c('Viserai The Forsaken played Shadow of Ursur from graveyard');
  eq(g.card + '|' + g.from, 'Shadow of Ursur|graveyard', 'PROVENANCE : cimetière');
  eq(c('Vynnset played Bloodspill Invocation from banish').from, 'banish', 'PROVENANCE : bannissement');
  eq(c("Kayo played Rally the Rearguard from their opponent's arsenal").card, 'Rally the Rearguard', 'PROVENANCE : arsenal adverse');
  eq(c('Dash I/O played Zipper Hit from the top of their deck').from, 'deck', 'PROVENANCE : dessus du deck');
  const a = c('Kayo played Pummel from arsenal');
  eq(a.card + '|' + a.fromArsenal, 'Pummel|true', 'PROVENANCE : « from arsenal » inchangé');
  eq(c('Kayo played Pummel').from === undefined && c('Kayo played Pummel').card === 'Pummel', true, 'PROVENANCE : ancien format sans suffixe inchangé');
  const bl = c('Kayo blocked with Snapdragon Scalers from hand');
  eq(bl.type + '|' + (bl.cards || []).join(','), 'blocked|Snapdragon Scalers', 'PROVENANCE : réaction de défense « from hand »');
}

// normName : tiret ≡ espace (« Under the Trap-Door » log vs « Under The Trap
// Door » repli DOM du grabber, qui perd le tiret) — sans ça, main dupliquée.
eq(Parser.normName('Under the Trap-Door'), Parser.normName('Under The Trap Door'), 'normName: tiret ≡ espace');
eq(Parser.normName('Orb-Weaver Spinneret'), 'orb weaver spinneret', 'normName: tiret replié en espace');

// Arsenal adverse : 0 forcé à l'ouverture ; null quand non capté (fixture sans bloc).
eq(rec.turns[0].oppArsenalCount, 0, 'arsenal adverse : 0 forcé à l\'ouverture');
const tPlay = rec.turns.find(t => t.turnNumber > 0);
if (tPlay) eq(tPlay.oppArsenalCount, null, 'arsenal adverse : null si non capté (bloc absent du log)');

// Découpage des tours : le format « Turn N<joueur> » (séparateur collé, certains
// rendus Talishar) doit être reconnu comme « X's turn N has begun. » — sinon le
// log tombe « sans tour » → 1 seul point sur la courbe, main de départ gonflée…
const divLog = '=== Talishar game 42 — test ===\n\nTurn 1nissy\nnissy played Look Tuff\nEhecalt took 5 damage\nTurn 1Ehecalt\nEhecalt played Lightning Surge\nnissy took 3 damage\nTurn 2nissy\nnissy played Crash Down\nEhecalt took 2 damage\n';
const divRec = Parser.parse(divLog);
assert(divRec.turns.length >= 3, 'format « Turn N joueur » : tours segmentés (>=3, pas 1)');
eq(divRec.lifeSeries.me.length, divRec.turns.length, 'courbe = 1 point par tour (fini le point unique)');
assert(divRec.turns.some(t => t.player === 'nissy') && divRec.turns.some(t => t.player === 'Ehecalt'), 'joueurs déduits des séparateurs « Turn N joueur »');
// Régression : le format habituel « has begun » reste reconnu.
const hbRec = Parser.parse('=== Talishar game 43 — test ===\n\nnissy\'s turn 1 has begun.\nnissy played X\nEhecalt\'s turn 1 has begun.\nEhecalt played Y\n');
assert(hbRec.turns.length >= 3, 'format « has begun » toujours segmenté (régression)');

// Séparateur DOM EN MAJUSCULES + espace (« TURN 1 your opponent ») : l'UI
// Talishar rend le libellé de tour en capitales (text-transform → innerText) sur
// une capture en repli DOM. Sans reconnaissance, l'envoi était bloqué et le log
// tombait « sans tour » (cf. game 1977204). Doit se segmenter comme les autres.
const upLog = '=== Talishar game 46 — test ===\n\n'
  + 'you played Aethersling\n'   // ouverture : le joueur local agit d'abord (comme les vrais logs)
  + 'TURN 1 your opponent\nyour opponent played Unsheathed\nyou took 0 damage\n'
  + 'TURN 1 you\nyou played Sink Below\nyour opponent took 4 damage\n'
  + 'TURN 2 your opponent\nyour opponent played Slice and Dice\nyou took 2 damage\n';
const upRec = Parser.parse(upLog);
assert(upRec.turns.length >= 3, 'format MAJUSCULE « TURN N joueur » : tours segmentés (>=3, pas 1)');
assert(upRec.turns.some(t => t.player === 'you') && upRec.turns.some(t => t.player === 'your opponent'), 'joueurs déduits des séparateurs MAJUSCULE');
assert(upRec.health.ok === true, 'santé : format MAJUSCULE reconnu → ok (partie gardée)');

// Repli héros : capture dégradée SANS bloc META (« you / your opponent »). Les
// héros se déduisent du corps du log = la carte la plus CIBLÉE par camp
// (possessif « your opponent's X was targeted » pour l'adversaire ; 🎯 rattaché
// à l'acteur adverse pour moi). Rétablit le matchup au dashboard.
let heroLog = '=== Talishar game 47 — test ===\n\n';
for (let k = 0; k < 4; k++) {
  heroLog += 'your opponent activated Cintari Saber\n';                         // acteur = adversaire
  heroLog += '🎯Oscilio, Constella Intelligence was chosen as the target.\n';    // → cible = MON héros
  heroLog += 'you activated Oscilio, Constella Intelligence\n';                 // acteur = moi
  heroLog += "your opponent's Kassai of the Golden Sand was targeted\n";        // possessif → héros ADVERSE
}
const heroRec = Parser.parse(heroLog);
eq(heroRec.players.me.hero, 'Oscilio, Constella Intelligence', 'déduction héros : mon héros (le plus 🎯 ciblé)');
eq(heroRec.players.opp.hero, 'Kassai of the Golden Sand', 'déduction héros : héros adverse (possessif « was targeted »)');
assert(heroRec.matchup && /Oscilio.*vs.*Kassai/.test(heroRec.matchup), 'déduction héros : matchup reconstruit');
// Garde-fou : preuve insuffisante (1 seul ciblage) → héros reste inconnu (null),
// pas de faux héros posé « au cas où » (règle « pas de théâtre d'erreur »).
const weakRec = Parser.parse('=== Talishar game 48 — test ===\n\nyou played Aethersling\nyour opponent\'s Kassai of the Golden Sand was targeted\n\n=== META ===\nme: (non capté)\nopponent: Somebody\n');
eq(weakRec.players.opp.hero, null, 'déduction héros : sous le seuil (1 ciblage) → reste inconnu');

// Diagnostic de santé (garde-fou anti-format-cassé) :
assert(rec.health && rec.health.ok === true, 'santé : fixture normale → ok');
assert(divRec.health.ok === true, 'santé : format « Turn N joueur » reconnu → ok');
// Format de tour INCONNU + beaucoup d'actions → doit être signalé (pas silencieux).
let broken = '=== Talishar game 44 — test ===\n\n';
for (let k = 0; k < 30; k++) broken += 'nissy played Card' + k + '\nEhecalt took 1 damage\n';
broken += 'ROUND 1 :: nissy\nnissy played Late\n';   // en-tête d'un format non géré
const brokenRec = Parser.parse(broken);
assert(brokenRec.health.ok === false, 'santé : format de tour inconnu + 25+ actions → signalé');
assert(brokenRec.health.issues.some(i => /tour/i.test(i)), 'santé : le message mentionne les tours');
// Duplication du journal (bug « logs géants » : journal ré-empilé) → signalée
// par la LARGEUR : plusieurs cartes distinctes jouées un nombre improbable de fois.
let dup = '=== Talishar game 45 — test ===\n\nnissy\'s turn 1 has begun.\n';
for (let k = 0; k < 8; k++) dup += 'nissy played Harness Lightning\nnissy played Lightning Press\nnissy played Voltic Bolt\n';
dup += 'Ehecalt\'s turn 1 has begun.\nEhecalt played Y\n';
assert(Parser.parse(dup).health.issues.some(i => /[Dd]uplication/.test(i)), 'santé : journal ré-empilé (plusieurs cartes 6+) signalé');

// Faux positif à NE PAS commettre : une SEULE carte qui récurre légitimement
// (instant rejoué des deux côtés d'un miroir arcane — ex. « Gone in a Flash » ×8
// dans le vrai game 2112693) ne doit PAS être vue comme une duplication, sinon
// la partie est exclue du dashboard (health.ok=false).
let recur = '=== Talishar game 46 — test ===\n\nnissy\'s turn 1 has begun.\n';
for (let k = 0; k < 8; k++) recur += 'nissy played Gone in a Flash\n';
recur += 'nissy played Kindle\nEhecalt\'s turn 1 has begun.\nEhecalt played Ravenous Rabble\n';
assert(!Parser.parse(recur).health.issues.some(i => /[Dd]uplication/.test(i)), 'santé : une carte récurrente seule (×8) ne déclenche PAS le faux positif duplication');

// MIROIR (mêmes héros) : la ligne « X won! » est ambiguë (les 2 = « Aurora ») →
// on doit se fier aux stats officielles (numéro de joueur). Ici myPlayerID=1 et
// winner=2 → j'ai PERDU, malgré « Aurora (...) won! ».
const mirror = '=== Talishar game 47 — test ===\n\n' +
  "Aurora's turn 1 has begun.\nAurora played Nova\nAurora took 4 damage\nAurora's turn 2 has begun.\nAurora played Bolt\n" +
  'Aurora (moi) won! 🎉\n' +
  '\n=== META ===\nschema: v1\nme: moi\nopp_hero: Aurora\nmy_hero: Aurora (aurora)\nopp_hero: Aurora (aurora)\n' +
  '\n=== END GAME STATS (Talishar, JSON) ===\n' +
  '{"myPlayerID":1,"byPlayer":{"1":{"winner":2,"turns":2},"2":{"winner":2,"turns":2}}}\n';
const mRec = Parser.parse(mirror);
assert(mRec.result && mRec.result.iWon === false, 'miroir : défaite correctement détectée via stats officielles (pas « victoire » à tort)');
// Sans stats officielles, on retombe sur la ligne « won! » (comportement hérité).
const noEs = Parser.parse('=== Talishar game 48 — test ===\n\nEhecalt\'s turn 1 has begun.\nEhecalt played X\nnissy\'s turn 1 has begun.\nnissy played Y\nEhecalt (u) won! 🎉\n\n=== META ===\nme: Ehecalt\n');
assert(noEs.result && noEs.result.iWon === true, 'sans stats officielles : résultat déduit de la ligne « won! » (régression)');

// COMBAT CHAIN : attaque effective (buffs) parsée, rattachée au tour, sans polluer.
const withChain = '=== Talishar game 49 — test ===\n\n' +
  "Ehecalt's turn 1 has begun.\nEhecalt played Fry\nnissy took 6 damage\nCombat resolved with a hit for 6 damage\n" +
  '\n=== META ===\nme: Ehecalt\n' +
  '\n=== COMBAT CHAIN (attaque/défense effectives, buffs compris) ===\n' +
  JSON.stringify({ turn: 'Ehecalt#1', card: 'Fry', power: 6, defense: 0, prevent: 0, target: 'nissy', kw: ['goAgain'] }) + '\n';
const chRec = Parser.parse(withChain);
assert(Array.isArray(chRec.chain) && chRec.chain.length === 1 && chRec.chain[0].power === 6, 'chain : lien parsé (power effectif 6)');
const chT1 = chRec.turns.find(t => t.turnNumber === 1);
assert(chT1 && chT1.chain && chT1.chain.length === 1, 'chain : rattaché au bon tour');
assert(chRec.health.ok === true && !chT1.events.some(e => e.card === 'Fry' && e.type === 'played' && e.power), 'chain : bloc n\'a pas pollué les événements');

// RAW CHATLOG : bloc verbatim retiré du corps (ne pollue PAS les événements) et exposé.
const withRaw = '=== Talishar game 46 — test ===\n\n' +
  "nissy's turn 1 has begun.\nnissy played Look Tuff\nEhecalt took 3 damage\nEhecalt's turn 1 has begun.\nEhecalt played Y\n" +
  '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' +
  JSON.stringify(['Player 1 played A', 'Player 1 played A', 'Player 1 played A', 'Player 1 played A', 'Player 1 played A', 'Player 1 played A', 'Player 1 played A', '[[TURN_START:1:2]]']) + '\n';
const rawRec = Parser.parse(withRaw);
assert(rawRec.health.ok === true, 'RAW CHATLOG : le bloc verbatim ne pollue pas l\'analyse (santé ok)');
assert(Array.isArray(rawRec.rawChatLog) && rawRec.rawChatLog.length === 8, 'RAW CHATLOG : exposé et parsé (source pure conservée)');
assert(!rawRec.turns.some(t => (t.events || []).some(e => e.card === 'A')), 'RAW CHATLOG : « played A » du bloc brut n\'est pas compté comme événement');

// Couleur/impression exacte des cartes (rouge/jaune/bleu) depuis le chatLog brut.
// Cas clé : la MÊME carte jouée en deux couleurs différentes dans la même partie
// → distinguée par occurrence (impossible avec un simple agrégat).
const sd = (id, nm) => "<span onmouseover=\"ShowDetail(event,'./WebpImages/" + id + ".webp')\">" + nm + "</span>";
const colorRaw = [
  'Player 1 played ' + sd('scar_for_a_scar_red', 'Scar for a Scar'),
  'Player 1 played ' + sd('lightning_press_red', 'Lightning Press'),
  'Player 1 pitched ' + sd('sink_below_blue', 'Sink Below'),
  'Player 1 played ' + sd('sink_below_yellow', 'Sink Below'),
  'Player 1 blocked with ' + sd('unmovable_red', 'Unmovable') + ', ' + sd('sink_below_red', 'Sink Below')
];
const withColor = '=== Talishar game 50 — test ===\n\n' +
  "Ehecalt's turn 1 has begun.\n" +
  'Ehecalt played Scar for a Scar\nEhecalt played Lightning Press\nEhecalt pitched Sink Below\nEhecalt played Sink Below\nEhecalt blocked with Unmovable, Sink Below\n' +
  '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' + JSON.stringify(colorRaw) + '\n';
const colRec = Parser.parse(withColor);
const colEvs = [];
colRec.turns.forEach(t => (t.events || []).forEach(e => colEvs.push(e)));
const evScar = colEvs.find(e => e.type === 'played' && e.card === 'Scar for a Scar');
assert(evScar && evScar.cardId === 'scar_for_a_scar_red' && evScar.pitch === 1, 'couleur : Scar for a Scar → rouge (pitch 1)');
const evPitchSink = colEvs.find(e => e.type === 'pitched' && e.card === 'Sink Below');
assert(evPitchSink && evPitchSink.pitch === 3, 'couleur : Sink Below PITCHÉ → bleu (pitch 3)');
const evPlaySink = colEvs.find(e => e.type === 'played' && e.card === 'Sink Below');
assert(evPlaySink && evPlaySink.pitch === 2, 'couleur : Sink Below JOUÉ ensuite → jaune (pitch 2) — désambiguïsation par occurrence');
const evBlock = colEvs.find(e => e.type === 'blocked');
assert(evBlock && Array.isArray(evBlock.pitches) && evBlock.pitches[0] === 1 && evBlock.pitches[1] === 1, 'couleur : blocs (défense) colorés par carte (Unmovable rouge, Sink Below rouge)');
assert(Parser.pitchFromCardId('x_yellow') === 2 && Parser.pitchFromCardId('wrenchtastic') === null, 'couleur : pitchFromCardId (suffixe → pitch, mono-impression → null)');
assert(colRec.colorCoverageFromTurn === 0, 'couleur : chatLog complet → couverture couleur dès le début (fromTurn 0)');

// Garde-fou TRONCATURE couleur (game 2007166) : sur une longue partie le chatLog
// brut de Talishar est un tampon borné qui NE contient que les derniers tours,
// alors que le journal texte (recousu par le grabber) couvre toute la partie. Un
// simple FIFO collerait les couleurs des tours tardifs sur les premiers tours
// (Meteoric Impact rouge affiché en bleu). On ne colore donc QUE les tours
// réellement présents dans le chatLog brut ; avant, aucune couleur (pas de fausse).
const truncColorRaw = [
  '[[TURN_START:3:1]]',
  'Player 1 played ' + sd('meteoric_impact_blue', 'Meteoric Impact')   // tour 3 : bleu (le seul couvert)
];
const truncColor = '=== Talishar game 51 — test ===\n\n' +
  "Ehecalt's turn 1 has begun.\nEhecalt played Meteoric Impact\n" +          // tour 1 : rouge en vrai, MAIS hors fenêtre chatLog
  "Ehecalt's turn 2 has begun.\nEhecalt passed\n" +
  "Ehecalt's turn 3 has begun.\nEhecalt played Meteoric Impact\n" +          // tour 3 : couvert → bleu
  '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' + JSON.stringify(truncColorRaw) + '\n';
const truncColRec = Parser.parse(truncColor);
assert(truncColRec.colorCoverageFromTurn === 3, 'couleur tronquée : couverture repérée au tour 3 (chatLog démarre à [[TURN_START:3]])');
const tcEvs = [];
truncColRec.turns.forEach(t => (t.events || []).forEach(e => { if (e.type === 'played' && e.card === 'Meteoric Impact') tcEvs.push({ turn: t.turnNumber, id: e.cardId }); }));
const tcT1 = tcEvs.find(e => e.turn === 1), tcT3 = tcEvs.find(e => e.turn === 3);
assert(tcT1 && tcT1.id == null, 'couleur tronquée : le tour 1 (hors fenêtre) N\'est PAS coloré (pas de fausse couleur bleue)');
assert(tcT3 && tcT3.id === 'meteoric_impact_blue', 'couleur tronquée : le tour 3 (couvert) est coloré correctement (bleu)');

// Contre-épreuve (ce que produit le grabber v1.25 recousu) : un chatLog brut
// COMPLET démarrant au tour 1 → couverture pleine (fromTurn 0), la carte du tour 1
// est bien coloriée malgré la même carte rejouée en une autre couleur au tour 3.
const fullColorRaw = [
  '[[TURN_START:1:1]]',
  'Player 1 played ' + sd('meteoric_impact_red', 'Meteoric Impact'),        // tour 1 : rouge
  '[[TURN_START:3:1]]',
  'Player 1 played ' + sd('meteoric_impact_blue', 'Meteoric Impact')         // tour 3 : bleu
];
const fullColor = '=== Talishar game 52 — test ===\n\n' +
  "Ehecalt's turn 1 has begun.\nEhecalt played Meteoric Impact\n" +
  "Ehecalt's turn 2 has begun.\nEhecalt passed\n" +
  "Ehecalt's turn 3 has begun.\nEhecalt played Meteoric Impact\n" +
  '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' + JSON.stringify(fullColorRaw) + '\n';
const fullColRec = Parser.parse(fullColor);
assert(fullColRec.colorCoverageFromTurn === 0, 'couleur complète : chatLog brut depuis le tour 1 → couverture pleine (fromTurn 0)');
const fcEvs = [];
fullColRec.turns.forEach(t => (t.events || []).forEach(e => { if (e.type === 'played' && e.card === 'Meteoric Impact') fcEvs.push({ turn: t.turnNumber, id: e.cardId }); }));
const fcT1 = fcEvs.find(e => e.turn === 1), fcT3 = fcEvs.find(e => e.turn === 3);
assert(fcT1 && fcT1.id === 'meteoric_impact_red', 'couleur complète : le tour 1 est colorié (rouge) car le brut le couvre');
assert(fcT3 && fcT3.id === 'meteoric_impact_blue', 'couleur complète : le tour 3 conserve sa couleur par occurrence (bleu)');

// ── Journal TRONQUÉ (tampon roulant Talishar, longue partie) ─────────────────
// Le corps du log DÉMARRE au tour 3 (les tours 1-2 ont défilé hors du tampon)
// avec une fin de tour orpheline en tête, MAIS les instantanés (main/vie/formes)
// couvrent les tours 1-3. Le parseur doit : détecter la troncature (record.truncated
// sans health.ok=false → partie gardée au dashboard), reconstruire les tours 1-2,
// déplacer la fin orpheline hors de l'Ouverture, et NE PAS faire fuiter la main du
// tour 1 sur le tour 3 (bug d'origine : Sigil/Shelter en main au « tour 5 »).
console.log('Journal tronqué —');
const truncRaw = [
  '=== Talishar game 999 — 1/1/2026 ===',
  '',
  'Beta pitched Foo',                                    // fin orpheline du tour 2 (Alpha)
  'Alpha played Bolt',
  'Beta took 3 damage',
  'Alpha passed priority. Attempting to end turn.',
  "Beta's turn 3 has begun.",
  'Beta passed priority. Attempting to end turn.',
  "Alpha's turn 3 has begun.",
  'Alpha played Meteor',
  'Alpha pitched Ember',
  'Alpha passed priority. Attempting to end turn.',
  '',
  '=== HAND SNAPSHOTS (ta main) ===',
  '[OUVERTURE] Kindle, Snapback',
  '[Beta #1] Aaa, Bbb, Ccc',
  '[Alpha #1] Bbb, Ccc',
  '[Beta #2] Ddd, Eee',
  '[Alpha #2] Ddd, Eee',
  '[Beta #3] Meteor, Ember, Fff',
  '[Alpha #3] Meteor, Ember, Fff',
  '',
  '=== LIFE SNAPSHOTS (vie et deck : toi / adversaire) ===',
  '[OUVERTURE] me=40 opp=40 myDeck=60 oppDeck=60',
  '[Beta #1] me=40 opp=37 myDeck=59 oppDeck=60',
  '[Alpha #1] me=40 opp=37 myDeck=59 oppDeck=59',
  '[Beta #2] me=38 opp=37 myDeck=58 oppDeck=59',
  '[Alpha #2] me=38 opp=37 myDeck=58 oppDeck=58',
  '[Beta #3] me=38 opp=34 myDeck=57 oppDeck=58',
  '[Alpha #3] me=38 opp=34 myDeck=57 oppDeck=57',
  '',
  '=== HERO FORMS (forme du héros par tour : toi | adversaire) ===',
  '[OUVERTURE] me: Alpha | opp: Beta',
  '[Beta #1] me: Alpha | opp: Beta',
  '[Alpha #1] me: Alpha | opp: Beta',
  '[Beta #2] me: Alpha | opp: Beta',
  '[Alpha #2] me: Alpha | opp: Beta',
  '[Beta #3] me: Alpha | opp: Beta',
  '[Alpha #3] me: Alpha | opp: Beta',
  '',
  '=== META ===',
  'me: Alpha',
  ''
].join('\n');
const truncRec = Parser.parse(truncRaw);
assert(truncRec.truncated && truncRec.truncated.firstLoggedTurn === 3, 'tronqué : détecté, 1er tour loggé = 3');
eq(JSON.stringify(truncRec.truncated.missingTurns), '[1,2]', 'tronqué : tours manquants = [1,2]');
assert(truncRec.health.ok === true, 'tronqué : health.ok reste true (partie conservée au dashboard)');
assert(truncRec.warnings.some(w => /tronqué/i.test(w)), 'tronqué : un warning explicite est émis');
eq(truncRec.turns[0].events.length, 0, 'tronqué : l\'Ouverture ne contient plus la fin orpheline');
const t3Alpha = truncRec.turns.find(t => t.turnNumber === 3 && t.player === 'Alpha');
eq(JSON.stringify(t3Alpha.hand), '["Meteor","Ember","Fff"]', 'tronqué : main du tour 3 = instantané #3 (pas de fuite de la main du tour 1)');
const rBeta1 = truncRec.turns.find(t => t.turnNumber === 1 && t.player === 'Beta');
assert(rBeta1 && rBeta1.reconstructed && JSON.stringify(rBeta1.hand) === '["Aaa","Bbb","Ccc"]', 'tronqué : tour 1 reconstruit avec sa main d\'instantané');
const rAlpha2 = truncRec.turns.find(t => t.turnNumber === 2 && t.player === 'Alpha');
assert(rAlpha2 && rAlpha2.reconstructed && rAlpha2.truncatedTail && rAlpha2.events.length > 0, 'tronqué : la fin orpheline est rattachée au tour reconstruit (Alpha #2), marqué truncatedTail');
assert(truncRec.turns.filter(t => t.turnNumber > 0).every((t, i, a) => i === 0 || a[i - 1].turnNumber <= t.turnNumber), 'tronqué : tours dans l\'ordre chronologique');

// Miroir : la main ne doit PAS avoir été filtrée par les cartes adverses.
const t1 = rec.turns.find(t => t.player === 'Ehecalt' && t.turnNumber === 1);
assert(t1 && Array.isArray(t1.hand) && t1.hand.indexOf('Bloodrush Bellow') >= 0, 'main tour 1 conservée (miroir)');
// Arsenal d'ouverture forcé vide (règle FaB).
eq(rec.turns[0].arsenal.length, 0, 'arsenal ouverture vide');

// ── Identité me/opp : tours PAS inversés (game 2018099) ──────────────────────
// Deux régressions du même symptôme (« les tours sont inversés ») quand
// l'ADVERSAIRE agit en premier dans le journal (names[0] = adversaire) :
//   A. Aucun jet de dé, pas d'équipement exploitable → HERO FORMS (capture DOM
//      locale : « me » = joueur local) doit primer sur le repli names[0].
//   B. Équipement PARTAGÉ (Fyendal's Spring Tunic, joué par les DEUX camps) :
//      il ne doit plus faire passer le joueur local pour l'adversaire ; seule une
//      pièce PROPRE à un camp (Storm Striders) tranche.
console.log('Identité tours (game 2018099) —');
const invA = Parser.parse([
  '=== Talishar game 2018099A — 1/1/2026 ===', '',
  'Beta played Aggro Attack',                         // l'adversaire agit en 1er
  'Alpha blocked with Guard',
  'Beta passed priority. Attempting to end turn.',
  "Alpha's turn 1 has begun.",
  'Alpha played Meteor',
  'Alpha passed priority. Attempting to end turn.',
  "Beta's turn 1 has begun.",
  'Beta played Coalescence',
  'Beta passed priority. Attempting to end turn.', '',
  '=== HERO FORMS (forme du héros par tour : toi | adversaire) ===',
  '[OUVERTURE] me: Alpha | opp: Beta',
  '[Alpha #1] me: Alpha | opp: Beta',
  '[Beta #1] me: Alpha | opp: Beta', '',
  '=== META ===', 'me: LocalUser', 'opponent: RemoteUser', ''
].join('\n'));
eq(invA.myName, 'Alpha', 'HERO FORMS prime : myName = Alpha (pas names[0]=Beta)');
eq(invA.oppName, 'Beta', 'HERO FORMS prime : oppName = Beta');
// META « me: » = pseudo Talishar (pas un nom de héros) → PAS d'avertissement
// « grabber mal identifié » (faux positif écarté).
assert(!invA.warnings.some(w => /mal identifié les joueurs/.test(w)),
  'pas de faux avertissement quand META « me: » est un pseudo, pas un nom de joueur');
const invAturn = invA.turns.find(t => t.player === 'Alpha' && t.turnNumber === 1);
eq(invAturn && invAturn.side, 'me', 'HERO FORMS prime : le tour d\'Alpha est bien « me »');

const invB = Parser.parse([
  '=== Talishar game 2018099B — 1/1/2026 ===', '',
  'Beta played Aggro Attack',                         // l'adversaire agit en 1er
  'Alpha blocked with Guard',
  'Beta passed priority. Attempting to end turn.',
  "Alpha's turn 1 has begun.",
  "Alpha activated Fyendal's Spring Tunic",           // équipement PARTAGÉ → ignoré
  'Alpha activated Storm Striders',                    // équipement PROPRE → tranche
  'Alpha passed priority. Attempting to end turn.',
  "Beta's turn 1 has begun.",
  'Beta activated Reality Refractor',
  'Beta passed priority. Attempting to end turn.', '',
  '=== META ===', 'me: LocalUser', 'opponent: RemoteUser',
  'my_equipment: chest=Fyendals Spring Tunic (fyendals_spring_tunic) | legs=Storm Striders (storm_striders)',
  'opp_equipment: chest=Fyendals Spring Tunic (fyendals_spring_tunic) | weaponL=Reality Refractor (reality_refractor)', ''
].join('\n'));
eq(invB.myName, 'Alpha', 'équipement partagé ignoré : myName = Alpha (via Storm Striders)');
eq(invB.oppName, 'Beta', 'équipement partagé ignoré : oppName = Beta');

// ---------- 2. Agrégation dashboard ----------
const Dashboard = require('../js/dashboard.js');
console.log('Dashboard —');

function mkRec(o) {
  return {
    result: { iWon: o.iWon },
    vsAI: !!o.ai,
    format: o.format || 'blitz',
    players: { me: { hero: o.myHero || 'Briar' }, opp: { hero: o.oppHero } },
    myName: o.myName || null,
    turns: o.turns || [],
    source: { capturedAt: o.date },
    endStats: o.first == null ? null : {
      me: {
        won: o.iWon, firstPlayer: o.first,
        cards: o.cards || [],
        averages: { dealtPerTurn: o.dpt || 5, threatenedPerTurn: 7, threatenedPerCard: 2.5, value: 3 },
        totals: { dealt: o.dealt || 10, threatened: 14, blocked: 3 }
      }, opp: null
    }
  };
}
const entries = [
  { gameId: 'g1', record: mkRec({ iWon: true, oppHero: 'Dorinthea', first: true, date: '2026-07-01T10:00:00Z', cards: [{ name: 'Brutal Assault', played: 2, blocked: 0, pitched: 0, timesHit: 1 }] }) },
  { gameId: 'g2', record: mkRec({ iWon: false, oppHero: 'Dorinthea', first: false, date: '2026-07-02T10:00:00Z', cards: [{ name: 'Brutal Assault', played: 1, blocked: 1, pitched: 0, timesHit: 0 }] }) },
  { gameId: 'g3', record: mkRec({ iWon: true, oppHero: 'Briar', first: true, date: '2026-07-03T10:00:00Z' }) },
  { gameId: 'g4', record: mkRec({ iWon: true, oppHero: 'Briar', first: false, date: '2026-07-04T10:00:00Z' }) },
  { gameId: 'gAI', record: mkRec({ iWon: false, oppHero: 'Kano', first: false, date: '2026-07-05T10:00:00Z', ai: true }) }
];

// IA exclue par défaut : 4 parties, 3 victoires → 75 %.
const agg = Dashboard.aggregate(entries, {});
eq(agg.global.games, 4, 'IA exclue par défaut (4 parties)');
eq(agg.global.wins, 3, 'victoires');
eq(agg.global.winrate, 75, 'winrate global 75%');

// IA incluse : 5 parties.
eq(Dashboard.aggregate(entries, { includeAI: true }).global.games, 5, 'IA incluse (5 parties)');

// Matchup Dorinthea : 2 parties, 1 victoire → 50 %.
const dor = agg.byMatchup.find(m => m.hero === 'Dorinthea');
assert(dor && dor.games === 2 && dor.winrate === 50, 'matchup Dorinthea 1-1 (50%)');
const bri = agg.byMatchup.find(m => m.hero === 'Briar');
assert(bri && bri.games === 2 && bri.winrate === 100, 'matchup Briar 2-0 (100%)');

// 1er vs 2e joueur : 1er = g1(V) g3(V) → 100% ; 2e = g2(D) g4(V) → 50%.
eq(agg.firstSecond.first.winrate, 100, 'winrate 1er joueur');
eq(agg.firstSecond.second.winrate, 50, 'winrate 2e joueur');

// Perf cartes agrégée : Brutal Assault joué 3 fois sur 2 parties.
const ba = agg.cardPerf.find(c => c.name === 'Brutal Assault');
assert(ba && ba.played === 3 && ba.games === 2, 'carte Brutal Assault agrégée (3 joués / 2 parties)');

// Régression perf cartes : compteurs en string + doublon dans une même partie.
// - played doit être SOMMÉ numériquement (3), pas concaténé ("0010000").
// - games doit compter les PARTIES distinctes (2), pas les entrées de cartes (3).
const cardBugEntries = [
  { gameId: 'c1', record: mkRec({ iWon: true, oppHero: 'Kano', first: true, date: '2026-07-01T10:00:00Z',
      cards: [ { name: 'Quick Succession', played: '0', pitched: '1' },
               { name: 'Quick Succession', played: '1', pitched: '0' } ] }) },
  { gameId: 'c2', record: mkRec({ iWon: true, oppHero: 'Kano', first: true, date: '2026-07-02T10:00:00Z',
      cards: [ { name: 'Quick Succession', played: '2', pitched: '0' } ] }) }
];
const qs = Dashboard.aggregate(cardBugEntries, {}).cardPerf.find(c => c.name === 'Quick Succession');
eq(qs && qs.played, 3, 'perf cartes : played sommé numériquement (pas de concaténation)');
eq(qs && qs.games, 2, 'perf cartes : games = parties distinctes (pas entrées de cartes)');

// Instants « cyclés » via le pouvoir de héros d'Oscilio (défausse d'un instant
// pour piocher) : activation de MA carte-héros suivie de « Card chosen: X ».
// Motif réel du log : « <moi> activated Oscilio… » / « Card chosen: <instant> »
// / « Resolving activated ability of Oscilio. ». On compte l'instant DÉFAUSSÉ.
const heroTurn = (events) => ({ player: 'Oscilio', events });
const oscEntries = [
  // G1 : Flash Bolt cyclée 2×, + jouée 1× (endStats). Activation nommée en entier.
  { gameId: 'o1', record: mkRec({ iWon: true, myHero: 'Oscilio, Constella Intelligence', myName: 'Oscilio', oppHero: 'Briar', first: true, date: '2026-07-01T10:00:00Z',
      cards: [ { name: 'Flash Bolt', played: 1 }, { name: 'Aether Flare', played: 2 } ],
      turns: [ heroTurn([
        { type: 'activated', player: 'Oscilio', card: 'Oscilio, Constella Intelligence' },
        { type: 'cardChosen', card: 'Flash Bolt' },
        { type: 'resolving', card: 'Oscilio, Constella Intelligence' },
        { type: 'played', player: 'Oscilio', card: 'Aether Flare' },
        // 2e cyclage, activation nommée « Oscilio » (forme courte) → matching préfixe.
        { type: 'activated', player: 'Oscilio', card: 'Oscilio' },
        { type: 'cardChosen', card: 'Flash Bolt' }
      ]) ] }) },
  // G2 : Flash Bolt cyclée 1×.
  { gameId: 'o2', record: mkRec({ iWon: false, myHero: 'Oscilio, Constella Intelligence', myName: 'Oscilio', oppHero: 'Briar', first: false, date: '2026-07-02T10:00:00Z',
      cards: [ { name: 'Aether Flare', played: 3 } ],
      turns: [ heroTurn([
        { type: 'activated', player: 'Oscilio', card: 'Oscilio, Constella Intelligence' },
        { type: 'cardChosen', card: 'Flash Bolt' }
      ]) ] }) }
];
const oscAgg = Dashboard.aggregate(oscEntries, { myHero: 'Oscilio, Constella Intelligence' });
const flash = oscAgg.cardPerf.find(c => c.name === 'Flash Bolt');
eq(flash && flash.cycled, 3, 'Oscilio : Flash Bolt cyclée 3× (2 parties)');
eq(flash && flash.played, 1, 'Oscilio : Flash Bolt jouée 1× (endStats)');
eq(flash && flash.games, 2, 'Oscilio : Flash Bolt vue sur 2 parties');
// L'activation d'une carte non-héros ne doit pas compter comme cyclage.
const oscNoise = Dashboard.aggregate([
  { gameId: 'o3', record: mkRec({ iWon: true, myHero: 'Oscilio, Constella Intelligence', myName: 'Oscilio', oppHero: 'Briar', first: true, date: '2026-07-03T10:00:00Z',
      turns: [ heroTurn([
        { type: 'activated', player: 'Oscilio', card: 'Codex of Bounty' }, // capacité de carte, pas le héros
        { type: 'cardChosen', card: 'Flash Bolt' }
      ]) ] }) }
], {});
const noise = oscNoise.cardPerf.find(c => c.name === 'Flash Bolt');
assert(!noise || !noise.cycled, 'cyclage : activation d\'une carte non-héros ne compte pas');
// Un héros sans ce pouvoir → aucun compteur cycled (colonne masquée).
const briCyc = Dashboard.aggregate(entries, {}).cardPerf.find(c => c.name === 'Brutal Assault');
assert(briCyc && !briCyc.cycled, 'cyclage : héros sans pouvoir de défausse → cycled 0/absent');

// Filtre héros adverse.
eq(Dashboard.aggregate(entries, { oppHero: 'Briar' }).global.games, 2, 'filtre héros adverse');

// Variantes d'orthographe d'un même héros (nom officiel vs libellé dérivé de l'id) → une seule ligne de MU.
const dupAgg = Dashboard.aggregate([
  { gameId: 'v1', record: mkRec({ iWon: true, myHero: 'Briar', oppHero: 'Ser Boltyn Breaker Of Dawn', first: true, date: '2026-07-01T10:00:00Z' }) },
  { gameId: 'v2', record: mkRec({ iWon: false, myHero: 'Briar', oppHero: 'Ser Boltyn, Breaker of Dawn', first: true, date: '2026-07-02T10:00:00Z' }) }
], {});
eq(dupAgg.byMatchup.length, 1, 'orthographes d\'un même héros fusionnées');
eq(dupAgg.byMatchup[0].hero, 'Ser Boltyn, Breaker of Dawn', 'variante officielle (virgule) affichée');

// Filtre « mon héros » + facette myHeroes.
const meEntries = [
  { gameId: 'm1', record: mkRec({ iWon: true, myHero: 'Briar', oppHero: 'Kano', first: true, date: '2026-07-01T10:00:00Z' }) },
  { gameId: 'm2', record: mkRec({ iWon: false, myHero: 'Dorinthea', oppHero: 'Kano', first: false, date: '2026-07-02T10:00:00Z' }) }
];
const aggMe = Dashboard.aggregate(meEntries, {});
assert(aggMe.facets.myHeroes.length === 2 && aggMe.facets.myHeroes.indexOf('Dorinthea') >= 0, 'facette « mes héros » (2 valeurs)');
eq(Dashboard.aggregate(meEntries, { myHero: 'Briar' }).global.games, 1, 'filtre « mon héros »');

// Winrate par héros joué (« tes decks »).
const briHero = aggMe.byMyHero.find(h => h.hero === 'Briar');
const dorHero = aggMe.byMyHero.find(h => h.hero === 'Dorinthea');
assert(briHero && briHero.games === 1 && briHero.winrate === 100, 'byMyHero Briar 1-0 (100%)');
assert(dorHero && dorHero.games === 1 && dorHero.winrate === 0, 'byMyHero Dorinthea 0-1 (0%)');

// Date de dernière partie par héros joué (tri « du plus récent au plus ancien »
// dans le carrousel du dashboard).
eq(briHero.lastPlayed, Date.parse('2026-07-01T10:00:00Z'), 'byMyHero Briar : lastPlayed = 01/07');
eq(dorHero.lastPlayed, Date.parse('2026-07-02T10:00:00Z'), 'byMyHero Dorinthea : lastPlayed = 02/07');
const recentOrder = aggMe.byMyHero.slice().sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0) || b.games - a.games).map(h => h.hero);
eq(recentOrder.join(','), 'Dorinthea,Briar', 'héros triés du plus récemment joué au plus ancien');

// 1er/2e joueur détaillé par matchup : Dorinthea → g1 1er(V), g2 2e(D).
const dorMu = agg.byMatchup.find(m => m.hero === 'Dorinthea');
assert(dorMu && dorMu.first.games === 1 && dorMu.first.winrate === 100, 'byMatchup Dorinthea 1er : 1-0 (100%)');
assert(dorMu && dorMu.second.games === 1 && dorMu.second.winrate === 0, 'byMatchup Dorinthea 2e : 0-1 (0%)');
// 1er/2e par héros joué : Briar joué 4 fois → 1er g1,g3 (2-0), 2e g2,g4 (1-1 → 50%).
const briMy = agg.byMyHero.find(h => h.hero === 'Briar');
assert(briMy && briMy.first.winrate === 100 && briMy.second.winrate === 50, 'byMyHero Briar 1er 100% / 2e 50%');

// Meilleurs / pires matchups : Briar (2-0, 100%) devant Dorinthea (1-1, 50%).
// Briar 2-0 (100%) est favorable ; Dorinthea est à 50 % (ni l'un ni l'autre),
// donc « pires » est vide ici.
assert(agg.bestMatchups[0].hero === 'Briar', 'meilleur matchup = Briar (100%)');
eq(agg.worstMatchups.length, 0, 'aucun pire matchup (pas de matchup < 50%)');

// Régression : un matchup à 100 % ne doit JAMAIS apparaître dans les pires.
// Seuls > 50 % → meilleurs, < 50 % → pires ; un matchup à 50 % (Fai) n'est
// dans aucune des deux colonnes.
const bwEntries = [
  { gameId: 'w1', record: mkRec({ iWon: true,  oppHero: 'Lexi', first: true,  date: '2026-07-01T10:00:00Z' }) },
  { gameId: 'w2', record: mkRec({ iWon: true,  oppHero: 'Lexi', first: false, date: '2026-07-02T10:00:00Z' }) },
  { gameId: 'w3', record: mkRec({ iWon: false, oppHero: 'Kano', first: true,  date: '2026-07-03T10:00:00Z' }) },
  { gameId: 'w4', record: mkRec({ iWon: false, oppHero: 'Kano', first: false, date: '2026-07-04T10:00:00Z' }) },
  { gameId: 'w5', record: mkRec({ iWon: true,  oppHero: 'Fai',  first: true,  date: '2026-07-05T10:00:00Z' }) },
  { gameId: 'w6', record: mkRec({ iWon: false, oppHero: 'Fai',  first: false, date: '2026-07-06T10:00:00Z' }) }
];
const bwAgg = Dashboard.aggregate(bwEntries, {});
assert(bwAgg.bestMatchups.length === 1 && bwAgg.bestMatchups[0].hero === 'Lexi', 'meilleur = Lexi (100%)');
assert(bwAgg.worstMatchups.length === 1 && bwAgg.worstMatchups[0].hero === 'Kano', 'pire = Kano (0%)');
assert(!bwAgg.worstMatchups.some(m => m.winrate >= 50), 'aucun matchup ≥ 50% dans les pires (régression Lexi)');
assert(!bwAgg.bestMatchups.concat(bwAgg.worstMatchups).some(m => m.hero === 'Fai'), 'matchup à 50% (Fai) dans aucune colonne');

// Cartes en victoire vs défaite : Brutal Assault en V (g1) et en D (g2) → 50%.
const baWL = agg.cardWinLoss.find(c => c.name === 'Brutal Assault');
assert(baWL && baWL.gamesWon === 1 && baWL.gamesLost === 1 && baWL.winrate === 50, 'carte V/D Brutal Assault 1V/1D (50%)');

// Tendance : un point par partie décidée (4 hors IA).
eq(agg.trend.length, 4, 'tendance : 4 points');

// ---------- Tags (métadonnées d'entrée, filtre dashboard) ----------
console.log('Tags —');
const tagEntries = [
  { gameId: 't1', tags: ['gone'],  record: mkRec({ iWon: true,  oppHero: 'Kano', first: true,  date: '2026-07-01T10:00:00Z' }) },
  { gameId: 't2', tags: ['Gone'],  record: mkRec({ iWon: false, oppHero: 'Kano', first: false, date: '2026-07-02T10:00:00Z' }) },
  { gameId: 't3', tags: ['spell'], record: mkRec({ iWon: true,  oppHero: 'Kano', first: true,  date: '2026-07-03T10:00:00Z' }) },
  { gameId: 't4',                  record: mkRec({ iWon: true,  oppHero: 'Kano', first: true,  date: '2026-07-04T10:00:00Z' }) }
];
const tagAll = Dashboard.aggregate(tagEntries, {});
eq(tagAll.global.games, 4, 'tags: sans filtre → 4 parties');
// Facette : « gone » (dédup insensible casse) + « spell » = 2 tags.
eq(tagAll.facets.tags.length, 2, 'facette tags dédupliquée (2)');
// Filtre tag « gone » insensible à la casse → t1 + t2 (1 victoire sur 2).
const goneAgg = Dashboard.aggregate(tagEntries, { tag: 'gone' });
eq(goneAgg.global.games, 2, 'filtre tag « gone » (insensible casse) → 2 parties');
eq(goneAgg.global.wins, 1, 'filtre tag « gone » → 1 victoire');
eq(Dashboard.aggregate(tagEntries, { tag: 'spell' }).global.games, 1, 'filtre tag « spell » → 1 partie');
eq(Dashboard.aggregate(tagEntries, { tag: 'inexistant' }).global.games, 0, 'filtre tag inconnu → 0 partie');

// ---------- Carrousel : le filtre format restreint la liste des héros joués ----------
// (byMyHero alimente le carrousel ; la facette formats doit rester complète.)
console.log('Carrousel/format —');
const fmtHeroEntries = [
  { gameId: 'f1', record: mkRec({ iWon: true, myHero: 'Briar',     oppHero: 'Kano', first: true, date: '2026-07-01T10:00:00Z', format: 'blitz' }) },
  { gameId: 'f2', record: mkRec({ iWon: true, myHero: 'Dorinthea', oppHero: 'Kano', first: true, date: '2026-07-02T10:00:00Z', format: 'cc' }) }
];
const ccAgg = Dashboard.aggregate(fmtHeroEntries, { format: 'cc' });
const ccHeroes = ccAgg.byMyHero.filter(m => m.hero !== '(inconnu)');
assert(ccHeroes.length === 1 && ccHeroes[0].hero === 'Dorinthea', 'byMyHero restreint au format (Briar exclu en cc)');
eq(ccAgg.facets.formats.length, 2, 'facette formats complète malgré le filtre (blitz + cc)');

// ---------- Board replay : équipement détruit retiré du plateau ----------
console.log('Board replay —');
// Fidélité navigateur : boardreplay lit `root.TalisharParser.normName` (fusion des
// « // », tirets, apostrophes…). En Node il capte `root = self` AU CHARGEMENT — on
// câble donc `self.TalisharParser` LE TEMPS du require, sinon la normalisation
// retombe sur un simple lowercase et masque les régressions liées aux noms (ex.
// carte double-face « Comet Storm // Shock » vs instantané « Comet Storm  Shock »).
// On restaure aussitôt `self` : les autres modules (db, sync, replay…) exportent
// via `root === module.exports` et cassent si `self` reste défini pendant leur require.
const _prevSelf = global.self;
global.self = { TalisharParser: Parser, CardImages: {} };
const BR = require('../js/boardreplay.js');
if (_prevSelf === undefined) delete global.self; else global.self = _prevSelf;
const eqGame = {
  myName: 'Me', oppName: 'Opp',
  players: {
    me: { hero: 'Oscilio', equipment: { head: { name: 'Helm of Might and Magic' } } },
    opp: { hero: 'Kano', equipment: { arms: { name: 'Claw of Vynserakai' } } }
  },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: ['Card A'], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Card A' },
      { type: 'destroyed', card: 'Helm of Might and Magic', detail: 'and prevented 1 arcane damage' },
      { type: 'combatResult', hit: false }
    ] }
  ]
};
const eqTl = BR.buildTimeline(eqGame);
const eqLast = eqTl.steps[eqTl.steps.length - 1];
assert(eqLast.state.meEquipGone.indexOf('helm of might and magic') >= 0, 'équipement détruit (moi) suivi dans l\'état final');
eq(eqLast.state.oppEquipGone.length, 0, 'équipement adverse intact (non retiré)');
eq(eqTl.steps[0].state.meEquipGone.length, 0, 'équipement présent avant sa destruction (bannière)');

// Repli d'images Talishar : table nom → identifiant EXACT tirée du log.
const span = (id, nm) => "<span onmouseover=\"ShowDetail(event,'./WebpImages/" + id + ".webp')\" onmouseout='HideCardDetail()'>" + nm + '</span>';
const idGame = {
  myName: 'Me', oppName: 'Opp',
  players: {
    me: { hero: 'Dr. Mortimer, Blight of the Pits', equipment: { arms: { name: 'Cadaver Handlers', id: 'cadaver_handlers' } } },
    opp: { hero: 'Dorinthea Ironsong', equipment: {} }
  },
  endStats: { me: { heroId: 'dr_mortimer_blight_of_the_pits', oppHeroId: 'dorinthea_ironsong' } },
  rawChatLog: [
    'Player 1 played ' + span('inertia_trap_red', 'Inertia Trap'),
    'Player 2 played ' + span('run_through_red', 'Run Through') + ' and ' + span('run_through_blue', 'Run Through'),
    'Player 1 played ' + span('fyendals_spring_tunic', 'Fyendal&#39;s Spring Tunic'),
    'Player 1 ' + span('ARC000', 'Bogus Upper')
  ],
  lifeSeries: { me: [40], opp: [40] },
  turns: [{ player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [
    { type: 'played', player: 'Me', card: 'Viral Diffusion', cardId: 'viral_diffusion_red', pitch: 1 }
  ] }]
};
const ids = BR.buildTimeline(idGame).cardIds;
eq(BR.pickCardId(ids, 'Inertia Trap', null), 'inertia_trap_red', 'id unique sans pitch → retenu');
eq(BR.pickCardId(ids, 'Inertia Trap', 3), null, 'pitch bleu mais seul le rouge vu → aucune image (pas de mauvaise couleur)');
eq(BR.pickCardId(ids, 'Run Through', null), null, 'deux couleurs vues, pitch inconnu → ambigu → rien');
eq(BR.pickCardId(ids, 'Run Through', 3), 'run_through_blue', 'pitch connu → impression de cette couleur');
eq(BR.pickCardId(ids, 'Cadaver Handlers', null), 'cadaver_handlers', 'équipement : id du bloc META');
eq(BR.pickCardId(ids, 'Cadaver Handlers', 2), 'cadaver_handlers', 'mono-impression : pitch ignoré');
eq(BR.pickCardId(ids, 'Dr. Mortimer, Blight of the Pits', null), 'dr_mortimer_blight_of_the_pits', 'héros : heroId des stats de fin');
eq(BR.pickCardId(ids, "Fyendal's Spring Tunic", null), 'fyendals_spring_tunic', 'entité HTML décodée dans le nom');
eq(BR.pickCardId(ids, 'Viral Diffusion', 1), 'viral_diffusion_red', 'id porté par un événement');
eq(BR.pickCardId(ids, 'Bogus Upper', null), null, 'identifiant non conforme (majuscules) ignoré');
eq(BR.pickCardId(ids, 'Carte Inconnue', null), null, 'carte jamais vue → rien');

// Fin de partie hors combat (dégâts d'arcane via activation) → étape terminale.
const winGame = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [40], opp: [3] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [
      { type: 'activated', player: 'Me', card: 'Volzar, Meteor Storm' },
      { type: 'damageTaken', player: 'Opp', amount: 3 },
      { type: 'gameWon', player: 'Me' }
    ] }
  ]
};
const winLast = BR.buildTimeline(winGame).steps.slice(-1)[0];
eq(winLast.stage.type, 'end', 'étape terminale de victoire poussée');
assert(/gagne/.test(winLast.stage.big) && /Oscilio/.test(winLast.stage.big), 'bannière de victoire nomme le vainqueur');
assert(/coup fatal\s*:\s*Volzar/.test(winLast.stage.sub), 'coup fatal = dernière action (Volzar)');
assert(/Bravo 0 PV/.test(winLast.stage.sub), 'perdant affiché à 0 PV');

// Équipement activé → marqué « utilisé » ce tour, réarmé au tour suivant.
const usedGame = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: { legs: { name: 'Lightning Greaves' } } }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [ { type: 'activated', player: 'Me', card: 'Lightning Greaves' } ] },
    { player: 'Opp', label: 'Opp — Tour 2', hand: [], arsenal: [], events: [ { type: 'played', player: 'Opp', card: 'Some Attack' }, { type: 'combatResult', hit: false } ] }
  ]
};
const usedTl = BR.buildTimeline(usedGame);
assert(usedTl.steps.some(s => (s.state.meEquipUsed || []).indexOf('lightning greaves') >= 0), 'équipement activé marqué « utilisé » ce tour');
eq(usedTl.steps[usedTl.steps.length - 1].state.meEquipUsed.length, 0, '« utilisé » réarmé au tour suivant');

// Arme activée → NON grisée (exclue du « utilisé »).
const wpnTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: { weaponL: { name: 'Anothos' } } }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [40], opp: [40] },
  turns: [ { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [ { type: 'activated', player: 'Me', card: 'Anothos' } ] } ]
});
assert(wpnTl.steps.every(s => (s.state.meEquipUsed || []).indexOf('anothos') < 0), 'arme activée NON grisée');

// ── Compteurs d'ÉQUIPEMENT par tour (Tunic 1/2/3, -1 counters) ────────────────
// A. Parser : le bloc EQUIP COUNTERS est extrait, exposé et rattaché par tour.
const ctrRaw = [
  '=== Talishar game 900 — test ===', '',
  "Me's turn 1 has begun.", 'Me played Card A',
  "Opp's turn 2 has begun.", 'Opp played Card B',
  "Me's turn 3 has begun.", 'Me played Card C', '',
  '=== EQUIP COUNTERS (compteurs d\'équipement par tour : toi | adversaire) ===',
  '[Me #1] me: chest=1 | opp: (aucun)',
  '[Opp #2] me: chest=2 | opp: arms=-1',
  '[Me #3] me: chest=3, weaponR=-2 | opp: arms=-1', '',
  '=== META ===', 'me: Me', 'opp: Opp', ''
].join('\n');
const ctrRec = Parser.parse(ctrRaw);
assert(ctrRec.snapshots && ctrRec.snapshots.equipCounters, 'EQUIP COUNTERS : bloc exposé dans record.snapshots');
assert(ctrRec.health.ok === true, 'EQUIP COUNTERS : le bloc ne casse pas l\'analyse (santé ok)');
// Version de schéma bumpée (≥2) → déclenche le re-parse des parties déjà en cache
// (mergeCloudGames) pour propager les compteurs aux parties captées avant la MAJ.
assert(Parser.SCHEMA_VERSION >= 2, 'schéma : SCHEMA_VERSION bumpée (≥2) pour l\'ajout des compteurs');
eq(ctrRec.schemaVersion, Parser.SCHEMA_VERSION, 'schéma : le record porte la version courante');
const ctrT3 = ctrRec.turns.find(t => t.turnNumber === 3 && t.player === 'Me');
assert(ctrT3 && ctrT3.equipCounters && ctrT3.equipCounters.me.chest === 3, 'EQUIP COUNTERS : Tunic (chest) captée à 3 au tour 3');
eq(ctrT3.equipCounters.me.weaponR, -2, 'EQUIP COUNTERS : arme à -2 (counter négatif) au tour 3');
eq(ctrT3.equipCounters.opp.arms, -1, 'EQUIP COUNTERS : équipement adverse à -1');

// B. buildTimeline : la valeur du compteur remonte dans l'état de chaque étape.
const ctrTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: {
    me: { hero: 'Oscilio', equipment: { chest: { name: 'Fyendal\'s Spring Tunic' } } },
    opp: { hero: 'Bravo', equipment: { arms: { name: 'Ironrot Legs' } } }
  },
  lifeSeries: { me: [40, 40, 40], opp: [40, 40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], equipCounters: { me: { chest: 1 }, opp: {} }, events: [ { type: 'played', player: 'Me', card: 'Card A' } ] },
    { player: 'Opp', label: 'Opp — Tour 2', hand: [], arsenal: [], equipCounters: { me: { chest: 2 }, opp: { arms: -1 } }, events: [ { type: 'played', player: 'Opp', card: 'Card B' }, { type: 'combatResult', hit: false } ] },
    { player: 'Me', label: 'Me — Tour 3', hand: [], arsenal: [], equipCounters: { me: { chest: 3 }, opp: { arms: -1 } }, events: [ { type: 'played', player: 'Me', card: 'Card C' } ] }
  ]
});
eq(ctrTl.steps[0].state.meEquipCounters.chest, 1, 'compteur : Tunic (chest) à 1 dès la 1re étape');
const ctrLast = ctrTl.steps[ctrTl.steps.length - 1];
eq(ctrLast.state.meEquipCounters.chest, 3, 'compteur : Tunic (chest) à 3 à la dernière étape');
eq(ctrLast.state.oppEquipCounters.arms, -1, 'compteur : équipement adverse à -1 suivi par étape');

// C. Rétro-compat : une partie SANS bloc (vieux log) → aucun compteur, pas d'erreur.
assert(eqTl.steps.every(s => s.state.meEquipCounters && Object.keys(s.state.meEquipCounters).length === 0
  && s.state.oppEquipCounters && Object.keys(s.state.oppEquipCounters).length === 0),
  'compteur : bloc absent (vieux log) → maps vides, aucune erreur');

// D. Compteurs de BLOCAGE « -1 » (battleworn, grabber ≥ v1.31) : clé « slot.def »,
//    distincte des charges (« slot ») — les deux cohabitent sur le même slot.
const defRaw = [
  '=== Talishar game 902 — test ===', '',
  "Me's turn 1 has begun.", 'Me played Card A', '',
  '=== EQUIP COUNTERS (compteurs d\'équipement par tour : toi | adversaire) ===',
  '[Me #1] me: chest=3, chest.def=-1 | opp: legs.def=-2, arms.def=-1', '',
  '=== META ===', 'me: Me', 'opp: Opp', ''
].join('\n');
const defT1 = Parser.parse(defRaw).turns.find(t => t.turnNumber === 1);
eq(defT1.equipCounters.me['chest.def'], -1, 'EQUIP COUNTERS : compteur de blocage -1 (clé pointée) lu');
eq(defT1.equipCounters.me.chest, 3, 'EQUIP COUNTERS : charges du MÊME slot conservées à part');
eq(defT1.equipCounters.opp['legs.def'], -2, 'EQUIP COUNTERS : blocage adverse à -2');
eq(defT1.equipCounters.opp['arms.def'], -1, 'EQUIP COUNTERS : 2e slot adverse à -1');

// ── Zone « SOUL » par tour (Boltyn, Breaker of Dawn…) ────────────────────────
// A. Parser : le bloc SOUL SNAPSHOTS est extrait (nombre + noms si révélés) et
//    rattaché par tour ; les noms sont optionnels (entre parenthèses).
const soulRaw = [
  '=== Talishar game 901 — test ===', '',
  "Me's turn 1 has begun.", 'Me played Card A',
  "Opp's turn 2 has begun.", 'Opp played Card B',
  "Me's turn 3 has begun.", 'Me played Card C', '',
  '=== SOUL SNAPSHOTS (zone soul : nombre — noms entre parenthèses si révélés : toi | adversaire) ===',
  '[Me #1] me: 1 | opp: 0',
  '[Opp #2] me: 2 | opp: 0',
  '[Me #3] me: 3 (Sonata Prelude, Cindering Foothills, Sink Below) | opp: 0', '',
  '=== META ===', 'me: Me', 'opp: Opp', ''
].join('\n');
const soulRec = Parser.parse(soulRaw);
assert(soulRec.snapshots && soulRec.snapshots.soul, 'SOUL : bloc exposé dans record.snapshots');
assert(soulRec.health.ok === true, 'SOUL : le bloc ne casse pas l\'analyse (santé ok)');
const soulT3 = soulRec.turns.find(t => t.turnNumber === 3 && t.player === 'Me');
assert(soulT3 && soulT3.soul && soulT3.soul.me.count === 3, 'SOUL : nombre (3) capté au tour 3');
eq(soulT3.soul.me.cards.length, 3, 'SOUL : 3 noms révélés capté au tour 3');
assert(soulT3.soul.me.cards.indexOf('Sonata Prelude') >= 0, 'SOUL : nom de carte de la soul extrait');
eq(soulT3.soul.opp.count, 0, 'SOUL : soul adverse à 0');
const soulT1 = soulRec.turns.find(t => t.turnNumber === 1 && t.player === 'Me');
assert(soulT1 && soulT1.soul.me.count === 1 && soulT1.soul.me.cards.length === 0, 'SOUL : nombre seul (sans noms) capté au tour 1');

// B. buildTimeline : le nombre ET les noms remontent dans l'état, et usesSoul est vrai.
const soulTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Boltyn, Breaker of Dawn', equipment: {} }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [40, 40, 40], opp: [40, 40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], soul: { me: { count: 1, cards: [] }, opp: { count: 0, cards: [] } }, events: [ { type: 'played', player: 'Me', card: 'Card A' } ] },
    { player: 'Opp', label: 'Opp — Tour 2', hand: [], arsenal: [], soul: { me: { count: 2, cards: [] }, opp: { count: 0, cards: [] } }, events: [ { type: 'played', player: 'Opp', card: 'Card B' }, { type: 'combatResult', hit: false } ] },
    { player: 'Me', label: 'Me — Tour 3', hand: [], arsenal: [], soul: { me: { count: 3, cards: ['Sonata Prelude', 'Cindering Foothills', 'Sink Below'] }, opp: { count: 0, cards: [] } }, events: [ { type: 'played', player: 'Me', card: 'Card C' } ] }
  ]
});
assert(soulTl.usesSoul.me === true, 'SOUL : usesSoul.me vrai quand J\'ai une soul');
assert(soulTl.usesSoul.opp === false, 'SOUL : usesSoul.opp faux quand l\'adversaire n\'en a pas');
eq(soulTl.steps[0].state.meSoulCount, 1, 'SOUL : compteur à 1 dès la 1re étape');
const soulLast = soulTl.steps[soulTl.steps.length - 1];
eq(soulLast.state.meSoulCount, 3, 'SOUL : compteur à 3 à la dernière étape');
eq(soulLast.state.meSoul.length, 3, 'SOUL : noms remontés dans l\'état à la dernière étape');
eq(soulLast.state.oppSoulCount, 0, 'SOUL : soul adverse à 0 dans l\'état');

// C. Rétro-compat : une partie SANS bloc (vieux log / héros sans soul) → aucune
//    soul, usesSoul faux, aucune erreur.
assert(eqTl.usesSoul.me === false && eqTl.usesSoul.opp === false, 'SOUL : usesSoul faux des 2 côtés quand aucune soul (rétro-compat)');
assert(eqTl.steps.every(s => s.state.meSoulCount === 0 && s.state.oppSoulCount === 0
  && s.state.meSoul.length === 0 && s.state.oppSoul.length === 0),
  'SOUL : bloc absent (vieux log) → compteurs à 0 et listes vides, aucune erreur');

// D. Soul de l'ADVERSAIRE seulement (j'affronte un Boltyn sans en jouer un) :
//    l'emplacement n'apparaît QUE de son côté — pas de zone vide à vie chez moi.
const soulOppTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Bravo', equipment: {} }, opp: { hero: 'Boltyn, Breaker of Dawn', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], soul: { me: { count: 0, cards: [] }, opp: { count: 0, cards: [] } }, events: [ { type: 'played', player: 'Me', card: 'Card A' } ] },
    { player: 'Opp', label: 'Opp — Tour 2', hand: [], arsenal: [], soul: { me: { count: 0, cards: [] }, opp: { count: 2, cards: [] } }, events: [ { type: 'played', player: 'Opp', card: 'Card B' } ] }
  ]
});
assert(soulOppTl.usesSoul.opp === true, 'SOUL : usesSoul.opp vrai quand SEUL l\'adversaire a une soul');
assert(soulOppTl.usesSoul.me === false, 'SOUL : aucun emplacement soul chez moi quand seul l\'adversaire en a une');
eq(soulOppTl.steps[soulOppTl.steps.length - 1].state.oppSoulCount, 2, 'SOUL : compteur adverse suivi par étape');

// ── CHARGE (carte envoyée dans la soul : Ser Boltyn, Breaker of Dawn…) ───────
// A. Parser : « <Carte> was charged. » devient un événement dédié (plus « unknown »).
eq(Parser.classifyLine('Sonata Prelude was charged.').type, 'charged', 'CHARGE : ligne classée en événement charged');
eq(Parser.classifyLine('Sonata Prelude was charged.').card, 'Sonata Prelude', 'CHARGE : carte extraite');
eq(Parser.classifyLine('Cindering Foothills was banished.').type, 'banished', 'CHARGE : le bannissement reste distinct de la charge');

// B. Parser : le compteur officiel « charged » d'END GAME STATS remonte par carte.
const chargedRaw = '=== Talishar game 77 — test ===\n\n' +
  "Boltyn's turn 1 has begun.\nBoltyn played Sigil of Solace\nSonata Prelude was charged.\n" +
  '\n=== META ===\nme: Boltyn\nmy_hero: Ser Boltyn, Breaker of Dawn (ser_boltyn_breaker_of_dawn)\n' +
  '\n=== END GAME STATS (Talishar, JSON) ===\n' +
  JSON.stringify({ myPlayerID: 1, byPlayer: { 1: { winner: 1, turns: 1, cardResults: [
    { cardName: 'Sonata Prelude', played: 1, charged: 2 },
    { cardName: 'Sigil of Solace', played: 1 }
  ] }, 2: { winner: 1, turns: 1 } } }) + '\n';
const chRec2 = Parser.parse(chargedRaw);
const sonata = chRec2.endStats.me.cards.find(c => c.name === 'Sonata Prelude');
eq(sonata && sonata.charged, 2, 'CHARGE : compteur « charged » lu dans END GAME STATS');
const sigil = chRec2.endStats.me.cards.find(c => c.name === 'Sigil of Solace');
eq(sigil && sigil.charged, 0, 'CHARGE : carte jamais chargée → 0 (pas undefined)');

// C. buildTimeline : la carte chargée QUITTE la main (sinon elle y restait
//    affichée jusqu'au tour suivant) et une étape l'explique.
const chargeTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Ser Boltyn, Breaker of Dawn', equipment: {} }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: ['Sonata Prelude', 'Bolt of Courage'], arsenal: [],
      soul: { me: { count: 0, cards: [] }, opp: { count: 0, cards: [] } },
      events: [ { type: 'charged', card: 'Sonata Prelude' }, { type: 'played', player: 'Me', card: 'Bolt of Courage' } ] }
  ]
});
const chargeStep = chargeTl.steps.find(s => s.stage && s.stage.soul);
assert(chargeStep, 'CHARGE : une étape dédiée matérialise la carte chargée');
eq(chargeStep && chargeStep.stage.card.nm, 'Sonata Prelude', 'CHARGE : la bonne carte dans l\'étape');
const chargeLast = chargeTl.steps[chargeTl.steps.length - 1];
assert(chargeLast.state.meHandCards.indexOf('Sonata Prelude') < 0, 'CHARGE : la carte chargée ne reste pas en main');

// D. Dashboard : « charged » agrégé par carte, et la part de charge entre dans
//    le calcul en % (Jouée + Défense + Pitch + Soul ≈ 100 %).
const boltynEntries = [
  { gameId: 'b1', record: mkRec({ iWon: true, myHero: 'Ser Boltyn, Breaker of Dawn', oppHero: 'Briar', first: true, date: '2026-08-01T10:00:00Z',
      cards: [ { name: 'Sonata Prelude', played: 1, charged: 2 } ] }) },
  { gameId: 'b2', record: mkRec({ iWon: false, myHero: 'Ser Boltyn, Breaker of Dawn', oppHero: 'Briar', first: false, date: '2026-08-02T10:00:00Z',
      cards: [ { name: 'Sonata Prelude', played: 1, charged: 0 } ] }) }
];
const boltynAgg = Dashboard.aggregate(boltynEntries, { myHero: 'Ser Boltyn, Breaker of Dawn' });
const sona = boltynAgg.cardPerf.find(c => c.name === 'Sonata Prelude');
eq(sona && sona.charged, 2, 'CHARGE : cartes chargées sommées sur les parties');
eq(sona && sona.games, 2, 'CHARGE : parties comptées normalement');
const colCharged = { key: 'charged' }, colPlayed = { key: 'played' };
eq(Dashboard.cardCellValue(colCharged, sona, 'total', 2), 2, 'CHARGE : mode total = nombre de charges');
eq(Dashboard.cardCellValue(colCharged, sona, 'pergame', 2), 1, 'CHARGE : mode par partie = 1 charge/partie');
eq(Math.round(Dashboard.cardCellValue(colCharged, sona, 'pct', 2)), 50, 'CHARGE : mode % = part des utilisations (2 chargées / 4 utilisations)');
eq(Math.round(Dashboard.cardCellValue(colPlayed, sona, 'pct', 2)), 50, 'CHARGE : la charge entre dans le dénominateur des autres colonnes');
// Héros sans soul : aucun compteur (colonne masquée côté UI).
const noSoul = Dashboard.aggregate(entries, {}).cardPerf.find(c => c.name === 'Brutal Assault');
assert(noSoul && !noSoul.charged, 'CHARGE : héros sans soul → charged 0/absent');

// Détection AUTO d'un équipement détruit via le cimetière (sans liste de cartes) :
// une pièce qui apparaît au cimetière est retirée du plateau (ex. Crown de bloc).
const crownTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: { head: { name: 'Crown of Providence' } } }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Opp', label: 'Opp — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] }, events: [ { type: 'played', player: 'Opp', card: 'Big Attack' }, { type: 'blocked', player: 'Me', cards: ['Crown of Providence'] }, { type: 'combatResult', hit: false } ] },
    { player: 'Me', label: 'Me — Tour 2', hand: [], arsenal: [], grave: { me: ['Crown of Providence'], opp: [] }, events: [ { type: 'played', player: 'Me', card: 'Whatever' }, { type: 'combatResult', hit: false } ] }
  ]
});
assert(crownTl.steps[0].state.meEquipGone.indexOf('crown of providence') < 0, 'Crown présente tant qu\'elle n\'est pas au cimetière (tour du bloc)');
assert(crownTl.steps[crownTl.steps.length - 1].state.meEquipGone.indexOf('crown of providence') >= 0, 'Crown retirée auto dès son apparition au cimetière (sans liste)');

// Détection auto vaut aussi pour le banni.
const banishTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: { legs: { name: 'Nullrune Boots' } } }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40], opp: [40] },
  turns: [ { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], banish: { me: ['Nullrune Boots'], opp: [] }, events: [] } ]
});
assert(banishTl.steps.slice(-1)[0].state.meEquipGone.indexOf('nullrune boots') >= 0, 'équipement banni détecté comme retiré');

// ---------- Dual-wield : 2 dagues identiques, une seule détruite (partie ZUP) ----------
// Bug réel : dual-wield (weaponL+weaponR, même nom affiché « Hunters Klaive »)
// détruit → le cimetière nomme la copie exacte avec son suffixe « R »
// (« Hunters Klaive R »). Avant le fix, tout était indexé par nom AFFICHÉ
// (stripé) → les 2 dagues partageaient la même clé, donc soit les 2 soit
// aucune disparaissaient jamais. Avec rawName (nom brut, avant strip), chaque
// copie a sa propre clé d'identité.
const dwRaw = [
  '=== Talishar game 1750692 — test ===', '',
  "Arakni Marionette activated Flick Knives",
  "Arakni Marionette's Hunter's Klaive was targeted",
  "Valda Seismic Impact's turn 1 has begun.",
  '', '=== META ===', 'me: Arakni Marionette', 'opp: Valda Seismic Impact',
  'my_equipment: weaponL=Hunters Klaive (hunters_klaive) | weaponR=Hunters Klaive R (hunters_klaive_r)',
  '', '=== GRAVEYARD SNAPSHOTS (cimetière : toi | adversaire) ===',
  '[OUVERTURE] me: (vide) | opp: (vide)',
  '[Valda Seismic Impact #1] me: Hunters Klaive R | opp: (vide)'
].join('\n');
const dwRec = Parser.parse(dwRaw);
eq(dwRec.players.me.equipment.weaponL.name, 'Hunters Klaive', 'dual-wield: weaponL nom affiché');
eq(dwRec.players.me.equipment.weaponR.name, 'Hunters Klaive', 'dual-wield: weaponR nom affiché (identique à weaponL)');
eq(dwRec.players.me.equipment.weaponR.rawName, 'Hunters Klaive R', 'dual-wield: weaponR garde son nom BRUT (avec « R »)');
eq(dwRec.players.me.equipment.weaponL.rawName, 'Hunters Klaive', 'dual-wield: weaponL sans suffixe → rawName = name');
const dwTl = BR.buildTimeline(dwRec);
const dwLast = dwTl.steps.slice(-1)[0].state;
assert(dwLast.meEquipGone.indexOf('hunters klaive r') >= 0, 'dual-wield: SEULE la copie détruite (weaponR) est marquée partie');
assert(dwLast.meEquipGone.indexOf('hunters klaive') < 0, 'dual-wield: la copie intacte (weaponL) n\'est PAS marquée partie (clé distincte)');

// ---------- Arme CRÉÉE en jeu (ex. Graphene Chelicera, pouvoir Arakni Orb-Weaver) ----------
// Absente de l'équipement de départ (META) et des formes de héros connues, mais
// activée puis attaquante dans la COMBAT CHAIN (autoritaire, cf. CLAUDE.md §7)
// et jamais vue au cimetière → détectée comme arme créée, visible sur le
// plateau à partir de son activation.
const cwTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Arakni, Marionette', equipment: {} }, opp: { hero: 'Opp', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      heroForm: { me: 'Arakni, Orb-Weaver', opp: 'Opp' },
      chain: [{ turn: 'Me#1', card: 'Graphene Chelicera', power: 14, defense: 0, kw: ['goAgain'] }],
      events: [
        { type: 'activated', player: 'Me', card: 'Graphene Chelicera' },
        { type: 'damageTaken', player: 'Opp', amount: 14 },
        { type: 'combatResult', hit: true, amount: 14 }
      ] }
  ]
});
eq((cwTl.players.me.createdWeapons || []).map(w => w.name).join(','), 'Graphene Chelicera', 'arme créée : détectée (activée + attaquante de la chaîne + jamais au cimetière)');

// Table (colonne Partie / duel) : défense EFFECTIVE du lien de combat portée par
// l'étape, taille du deck (LIFE SNAPSHOTS) portée par l'état.
const dkTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Me', equipment: {} }, opp: { hero: 'Opp', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Opp', label: 'Opp — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      life: { me: 40, opp: 40, myDeck: 53, oppDeck: 63 },
      chain: [{ turn: 'Opp#1', card: 'Dawnblade', power: 7, defense: 7, kw: [] }],
      events: [
        { type: 'activated', player: 'Opp', card: 'Dawnblade' },
        { type: 'blocked', player: 'Me', cards: ['Cut to the Chase'] },
        { type: 'combatResult', hit: false }
      ] }
  ]
});
const dkClash = dkTl.steps.filter(x => x.stage && x.stage.type === 'clash')[0];
assert(!!dkClash, 'duel : étape de combat produite');
eq(dkClash && dkClash.stage.atk.power, 7, 'duel : attaque effective');
eq(dkClash && dkClash.stage.atk.def, 7, 'duel : défense effective de la chaîne');
eq(dkTl.steps.slice(-1)[0].state.deck.me, 53, 'deck (moi) au début du tour');
eq(dkTl.steps.slice(-1)[0].state.deck.opp, 63, 'deck (adversaire) au début du tour');
eq(BR.buildTimeline(winGame).steps[0].state.deck.me, null, 'deck inconnu sans LIFE SNAPSHOTS → null (pas de fausse valeur)');
const cwSteps = cwTl.steps;
assert(cwSteps[0].state.meBorn.indexOf('graphene chelicera') < 0, 'arme créée : absente du plateau AVANT son activation');
assert(cwSteps.slice(-1)[0].state.meBorn.indexOf('graphene chelicera') >= 0, 'arme créée : présente sur le plateau à partir de son activation');
// Une carte activée qui finit tout de même au cimetière (pas une arme
// permanente) n'est PAS détectée comme arme créée, même en attaquant via la
// chaîne — le passage au cimetière signale une carte à usage unique.
const gravedTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: ['One-Shot Trinket'], opp: [] },
      chain: [{ turn: 'Me#1', card: 'One-Shot Trinket', power: 9, defense: 0, kw: [] }],
      events: [
        { type: 'activated', player: 'Me', card: 'One-Shot Trinket' },
        { type: 'damageTaken', player: 'Opp', amount: 9 },
        { type: 'combatResult', hit: true, amount: 9 }
      ] }
  ]
});
eq((gravedTl.players.me.createdWeapons || []).length, 0, 'arme créée : une carte activée finissant au cimetière n\'est PAS une arme');
// Une carte simplement PLAYED (jamais activated) n'est jamais candidate, même
// si elle attaque via la chaîne (ex. Spinal Crush).
const actionTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      chain: [{ turn: 'Me#1', card: 'Spinal Crush', power: 9, defense: 0, kw: [] }],
      events: [
        { type: 'played', player: 'Me', card: 'Spinal Crush' },
        { type: 'damageTaken', player: 'Opp', amount: 9 },
        { type: 'combatResult', hit: true, amount: 9 }
      ] }
  ]
});
eq((actionTl.players.me.createdWeapons || []).length, 0, 'arme créée : une carte simplement JOUÉE (Spinal Crush) n\'est PAS une arme');

// Défausse provoquée par une carte (ex. Golden Tipple) : la ligne « X was
// discarded » suit la résolution du jeu responsable → annotée sur l'étape de
// cette carte (petite pill Table) ET envoyée au cimetière du camp qui a joué.
// (1) Carte NON-attaque (tour sans combat) → étape « play ».
const discPlayTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      events: [
        { type: 'played', player: 'Me', card: 'Golden Tipple' },
        { type: 'resolving', card: 'Golden Tipple' },
        { type: 'discarded', card: 'Sawbones, Dock Hand' }
      ] }
  ]
});
const discPlayStep = discPlayTl.steps.map(s => s.stage).find(st => st.type === 'play' && st.card && st.card.nm === 'Golden Tipple');
assert(discPlayStep && (discPlayStep.discards || []).indexOf('Sawbones, Dock Hand') >= 0, 'défausse : annotée sur l\'étape de la carte responsable (play)');
assert(discPlayTl.steps.slice(-1)[0].state.meGrave.indexOf('Sawbones, Dock Hand') >= 0, 'défausse : carte envoyée au cimetière du joueur');

// (2) Carte d'ATTAQUE (chaîne) qui défausse en coût de jeu → l'annotation suit
// l'attaquant jusque dans l'échange (clash.atk.discards).
const discClashTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      chain: [{ turn: 'Me#1', card: 'Golden Tipple', power: 1, defense: 0, kw: [] }],
      events: [
        { type: 'played', player: 'Me', card: 'Golden Tipple' },
        { type: 'resolving', card: 'Golden Tipple' },
        { type: 'discarded', card: 'Sawbones, Dock Hand' },
        { type: 'damageTaken', player: 'Opp', amount: 1 },
        { type: 'combatResult', hit: true, amount: 1 }
      ] }
  ]
});
const discClashStep = discClashTl.steps.map(s => s.stage).find(st => st.type === 'clash' && st.atk && st.atk.nm === 'Golden Tipple');
assert(discClashStep && (discClashStep.atk.discards || []).indexOf('Sawbones, Dock Hand') >= 0, 'défausse : annotée sur l\'attaquant dans l\'échange (clash)');

// (3) Défausse par une capacité ACTIVÉE (ex. pouvoir de héros) → étape « play » activée.
const discActTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      events: [
        { type: 'activated', player: 'Me', card: 'Gravy Bones, Shipwrecked Looter' },
        { type: 'resolving', card: 'Gravy Bones, Shipwrecked Looter' },
        { type: 'discarded', card: 'Fiddler\'s Green' }
      ] }
  ]
});
const discActStep = discActTl.steps.map(s => s.stage).find(st => st.type === 'play' && st.act && st.card && st.card.nm === 'Gravy Bones, Shipwrecked Looter');
assert(discActStep && (discActStep.discards || []).indexOf('Fiddler\'s Green') >= 0, 'défausse : annotée sur une capacité activée');

// Révélation (« 👁️‍🗨️<joueur> reveals <Carte> ») : la carte révélée par un effet
// (Ravenous Rabble révèle le dessus du deck à la déclaration d'attaque) est
// annotée sur la carte responsable dans la vue Table.
// (1) Parseur : nom propre, y compris la variante « deck adverse ».
const revLine = Parser.classifyLine('👁️‍🗨️Me reveals Snatch');
eq(revLine.type, 'revealed', 'révélation : ligne classée en « revealed »');
eq(revLine.card, 'Snatch', 'révélation : nom de la carte révélée');
const revOpp = Parser.classifyLine("👁️‍🗨️Me reveals Sigil of Solace from their opponent's deck!");
eq(revOpp.card, 'Sigil of Solace', 'révélation : le suffixe « from their opponent\'s deck! » ne pollue pas le nom');
eq(revOpp.fromOpponentDeck, true, 'révélation : deck adverse marqué');

// (2) Table : carte d'ATTAQUE qui révèle (Ravenous Rabble) → annotation portée
// par l'attaquant jusque dans l'échange (clash.atk.reveals).
const revClashTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      chain: [{ turn: 'Me#1', card: 'Ravenous Rabble', power: 5, defense: 2, kw: [] }],
      events: [
        { type: 'played', player: 'Me', card: 'Ravenous Rabble' },
        { type: 'revealed', player: 'Me', card: 'Snatch' },
        { type: 'damageTaken', player: 'Opp', amount: 3 },
        { type: 'combatResult', hit: true, amount: 3 }
      ] }
  ]
});
const revClashStep = revClashTl.steps.map(s => s.stage).find(st => st.type === 'clash' && st.atk && st.atk.nm === 'Ravenous Rabble');
assert(revClashStep && (revClashStep.atk.reveals || []).indexOf('Snatch') >= 0, 'révélation : annotée sur l\'attaquant dans l\'échange (clash)');

// (3) Table : carte hors combat + révélation par l'ADVERSAIRE (clash, deck
// adverse) → le héros du révélateur préfixe le nom, sinon on croirait que c'est
// le joueur actif qui a révélé.
const revPlayTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'X', equipment: {} }, opp: { hero: 'Y', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], grave: { me: [], opp: [] },
      events: [
        { type: 'played', player: 'Me', card: 'Seek Horizon' },
        { type: 'revealed', player: 'Me', card: 'Snatch' },
        { type: 'revealed', player: 'Opp', card: 'Zipper Hit' }
      ] }
  ]
});
const revPlayStep = revPlayTl.steps.map(s => s.stage).find(st => st.type === 'play' && st.card && st.card.nm === 'Seek Horizon');
assert(revPlayStep && (revPlayStep.reveals || []).indexOf('Snatch') >= 0, 'révélation : annotée sur la carte responsable (play)');
assert(revPlayStep && (revPlayStep.reveals || []).indexOf('Y : Zipper Hit') >= 0, 'révélation adverse : préfixée par le héros qui révèle');

// Arsenal adverse — chemin CAPTÉ : le compte du tour fait autorité.
const arsCap = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'A', equipment: {} }, opp: { hero: 'B', equipment: {} } },
  lifeSeries: { me: [40], opp: [40] },
  turns: [ { player: 'Opp', label: 'Opp — Tour 1', hand: [], arsenal: [], oppArsenalCount: 1, events: [] } ]
});
eq(arsCap.steps.slice(-1)[0].state.oppArsenalCount, 1, 'arsenal adverse capté (compte du tour) affiché');

// Arsenal adverse — chemin INFÉRÉ (vieux log, pas de compte) : l'adversaire joue
// depuis l'arsenal → dos de carte affiché ce tour, puis vidé quand il la joue.
const arsInf = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'A', equipment: {} }, opp: { hero: 'B', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [ { type: 'played', player: 'Me', card: 'X' }, { type: 'combatResult', hit: false } ] },
    { player: 'Opp', label: 'Opp — Tour 2', hand: [], arsenal: [], events: [ { type: 'played', player: 'Opp', card: 'Y', fromArsenal: true }, { type: 'combatResult', hit: false } ] }
  ]
});
assert(arsInf.steps.some(s => s.turn === 'B — Tour 2' && s.stage.type === 'banner' && s.state.oppArsenalCount === 1), 'arsenal adverse inféré : dos affiché au tour où il joue depuis l\'arsenal');
eq(arsInf.steps.slice(-1)[0].state.oppArsenalCount, 0, 'arsenal adverse inféré : vidé après la carte jouée');

// Arcane TOTALEMENT prévenu (game 1943702, T11 Snapback) : réel 0 mais menace + pitchs
// adverses doivent quand même s'afficher (comme la vue Déroulé). Régression : avant, la
// carte réduite à 0 perdait threat/prevent (takeArcane sortait sur total<=0). On teste
// aussi une prévention PARTIELLE (Meteoric Impact, réel > 0) → non-régression.
const arcPrevTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Pleiades', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [30, 30] },
  turns: [
    { player: 'Me', label: 'Me — Tour 11', hand: [], arsenal: [], grave: { me: [], opp: [] }, chain: [], events: [
      // Meteoric Impact : menacé 6 → réel 3 (prévention partielle, pitch Up on a Pedestal)
      { type: 'played', player: 'Me', card: 'Meteoric Impact' },
      { type: 'arcaneDamage', source: 'Meteoric Impact', amount: 6, actual: false },
      { type: 'pitched', player: 'Opp', card: 'Up on a Pedestal' },
      { type: 'arcaneDamage', dealer: 'Me', source: 'Meteoric Impact', amount: 3, actual: true },
      { type: 'damageTaken', player: 'Opp', amount: 3 },
      // Snapback : menacé 3 → réel 0 (prévention TOTALE, pitch Righteous Cleansing + Command and Conquer)
      { type: 'played', player: 'Me', card: 'Snapback' },
      { type: 'arcaneDamage', source: 'Snapback', amount: 3, actual: false },
      { type: 'pitched', player: 'Opp', card: 'Righteous Cleansing' },
      { type: 'pitched', player: 'Opp', card: 'Command and Conquer' },
      { type: 'arcaneDamage', dealer: 'Me', source: 'Snapback', amount: 0, actual: true },
      { type: 'damageTaken', player: 'Opp', amount: 0 }
    ] }
  ]
});
const findPlay = nm => arcPrevTl.steps.find(s => s.stage && s.stage.type === 'play' && s.stage.card && s.stage.card.nm === nm);
const snapStep = findPlay('Snapback');
assert(!!snapStep, 'arcane 0 : étape Snapback présente');
eq(snapStep.stage.threat, 3, 'arcane totalement prévenu : montant menacé (3) affiché sur Snapback');
eq((snapStep.stage.prevent || []).join(','), 'Righteous Cleansing,Command and Conquer', 'arcane totalement prévenu : pitchs de prévention adverse affichés');
eq(snapStep.stage.dmg, undefined, 'arcane totalement prévenu : aucun dégât réel (dmg non affiché)');
const metStep = findPlay('Meteoric Impact');
eq(metStep.stage.threat, 6, 'prévention partielle : menacé 6 conservé (non-régression)');
eq(metStep.stage.dmg, 3, 'prévention partielle : 3 dégâts réels');
eq((metStep.stage.prevent || []).join(','), 'Up on a Pedestal', 'prévention partielle : pitch de prévention affiché');

// Attaque effective + renfort : un pump joué SUR l'attaque (ciblant la carte
// d'attaque) reste un renfort ; la VRAIE carte d'attaque reste l'attaquant, avec
// sa puissance effective (buffs). Pas de doublon en « carte seule ».
const pumpTl = BR.buildTimeline({
  myName: 'Ehecalt', oppName: 'nissy',
  players: { me: { hero: 'Aurora', equipment: {} }, opp: { hero: 'Riptide', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [ { player: 'Ehecalt', label: 'Ehecalt — Tour 1', hand: [], arsenal: [],
    chain: [{ turn: 'Ehecalt#1', card: 'Fry', power: 6, defense: 0, prevent: 0, target: 'nissy', kw: ['goAgain'] }],
    events: [
      { type: 'played', player: 'Ehecalt', card: 'Fry' },
      { type: 'played', player: 'Ehecalt', card: 'Lightning Press' },
      { type: 'targetedSecondary', owner: 'Ehecalt', card: 'Fry' },
      { type: 'damageTaken', player: 'nissy', amount: 6 },
      { type: 'combatResult', hit: true, amount: 6 }
    ] } ]
});
const pumpClash = pumpTl.steps.map(s => s.stage).find(st => st && st.type === 'clash');
eq(pumpClash.atk.nm, 'Fry', 'renfort : la vraie carte d\'attaque (Fry) reste l\'attaquant');
eq(pumpClash.atk.power, 6, 'renfort : puissance effective (6) portée par l\'attaque');
eq((pumpClash.pumps || []).map(p => p.nm).join(','), 'Lightning Press', 'renfort : le pump reste visible sous l\'attaque');
assert(pumpTl.steps.map(s => s.stage).filter(st => st && st.type === 'play').every(st => st.card.nm !== 'Fry'), 'renfort : pas de doublon (Fry pas aussi en carte seule)');

// Attaque à l'ARME (activation) + réaction d'attaque qui NE cible PAS l'attaque
// (ex. Tarantula Toxin sur Hunter's Klaive) : la chaîne de combat fait autorité →
// l'arme reste l'attaquant, la réaction est un renfort. Gère aussi l'apostrophe
// (« Hunter's Klaive » dans le log vs « Hunters Klaive » dans la chaîne).
const klvTl = BR.buildTimeline({
  myName: 'Ehecalt', oppName: 'nissy',
  players: { me: { hero: 'Arakni', equipment: { weaponL: { name: "Hunter's Klaive" } } }, opp: { hero: 'Riptide', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [ { player: 'Ehecalt', label: 'Ehecalt — Tour 1', hand: [], arsenal: [],
    chain: [{ turn: 'Ehecalt#1', card: 'Hunters Klaive', power: 4, defense: 0, kw: ['goAgain', 'piercing'] }],
    events: [
      { type: 'activated', player: 'Ehecalt', card: "Hunter's Klaive" },
      { type: 'played', player: 'Ehecalt', card: 'Tarantula Toxin' },
      { type: 'damageTaken', player: 'nissy', amount: 4 },
      { type: 'combatResult', hit: true, amount: 4 }
    ] } ]
});
const klvClash = klvTl.steps.map(s => s.stage).find(st => st && st.type === 'clash');
eq(klvClash.atk.nm, "Hunter's Klaive", 'arme : l\'arme activée reste l\'attaquant (pas la réaction)');
eq(klvClash.atk.power, 4, 'arme : puissance effective (4) sur l\'attaque');
eq((klvClash.pumps || []).map(p => p.nm).join(','), 'Tarantula Toxin', 'arme : la réaction non-ciblante est un renfort');
eq((klvClash.atk.kw || []).join(','), 'goAgain,piercing', 'arme : mots-clés (go again, piercing) portés');

// Ouverture : une carte jouée APRÈS un buff (Scar for a Scar après Nimblism)
// doit rester en main tant qu'elle n'est pas jouée — la carte pré-attaque est
// « photographiée » au bon moment (pas à la résolution du combat).
const openHandTl = BR.buildTimeline({
  myName: 'Briar', oppName: 'Marlynn',
  players: { me: { hero: 'Briar', equipment: {} }, opp: { hero: 'Marlynn', equipment: {} } },
  lifeSeries: { me: [20, 20], opp: [19, 19] },
  turns: [{ player: null, label: 'Ouverture', turnNumber: 0, hand: ['Quick Succession'], arsenal: [],
    chain: [{ turn: '__opening__', card: 'Scar for a Scar', power: 6, defense: 0, kw: ['goAgain'] }],
    events: [
      { type: 'played', player: 'Briar', card: 'Nimblism' },
      { type: 'played', player: 'Briar', card: 'Scar for a Scar' },
      { type: 'combatResult', hit: true, amount: 6 }
    ] }]
});
const nimStep = openHandTl.steps.find(s => s.stage.type === 'play' && s.stage.card && s.stage.card.nm === 'Nimblism');
assert(nimStep && nimStep.state.meHandCards.some(c => /scar for a scar/i.test(c)), 'ouverture : Scar encore en main à l\'étape où Nimblism est joué (buff avant l\'attaque)');
const scarStep = openHandTl.steps.find(s => s.stage.type === 'clash');
assert(scarStep && !scarStep.state.meHandCards.some(c => /scar for a scar/i.test(c)), 'ouverture : Scar retiré de la main une fois joué (à l\'échange)');

// Ouverture : main de départ NON tronquée par la HAND TIMELINE quand son 1er
// instantané est tardif (reproduction game 1820277 : Persuasive Prognosis pitchée
// à la 1re action, puis un undo décale la vraie capture à 4 cartes loin dans le
// log → HT[0] est une capture post-pitch à 3 cartes). La bannière d'ouverture doit
// garder les 4 cartes du snapshot, pas rétrograder vers HT[0].
const openLateTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Arakni, Marionette', equipment: { weaponL: { name: 'Klaive' } } }, opp: { hero: 'Opp', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  handTimeline: [
    { pos: 3, cards: ['To The Point', 'Stains', 'Incision'] },   // 1re capture DISPO = post-pitch (3 cartes)
    { pos: 6, cards: ['To The Point', 'Stains'] }
  ],
  turns: [{ player: null, label: 'Ouverture', turnNumber: 0,
    hand: ['Persuasive Prognosis', 'To The Point', 'Stains', 'Incision'], arsenal: [],
    events: [
      { type: 'activated', player: 'Me', card: 'Klaive', _idx: 0 },   // 1re action (n'ôte pas de carte de main) → bannière _idx=0
      { type: 'pitched', player: 'Me', card: 'Persuasive Prognosis', _idx: 2 },
      { type: 'played', player: 'Me', card: 'To The Point', _idx: 5 }
    ] }]
});
const openBanner = openLateTl.steps.find(s => s.stage.type === 'banner' && /Début de la partie/.test(s.stage.big || ''));
assert(openBanner, 'ouverture (timeline tardive) : bannière de début présente');
eq(openBanner.state.meHandCards.length, 4, 'ouverture (timeline tardive) : main de départ à 4 cartes, non tronquée par HT[0]');
assert(openBanner.state.meHandCards.some(c => /persuasive prognosis/i.test(c)), 'ouverture (timeline tardive) : la carte pitchée d\'entrée figure encore dans la main de départ');
// Non-régression : une fois passé le 1er instantané (firstPos), la main suit bien
// la timeline (la carte pitchée a quitté la main, on ne reste pas bloqué à 4).
const lastOpen = openLateTl.steps[openLateTl.steps.length - 1];
assert(lastOpen && !lastOpen.state.meHandCards.some(c => /persuasive prognosis/i.test(c)), 'ouverture (timeline tardive) : la main suit la timeline après le 1er instantané (carte pitchée retirée)');

// Bannière de DÉBUT de tour : compte de main FIABLE, jamais tronqué par la HAND
// TIMELINE (reproduction game 1906591). L'instantané d'ouverture (4 cartes) est
// tagué à un `pos` élevé (capture tardive) et se retrouve après des instantanés
// post-pitch précoces ; le tour 1 a des instantanés dont le `pos` précède le
// `_idx` de l'en-tête. Les bannières doivent garder les snapshots fiables (4 puis 3).
const bannerTl = BR.buildTimeline({
  myName: 'Oscilio', oppName: 'Jarl',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Jarl', equipment: {} } },
  lifeSeries: { me: [40, 40, 40], opp: [40, 40, 40] },
  handTimeline: [
    // NB : instantané = « Comet Storm  Shock » (double espace, forme grabber) alors
    // que les events log = « Comet Storm // Shock » (slashs). normName doit fusionner
    // les deux, sinon la ré-intégration à l'ouverture duplique la carte (6 au lieu de 4).
    { pos: 258, cards: ['Comet Storm  Shock', 'Echoflash', 'Aether Flare', 'Comet Storm  Shock'] }, // ouverture captée TARD
    { pos: 1, cards: ['Echoflash', 'Aether Flare', 'Comet Storm  Shock'] },           // post-play précoce (3)
    { pos: 4, cards: ['Aether Flare', 'Comet Storm  Shock'] },                        // (2)
    { pos: 33, cards: ['Constella Uplift', 'Aether Flare', 'Kindle'] },               // vrai début tour 1 (3)
    { pos: 48, cards: ['Constella Uplift', 'Kindle'] },                               // plays tour 1 (2) — pos < _idx en-tête
    { pos: 50, cards: ['Kindle'] }                                                    // (1)
  ],
  turns: [
    { player: null, label: 'Ouverture', turnNumber: 0,
      hand: ['Comet Storm  Shock', 'Echoflash', 'Aether Flare', 'Comet Storm  Shock'], arsenal: [],
      events: [
        { type: 'played', player: 'Oscilio', card: 'Comet Storm // Shock', _idx: 2 },
        { type: 'pitched', player: 'Oscilio', card: 'Comet Storm // Shock', _idx: 3 },
        { type: 'pitched', player: 'Oscilio', card: 'Echoflash', _idx: 4 }
      ] },
    { player: 'Oscilio', label: 'Oscilio — Tour 1', turnNumber: 1,
      hand: ['Constella Uplift', 'Aether Flare', 'Kindle'], arsenal: [],
      events: [
        { type: 'played', player: 'Oscilio', card: 'Aether Flare', _idx: 50 },
        { type: 'pitched', player: 'Oscilio', card: 'Constella Uplift', _idx: 52 }
      ] }
  ]
});
const openBan = bannerTl.steps.find(s => s.stage.type === 'banner' && /Début de la partie/.test(s.stage.big || ''));
eq(openBan && openBan.state.meHandCards.length, 4, 'game 1906591 : bannière d\'ouverture à 4 cartes (non tronquée)');
const t1Ban = bannerTl.steps.find(s => s.stage.type === 'banner' && /Ton tour/.test(s.stage.big || ''));
eq(t1Ban && t1Ban.state.meHandCards.length, 3, 'game 1906591 : bannière tour 1 à 3 cartes (non tronquée à 2)');
assert(t1Ban && t1Ban.state.meHandCards.some(c => /constella uplift/i.test(c)), 'game 1906591 : Constella Uplift présente en main au début du tour 1');

// Tours SANS instantané par tour (grabber démarré/rechargé EN COURS de partie →
// t.hand/t.arsenal null) + HAND TIMELINE aux positions AGGLUTINÉES (le grabber a
// « adopté » d'un coup le chatLog déjà présent → toutes les positions early écrasées
// sur une même grande valeur, ici 90). Reproduction game 2017659 : mes tours
// affichaient « main vide » et la carte arsenalée (Comet Storm) n'apparaissait pas.
// La main doit être reconstruite par CONTENU depuis la timeline, l'arsenal inféré des
// jeux « from arsenal », sans jamais afficher une même carte en main ET en arsenal.
const noSnapTl = BR.buildTimeline({
  myName: 'Oscilio', oppName: 'Gravy',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Gravy', equipment: {} } },
  lifeSeries: { me: [36, 36, 36], opp: [40, 40, 40] },
  handTimeline: [
    { pos: 90, cards: ['Kindle', 'Comet Collision', 'Sigil Of Solace', 'Comet Storm  Shock'] }, // ouverture
    { pos: 90, cards: ['Comet Storm  Shock', 'Mental Block', 'Comet Collision', 'Aethersling'] }, // début tour 1 (moi)
    { pos: 90, cards: ['Comet Storm  Shock', 'Comet Collision', 'Aethersling'] },
    { pos: 90, cards: ['Comet Storm  Shock'] }
  ],
  turns: [
    { player: null, label: 'Ouverture', turnNumber: 0,
      hand: ['Kindle', 'Comet Collision', 'Sigil Of Solace', 'Comet Storm  Shock'], arsenal: [],
      events: [{ type: 'played', player: 'Oscilio', card: 'Sigil Of Solace', _idx: 1 }] },
    { player: 'Gravy', label: 'Gravy — Tour 1', turnNumber: 1, hand: null, arsenal: null,
      events: [{ type: 'played', player: 'Gravy', card: 'Riggermortis', _idx: 20 }] },
    { player: 'Oscilio', label: 'Oscilio — Tour 1', turnNumber: 1, hand: null, arsenal: null,
      events: [
        { type: 'played', player: 'Oscilio', card: 'Comet Storm // Shock', fromArsenal: true, _idx: 25 },
        { type: 'pitched', player: 'Oscilio', card: 'Mental Block', _idx: 27 },
        { type: 'played', player: 'Oscilio', card: 'Aethersling', _idx: 29 },
        { type: 'played', player: 'Oscilio', card: 'Comet Collision', _idx: 31 }
      ] }
  ]
});
const noSnapBan = noSnapTl.steps.find(s => s.stage.type === 'banner' && /Ton tour/.test(s.stage.big || ''));
assert(noSnapBan, 'no-snap : bannière de mon tour présente');
assert(noSnapBan.state.meHandCards.length > 0, 'no-snap : main de mon tour reconstruite (plus « main vide »)');
assert(noSnapBan.state.meArsenal.some(c => /comet storm/i.test(c)), 'no-snap : carte jouée depuis l\'arsenal (Comet Storm) visible en zone arsenal');
assert(!noSnapBan.state.meHandCards.some(c => /comet storm/i.test(c)), 'no-snap : la carte d\'arsenal n\'apparaît PAS aussi en main (pas de double zone)');
['Mental Block', 'Comet Collision', 'Aethersling'].forEach(nm =>
  assert(noSnapBan.state.meHandCards.some(c => Parser.normName(c) === Parser.normName(nm)), 'no-snap : ' + nm + ' présent en main au début du tour'));

// ── Vue DÉROULÉ : reconcileCertain ne gonfle plus la main de début de MON tour ──
// (game 1906591 : Oscilio pioche en cours de tour → une carte piochée puis jouée
// ne doit PAS compter dans la main de DÉBUT de tour). L'instantané fiable fait foi.
const Replay = require('../js/replay.js');
Replay._setTestContext(Parser, 'Oscilio', []);
const rcMine = Replay.reconcileCertain(
  ['Constella Uplift', 'Aether Flare', 'Kindle'],
  { player: 'Oscilio', side: 'me', turnNumber: 1, events: [
    { type: 'played', player: 'Oscilio', card: 'Aether Flare' },
    { type: 'pitched', player: 'Oscilio', card: 'Constella Uplift' },
    { type: 'played', player: 'Oscilio', card: 'Constella Contemplation' }   // PIOCHÉE en cours de tour
  ] }, 'hand');
eq(rcMine.length, 3, 'Déroulé : mon tour = instantané fiable (3), pas gonflé par une carte piochée+jouée');
assert(!rcMine.some(c => /contemplation/i.test(c)), 'Déroulé : la carte piochée en cours de tour est exclue de la main de début');
// Ouverture : reconstruction TOUJOURS active (l'instantané peut être capté tard).
const rcOpen = Replay.reconcileCertain(
  ['Aether Flare'],
  { player: 'Oscilio', side: 'me', turnNumber: 0, events: [
    { type: 'played', player: 'Oscilio', card: 'Comet Storm' }
  ] }, 'hand');
assert(rcOpen.some(c => /comet storm/i.test(c)), 'Déroulé : à l\'ouverture, la carte jouée est réintégrée à la main de départ');
// Tour ADVERSE : reconstruction conservée (ma main ne fait que décroître, jamais pioche).
const rcOpp = Replay.reconcileCertain(
  ['Aether Flare'],
  { player: 'Jarl', side: 'opp', turnNumber: 2, events: [
    { type: 'blocked', player: 'Oscilio', cards: ['Crown of Providence'] }
  ] }, 'hand');
assert(rcOpp.some(c => /crown/i.test(c)), 'Déroulé : sur le tour adverse, une carte de blocage est réintégrée à la main');

// Ordre : une réaction de DÉFENSE jouée pendant l'attaque adverse (arme) ne doit
// PAS apparaître en étape AVANT l'attaque — elle figure côté défense de l'échange.
const defTl = BR.buildTimeline({
  myName: 'Ziggy', oppName: 'Marilyn',
  players: { me: { hero: 'Ziggy', equipment: {} }, opp: { hero: 'Marilyn', equipment: { weaponL: { name: 'Harpoon' } } } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [{ player: 'Marilyn', label: 'Marilyn — Tour 1', hand: [], arsenal: [],
    chain: [{ turn: 'Marilyn#1', card: 'Harpoon', power: 4, defense: 0, kw: [] }],
    events: [
      { type: 'activated', player: 'Marilyn', card: 'Harpoon' },
      { type: 'played', player: 'Ziggy', card: 'Sink Below' },
      { type: 'combatResult', hit: false }
    ] }]
});
assert(!defTl.steps.some(s => s.stage.type === 'play' && s.stage.card && s.stage.card.nm === 'Sink Below'), 'défense : la réaction n\'apparaît pas en étape séparée avant l\'attaque');
const defClash = defTl.steps.map(s => s.stage).find(st => st.type === 'clash');
// Une carte « played » par le défenseur (instant/réaction) figure dans la rangée
// « réactions » du clash, PAS dans les blocs (elle n'a pas de valeur de défense).
assert(defClash && !(defClash.blocks || []).some(b => b.nm === 'Sink Below'), 'défense : la réaction « played » n\'est PAS comptée comme bloc');
assert(defClash && (defClash.reactions || []).some(b => b.nm === 'Sink Below'), 'défense : la réaction « played » figure dans la rangée réactions');

// Instants sans défense joués pendant un combat (reproduction game 1756262 : Murky
// Water bloquée par Comet Collision, puis 3 sigils joués). Seul « blocked with » est
// un bloc ; les sigils « played » vont dans la rangée réactions, pas dans la défense.
const instTl = BR.buildTimeline({
  myName: 'Oscilio', oppName: 'Riptide',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Riptide', equipment: {} } },
  lifeSeries: { me: [40, 31], opp: [40, 40] },
  turns: [{ player: 'Riptide', label: 'Riptide — Tour 1', hand: [], arsenal: [],
    chain: [{ turn: 'Riptide#1', card: 'Murky Water', power: 12, defense: 3, kw: [] }],
    events: [
      { type: 'played', player: 'Riptide', card: 'Murky Water' },
      { type: 'blocked', player: 'Oscilio', cards: ['Comet Collision'] },
      { type: 'played', player: 'Oscilio', card: 'Sigil of Solace' },
      { type: 'played', player: 'Oscilio', card: 'Sigil of Brilliance' },
      { type: 'played', player: 'Oscilio', card: 'Chromatic Refinement' },
      { type: 'combatResult', hit: true, amount: 9 }
    ] }]
});
const instClash = instTl.steps.map(s => s.stage).find(st => st.type === 'clash');
assert(instClash && (instClash.blocks || []).length === 1 && instClash.blocks[0].nm === 'Comet Collision', 'instants : seul « blocked with » (Comet Collision) est en défense');
assert(instClash && !(instClash.blocks || []).some(b => /Sigil|Chromatic/.test(b.nm)), 'instants : les sigils ne sont PAS des bloqueurs');
assert(instClash && ['Sigil of Solace', 'Sigil of Brilliance', 'Chromatic Refinement'].every(nm => (instClash.reactions || []).some(r => r.nm === nm)), 'instants : les 3 instants figurent dans la rangée réactions');

// « Card chosen: X » (pouvoir d'Oscilio) : annoté sur l'activation ET retiré de MA
// main affichée (sinon la carte bannie « traîne » jusqu'au tour suivant).
const chosenTl = BR.buildTimeline({
  myName: 'Oscilio', oppName: 'Riptide',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Riptide', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [{ player: 'Riptide', label: 'Riptide — Tour 1', hand: ['Flash Bolt', 'Comet Collision'], arsenal: [],
    events: [
      { type: 'activated', player: 'Oscilio', card: 'Oscilio, Constella Intelligence' },
      { type: 'cardChosen', card: 'Flash Bolt' }
    ] }]
});
const chosenStep = chosenTl.steps.map(s => s.stage).find(st => st.type === 'play' && st.act);
assert(chosenStep && chosenStep.chosen === 'Flash Bolt', 'card chosen : l\'activation porte la carte choisie');
assert(!chosenTl.steps.some(s => s.stage.type === 'play' && s.stage.card && s.stage.card.nm === 'Flash Bolt' && !s.stage.act), 'card chosen : « Card chosen: X » ne crée pas d\'étape parasite');
const lastChosen = chosenTl.steps.slice(-1)[0];
assert(lastChosen.state.meHandCards.indexOf('Flash Bolt') < 0, 'card chosen : Flash Bolt retirée de la main affichée');
assert(lastChosen.state.meHandCards.indexOf('Comet Collision') >= 0, 'card chosen : les autres cartes restent en main');

// Couleur (cp) propagée jusqu'à l'échange Table : attaquant + bloc portent leur pitch.
const sdBR = (id, nm) => "<span onmouseover=\"ShowDetail(event,'./WebpImages/" + id + ".webp')\">" + nm + "</span>";
const colGame = Parser.parse([
  '=== Talishar game 78 — test ===', '',
  "Ehecalt's turn 1 has begun.",
  'Ehecalt played Lightning Press', 'nissy blocked with Sink Below', 'Combat resolved with a hit for 2 damage',
  '', '=== META ===', 'me: Ehecalt', 'opp: nissy',
  '', '=== RAW CHATLOG (state.game.chatLog, verbatim) ===',
  JSON.stringify(['Player 1 played ' + sdBR('lightning_press_blue', 'Lightning Press'), 'Player 2 blocked with ' + sdBR('sink_below_yellow', 'Sink Below')])
].join('\n'));
const colClash = BR.buildTimeline(colGame).steps.map(s => s.stage).find(st => st.type === 'clash');
assert(colClash && colClash.atk && colClash.atk.cp === 3, 'couleur Table : attaquant Lightning Press → bleu (cp 3)');
assert(colClash && (colClash.blocks || []).some(b => b.nm === 'Sink Below' && b.cp === 2), 'couleur Table : bloc Sink Below → jaune (cp 2)');

// ---------- Dégâts d'arcane : capture + affichage + réactions non avalées ----------
console.log('Arcane —');
// classifyLine : forme RÉELLE (« from <src> ») vs MENACÉE.
const arcReal = Parser.classifyLine('Oscilio Constella Intelligence is dealing 1 arcane damage from Flash Bolt');
eq(arcReal.type, 'arcaneDamage', 'arcane réel : type');
eq(arcReal.actual, true, 'arcane réel : actual=true');
eq(arcReal.source, 'Flash Bolt', 'arcane réel : source = carte');
eq(arcReal.amount, 1, 'arcane réel : montant');
const arcThreat = Parser.classifyLine('Flash Bolt is dealing 3 arcane damage');
eq(arcThreat.type, 'arcaneDamage', 'arcane menacé : type');
eq(arcThreat.actual, false, 'arcane menacé : actual=false');
// Garde-fou coût passif : « X was played with a cost of N. » n'est PAS un « played ».
eq(Parser.classifyLine('Sonata Galaxia was played with a cost of 2.').type, 'info', 'coût passif → info (pas un faux played)');

// Tour SANS combat (sorts) : le sort apparaît avec ses dégâts d'arcane, la réaction
// adverse N'EST PAS avalée, et un dégât de jeton (Runechant) a son étape autonome.
const arcGame = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Vynnset', equipment: {} } },
  lifeSeries: { me: [40], opp: [40] },
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: ['Turn to Mindfire'], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Turn to Mindfire' },
      { type: 'arcaneDamage', dealer: 'Me', source: 'Turn to Mindfire', amount: 6, actual: true },
      { type: 'damageTaken', player: 'Opp', amount: 6 },
      { type: 'played', player: 'Opp', card: 'Sink Below' },   // réaction adverse pendant mon tour (hors combat)
      { type: 'arcaneDamage', dealer: 'Me', source: 'Runechant', amount: 1, actual: true },   // jeton, non rattaché
      { type: 'damageTaken', player: 'Opp', amount: 1 }
    ] }
  ]
};
const arcSteps = BR.buildTimeline(arcGame).steps.map(s => s.stage);
const ttm = arcSteps.find(s => s.type === 'play' && s.card && s.card.nm === 'Turn to Mindfire');
assert(ttm && ttm.dmg === 6, 'sort d\'arcane : dégâts affichés sur l\'action (6)');
assert(arcSteps.some(s => s.type === 'play' && s.card && s.card.nm === 'Sink Below' && s.reaction), 'réaction adverse hors combat : montrée (pas avalée)');
const runeStep = arcSteps.find(s => s.token && s.card && s.card.nm === 'Runechant');
assert(runeStep && runeStep.dmg === 1, 'dégât de jeton (Runechant) : étape d\'arcane autonome');
// Vie : appliquée une seule fois (6 + 1 = 7 → 40 → 33), pas de double comptage.
eq(BR.buildTimeline(arcGame).steps.slice(-1)[0].state.life.opp, 33, 'arcane : vie à jour sans double comptage');

// ---------- Bugs vue Table (game 1923349) ----------
console.log('Bugs Table 1923349 —');

// #2 — Arcane MENACÉ + prévention adverse : « <src> is dealing N » (menacé, buffs
// compris), l'adversaire pitch pour prévenir, puis « … N-x from <src> » (réel).
// L'étape du sort doit porter le menacé ET les cartes pitchées pour prévenir.
const prevGame = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Lyath', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: null, label: 'Ouverture', turnNumber: 0, hand: [], arsenal: [], events: [] },
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Aether Flare', _idx: 0 },
      { type: 'arcaneDamage', source: 'Aether Flare', amount: 5, actual: false, _idx: 1 },       // menacé 5
      { type: 'pitched', player: 'Opp', card: 'Concealed Object', _idx: 2 },                      // prévention
      { type: 'arcaneDamage', dealer: 'Me', source: 'Aether Flare', amount: 3, actual: true, _idx: 3 }, // réel 3
      { type: 'damageTaken', player: 'Opp', amount: 3, _idx: 4 }
    ] }
  ]
};
const prevStep = BR.buildTimeline(prevGame).steps.map(s => s.stage).find(s => s.type === 'play' && s.card && s.card.nm === 'Aether Flare');
eq(prevStep && prevStep.dmg, 3, 'arcane prévention : dégât réel 3');
eq(prevStep && prevStep.threat, 5, 'arcane prévention : montant menacé 5 (buffs compris)');
assert(prevStep && prevStep.prevent && prevStep.prevent.join(',') === 'Concealed Object', 'arcane prévention : carte pitchée adverse listée');

// #2bis — Un pitch adverse payant un AUTRE effet (hors bloc menacé→réel) N'est PAS
// pris pour de la prévention (borne serrée entre la ligne menacée et le réel).
const prevGame2 = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Lyath', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [
    { player: null, label: 'Ouverture', turnNumber: 0, hand: [], arsenal: [], events: [] },
    { player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Aethersling', _idx: 0 },
      { type: 'played', player: 'Opp', card: 'Leave Them Hanging', _idx: 1 },
      { type: 'pitched', player: 'Opp', card: 'Two Steps Ahead', _idx: 2 },      // paie Leave Them Hanging (AVANT le menacé)
      { type: 'arcaneDamage', source: 'Aethersling', amount: 5, actual: false, _idx: 3 },  // menacé 5
      { type: 'pitched', player: 'Opp', card: 'Razor Reflex', _idx: 4 },         // VRAIE prévention
      { type: 'arcaneDamage', dealer: 'Me', source: 'Aethersling', amount: 4, actual: true, _idx: 5 },
      { type: 'damageTaken', player: 'Opp', amount: 4, _idx: 6 }
    ] }
  ]
};
const prevStep2 = BR.buildTimeline(prevGame2).steps.map(s => s.stage).find(s => s.type === 'play' && s.card && s.card.nm === 'Aethersling');
assert(prevStep2 && prevStep2.prevent && prevStep2.prevent.join(',') === 'Razor Reflex', 'arcane prévention : seul le pitch entre menacé et réel compte (pas Two Steps Ahead)');

// #6 — Tour REMBOBINÉ (undo re-loguant tout le tour) : un en-tête « turn N » qui
// réapparaît RECYCLE le tour existant (événements vidés) au lieu d'en créer un 2e.
const reRaw = [
  '=== Talishar game 55 — 1/1/2026 ===',
  "Me's turn 1 has begun.",
  'Me played Alpha',
  'Opp took 9 damage',
  "Me's turn 1 has begun.",
  'Me played Beta',
  ''
].join('\n');
const reRec = Parser.parse(reRaw);
const meTurns = reRec.turns.filter(t => t.turnNumber === 1 && t.player === 'Me');
eq(meTurns.length, 1, 'reprise : un seul tour 1 (le rembobiné est fusionné)');
assert(!/reprise/i.test(meTurns[0].label), 'reprise : plus de suffixe « (reprise) »');
const reCards = meTurns[0].events.filter(e => e.type === 'played').map(e => e.card);
assert(reCards.length === 1 && reCards[0] === 'Beta', 'reprise : seuls les événements finaux subsistent (Alpha rembobiné écarté)');

// #7 — Couleur en main : HAND TIMELINE/SNAPSHOTS « Nom (card_id) » → pitches par
// carte ; buildTimeline expose meHandPitches parallèle à meHandCards.
const hcRaw = [
  '=== Talishar game 66 — 1/1/2026 ===',
  "Me's turn 1 has begun.",
  'Me played Foo',
  '',
  '=== HAND SNAPSHOTS (ta main) ===',
  '[Me #1] Meteoric Impact (meteoric_impact_blue), Kindle (kindle_red), Burn Bare (burn_bare)',
  '',
  '=== HAND TIMELINE (main) ===',
  '[1] Meteoric Impact (meteoric_impact_blue), Kindle (kindle_red)',
  ''
].join('\n');
const hcRec = Parser.parse(hcRaw);
eq(JSON.stringify(hcRec.handTimeline[0].pitches), '[3,1]', 'couleur : HAND TIMELINE parse les pitches (bleu=3, rouge=1)');
const hcT1 = hcRec.turns.find(t => t.turnNumber === 1);
eq(JSON.stringify(hcT1.handPitches), '[3,1,null]', 'couleur : HAND SNAPSHOT pitches (bleu, rouge, mono→null)');
const hcBanners = BR.buildTimeline(hcRec).steps.filter(s => s.stage.type === 'banner');
assert(hcBanners.some(s => JSON.stringify(s.state.meHandPitches) === '[3,1,null]'), 'couleur : meHandPitches propagé à la main affichée');
// Rétro-compat : une main SANS « (card_id) » (vieux log) → pitches null.
const oldRec = Parser.parse(['=== Talishar game 67 — 1/1/2026 ===', "Me's turn 1 has begun.", 'Me played X', '', '=== HAND TIMELINE (main) ===', '[1] Alpha, Beta', ''].join('\n'));
eq(JSON.stringify(oldRec.handTimeline[0].pitches), '[null,null]', 'couleur : rétro-compat (nom seul → pitch null)');

// #1 — Main d'ouverture NON gonflée : avec une HAND TIMELINE présente, on n'ajoute
// PAS les cartes pitchées absentes du snapshot d'ouverture (entrées ensuite).
const openNoAddTl = BR.buildTimeline({
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Opp', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  handTimeline: [{ pos: 1, cards: ['A', 'B', 'C', 'D'] }],
  turns: [{ player: 'Me', label: 'Ouverture', turnNumber: 0, hand: ['A', 'B', 'C', 'D'], arsenal: [], events: [
    { type: 'played', player: 'Me', card: 'A', _idx: 0 },
    { type: 'pitched', player: 'Me', card: 'E', _idx: 1 }   // E PAS dans la main de départ (drawn ensuite)
  ] }]
});
const openNoAdd = openNoAddTl.steps.find(s => s.stage.type === 'banner');
eq(openNoAdd.state.meHandCards.length, 4, 'ouverture : main NON gonflée par une carte pitchée hors main de départ (HT présente)');

// #3 — Intimidation : « X banishes a card face down » → événement + étape explicative.
const intiRaw = [
  '=== Talishar game 88 — 1/1/2026 ===',
  "Opp's turn 1 has begun.",
  'Opp played Leave Them Hanging',
  'Me banishes a card face down',
  ''
].join('\n');
const intiRec = Parser.parse(intiRaw);
assert(intiRec.turns.some(t => t.events.some(e => e.type === 'intimidate' && e.player === 'Me')), 'intimidation : événement parsé');
const intiSteps = BR.buildTimeline(intiRec).steps.map(s => s.stage);
assert(intiSteps.some(s => s.type === 'intimidate'), 'intimidation : étape explicative poussée');

// ---------- HAND TIMELINE : main fidèle par position de log ----------
console.log('Hand timeline —');
const htRaw = [
  '=== Talishar game 42 — 1/1/2026 ===',
  'Me played Alpha',
  'Me played Beta',
  '',
  '=== HAND TIMELINE (main, à chaque changement | pos = ligne de log) ===',
  '[0] Alpha, Beta, Gamma',
  '[1] Beta, Gamma',
  '[2] (vide)',
  ''
].join('\n');
const htRec = Parser.parse(htRaw);
eq(htRec.handTimeline.length, 3, 'HAND TIMELINE : 3 entrées parsées');
eq(htRec.handTimeline[0].pos, 0, 'HAND TIMELINE : position');
eq(htRec.handTimeline[2].cards.length, 0, 'HAND TIMELINE : (vide) → []');
// Override dans buildTimeline : la main d'une étape = dernier instantané pos ≤ _idx+1.
const htGame = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Vynnset', equipment: {} } },
  lifeSeries: { me: [40], opp: [40] },
  handTimeline: [{ pos: 0, cards: ['Alpha', 'Beta', 'Gamma'] }, { pos: 1, cards: ['Beta', 'Gamma'] }, { pos: 2, cards: ['Gamma'] }],
  turns: [
    { player: 'Me', label: 'Me — Tour 1', hand: ['Alpha', 'Beta', 'Gamma'], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Alpha', _idx: 0 },
      { type: 'played', player: 'Me', card: 'Beta', _idx: 1 }
    ] }
  ]
};
const htSteps = BR.buildTimeline(htGame).steps;
const aStep = htSteps.find(s => s.stage.type === 'play' && s.stage.card.nm === 'Alpha');
const bStep = htSteps.find(s => s.stage.type === 'play' && s.stage.card.nm === 'Beta');
eq(aStep.state.meHandCards.join(','), 'Beta,Gamma', 'HAND TIMELINE : main de l\'étape Alpha (pos≤1)');
eq(bStep.state.meHandCards.join(','), 'Gamma', 'HAND TIMELINE : main de l\'étape Beta (pos≤2)');
// Sans timeline (vieux logs) : repli sur la reconstruction (pas d\'exception).
const htNone = BR.buildTimeline(Object.assign({}, htGame, { handTimeline: [] }));
assert(htNone.steps.length > 0, 'HAND TIMELINE absente : repli sans erreur');

// ---------- Transformation de héros (Arakni) : instant exact + renfort ----------
console.log('Transform —');
(function () {
  eq(Parser.classifyLine('Arakni, Marionette becomes Arakni, Funnel Web').type, 'transform', 'classifyLine: « becomes » → transform');
  const trRaw = [
    '=== Talishar game 88 — test ===', '',
    "Ehecalt's turn 1 has begun.",
    'Ehecalt activated Hunters Klaive',
    'nissy auto-passed',
    'Ehecalt activated Flick Knives',                 // équipement activé PENDANT l'attaque
    "Ehecalt's Hunters Klaive was targeted",
    'nissy took 5 damage',
    'Combat resolved with a hit for 5 damage',
    'Arakni, Marionette becomes Arakni, Funnel Web',  // transformation en fin de tour
    '', '=== META ===', 'me: Ehecalt', 'opp: nissy',
    'my_hero: Arakni, Marionette (arakni_marionette)',
    'my_equipment: arms=Flick Knives (flick_knives) | weaponL=Hunters Klaive (hunters_klaive)',
    '', '=== COMBAT CHAIN (attaque/défense effectives, buffs compris) ===',
    JSON.stringify({ turn: 'Ehecalt#1', card: 'Hunters Klaive', power: 5, defense: 0, prevent: 0, target: 'nissy', kw: [] })
  ].join('\n');
  const tr = Parser.parse(trRaw);
  const stages = BR.buildTimeline(tr).steps.map(s => s.stage);
  // Flick Knives (réaction sur la dague) : PAS une étape isolée…
  assert(!stages.some(st => st.type === 'play' && st.card && st.card.nm === 'Flick Knives'), 'transform: Flick Knives pas en étape isolée avant l\'attaque');
  // …mais un renfort DANS l'échange de la dague.
  const clash = stages.find(st => st.type === 'clash');
  assert(clash && (clash.pumps || []).some(p => p.nm === 'Flick Knives'), 'transform: Flick Knives = renfort de l\'échange');
  // Une étape de transformation apparaît (à l'instant du « becomes »).
  assert(stages.some(st => st.type === 'transform' && /Funnel Web/.test(st.sub || '')), 'transform: étape de transformation présente');

  // Transformation SANS ligne « becomes » (ex. Levia) : détectée via le bloc
  // HERO FORMS (forme du héros par tour) — indépendant du phrasé du log.
  const levRaw = [
    '=== Talishar game 89 — test ===', '',
    "Levia's turn 1 has begun.", 'Levia played Bloodrush Bellow',
    "Levia's turn 2 has begun.", 'Levia played Barraging Beatdown',
    '', '=== META ===', 'me: Levia', 'opp: Dummy',
    '', '=== HERO FORMS (forme du héros par tour : toi | adversaire) ===',
    '[Levia #1] me: Levia | opp: Dummy',
    '[Levia #2] me: Blasmophet, the Soul Harvester | opp: Dummy'
  ].join('\n');
  const lev = Parser.parse(levRaw);
  const levSteps = BR.buildTimeline(lev).steps;
  const levStages = levSteps.map(s => s.stage);
  const levTrans = levStages.filter(st => st.type === 'transform');
  assert(levTrans.length === 1 && /Blasmophet/.test(levTrans[0].sub) && levTrans[0].side === 'me',
    'transform (Levia, sans « becomes ») : détecté via HERO FORMS, une seule bannière côté moi');
  assert(!levTrans.some(st => /null/.test(st.sub || '')), 'transform : pas de bannière parasite « null → … »');
  assert(/Blasmophet/.test(levSteps[levSteps.length - 1].form.me), 'transform (Levia) : forme finale = Blasmophet');

  // Transformation de l'ADVERSAIRE (je subis une Marionette qui se transforme) :
  // bannière côté opp + forme adverse mise à jour (symétrie me/opp).
  const oppRaw = [
    '=== Talishar game 90 — test ===', '',
    "Bravo's turn 1 has begun.", 'Bravo played Crush Confidence',
    "Arakni, Marionette's turn 1 has begun.", 'Arakni, Marionette played Sharpen Steel',
    'Arakni, Marionette becomes Arakni, Funnel Web',
    '', '=== META ===', 'me: Bravo', 'opp: Arakni, Marionette'
  ].join('\n');
  const oppSteps = BR.buildTimeline(Parser.parse(oppRaw)).steps;
  const oppTrans = oppSteps.map(s => s.stage).filter(st => st.type === 'transform');
  assert(oppTrans.length === 1 && oppTrans[0].side === 'opp' && /Funnel Web/.test(oppTrans[0].sub),
    'transform (adversaire) : bannière côté opp (Marionette → Funnel Web)');
  assert(/Funnel Web/.test(oppSteps[oppSteps.length - 1].form.opp), 'transform (adversaire) : forme adverse finale mise à jour');

  // Transformation DÉCLENCHÉE PAR UN BLOCAGE (ex. Mask of Deceit, trigger de
  // défense) : le log l'écrit ENTRE le blocage et la résolution du combat,
  // AVANT « Combat resolved » — mais dans la table elle doit apparaître APRÈS
  // le clash (le bloc au casque), pas avant (cas réel : partie 1750820, tour 1).
  const maskRaw = [
    '=== Talishar game 91 — test ===', '',
    "Bravo's turn 1 has begun.",
    'Bravo played Spinal Crush',
    "Arakni, Redback blocked with Mask of Deceit",
    'Arakni, Redback becomes Arakni, Orb-Weaver',
    'Arakni, Redback is about to take 3 damage from Spinal Crush',
    'Arakni, Redback took 3 damage',
    'Combat resolved with a hit for 3 damage',
    "Arakni, Redback's turn 2 has begun.",   // établit le nom de l'adversaire (résolution des joueurs)
    'Arakni, Redback played Sink Below',
    '', '=== META ===', 'me: Bravo', 'opp: Arakni, Redback'
  ].join('\n');
  const maskSteps = BR.buildTimeline(Parser.parse(maskRaw)).steps;
  const maskStages = maskSteps.map(s => s.stage);
  const clashIdx = maskStages.findIndex(st => st.type === 'clash');
  const transIdx = maskStages.findIndex(st => st.type === 'transform');
  assert(clashIdx >= 0 && transIdx >= 0 && clashIdx < transIdx,
    'transform (déclenchée par un blocage, ex. Mask of Deceit) : le clash apparaît AVANT la transformation');
})();

// ---------- Undo : action annulée retirée (+ re-log dédupliqué) ----------
console.log('Undo —');
(function () {
  const undoRaw = '=== Talishar game 77 — test ===\n\n' +
    "Ehecalt's turn 1 has begun.\n" +
    "Ehecalt activated Hunter's Klaive\n" +
    'Ehecalt activated Flick Knives\n' +
    'Ehecalt undid their last action\n' +   // annule Flick Knives (une seule fois)
    'Ehecalt played Tarantula Toxin\n' +
    'Ehecalt played Sting\n' +
    'Ehecalt undid their last action\n' +   // annule Sting…
    'Ehecalt played Sting\n' +              // …puis re-log de Sting
    '\n=== META ===\nme: Ehecalt\n';
  const ur = Parser.parse(undoRaw);
  const t1 = ur.turns.find(t => t.turnNumber === 1);
  const cards = (t1.events || []).filter(e => e.type === 'played' || e.type === 'activated').map(e => e.card);
  assert(!cards.includes('Flick Knives'), 'undo: action annulée une seule fois (Flick Knives) retirée');
  eq(cards.filter(c => c === 'Sting').length, 1, 'undo: re-log → une seule occurrence de Sting');
  assert(cards.includes("Hunter's Klaive") && cards.includes('Tarantula Toxin'), 'undo: les actions NON annulées restent');

  // Blocage annulé : « blocked with X » puis undo → X ne doit PAS rester comme
  // carte de défense fantôme (trouvé sur un corpus réel : 5 cas concrets où
  // seul played/activated/pitched était couvert, jamais blocked).
  const blockUndoRaw = '=== Talishar game 78 — test ===\n\n' +
    "Ehecalt's turn 1 has begun.\n" +
    'nissy played Bare Fangs\n' +
    'Ehecalt blocked with Sink Below\n' +
    'Ehecalt undid their last action\n' +   // annule le blocage
    'Ehecalt passed\n' +
    '\n=== META ===\nme: Ehecalt\nopp: nissy\n';
  const bur = Parser.parse(blockUndoRaw);
  const bt1 = bur.turns.find(t => t.turnNumber === 1);
  assert(!(bt1.events || []).some(e => e.type === 'blocked'), 'undo: blocage annulé retiré (plus de carte de défense fantôme)');

  // Annulation CONSENTIE (2 lignes : « requests to undo » + « allowed undoing »).
  // Talishar y révèle le JEU complet → on retire le played + son pitch de paiement,
  // pas seulement la dernière action. Sinon la carte annulée puis rejouée (Deathly
  // Wail) reste en double et apparaît en faux « renfort » (game 1925934, Vynnset T2).
  eq(Parser.classifyLine('Vynnset requests to undo the last action').type, 'undo', 'undo consenti: « requests to undo » → undo');
  eq(Parser.classifyLine('Vynnset requests to undo the last action').full, true, 'undo consenti: drapeau full');
  eq(Parser.classifyLine('Oscilio allowed undoing the last action').type, 'undoAllowed', 'undo consenti: « allowed undoing » → accord (rend la demande effective)');
  const consentRaw = '=== Talishar game 79 — test ===\n\n' +
    "Vynnset's turn 1 has begun.\n" +
    'Vynnset played Deathly Wail\n' +
    '🎯Oscilio was chosen as the target.\n' +
    'Vynnset pitched Fasting Carcass\n' +
    'Vynnset requests to undo the last action\n' +
    'Oscilio allowed undoing the last action\n' +
    'Vynnset played Deathly Wail\n' +               // rejeu après annulation
    'Vynnset pitched Fasting Carcass\n' +
    '\n=== META ===\nme: Oscilio\nopp: Vynnset\n';
  const cr = Parser.parse(consentRaw);
  const ct1 = cr.turns.find(t => t.turnNumber === 1);
  eq((ct1.events || []).filter(e => e.type === 'played' && e.card === 'Deathly Wail').length, 1, 'undo consenti: un seul Deathly Wail restant (le rejoué)');
  eq((ct1.events || []).filter(e => e.type === 'pitched').length, 1, 'undo consenti: un seul pitch restant (paiement du jeu annulé retiré)');
})();

// ---------- Bannissement : « <Carte> was banished. » → étape + jetons Runechant ----------
console.log('Banish / Runechant —');
(function () {
  eq(Parser.classifyLine('Deathly Wail was banished.').type, 'banished', 'banish: « was banished » classifié');
  eq(Parser.classifyLine('Deathly Wail was banished.').card, 'Deathly Wail', 'banish: nom de carte extrait');
  // « was played with a cost of N » ne doit PAS être capté comme banish/played.
  eq(Parser.classifyLine('Scour was played with a cost of 3.').type, 'info', 'banish: garde-fou « was played with a cost » intact');
  // Étape banish de début de tour adverse (Vynnset bannit une carte → moteur de
  // Runechant). Le Runechant qui inflige des dégâts CE tour doit figurer dans les
  // jetons adverses dès le début du tour (plancher prouvé, corrige le décalage).
  const banRec = {
    myName: 'Me', oppName: 'Vynnset',
    players: { me: { hero: 'Me', equipment: {} }, opp: { hero: 'Vynnset', equipment: {} } },
    lifeSeries: { me: [40, 40], opp: [40, 40] },
    turns: [
      { player: 'Vynnset', label: 'Vynnset — Tour 1', hand: [], arsenal: [], field: { me: [], opp: [] }, events: [
        { type: 'cardChosen', card: 'Deathly Wail', _idx: 1 },
        { type: 'banished', card: 'Deathly Wail', _idx: 2 },
        { type: 'played', player: 'Vynnset', card: 'Deathly Wail', _idx: 3 },
        { type: 'arcaneDamage', dealer: 'Vynnset', source: 'Runechant', amount: 1, actual: true, _idx: 4 },
        { type: 'damageTaken', player: 'Me', amount: 1, _idx: 5 },
        { type: 'combatResult', hit: true, amount: 6, _idx: 6 }
      ] }
    ]
  };
  const banSteps = BR.buildTimeline(banRec).steps;
  const banStep = banSteps.find(s => s.stage.banish);
  assert(banStep && /bannit Deathly Wail/.test(banStep.stage.text), 'banish: étape « bannit X » présente au début du tour adverse');
  assert(banSteps.some(s => (s.state.oppTokens || []).some(c => /runechant/i.test(c))), 'runechant: jeton présent côté adverse dès qu\'il frappe ce tour');
})();

// ---------- Assainissement main : artefacts DOM (HexagonRedGemGlow) écartés ----------
console.log('Assainissement main —');
(function () {
  const junkRaw = [
    '=== Talishar game 80 — test ===', '',
    "Me's turn 1 has begun.",
    'Me played Burn Bare',
    "Opp's turn 2 has begun.",
    'Opp played Sting',
    '', '=== META ===', 'me: Me', 'opp: Opp',
    'my_equipment: arms=Metacarpus Node (metacarpus_node)',
    '', '=== HAND SNAPSHOTS (ta main, captée depuis le DOM — jamais celle de l\'adversaire) ===',
    '[Me #1] Burn Bare, Scour',
    '[Opp #2] Metacarpus Node, HexagonRedGemGlow-HR6qHYfn',   // capture parasite (équipement + halo)
    '', '=== HAND TIMELINE (main, à chaque changement | pos = ligne de log) ===',
    '[3] Burn Bare, Scour',
    '[5] Metacarpus Node, HexagonRedGemGlow-HR6qHYfn',
    '[6] Scour'
  ].join('\n');
  const jr = Parser.parse(junkRaw);
  const junkInSnap = Object.values(jr.snapshots.hand).some(v => (v || []).some(c => /gemglow/i.test(c)));
  assert(!junkInSnap, 'assainissement: artefact HexagonRedGemGlow retiré des instantanés de main');
  assert(!jr.handTimeline.some(h => (h.cards || []).some(c => /gemglow/i.test(c))), 'assainissement: artefact retiré de la HAND TIMELINE');
  // L'instantané parasite (parasite SEUL) devient null → repli, pas une main d'équipement.
  eq(jr.snapshots.hand['Opp#2'], null, 'assainissement: instantané vidé par le filtrage → null (repli)');
  const jrSteps = BR.buildTimeline(jr).steps;
  assert(!jrSteps.some(s => (s.state.meHandCards || []).some(c => /gemglow/i.test(c))), 'assainissement: aucune étape n\'affiche l\'artefact en main');
  // Main de début de tour visible : Burn Bare est en main sur la bannière AVANT
  // d'être jouée (constat 3 — carte jamais vue en main).
  const meBanner = jrSteps.find(s => s.stage.type === 'banner' && /Ton tour|Début/.test(s.stage.big) && (s.state.meHandCards || []).indexOf('Burn Bare') >= 0);
  assert(meBanner && meBanner.state.meHandCards.indexOf('Scour') >= 0, 'main visible: Burn Bare ET Scour présents sur la bannière de début de tour');
})();

// ---------- Formes de héros par tour (Arakni se transforme) ----------
console.log('Hero forms —');
(function () {
  const rawHF = [
    '=== Talishar game 999 — test ===',
    '',
    '🎲 you rolled 5 and Gravy Bones rolled 3.',
    "Arakni Marionette's turn 1 has begun.",
    'Arakni Marionette played Sharpen',
    "Gravy Bones's turn 2 has begun.",
    'Gravy Bones played Rig',
    "Arakni Orb Weaver's turn 3 has begun.",
    'Arakni Orb Weaver played Web',
    'Arakni Orb Weaver (Zup) won! 🎉',
    '',
    '=== HERO FORMS (forme du héros par tour : toi | adversaire) ===',
    '[Arakni Marionette #1] me: Arakni, Marionette | opp: Gravy Bones, Shipwrecked Looter',
    '[Arakni Orb Weaver #3] me: Arakni, Orb Weaver | opp: Gravy Bones, Shipwrecked Looter',
  ].join('\n');
  const hf = Parser.parse(rawHF);
  // Nom de héros avec virgule (« Arakni, Marionette ») : surtout PAS de split.
  eq((hf.snapshots.heroForm['Arakni Marionette#1'] || {}).me, 'Arakni, Marionette', 'hero forms: forme de départ, virgule préservée');
  eq((hf.snapshots.heroForm['Arakni Orb Weaver#3'] || {}).me, 'Arakni, Orb Weaver', 'hero forms: forme après transformation captée');
  const t3 = (hf.turns || []).find(t => t.turnNumber === 3);
  assert(t3 && t3.heroForm && t3.heroForm.me === 'Arakni, Orb Weaver', 'hero forms: forme attachée au bon tour');
})();

// ---------- Grabber : fusion des instantanés de log (anti-duplication) ----------
console.log('Grabber merge —');
(function () {
  // On extrait la fonction PURE mergeLines du userscript (sans exécuter le boot
  // navigateur) et on la teste sur des séquences d'instantanés.
  const src = fs.readFileSync(path.join(__dirname, '..', 'talishar-log-grabber.user.js'), 'utf8');
  // Extrait le code source d'une fonction déclarée dans le userscript.
  const grab = name => {
    const start = src.indexOf('function ' + name);
    const braceStart = src.indexOf('{', start);
    let depth = 0, end = braceStart;
    for (; end < src.length; end++) { const c = src[end]; if (c === '{') depth++; else if (c === '}' && --depth === 0) { end++; break; } }
    return src.slice(start, end);
  };
  // mergeLines s'appuie sur containsBlock → on évalue les deux dans la même portée.
  const mergeLines = eval('(function(){' + grab('mergeLines') + '\n' + grab('containsBlock') + '\nreturn mergeLines;})()');
  const stripTxt = eval('(' + grab('stripHtmlText') + ')');
  const run = (seq, keyFn) => { let cap = []; seq.forEach(v => { cap = mergeLines(cap, v, keyFn).lines; }); return cap; };

  // Démarrage à vide.
  eq(mergeLines([], ['a', 'b']).lines.join('|'), 'a|b', 'merge: captured vide → adopte visible');
  // Fenêtre glissante : queue(captured)==tête(visible) → n'ajoute que le suffixe.
  eq(mergeLines(['a', 'b', 'c'], ['b', 'c', 'd']).lines.join('|'), 'a|b|c|d', 'merge: fenêtre glissante');
  // Journal complet qui grandit par la fin (préfixe) → suffixe seulement.
  eq(mergeLines(['T', 'a', 'b'], ['T', 'a', 'b', 'c']).lines.join('|'), 'T|a|b|c', 'merge: journal complet étendu');
  // Contenu disjoint (après repli en tête) → ajout.
  eq(mergeLines(['T', 'a'], ['U', 'b']).lines.join('|'), 'T|a|U|b', 'merge: contenu disjoint ajouté');

  // ANTI-DUPLICATION (le bug) : re-rendu du MÊME journal complet à répétition
  // ne doit PAS empiler des doublons.
  const full1 = ['Ehe passed', 'Turn 1nissy', 'nissy played Look Tuff'];
  const full2 = full1.concat(['Ehe blocked with Static Shock']);
  eq(run([full1, full2, full2, full2, full1, full2]).join('|'), full2.join('|'),
    'merge: re-rendus complets répétés → aucun doublon (journal = 1 seule copie)');
  // Re-rendu identique répété : longueur stable.
  eq(run([full2, full2, full2]).length, full2.length, 'merge: re-rendu identique → longueur stable');

  // RECOUSE du chatLog BRUT (v1.25) : le grabber accumule la fenêtre chatLog
  // verbatim tick-par-tick avec CETTE MÊME fonction. Le tampon roulant borné de
  // Talishar fait glisser la fenêtre (tours anciens qui sortent) ; l'accumulation
  // doit reconstituer le chatLog COMPLET (sinon couleurs des 1ers tours perdues).
  const w1 = ['[[TURN_START:1:1]]', 'P1 played Foo', 'P1 pitched Bar'];
  const w2 = ['P1 pitched Bar', '[[TURN_START:2:1]]', 'P2 played Baz'];        // glisse d'1 cran
  const w3 = ['[[TURN_START:2:1]]', 'P2 played Baz', '[[TURN_START:3:1]]'];    // glisse encore
  eq(run([w1, w1, w2, w3]).join('|'),
    '[[TURN_START:1:1]]|P1 played Foo|P1 pitched Bar|[[TURN_START:2:1]]|P2 played Baz|[[TURN_START:3:1]]',
    'raw: fenêtres chatLog glissantes recousues → chatLog complet (tous tours)');

  // ── chatLog BRUT (HTML) : Talishar REGÉNÈRE le HTML à chaque poll et l'image du
  // héros change quand il se transforme (Arakni) → comparer le HTML faisait passer
  // des entrées déjà vues pour du neuf : tout le journal était ré-empilé à chaque
  // tick (logs de 15 Mo). On compare donc sur le TEXTE.
  const htmlLine = (txt, img) => "<span onmouseover=\"ShowDetail(event,'./WebpImages/" + img + ".webp')\">" + txt + '</span>';
  const r1 = [htmlLine('Arakni activated', 'arakni'), htmlLine('P1 played Foo', 'foo_red')];
  // Même journal, mais le héros s'est transformé → l'URL d'image change partout.
  const r2 = [htmlLine('Arakni activated', 'arakni_orb_weaver'), htmlLine('P1 played Foo', 'foo_red'),
              htmlLine('P1 played Bar', 'bar_blue')];
  const merged = run([r1, r1, r2, r2, r1], stripTxt);
  eq(merged.length, 3, 'raw HTML : héros transformé (URL d’image changée) → aucune duplication');
  eq(merged.map(stripTxt).join('|'), 'Arakni activated|P1 played Foo|P1 played Bar',
    'raw HTML : le contenu reste le journal complet, une seule fois');
  // Sans clé de comparaison, le même scénario empilerait tout (garde du bug).
  assert(run([r1, r2, r1, r2]).length > 3, 'raw HTML : comparaison brute (sans clé) → c’était bien ça le bug');

  // Tampon roulant PLEIN : Talishar fait démarrer chaque fenêtre par une entrée
  // VIDE « » → sans filtre, aucun chevauchement : fenêtre ré-empilée à chaque
  // action (partie 2562557, brut recopié 28×). rawChatWindow retire ces entrées.
  const rawChatWindow = eval('(function(){' + grab('stripHtmlText') + '\n' + grab('rawChatWindow') + '\nreturn rawChatWindow;})()');
  const v1 = ['a', 'b', 'c', 'd'], v2 = ['', 'c', 'd', 'e'], v3 = ['', 'd', 'e', 'f'];   // v1 : début de partie, tampon pas encore plein
  assert(run([v1, v2, v3], stripTxt).length > 6, 'raw : entrée vide en tête de fenêtre → c’était bien ça le bug');
  eq(run([v1, v2, v3].map(rawChatWindow), stripTxt).join('|'), 'a|b|c|d|e|f',
    'raw : entrées vides filtrées → fenêtres recousues sans duplication');

  // Fenêtre en RETARD (déjà entièrement contenue dans l'accumulé) → rien à ajouter.
  eq(mergeLines(['a', 'b', 'c', 'd'], ['b', 'c']).lines.join('|'), 'a|b|c|d',
    'merge: fenêtre déjà contenue → aucun ré-empilement');

  // ── stitchAdopt : adoption du chatLog sans perdre les 1ers tours (anti-troncature).
  const sa0 = src.indexOf('function stitchAdopt');
  const sabs = src.indexOf('{', sa0);
  let sad = 0, sa1 = sabs;
  for (; sa1 < src.length; sa1++) { const c = src[sa1]; if (c === '{') sad++; else if (c === '}' && --sad === 0) { sa1++; break; } }
  const stitchAdopt = eval('(' + src.slice(sa0, sa1) + ')');
  // Fenêtre chatLog TRONQUÉE (démarre au tour 3) alors que l'accumulé a les tours
  // 1-2 → on préserve le préfixe puis on bascule (bug : la partie « commençait au
  // tour 3 »). Aucune duplication (pas de chevauchement de n° de tour).
  const capPrefix = ["Alpha's turn 1 has begun.", 'Alpha played A', "Beta's turn 2 has begun.", 'Beta played B'];
  const visTrunc = ["Alpha's turn 3 has begun.", 'Alpha played C'];
  eq(stitchAdopt(capPrefix, visTrunc).join('|'), capPrefix.concat(visTrunc).join('|'),
    'stitchAdopt: fenêtre chatLog tronquée → préfixe (tours 1-2) préservé + fenêtre');
  // Chevauchement complet (le chatLog démarre AUSSI au tour 1) → on adopte la
  // fenêtre seule, pas de doublon des premiers tours.
  const visFull = ["Alpha's turn 1 has begun.", 'Alpha played A', "Beta's turn 2 has begun.", 'Beta played B', "Alpha's turn 3 has begun."];
  eq(stitchAdopt(capPrefix, visFull).join('|'), visFull.join('|'),
    'stitchAdopt: chatLog complet (démarre au tour 1) → adopté seul (aucun doublon)');
  // Chevauchement PARTIEL : accumulé tours 1-5, fenêtre tours 3-4 → on garde 1-2
  // puis la fenêtre (3-4), sans dupliquer 3.
  const capLong = ["A's turn 1 has begun.", "A's turn 2 has begun.", "A's turn 3 has begun.", "A's turn 4 has begun.", "A's turn 5 has begun."];
  const visMid = ["A's turn 3 has begun.", "A's turn 4 has begun."];
  eq(stitchAdopt(capLong, visMid).join('|'), ["A's turn 1 has begun.", "A's turn 2 has begun.", "A's turn 3 has begun.", "A's turn 4 has begun."].join('|'),
    'stitchAdopt: chevauchement partiel → préfixe (1-2) + fenêtre (3-4), tour 3 non dupliqué');
  // Format DOM (« Turn N<joueur> ») pour l'accumulé, chatLog pour la fenêtre.
  eq(stitchAdopt(['Turn 1Alpha', 'Alpha played A'], visTrunc).join('|'), ['Turn 1Alpha', 'Alpha played A'].concat(visTrunc).join('|'),
    'stitchAdopt: préfixe au format DOM (Turn N<joueur>) reconnu et préservé');
  // Accumulé vide → adopte la fenêtre.
  eq(stitchAdopt([], visTrunc).join('|'), visTrunc.join('|'), 'stitchAdopt: accumulé vide → fenêtre');

  // ── chatLogToLines : journal structuré (state.game.chatLog) → format parseur.
  // Dépendances de la fonction (référencées par clôture lexicale à l'eval).
  const TURN_START_RE = /\[\[TURN_START:(\d+):(\d+)\]\]/;
  const stripHtmlText = x => String(x == null ? '' : x).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const cl0 = src.indexOf('function chatLogToLines');
  const clbs = src.indexOf('{', cl0);
  let cd = 0, cl1 = clbs;
  for (; cl1 < src.length; cl1++) { const c = src[cl1]; if (c === '{') cd++; else if (c === '}' && --cd === 0) { cl1++; break; } }
  const chatLogToLines = eval('(' + src.slice(cl0, cl1) + ')');

  // Échantillon réel (diag replay Oscilio vs Briar) : HTML, marqueurs de tour,
  // « Player N », ligne de victoire, entrée vide.
  const rawChat = [
    "<span style='color:#cb0202;'>Player 1 activated <b>Oscilio</b></span>",
    "Player 1 played <b>Nucleus Aetherbolt</b>",
    "Player 2's Briar was targeted",
    "Player 2 took 3 damage",
    "[[TURN_START:1:2]]",
    "Player 2 played Nimblism",
    "[[TURN_START:1:1]]",
    "Player 1 (-) won! 🎉",
    ""
  ];
  const lines = chatLogToLines(rawChat, 'Oscilio', 'Briar');
  eq(lines[0], 'Oscilio activated Oscilio', 'chatLog: HTML retiré + Player 1→héros');
  eq(lines[1], 'Oscilio played Nucleus Aetherbolt', 'chatLog: play mappé');
  eq(lines[3], 'Briar took 3 damage', 'chatLog: dégâts Player 2→héros');
  eq(lines[4], "Briar's turn 1 has begun.", 'chatLog: TURN_START:1:2 → en-tête Briar');
  eq(lines[6], "Oscilio's turn 1 has begun.", 'chatLog: TURN_START:1:1 → en-tête Oscilio');
  eq(lines[7], 'Oscilio (-) won! 🎉', 'chatLog: ligne de victoire mappée');
  eq(lines.length, 8, 'chatLog: entrée vide ignorée');
  eq(chatLogToLines('pas un tableau', 'A', 'B').length, 0, 'chatLog: entrée non-tableau → []');

  // Les en-têtes produits sont bien reconnus par le parseur (mêmes regex).
  const thRe = /^(.+?)'s turn (\d+) has begun\.$/;
  eq(thRe.test(lines[4]), true, 'chatLog: en-tête compatible turnHeaderRe du parseur');

  // Intégration : re-rendus complets répétés du chatLog (comme en live) → aucun
  // doublon via merge (le vrai correctif de la duplication).
  const g1 = chatLogToLines(rawChat.slice(0, 6), 'Oscilio', 'Briar');
  const g2 = chatLogToLines(rawChat, 'Oscilio', 'Briar');
  eq(run([g1, g2, g2, g1, g2]).join('\n'), g2.join('\n'),
    'chatLog+merge: journaux complets répétés → une seule copie');

  // ── Pseudos : « adversaire non nommé » (your opponent) ne bloque plus l'envoi.
  // On extrait les 2 helpers PURS du userscript (slice+eval, comme mergeLines).
  const evalFn = name => {
    const s0 = src.indexOf('function ' + name);
    const sbs = src.indexOf('{', s0);
    let d = 0, s1 = sbs;
    for (; s1 < src.length; s1++) { const c = src[s1]; if (c === '{') d++; else if (c === '}' && --d === 0) { s1++; break; } }
    return eval('(' + src.slice(s0, s1) + ')');
  };
  const isPlaceholderName = evalFn('isPlaceholderName');
  const isUiGarbageName = evalFn('isUiGarbageName');

  // Placeholder = libellé générique quand le pseudo n'est pas exposé (à nuller).
  eq(isPlaceholderName('your opponent'), true, 'placeholder: « your opponent »');
  eq(isPlaceholderName('You'), true, 'placeholder: « You » (insensible casse)');
  eq(isPlaceholderName(' opponent '), true, 'placeholder: espaces tolérés');
  eq(isPlaceholderName('Waouh'), false, 'placeholder: vrai pseudo « Waouh » non touché');
  eq(isPlaceholderName('SpicyNoodles'), false, 'placeholder: vrai pseudo « SpicyNoodles » non touché');
  eq(isPlaceholderName(null), false, 'placeholder: null → false');

  // UI garbage = vrai signe de capture dégradée (à bloquer). « your opponent »
  // n'en fait PLUS partie → ne bloque plus.
  eq(isUiGarbageName('your opponent'), false, 'ui-garbage: « your opponent » ne bloque plus');
  eq(isUiGarbageName('you'), false, 'ui-garbage: « you » ne bloque plus');
  eq(isUiGarbageName('PRIORITY'), true, 'ui-garbage: « PRIORITY » bloque toujours');
  eq(isUiGarbageName("Unknown's Turn"), true, 'ui-garbage: « Unknown’s Turn » bloque toujours');
  eq(isUiGarbageName('Betsy'), false, 'ui-garbage: vrai pseudo non bloqué');

  // Intention (le bug corrigé) : une partie complète dont l'adversaire est
  // « your opponent » ne doit produire AUCUN issue de pseudo.
  const nameIssues = ['your opponent', 'SpicyNoodles'].filter(n => isUiGarbageName(n));
  eq(nameIssues.length, 0, 'régression 1946448: « your opponent » n’ajoute plus d’issue → envoi débloqué');

  // ── Compteurs d'équipement (v1.31) : DEUX champs distincts sur l'objet-carte.
  // `counters` = charges (Tunic…), `defCounters` = compteurs de BLOCAGE « -1 »
  // (battleworn : CoreLogic.php fait `$equipCharacter[$i+4] -= 1`, sérialisé en
  // defCounters par BuildGameState.php). Le bug : on ne lisait que `counters`
  // → aucun « -1 » n'était capté et le bloc EQUIP COUNTERS disparaissait du log.
  const equipCounterOf = eval('(function(){' + grab('asNum') + '\n' + grab('equipCounterOf') + '\nreturn equipCounterOf;})()');
  const ctrOf = card => JSON.stringify(equipCounterOf(card));
  eq(ctrOf({ counters: 0, defCounters: -1 }), '{"n":null,"def":-1}',
    'compteurs: battleworn (defCounters=-1) capté même sans charges');
  eq(ctrOf({ counters: 3 }), '{"n":3,"def":null}', 'compteurs: charges (Tunic=3) captées');
  eq(ctrOf({ counters: 3, defCounters: -1 }), '{"n":3,"def":-1}',
    'compteurs: charges et blocage coexistent sans être mélangés');
  eq(equipCounterOf({ counters: 0, defCounters: 0 }), null, 'compteurs: 0/0 → null (pas de badge)');
  eq(equipCounterOf({}), null, 'compteurs: objet sans compteur → null');
  eq(equipCounterOf(undefined), null, 'compteurs: slot vide → null');

  // ── Purge LRU du localStorage (v1.27) : borne l'empreinte pour ne pas saturer
  // le quota partagé avec l'app Talishar (« exceeded the quota »). On extrait les
  // 3 fonctions du userscript (slice+eval) dans une clôture avec un faux
  // localStorage et les constantes/variables qu'elles référencent.
  const LS_META_PREFIX = 'taliMeta_';
  const LS_ALL_PREFIXES = ['taliLog_', 'taliHand_', 'taliHandTl_', 'taliArsenal_', 'taliOppArs_',
    'taliField_', 'taliFieldTl_', 'taliGrave_', 'taliBanish_', 'taliSoul_', 'taliLife_', 'taliMeta_',
    'taliTs_', 'taliEnd_', 'taliChain_', 'taliHeroForm_', 'taliEqCtr_', 'taliRawChat_'];
  // Doit rester le miroir de LS_ALL_PREFIXES du userscript (sinon une purge
  // laisserait des clés derrière elle).
  eq(LS_ALL_PREFIXES.length, (src.match(/const LS_[A-Z_]*PREFIX = '/g) || []).length,
    'purge: le faux store liste TOUS les préfixes du userscript');
  let gameName = 'g_current';
  const store = {};
  const localStorage = {
    get length() { return Object.keys(store).length; },
    key(i) { return Object.keys(store)[i] ?? null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
  // Budget en octets (v1.30) : constantes/état référencés par les fonctions eval'ées.
  const MAX_LS_BYTES = 1500000;
  const BUDGET_THROTTLE_MS = 10000;
  let lastBudgetAt = 0;
  let overBudget = false;
  const storedGameNames = evalFn('storedGameNames');
  const removeGame = evalFn('removeGame');
  const capturedAtOf = evalFn('capturedAtOf');
  const purgeOldGames = evalFn('purgeOldGames');
  const lsBytesOf = evalFn('lsBytesOf');
  const grabberBytes = evalFn('grabberBytes');
  const gameBytes = evalFn('gameBytes');
  const enforceBudget = evalFn('enforceBudget');
  const sweepOrphanKeys = evalFn('sweepOrphanKeys');

  // Fabrique une partie stockée : toutes les clés de préfixes + méta horodatée.
  const seedGame = (gn, iso) => {
    for (const p of LS_ALL_PREFIXES) store[p + gn] = '[]';
    store[LS_META_PREFIX + gn] = JSON.stringify({ capturedAt: iso });
  };
  // 12 parties d'âges croissants + la courante (la plus récente).
  for (let i = 1; i <= 12; i++) seedGame('g' + i, '2026-01-' + String(i).padStart(2, '0') + 'T00:00:00Z');
  seedGame('g_current', '2026-02-01T00:00:00Z');

  eq(storedGameNames().sort().length, 13, 'purge: 13 parties stockées au départ');

  // Purge en gardant 8 récentes (+ la courante) → 12 anciennes - 8 gardées = 4 purgées.
  const purged = purgeOldGames(8);
  eq(purged, 4, 'purge: 4 parties les plus anciennes retirées');
  const remaining = storedGameNames();
  eq(remaining.length, 9, 'purge: 8 récentes + la courante restent');
  eq(remaining.includes('g_current'), true, 'purge: la partie courante est TOUJOURS conservée');
  eq(remaining.includes('g1'), false, 'purge: la plus ancienne (g1) est retirée');
  eq(remaining.includes('g4'), false, 'purge: g4 (au-delà du top 8) est retirée');
  eq(remaining.includes('g5'), true, 'purge: g5 (dans le top 8 récent) est conservée');
  // removeGame retire TOUTES les clés de la partie (pas de fuite d'un préfixe).
  const leaked = LS_ALL_PREFIXES.filter(p => Object.prototype.hasOwnProperty.call(store, p + 'g1'));
  eq(leaked.length, 0, 'purge: removeGame efface tous les préfixes (aucune clé orpheline)');

  // Purge agressive (keep 0) : ne garde QUE la partie courante.
  purgeOldGames(0);
  eq(storedGameNames().join(','), 'g_current', 'purge agressive (0): seule la partie courante subsiste');

  // ── Plafond en OCTETS (v1.30). Le nb de parties ne suffit pas : le quota (~5 Mo)
  // est PARTAGÉ avec l'app Talishar, donc 8 parties longues l'épuisaient et c'était
  // TALISHAR qui n'arrivait plus à écrire (« exceeded the quota » sur
  // sessionRecoveryDismissed_*) pendant que nos écritures passaient encore.
  const reset = () => { for (const k of Object.keys(store)) delete store[k]; lastBudgetAt = 0; overBudget = false; };
  // Partie de `chars` caractères utiles (poids compté en UTF-16 → ×2 octets).
  const seedBig = (gn, iso, chars) => {
    seedGame(gn, iso);
    store['taliRawChat_' + gn] = 'x'.repeat(chars);
  };

  reset();
  eq(lsBytesOf('taliLog_absent'), 0, 'octets: clé absente → 0');
  store.taliLog_x = 'abcd';
  eq(lsBytesOf('taliLog_x'), ('taliLog_x'.length + 4) * 2, 'octets: (clé + valeur) × 2 (UTF-16)');
  reset();

  // 10 parties de ~200 Ko (100 000 caractères) = ~2 Mo → au-dessus du budget.
  for (let i = 1; i <= 9; i++) seedBig('g' + i, '2026-01-' + String(i).padStart(2, '0') + 'T00:00:00Z', 100000);
  seedBig('g_current', '2026-02-01T00:00:00Z', 100000);
  eq(grabberBytes() > MAX_LS_BYTES, true, 'budget: 10 parties de ~200 Ko dépassent le plafond');
  eq(Math.abs(gameBytes('g1') - 200000) < 2000, true, 'budget: gameBytes ≈ 200 Ko pour une partie de 100k caractères');
  const cut = enforceBudget(false);
  eq(cut, 3, 'budget: purge des 3 parties les plus anciennes (juste assez pour repasser sous le plafond)');
  eq(grabberBytes() <= MAX_LS_BYTES, true, 'budget: empreinte revenue sous ~1,5 Mo');
  eq(storedGameNames().includes('g1'), false, 'budget: g1 (la plus ancienne) purgée');
  eq(storedGameNames().includes('g_current'), true, 'budget: la partie courante est épargnée');
  eq(overBudget, false, 'budget: plus de dépassement → pas d’alerte canari');

  // Throttle : un 2e appel immédiat ne remesure rien (la mesure relit tout le store).
  for (let i = 20; i <= 29; i++) seedBig('h' + i, '2026-03-' + String(i - 19).padStart(2, '0') + 'T00:00:00Z', 100000);
  eq(enforceBudget(true), 0, 'budget: appel throttlé juste après → aucune purge');
  eq(enforceBudget(false) > 0, true, 'budget: appel non throttlé → purge effective');

  // Une SEULE partie plus lourde que le budget : on ne la supprime pas (c'est la
  // partie en cours), on signale la persistance dégradée via le canari.
  reset();
  seedBig('g_current', '2026-02-01T00:00:00Z', 2000000);    // ~4 Mo
  eq(enforceBudget(false), 0, 'budget: rien à purger quand seule la partie courante est stockée');
  eq(storedGameNames().join(','), 'g_current', 'budget: la partie courante n’est JAMAIS supprimée');
  eq(overBudget, true, 'budget: dépassement signalé (canari → persistance locale dégradée)');

  // Hors page de partie (démarrage sur l'accueil : gameName vide) : la partie la
  // plus RÉCEMMENT capturée est protégée (elle peut être en cours dans un autre onglet).
  reset();
  gameName = '';
  seedBig('old1', '2026-01-01T00:00:00Z', 900000);
  seedBig('old2', '2026-01-02T00:00:00Z', 900000);
  seedBig('recent', '2026-01-03T00:00:00Z', 900000);
  enforceBudget(false);
  eq(storedGameNames().join(','), 'recent', 'budget: hors partie, seule la plus récente est protégée');
  gameName = 'g_current';

  // Clés orphelines (pas de taliMeta_) : invisibles à storedGameNames donc jamais
  // purgeables → c'était une fuite définitive quand une écriture était interrompue
  // par un quota saturé (taliMeta_ était écrite en 13e position avant v1.30).
  reset();
  seedGame('vivante', '2026-01-01T00:00:00Z');
  seedGame('orpheline', '2026-01-02T00:00:00Z');
  delete store['taliMeta_orpheline'];
  const swept = sweepOrphanKeys();
  eq(swept, LS_ALL_PREFIXES.length - 1, 'orphelines: toutes les clés sans taliMeta_ sont retirées');
  eq(Object.keys(store).some(k => k.endsWith('orpheline')), false, 'orphelines: plus aucune clé de la partie orpheline');
  eq(storedGameNames().join(','), 'vivante', 'orphelines: la partie indexée est intacte');
  eq(LS_ALL_PREFIXES.every(p => p + 'vivante' in store), true, 'orphelines: aucune clé de la partie saine supprimée');

  // writeAll écrit taliMeta_ EN PREMIER : si le quota interrompt l'écriture, la
  // partie reste INDEXÉE, donc purgeable (plus d'orphelines). On simule un quota
  // qui casse à la 3e écriture.
  reset();
  let writes = 0;
  const realSet = localStorage.setItem;
  localStorage.setItem = (k, v) => { if (++writes === 3) throw new Error('QuotaExceededError'); realSet.call(localStorage, k, v); };
  const captured = [], handSnapshots = {}, handTimeline = [], arsenalSnapshots = {}, oppArsenalSnapshots = {};
  const fieldSnapshots = {}, fieldTimeline = [], graveSnapshots = {}, banishSnapshots = {}, soulSnapshots = {};
  const heroFormSnapshots = {}, equipCounterSnapshots = {}, lifeSnapshots = {}, tsBatches = [], chainLinks = [];
  const capturedRaw = [], endStats = null, meta = { capturedAt: '2026-02-01T00:00:00Z' };
  const LS_PREFIX = 'taliLog_', LS_HAND_PREFIX = 'taliHand_', LS_HANDTL_PREFIX = 'taliHandTl_';
  const LS_ARSENAL_PREFIX = 'taliArsenal_', LS_OPPARS_PREFIX = 'taliOppArs_', LS_FIELD_PREFIX = 'taliField_';
  const LS_FIELDTL_PREFIX = 'taliFieldTl_', LS_GRAVE_PREFIX = 'taliGrave_', LS_BANISH_PREFIX = 'taliBanish_';
  const LS_SOUL_PREFIX = 'taliSoul_', LS_HEROFORM_PREFIX = 'taliHeroForm_', LS_EQCTR_PREFIX = 'taliEqCtr_';
  const LS_LIFE_PREFIX = 'taliLife_', LS_TS_PREFIX = 'taliTs_', LS_CHAIN_PREFIX = 'taliChain_';
  const LS_RAWCHAT_PREFIX = 'taliRawChat_', LS_ENDSTATS_PREFIX = 'taliEnd_';
  const writeAll = evalFn('writeAll');
  eq(writeAll(), false, 'writeAll: quota saturé → false (jamais d’exception vers Talishar)');
  localStorage.setItem = realSet;
  eq(storedGameNames().join(','), 'g_current', 'writeAll: taliMeta_ écrite en 1er → la partie reste purgeable même écriture interrompue');
  eq(purgeOldGames(0) >= 0, true, 'writeAll: la purge peut nettoyer la partie interrompue');
})();

// ---------- 3. Clé DB ----------
const DB = require('../js/db.js').FabDB;
console.log('DB —');
eq(DB.keyFor(rec, raw), '908070', 'clé DB = gameId');
eq(DB.keyFor({ source: {} }, 'abc'), DB.keyFor({ source: {} }, 'abc'), 'clé de repli déterministe');

// normalizeTags : trim, dédup insensible à la casse (1ʳᵉ graphie gardée), tolérant.
eq(DB.normalizeTags(['  gone ', 'gone', 'GONE', 'spell']).join(','), 'gone,spell', 'normalizeTags: trim + dédup casse');
eq(DB.normalizeTags('mono').length, 1, 'normalizeTags: chaîne unique → 1 tag');
eq(DB.normalizeTags(null).length, 0, 'normalizeTags: null → []');
eq(DB.normalizeTags(['', '   ']).length, 0, 'normalizeTags: entrées vides ignorées');
assert(typeof DB.setMeta === 'function', 'DB.setMeta exposé');

// slimEntry : forme STOCKÉE d'une entrée. Le log brut part dans son propre store
// et `record.rawChatLog` (utile seulement au parsing) n'est pas persisté — sans
// ça, afficher le dashboard relisait des centaines de Mo pour rien.
(function () {
  const entry = { gameId: '908070', record: Object.assign({}, rec, { rawChatLog: ['<span>x</span>'] }), raw: raw, tags: ['gone'] };
  const slim = DB.slimEntry(entry);
  eq(slim.raw, undefined, 'slimEntry: le log brut n’est pas stocké dans l’entrée');
  eq(slim.hasRaw, true, 'slimEntry: hasRaw mémorise qu’un log brut existe');
  eq(slim.record.rawChatLog, undefined, 'slimEntry: record.rawChatLog n’est pas persisté');
  eq(slim.tags.join(','), 'gone', 'slimEntry: le reste de l’entrée est intact');
  assert(entry.raw === raw && entry.record.rawChatLog.length === 1, 'slimEntry: l’entrée d’origine n’est pas modifiée');
  eq(DB.slimEntry({ gameId: 'x', record: rec }).hasRaw, false, 'slimEntry: sans log brut → hasRaw faux');
})();

// ---------- 4. Export / Import (sauvegarde multi-appareils) ----------
console.log('Export/Import —');
const backup = DB.buildExport([{ gameId: '908070', record: rec, raw }]);
eq(backup.kind, 'library', 'enveloppe: kind');
eq(backup.version, 1, 'enveloppe: version');
eq(backup.count, 1, 'enveloppe: count');
assert(Array.isArray(backup.games) && backup.games.length === 1, 'enveloppe: games[]');

// Réimport d'une enveloppe complète → entrée conservée telle quelle.
const roundtrip = DB.normalizeImport(backup);
eq(roundtrip.length, 1, 'normalize: enveloppe → 1 entrée');
eq(roundtrip[0].gameId, '908070', 'normalize: gameId préservé');

// Tolérance : tableau brut, entrée nue {record}, entrées invalides ignorées.
eq(DB.normalizeImport([{ gameId: 'x', record: rec }]).length, 1, 'normalize: tableau brut');
const nu = DB.normalizeImport({ record: rec, raw });
eq(nu.length, 1, 'normalize: {record} nu reconstruit');
eq(nu[0].gameId, '908070', 'normalize: gameId dérivé du record');
eq(DB.normalizeImport({ games: [{}, { foo: 1 }, null] }).length, 0, 'normalize: entrées sans record ignorées');
eq(DB.normalizeImport(null).length, 0, 'normalize: entrée nulle → []');

// ---------- 5. Couche de synchro (chargement + API) ----------
console.log('Sync —');
const Sync = require('../js/sync.js').FabSync;
['detectRepo', 'pull', 'push', 'getToken', 'setToken', 'clearToken', 'hasToken', 'canWrite', 'verifyToken']
  .forEach(fn => assert(typeof Sync[fn] === 'function', 'FabSync.' + fn + ' exposé'));

// ---------- Garde-fou : nom de héros incohérent avec son ID ----------
// Observé sur 2 parties réelles distinctes de ZUP (#1683807, #1678913) : une
// capture dégradée avait recopié le héros du MAUVAIS camp dans le nom affiché,
// alors que l'ID (fiable) restait correct. Contrairement au diagnostic de
// santé général, CE cas-là peut survenir sur une partie par ailleurs SAINE
// (#1683807 : 29 tours, rien à redire côté log) → on corrige juste le
// libellé (dérivé de l'ID) sans exclure la partie du dashboard (warning, pas
// health.ok=false).
console.log('Garde-fou nom/id héros —');
(function () {
  const mkMetaRaw = (my, opp) => '=== Talishar game 1 — test ===\n\n'
    + "Me's turn 1 has begun.\nMe played X\nOpp took 1 damage\nOpp's turn 1 has begun.\nOpp played Y\n"
    + '\n=== META ===\nme: Me\nopponent: Opp\nmy_hero: ' + my + '\nopp_hero: ' + opp + '\n';
  const bad = Parser.parse(mkMetaRaw(
    'Oscilio, Constella Intelligence (oscilio_constella_intelligence)',
    'Oscilio, Constella Intelligence (arakni_huntsman)'
  ));
  eq(bad.matchup, 'Oscilio, Constella Intelligence vs Arakni Huntsman', 'nom/id : libellé corrigé depuis l\'ID (adversaire)');
  assert(bad.warnings.some(w => /incohérent/.test(w)), 'nom/id : avertissement émis (pas health.ok=false)');
  assert(bad.health.ok === true, 'nom/id : partie par ailleurs saine → PAS exclue du dashboard');
  // Faux positifs à éviter : diacritique isolé (Jarl Vetreiði), apostrophes
  // (Maxx 'The Hype' Nitro), et ID « numéro de carte » (ELE001, sans rapport
  // textuel avec le nom — format legacy, ne doit jamais être comparé).
  const okDiacritic = Parser.parse(mkMetaRaw('Jarl Vetreiði (jarl_vetreidi)', 'Fai Rising Rebellion (fai_rising_rebellion)'));
  assert(!okDiacritic.warnings.some(w => /incohérent/.test(w)), 'nom/id : accent isolé (Vetreiði) → pas de faux positif');
  const okApostrophe = Parser.parse(mkMetaRaw("Maxx 'The Hype' Nitro (maxx_the_hype_nitro)", 'Briar (briar)'));
  assert(!okApostrophe.warnings.some(w => /incohérent/.test(w)), 'nom/id : apostrophes → pas de faux positif');
  const okCardNumber = Parser.parse(mkMetaRaw('Briar (ELE001)', 'Briar (ELE001)'));
  assert(!okCardNumber.warnings.some(w => /incohérent/.test(w)), 'nom/id : ID numéro de carte (legacy) jamais comparé');
  // Héros renommé par Talishar (même ID) : ancienne orthographe → nom canonique,
  // sinon le dashboard (groupé par nom) affiche deux barres pour Jarl.
  const oldJarl = Parser.parse(mkMetaRaw('Fai Rising Rebellion (fai_rising_rebellion)', 'Jarl Vetreidi (jarl_vetreidi)'));
  eq(oldJarl.players.opp.hero, 'Jarl Vetreiði', 'héros renommé : « Jarl Vetreidi » → « Jarl Vetreiði »');
})();

// Héros FIGÉ d'une partie précédente (cas réel #2667028 : META « Tuffnut »,
// partie contre Puffin) : nom ET id faux ensemble → les stats de fin de partie
// (id réel) l'emportent, mais seulement si le héros du META est absent du journal.
(function () {
  const mk = (oppMeta, oppStatsId, body) => '=== Talishar game 2 — test ===\n\n' + body
    + '\n=== META ===\nme: Me\nopponent: Opp\nmy_hero: Arakni, 5L!p3d 7hRu 7h3 cR4X (arakni_5lp3d_7hru_7h3_cr4x)\nopp_hero: ' + oppMeta + '\n'
    + '\n=== END GAME STATS (Talishar, JSON) ===\n' + JSON.stringify({ myPlayerID: 2, byPlayer: { 2: { yourHero: 'arakni_5lp3d_7hru_7h3_cr4x', opponentHero: oppStatsId, winner: 2, turnResults: {} } } }) + '\n';
  const body = "Puffin Hightail's turn 1 has begun.\nPuffin Hightail played Copper Cog\nArakni's turn 1 has begun.\nArakni played Ravenous Rabble\n🎯Puffin, Hightail was chosen as the target.\n";
  const stale = Parser.parse(mk('Tuffnut, Bumbling Hulkster (tuffnut_bumbling_hulkster)', 'puffin_hightail', body));
  eq(stale.players.opp.hero, 'Puffin Hightail', 'héros figé : adversaire repris des stats Talishar');
  assert(stale.warnings.some(w => /figé/.test(w)), 'héros figé : avertissement émis');
  // Transformation (héros de départ présent dans le journal) → jamais touché.
  const levia = Parser.parse(mk('Levia, Shadowborn Abomination (levia_shadowborn_abomination)', 'blasmophet_levia_consumed',
    "Levia's turn 1 has begun.\nLevia played X\nArakni's turn 1 has begun.\nArakni played Y\nBlasmophet took 1 damage\n"));
  eq(levia.players.opp.hero, 'Levia, Shadowborn Abomination', 'héros figé : transformation (Levia) non corrigée');
  // Log capté EN COURS de partie (pas d'END GAME STATS) → repli HERO FORMS.
  const noStats = Parser.parse('=== Talishar game 3 — test ===\n\n' + body
    + '\n=== HERO FORMS (forme du héros par tour : toi | adversaire) ===\n[OUVERTURE] me: Arakni | opp: Puffin Hightail\n'
    + '\n=== META ===\nme: Me\nopponent: Opp\nmy_hero: Arakni (arakni_5lp3d_7hru_7h3_cr4x)\nopp_hero: Tuffnut, Bumbling Hulkster (tuffnut_bumbling_hulkster)\n');
  eq(noStats.players.opp.hero, 'Puffin Hightail', 'héros figé sans stats : repli sur HERO FORMS');
  // Mot courant (« the ») du héros figé présent dans le journal → ne doit pas
  // masquer le figé (cas réel #2663278 : « Viserai, the Forsaken » contre Oscilio).
  const viserai = Parser.parse(mk('Viserai, the Forsaken (viserai_the_forsaken)', 'oscilio_constella_intelligence',
    "Oscilio Constella Intelligence's turn 1 has begun.\nOscilio Constella Intelligence played Kindle\nArakni's turn 1 has begun.\nArakni played Shelter from the Storm\n"));
  eq(viserai.players.opp.hero, 'Oscilio Constella Intelligence', 'héros figé : mot courant (« the ») ignoré');
  // Stats = forme FINALE (« viserai_usurper ») → on garde le héros de départ de HERO FORMS (cas réel #2663063).
  const usurper = Parser.parse(mk('Cindra, Dracai of Retribution (cindra_dracai_of_retribution)', 'viserai_usurper',
    "Viserai The Forsaken's turn 1 has begun.\nViserai The Forsaken played Kindle\nArakni's turn 1 has begun.\nArakni played Y\n")
    .replace('=== META', '=== HERO FORMS (forme du héros par tour : toi | adversaire) ===\n[OUVERTURE] me: Arakni | opp: Viserai The Forsaken\n\n=== META'));
  eq(usurper.players.opp.hero, 'Viserai The Forsaken', 'héros figé : forme de départ (HERO FORMS) préférée à la forme finale');
})();

// Partie FANTÔME (cas réel #2663354) : le grabber ≤ 1.31.5 a envoyé, depuis le
// lobby de la partie suivante, le résumé de #2663278 sous le nouveau numéro →
// health KO (exclue du tableau de bord). Même n° → aucune alerte.
(function () {
  const mk = (num, statsId) => "=== Talishar game " + num + " — test ===\n\nArakni's turn 1 has begun.\nArakni played Y\n"
    + '\n=== META ===\nme: Me\nopponent: Opp\nmy_hero: Arakni (arakni_5lp3d_7hru_7h3_cr4x)\nopp_hero: Oscilio (oscilio_constella_intelligence)\n'
    + '\n=== END GAME STATS (Talishar, JSON) ===\n' + JSON.stringify({ myPlayerID: 1, byPlayer: { 1: { gameId: statsId, winner: 2, turnResults: {} } } }) + '\n';
  const ghost = Parser.parse(mk('2663354', '2663278'));
  assert(ghost.health.ok === false && ghost.health.issues.some(i => /autre partie/.test(i)), 'fantôme : stats d\'une autre partie → health KO');
  const real = Parser.parse(mk('2663278', '2663278'));
  assert(!real.health.issues.some(i => /autre partie/.test(i)), 'fantôme : même n° → pas d\'alerte');
})();

// ---------- Régression : capture fantôme réelle (ZUP, game #1750820) ----------
// Une même partie (Arakni, Marionette vs Valda) capturée 2 FOIS côté grabber :
// #1750692 saine, puis #1750820 22 min plus tard depuis un état Talishar
// dégradé (probablement l'écran replay/résumé) — méta polluée par du TEXTE D'UI
// (« Unknown's Turn », « PRIORITY ») scrapé comme pseudos. C'est CE signal (et
// non le format de tour) qui distingue un fantôme d'une vraie capture en repli
// DOM : les séparateurs MAJUSCULES « TURN N <joueur> » sont désormais reconnus
// (game 1977204, légitime), donc le rejet passe par le nom d'UI parasite (santé,
// test F). Extrait AUTHENTIQUE du vrai log. Doit rester exclu du dashboard.
console.log('Capture fantôme (ZUP #1750820) —');
(function () {
  const ghostBody = [
    "your opponent activated Hunter's Klaive",
    "🎯Valda, Seismic Impact was chosen as the target.",
    'your opponent pitched Under the Trap-Door',
    "Resolving activated ability of Hunter's Klaive.",
    'you passed',
    'your opponent activated Flick Knives',
    "you is about to take 1 damage from Hunter's Klaive",
    'you took 1 damage',
    'you played Sink Below',
    'Resolving play ability of Sink Below.',
    'your opponent passed (x2)',
    'TURN 1 you',
    'you activated Tectonic Plating',
    'you pitched Roiling Fissure',
    'your opponent passed (x2)',
    'TURN 1 your opponent',
    'your opponent played Cut'
  ];
  for (let k = 0; k < 15; k++) ghostBody.push('your opponent played Filler Card ' + k, 'you took 1 damage');
  const ghostRaw = '=== Talishar game 1750820 — test ===\n\n' + ghostBody.join('\n')
    + '\n\n=== META ===\nme: Unknown\'s Turn\nopponent: PRIORITY\n'
    + 'my_hero: Arakni, Marionette (arakni_marionette)\nopp_hero: Arakni, Marionette (valda_seismic_impact)\n';
  const ghost = Parser.parse(ghostRaw);
  assert(ghost.health.ok === false, 'fantôme ZUP : health.ok=false (nom d’UI parasite en méta)');
  assert(ghost.health.issues.some(i => /suspect|UI|replay/i.test(i)), 'fantôme ZUP : le message pointe le nom d’UI parasite');

  const ghostEntries = [
    { gameId: '1750692', record: mkRec({ iWon: true, myHero: 'Arakni, Marionette', oppHero: 'Valda, Seismic Impact', date: '2026-07-22T22:28:31Z' }) },
    { gameId: '1750820', record: ghost }
  ];
  const ghostAgg = Dashboard.aggregate(ghostEntries, {});
  eq(ghostAgg.global.games, 1, 'dashboard : la capture fantôme est exclue de l\'agrégation (1 partie sur 2)');
})();

// ---------- Régression : faux joueur « <Carte> was played… » (game #1906667) ----------
// Quand l'adversaire pose une carte en OUVERTURE (avant le tour 1 local), la
// ligne SYSTÈME « <Carte> was played with a cost of N. » matche actionNameRe
// (via « played ») et injectait un faux joueur « <Carte> was » dans `names`.
// Ce fantôme, ajouté AVANT le vrai héros local, était alors choisi comme myName
// → le tour local n'était plus dans `known` → health.ok=false → partie masquée
// du dashboard (cas réel Oscilio vs Valda). Le garde-fou « / was$/ » l'exclut.
console.log('Faux joueur "<Carte> was played…" (#1906667) —');
(function () {
  const raw = '=== Talishar game 1906667 — test ===\n\n'
    + 'Valda Seismic Impact played Imposing Visage\n'
    + 'Valda Seismic Impact pitched Aftershock\n'
    + 'Imposing Visage was played with a cost of 3.\n'
    + 'Resolving play ability of Imposing Visage.\n'
    + 'Valda Seismic Impact passed\n'
    + 'Oscilio Constella Intelligence\'s turn 1 has begun.\n'
    + 'Oscilio Constella Intelligence played Scour\n'
    + 'Scour was played with a cost of 3.\n'
    + 'Valda Seismic Impact took 3 damage\n'
    + 'Valda Seismic Impact\'s turn 1 has begun.\n'
    + 'Valda Seismic Impact played Crash and Bash\n'
    + 'Valda Seismic Impact conceded the game.\n'
    + 'Oscilio Constella Intelligence (Ehecalt) won! 🎉\n'
    + '\n=== META ===\nme: Oscilio Constella Intelligence\nopponent: Valda Seismic Impact\n'
    + 'my_hero: Oscilio, Constella Intelligence (oscilio_constella_intelligence)\n'
    + 'opp_hero: Valda Seismic Impact (valda_seismic_impact)\n';
  const rec = Parser.parse(raw);
  assert(rec.health.ok === true, 'faux joueur "was" : partie saine → PAS exclue du dashboard');
  eq(rec.myName, 'Oscilio Constella Intelligence', 'faux joueur "was" : myName = héros local (pas « Imposing Visage was »)');
  assert(rec.myName !== 'Imposing Visage was' && rec.oppName !== 'Imposing Visage was', 'faux joueur "was" : le fantôme n\'est jamais un joueur');
  assert(rec.result && rec.result.iWon === true, 'faux joueur "was" : victoire correctement attribuée au joueur local');
})();

// ---------- Bugs vue Table (game 1930124, Oscilio vs Hala) ----------
console.log('Bugs Table 1930124 —');

// A+B+D+G — Tour adverse où le DÉFENSEUR (moi) réagit en brûlant l'attaquant à
// l'arcane, active Volzar (arme-buff, loggée APRÈS le sort) et se soigne (Sigil) :
//  · les réactions d'arcane/soin s'affichent en ÉTAPES PROPRES (pas noyées nues
//    dans la rangée « réactions » du clash) ;
//  · Volzar est RÉORDONNÉ juste AVANT le sort qu'il renforce ;
//  · le gain de vie porte « heal ».
const t1930 = BR.buildTimeline({
  myName: 'Osc', oppName: 'Hala',
  players: { me: { hero: 'Osc', equipment: { weaponL: { name: 'Volzar Meteor Storm' } } }, opp: { hero: 'Hala', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  turns: [{ player: 'Hala', label: 'Hala — Tour 1', turnNumber: 1, hand: [], arsenal: [],
    chain: [{ turn: 'Hala#1', card: 'Command and Conquer', power: 6, defense: 0, kw: [] }],
    events: [
      { type: 'played', player: 'Hala', card: 'Command and Conquer', _idx: 0 },
      { type: 'played', player: 'Osc', card: 'Echoflash', _idx: 1 },
      { type: 'arcaneDamage', dealer: 'Osc', source: 'Echoflash', amount: 1, actual: true, _idx: 2 },
      { type: 'damageTaken', player: 'Hala', amount: 1, _idx: 3 },
      { type: 'played', player: 'Osc', card: 'Constella Contemplation', _idx: 4 },
      { type: 'activated', player: 'Osc', card: 'Volzar, Meteor Storm', _idx: 5 },        // arme-buff loggée APRÈS le sort
      { type: 'arcaneDamage', dealer: 'Osc', source: 'Constella Contemplation', amount: 2, actual: true, _idx: 6 },
      { type: 'damageTaken', player: 'Hala', amount: 2, _idx: 7 },
      { type: 'played', player: 'Osc', card: 'Sigil of Solace', _idx: 8 },
      { type: 'lifeGained', player: 'Osc', amount: 3, _idx: 9 },
      { type: 'damageTaken', player: 'Osc', amount: 6, _idx: 10 },   // « took 6 damage » du coup encaissé
      { type: 'combatResult', hit: true, amount: 6, _idx: 11 }
    ] }]
});
const st1930 = t1930.steps.map(s => s.stage);
const echoStep = st1930.find(s => s.type === 'play' && s.card && s.card.nm === 'Echoflash');
assert(echoStep && echoStep.dmg === 1 && echoStep.reaction, 'défenseur arcane : Echoflash en étape propre avec ses dégâts (1)');
const constStep = st1930.find(s => s.type === 'play' && s.card && s.card.nm === 'Constella Contemplation');
assert(constStep && constStep.dmg === 2, 'défenseur arcane : Constella Contemplation en étape propre (dégât 2)');
const sigilStep = st1930.find(s => s.type === 'play' && s.card && s.card.nm === 'Sigil of Solace');
assert(sigilStep && sigilStep.heal === 3, 'gain de vie : Sigil of Solace porte « heal » (+3)');
const clash1930 = st1930.find(s => s.type === 'clash');
assert(clash1930 && !(clash1930.reactions || []).some(r => /Echoflash|Constella|Sigil/.test(r.nm)), 'défenseur arcane : les réactions à effet ne restent PAS nues dans le clash');
const iVolzar = st1930.findIndex(s => s.type === 'play' && s.card && /Volzar/.test(s.card.nm));
const iConst = st1930.findIndex(s => s.type === 'play' && s.card && s.card.nm === 'Constella Contemplation');
assert(iVolzar >= 0 && iConst >= 0 && iVolzar < iConst, 'Volzar : affiché AVANT le sort qu\'il renforce');
// Vie : Hala −1 −2 (arcane) = 37 ; moi +3 (Sigil) −6 (C&C) = 37 en fin de tour.
const last1930 = t1930.steps.slice(-1)[0];
eq(last1930.state.life.opp, 37, 'arcane défenseur : vie adverse à jour (−3)');
eq(last1930.state.life.me, 37, 'gain de vie appliqué mid-tour (+3) puis coup encaissé (−6)');

// G — Un tour SANS aucun jeu (que des passes) le signale dans la bannière.
const passTl = BR.buildTimeline({
  myName: 'Osc', oppName: 'Hala',
  players: { me: { hero: 'Osc', equipment: {} }, opp: { hero: 'Hala', equipment: {} } },
  lifeSeries: { me: [40, 40, 40], opp: [40, 40, 40] },
  turns: [
    { player: 'Hala', label: 'Hala — Tour 1', turnNumber: 1, hand: [], arsenal: [], events: [{ type: 'played', player: 'Hala', card: 'Sink Below', _idx: 0 }] },
    { player: 'Osc', label: 'Osc — Tour 1', turnNumber: 1, hand: [], arsenal: [], events: [{ type: 'passed', player: 'Osc', _idx: 1 }] }
  ]
});
const passBanner = passTl.steps.find(s => s.stage.type === 'banner' && s.turn.indexOf('Osc') >= 0);
assert(passBanner && /passe/.test(passBanner.stage.sub), 'tour sans action : la bannière signale « passe »');

// C — Undo CONSENTI dont l'action annulée appartient à l'AUTRE joueur que le
// demandeur (Hala demande, l'activation de Volzar d'Osc est annulée) : une seule
// activation restante ET une seule ligne d'arcane menacée (pas 6+6=12).
const undoOtherRaw = [
  '=== Talishar game 80 — test ===', '',
  "Osc's turn 1 has begun.",
  'Osc played Meteoric Impact',
  'Osc activated Volzar, Meteor Storm',
  'Meteoric Impact is dealing 6 arcane damage',
  'Hala requests to undo the last action',
  'Osc allowed undoing the last action',
  'Osc activated Volzar, Meteor Storm',
  'Meteoric Impact is dealing 6 arcane damage',
  'Osc is dealing 6 arcane damage from Meteoric Impact',
  'Hala took 6 damage',
  '', '=== META ===', 'me: Osc', 'opp: Hala'
].join('\n');
const uor = Parser.parse(undoOtherRaw);
const uot1 = uor.turns.find(t => t.turnNumber === 1);
eq((uot1.events || []).filter(e => e.type === 'activated' && /Volzar/.test(e.card)).length, 1, 'undo consenti (action adverse) : une seule activation Volzar');
eq((uot1.events || []).filter(e => e.type === 'arcaneDamage' && !e.actual).length, 1, 'undo consenti (action adverse) : une seule ligne d\'arcane menacée (pas doublée)');

// F — Main RÉCONCILIÉE : un instantané périmé du grabber liste encore une carte que
// J'AI déjà jouée (réaction de défense non re-captée) → elle est retirée de la main.
const reconcileTl = BR.buildTimeline({
  myName: 'Osc', oppName: 'Hala',
  players: { me: { hero: 'Osc', equipment: {} }, opp: { hero: 'Hala', equipment: {} } },
  lifeSeries: { me: [40, 40], opp: [40, 40] },
  handTimeline: [{ pos: 1, cards: ['Shelter from the Storm', 'Sink Below'] }],   // périmé : Shelter encore listée
  turns: [{ player: 'Hala', label: 'Hala — Tour 1', turnNumber: 1, hand: ['Shelter from the Storm', 'Sink Below'], arsenal: [],
    chain: [{ turn: 'Hala#1', card: 'Zenith Blade', power: 5, defense: 0, kw: [] }],
    events: [
      { type: 'activated', player: 'Hala', card: 'Zenith Blade', _idx: 2 },
      { type: 'played', player: 'Osc', card: 'Shelter from the Storm', _idx: 5 },   // jouée APRÈS l'instantané (pos 1)
      { type: 'combatResult', hit: false, _idx: 8 }
    ] }]
});
const lastRec = reconcileTl.steps.slice(-1)[0];
assert(lastRec.state.meHandCards.indexOf('Shelter from the Storm') < 0, 'réconciliation main : la carte déjà jouée est retirée de la main affichée');
assert(lastRec.state.meHandCards.indexOf('Sink Below') >= 0, 'réconciliation main : les cartes non jouées restent en main');

// ---------- Bugs Table 1945057 (Oscilio vs Arakni qui se transforme) ----------
console.log('Bugs Table 1945057 —');
(function () {
  // A — Résolution d'instantané TOLÉRANTE À LA FORME : l'en-tête de tour porte le
  // nom figé (« Arakni Trap Door »), les libellés d'instantanés la forme du moment
  // (« Arakni Marionette #1 »). La clé exacte échoue → on retombe par côté+tour.
  const formRaw = [
    '=== Talishar game 100 — test ===', '',
    "Arakni Trap Door's turn 1 has begun.",
    'Arakni Trap Door played Kiss of Death',
    "Oscilio's turn 1 has begun.",
    'Oscilio played Burn Bare',
    '', '=== HAND SNAPSHOTS ===',
    '[Arakni Marionette #1] Comet Storm, Shelter, Sigil, Swell',   // libellé = forme du moment
    '[Oscilio #1] Alpha, Beta',
    '', '=== ARSENAL SNAPSHOTS ===',
    '[Arakni Marionette #1] Burn Bare',
    '[Oscilio #1] (vide)',
    '', '=== HERO FORMS (forme du héros par tour : toi | adversaire) ===',
    '[Arakni Marionette #1] me: Oscilio | opp: Arakni Marionette',
    '[Oscilio #1] me: Oscilio | opp: Arakni Marionette',
    '', '=== META ===', 'me: Oscilio', 'opp: Arakni Trap Door',
    'my_hero: Oscilio (oscilio)', 'opp_hero: Arakni, Marionette (arakni_marionette)'
  ].join('\n');
  const formRec = Parser.parse(formRaw);
  const arakT1 = formRec.turns.find(t => t.player === 'Arakni Trap Door' && t.turnNumber === 1);
  assert(arakT1 && Array.isArray(arakT1.hand) && arakT1.hand.length === 4,
    'instantané par forme : main de début de tour adverse résolue malgré le nom de forme différent (bug 1)');
  assert(arakT1 && Array.isArray(arakT1.arsenal) && arakT1.arsenal.indexOf('Burn Bare') >= 0,
    'instantané par forme : arsenal (Burn Bare) résolu malgré le nom de forme différent (bug 2)');

  // B — Combat INTERROMPU par un abandon (aucun « Combat resolved ») : l'échange
  // doit quand même être rendu, avec la puissance de chaîne (11) et le bloc
  // ÉQUIPEMENT (Crown of Providence) — sinon tous deux perdus (bugs 5 & 6).
  const concedeTl = BR.buildTimeline({
    myName: 'Osc', oppName: 'Arak',
    players: { me: { hero: 'Osc', equipment: { head: { name: 'Crown of Providence' } } }, opp: { hero: 'Arak', equipment: {} } },
    lifeSeries: { me: [40], opp: [40] },
    turns: [{ player: 'Arak', label: 'Arak — Tour 4', turnNumber: 4, hand: [], arsenal: [],
      chain: [{ turn: 'Arak#4', card: 'Kiss of Death', power: 11, defense: 6, kw: [] }],
      events: [
        { type: 'played', player: 'Arak', card: 'Kiss of Death', _idx: 1 },
        { type: 'blocked', player: 'Osc', cards: ['Crown of Providence'] },
        { type: 'conceded', player: 'Arak', _idx: 3 }
      ] }]
  });
  const interClash = concedeTl.steps.map(s => s.stage).find(st => st.type === 'clash' && st.verdict === 'interrupted');
  assert(interClash, 'combat interrompu : un échange « interrupted » est rendu malgré l\'abandon (bug 5)');
  assert(interClash && interClash.atk.nm === 'Kiss of Death' && interClash.atk.power === 11,
    'combat interrompu : puissance effective de chaîne (11) conservée (bug 6)');
  assert(interClash && interClash.blocks.some(b => b.nm === 'Crown of Providence'),
    'combat interrompu : le bloc ÉQUIPEMENT (Crown of Providence) est affiché en défense (bug 5)');

  // C — Transfo de DÉBUT de tour : elle porte la main de DÉBUT de tour (comme la
  // bannière), pas une main intermédiaire de la HAND TIMELINE (bug 3 : plus de
  // flicker 2→3). L'étape transfo est marquée startOfTurn.
  const transHandTl = BR.buildTimeline({
    myName: 'Osc', oppName: 'Arak',
    players: { me: { hero: 'Osc', equipment: {} }, opp: { hero: 'Arakni, Trap-Door', equipment: {} } },
    lifeSeries: { me: [40, 40], opp: [40, 40] },
    handTimeline: [{ pos: 3, cards: ['Solo'] }, { pos: 11, cards: ['A', 'B', 'C'] }],
    turns: [
      { player: 'Osc', label: 'Osc — Tour 3', turnNumber: 3, hand: [], arsenal: [],
        heroForm: { me: 'Osc', opp: 'Arakni, Trap-Door' },   // = forme courante → pas de transfo ici
        events: [{ type: 'played', player: 'Osc', card: 'Zap', _idx: 4 }] },
      { player: 'Arak', label: 'Arak — Tour 4', turnNumber: 4, hand: ['A', 'B', 'C'], arsenal: [],
        heroForm: { me: 'Osc', opp: 'Arakni, Marionette' },   // Trap-Door → Marionette au début de SON tour
        events: [{ type: 'played', player: 'Arak', card: 'Zap', _idx: 12 }] }
    ]
  });
  const startTrans = transHandTl.steps.find(s => s.stage.type === 'transform' && s.stage.startOfTurn);
  assert(startTrans && /Marionette/.test(startTrans.stage.sub), 'transfo début de tour : marquée startOfTurn (Trap-Door → Marionette)');
  eq(startTrans.state.meHandCards.length, 3, 'transfo début de tour : montre la main de début de tour (3), pas une main intermédiaire (bug 3)');

  // Audit lot 2 : forme changée chez le joueur NON actif (Viserai usurpe pendant
  // SON tour, vue au début du tour adverse) → étape en FIN de son tour précédent.
  const lateTl = BR.buildTimeline({
    myName: 'Osc', oppName: 'Vis',
    players: { me: { hero: 'Osc', equipment: {} }, opp: { hero: 'Viserai, the Forsaken', equipment: {} } },
    lifeSeries: { me: [40, 40], opp: [40, 40] },
    turns: [
      { player: 'Vis', label: 'Vis — Tour 1', turnNumber: 1, hand: [], arsenal: [], heroForm: { me: 'Osc', opp: 'Viserai, the Forsaken' },
        events: [{ type: 'played', player: 'Vis', card: 'Zap', _idx: 1 }] },
      { player: 'Osc', label: 'Osc — Tour 1', turnNumber: 1, hand: [], arsenal: [], heroForm: { me: 'Osc', opp: 'Viserai Usurper' },
        events: [{ type: 'played', player: 'Osc', card: 'Zip', _idx: 3 }] }
    ]
  });
  const lateTr = lateTl.steps.find(s => s.stage.type === 'transform');
  assert(lateTr && /Forsaken — Tour 1/.test(lateTr.turn) && !lateTr.stage.startOfTurn, 'transfo du joueur non actif : rangée dans SON tour, pas dans le tour adverse');
})();

// ---------- FIELD TIMELINE : terrain fidèle par position (jetons éphémères) ----------
console.log('Field timeline —');
(function () {
  const ftRaw = [
    '=== Talishar game 101 — test ===', '',
    'Me played Turn to Mindfire',
    'Me played Snapback',
    '', '=== FIELD TIMELINE (terrain, à chaque changement | pos = ligne de log) ===',
    '[0] me: (vide) | opp: (vide)',
    '[1] me: Ponder | opp: (vide)',
    '[2] me: (vide) | opp: (vide)',
    ''
  ].join('\n');
  const ftRec = Parser.parse(ftRaw);
  eq(ftRec.fieldTimeline.length, 3, 'FIELD TIMELINE : 3 entrées parsées');
  eq(ftRec.fieldTimeline[1].me.join(','), 'Ponder', 'FIELD TIMELINE : jeton éphémère capté (me: Ponder)');
  // Override dans buildTimeline : tokens d'une étape = dernier instantané pos ≤ _idx+1.
  const ftGame = {
    myName: 'Me', oppName: 'Opp',
    players: { me: { hero: 'Osc', equipment: {} }, opp: { hero: 'Arak', equipment: {} } },
    lifeSeries: { me: [40], opp: [40] },
    fieldTimeline: [{ pos: 0, me: [], opp: [] }, { pos: 1, me: ['Ponder'], opp: [] }, { pos: 2, me: [], opp: [] }],
    turns: [{ player: 'Me', label: 'Me — Tour 1', hand: [], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Turn to Mindfire', _idx: 0 },
      { type: 'played', player: 'Me', card: 'Snapback', _idx: 1 }
    ] }]
  };
  const ftSteps = BR.buildTimeline(ftGame).steps;
  const tmStep = ftSteps.find(s => s.stage.type === 'play' && s.stage.card.nm === 'Turn to Mindfire');
  assert(tmStep && (tmStep.state.meTokens || []).indexOf('Ponder') >= 0,
    'FIELD TIMELINE : le jeton créé (Ponder) apparaît sur l\'étape correspondante (bug 4)');
  // Sans FIELD TIMELINE (vieux logs) : repli sans erreur, pas de surcharge.
  const ftNone = BR.buildTimeline(Object.assign({}, ftGame, { fieldTimeline: [] }));
  assert(ftNone.steps.length > 0, 'FIELD TIMELINE absente : repli sans erreur');
})();

// ---------- Stats par partie (computeGameStats) ----------
console.log('Stats par partie —');
(function () {
  const wOf = (gs, side, name) => { const w = gs.weapons.find(x => x.side === side && x.name === name); return w ? w.count : null; };
  const dOf = (gs, side) => { const d = gs.dynamo.find(x => x.side === side); return d ? d.resets : null; };

  // Record forgé : je joue Oscilio ; l'ADVERSAIRE joue Dash I/O + Symbiosis Shot.
  // Note : le héros est une CHAÎNE sur le record (pas un objet), comme le vrai parseur.
  // 3 tirs adverses de Symbiosis Shot (tours adverses) + 1 tir sur mon tour (ignoré,
  // ce n'est pas mon arme) ; 2 activations de MON pouvoir (Oscilio) + 1 adverse (Dash, ignoré).
  const gsRec = {
    myName: 'Me', oppName: 'Opp',
    players: {
      me: { hero: 'Oscilio, Constella Intelligence', equipment: { weaponL: { name: 'Volzar Meteor Storm' } } },
      opp: { hero: 'Dash I/O', equipment: { weaponL: { name: 'Symbiosis Shot' } } }
    },
    turns: [
      { player: 'Me', events: [{ type: 'activated', player: 'Me', card: 'Oscilio, Constella Intelligence' }],
        chain: [{ card: 'Symbiosis Shot' }] },   // apparaît sur mon tour → PAS mon arme → ignoré
      { player: 'Opp', events: [{ type: 'activated', player: 'Opp', card: 'Dash I/O' }],
        chain: [{ card: 'Symbiosis Shot' }, { card: 'Zap' }, { card: 'Symbiosis Shot' }] },
      { player: 'Me', events: [{ type: 'activated', player: 'Me', card: 'Oscilio' }], chain: [] },
      { player: 'Opp', events: [], chain: [{ card: 'Symbiosis Shot' }] }
    ]
  };
  const gs = Parser.computeGameStats(gsRec);
  eq(wOf(gs, 'opp', 'Symbiosis Shot'), 3, 'computeGameStats: 3 tirs adverses de Symbiosis Shot');
  eq(wOf(gs, 'me', 'Volzar Meteor Storm'), null, 'computeGameStats: mon arme non swinguée → absente');
  eq(gs.heroPowerActivations, 2, 'computeGameStats: 2 activations de MON pouvoir (adverse exclue)');

  // Sans arme ni pouvoir → listes vides, pas d'erreur.
  const empty = Parser.computeGameStats({ myName: 'Me', players: { me: { hero: 'Briar', equipment: {} } }, turns: [] });
  eq(empty.weapons.length, 0, 'computeGameStats: aucune attaque d\'arme');
  eq(empty.heroPowerActivations, 0, 'computeGameStats: 0 activation sans pouvoir');
  eq(empty.dynamo.length, 0, 'computeGameStats: pas de Dynamo → liste vide');

  // heroCardMatch : forme blitz préfixe la forme adulte (Oscilio), insensible virgule.
  assert(Parser.heroCardMatch('Oscilio', 'Oscilio, Constella Intelligence'), 'heroCardMatch: préfixe blitz/adulte');
  assert(!Parser.heroCardMatch('Zap', 'Dash I/O'), 'heroCardMatch: carte ≠ héros → false');

  // Resets Valiant Dynamo (ADVERSAIRE, legs) reconstruits depuis le journal :
  // « X blocked with Valiant Dynamo » pose un marqueur ; un tour du porteur avec
  // ≥2 attaques à l'arme (Zenith Blade) en retire un. Scénario :
  //  - mon tour : opp bloque avec Dynamo (marqueur=1)
  //  - tour opp : 2 attaques Zenith Blade → reset (marqueur=0)
  //  - mon tour : opp bloque (marqueur=1)
  //  - tour opp : 1 seule attaque → PAS de reset (marqueur reste 1)
  //  - tour opp : 2 attaques mais marqueur=1 → reset (marqueur=0). Total : 2 resets.
  const dynEq = { legs: { name: 'Valiant Dynamo' }, weaponL: { name: 'Zenith Blade' } };
  const dynRec = {
    myName: 'Me', oppName: 'Opp',
    players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Hala', equipment: dynEq } },
    turns: [
      { player: 'Me', events: [{ type: 'blocked', player: 'Opp', cards: ['Valiant Dynamo'] }], chain: [] },
      { player: 'Opp', events: [], chain: [{ card: 'Zenith Blade' }, { card: 'Zenith Blade' }] },
      { player: 'Me', events: [{ type: 'blocked', player: 'Opp', cards: ['Valiant Dynamo', 'Provoke'] }], chain: [] },
      { player: 'Opp', events: [], chain: [{ card: 'Zenith Blade' }] },
      { player: 'Opp', events: [], chain: [{ card: 'Zenith Blade' }, { card: 'Zenith Blade' }] }
    ]
  };
  eq(dOf(Parser.computeGameStats(dynRec), 'opp'), 2, 'computeGameStats: 2 resets Dynamo adverse (règle blocage+attaques)');
  // Dynamo équipé mais jamais bloqué → 0 marqueur → 0 reset (vrai 0, tuile affichée).
  const dynNoBlock = { myName: 'Me', oppName: 'Opp',
    players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Hala', equipment: dynEq } },
    turns: [{ player: 'Opp', chain: [{ card: 'Zenith Blade' }, { card: 'Zenith Blade' }], events: [] }] };
  const gsNoBlock = Parser.computeGameStats(dynNoBlock);
  eq(gsNoBlock.dynamo.length, 1, 'computeGameStats: Dynamo équipé → tuile présente');
  eq(dOf(gsNoBlock, 'opp'), 0, 'computeGameStats: Dynamo jamais bloqué → 0 reset');
  // 2 attaques mais aucun marqueur → pas de reset (on ne retire pas un compteur absent).
  eq(dOf(gsNoBlock, 'opp'), 0, 'computeGameStats: pas de reset sans marqueur');
  // Pas de Valiant Dynamo → liste dynamo vide.
  eq(Parser.computeGameStats(gsRec).dynamo.length, 0, 'computeGameStats: pas de Dynamo → dynamo vide');

  // ── Cartes envoyées dans la SOUL (charge) : stat PAR PARTIE, par camp ──────
  const soulOf = (gs2, side) => { const x = gs2.soul.find(y => y.side === side); return x ? x.charges : null; };
  // a) Sans stats officielles : compté depuis le journal, attribué au joueur ACTIF.
  const chargeRec = {
    myName: 'Me', oppName: 'Opp',
    players: { me: { hero: 'Ser Boltyn, Breaker of Dawn', equipment: {} }, opp: { hero: 'Bravo', equipment: {} } },
    turns: [
      { player: 'Me', events: [{ type: 'charged', card: 'Sonata Prelude' }, { type: 'played', player: 'Me', card: 'Bolt of Courage' }], chain: [] },
      { player: 'Opp', events: [{ type: 'played', player: 'Opp', card: 'Crippling Crush' }], chain: [] },
      { player: 'Me', events: [{ type: 'charged', card: 'Cindering Foothills' }], chain: [] }
    ]
  };
  eq(soulOf(Parser.computeGameStats(chargeRec), 'me'), 2, 'soul/partie : 2 charges comptées depuis le journal');
  eq(soulOf(Parser.computeGameStats(chargeRec), 'opp'), null, 'soul/partie : camp sans charge → pas de tuile');
  // b) Stats officielles plus complètes que le journal (tronqué en tête) → on garde le max.
  const chargeRecES = Object.assign({}, chargeRec, { endStats: { me: { cards: [
    { name: 'Sonata Prelude', played: 1, charged: 3 }, { name: 'Cindering Foothills', played: 0, charged: 2 }
  ] }, opp: { cards: [{ name: 'Crippling Crush', played: 1, charged: 0 }] } } });
  eq(soulOf(Parser.computeGameStats(chargeRecES), 'me'), 5, 'soul/partie : compteur officiel (5) l\'emporte sur le journal (2)');
  eq(soulOf(Parser.computeGameStats(chargeRecES), 'opp'), null, 'soul/partie : adversaire à 0 charge → pas de tuile');
  // c) Journal plus complet que les stats officielles (charge hors decklist) → max aussi.
  const chargeRecLog = Object.assign({}, chargeRec, { endStats: { me: { cards: [{ name: 'Sonata Prelude', charged: 1 }] }, opp: null } });
  eq(soulOf(Parser.computeGameStats(chargeRecLog), 'me'), 2, 'soul/partie : journal (2) l\'emporte quand les stats officielles sous-comptent');
  // d) Héros sans soul → aucune tuile (pas de 0 affiché).
  eq(Parser.computeGameStats(gsRec).soul.length, 0, 'soul/partie : héros sans soul → liste vide');
})();

// ---------- Compaction du bloc RAW CHATLOG (logs gonflés par le grabber ≤ 1.28) ----------
// Reproduit le bug : fenêtres chatLog recousues en comparant du HTML que Talishar
// régénère (URL d'image du héros qui change à la transformation) → l'ancien
// grabber ré-empilait toute la fenêtre à chaque tick (jusqu'à 68 copies mesurées
// sur une vraie partie de 15 Mo). compactRawChatLog doit rendre le journal
// d'origine, sans rien changer au record parsé.
console.log('Compaction chatLog brut —');
(function () {
  const heroImg = form => sd(form, 'Arakni');
  // Journal « vrai » : 40 entrées, dont des lignes qui citent le héros.
  const trueLog = form => {
    const out = ['[[TURN_START:1:1]]'];
    for (let i = 0; i < 39; i++) {
      out.push(i % 5 === 0 ? ('Player 1 activated ' + heroImg(form))
        : i % 3 === 0 ? 'Player 1 passed'
        : ('Player 1 played ' + sd('card_' + i + '_red', 'Card ' + i)));
    }
    return out;
  };
  // Fenêtres glissantes bornées (tampon Talishar), avec transformation du héros à
  // mi-partie → toutes les entrées suivantes sont RE-RENDUES avec la nouvelle URL.
  const windows = [];
  for (let end = 20; end <= 40; end += 5) {
    const form = end <= 25 ? 'arakni' : 'arakni_orb_weaver';
    windows.push(trueLog(form).slice(Math.max(0, end - 20), end));
  }
  // Ancien comportement fautif : concaténation de chaque fenêtre.
  let bloated = [];
  windows.forEach(w => { bloated = bloated.concat(w); });
  assert(bloated.length > 40 * 2, 'compaction : le journal gonflé est bien un empilement (' + bloated.length + ' entrées pour 40)');

  const compact = Parser.compactChatLogArray(bloated);
  const strip = x => String(x).replace(/<[^>]+>/g, '');
  eq(compact.map(strip).join('|'), trueLog('arakni').map(strip).join('|'),
    'compaction : les recopies sont retirées, le journal d’origine est restitué');

  // Variante grabber ≤ 1.31.1 : tampon Talishar PLEIN → chaque fenêtre recopiée
  // commence par une entrée VIDE « » (parties 2562557, 2554674). La compaction
  // doit aussi les restituer (entrées vides retirées, recopies sautées).
  let bloatedEmpty = trueLog('arakni').slice(0, 20);
  for (let end = 25; end <= 40; end += 5) bloatedEmpty = bloatedEmpty.concat([''], trueLog('arakni').slice(end - 20, end));
  const compactEmpty = Parser.compactChatLogArray(bloatedEmpty);
  eq(compactEmpty.map(strip).join('|'), trueLog('arakni').map(strip).join('|'),
    'compaction : fenêtres à entrée vide en tête → journal d’origine restitué');

  // Sur le .txt complet : le record re-parsé doit être IDENTIQUE (c’est la
  // garantie exigée avant de remplacer quoi que ce soit).
  const body = "Arakni's turn 1 has begun.\n" + trueLog('arakni').slice(1).map(strip)
    .map(l => l.replace(/^Player 1 /, 'Arakni ')).join('\n') + '\n';
  const txt = '=== Talishar game 77 — test ===\n\n' + body
    + '\n=== RAW CHATLOG (state.game.chatLog, verbatim) ===\n' + JSON.stringify(bloated) + '\n';
  const slimTxt = Parser.compactRawChatLog(txt);
  assert(slimTxt.length < txt.length / 2, 'compaction : le .txt maigrit fortement');
  // Le bloc RAW CHATLOG ne sert QU'AUX COULEURS (le déroulé vient du journal
  // texte, que la compaction ne touche pas) : la structure doit être identique,
  // et aucune couleur ne doit être perdue → c'est le feu vert canReplaceRaw.
  const recBefore = Parser.parse(txt), recAfter = Parser.parse(slimTxt);
  assert(Parser.canReplaceRaw(recBefore, recAfter), 'compaction : feu vert (structure identique, aucune couleur perdue)');
  const evOf = (r, idx) => r.turns[1].events[idx];
  eq(evOf(recAfter, 0).text, evOf(recBefore, 0).text, 'compaction : le déroulé est inchangé');
  // Bonus : les recopies décalaient les files de couleurs → la forme du héros
  // d'après-transformation était perdue. Compactée, elle est correcte.
  eq(evOf(recAfter, 25).cardId, 'arakni_orb_weaver', 'compaction : couleurs/formes réalignées (l’empilement les décalait)');
  eq(evOf(recBefore, 25).cardId, 'arakni', 'compaction : (avant) le journal gonflé collait la forme d’origine');
  // Un log compacté à la MAIN qui perdrait des couleurs doit être REFUSÉ.
  const loseColors = JSON.parse(JSON.stringify(recAfter));
  loseColors.turns[1].events.forEach(e => { delete e.cardId; });
  assert(!Parser.canReplaceRaw(recAfter, loseColors), 'canReplaceRaw : refuse une version qui perd des couleurs');
  const loseTurn = JSON.parse(JSON.stringify(recAfter));
  loseTurn.turns[1].events.splice(3, 1);
  assert(!Parser.canReplaceRaw(recAfter, loseTurn), 'canReplaceRaw : refuse une version qui perd un événement');
  // Rien à compacter → texte inchangé (aucune écriture inutile).
  eq(Parser.compactRawChatLog(slimTxt), slimTxt, 'compaction : log déjà propre → inchangé');
  eq(Parser.compactRawChatLog('pas de bloc'), 'pas de bloc', 'compaction : sans bloc RAW CHATLOG → inchangé');
})();

// ---------- Performance des cartes : valeur affichée = valeur triée ----------
// Bug : en mode « % », cliquer sur la colonne « Jouée » triait sur le NOMBRE
// brut de fois jouée, pas sur le pourcentage affiché. En cherchant les cartes
// qu'on joue le moins (candidates au remplacement), on obtenait donc juste les
// cartes les moins piochées. cardCellValue() rend la valeur du mode courant :
// c'est elle qui sert au rendu ET au tri.
(function () {
  const col = { key: 'played' }, games = { key: 'games', label: 'Parties', count: true };
  // A : piochée souvent mais presque toujours pitchée (2 jouée / 20 usages = 10 %).
  const A = { name: 'A', games: 10, played: 2, blocked: 0, pitched: 18, timesHit: 1 };
  // B : rarement vue mais toujours jouée (1 jouée / 1 usage = 100 %).
  const B = { name: 'B', games: 1, played: 1, blocked: 0, pitched: 0, timesHit: 1 };
  eq(Dashboard.cardCellValue(col, A, 'total', 10), 2, 'cardCellValue : mode total = nombre brut');
  eq(Dashboard.cardCellValue(col, A, 'pergame', 10), 0.2, 'cardCellValue : mode par partie = brut / parties');
  eq(Dashboard.cardCellValue(col, A, 'pct', 10), 10, 'cardCellValue : mode % = jouée / (jouée+défense+pitch)');
  eq(Dashboard.cardCellValue(col, B, 'pct', 10), 100, 'cardCellValue : carte toujours jouée = 100 %');
  // Le nombre brut classe A devant B ; le pourcentage les inverse.
  assert(A.played > B.played, 'pré-requis : A est jouée plus de fois que B en absolu');
  assert(Dashboard.cardCellValue(col, A, 'pct', 10) < Dashboard.cardCellValue(col, B, 'pct', 10),
    'tri % : la carte qu’on pitche tout le temps passe SOUS celle qu’on joue toujours');
  // Colonnes « count » (Parties) : jamais converties, quel que soit le mode.
  eq(Dashboard.cardCellValue(games, A, 'pct', 10), 10, 'cardCellValue : colonne Parties reste un compte en mode %');
  // Coups = touché / jouée ; cyclée = cyclée / (cyclée + jouée).
  eq(Dashboard.cardCellValue({ key: 'timesHit' }, A, 'pct', 10), 50, 'cardCellValue : Coups = touché / jouée');
  eq(Dashboard.cardCellValue({ key: 'cycled' }, { cycled: 3, played: 1 }, 'pct', 10), 75, 'cardCellValue : Cyclée = cyclée / (cyclée + jouée)');
  // Dénominateur nul → null (cellule « · »), jamais 0 % qui serait un mensonge.
  eq(Dashboard.cardCellValue({ key: 'timesHit' }, { played: 0, timesHit: 0 }, 'pct', 10), null,
    'cardCellValue : pas de dénominateur → null (pas de faux 0 %)');
})();

// ---------- Grabber : pseudos depuis le chatLog brut (couleur du locuteur) ----------
console.log('Grabber pseudos —');
(function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'talishar-log-grabber.user.js'), 'utf8');
  const start = src.indexOf('function pseudosFromRawChat');
  let depth = 0, end = src.indexOf('{', start);
  for (; end < src.length; end++) { const c = src[end]; if (c === '{') depth++; else if (c === '}' && --depth === 0) { end++; break; } }
  const pseudos = eval('(' + src.slice(start, end) + ')');
  // Game 2607518 : jet de dé hors du log → le repli DOM avait mis « me » = Zup
  // (l'adversaire). Bleu = joueur local, rouge = adversaire.
  const raw = [
    "Player 2 played Mangle",
    "<span style='font-weight:bold; color:#128ee5;'>Ehecalt: </span>pk ?",
    "<span style='font-weight:bold; color:#cb0202;'>Zup: </span>yep",
    "<span style='font-weight:bold; color:<PLAYER3COLOR>;'>Spectateur: </span>gg",
    "<span style='color:#cb0202;'>Player 2 (Zup) won! 🎉</span>",
  ];
  const p = pseudos(raw);
  eq(p.me, 'Ehecalt', 'pseudos chatLog : bleu = moi');
  eq(p.opp, 'Zup', 'pseudos chatLog : rouge = adversaire (chat)');
  // Sans chat : la ligne de victoire suffit (couleur du gagnant).
  eq(pseudos([raw[4]]).opp, 'Zup', 'pseudos chatLog : ligne « won! » rouge = adversaire');
  eq(pseudos(["<span style='color:#128ee5;'>Player 1 (Ehecalt) won! 🎉</span>"]).me, 'Ehecalt', 'pseudos chatLog : ligne « won! » bleue = moi');
  // Badges (img/lien) devant le pseudo : retirés.
  eq(pseudos(["<span style='font-weight:bold; color:#cb0202;'><a href='x'><img src='y'/></a>Zup: </span>hi"]).opp, 'Zup', 'pseudos chatLog : badges retirés');
  eq(pseudos(null).me, null, 'pseudos chatLog : pas de chatLog → rien');

  // Fusion avec Redux/DOM (mergePseudos) — dépend d'isPlaceholderName.
  const grab = name => { const st = src.indexOf('function ' + name); let d = 0, e = src.indexOf('{', st);
    for (; e < src.length; e++) { const c = src[e]; if (c === '{') d++; else if (c === '}' && --d === 0) { e++; break; } }
    return src.slice(st, e); };
  const merge = eval('(function(){ ' + grab('isPlaceholderName') + '\n' + grab('mergePseudos') + '\n return mergePseudos; })()');
  // Game 2654423 : DOM avait « me » = winry (l'adversaire), opp vide ; l'adversaire
  // n'a ni parlé ni gagné → le chatLog ne donne que « me » = Ehecalt.
  let r = merge({ me: 'winry', opp: null }, { me: 'Ehecalt', opp: null });
  eq(r.me, 'Ehecalt', 'mergePseudos : chatLog fait autorité sur « me »');
  eq(r.opp, 'winry', 'mergePseudos : l’ancien « me » (DOM) devient l’adversaire');
  r = merge({ me: 'Zup', opp: 'Player 2' }, { me: 'Ehecalt', opp: null });
  eq(r.opp, 'Zup', 'mergePseudos : « Player 2 » (libellé) est remplacé par l’ancien « me »');
  r = merge({ me: 'winry', opp: 'Ehecalt' }, { me: 'Ehecalt', opp: null });
  eq(r.me + '/' + r.opp, 'Ehecalt/winry', 'mergePseudos : perspective inversée → échange');
  r = merge({ me: 'Player 1', opp: null }, { me: 'Ehecalt', opp: null });
  eq(r.opp, null, 'mergePseudos : un libellé générique n’est jamais promu adversaire');
  r = merge({ me: 'Ehecalt', opp: 'winry' }, { me: 'Ehecalt', opp: 'winry' });
  eq(r.me + '/' + r.opp, 'Ehecalt/winry', 'mergePseudos : déjà cohérent → inchangé');
  r = merge({ me: null, opp: 'Ehecalt' }, { me: null, opp: 'winry' });
  eq(r.me + '/' + r.opp, 'Ehecalt/winry', 'mergePseudos : symétrique côté adversaire');
})();

// ---------- Partie FANTÔME du LOBBY (cas réel #3037097) ----------
// Le grabber 1.31.5 a envoyé, depuis le LOBBY de #3037097 (journal = jet de dé
// seul), les stats de la partie PRÉCÉDENTE #3036827 restées dans le cache RTK.
// Particularité par rapport à #2663354 : les stats en cache sont celles d'une
// partie où TU étais l'autre joueur (myPlayerID 2, stats du joueur 1) → ton camp
// est absent du payload et seul `opp` porte le n° — le garde-fou v10, qui ne
// regardait que `me`, ne voyait rien. Deux alertes attendues : n° étranger ET
// journal vide alors que des stats existent.
console.log('Partie fantôme du lobby —');
(function () {
  const lobby = "=== Talishar game 3037097 — 02/11/2026 20:44:28 ===\n\n"
    + "\u{1F3B2} NotADoctorYet rolled 6 and You rolled 4. NotADoctorYet chooses who goes first.\n"
    + "\n=== META ===\nme: (non capté)\nopponent: NotADoctorYet\n"
    + "my_hero: Arakni, 5L!p3d 7hRu 7h3 cR4X (arakni_5lp3d_7hru_7h3_cr4x)\nopp_hero: Arakni, 5L!p3d 7hRu 7h3 cR4X (jarl_vetreidi)\n"
    + "\n=== END GAME STATS (Talishar, JSON) ===\n"
    + JSON.stringify({ myPlayerID: 2, byPlayer: { 1: { gameId: '3036827', winner: 1, result: 1, turns: 15, turnResults: {} } } }) + "\n";
  const rec = Parser.parse(lobby);
  assert(rec.health.ok === false, 'lobby fantôme : health KO');
  assert(rec.health.issues.some(i => /3036827/.test(i) && /autre partie/.test(i)),
    'lobby fantôme : n° étranger repéré même quand seul le camp ADVERSE porte les stats');
  assert(rec.health.issues.some(i => /lobby/.test(i)),
    'lobby fantôme : stats de fin sans aucun tour → capture du lobby');
  // Contre-épreuve : même partie VRAIMENT jouée (tours + stats du bon n°) → rien.
  const real = lobby.replace('3036827', '3037097')
    .replace('\u{1F3B2} NotADoctorYet', "Arakni's turn 1 has begun.\nArakni played Creep\n\u{1F3B2} NotADoctorYet");
  const recOk = Parser.parse(real);
  assert(!recOk.health.issues.some(i => /autre partie|lobby/.test(i)), 'partie jouée : aucune alerte fantôme');
})();

// ---------- Grabber : envoi bloqué depuis le lobby (v1.31.7) ----------
// Filet indépendant du n° de partie (absent de certains payloads) : des stats de
// fin alors que le journal n'a AUCUN tour ni action = cache d'une autre partie.
console.log('Grabber — garde-fou lobby —');
(function () {
  const src = fs.readFileSync(path.join(__dirname, '..', 'talishar-log-grabber.user.js'), 'utf8');
  const grab = name => { const st = src.indexOf('function ' + name); let d = 0, e = src.indexOf('{', st);
    for (; e < src.length; e++) { const c = src[e]; if (c === '{') d++; else if (c === '}' && --d === 0) { e++; break; } }
    return src.slice(st, e); };
  const quality = eval('(function(){ var captured = [], endStats = null, meta = {};\n'
    + grab('isUiGarbageName') + '\n' + grab('recognizedTurnCount') + '\n' + grab('captureQuality') + '\n'
    + 'return function (cap, es, m) { captured = cap; endStats = es || null; meta = m || {}; return captureQuality(); };'
    + ' })()');
  const diceOnly = ['\u{1F3B2} NotADoctorYet rolled 6 and You rolled 4. NotADoctorYet chooses who goes first.'];
  const stats = { myPlayerID: 2, byPlayer: { 1: { gameId: '3036827' } } };
  assert(quality(diceOnly, stats).some(i => /journal est vide/.test(i)),
    'lobby + stats en cache → envoi bloqué');
  eq(quality(diceOnly, null).length, 0, 'lobby sans stats (partie à venir) → pas de blocage');
  const played = diceOnly.concat(["Arakni's turn 1 has begun.", 'Arakni played Creep', 'NotADoctorYet blocked with Codex of Frailty']);
  eq(quality(played, stats).length, 0, 'partie jouée + stats → envoi autorisé');
})();

// ---------- Nulle (Talishar 02/11/2026 : « Offer Draw » / « Claim Draw ») ----------
console.log('Nulle —');
(function () {
  // PlayerWon(0) → winner = 0 pour les DEUX joueurs (SerializeGameResult) et
  // ligne serveur « The game is a draw! … ». Avant : 0 ≠ n° de joueur → « défaite ».
  const drawLog = "=== Talishar game 3040000 — test ===\n\n" +
    "Ehecalt's turn 1 has begun.\nEhecalt played Fry\nnissy's turn 1 has begun.\nnissy played Y\n" +
    "🤝 Ehecalt offered a draw.\n🤝 nissy accepted the draw.\nThe game is a draw! no match stats reported\n" +
    "\n=== META ===\nme: Ehecalt\n" +
    "\n=== END GAME STATS (Talishar, JSON) ===\n" +
    '{"myPlayerID":1,"byPlayer":{"1":{"winner":0,"result":0,"turns":2},"2":{"winner":0,"result":0,"turns":2}}}\n';
  const dRec = Parser.parse(drawLog);
  assert(dRec.result && dRec.result.draw === true, 'nulle : result.draw via stats officielles (winner = 0)');
  eq(dRec.result && dRec.result.iWon, null, 'nulle : ni victoire ni défaite (iWon null)');
  eq(dRec.endStats.me.won, null, 'nulle : endStats.me.won null (plus « défaite »)');
  eq(dRec.endStats.me.draw, true, 'nulle : endStats.me.draw');
  // Sans stats officielles : la ligne serveur suffit.
  const dNoEs = Parser.parse(drawLog.split('\n=== END GAME STATS')[0]);
  assert(dNoEs.result && dNoEs.result.draw === true && dNoEs.result.iWon === null, 'nulle sans stats : ligne « The game is a draw! »');
  // Non-régression : une vraie victoire (winner = n° de joueur) reste une victoire.
  const win = Parser.parse(drawLog.replace(/"winner":0,"result":0/g, '"winner":1,"result":1').replace(/^.*draw.*\n/gm, ''));
  assert(win.result && win.result.iWon === true && !win.result.draw, 'non-régression : winner = 1 → victoire, pas nulle');
  // Dashboard : exclue du winrate, comptée ni en V ni en D.
  const dEntries = [
    { gameId: 'w', record: mkRec({ iWon: true, oppHero: 'Dorinthea', first: true, date: '2026-11-01T10:00:00Z' }) },
    { gameId: 'l', record: mkRec({ iWon: false, oppHero: 'Dorinthea', first: false, date: '2026-11-02T10:00:00Z' }) },
    { gameId: 'd', record: dRec }
  ];
  eq(Dashboard.outcome(dRec), null, 'nulle : outcome() null (ni V ni D)');
  const dAgg = Dashboard.aggregate(dEntries, {});
  eq(dAgg.global.winrate, 50, 'nulle : exclue du winrate (1V 1D 1N → 50 %)');
  eq(dAgg.global.decided, 2, 'nulle : non comptée parmi les parties décidées');
})();

// ---------- Abandon : préfixe emoji « 🏳️ » devant le nom (partie 3355844) ----------
console.log('Abandon (préfixe emoji) —');
(function () {
  // Serveur : « 🏳️ Player 1 conceded the game. » → grabber : « 🏳️ <héros> … ».
  // Avant : player = « 🏳️ Dr Mortimer… » ≠ myName → la Table donnait la victoire
  // à celui qui abandonne. Idem « 💚 Player N gained X life » (GainHealth).
  eq(Parser.classifyLine('🏳️ Dr Mortimer Blight Of The Pits conceded the game.').player,
    'Dr Mortimer Blight Of The Pits', 'conceded : préfixe 🏳️ retiré du nom');
  const lg = Parser.classifyLine('💚 Dr Mortimer Blight Of The Pits gained 3 life');
  eq(lg.type + ':' + lg.player, 'lifeGained:Dr Mortimer Blight Of The Pits', 'lifeGained : préfixe 💚 retiré du nom');
  const log = "=== Talishar game 3355844 — test ===\n\n" +
    "Dr Mortimer Blight Of The Pits's turn 1 has begun.\nDr Mortimer Blight Of The Pits played Sink Below\n" +
    "Dorinthea Ironsong's turn 1 has begun.\nDorinthea Ironsong played Run Through\n" +
    "🏳️ Dr Mortimer Blight Of The Pits conceded the game.\nDorinthea Ironsong (Aintnoboon) won! 🎉\n" +
    "\n=== META ===\nme: Dr Mortimer Blight Of The Pits\n";
  const rec = Parser.parse(log);
  eq(rec.result && rec.result.iWon, false, 'abandon : défaite pour celui qui abandonne');
  const ev = [].concat.apply([], rec.turns.map(t => t.events)).find(e => e.type === 'conceded');
  eq(ev && ev.player, rec.myName, 'abandon : camp de l\'abandon = moi');
  const big = BR.buildTimeline(rec).steps.slice(-1)[0].stage.big;
  assert(/Dorinthea/.test(big) && !/Mortimer/.test(big), 'Table : bannière de fin = vainqueur Dorinthea (obtenu ' + big + ')');
  // Vieux record (préfixe encore présent) : GAME.result fait autorité dans la Table.
  ev.player = '🏳️ ' + ev.player;
  const big2 = BR.buildTimeline(rec).steps.slice(-1)[0].stage.big;
  assert(/Dorinthea/.test(big2), 'Table : GAME.result prioritaire sur le nom de la ligne (obtenu ' + big2 + ')');
})();

// ---------- Grabber de replays (cœur pur : zip Talishar → paquet JSON gzip) ----------
async function replayGrabberTests() {
  console.log('Replay grabber —');
  const RG = require('../talishar-replay-grabber.user.js');
  const zip = fs.readFileSync(path.join(__dirname, 'fixture-replay.zip'));
  const entries = await RG.readZip(zip);
  eq(entries.length, 8, 'zip : 8 fichiers lus (stockés + deflate)');
  const b = await RG.buildBundle(entries, { endedAt: 1796000100, playerID: 2 });
  eq(b.format, 'talishar-replay-bundle', 'paquet : format');
  eq(b.meta && b.meta.p2HeroName, 'Héros Deux', 'paquet : méta lue (UTF-8)');
  eq(b.playerID, 2, 'paquet : infos ajoutées (playerID)');
  const names = Object.keys(b.files);
  assert(!names.some(n => n.endsWith('.gz')), 'paquet : états .gz décompressés et renommés');
  eq(names.slice(-4).join(','), 'turn_1-1_Gamestate.txt,turn_2-1_Gamestate.txt,replayState_2.txt,replayState_10.txt',
     'paquet : états de tour puis états pas à pas dans l’ordre numérique');
  eq(b.files['replayState_10.txt'].split('\r\n')[0], '14 20', 'paquet : contenu d’un état décompressé');
  assert(b.files['replayLog.txt'].includes('gagné ✓'), 'paquet : journal UTF-8 intact');
  const gz = await RG.packBundle(b);
  const back = JSON.parse(new TextDecoder().decode(await RG.gunzip(gz)));
  eq(back.files['turn_2-1_Gamestate.txt'], b.files['turn_2-1_Gamestate.txt'], 'paquet : aller-retour gzip identique');
  eq(RG.bundleFileName(b.meta, 0).replace(/\d{8}-\d{4}/, 'D'), 'talishar-replay-D-hero-un-vs-hero-deux-cc.json.gz', 'nom de fichier local');
  let err = null;
  try { await RG.readZip(new Uint8Array(100)); } catch (e) { err = e; }
  assert(err && /zip illisible/.test(err.message), 'zip invalide : erreur explicite');
}

// ---------- Replays officiels : décodage des gamestates (js/replaybundle.js) ----------
console.log('Replay bundle —');
const RB = require('../js/replaybundle.js');
// Gamestate SYNTHÉTIQUE au format Talishar (grille de ParseGamestate.php).
function fakeState(o) {
  const L = new Array(90).fill('');
  L[0] = o.life || '20 20';
  L[1] = (o.p1Hand || []).join(' '); L[2] = (o.p1Deck || []).join(' ');
  L[3] = (o.p1Char || []).map(c => [c.id, c.status, 0, 0, 0, 1, 0, 0, 0, 2, '-', 'u1', 'UP', 0, 0, c.slot || '-'].join(' ')).join(' ');
  L[5] = (o.p1Ars || []).map(a => [a.id, a.up ? 'UP' : 'DOWN', 1, 0, 0, 'u9', 0].join(' ')).join(' ');
  L[8] = (o.p1Grave || []).map(id => [id, 'u2', '-'].join(' ')).join(' ');
  L[19] = (o.p2Hand || []).join(' ');
  L[23] = (o.p2Ars || []).map(a => [a.id, a.up ? 'UP' : 'DOWN', 1, 0, 0, 'u8', 0].join(' ')).join(' ');
  L[38] = '0'; L[39] = '1'; L[40] = String(o.main || 1); L[41] = String(o.turn || 1);
  L[54] = String(o.main || 1); L[56] = '0'; L[61] = '1';
  return L.join('\r\n');
}
const rbLog = 'Player 2 played <span onmouseover="ShowDetail(event,\'./x/hunters_klaive.webp\')">Hunter\'s Klaive</span>'
  + '<br><span onmouseover="ShowDetail(event,\'./x/snatch_red.webp\')">Snatch</span>';
const rbNames = RB.cardNameMap(rbLog);
eq(rbNames.snatch_red, 'Snatch', 'replay : nom de carte lu dans le journal HTML');
eq(rbNames.hunters_klaive, 'Hunter\'s Klaive', 'replay : apostrophe du nom conservée');
const rbSt = RB.parseState(fakeState({
  life: '18 15', p1Hand: ['snatch_red', 'sink_below_blue'], p1Deck: ['a_red', 'b_red', 'c_blue'],
  p1Char: [{ id: 'hunters_klaive', status: 2, slot: 'Weapon' }, { id: 'nullrune_hood', status: 0, slot: 'Head' }],
  p1Ars: [{ id: 'art_of_war_yellow', up: false }], p1Grave: ['x_blue'], p2Hand: ['y_red'], turn: 7, main: 2
}), rbNames);
eq(rbSt.life[1], 18, 'replay : PV J1'); eq(rbSt.life[2], 15, 'replay : PV J2');
eq(rbSt.players[1].hand.map(c => c.name).join(','), 'Snatch,Sink Below', 'replay : main J1 (nom du journal, sinon deviné)');
eq(rbSt.players[1].hand[1].guessed, true, 'replay : nom deviné marqué comme tel');
eq(rbSt.players[1].hand[1].pitch, 3, 'replay : couleur depuis l\'identifiant');
eq(rbSt.players[1].hand[0].img, 'https://images.talishar.net/public/cardimages/english/snatch_red.webp', 'replay : image exacte par identifiant');
eq(rbSt.players[1].deckCount, 3, 'replay : taille du deck');
eq(rbSt.players[1].character.length, 2, 'replay : personnage à 16 pièces');
eq(rbSt.players[1].character[1].destroyed, true, 'replay : équipement détruit (statut 0)');
eq(rbSt.players[1].character[0].slot, 'Weapon', 'replay : emplacement (pièce 15)');
eq(rbSt.players[1].arsenal[0].faceUp, false, 'replay : arsenal face cachée (7 pièces)');
eq(rbSt.players[1].discard[0].id, 'x_blue', 'replay : cimetière (3 pièces)');
eq(rbSt.players[2].hand[0].id, 'y_red', 'replay : main J2 (ligne 19)');
eq(rbSt.turn, 7, 'replay : tour global'); eq(rbSt.mainPlayer, 2, 'replay : joueur actif');
eq(RB.parseState('20 20\r\nx'), null, 'replay : état tronqué → null (pas de faux état)');

const rbBundle = {
  format: 'talishar-replay-bundle', version: 1, playerID: 2,
  meta: { p1HeroName: 'Bravo', p2HeroName: 'Arakni' },
  files: {
    'replayLog.txt': rbLog,
    'turn_1-1_Gamestate.txt': fakeState({ turn: 1, main: 1, p1Hand: ['snatch_red', 'sink_below_blue'], p1Ars: [{ id: 'art_of_war_yellow' }], p2Hand: ['y_red'] }),
    // Numéro de MANCHE : les deux joueurs ont un tour 1 (vrai format Talishar).
    'turn_2-1_Gamestate.txt': fakeState({ turn: 1, main: 2, p1Hand: ['a_red'], p2Hand: ['y_red', 'z_blue'] }),
    'replayState_1.txt': fakeState({ turn: 1, main: 1 }), 'replayState_10.txt': fakeState({ turn: 2, main: 2, life: '12 20' }), 'replayState_2.txt': fakeState({ turn: 1, main: 1 })
  }
};
const rbDec = RB.decode(rbBundle);
eq(rbDec.stepCount, 3, 'replay : nombre d\'états pas à pas');
eq(rbDec.final().life[1], 12, 'replay : état final = étape la plus haute (tri numérique)');
const rbAtt = RB.forRecord(rbBundle);
eq(rbAtt.byTurn['opp#1'].mainSide, 'opp', 'replay : tour de J1 = adversaire quand je suis J2');
eq(rbAtt.byTurn['opp#1'].opp.hand.map(c => c.name).join(','), 'Snatch,Sink Below', 'replay : main adverse au début du tour');
eq(rbAtt.byTurn['me#1'].me.hand.length, 2, 'replay : même n° de manche, autre joueur → pas de collision');
eq(rbDec.turnState(1, 2).players[1].hand[0].id, 'a_red', 'replay : état de tour choisi par joueur ET manche');
eq(rbAtt.heroes.opp, 'Bravo', 'replay : héros adverse');
eq(RB.forRecord(Object.assign({}, rbBundle, { playerID: null, meta: {} })), null, 'replay : place inconnue → rien (pas de camp inventé)');
// Résumé compact pour game-read (texte, info cachée comprise).
const rbSumBundle = {
  format: 'talishar-replay-bundle', version: 1, playerID: 1,
  meta: { p1HeroName: 'Bravo', p2HeroName: 'Arakni' },
  files: {
    'replayLog.txt': rbLog,
    'turn_1-1_Gamestate.txt': fakeState({ turn: 1, main: 1, p1Hand: ['snatch_red', 'sink_below_blue'], p1Deck: ['a_red', 'b_yellow', 'c_blue'],
      p1Char: [{ id: 'bravo', status: 2 }, { id: 'nullrune_hood', status: 2, slot: 'Head' }], p2Hand: ['y_red'], p2Ars: [{ id: 'art_of_war_yellow' }] }),
    'replayState_1.txt': fakeState({ turn: 1, main: 1, p1Hand: ['snatch_red', 'sink_below_blue'], p1Deck: ['a_red', 'b_yellow', 'c_blue'],
      p1Char: [{ id: 'bravo', status: 2 }, { id: 'nullrune_hood', status: 2, slot: 'Head' }], p2Hand: ['y_red'], p2Ars: [{ id: 'art_of_war_yellow' }] }),
    'replayState_2.txt': fakeState({ turn: 1, main: 1, life: '20 16', p1Hand: ['sink_below_blue'], p1Deck: ['a_red', 'b_yellow', 'c_blue'],
      p1Char: [{ id: 'bravo', status: 2 }, { id: 'nullrune_hood', status: 0, slot: 'Head' }], p2Hand: [], p2Ars: [{ id: 'art_of_war_yellow' }] }),
    'turn_2-1_Gamestate.txt': fakeState({ turn: 1, main: 2, life: '20 16', p1Hand: ['sink_below_blue', 'a_red'], p2Hand: ['z_blue'] }),
    'replayState_3.txt': fakeState({ turn: 1, main: 2, life: '20 16', p1Hand: ['sink_below_blue', 'a_red'], p2Hand: ['z_blue'] })
  }
};
const rbSum = RB.summaryText(rbSumBundle, { deckTop: 2 });
assert(rbSum.startsWith('=== REPLAY SUMMARY ==='), 'résumé : bloc balisé (repérable par grep ^===)');
assert(rbSum.includes('MOI = J1 (Bravo), ADV = J2 (Arakni)'), 'résumé : camps nommés depuis ma place');
assert(rbSum.includes('--- Tour 1 de MOI ---') && rbSum.includes('--- Tour 1 de ADV ---'), 'résumé : un en-tête par tour et par camp');
assert(rbSum.includes('  main : Snatch (R), Sink Below (B)'), 'résumé : ma main au début du tour, couleurs');
assert(rbSum.includes('  arsenal : Art Of War (J) ↓caché'), 'résumé : arsenal adverse face cachée révélé');
assert(rbSum.includes('dessus du deck : A (R), B (J)'), 'résumé : prochaines pioches (deckTop)');
assert(rbSum.includes('Nullrune Hood [Head]'), 'résumé : équipement avec emplacement');
const rbStep = rbSum.split('\n').find(l => /^  \d+\. /.test(l)) || '';
assert(/MOI main −Snatch \(R\)/.test(rbStep), 'résumé : carte jouée = sortie de main');
assert(/Nullrune Hood détruit/.test(rbStep), 'résumé : équipement détruit');
assert(/ADV main −Y \(R\) ; PV 20→16/.test(rbStep), 'résumé : main et PV adverses dans la même action');
eq(rbSum.split('\n').filter(l => /^  \d+\. /.test(l)).length, 1, 'résumé : actions sans changement omises');
assert(rbSum.includes('--- Fin : PV MOI 20 · ADV 16'), 'résumé : PV finaux');
assert(RB.summaryText(rbSumBundle, { maxSteps: 1, deckTop: 0 }).indexOf('dessus du deck') < 0, 'résumé : deckTop 0 → pas de deck');
eq(RB.summaryText(Object.assign({}, rbSumBundle, { playerID: null, meta: {} })), '', 'résumé : place inconnue → rien');
let rbErr = null; try { RB.decode({ format: 'autre' }); } catch (e) { rbErr = e; }
assert(rbErr, 'replay : paquet invalide refusé');

// Table : main / arsenal adverses réels au début du tour, retirés au fil du jeu.
const rbGame = {
  myName: 'Me', oppName: 'Opp',
  players: { me: { hero: 'Arakni', equipment: {} }, opp: { hero: 'Bravo', equipment: {} } },
  lifeSeries: { me: [20, 20], opp: [20, 20] },
  turns: [
    { player: 'Opp', turnNumber: 1, label: 'Opp — Tour 1', hand: ['Y'], arsenal: [], oppArsenalCount: 0, events: [
      { type: 'played', player: 'Opp', card: 'Snatch' },
      { type: 'played', player: 'Opp', card: 'Art of War', fromArsenal: true },
      { type: 'combatResult', hit: false }
    ] },
    { player: 'Me', turnNumber: 1, label: 'Me — Tour 1', hand: ['Y', 'Z'], arsenal: [], events: [
      { type: 'played', player: 'Me', card: 'Y' }, { type: 'combatResult', hit: false }
    ] }
  ],
  replay: rbAtt
};
const rbTl = BR.buildTimeline(rbGame);
const rbBanner = rbTl.steps.find(s => s.stage && s.stage.type === 'banner');
eq((rbBanner.state.oppHandCards || []).map(c => c.nm).join(','), 'Snatch,Sink Below', 'Table : main adverse réelle à la bannière');
eq((rbBanner.state.oppArsenalCards || []).map(c => c.nm).join(','), 'Art Of War', 'Table : arsenal adverse réel');
eq(rbBanner.state.oppArsenalCount, 1, 'Table : compteur d\'arsenal adverse = replay (pas écrasé par le log)');
const rbBanners = rbTl.steps.map((s, k) => (s.stage && s.stage.type === 'banner') ? k : -1).filter(k => k >= 0);
const rbEnd1 = rbTl.steps[rbBanners[1] - 1];   // dernière étape du tour adverse
eq(rbEnd1.state.oppHandCards.map(c => c.nm).join(','), 'Sink Below', 'Table : carte jouée retirée de la main adverse');
eq(rbEnd1.state.oppArsenalCards.length, 0, 'Table : carte jouée depuis l\'arsenal (nom deviné ≈ journal) retirée');
const rbT2 = rbTl.steps[rbTl.steps.length - 1];
eq((rbT2.state.oppHandCards || []).map(c => c.nm).join(','), 'A', 'Table : main adverse resynchronisée au tour suivant (J1 = adversaire)');
const rbNo = BR.buildTimeline(Object.assign({}, rbGame, { replay: { byTurn: { 'me#1': { mainSide: 'me', opp: { hand: [], arsenal: [] } }, 'opp#2': { mainSide: 'opp', opp: { hand: [], arsenal: [] } } } } }));
eq(rbNo.steps[0].state.oppHandCards, null, 'Table : pas d\'état pour ce camp/tour → main inconnue (dos de carte)');

// ---------- Replay → log brut au format du Log Grabber (js/replay2raw.js) ----------
console.log('Replay → raw —');
const R2 = require('../js/replay2raw.js');
function r2State(o, extra) {
  const L = new Array(95).fill('');
  const ch = ids => ids.map(id => [id, 2, 0, 0, 0, 1, 0, 0, 0, 2, '-', 'u1', 'UP', 0, 0, '-'].join(' ')).join(' ');
  L[0] = o.life || '20 20';
  L[1] = (o.p1Hand || []).join(' '); L[2] = 'd_red d_red d_red'; L[3] = ch(o.p1Char || ['bravo']);
  L[5] = (o.p1Ars || []).map(id => [id, 'DOWN', 1, 0, 0, 'u9', 0].join(' ')).join(' ');
  L[19] = (o.p2Hand || []).join(' '); L[20] = 'e_red e_red'; L[21] = ch(o.p2Char || ['arakni']);
  L[23] = (o.p2Ars || []).map(id => [id, 'DOWN', 1, 0, 0, 'u8', 0].join(' ')).join(' ');
  L[38] = '0'; L[39] = '1'; L[40] = String(o.main || 1); L[41] = String(o.turn || 1); L[54] = String(o.main || 1); L[56] = '0'; L[61] = '1';
  Object.assign(L, extra || {});
  return L.join('\r\n');
}
const r2cl = (id, n) => '<span onmouseover="ShowDetail(event,\'./x/' + id + '.webp\')">' + n + '</span>';
const r2Log = [
  "<span style='color:<PLAYER1COLOR>;'>Player 1 will go first.</span>",
  '[[TURN_START:1:1]]',
  "<span style='color:<PLAYER1COLOR>;'>Player 1 played " + r2cl('snatch_red', 'Snatch') + '</span>',
  'Player 2 is about to take 4 damage from ' + r2cl('snatch_red', 'Snatch'),
  'Player 2 took 4 damage',
  'Player 1 passed priority. Attempting to end turn.',
  '[[TURN_START:1:2]]',
  "<span style='color:<PLAYER2COLOR>;'>Player 2 played " + r2cl('sink_below_blue', 'Sink Below') + '</span>',
  'Player 2 passed priority. Attempting to end turn.',
  '[[TURN_START:2:1]]',
  'Player 2 conceded the game.',
  "<span style='color:<PLAYER1COLOR>;'>Player 1 (Camille) won! 🎉</span>"
].join('\r\n');
const r2ts1 = new Array(30).fill(0); r2ts1[15] = 4; r2ts1[16] = 4; r2ts1[17] = 1;
const r2ts2 = new Array(30).fill(0); r2ts2[15 + 3] = 1; r2ts2[15 + 4] = 1;
const r2Final = r2State({ life: '20 16', turn: 2 }, {
  14: 'snatch_red 1 0 0 1 0 0 0 0 0 sink_below_blue 0 0 1 0 0 0 0 0 0', 15: r2ts1.join(' '),
  32: 'sink_below_blue 1 0 0 0 0 0 0 0 0', 33: r2ts2.join(' '), 38: '1', 61: '2',
  80: '{"0":20,"1":20}', 81: '{"0":20,"1":16}', 85: '2', 86: '1'
});
const r2Bundle = {
  format: 'talishar-replay-bundle', version: 1, playerID: 1, endedAt: 1790000000,
  meta: { gameGUID: '1B9A7E5C-1111-2222-3333-444455556666', format: 'cc', p1HeroCardId: 'bravo', p2HeroCardId: 'arakni',
    p1HeroName: 'Bravo', p2HeroName: 'Arakni', p1DisplayName: 'Camille', p2DisplayName: 'Bob' },
  files: {
    'replayLog.txt': r2Log, 'origGamestate.txt': r2State({ p1Hand: ['snatch_red', 'sink_below_blue'], p2Hand: ['sink_below_blue'] }), 'commandfile.txt': '',
    'turn_1-1_Gamestate.txt': r2State({ p1Hand: ['snatch_red', 'sink_below_blue'], p2Ars: ['art_of_war_yellow'] }),
    'turn_2-1_Gamestate.txt': r2State({ main: 2, life: '20 16', p1Hand: ['sink_below_blue'], p1Ars: ['x_blue'] }),
    'turn_1-2_Gamestate.txt': r2State({ turn: 2, life: '20 16' }),
    'replayState_1.txt': r2State({}), 'replayState_9.txt': r2Final
  }
};
const r2 = R2.convert(r2Bundle, { gameId: '3100000', startedAt: 1789999000 });
eq(r2.game_id, '3100000', 'replay→raw : n° Talishar relevé par le grabber = clé');
eq(r2.my_hero, 'Bravo (bravo)', 'replay→raw : my_hero au format « Nom (id) »');
eq(r2.captured_at, new Date(1789999000 * 1000).toISOString(), 'replay→raw : captured_at = début de partie');
assert(R2.isGenerated(r2.raw), 'replay→raw : raw marqué comme généré (remplaçable)');
assert(!R2.isGenerated(fs.readFileSync(path.join(__dirname, 'fixture-sample.txt'), 'utf8')), 'replay→raw : journal du Log Grabber non marqué');
assert(r2.raw.includes("Arakni's turn 1 has begun."), 'replay→raw : marqueur de tour traduit');
assert(r2.raw.includes('[Bravo #1] Snatch (snatch_red), Sink Below (sink_below_blue)'), 'replay→raw : ma main par tour, avec impression');
assert(r2.raw.includes('#128ee5') && !r2.raw.includes('<PLAYER1COLOR>'), 'replay→raw : couleurs résolues de mon point de vue');
eq(R2.convert(r2Bundle).game_id, '1b9a7e5c-1111-2222-3333-444455556666', 'replay→raw : sans n° → GUID (minuscules)');
const r2Rec = Parser.parse(r2.raw);
eq(r2Rec.health.ok, true, 'replay→raw : parseur sans alerte');
eq(r2Rec.result.iWon, true, 'replay→raw : victoire');
eq(r2Rec.turns.filter(t => t.player === 'Arakni').length, 1, 'replay→raw : tours adverses découpés');
eq(r2Rec.endStats.me.won, true, 'replay→raw : END GAME STATS reconstitué (vainqueur)');
eq(r2Rec.endStats.me.firstPlayer, true, 'replay→raw : premier joueur');
const r2Snatch = r2Rec.endStats.me.cards.find(c => c.name === 'Snatch');
eq(r2Snatch && r2Snatch.played, 1, 'replay→raw : stats par carte (CardStats, nom du journal)');
eq(r2Snatch && r2Snatch.timesHit, 1, 'replay→raw : touches par carte');
eq(r2Rec.endStats.me.cards.find(c => c.name === 'Sink Below').pitched, 1, 'replay→raw : cartes pitchées');
eq(r2Rec.endStats.me.turns.map(t => t.dealt).join(','), '4', 'replay→raw : TurnStats → turnResults (tour 0 écarté)');
eq(r2Rec.endStats.opp.won, false, 'replay→raw : stats adverses');
const r2Es = R2.endStats(r2Bundle);
eq(r2Es.byPlayer[1].turnResults.turn_1.lifeAtTurnEnd, 20, 'replay→raw : PV en fin de tour (LifeHistory)');
eq(r2Es.byPlayer[2].turnResults.turn_1.damageTaken, 4, 'replay→raw : dégâts subis = dégâts infligés par l\'autre');
const r2Draw = JSON.parse(JSON.stringify(r2Bundle));
r2Draw.files['replayState_9.txt'] = r2Final.split('\r\n').map((l, i) => i === 38 ? '0' : l).join('\r\n');
eq(R2.endStats(r2Draw).byPlayer[1].winner, 0, 'replay→raw : partie terminée sans vainqueur = nulle');
eq(Parser.parse(R2.convert(r2Draw, { gameId: '1' }).raw).endStats.me.draw, true, 'replay→raw : nulle reconnue par le parseur');
const r2Mirror = JSON.parse(JSON.stringify(r2Bundle));
r2Mirror.meta.p2HeroCardId = 'bravo'; r2Mirror.meta.p2HeroName = 'Bravo';
assert(R2.convert(r2Mirror).raw.includes("Bob's turn 1 has begun."), 'replay→raw : miroir → pseudos');
eq(r2Es.byPlayer[1].cardResults.find(c => c.cardId === 'd_red').numCopies, 3, 'replay→raw : deck de départ listé (copies, même jamais jouées)');
const r2Arena = JSON.parse(JSON.stringify(r2Bundle));
r2Arena.files['replayState_9.txt'] = r2Final.split('\r\n').map((l, i) => i === 14 ? l + ' bravo 0 0 0 0 0 0 1 0 0 tok_red 1 0 0 0 0 0 0 0 0' : l).join('\r\n');
const r2ArEs = R2.endStats(r2Arena).byPlayer[1];
eq(r2ArEs.arenaCardResults.map(c => c.cardId).join(','), 'bravo', 'replay→raw : héros/équipement → arenaCardResults (comme Talishar)');
eq(r2ArEs.tokenResults.map(c => c.cardId).join(','), 'tok_red', 'replay→raw : carte hors deck → tokenResults');
const r2Ch = JSON.parse(JSON.stringify(r2Bundle));
const r2ccs = n => { const a = new Array(50).fill(0); a[22] = n; a[23] = 2; a[48] = 1; return a.join(' '); };
r2Ch.files['replayState_2.txt'] = r2State({ main: 1, turn: 1 }, { 44: 'snatch_red 1 HAND 0', 45: r2ccs(4) });
r2Ch.files['replayState_3.txt'] = r2State({ main: 1, turn: 1 }, { 44: 'snatch_red 1 HAND 0', 45: r2ccs(6) });
const r2ChRaw = R2.convert(r2Ch, { gameId: '7' }).raw;
const r2ChLine = (r2ChRaw.split('=== COMBAT CHAIN')[1] || '').split('\n')[1] || '';
eq(r2ChLine, JSON.stringify({ turn: 'Bravo#1', card: 'Snatch', power: 6, defense: 2, prevent: 0, target: 'Arakni', kw: ['goAgain'] }),
  'replay→raw : COMBAT CHAIN = dernière valeur effective du lien (CachedTotalPower/Block)');
eq(Parser.parse(r2ChRaw).chain.length, 1, 'replay→raw : chaîne lue par le parseur');
const r2P2 = JSON.parse(JSON.stringify(r2Bundle)); r2P2.playerID = 2;
r2P2.files['replayState_9.txt'] = r2Final.split('\r\n').map((l, i) => i === 39 ? '2' : l).join('\r\n');
const r2P2Rec = Parser.parse(R2.convert(r2P2, { gameId: '2' }).raw);
eq(r2P2Rec.endStats.me.firstPlayer, true, 'stats : J2 qui commence = premier (indicateur 0/1, pas n° de joueur)');
eq(r2P2Rec.endStats.opp.firstPlayer, false, 'stats : J1 qui ne commence pas = second');
assert(R2.convert(r2Bundle).raw.includes('[OUVERTURE] me: Bravo | opp: Arakni'), 'replay→raw : nom du héros tiré des métadonnées');
const r2T0 = JSON.parse(JSON.stringify(r2Bundle));
r2T0.files['replayLog.txt'] = "Player 1 played " + r2cl('snatch_red', 'Snatch') + "\r\nPlayer 2 conceded the game.";
eq(Parser.parse(R2.convert(r2T0, { gameId: '5' }).raw).health.ok, true, 'replay→raw : abandon au tour 0 ≠ capture du lobby (pas d\'alerte)');
let r2Err = null; try { R2.convert(Object.assign({}, r2Bundle, { playerID: null, meta: {} })); } catch (e) { r2Err = e; }
assert(r2Err, 'replay→raw : place inconnue → refus (pas de camp inventé)');
// Équipement de départ + compteurs (zone personnage : pièce 15 = emplacement, 2 = charges, 4 = blocage).
const r2Pc = (id, slot, ctr, def) => [id, 2, ctr || 0, 0, def || 0, 1, 0, 0, 0, 2, '-', 'u1', 'UP', 0, 0, slot].join(' ');
const r2Me = (ctr, def) => [r2Pc('bravo', '-'), r2Pc('anothos', 'LWep'), r2Pc('crown_of_seeds', 'Head'),
  r2Pc('fyendals_spring_tunic', 'Chest', ctr), r2Pc('ironrot_gauntlet', 'Arms', 0, def), r2Pc('ironrot_legs', 'Legs')].join(' ');
const r2Opp = [r2Pc('arakni', '-'), r2Pc('mark_of_the_huntsman', 'LWep'), r2Pc('mark_of_the_huntsman_r', 'RWep')].join(' ');
const r2Eq = JSON.parse(JSON.stringify(r2Bundle));
Object.keys(r2Eq.files).filter(f => /Gamestate|replayState/.test(f)).forEach(f => {
  const L = r2Eq.files[f].split('\r\n'); L[3] = r2Me(0, 0); L[21] = r2Opp; r2Eq.files[f] = L.join('\r\n');
});
{ const L = r2Eq.files['turn_1-2_Gamestate.txt'].split('\r\n'); L[3] = r2Me(2, -1); r2Eq.files['turn_1-2_Gamestate.txt'] = L.join('\r\n'); }
const r2EqRaw = R2.convert(r2Eq, { gameId: '6' }).raw, r2EqRec = Parser.parse(r2EqRaw);
const r2MyEq = r2EqRec.players.me.equipment, r2OppEq = r2EqRec.players.opp.equipment;
eq(Object.keys(r2MyEq).sort().join(','), 'arms,chest,head,legs,weaponL', 'replay→raw : équipement de départ par emplacement');
eq(r2MyEq.chest && r2MyEq.chest.id, 'fyendals_spring_tunic', 'replay→raw : identifiant de l\'équipement');
eq(r2OppEq.weaponL && r2OppEq.weaponL.name, r2OppEq.weaponR && r2OppEq.weaponR.name, 'replay→raw : 2e copie d\'arme = même nom affiché');
assert(r2OppEq.weaponR && r2OppEq.weaponR.rawName !== r2OppEq.weaponL.rawName, 'replay→raw : 2e copie d\'arme distinguée (suffixe R)');
const r2Ctr = r2EqRec.turns.map(t => t.equipCounters).filter(c => c && c.me && c.me.chest);
eq(r2Ctr.length ? r2Ctr[0].me.chest + '/' + r2Ctr[0].me['arms.def'] : null, '2/-1', 'replay→raw : compteurs d\'équipement (charges et blocage séparés)');
assert(!/=== EQUIP COUNTERS/.test(r2.raw), 'replay→raw : pas de bloc de compteurs sans compteur');
eq(R2.converterVersion(r2EqRaw), R2.CONVERTER, 'replay→raw : version de conversion écrite');
eq(R2.converterVersion('captured_with: replay (Talishar, format 2)'), 1, 'replay→raw : ancienne conversion = v1');
eq(R2.converterVersion('captured_with: TLG v1.31.5'), 0, 'replay→raw : capture Log Grabber ≠ générée');
// ---------- Images de héros : hôtes morts écartés + repli CDN Talishar ----------
async function heroImageTests() {
  const saved = { self: global.self, fetch: global.fetch, ls: global.localStorage };
  const ctx = {};
  global.self = ctx;
  global.localStorage = { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = v; } };
  delete require.cache[require.resolve('../js/images.js')];
  require('../js/images.js');
  const CI = ctx.CardImages;
  const DEAD = 'https://d2wlb52bya4y8z.cloudfront.net/media/cards/large/HNT098-MV_BACK.webp';
  const LIVE = 'https://storage.googleapis.com/fabmaster/cardfaces/promos/HER134.png';
  eq(CI.isLiveUrl(DEAD), false, 'images : ancien CDN CloudFront Legend Story = mort');
  eq(CI.isLiveUrl(LIVE), true, 'images : CDN fabmaster = vivant');
  const card = { name: 'Fang, Dracai of Blades', types: ['Hero'], printings: [
    { image_url: DEAD.replace('-MV_BACK', '-MV'), art_variations: ['EA'] }, { image_url: DEAD, art_variations: ['FA'] }, { image_url: LIVE } ] };
  eq(CI.findFullArtImageUrl(card), null, 'images : full art sur hôte mort ignoré');
  eq(CI.findMarvelImageUrl(card), null, 'images : Marvel sur hôte mort ignoré');
  eq(CI.findImageUrl(card), LIVE, 'images : illustration vivante retenue');
  eq(CI.talisharHeroId('Dr. Mortimer, Blight of the Pits'), 'dr_mortimer_blight_of_the_pits', 'images : id Talishar (ponctuation)');
  eq(CI.talisharHeroId('Jarl Vetreiði'), 'jarl_vetreidi', 'images : id Talishar (ð)');
  eq(CI.talisharHeroId("Maxx 'The Hype' Nitro"), 'maxx_the_hype_nitro', 'images : id Talishar (apostrophes)');
  eq(CI.talisharHeroId('Arakni, 5L!p3d 7hRu 7h3 cR4X'), 'arakni_5lp3d_7hru_7h3_cr4x', 'images : id Talishar (Arakni leet)');
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [card] }) });
  eq(await CI.resolveHeroCardImage('Fang, Dracai of Blades'), LIVE, 'images : héros → 1re image vivante');
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [] }) });
  eq(await CI.resolveHeroCardImage('Zane, Broadly Beloved'), 'https://images.talishar.net/public/cardimages/english/zane_broadly_beloved.webp', 'images : héros absent de goagain → CDN Talishar');
  eq(CI.isLiveUrl('https://dhhim4ltzu1pj.cloudfront.net/media/images/HVY001.width-450.png'), false, 'images : 2e CDN CloudFront mort');
  eq(CI.isLiveUrl('https://legendstory-production-s3-public.s3.amazonaws.com/media/cards/large/PEN141.webp'), true, 'images : S3 Legend Story = vivant (testé par fichier)');
  // Jamais le héros d'à côté : sans correspondance, CDN Talishar (pas « Cindra » pour Dr. Mortimer).
  const cindra = { name: 'Cindra, Dracai of Retribution', types: ['Hero'], printings: [{ image_url: LIVE }] };
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [cindra] }) });
  eq(await CI.resolveHeroCardImage('Dr. Mortimer, Blight of the Pits'), 'https://images.talishar.net/public/cardimages/english/dr_mortimer_blight_of_the_pits.webp', 'images : pas de héros voisin, repli Talishar');
  // Nom sans ponctuation ni accent → même forme goagain.
  const jarl = { name: 'Jarl Vetreidi', types: ['Hero'], printings: [{ image_url: LIVE.replace('HER134', 'JARL') }] };
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [jarl] }) });
  eq(await CI.resolveHeroCardImage('Jarl Vetreiði'), LIVE.replace('HER134', 'JARL'), 'images : ð = d pour la correspondance exacte');
  // Une seule requête goagain pour un héros affiché plusieurs fois en même temps.
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: true, json: async () => ({ data: [card] }) }; };
  const names = ['Kano', 'Kano', 'Kano'];
  await Promise.all(names.map(n => CI.resolveHeroCardImage(n)));
  eq(calls, 1, 'images : requêtes héros dédoublonnées');
  global.self = saved.self; global.fetch = saved.fetch; global.localStorage = saved.ls;
}

// ---------- Images de cartes : jamais une autre carte, panne non mémorisée, repli Talishar ----------
async function cardImageTests() {
  const saved = { self: global.self, fetch: global.fetch, ls: global.localStorage, Image: global.Image };
  const ctx = {};
  global.self = ctx;
  global.localStorage = { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = v; }, removeItem(k) { delete this._s[k]; } };
  delete require.cache[require.resolve('../js/images.js')];
  require('../js/images.js');
  const CI = ctx.CardImages;
  const img = id => 'https://storage.googleapis.com/fabmaster/cardfaces/' + id + '.png';
  const azalea = { name: 'Azalea, Ace in the Hole', printings: [{ image_url: img('AZ') }] };
  // 5) Pas de « dernier recours » : Olé! sans correspondance exacte → pas d'image (pas Azalea).
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [azalea] }) });
  eq((await CI.resolveCardMeta('Olé!')).image, null, 'images : sans correspondance exacte, aucune image (pas une autre carte)');
  // 6) Panne réseau : pas mémorisée → la carte est retrouvée quand goagain revient.
  const chokeslam = [1, 2, 3].map(p => ({ name: 'Chokeslam', pitch: String(p), printings: [{ image_url: img('CHOKE' + p) }] }));
  global.fetch = async () => { throw new Error('réseau'); };
  eq((await CI.resolveCardMeta('Chokeslam', 3)).image, null, 'images : goagain injoignable → pas d\'image');
  global.fetch = async () => ({ ok: true, json: async () => ({ data: chokeslam }) });
  eq((await CI.resolveCardMeta('Chokeslam', 3)).image, img('CHOKE3'), 'images : panne goagain non mémorisée');
  global.fetch = async () => ({ ok: false, json: async () => ({}) });
  eq((await CI.resolveCardMeta('Creep')).image, null, 'images : HTTP en erreur → pas d\'image');
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ name: 'Creep', printings: [{ image_url: img('CREEP') }] }] }) });
  eq((await CI.resolveCardMeta('Creep')).image, img('CREEP'), 'images : erreur HTTP non mémorisée');
  // 2) Première image qui CHARGE : une URL morte est sautée, rien ne charge → null (le nom reste).
  const broken = new Set();
  global.Image = class { set src(u) { setTimeout(() => (broken.has(u) ? this.onerror() : (this.naturalWidth = 10, this.onload())), 0); } };
  broken.add('https://x.test/a.webp');
  eq(await CI.firstLoadingImage(['https://x.test/a.webp', () => Promise.resolve('https://x.test/b.webp')]), 'https://x.test/b.webp', 'images : URL qui ne charge pas sautée');
  broken.add('https://x.test/c.webp');
  eq(await CI.firstLoadingImage(['https://x.test/c.webp', null]), null, 'images : rien ne charge → null (tuile texte)');
  // 3) Déroulé : goagain sans la carte → CDN Talishar par l'identifiant exact du log, à la bonne couleur.
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [] }) });
  delete require.cache[require.resolve('../js/replay.js')];
  const RP = require('../js/replay.js');
  const game = { rawChatLog: [
    "<span onmouseover=\"ShowDetail(event,'./x/meet_madness_red.webp')\">Meet Madness</span>",
    "<span onmouseover=\"ShowDetail(event,'./x/meet_madness_blue.webp')\">Meet Madness</span>",
    "<span onmouseover=\"ShowDetail(event,'./x/lobotomy.webp')\">Lobotomy</span>"], turns: [] };
  RP._setImageContext(CI, BR, game);
  eq(await RP._cardImage('Meet Madness', 3), CI.TALISHAR_IMG + 'meet_madness_blue.webp', 'déroulé : repli CDN Talishar, impression de la bonne couleur');
  eq(await RP._cardImage('Lobotomy'), CI.TALISHAR_IMG + 'lobotomy.webp', 'déroulé : repli CDN Talishar (mono-impression)');
  eq(await RP._cardImage('Meet Madness'), null, 'déroulé : couleur inconnue et id ambigu → pas d\'image');
  // 4) La couleur est transmise jusqu'à goagain (Chokeslam bleu ≠ rouge).
  global.fetch = async () => ({ ok: true, json: async () => ({ data: chokeslam }) });
  eq(await RP._cardImage('Chokeslam', 3), img('CHOKE3'), 'déroulé : couleur transmise (Chokeslam bleu)');
  const tc = RP.extractTurnCards({ player: 'A', events: [{ type: 'blocked', player: 'A', cards: ['Chokeslam'], pitches: [3] }, { type: 'played', player: 'A', card: 'Creep', pitch: 1 }] });
  eq(tc.A.map(c => c.pitch).join(','), '3,1', 'déroulé : cartes vues avec leur couleur');
  global.self = saved.self; global.fetch = saved.fetch; global.localStorage = saved.ls; global.Image = saved.Image;
}

// ---------- Compte : réconciliation sans perte + index paginé ----------
async function cloudSyncTests() {
  const ctx = {};
  global.self = ctx;
  delete require.cache[require.resolve('../js/cloud.js')];
  require('../js/cloud.js');
  delete global.self;
  const C = ctx.Cloud;
  // 471 parties importées en .txt, connexion à un compte qui ne les a pas → rien d'effacé.
  const imported = Array.from({ length: 471 }, (_, i) => String(3000000 + i));
  let r = C.reconcile(imported, [], null);
  eq(r.drop.length, 0, 'compte : 1re synchro, aucune partie locale effacée');
  eq(r.localOnly.length, 471, 'compte : parties locales absentes du compte signalées');
  r = C.reconcile(imported, ['42'], ['42']);
  eq(r.drop.length, 0, 'compte : partie jamais vue dans le compte gardée');
  // Partie venue du compte puis supprimée ailleurs → retirée.
  r = C.reconcile(['1', '2', 'local-xyz'], ['1'], ['1', '2']);
  eq(r.drop.join(','), '2', 'compte : partie du compte supprimée ailleurs → retirée');
  eq(r.localOnly.length, 0, 'compte : id d\'import local ni retiré ni proposé');
  // Pagination : 2 500 lignes avec un plafond PostgREST de 1 000.
  const all = Array.from({ length: 2500 }, (_, i) => ({ game_id: String(i) }));
  const ranges = [];
  const rows = await C._pageAll(async (from, to) => { ranges.push(from + '-' + to); return { data: all.slice(from, Math.min(to + 1, from + 1000)), error: null }; });
  eq(rows.length, 2500, 'compte : index paginé complet au-delà de 1 000 parties');
  eq(ranges.join(' '), '0-999 1000-1999 2000-2999', 'compte : pages demandées');
  let threw = false;
  try { await C._pageAll(async (f) => f ? { data: null, error: new Error('x') } : { data: all.slice(0, 1000), error: null }); } catch (e) { threw = true; }
  eq(threw, true, 'compte : page en erreur → exception (jamais de liste tronquée)');
}

// ---------- Tableau de bord : recherche et tendance (lot 3 de l'audit) ----------
{
  const D = require('../js/dashboard.js');
  eq(D.searchKey('Jarl Vetreiði'), 'jarl vetreidi', 'recherche : ð → d');
  assert(D.searchKey('Jarl Vetreiði').indexOf(D.searchKey('Vetreidi')) >= 0, 'recherche : « Vetreidi » trouve Jarl Vetreiði');
  eq(D.searchKey('  Éclat  Brûlé '), 'eclat brule', 'recherche : accents et espaces');
  const tr = (...w) => w.map((x, i) => ({ winrate: x, n: i + 1 }));
  eq(D.trendVerdict(tr(0, 100)), null, 'tendance : pas de verdict sur 2 parties');
  eq(D.trendVerdict(tr(0, 0, 0, 0, 0, 0, 0, 0, 0)), null, 'tendance : pas de verdict sous 10 parties');
  eq(D.trendVerdict(tr(0, 0, 0, 0, 20, 30, 40, 50, 60, 70)), 'up', 'tendance : en progrès sur 10 parties');
  eq(D.trendVerdict(tr(80, 80, 80, 80, 80, 70, 60, 50, 40, 30)), 'down', 'tendance : en baisse');
  eq(D.trendVerdict(tr(50, 50, 50, 50, 50, 50, 50, 50, 50, 52)), 'flat', 'tendance : stable');
}

// ---------- Lot 2 de l'audit (02/12/2026) : données de partie ----------
console.log('Audit lot 2 (parseur) —');
(function () {
  // Pertes de vie (≠ dégâts) : deux formes Talishar.
  const ll = Parser.classifyLine('Jarl Vetreidi loses 1 life.');
  eq(ll.type + '|' + ll.player + '|' + ll.amount, 'lifeLost|Jarl Vetreidi|1', 'perte de vie : « loses N life. »');
  const bd = Parser.classifyLine('🩸Viserai The Forsaken lost 2 life due to Blood Debt');
  eq(bd.type + '|' + bd.player + '|' + bd.amount + '|' + bd.source, 'lifeLost|Viserai The Forsaken|2|Blood Debt', 'perte de vie : Blood Debt');
  eq(Parser.classifyLine('Levia, Shadowborn Abomination banished a card with 6+ power, and won\'t lose life from Blood Debt this turn.').type !== 'lifeLost', true, 'perte de vie : « won\'t lose life » n\'en est pas une');
  const lifeRaw = [
    '=== Talishar game 90 — test ===', '',
    "Me's turn 1 has begun.", 'Me played Kiss of Death', 'Opp took 3 damage', 'Opp loses 1 life.',
    "Opp's turn 1 has begun.", 'Opp passed', 'Opp lost 2 life due to Blood Debt',
    "Me's turn 2 has begun.", 'Me played Kiss of Death', 'Opp took 30 damage', 'Opp loses 1 life.',
    '', '=== META ===', 'me: Me', 'opp: Opp'
  ].join('\n');
  const lr = Parser.parse(lifeRaw);
  eq(lr.lifeSeries.opp.join(','), '40,40,36,34', 'perte de vie : comptée dans la série de PV');
  eq(lr.life.Opp, 3, 'PV finaux : début du dernier tour + ses deltas (pas 34)');
  eq(lr.stats.damageDealt, 33, 'perte de vie : hors stats de dégâts');

  // « X is revealed » (sans joueur) et forme plurielle.
  const rv = Parser.classifyLine('👁️‍🗨️Lightning Press is revealed');
  eq(rv.type + '|' + rv.card + '|' + rv.player, 'revealed|Lightning Press|null', 'révélation sans joueur');
  eq(Parser.classifyLine('👁️‍🗨️Swift Shot, Cloud Cover, Take Cover are revealed').cards.join('|'), 'Swift Shot|Cloud Cover|Take Cover', 'révélation plurielle');

  // Noms contenant « and » dans un blocage.
  eq(Parser.classifyLine('Opp blocked with Command and Conquer and Valiant Dynamo').cards.join('|'), 'Command and Conquer|Valiant Dynamo', 'blocage : Command and Conquer non coupé');
  eq(Parser.classifyLine('Opp blocked with Sink Below, Fate Foreseen and Crown of Providence').cards.join('|'), 'Sink Below|Fate Foreseen|Crown of Providence', 'blocage : liste ordinaire');

  // Forfait pour inactivité = pas une mort.
  const ffRaw = [
    '=== Talishar game 91 — test ===', '', "Me's turn 1 has begun.", 'Me played Snatch',
    'Me (Ehecalt) won! 🎉', '🚩 The opponent forfeited due to inactivity.', '', '=== META ===', 'me: Me', 'opp: Opp'
  ].join('\n');
  const ff = Parser.parse(ffRaw);
  eq(!!(ff.result && ff.result.byForfeit && ff.result.byConcession), true, 'forfait pour inactivité : fin sans mort');

  // Forme transformée dans le META → héros de départ.
  const vsRaw = '=== Talishar game 92 — test ===\n\nMe\'s turn 1 has begun.\nMe passed\n\n=== META ===\nme: Me\nopp: Opp\nmy_hero: Riptide, Lurker of the Deep (riptide_lurker_of_the_deep)\nopp_hero: Viserai Usurper (viserai_usurper)\n';
  const vs = Parser.parse(vsRaw);
  eq(vs.players.opp.hero + '|' + vs.players.opp.heroId, 'Viserai, the Forsaken|viserai_the_forsaken', 'forme transformée → héros de départ');

  // Partie abandonnée pendant l'ouverture : pas exclue par le contrôle de santé.
  const es = JSON.stringify({ myPlayerID: 1, byPlayer: { 1: { gameId: '93', turns: 0, result: 1, winner: 1, yourHero: 'a', opponentHero: 'b', cardResults: [], turnResults: {} } } });
  const abRaw = [
    '=== Talishar game 93 — test ===', '', 'Opp conceded the game.', 'Me (Ehecalt) won! 🎉', '',
    '=== META ===', 'me: Me', 'opp: Opp', '', '=== END GAME STATS (Talishar, JSON) ===', es, ''
  ].join('\n');
  eq(Parser.parse(abRaw).health.ok, true, 'santé : abandon pendant l\'ouverture = vraie partie');

  // Undo consenti : sans accord, rien n'est annulé ; avec accord, la DERNIÈRE action (ici un blocage).
  const unRaw = [
    '=== Talishar game 94 — test ===', '',
    "Opp's turn 1 has begun.", 'Opp played Snatch', 'Me blocked with Sink Below',
    'Me requests to undo the last action',                 // refusée (aucun accord)
    'Me requests to undo the last action', 'Opp allowed undoing the last action',
    'Me blocked with Fate Foreseen',
    '', '=== META ===', 'me: Me', 'opp: Opp'
  ].join('\n');
  const un = Parser.parse(unRaw).turns.find(t => t.turnNumber === 1).events;
  eq(un.filter(e => e.type === 'played').length, 1, 'undo consenti : le jeu antérieur reste');
  eq(un.filter(e => e.type === 'blocked').map(e => e.cards[0]).join('|'), 'Fate Foreseen', 'undo consenti : le blocage annulé est retiré');
  // (une autre annulation, plus loin, porte un accord : le format consenti est bien celui-ci)
  const declRaw = unRaw.replace('Opp allowed undoing the last action\n', '').replace('\n\n=== META', "\nOpp's turn 2 has begun.\nOpp played Snatch\nOpp requests to undo the last action\nMe allowed undoing the last action\n\n=== META");
  eq(Parser.parse(declRaw).turns.find(t => t.turnNumber === 1).events.filter(e => e.type === 'blocked').length, 2, 'undo refusé : rien n\'est retiré');

  // Lien de chaîne d'une attaque annulée puis rejouée : retiré (pas de décalage).
  const chRaw = [
    '=== Talishar game 95 — test ===', '',
    "Me's turn 1 has begun.", 'Me played Snatch', 'Opp took 4 damage', 'Combat resolved with a hit for 4 damage',
    'Me undid their last action', 'Me played Snatch', 'Me played Bolt of Courage',
    '', '=== COMBAT CHAIN ===',
    '{"turn":"Me#1","card":"Snatch","power":4,"defense":0,"kw":[]}',
    '{"turn":"Me#1","card":"Snatch","power":4,"defense":0,"kw":[]}',
    '{"turn":"Me#1","card":"Bolt of Courage","power":5,"defense":0,"kw":[]}',
    '', '=== META ===', 'me: Me', 'opp: Opp'
  ].join('\n');
  eq(Parser.parse(chRaw).turns.find(t => t.turnNumber === 1).chain.map(c => c.card).join('|'), 'Snatch|Bolt of Courage', 'undo : lien de chaîne en trop retiré');
})();

// ---------- Lot 2 de l'audit : vue Table ----------
console.log('Audit lot 2 (Table) —');
(function () {
  const tlOf = lines => BR.buildTimeline(Parser.parse(['=== Talishar game 96 — test ===', ''].concat(lines, ['', '=== META ===', 'me: Me', 'opp: Opp', 'my_hero: Fai (fai)', 'opp_hero: Kayo (kayo)']).join('\n'))).steps;
  // Perte de vie : étape explicite, PV appliqués, coup fatal = la perte de vie.
  const ll = tlOf(["Me's turn 1 has begun.", 'Me played Snatch', 'Opp took 39 damage', 'Combat resolved with a hit for 39 damage',
    'Processing hit effect for Kiss of Death', 'Opp loses 1 life.', 'Me (Ehecalt) won! 🎉']);
  const lossStep = ll.find(x => x.stage.type === 'play' && x.stage.loss);
  assert(lossStep && lossStep.stage.hurt === 1 && lossStep.state.life.opp === 0, 'Table : perte de vie = étape, PV à 0');
  const end = ll.find(x => x.stage.type === 'end');
  assert(end && / 0 PV/.test(end.stage.sub) && /coup fatal : Kiss of Death/.test(end.stage.sub) && end.state.life.opp === 0, 'Table : bannière = colonne, coup fatal = perte de vie');
  // Forfait pour inactivité : PV réels, pas 0.
  const ff = tlOf(["Me's turn 1 has begun.", 'Me played Snatch', 'Opp took 5 damage', 'Combat resolved with a hit for 5 damage', 'Me (Ehecalt) won! 🎉', '🚩 The opponent forfeited due to inactivity.']);
  const ffEnd = ff.find(x => x.stage.type === 'end');
  assert(ffEnd && /Kayo 35 PV/.test(ffEnd.stage.sub) && /forfait/.test(ffEnd.stage.sub), 'Table : forfait = PV réels (35), pas 0');
  // Dégâts hors combat (Bloodrot Pox en fin de tour) : étape, plus de saut de PV.
  const bp = tlOf(["Me's turn 1 has begun.", 'Me passed', 'Me passed priority. Attempting to end turn.', 'Opp is about to take 2 damage from Bloodrot Pox', 'Opp took 2 damage', "Opp's turn 1 has begun.", 'Opp passed']);
  const bpStep = bp.find(x => x.stage.type === 'play' && x.stage.hurt === 2);
  assert(bpStep && bpStep.stage.card.nm === 'Bloodrot Pox' && bpStep.state.life.opp === 38, 'Table : dégâts hors combat = étape (Bloodrot Pox)');
  // 0 dégât sans bloqueur : « prévenu », pas « bloqué ».
  const pv = tlOf(["Me's turn 1 has begun.", 'Me played Snatch', 'Opp took 0 damage', 'Combat resolved with no hit']);
  const pvClash = pv.find(x => x.stage.type === 'clash');
  eq(pvClash && pvClash.stage.result, '0 dégât — prévenu', 'Table : 0 dégât sans bloqueur = prévenu');
  // Révélation sans joueur : annotée sur la carte responsable, sans camp.
  const rv = tlOf(["Me's turn 1 has begun.", 'Me played Entwine Lightning', '👁️‍🗨️Lightning Press is revealed', 'Opp took 3 damage']);
  assert(rv.some(x => x.stage.reveals && x.stage.reveals.indexOf('Lightning Press') >= 0), 'Table : « X is revealed » annoté sur la carte');
  // Suffixe « R » de l'arme double : jamais affiché.
  const rr = BR.buildTimeline({ myName: 'Me', oppName: 'Opp', players: { me: { hero: 'A', equipment: {} }, opp: { hero: 'B', equipment: { weaponR: { name: 'Orbitoclast', rawName: 'Orbitoclast R' } } } },
    lifeSeries: { me: [40], opp: [40] }, turns: [{ player: 'Opp', label: 'Opp — Tour 1', turnNumber: 1, hand: [], arsenal: [], field: { me: [], opp: ['Orbitoclast R'] }, grave: { me: [], opp: ['Orbitoclast R'] },
      events: [{ type: 'played', player: 'Opp', card: 'Zap', _idx: 1 }] }] }).steps;
  assert(!/ R"/.test(JSON.stringify(rr.map(x => [x.state.oppGrave, x.state.oppTokens]))), 'Table : suffixe « R » jamais affiché');
  // Miroir : libellés de tour distincts par camp.
  const mr = BR.buildTimeline({ myName: 'Me', oppName: 'Opp', players: { me: { hero: 'Oscilio', equipment: {} }, opp: { hero: 'Oscilio', equipment: {} } },
    lifeSeries: { me: [40, 40], opp: [40, 40] }, turns: [
      { player: 'Me', label: 'Me — Tour 1', turnNumber: 1, hand: [], arsenal: [], events: [{ type: 'played', player: 'Me', card: 'Zap', _idx: 1 }] },
      { player: 'Opp', label: 'Opp — Tour 1', turnNumber: 1, hand: [], arsenal: [], events: [{ type: 'played', player: 'Opp', card: 'Zip', _idx: 2 }] }] }).steps;
  const lbls = Array.from(new Set(mr.map(x => x.turn)));
  eq(lbls.length, 2, 'Table miroir : les tours des deux camps ne sont plus fusionnés');
  // Jarl Vetreiði == Jarl Vetreidi (pas de fausse transformation).
  eq(Parser.normName('Jarl Vetreiði'), Parser.normName('Jarl Vetreidi'), 'normName : ð = d');
})();

// ---------- Lot 2 de l'audit : Déroulé ----------
console.log('Audit lot 2 (Déroulé) —');
(function () {
  const RP = require('../js/replay.js');
  RP._setTestContext(Parser, 'Me', []);
  // Réaction d'attaque après le blocage : même passe d'armes (plus de « Bloqué · 0 » + fausse attaque).
  const t = { player: 'Me', side: 'me', turnNumber: 1, chain: [{ card: 'Snatch', power: 7 }], events: [
    { type: 'played', player: 'Me', card: 'Snatch' }, { type: 'blocked', player: 'Opp', cards: ['Sink Below'] },
    { type: 'played', player: 'Me', card: 'Pound for Pound' }, { type: 'combatResult', hit: true, amount: 3 }, { type: 'chainLinkResolved' }] };
  const g = RP.groupTurn(t, 'Me', 'Opp');
  eq(g.exchanges.length, 1, 'Déroulé : réaction d\'attaque dans la même passe');
  eq(g.exchanges[0].pumps.map(p => p.card).join('|') + '|' + g.exchanges[0].result.amount, 'Pound for Pound|3', 'Déroulé : réaction rattachée, résultat sur la passe bloquée');
  // Nouvelle attaque connue de la chaîne : nouvelle passe.
  const t2 = { player: 'Me', side: 'me', turnNumber: 1, chain: [{ card: 'Snatch' }, { card: 'Zap' }], events: [
    { type: 'played', player: 'Me', card: 'Snatch' }, { type: 'combatResult', hit: true, amount: 4 }, { type: 'chainLinkResolved' },
    { type: 'played', player: 'Me', card: 'Zap' }, { type: 'combatResult', hit: false }] };
  eq(RP.groupTurn(t2, 'Me', 'Opp').exchanges.length, 2, 'Déroulé : deux attaques = deux passes');
  // Durée : jamais « 0 s » inventé (une seule action horodatée).
  const raw = "=== Talishar game 97 — test ===\n\nMe's turn 1 has begun.\nMe played Snatch\n\n=== META ===\nme: Me\nopp: Opp\n\n=== TIMESTAMPS ===\n[1] 1700000000\n";
  const r = Parser.parse(raw);
  eq(r.turns.find(x => x.turnNumber === 1).durationSec, null, 'Déroulé : pas de durée mesurée → null (pas « 0 s »)');
})();

// ---------- Lot 5 de l'audit (statistiques) ----------
console.log('Audit lot 5 (statistiques) —');
(function () {
  const D = require('../js/dashboard.js');
  // Tendance = moyenne glissante sur 20 parties décidées (le cumul s'aplatissait).
  const items = [];
  for (let i = 0; i < 40; i++) items.push({ date: '2026-01-01', o: i < 20 });   // 20 V puis 20 D
  items.splice(5, 0, { date: '2026-01-01', o: null });                          // non décidée : ignorée
  const t = D.rollingTrend(items, 20);
  eq(t.length, 40, 'tendance glissante : un point par partie décidée');
  eq(t[0].window, 1, 'tendance glissante : fenêtre partielle au début');
  eq(t[19].winrate, 100, 'tendance glissante : 20 V → 100 %');
  eq(t[29].winrate, 50, 'tendance glissante : 10 V + 10 D dans la fenêtre → 50 %');
  eq(t[39].winrate, 0, 'tendance glissante : 20 dernières perdues → 0 % (le cumul afficherait 50 %)');
  eq(t[39].window, 20, 'tendance glissante : fenêtre plafonnée à 20');
  eq(t[39].n, 40, 'tendance glissante : n = rang de la partie décidée');
  // Matchups : le plus joué d'abord, puis winrate ; tri « winrate » conservé.
  const rows = [
    { hero: 'Solo', games: 1, decided: 1, winrate: 100 },
    { hero: 'Jarl', games: 31, decided: 31, winrate: 55 },
    { hero: 'Boltyn', games: 31, decided: 30, winrate: 60 },
    { hero: 'Nuu', games: 5, decided: 5, winrate: 20 }
  ];
  eq(D.sortMatchups(rows, 'games').map(r => r.hero).join(','), 'Jarl,Boltyn,Nuu,Solo', 'matchups : triés par nombre de parties');
  eq(D.sortMatchups(rows, 'winrate').map(r => r.hero).join(','), 'Solo,Boltyn,Jarl,Nuu', 'matchups : tri par winrate disponible');
  eq(rows[0].hero, 'Solo', 'matchups : le tri ne modifie pas le tableau source');
  // Formats lisibles ; code inconnu affiché tel quel.
  eq(D.formatLabel('cc'), 'Classic Constructed', 'format : cc');
  eq(D.formatLabel('compcc'), 'CC compétitif', 'format : compcc');
  eq(D.formatLabel('futuresage'), 'Silver Age futur', 'format : futuresage');
  eq(D.formatLabel('SAGE'), 'Silver Age', 'format : insensible à la casse');
  eq(D.formatLabel('nouveauformat'), 'nouveauformat', 'format : code inconnu tel quel');
  eq(D.formatLabel(null), '', 'format : absent → vide');
  // Parties mal analysées : hors stats mais listées avec leur raison.
  const ok = { gameId: '1', record: { players: { me: { hero: 'A' }, opp: { hero: 'B' } }, endStats: { winner: 'me' }, health: { ok: true, issues: [] } } };
  const bad = { gameId: '2', record: { players: { me: { hero: 'A' }, opp: { hero: '?' } }, health: { ok: false, issues: ['Joueurs non résolus.'] } } };
  const A = D.aggregate([ok, bad], { includeAI: true });
  eq(A.global.games, 1, 'parties exclues : hors statistiques');
  eq(A.excluded.length, 1, 'parties exclues : listées à part');
  eq(A.excluded[0].gameId, '2', 'parties exclues : identifiant');
  eq(A.excluded[0].issues[0], 'Joueurs non résolus.', 'parties exclues : raison (health.issues)');
  assert(A.excluded[0].entry === bad, 'parties exclues : entrée d\'origine (pour l\'ouvrir)');
  eq(A.trendWindow, 20, 'tendance : fenêtre exposée (20)');
})();

// ---------- Synchro Table ↔ Déroulé (audit lot 5) ----------
(function () {
  const g = Parser.parse(raw);
  const tl = BR.buildTimeline(g).steps;
  assert(tl.length > 0 && tl.every(s => typeof s.ti === 'number'), 'Table : chaque étape porte son index de tour (ti)');
  let mono = true; for (let k = 1; k < tl.length; k++) if (tl[k].ti < tl[k - 1].ti) mono = false;
  assert(mono, 'Table : index de tour croissant le long de la timeline');
  const last = g.turns.length - 1;
  const k = BR.startStepForTurn(tl, last);
  eq(tl[k].ti, last, 'Table : startStepForTurn → 1ʳᵉ étape du dernier tour');
  assert(k === 0 || tl[k - 1].ti < last, 'Table : startStepForTurn → pas une étape au milieu du tour');
  eq(BR.startStepForTurn(tl, 0), 0, 'Table : tour 0 → début de partie');
  eq(BR.startStepForTurn(tl, 9999), tl.length - 1, 'Table : tour hors bornes → dernière étape');
})();

// ---------- Export léger (logs bruts seuls) : aller-retour sans perte (audit lot 5) ----------
(function () {
  const DBL = require('../js/db.js').FabDB;
  const P2 = require('../talishar-parser.js');
  const mk = (txt, extra) => { const r = P2.parse(txt); const e = DBL.slimEntry(Object.assign(DBL.normalizeImport([{ record: r, raw: txt }])[0], extra || {})); e.raw = txt; return e; };
  const a = mk(raw, { tags: ['tournoi', 'test'], favorite: true, metaUpdatedAt: '2026-11-01T10:00:00.000Z' });
  // Héros complété depuis le compte (parseur muet) : doit survivre au réimport.
  const b = mk(raw.replace(/908070/g, '908071'));
  b.record.players.opp.hero = 'Héros du compte'; const realOpp = P2.parse(raw).players.opp.hero;
  // Pseudo choisi à la main (vieux log sans META) : doit survivre aussi.
  const noMeta = raw.replace(/=== META ===[\s\S]*?(?=\n=== |$)/, '').replace(/908070/g, '908072');
  const c0 = P2.parse(noMeta);
  const c = mk(noMeta);
  const pick = c0.playersList && c0.playersList[1];
  const old = { gameId: 'old1', record: { players: { me: { hero: 'X' }, opp: { hero: 'Y' } } }, hasRaw: false };   // sans log brut
  const lib = [a, b, c, old];
  const light = DBL.buildLightExport(lib);
  eq(light.kind, 'library-raw', 'export léger : type');
  assert(light.games.slice(0, 3).every(g => !g.record && g.raw), 'export léger : pas de record, log brut gardé');
  const json = JSON.stringify(light);
  assert(json.length < JSON.stringify(DBL.buildExport(lib)).length * 0.8, 'export léger : nettement plus petit que l\'export complet');
  const back = DBL.normalizeImport(JSON.parse(json));
  eq(back.length, 4, 'export léger : toutes les parties reviennent');
  // Seul l'horodatage du parsing (record.source.parsedAt) peut différer.
  const strip = e => { const x = JSON.parse(JSON.stringify(DBL.slimEntry(e))); delete x.savedAt; delete x.hasRaw; if (x.record && x.record.source) delete x.record.source.parsedAt; return JSON.stringify(x); };
  assert(strip(back[0]) === strip(a), 'export léger : partie identique après réimport (record + tags + favori)');
  eq(back[0].raw, raw, 'export léger : log brut intact');
  eq(back[1].record.players.opp.hero, realOpp || 'Héros du compte', 'export léger : héros lu par le parseur conservé');
  eq(back[1].gameId, '908071', 'export léger : identifiant conservé');
  eq(back[3].gameId, 'old1', 'export léger : partie sans log brut exportée entière');
  // Vieux log sans META : le parseur prend le 1er joueur ; l'utilisateur avait choisi Bob.
  const t = "=== Talishar game 977 — test ===\n\nAlice's turn 1 has begun.\nAlice played Snatch\nBob's turn 2 has begun.\nBob played Zap\n";
  const rb = P2.parse(t);
  eq(rb.myName, 'Alice', 'export léger : (pré-requis) le parseur choisit Alice par défaut');
  const chosen = DBL.entryFromRaw({ gameId: '977', raw: t, hint: { me: 'Bob' } });
  const again = DBL.normalizeImport(JSON.parse(JSON.stringify(DBL.buildLightExport([Object.assign(chosen, { raw: t })]))))[0];
  eq(again.record.myName, 'Bob', 'export léger : pseudo choisi à la main conservé');
  eq(again.record.oppName, 'Alice', 'export léger : adversaire recalculé');
  eq(again.record.turns.find(x => x.player === 'Bob').side, 'me', 'export léger : tours réattribués au bon camp');
})();

// ---------- Bilan ----------
replayGrabberTests().catch(e => { failed++; console.error('  ✗ replay grabber : ' + e.stack); })
  .then(() => heroImageTests()).catch(e => { failed++; console.error('  ✗ images héros : ' + e.stack); })
  .then(() => cardImageTests()).catch(e => { failed++; console.error('  ✗ images cartes : ' + e.stack); })
  .then(() => cloudSyncTests()).catch(e => { failed++; console.error('  ✗ compte : ' + e.stack); }).then(() => {
  console.log('\n' + passed + ' assertions OK, ' + failed + ' échec(s).');
  process.exit(failed ? 1 : 0);
});

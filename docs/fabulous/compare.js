// Compare, état par état, la vue produite par le moteur de Fabulous (replay_convert.php)
// avec ce que js/replaybundle.js (Fab-replay) lit du même gamestate.
// Usage : node compare.js <replaybundle.js> <paquet.json> <sortie.jsonl> <TalisharIndex.json>
const fs = require('fs');
const [, , rbPath, bundlePath, jsonlPath, indexPath] = process.argv;
const RB = require(rbPath);
const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
const rows = fs.readFileSync(jsonlPath, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const catalogue = new Set(JSON.parse(fs.readFileSync(indexPath, 'utf8')).cards.map(c => c.id));

const d = RB.decode(bundle);
const me = d.playerID, opp = me === 1 ? 2 : 1;
// États pas à pas : k réel → décodé.
const ks = Object.keys(bundle.files).map(f => /^replayState_(\d+)\.txt$/.exec(f)).filter(Boolean).map(m => +m[1]).sort((a, b) => a - b);
const byK = {}; ks.forEach((k, i) => { byK[k] = d.state(i); });

const ids = arr => (arr || []).map(c => c.cardNumber).filter(x => x && x !== 'CardBack').sort().join(',');
const mine = arr => arr.map(c => c.id).sort().join(',');
const checks = {}, diffs = [];
function check(name, k, a, b) {
  checks[name] = checks[name] || { ok: 0, ko: 0 };
  if (String(a) === String(b)) checks[name].ok++;
  else { checks[name].ko++; if (diffs.length < 15) diffs.push(`#${k} ${name} : moteur=${a} | replaybundle=${b}`); }
}
const seen = new Set(); let errors = 0, ms = 0;
for (const r of rows) {
  if (r.error) { errors++; diffs.push(`#${r.k} ERREUR ${r.error}`); continue; }
  ms += r.ms;
  const s = r.state, st = byK[r.k];
  if (!st) continue;
  const P = st.players[me], O = st.players[opp];
  check('PV moi', r.k, s.playerHealth, st.life[me]);
  check('PV adv', r.k, s.opponentHealth, st.life[opp]);
  check('main moi', r.k, ids(s.playerHand), mine(P.hand));
  check('main adv (révélée)', r.k, ids(s.opponentHand), mine(O.hand));
  check('arsenal moi', r.k, ids(s.playerArse), mine(P.arsenal));
  check('arsenal adv', r.k, ids(s.opponentArse), mine(O.arsenal));
  check('deck moi', r.k, s.playerDeckCount, P.deckCount);
  check('deck adv', r.k, s.opponentDeckCount, O.deckCount);
  check('cimetière moi', r.k, (s.playerDiscard || []).length, P.discard.length);
  check('cimetière adv', r.k, (s.opponentDiscard || []).length, O.discard.length);
  check('pitch moi', r.k, ids(s.playerPitch), mine(P.pitch));
  check('banni moi', r.k, (s.playerBanish || []).length, P.banish.length);
  check('soul moi', r.k, s.playerSoulCount, P.soul.length);
  check('tour', r.k, r.mainPlayer + '#' + r.turn, st.mainPlayer + '#' + st.turn);
  // Toutes les cartes affichées par la vue → couverture du catalogue de Fabulous.
  JSON.stringify(s, (key, v) => { if (key === 'cardNumber' && typeof v === 'string') seen.add(v.split(',')[0]); return v; });
}
seen.delete('CardBack'); seen.delete('');
const missing = [...seen].filter(id => !catalogue.has(id)).sort();
console.log(`${rows.length} états, ${errors} erreurs, ${(ms / Math.max(rows.length, 1)).toFixed(2)} ms/état`);
for (const [k, v] of Object.entries(checks)) console.log(`  ${k.padEnd(20)} ${v.ok} ok, ${v.ko} écarts`);
console.log(`  cartes distinctes vues : ${seen.size}, hors catalogue Fabulous : ${missing.length}${missing.length ? ' → ' + missing.join(', ') : ''}`);
diffs.forEach(x => console.log('  ' + x));

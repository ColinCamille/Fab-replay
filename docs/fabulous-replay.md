# Replays Fab-replay dans Fabulous — test de compatibilité et contrat

Objectif : rejouer dans le client Unity de **Fabulous** (plateau 3D) les parties que Fab-replay
capte sur Talishar, à la place de la vue « Table » de Fab-replay. Fab-replay garde ses
replays et ouvre Fabulous avec un lien ; Fabulous convertit et affiche.

## 1. Résultat du test (02/12/2026)

Moteur : Talishar `b36b6abffe2871fe79d0312db2db1f9e24725b66` (celui de Fabulous) + `offline-db.php` /
`configure_offline.php` du pont, PHP 8.3, Linux. Trois vraies parties (replays envoyés par le
grabber de Fab-replay le 01-02/12/2026, sur le Talishar actuel) :

| Partie | Format | Siège | États | Erreurs | Écarts | Conversion | Sortie gzip |
|---|---|---|---|---|---|---|---|
| 3379654 | sage | 2 | 136 | 0 | 0 | 0,2 s | 28 Ko |
| 3393501 | sage | 1 | 291 | 0 | 0 | 0,3 s | 51 Ko |
| 3380813 | futurecc (Arakni, transformations) | 1 | 538 | 0 | 0 | 0,7 s | 121 Ko |

« Écarts » : à chaque état, PV, mains (dont la main adverse révélée), arsenaux, decks,
cimetières, pitch, banni, soul et tour/joueur actif lus par le moteur comparés à ceux que
lit `js/replaybundle.js` (décodeur indépendant de Fab-replay). Toutes les cartes affichées
sont dans le catalogue de Fabulous (`TalisharIndex.json`) ; seuls manquent les pseudo-cartes
de couche (`ATTACKSTEP`, `DEFENDSTEP`, `RESOLUTIONSTEP`, `FINALIZECHAINLINK`, `ENDPHASE`,
`ENDTURN`), que le client voit déjà en partie normale. Chaîne de combat présente
(`activeChainLink`, `combatChainLinks`) ; `FabulousAttachChainIdentities`,
`FabulousActiveAttackEffects` et `FabulousPastChainLinks` fonctionnent sur ces états.

**Verdict : compatible.** À refaire à chaque mise à jour du moteur épinglé ou si Talishar
change son format (scripts ci-dessous).

## 2. Ce que contient un replay Fab-replay

Paquet JSON (gzip sur le stockage) :

```
{ format: 'talishar-replay-bundle', version: 1,
  playerID: 1|2,              // place du propriétaire du replay → le siège à afficher en bas
  talisharGameId, startedAt,  // facultatifs
  meta: { gameGUID, p1HeroCardId, p2HeroCardId, p1HeroName, p2HeroName,
          p1DisplayName, p2DisplayName, format, savedByPlayerID, stateCount, … },
  files: {
    'replayState_<k>.txt'        // gamestate COMPLET après chaque action, k croissant (trous possibles)
    'turn_<P>-<N>_Gamestate.txt' // état au début du tour N du joueur P
    'origGamestate.txt', 'replayLog.txt' (journal HTML de la partie),
    'commandfile.txt' (commandes jouées), 'replayMetadata.json', 'replayFormat.json', …
  } }
```

Les gamestates sont ceux du serveur Talishar (`ParseGamestate.php`) : les écrire dans
`Games/<id>/gamestate.txt` (fins de ligne `\r\n`) et dans le cache (`WriteGamestateCache`).

## 3. Conversion (côté Fabulous)

Prototype : [`docs/fabulous/replay_convert.php`](fabulous/replay_convert.php).

```
php replay_convert.php <backend Talishar> <paquet.json> 0 <sortie.jsonl> <Tools/TalisharBridge>
```

Points clés :
- **Un seul processus PHP** pour toute la partie (≈ 1 ms par état), pas un par état.
- **Mode replay** de Talishar : `BuildGameStateResponse(..., $cacheSnapshot)` avec la case 9 du
  cache à `1` → main et arsenal adverses révélés, pas de contrôle de clé d'authentification.
- **Point de vue** = `playerID` du paquet : les champs `player*` sont le propriétaire du replay
  (il peut être joueur 2).
- Chaque ligne de sortie : `{ k, state, currentPlayer, mainPlayer, phase, stage, turn, winner }`,
  soit les champs de `FabulousSnapshot()` qui viennent du gamestate.
- **Non reconstitués** (fichiers de session d'une partie en direct) : `plays`, `log`, `trace`,
  `presentations`, `turnStats`, `instantWindows`. Pistes : `log` depuis `replayLog.txt`,
  `plays` depuis `commandfile.txt` ou les différences entre états successifs.
- Résultat à garder en cache (clé `meta.gameGUID` + `playerID` : si deux amis ont joué
  ensemble, la même partie a deux replays, un par siège).

Vérification : [`docs/fabulous/compare.js`](fabulous/compare.js)
(`node compare.js js/replaybundle.js <paquet.json> <sortie.jsonl> <TalisharIndex.json>`).

## 4. Mode Replay dans Unity (côté Fabulous)

- Source d'états préparés à la place de `TalisharRuntime.Request` (aucun moteur, aucun bot).
- Barre de lecture : action suivante / précédente, tour suivant / précédent, lecture auto et vitesse.
- Reculer = appliquer l'état cible sans animation (comme l'Undo).
- Deux mains visibles ; tout ce qui envoie une commande désactivé (actions, Concede, stats de profil).
- Mobile : idéalement une version « visionneuse » allégée (sans intro, musique, menus) et mise en cache.

## 5. Lien depuis Fab-replay (à brancher quand le mode Replay existe)

Bouton « Ouvrir dans Fabulous » sur les parties qui ont un replay (les miennes et celles
d'un ami accepté) :

```
https://fabulous.zupgames.com/?replay=<URL signée encodée>
```

- `<URL signée>` : lien Supabase Storage (`…supabase.co/storage/v1/object/sign/replays/…`)
  valable **10 minutes**, vers le seul paquet gzip de la partie (format §2).
- Fabulous télécharge le paquet (Worker ou client : le stockage Supabase accepte le CORS),
  le convertit, le met en cache, puis lance le mode Replay.
- Rien d'autre ne sort du compte Fab-replay.

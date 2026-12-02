<?php
// PROTOTYPE — replay officiel Talishar (paquet Fab-replay) → états affichables par Fabulous.
// Voir docs/fabulous-replay.md. Testé avec le moteur épinglé de Fabulous (Talishar b36b6ab).
//
// Usage : php replay_convert.php <backend Talishar> <paquet.json> <siège 0|1|2> <sortie.jsonl> [<dossier TalisharBridge>]
//   siège 0 = celui du paquet (`playerID` : la place du propriétaire du replay).
//   Sortie : une ligne JSON par état pas à pas (replayState_<k>.txt), dans l'ordre :
//   { k, ms, state, currentPlayer, mainPlayer, phase, stage, turn, winner } ou { k, error }.
//   `state` = BuildGameStateResponse du point de vue du siège, en MODE REPLAY (cache[9] = 1) :
//   main et arsenal adverses révélés. Avec le dossier TalisharBridge, ajoute aussi les
//   compléments Fabulous qui ne dépendent que du gamestate (chaîne, effets actifs, liens passés).
// Un SEUL processus PHP pour toute la partie (≈ 1 ms par état) : chaque état est chargé dans
// le cache du moteur, ré-analysé (ParseGamestate) puis projeté.
error_reporting(E_ERROR | E_PARSE);
ini_set('display_errors', '0');
ini_set('memory_limit', '1G');
[$_, $backend, $bundlePath, $seat, $outPath] = $argv;
$bridge = $argv[5] ?? '';
$bundle = json_decode(file_get_contents($bundlePath), true, 512, JSON_THROW_ON_ERROR);
$seat = intval($seat) ?: intval($bundle['playerID'] ?? ($bundle['meta']['savedByPlayerID'] ?? 0));
if (!in_array($seat, [1, 2], true)) throw new Exception('Siège inconnu');
chdir($backend);
$_SERVER['HTTP_HOST'] = 'localhost'; $_SERVER['REMOTE_ADDR'] = '127.0.0.1'; $_SERVER['REQUEST_METHOD'] = 'POST';
$_SERVER['REQUEST_URI'] = '/fabulous-replay';
$gameName = '87654321';
$playerID = $seat;
@mkdir("Games/$gameName", 0700, true);
$lines = ['1','2','4','open','0','1','1','fabulous1','fabulous2','You','Opponent','-','-','Fabulous replay','127.0.0.1','0','0','','','0','0','127.0.0.1','','[]','[]','','','','','','','1','1','{}','{}','0','0','fabulous-local','[]','[]','[]','[]','You','Opponent','1','1',''];
file_put_contents("Games/$gameName/GameFile.txt", implode("\r\n", $lines) . "\r\n");
file_put_contents("Games/$gameName/gamelog.txt", '');

// États pas à pas dans l'ordre.
$steps = [];
foreach ($bundle['files'] as $name => $text) if (preg_match('/^replayState_(\d+)\.txt$/', $name, $m)) $steps[intval($m[1])] = $name;
ksort($steps);

include_once 'Libraries/SHMOPLibraries.php';
$norm = fn($t) => str_replace("\n", "\r\n", str_replace("\r\n", "\n", $t));
$first = $norm($bundle['files'][reset($steps)]);
file_put_contents("Games/$gameName/gamestate.txt", $first);
WriteCache($gameName, '0!0!0!0!0!0!0!0!0!1!0!0!0!0!0!0!0');
WriteGamestateCache($gameName, $first);

include 'WriteLog.php'; include 'GameLogic.php'; include 'GameTerms.php';
include 'Libraries/StatFunctions.php'; include 'Libraries/UILibraries.php'; include 'Libraries/PlayerSettings.php';
include 'Libraries/NetworkingLibraries.php'; include 'AI/CombatDummy.php'; include 'Libraries/HTTPLibraries.php';
include_once 'includes/dbh.inc.php'; include_once 'includes/functions.inc.php';
include 'ParseGamestate.php';
include_once 'Assets/patreon-php-master/src/PatreonDictionary.php';
include_once 'Assets/MetafyDictionary.php';
include_once 'includes/MetafyHelper.php';
include_once 'Libraries/FriendLibraries.php';
include_once 'BuildPlayerInputPopup.php';
include_once 'BuildGameState.php';
// Compléments Fabulous qui ne dépendent que du gamestate (pas des fichiers de session).
$bridge = $argv[5] ?? '';
if ($bridge) { include_once $bridge . '/chain.php'; include_once $bridge . '/active_effects.php'; }

$cache = explode('!', '0!0!0!0!0!0!0!0!0!1!0!0!0!0!0!0!0');   // index 9 = replay
$out = fopen($outPath, 'w');
$t0 = microtime(true); $errors = 0; $n = 0;
foreach ($steps as $k => $name) {
  $text = $norm($bundle['files'][$name]);
  file_put_contents("Games/$gameName/gamestate.txt", $text);
  WriteGamestateCache($gameName, $text);
  $t = microtime(true);
  try {
    ParseGamestate(false);
    $playerID = $seat;
    $r = BuildGameStateResponse($gameName, $seat, '', [], false, false, $cache, false);
    if (!is_object($r)) throw new Exception('réponse non objet : ' . substr(strval($r), 0, 200));
    if ($bridge) {
      FabulousAttachChainIdentities($r);
      $r->fabulousAttackEffects = FabulousActiveAttackEffects($r);
      $r->fabulousPastChainLinks = FabulousPastChainLinks();
    }
    $row = ['k' => $k, 'ms' => round((microtime(true) - $t) * 1000, 1), 'state' => $r,
      'currentPlayer' => $currentPlayer, 'mainPlayer' => $mainPlayer, 'phase' => $turn[0] ?? '', 'stage' => $layers[0] ?? '', 'turn' => $currentTurn, 'winner' => intval($winner)];
  } catch (Throwable $e) {
    $errors++;
    $row = ['k' => $k, 'error' => $e->getMessage() . ' @' . basename($e->getFile()) . ':' . $e->getLine()];
  }
  fwrite($out, json_encode($row, JSON_INVALID_UTF8_SUBSTITUTE) . "\n");
  $n++;
}
fclose($out);
fwrite(STDERR, sprintf("%d états, %d erreurs, %.1f s\n", $n, $errors, microtime(true) - $t0));

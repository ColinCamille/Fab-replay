// ============================================================
// Edge Function « game-read » — lecture SEULE des parties d'un joueur.
// ------------------------------------------------------------
// Pour les sessions Claude (skill fab-game-review) : évite execute_sql
// (qui peut écrire) et ses confirmations. Authentification par jeton
// (en-tête `x-read-token`) comparé au SHA-256 stocké dans game_read_tokens ;
// on ne renvoie QUE les parties du user_id associé au jeton.
//
//   GET ?game_id=2577664 (ou GUID)       → log brut (text/plain) ; si la partie
//        a un replay officiel (table `replays`), bloc `=== REPLAY SUMMARY ===`
//        ajouté à la fin (résumé compact tiré de js/replaybundle.js : état des
//        deux camps à chaque tour, info cachée comprise, puis une ligne par
//        action). Options : replay=0 (sans), deck=N (dessus du deck, défaut 5),
//        replay=raw (le paquet de replay brut, gzip, au lieu du log).
//   GET ?hero=boltyn&opp=marlynn&limit=5 → liste JSON (plus récentes d'abord,
//        champ has_replay)
//
// Déploiement : verify_jwt = false (c'est le jeton qui authentifie).
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
// Décodeur des replays partagé avec l'app (UMD : s'expose sur self.ReplayBundle).
import "../../../js/replaybundle.js";
// deno-lint-ignore no-explicit-any
const RB = (globalThis as any).ReplayBundle;

const MAX_JSON = 120 * 1024 * 1024;   // même garde-fou qu'ingest-replay

async function gunzipText(blob: Blob): Promise<string> {
  const reader = blob.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_JSON) { await reader.cancel(); throw new Error("replay trop gros"); }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return new TextDecoder().decode(out);
}

// Résumé du replay rattaché à la partie ('' s'il n'y en a pas). Une erreur de
// lecture ne casse jamais la réponse : le log brut reste la source de vérité.
// deno-lint-ignore no-explicit-any
async function replaySummary(sb: any, userId: string, gameId: string, deckTop: number): Promise<string> {
  const { data: rp } = await sb.from("replays").select("storage_path")
    .eq("user_id", userId).eq("game_id", gameId)
    .order("ended_at", { ascending: false }).limit(1).maybeSingle();
  if (!rp) return "";
  try {
    const { data: blob, error } = await sb.storage.from("replays").download(rp.storage_path);
    if (error || !blob) throw new Error(error?.message || "fichier absent");
    return RB.summaryText(JSON.parse(await gunzipText(blob)), { deckTop });
  } catch (e) {
    return "=== REPLAY SUMMARY ===\n# Replay présent mais illisible : " + (e as Error).message + "\n";
  }
}

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Échappe les jokers LIKE (% _ \) d'un filtre utilisateur.
const likeEsc = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

Deno.serve(async (req: Request) => {
  if (req.method !== "GET") return json({ error: "method not allowed" }, 405);
  const token = req.headers.get("x-read-token") || "";
  if (token.length < 32) return json({ error: "unauthorized" }, 401);

  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const hash = await sha256(token);
  const { data: tok } = await sb.from("game_read_tokens")
    .select("user_id").eq("token_hash", hash).maybeSingle();
  if (!tok) return json({ error: "unauthorized" }, 401);
  await sb.from("game_read_tokens")
    .update({ last_used_at: new Date().toISOString() }).eq("token_hash", hash);

  const url = new URL(req.url);
  const gameId = url.searchParams.get("game_id");

  if (gameId) {
    // N° Talishar, ou GUID d'une partie créée depuis son replay sans n° connu (cf. Cloud.isCloudGameId).
    if (!/^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|h[0-9a-f]{32})$/.test(gameId)) {
      return json({ error: "invalid game_id" }, 400);
    }
    const { data, error } = await sb.from("games").select("raw")
      .eq("user_id", tok.user_id).eq("game_id", gameId).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!data) return json({ error: "not found" }, 404);
    // replay=raw : le paquet de replay brut (gzip, tel que stocké) — pour tester
    // des outils externes (ex. visionneuse Fabulous) sur de vraies parties.
    if (url.searchParams.get("replay") === "raw") {
      const { data: rp } = await sb.from("replays").select("storage_path")
        .eq("user_id", tok.user_id).eq("game_id", gameId)
        .order("ended_at", { ascending: false }).limit(1).maybeSingle();
      if (!rp) return json({ error: "no replay" }, 404);
      const { data: blob, error: dlErr } = await sb.storage.from("replays").download(rp.storage_path);
      if (dlErr || !blob) return json({ error: dlErr?.message || "fichier absent" }, 500);
      return new Response(blob, { headers: { "content-type": "application/gzip" } });
    }
    let body = data.raw as string;
    if (url.searchParams.get("replay") !== "0") {
      const deck = Math.min(Math.max(Number(url.searchParams.get("deck") ?? 5) || 0, 0), 20);
      const sum = await replaySummary(sb, tok.user_id, gameId, deck);
      if (sum) body = body.replace(/\s*$/, "\n\n") + sum;
    }
    return new Response(body, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }

  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 10, 1), 50);
  let q = sb.from("games")
    .select("game_id, my_hero, opp_hero, format, captured_at")
    .eq("user_id", tok.user_id)
    .order("captured_at", { ascending: false })
    .limit(limit);
  const hero = url.searchParams.get("hero");
  const opp = url.searchParams.get("opp");
  if (hero) q = q.ilike("my_hero", `%${likeEsc(hero)}%`);
  if (opp) q = q.ilike("opp_hero", `%${likeEsc(opp)}%`);
  const { data, error } = await q;
  if (error) return json({ error: error.message }, 500);
  const ids = (data || []).map((g: { game_id: string }) => g.game_id);
  const withReplay = new Set<string>();
  if (ids.length) {
    const { data: rps } = await sb.from("replays").select("game_id")
      .eq("user_id", tok.user_id).in("game_id", ids);
    (rps || []).forEach((r: { game_id: string }) => withReplay.add(String(r.game_id)));
  }
  return json((data || []).map((g: { game_id: string }) => ({ ...g, has_replay: withReplay.has(String(g.game_id)) })));
});

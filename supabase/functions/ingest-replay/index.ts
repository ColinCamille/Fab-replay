// ============================================================
// Edge Function « ingest-replay » — réception des replays officiels.
// ------------------------------------------------------------
// Le grabber de replays (talishar-replay-grabber.user.js) POSTe ici le
// paquet JSON gzip d'une partie (zip officiel Talishar recompressé :
// états complets des deux joueurs à chaque action, journal, actions).
// Authentification : le MÊME code d'appairage que le Log Grabber
// (en-tête x-device-token), validé contre device_tokens (service_role).
//
// La fonction :
//   1. vérifie le paquet (format, fichiers essentiels, tailles bornées) ;
//   2. range le fichier dans le bucket privé `replays`,
//      sous <user_id>/<game_guid>.json.gz (réenvoi = remplacement) ;
//   3. le rattache si possible à la partie déjà captée dans `games`
//      (même joueur, mon héros identique, début de partie Fab-replay
//      dans l'heure qui précède la fin du replay) ;
//   4. enregistre sa fiche dans `replays` (dédup par user_id + game_guid).
//
// Déploiement : « Verify JWT » DÉSACTIVÉ (comme ingest) — le grabber n'a
// pas de session Supabase, c'est le code d'appairage qui authentifie.
// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont injectés par Supabase.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-device-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_GZ = 10 * 1024 * 1024;       // = file_size_limit du bucket `replays`
const MAX_JSON = 120 * 1024 * 1024;    // garde-fou à la décompression
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });
}

async function gunzipLimited(bytes: Uint8Array, max: number): Promise<string> {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Error("paquet trop gros une fois décompressé");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return new TextDecoder().decode(out);
}

// « Arakni, Web of Deceit (arakni_web_of_deceit) » → arakni_web_of_deceit
function heroId(label: string | null): string {
  if (!label) return "";
  const m = /\(([^()]+)\)\s*$/.exec(label);
  return m ? m[1] : label;
}

async function sha256Hex(s: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const deviceToken = (req.headers.get("x-device-token") || "").trim();
  if (!deviceToken) return json({ error: "missing device token" }, 401);

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return json({ error: "empty body" }, 400);
  if (bytes.length > MAX_GZ) return json({ error: "too large" }, 413);

  // 1) Paquet lisible et complet.
  let bundle: any;
  try {
    bundle = JSON.parse(await gunzipLimited(bytes, MAX_JSON));
  } catch {
    return json({ error: "bad bundle" }, 400);
  }
  const files = bundle?.files;
  if (bundle?.format !== "talishar-replay-bundle" || !files || typeof files !== "object") {
    return json({ error: "bad bundle" }, 400);
  }
  if (typeof files["origGamestate.txt"] !== "string" || typeof files["commandfile.txt"] !== "string") {
    return json({ error: "incomplete bundle" }, 400);
  }
  const meta = bundle.meta || {};
  let guid = String(meta.gameGUID || "").toLowerCase();
  if (!UUID.test(guid)) {   // partie sans GUID : identifiant tiré de son contenu
    guid = "h" + (await sha256Hex(files["origGamestate.txt"] + "\n" + files["commandfile.txt"])).slice(0, 32);
  }
  const seat = (v: unknown) => ([1, 2].includes(Number(v)) ? Number(v) : null);
  const playerId = seat(bundle.playerID) ?? seat(meta.savedByPlayerID);
  const endedSec = Number(bundle.endedAt) || Number(meta.savedAt) || null;

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  // 2) Code d'appairage → user_id.
  const { data: dt, error: dtErr } = await admin
    .from("device_tokens").select("user_id").eq("token", deviceToken).maybeSingle();
  if (dtErr) return json({ error: "auth lookup failed" }, 500);
  if (!dt) return json({ error: "invalid device token" }, 401);
  const userId = dt.user_id as string;

  // 3) Fichier dans le bucket privé.
  const path = `${userId}/${guid}.json.gz`;
  const { error: upErr } = await admin.storage.from("replays")
    .upload(path, bytes, { contentType: "application/gzip", upsert: true });
  if (upErr) return json({ error: "storage failed", detail: upErr.message }, 500);

  // 4) Rattachement à la partie captée par le Log Grabber (facultatif).
  let gameId: string | null = null;
  if (endedSec && playerId) {
    const myHero = String(meta[`p${playerId}HeroCardId`] || "");
    const oppHero = String(meta[`p${3 - playerId}HeroCardId`] || "");
    const { data: cands } = await admin.from("games")
      .select("game_id, my_hero, opp_hero")
      .eq("user_id", userId)
      .gte("captured_at", new Date((endedSec - 70 * 60) * 1000).toISOString())
      .lte("captured_at", new Date((endedSec + 5 * 60) * 1000).toISOString());
    const mine = (cands || []).filter((g) => myHero && heroId(g.my_hero) === myHero);
    const both = mine.filter((g) => heroId(g.opp_hero) === oppHero);
    const pick = both.length === 1 ? both[0] : mine.length === 1 ? mine[0] : null;
    if (pick) gameId = String(pick.game_id);
  }

  // 5) Fiche (un réenvoi met à jour ; un rattachement trouvé n'est jamais effacé).
  const row: Record<string, unknown> = {
    user_id: userId,
    game_guid: guid,
    player_id: playerId,
    p1_hero: meta.p1HeroCardId || null,
    p2_hero: meta.p2HeroCardId || null,
    format: meta.format || null,
    ended_at: endedSec ? new Date(endedSec * 1000).toISOString() : null,
    state_count: Number(meta.stateCount) || Object.keys(files).filter((k) => k.startsWith("replayState_")).length,
    size_bytes: bytes.length,
    storage_path: path,
    updated_at: new Date().toISOString(),
  };
  if (gameId) row.game_id = gameId;
  const { error: rowErr } = await admin.from("replays").upsert(row, { onConflict: "user_id,game_guid" });
  if (rowErr) return json({ error: "db failed", detail: rowErr.message }, 500);

  admin.from("device_tokens").update({ last_used_at: new Date().toISOString() })
    .eq("token", deviceToken).then(() => {}, () => {});

  return json({ ok: true, game_guid: guid, game_id: gameId, size: bytes.length });
});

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
//   3. CRÉE la partie dans `games` depuis le replay (raw généré au format du
//      Log Grabber, js/replay2raw.js), sous le n° Talishar relevé par le
//      grabber (sinon le GUID) — ou la rattache à la partie déjà captée par
//      le Log Grabber, dont le journal est alors gardé tel quel ;
//   4. enregistre sa fiche dans `replays` (dédup par user_id + game_guid).
// POST ?reprocess=1 (corps vide) : rattrape les replays stockés sans partie.
//
// Déploiement : « Verify JWT » DÉSACTIVÉ (comme ingest) — le grabber n'a
// pas de session Supabase, c'est le code d'appairage qui authentifie.
// SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont injectés par Supabase.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
// Modules partagés avec l'app (UMD : s'exposent sur self.*), dans cet ordre.
import "../../../js/replaybundle.js";
import "../../../js/replay2raw.js";

const R2 = (globalThis as any).Replay2Raw;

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

// Partie `games` du replay. Le replay remplace le Log Grabber : sans partie
// correspondante, on la CRÉE (raw généré au format du Log Grabber, cf.
// js/replay2raw.js). Clé = n° Talishar relevé par le grabber pendant la partie
// (`talisharGameId`), sinon le GUID. Une partie captée par le Log Grabber garde
// son journal (on ne fait que la rattacher) ; une partie générée est regénérée.
async function attachGame(
  admin: any, userId: string, bundle: any, guid: string, playerId: number | null, endedSec: number | null,
): Promise<{ gameId: string | null; created: boolean }> {
  const meta = bundle.meta || {};
  const tid = /^\d+$/.test(String(bundle.talisharGameId ?? "")) ? String(bundle.talisharGameId) : null;
  const one = async (id: string) => (await admin.from("games").select("game_id, raw, meta")
    .eq("user_id", userId).eq("game_id", id).maybeSingle()).data;

  let existing: any = tid ? await one(tid) : null;
  let carriedMeta: unknown = null;
  if (!existing) {
    const byGuid = await one(guid);   // créée plus tôt sans n° (ancien grabber, rattrapage)
    if (byGuid && tid && R2.isGenerated(byGuid.raw)) {
      carriedMeta = byGuid.meta;        // tags/favori suivent la partie sous son vrai n°
      await admin.from("games").delete().eq("user_id", userId).eq("game_id", guid);
    } else if (byGuid) existing = byGuid;
  }
  // Sans n° : partie captée par le Log Grabber (même joueur, mon héros, début dans l'heure).
  if (!existing && !tid && endedSec && playerId) {
    const myHero = String(meta[`p${playerId}HeroCardId`] || "");
    const oppHero = String(meta[`p${3 - playerId}HeroCardId`] || "");
    const { data: cands } = await admin.from("games")
      .select("game_id, raw, my_hero, opp_hero")
      .eq("user_id", userId)
      .gte("captured_at", new Date((endedSec - 70 * 60) * 1000).toISOString())
      .lte("captured_at", new Date((endedSec + 5 * 60) * 1000).toISOString());
    const mine = (cands || []).filter((g: any) => myHero && heroId(g.my_hero) === myHero);
    const both = mine.filter((g: any) => heroId(g.opp_hero) === oppHero);
    existing = both.length === 1 ? both[0] : mine.length === 1 ? mine[0] : null;
  }
  if (existing && !R2.isGenerated(existing.raw)) return { gameId: String(existing.game_id), created: false };

  const conv = R2.convert(bundle, {
    gameId: existing ? String(existing.game_id) : (tid || guid),
    startedAt: Number(bundle.startedAt) || null,
  });
  const row: Record<string, unknown> = {
    user_id: userId, game_id: conv.game_id, raw: conv.raw, my_hero: conv.my_hero,
    opp_hero: conv.opp_hero, format: conv.format, captured_at: conv.captured_at,
  };
  if (carriedMeta) row.meta = carriedMeta;
  const { error } = await admin.from("games").upsert(row, { onConflict: "user_id,game_id" });
  if (error) throw new Error("games: " + error.message);
  return { gameId: conv.game_id, created: !existing };
}

// Rattrapage : replays déjà stockés sans partie (game_id null) → partie créée.
async function reprocess(admin: any, userId: string): Promise<Response> {
  const { data: rows, error } = await admin.from("replays")
    .select("game_guid, player_id, ended_at, storage_path")
    .eq("user_id", userId).is("game_id", null).order("ended_at", { ascending: true }).limit(15);
  if (error) return json({ error: "db failed", detail: error.message }, 500);
  const done: unknown[] = [];
  for (const r of rows || []) {
    try {
      const { data: blob, error: dlErr } = await admin.storage.from("replays").download(r.storage_path);
      if (dlErr || !blob) throw new Error(dlErr?.message || "fichier absent");
      const bundle = JSON.parse(await gunzipLimited(new Uint8Array(await blob.arrayBuffer()), MAX_JSON));
      const endedSec = r.ended_at ? Math.floor(Date.parse(r.ended_at) / 1000) : null;
      const a = await attachGame(admin, userId, bundle, r.game_guid, r.player_id, endedSec);
      if (a.gameId) {
        await admin.from("replays").update({ game_id: a.gameId, updated_at: new Date().toISOString() })
          .eq("user_id", userId).eq("game_guid", r.game_guid);
      }
      done.push({ game_guid: r.game_guid, game_id: a.gameId, created: a.created });
    } catch (e) {
      done.push({ game_guid: r.game_guid, error: String((e as Error).message || e) });
    }
  }
  return json({ ok: true, processed: done, remaining: (rows || []).length === 15 });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const deviceToken = (req.headers.get("x-device-token") || "").trim();
  if (!deviceToken) return json({ error: "missing device token" }, 401);

  // Rattrapage des replays stockés sans partie (corps vide, ?reprocess=1).
  if (new URL(req.url).searchParams.get("reprocess") === "1") {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false } });
    const { data: dt } = await admin.from("device_tokens").select("user_id").eq("token", deviceToken).maybeSingle();
    if (!dt) return json({ error: "invalid device token" }, 401);
    return await reprocess(admin, dt.user_id as string);
  }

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

  // 4) Partie correspondante : créée/mise à jour depuis le replay (cf. attachGame).
  let gameId: string | null = null, created = false;
  try {
    const r = await attachGame(admin, userId, bundle, guid, playerId, endedSec);
    gameId = r.gameId; created = r.created;
  } catch (e) {
    console.error("attachGame", e);   // le replay est rangé quand même ; ?reprocess=1 rattrapera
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

  return json({ ok: true, game_guid: guid, game_id: gameId, created, size: bytes.length });
});

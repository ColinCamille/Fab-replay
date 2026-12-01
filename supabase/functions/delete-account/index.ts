// ============================================================
// Edge Function « delete-account » — RGPD : suppression du compte.
// ------------------------------------------------------------
// Appelée par l'app (utilisateur connecté). On identifie l'appelant
// via son jeton de session (Authorization: Bearer <access_token>,
// envoyé automatiquement par supabase-js functions.invoke), puis on
// supprime SON compte auth avec la clé service_role. Grâce au
// « on delete cascade » sur games.user_id, device_tokens.user_id et
// replays.user_id, toutes ses parties, codes d'appairage et fiches de
// replay sont effacés en même temps ; ses fichiers de replay (bucket
// `replays`) sont supprimés juste avant.
//
// Déploiement (dashboard → Edge Functions → Via Editor, nom
//   « delete-account »). Ici on PEUT laisser « Verify JWT » activé :
//   l'appel porte un vrai jeton utilisateur.
// ============================================================
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...cors, "content-type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const authz = req.headers.get("Authorization") || "";
  const token = authz.replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ error: "no session" }, 401);

  const url = Deno.env.get("SUPABASE_URL")!;
  const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // 1) Identifier l'appelant à partir de son jeton.
  const asUser = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });
  const { data: u, error: uErr } = await asUser.auth.getUser();
  if (uErr || !u?.user) return json({ error: "invalid session" }, 401);
  const uid = u.user.id;

  const admin = createClient(url, service, { auth: { persistSession: false } });

  // 2) Effacer ses fichiers de replay (bucket `replays`, dossier <uid>/) :
  //    la cascade ne touche que les tables, pas le stockage.
  for (let pass = 0; pass < 50; pass++) {   // borne : jamais de boucle infinie
    const { data: objs, error: lsErr } = await admin.storage.from("replays").list(uid, { limit: 1000 });
    if (lsErr) return json({ error: "replay cleanup failed", detail: lsErr.message }, 500);
    if (!objs || !objs.length) break;
    const { error: rmErr } = await admin.storage.from("replays").remove(objs.map((o) => `${uid}/${o.name}`));
    if (rmErr) return json({ error: "replay cleanup failed", detail: rmErr.message }, 500);
  }

  // 3) Supprimer le compte → cascade sur games, device_tokens et replays.
  const { error: delErr } = await admin.auth.admin.deleteUser(uid);
  if (delErr) return json({ error: "delete failed", detail: delErr.message }, 500);

  return json({ ok: true });
});

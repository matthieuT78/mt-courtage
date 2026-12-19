// pages/api/widget/token.ts
// Gère le jeton personnel du widget iOS (Shortcuts) — GET pour le consulter,
// POST pour en (re)générer un (supprime l'ancien, un seul actif par
// utilisateur, pas la peine de gérer plusieurs widgets en V1), DELETE pour
// révoquer sans en recréer. Le jeton lui-même n'est jamais utilisé pour
// authentifier cet endpoint (session normale via requireApiUser) — seul
// /api/widget/summary.ts l'accepte en query param, pour un usage hors
// navigateur (Shortcuts iOS).
import type { NextApiRequest, NextApiResponse } from "next";
import crypto from "crypto";
import { requireApiUser } from "../../../lib/apiAuth";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { getServerUserPlan } from "../../../lib/serverPermissions";
import { planAllowsLandlord } from "../../../lib/permissions";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = await requireApiUser(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });
  if (!supabaseAdmin) return res.status(500).json({ ok: false, error: "Supabase admin non configuré." });
  const userId = auth.userId;

  if (req.method === "GET") {
    const { data, error } = await supabaseAdmin
      .from("widget_access_tokens")
      .select("token,created_at,last_used_at")
      .eq("user_id", userId)
      .is("revoked_at", null)
      .maybeSingle();
    if (error) return res.status(500).json({ ok: false, error: error.message });
    return res.status(200).json({ ok: true, token: data || null });
  }

  if (req.method === "POST") {
    const plan = await getServerUserPlan(userId);
    if (!planAllowsLandlord(plan)) {
      return res.status(403).json({ ok: false, error: "Le widget iOS est réservé aux abonnements lokt·one et lokt·plus." });
    }

    // Un seul jeton actif par utilisateur en V1 : régénérer en invalide un
    // éventuel précédent plutôt que d'en accumuler plusieurs.
    await supabaseAdmin.from("widget_access_tokens").delete().eq("user_id", userId);

    const token = crypto.randomBytes(24).toString("hex");
    const { error } = await supabaseAdmin.from("widget_access_tokens").insert({ user_id: userId, token, label: "Widget iOS" });
    if (error) return res.status(500).json({ ok: false, error: error.message });

    return res.status(200).json({ ok: true, token });
  }

  if (req.method === "DELETE") {
    const { error } = await supabaseAdmin.from("widget_access_tokens").delete().eq("user_id", userId);
    if (error) return res.status(500).json({ ok: false, error: error.message });
    return res.status(200).json({ ok: true });
  }

  res.setHeader("Allow", "GET, POST, DELETE");
  return res.status(405).json({ ok: false, error: "Method not allowed" });
}

// pages/api/landlord/email-health.ts
//
// Pour une liste d'emails donnée (locataires, bailleur), indique lesquels ont
// un événement de livraison en échec récent (bounce définitif ou plainte
// spam) remonté par pages/api/webhooks/resend.ts. Ne révèle jamais la liste
// des adresses connues du système — seulement un statut oui/non pour des
// adresses déjà fournies par l'appelant authentifié (ses propres locataires).
import type { NextApiRequest, NextApiResponse } from "next";
import { requireApiUser } from "../../../lib/apiAuth";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";

// Un bounce/plainte ancien n'est plus forcément pertinent (adresse corrigée
// entre-temps, boîte mail réparée) — fenêtre glissante plutôt qu'un signal
// permanent qui ne se réinitialiserait jamais.
const LOOKBACK_DAYS = 90;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });

    const auth = await requireApiUser(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const emailsRaw = (req.body?.emails || []) as unknown;
    const emails = Array.isArray(emailsRaw)
      ? Array.from(new Set(emailsRaw.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean)))
      : [];
    if (!emails.length) return res.status(200).json({ ok: true, issues: {} });

    const since = new Date(Date.now() - LOOKBACK_DAYS * 24 * 3600 * 1000).toISOString();
    const { data, error } = await supabaseAdmin
      .from("email_delivery_issues")
      .select("email, event_type, occurred_at")
      .in("email", emails)
      .gte("occurred_at", since)
      .order("occurred_at", { ascending: false });
    if (error) throw error;

    const issues: Record<string, { eventType: string; occurredAt: string }> = {};
    for (const row of data || []) {
      // Déjà trié par occurred_at décroissant : la première occurrence
      // rencontrée pour cette adresse est la plus récente.
      if (!issues[row.email]) issues[row.email] = { eventType: row.event_type, occurredAt: row.occurred_at };
    }

    return res.status(200).json({ ok: true, issues });
  } catch (error: any) {
    console.error("[api/landlord/email-health] error:", error);
    return res.status(500).json({ error: error?.message || "Erreur interne." });
  }
}

// pages/api/widget/summary.ts
// Résumé en lecture seule du cockpit bailleur, en JSON — pensé pour un
// raccourci iOS Shortcuts. Authentifié par un jeton opaque en query param
// (pas de Bearer token/session — un widget ne peut pas faire de login
// interactif). Jamais d'action d'écriture ici (V1 volontairement lecture
// seule, voir lib/landlord/widgetSummary.ts pour la logique partagée avec
// la version HTML de pages/api/widget/card.ts).
import type { NextApiRequest, NextApiResponse } from "next";
import { getWidgetSummary, widgetRateLimitOrThrow } from "../../../lib/landlord/widgetSummary";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const token = String(req.query.token || "").trim();
  if (!token) return res.status(401).json({ ok: false, error: "token requis." });

  try {
    widgetRateLimitOrThrow(token);
  } catch {
    return res.status(429).json({ ok: false, error: "Trop de requêtes, réessayez plus tard." });
  }

  const result = await getWidgetSummary(token);
  if (result.kind === "ok") return res.status(200).json({ ok: true, ...result.data });
  return res.status(result.status).json({ ok: false, error: result.error });
}

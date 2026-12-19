// pages/api/widget/summary.ts
// Résumé en lecture seule du cockpit bailleur, pensé pour un widget iOS
// (Shortcuts) : authentifié par un jeton opaque en query param (pas de
// Bearer token/session — un widget ne peut pas faire de login interactif),
// jamais d'action d'écriture ici (voir l'échange avec l'utilisateur : V1
// volontairement lecture seule, la validation de loyer demanderait un jeton
// bien plus restreint et une vraie réflexion sécurité à part).
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { getServerUserPlan } from "../../../lib/serverPermissions";
import { planAllowsLandlord } from "../../../lib/permissions";
import { getLeasePaymentDueDate } from "../../../lib/rentSchedule";
import { getLeaseRentPeriod } from "../../../lib/rentPeriod";

type RLState = { windowStart: number; count: number };
const RL: Record<string, RLState> = {};
function rateLimitOrThrow(key: string) {
  const WINDOW_MS = 60 * 60 * 1000;
  const MAX = 60;
  const now = Date.now();
  const cur = RL[key];
  if (!cur || now - cur.windowStart > WINDOW_MS) {
    RL[key] = { windowStart: now, count: 1 };
    return;
  }
  if (cur.count >= MAX) throw new Error("RATE_LIMIT");
  cur.count += 1;
}

function yyyymmInTz(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value || "0000";
  const m = parts.find((p) => p.type === "month")?.value || "00";
  return `${y}-${m}`;
}

function yyyymmddInTz(d: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value || "0000";
  const m = parts.find((p) => p.type === "month")?.value || "00";
  const day = parts.find((p) => p.type === "day")?.value || "00";
  return `${y}-${m}-${day}`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (!supabaseAdmin) return res.status(500).json({ ok: false, error: "Supabase admin non configuré." });

  const token = String(req.query.token || "").trim();
  if (!token) return res.status(401).json({ ok: false, error: "token requis." });

  try {
    rateLimitOrThrow(token);
  } catch {
    return res.status(429).json({ ok: false, error: "Trop de requêtes, réessayez plus tard." });
  }

  const { data: tokenRow } = await supabaseAdmin
    .from("widget_access_tokens")
    .select("id,user_id")
    .eq("token", token)
    .is("revoked_at", null)
    .maybeSingle();
  if (!tokenRow) return res.status(401).json({ ok: false, error: "Jeton invalide ou révoqué." });

  const userId = tokenRow.user_id as string;
  const plan = await getServerUserPlan(userId);
  if (!planAllowsLandlord(plan)) {
    return res.status(403).json({ ok: false, error: "Le widget iOS est réservé aux abonnements lokt·one et lokt·plus." });
  }

  await supabaseAdmin.from("widget_access_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tokenRow.id);

  const { data: leases, error } = await supabaseAdmin
    .from("leases")
    .select("id,property_id,tenant_id,rent_amount,charges_amount,payment_day,payment_type,timezone,start_date,end_date,receipts_disabled")
    .eq("user_id", userId)
    .eq("status", "active");
  if (error) return res.status(500).json({ ok: false, error: error.message });

  const propertyIds = Array.from(new Set((leases || []).map((l: any) => l.property_id).filter(Boolean)));
  const tenantIds = Array.from(new Set((leases || []).map((l: any) => l.tenant_id).filter(Boolean)));

  const [{ data: properties }, { data: tenants }] = await Promise.all([
    propertyIds.length
      ? supabaseAdmin.from("properties").select("id,label,address_line1,city").in("id", propertyIds)
      : Promise.resolve({ data: [] as any[] }),
    tenantIds.length
      ? supabaseAdmin.from("tenants").select("id,full_name").in("id", tenantIds)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const propertyById = new Map((properties || []).map((p: any) => [p.id, p]));
  const tenantById = new Map((tenants || []).map((t: any) => [t.id, t]));

  const now = new Date();
  const items: Array<{
    property: string;
    tenant: string;
    amount: number;
    dueDate: string | null;
    status: "paid" | "pending" | "late";
  }> = [];

  for (const l of leases || []) {
    const tz = (l as any).timezone || "Europe/Paris";
    const today = yyyymmddInTz(now, tz);
    const period = yyyymmInTz(now, tz);
    const rentPeriod = getLeaseRentPeriod(l as any, period);
    if (!rentPeriod) continue;

    const dueDate = getLeasePaymentDueDate(l as any, period);
    const dueDateStr = dueDate ? yyyymmddInTz(dueDate, tz) : null;

    const { data: payment } = await supabaseAdmin
      .from("rent_payments")
      .select("id,paid_at")
      .eq("lease_id", (l as any).id)
      .eq("period_start", rentPeriod.periodStart)
      .gte("period_end", rentPeriod.periodEnd)
      .not("paid_at", "is", null)
      .limit(1)
      .maybeSingle();

    const paid = !!payment?.paid_at;
    const late = !paid && !!dueDateStr && dueDateStr < today;

    const property = propertyById.get((l as any).property_id);
    const tenant = tenantById.get((l as any).tenant_id);

    items.push({
      property: property?.label || property?.address_line1 || property?.city || "Logement",
      tenant: tenant?.full_name || "Locataire",
      amount: Math.round((Number(rentPeriod.rent || 0) + Number(rentPeriod.charges || 0)) * 100) / 100,
      dueDate: dueDateStr,
      status: paid ? "paid" : late ? "late" : "pending",
    });
  }

  const pendingCount = items.filter((i) => i.status !== "paid").length;
  const lateCount = items.filter((i) => i.status === "late").length;
  const totalPendingAmount = Math.round(items.filter((i) => i.status !== "paid").reduce((s, i) => s + i.amount, 0) * 100) / 100;

  const headline =
    pendingCount === 0
      ? `Tous les loyers sont à jour (${items.length} bail${items.length > 1 ? "x" : ""}).`
      : `${pendingCount} loyer${pendingCount > 1 ? "s" : ""} en attente${lateCount > 0 ? ` dont ${lateCount} en retard` : ""}, ${totalPendingAmount.toLocaleString("fr-FR")} € au total.`;

  return res.status(200).json({
    ok: true,
    generatedAt: new Date().toISOString(),
    headline,
    summary: { activeCount: items.length, pendingCount, lateCount, totalPendingAmount },
    leases: items,
  });
}

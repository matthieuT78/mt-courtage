// lib/landlord/widgetSummary.ts
// Logique partagée entre pages/api/widget/summary.ts (JSON, pour Shortcuts)
// et pages/api/widget/card.ts (HTML, pour une appli "webview -> widget" type
// Scriptable/Widgy) — un seul endroit qui résout le jeton, vérifie le plan
// et calcule l'état des loyers, pour que les deux rendus ne divergent jamais.
import { supabaseAdmin } from "../supabaseAdmin";
import { getServerUserPlan } from "../serverPermissions";
import { planAllowsLandlord } from "../permissions";
import { getLeasePaymentDueDate } from "../rentSchedule";
import { getLeaseRentPeriod } from "../rentPeriod";

export type WidgetLeaseItem = {
  property: string;
  tenant: string;
  amount: number;
  dueDate: string | null;
  status: "paid" | "pending" | "late";
};

export type WidgetSummaryData = {
  generatedAt: string;
  headline: string;
  summary: { activeCount: number; pendingCount: number; lateCount: number; totalPendingAmount: number };
  leases: WidgetLeaseItem[];
};

// Discriminant en chaîne ("ok"/"error"), pas un booléen : sans
// strictNullChecks (désactivé dans ce projet), TS ne rétrécit pas fiablement
// une union discriminée sur un booléen littéral (`ok: true`/`false`) — vérifié
// par un cas isolé avant ce choix, cf. commit associé.
export type WidgetSummaryResult = { kind: "ok"; data: WidgetSummaryData } | { kind: "error"; status: number; error: string };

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

export async function getWidgetSummary(token: string): Promise<WidgetSummaryResult> {
  if (!supabaseAdmin) return { kind: "error", status: 500, error: "Supabase admin non configuré." };
  if (!token) return { kind: "error", status: 401, error: "token requis." };

  const { data: tokenRow } = await supabaseAdmin
    .from("widget_access_tokens")
    .select("id,user_id")
    .eq("token", token)
    .is("revoked_at", null)
    .maybeSingle();
  if (!tokenRow) return { kind: "error", status: 401, error: "Jeton invalide ou révoqué." };

  const userId = tokenRow.user_id as string;
  const plan = await getServerUserPlan(userId);
  if (!planAllowsLandlord(plan)) {
    return { kind: "error", status: 403, error: "Le widget iOS est réservé aux abonnements lokt·one et lokt·plus." };
  }

  await supabaseAdmin.from("widget_access_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tokenRow.id);

  const { data: leases, error } = await supabaseAdmin
    .from("leases")
    .select("id,property_id,tenant_id,rent_amount,charges_amount,payment_day,payment_type,timezone,start_date,end_date,receipts_disabled")
    .eq("user_id", userId)
    .eq("status", "active");
  if (error) return { kind: "error", status: 500, error: error.message };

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
  const items: WidgetLeaseItem[] = [];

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

  return {
    kind: "ok",
    data: {
      generatedAt: new Date().toISOString(),
      headline,
      summary: { activeCount: items.length, pendingCount, lateCount, totalPendingAmount },
      leases: items,
    },
  };
}

type RLState = { windowStart: number; count: number };
const RL: Record<string, RLState> = {};
export function widgetRateLimitOrThrow(key: string) {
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

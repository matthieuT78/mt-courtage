// pages/api/landlord/property-history.ts
//
// Historique d'opérations d'un bien (ou d'un lot pour un immeuble) — agrège
// en lecture ce qui existe déjà dans plusieurs tables plutôt que de dupliquer
// une source : baux (création, dépôt, IRL, clôture), loyers confirmés,
// relances envoyées, écritures Finance. Rattaché au BIEN (ou au lot), pas à
// un bail précis : un bien reste quand un locataire part, l'historique doit
// rester continu à travers les baux successifs, pas repartir de zéro à
// chaque changement de locataire.
//
// Phase 2 : les événements déclarés manuellement (sinistre/réparation/
// entretien/autre, table property_events, voir pages/api/landlord/
// property-events.ts pour la création/suppression) sont fusionnés ici
// dans le même fil, avec leur propre source "event".
import type { NextApiRequest, NextApiResponse } from "next";
import { requireApiUser } from "../../../lib/apiAuth";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";

type HistoryEvent = {
  date: string;
  tone: "good" | "warn" | "idle";
  text: string;
  source: "lease" | "payment" | "reminder" | "finance" | "event";
  receiptId?: string;
  eventId?: string;
  description?: string;
};

const EVENT_KIND_LABELS: Record<string, string> = {
  sinistre: "Sinistre",
  reparation: "Réparation",
  entretien: "Entretien",
  autre: "Événement",
};

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });

    const auth = await requireApiUser(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const propertyId = String(req.query.propertyId || "");
    const lotId = req.query.lotId ? String(req.query.lotId) : null;
    if (!propertyId) return res.status(400).json({ error: "propertyId requis." });

    // Vérifie que ce bien appartient bien à l'utilisateur authentifié avant
    // de lui renvoyer quoi que ce soit — même logique que les autres routes
    // "lecture d'une ressource précise par id".
    const { data: property, error: propertyError } = await supabaseAdmin
      .from("properties")
      .select("id, user_id")
      .eq("id", propertyId)
      .eq("user_id", auth.userId)
      .maybeSingle();
    if (propertyError) throw propertyError;
    if (!property) return res.status(404).json({ error: "Bien introuvable." });

    // Tous les baux de ce bien (ou de ce lot), passés et actuel — c'est ce
    // qui fait que l'historique traverse les changements de locataire au
    // lieu de s'arrêter à chaque fin de bail.
    let leaseQuery = supabaseAdmin
      .from("leases")
      .select("id, tenant_id, status, start_date, end_date, deposit_paid_at, deposit_returned_at, irl_sent_at, irl_applied_at")
      .eq("user_id", auth.userId);
    leaseQuery = lotId ? leaseQuery.eq("lot_id", lotId) : leaseQuery.eq("property_id", propertyId).is("lot_id", null);
    const { data: leases, error: leasesError } = await leaseQuery;
    if (leasesError) throw leasesError;

    const leaseIds = (leases || []).map((l) => l.id);
    const tenantIds = Array.from(new Set((leases || []).map((l) => l.tenant_id).filter(Boolean)));

    let eventQuery = supabaseAdmin
      .from("property_events")
      .select("id, kind, title, description, occurred_at, transaction_id")
      .eq("user_id", auth.userId)
      .eq("property_id", propertyId);
    eventQuery = lotId ? eventQuery.eq("lot_id", lotId) : eventQuery.is("lot_id", null);

    const [
      { data: tenants, error: tenantsError },
      { data: payments, error: paymentsError },
      { data: reminders, error: remindersError },
      { data: transactions, error: transactionsError },
      { data: manualEvents, error: manualEventsError },
    ] = await Promise.all([
      tenantIds.length
        ? supabaseAdmin.from("tenants").select("id, full_name, first_name, last_name").in("id", tenantIds)
        : Promise.resolve({ data: [], error: null }),
      leaseIds.length
        ? supabaseAdmin.from("rent_payments").select("lease_id, period_start, total_amount, paid_at").in("lease_id", leaseIds).not("paid_at", "is", null)
        : Promise.resolve({ data: [], error: null }),
      leaseIds.length
        ? supabaseAdmin.from("tenant_payment_reminder_sends").select("lease_id, sent_at, period_start, trigger_type").in("lease_id", leaseIds)
        : Promise.resolve({ data: [], error: null }),
      supabaseAdmin.from("transactions").select("occurred_at, direction, amount, category, label, receipt_id").eq("user_id", auth.userId).eq("property_id", propertyId),
      eventQuery,
    ]);
    if (tenantsError) throw tenantsError;
    if (paymentsError) throw paymentsError;
    if (remindersError) throw remindersError;
    if (transactionsError) throw transactionsError;
    if (manualEventsError) throw manualEventsError;

    const linkedTxIds = Array.from(new Set((manualEvents || []).map((ev) => ev.transaction_id).filter(Boolean)));
    const { data: linkedTxs, error: linkedTxsError } = linkedTxIds.length
      ? await supabaseAdmin.from("transactions").select("id, label, category, amount").in("id", linkedTxIds)
      : { data: [], error: null };
    if (linkedTxsError) throw linkedTxsError;
    const linkedTxById = new Map((linkedTxs || []).map((t) => [t.id, t]));

    const tenantById = new Map((tenants || []).map((t) => [t.id, t]));
    const tenantName = (tenantId: string | null) => {
      const t = tenantId ? tenantById.get(tenantId) : null;
      return t?.full_name || [t?.first_name, t?.last_name].filter(Boolean).join(" ") || "Locataire";
    };
    const leaseById = new Map((leases || []).map((l) => [l.id, l]));

    const events: HistoryEvent[] = [];

    for (const lease of leases || []) {
      const occupant = tenantName(lease.tenant_id);
      if (lease.start_date) events.push({ date: lease.start_date, tone: "idle", text: `Bail signé avec ${occupant}`, source: "lease" });
      if (lease.deposit_paid_at) events.push({ date: lease.deposit_paid_at, tone: "good", text: `Dépôt de garantie encaissé (${occupant})`, source: "lease" });
      if (lease.irl_sent_at) events.push({ date: lease.irl_sent_at, tone: "idle", text: `Révision IRL envoyée à ${occupant}`, source: "lease" });
      if (lease.irl_applied_at) events.push({ date: lease.irl_applied_at, tone: "good", text: `Révision IRL appliquée (${occupant})`, source: "lease" });
      if (lease.deposit_returned_at) events.push({ date: lease.deposit_returned_at, tone: "idle", text: `Dépôt de garantie restitué (${occupant})`, source: "lease" });
      if (String(lease.status || "").toLowerCase() === "ended" && lease.end_date) {
        events.push({ date: lease.end_date, tone: "warn", text: `Bail terminé (${occupant})`, source: "lease" });
      }
    }

    for (const payment of payments || []) {
      const lease = leaseById.get(payment.lease_id);
      const occupant = tenantName(lease?.tenant_id || null);
      const amount = payment.total_amount != null ? ` — ${Number(payment.total_amount).toLocaleString("fr-FR")} €` : "";
      events.push({ date: payment.paid_at!, tone: "good", text: `Loyer confirmé payé par ${occupant}${amount}`, source: "payment" });
    }

    for (const reminder of reminders || []) {
      const lease = leaseById.get(reminder.lease_id);
      const occupant = tenantName(lease?.tenant_id || null);
      const kind = reminder.trigger_type === "manual" ? "Relance manuelle envoyée" : "Relance automatique envoyée";
      events.push({ date: reminder.sent_at, tone: "warn", text: `${kind} à ${occupant}`, source: "reminder" });
    }

    for (const tx of transactions || []) {
      const sign = tx.direction === "out" ? "−" : "+";
      const amount = tx.amount != null ? ` (${sign}${Number(tx.amount).toLocaleString("fr-FR")} €)` : "";
      const label = tx.label || tx.category || "Écriture Finance";
      events.push({
        date: tx.occurred_at,
        tone: tx.direction === "out" ? "warn" : "good",
        text: `${label}${amount}`,
        source: "finance",
        receiptId: tx.receipt_id || undefined,
      });
    }

    for (const ev of manualEvents || []) {
      const linkedTx = ev.transaction_id ? linkedTxById.get(ev.transaction_id) : null;
      const linked = linkedTx ? ` (lié à : ${linkedTx.label || linkedTx.category || "écriture Finance"})` : "";
      events.push({
        date: ev.occurred_at,
        tone: ev.kind === "sinistre" ? "warn" : "idle",
        text: `${EVENT_KIND_LABELS[ev.kind] || "Événement"} — ${ev.title}${linked}`,
        source: "event",
        eventId: ev.id,
        description: ev.description || undefined,
      });
    }

    events.sort((a, b) => (a.date < b.date ? 1 : -1));

    return res.status(200).json({ ok: true, events });
  } catch (e: any) {
    console.error("[api/landlord/property-history] error:", e);
    return res.status(500).json({ error: e?.message || "Erreur interne." });
  }
}

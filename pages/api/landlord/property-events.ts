// pages/api/landlord/property-events.ts
//
// Déclaration manuelle d'événements non légaux sur un bien/lot (sinistre,
// réparation, entretien, autre) — Phase 2 de l'historique (docs/02c-biens.md).
// Pas de lecture ici : les événements déclarés apparaissent fusionnés dans
// pages/api/landlord/property-history.ts, qui reste la seule source de
// lecture du fil chronologique.
import type { NextApiRequest, NextApiResponse } from "next";
import { requireApiUser } from "../../../lib/apiAuth";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";

const KINDS = ["sinistre", "reparation", "entretien", "autre"] as const;
const STATUSES = ["ouvert", "en_cours", "ferme"] as const;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });

    const auth = await requireApiUser(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    if (req.method === "POST") {
      const { propertyId, lotId, kind, title, description, occurredAt, transactionId } = (req.body || {}) as {
        propertyId?: string;
        lotId?: string | null;
        kind?: string;
        title?: string;
        description?: string | null;
        occurredAt?: string;
        transactionId?: string | null;
      };

      if (!propertyId) return res.status(400).json({ error: "propertyId requis." });
      if (!kind || !KINDS.includes(kind as any)) return res.status(400).json({ error: "Type d'événement invalide." });
      const trimmedTitle = String(title || "").trim();
      if (!trimmedTitle) return res.status(400).json({ error: "Titre requis." });
      if (!occurredAt) return res.status(400).json({ error: "Date requise." });

      const { data: property, error: propertyError } = await supabaseAdmin
        .from("properties")
        .select("id, user_id")
        .eq("id", propertyId)
        .eq("user_id", auth.userId)
        .maybeSingle();
      if (propertyError) throw propertyError;
      if (!property) return res.status(404).json({ error: "Bien introuvable." });

      if (lotId) {
        const { data: lot, error: lotError } = await supabaseAdmin
          .from("property_lots")
          .select("id")
          .eq("id", lotId)
          .eq("property_id", propertyId)
          .eq("user_id", auth.userId)
          .maybeSingle();
        if (lotError) throw lotError;
        if (!lot) return res.status(404).json({ error: "Lot introuvable." });
      }

      if (transactionId) {
        const { data: tx, error: txError } = await supabaseAdmin
          .from("transactions")
          .select("id")
          .eq("id", transactionId)
          .eq("user_id", auth.userId)
          .maybeSingle();
        if (txError) throw txError;
        if (!tx) return res.status(404).json({ error: "Écriture Finance introuvable." });
      }

      const { data: inserted, error: insertError } = await supabaseAdmin
        .from("property_events")
        .insert({
          user_id: auth.userId,
          property_id: propertyId,
          lot_id: lotId || null,
          kind,
          title: trimmedTitle,
          description: description?.trim() || null,
          occurred_at: occurredAt,
          transaction_id: transactionId || null,
        })
        .select("id")
        .single();
      if (insertError) throw insertError;

      return res.status(200).json({ ok: true, id: inserted.id });
    }

    if (req.method === "PATCH") {
      const id = String(req.query.id || "");
      if (!id) return res.status(400).json({ error: "id requis." });
      const { status, kind, title, description, occurredAt, transactionId } = (req.body || {}) as {
        status?: string;
        kind?: string;
        title?: string;
        description?: string | null;
        occurredAt?: string;
        transactionId?: string | null;
      };

      const { data: existing, error: existingError } = await supabaseAdmin
        .from("property_events")
        .select("id, user_id, property_id")
        .eq("id", id)
        .maybeSingle();
      if (existingError) throw existingError;
      if (!existing || existing.user_id !== auth.userId) return res.status(404).json({ error: "Événement introuvable." });

      const patch: Record<string, any> = { updated_at: new Date().toISOString() };

      if (status !== undefined) {
        if (!STATUSES.includes(status as any)) return res.status(400).json({ error: "Statut invalide." });
        patch.status = status;
      }
      if (kind !== undefined) {
        if (!KINDS.includes(kind as any)) return res.status(400).json({ error: "Type d'événement invalide." });
        patch.kind = kind;
      }
      if (title !== undefined) {
        const trimmedTitle = String(title || "").trim();
        if (!trimmedTitle) return res.status(400).json({ error: "Titre requis." });
        patch.title = trimmedTitle;
      }
      if (description !== undefined) {
        patch.description = description?.trim() || null;
      }
      if (occurredAt !== undefined) {
        if (!occurredAt) return res.status(400).json({ error: "Date requise." });
        patch.occurred_at = occurredAt;
      }
      if (transactionId !== undefined) {
        if (transactionId) {
          const { data: tx, error: txError } = await supabaseAdmin
            .from("transactions")
            .select("id")
            .eq("id", transactionId)
            .eq("user_id", auth.userId)
            .maybeSingle();
          if (txError) throw txError;
          if (!tx) return res.status(404).json({ error: "Écriture Finance introuvable." });
        }
        patch.transaction_id = transactionId || null;
      }

      const { error: updateError } = await supabaseAdmin.from("property_events").update(patch).eq("id", id);
      if (updateError) throw updateError;

      return res.status(200).json({ ok: true });
    }

    if (req.method === "DELETE") {
      const id = String(req.query.id || "");
      if (!id) return res.status(400).json({ error: "id requis." });

      const { data: existing, error: existingError } = await supabaseAdmin
        .from("property_events")
        .select("id, user_id")
        .eq("id", id)
        .maybeSingle();
      if (existingError) throw existingError;
      if (!existing || existing.user_id !== auth.userId) return res.status(404).json({ error: "Événement introuvable." });

      const { error: deleteError } = await supabaseAdmin.from("property_events").delete().eq("id", id);
      if (deleteError) throw deleteError;

      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e: any) {
    console.error("[api/landlord/property-events] error:", e);
    return res.status(500).json({ error: e?.message || "Erreur interne." });
  }
}

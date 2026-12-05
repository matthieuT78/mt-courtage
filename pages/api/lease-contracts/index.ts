import type { NextApiRequest, NextApiResponse } from "next";
import { requireApiUser, requireMatchingUser } from "../../../lib/apiAuth";
import { isLeaseContractKind } from "../../../lib/leaseContract";
import { getUserStorageUsage, invalidateStorageCache } from "../../../lib/storageQuota";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";

async function loadContext(userId: string, leaseId: string) {
  if (!supabaseAdmin) throw new Error("Supabase admin non configuré.");
  const { data: lease } = await supabaseAdmin.from("leases").select("*").eq("id", leaseId).eq("user_id", userId).maybeSingle();
  if (!lease) throw new Error("Bail introuvable.");
  const [{ data: property }, { data: tenant }, { data: landlord }, { data: profile }, { data: document }, { data: lot }] = await Promise.all([
    supabaseAdmin.from("properties").select("*").eq("id", lease.property_id).maybeSingle(),
    supabaseAdmin.from("tenants").select("*").eq("id", lease.tenant_id).maybeSingle(),
    supabaseAdmin.from("landlords").select("*").eq("user_id", userId).maybeSingle(),
    supabaseAdmin.from("profiles").select("*").eq("id", userId).maybeSingle(),
    supabaseAdmin.from("lease_contract_documents").select("*").eq("lease_id", leaseId).maybeSingle(),
    // Un bail sur un lot d'immeuble porte ses propres caractéristiques (surface,
    // pièces, DPE...) — le bien "immeuble" ne les a plus depuis qu'elles sont par lot.
    lease.lot_id
      ? supabaseAdmin.from("property_lots").select("*").eq("id", lease.lot_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  // Une demande de signature encore en cours devient invalide si le PDF est
  // régénéré entre-temps (le hash ne correspondra plus) — on le signale au
  // formulaire pour prévenir l'utilisateur avant qu'il ne modifie quoi que ce soit.
  let pendingSignature = false;
  if (document?.id) {
    const { data: sigReq } = await supabaseAdmin
      .from("signature_requests")
      .select("id")
      .eq("lease_contract_id", document.id)
      .in("status", ["pending", "partially_signed"])
      .maybeSingle();
    pendingSignature = !!sigReq;
  }
  return { lease, property, lot, tenant, landlord, profile, document, pendingSignature };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });
    const auth = await requireApiUser(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const { userId, leaseId, action, formData, contractKind, externalPdfUrl, fileName } = req.body || {};
    const userCheck = requireMatchingUser(auth, String(userId || ""));
    if (!userCheck.ok) return res.status(userCheck.status).json({ error: userCheck.error });
    if (!leaseId) return res.status(400).json({ error: "leaseId requis." });
    const context = await loadContext(String(userId), String(leaseId));
    if (action === "load") return res.status(200).json(context);
    if (context.document?.status === "archived") {
      return res.status(409).json({ error: "Ce bail est archivé et ne peut plus être modifié." });
    }
    // Un bail signé peut être modifié puis régénéré (voir generate.ts, qui
    // archive alors l'ancienne version signée) — "save" (persister les
    // champs édités avant régénération) doit donc rester autorisé. Les
    // actions liées à l'import d'un bail externe restent bloquées : ce
    // chemin ne passe jamais par cette étape d'édition/régénération.
    const isSignedLockedAction = context.document?.status === "signed" && action !== "save";
    if (isSignedLockedAction) {
      return res.status(409).json({ error: "Ce bail est déjà signé et ne peut plus être modifié." });
    }
    if (action === "confirmExternal") {
      if (!context.document?.id || !externalPdfUrl) return res.status(400).json({ error: "Document et PDF importé requis." });
      const expectedPrefix = `lease-contract-pdfs:${userId}/${leaseId}/${context.document.id}.external.pdf`;
      if (externalPdfUrl !== expectedPrefix) return res.status(400).json({ error: "Référence du bail importé invalide." });
      const usage = await getUserStorageUsage(String(userId));
      if (usage.usedBytes > usage.quotaBytes) {
        await supabaseAdmin.storage.from("lease-contract-pdfs").remove([`${userId}/${leaseId}/${context.document.id}.external.pdf`]);
        return res.status(409).json({ error: "Quota dépassé : le fichier n’a pas été conservé." });
      }
      const { data, error } = await supabaseAdmin
        .from("lease_contract_documents")
        .update({
          document_source: "external",
          external_pdf_url: externalPdfUrl,
          original_file_name: String(fileName || "bail-importé.pdf").slice(0, 180),
          pdf_url: null,
          signed_pdf_url: null,
          generated_at: null,
          status: "signed",
          signed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", context.document.id)
        .eq("user_id", userId)
        .select("*")
        .single();
      if (error) throw error;
      return res.status(200).json({ ok: true, document: data });
    }
    if (action === "deleteExternal") {
      if (!context.document?.id) return res.status(400).json({ error: "Document introuvable." });
      const path = `${userId}/${leaseId}/${context.document.id}.external.pdf`;
      await supabaseAdmin.storage.from("lease-contract-pdfs").remove([path]);
      invalidateStorageCache(String(userId));
      const { data, error } = await supabaseAdmin
        .from("lease_contract_documents")
        .update({
          document_source: "generated",
          external_pdf_url: null,
          original_file_name: null,
          status: "draft",
          signed_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", context.document.id)
        .eq("user_id", userId)
        .select("*")
        .single();
      if (error) throw error;
      return res.status(200).json({ ok: true, document: data });
    }
    if (action !== "save" || !isLeaseContractKind(contractKind)) return res.status(400).json({ error: "Action ou type de bail invalide." });
    const payload = {
      user_id: String(userId),
      lease_id: String(leaseId),
      contract_kind: contractKind,
      document_source: "generated",
      external_pdf_url: null,
      original_file_name: null,
      form_data: formData || {},
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await supabaseAdmin.from("lease_contract_documents").upsert(payload, { onConflict: "lease_id" }).select("*").single();
    if (error) throw error;

    // Le "Jour de paiement" tapé ici ne vivait jusqu'ici que dans form_data (le texte
    // du PDF) : la Location (leases.payment_day, qui pilote réellement relances et
    // échéances de quittance) ne le reprenait qu'au premier chargement du générateur,
    // puis plus jamais — un jour corrigé en finalisant le contrat ne se répercutait
    // nulle part ailleurs, silencieusement. Le contrat est l'endroit où ce jour est
    // réellement confirmé/négocié : on le fait désormais autorité sur la Location.
    const rawPaymentDay = Number((formData as any)?.payment_day);
    if (Number.isFinite(rawPaymentDay)) {
      const normalizedPaymentDay = Math.min(Math.max(Math.round(rawPaymentDay), 1), 31);
      if (normalizedPaymentDay !== context.lease.payment_day) {
        await supabaseAdmin
          .from("leases")
          .update({ payment_day: normalizedPaymentDay, updated_at: new Date().toISOString() })
          .eq("id", String(leaseId))
          .eq("user_id", String(userId));
      }
    }

    return res.status(200).json({ ok: true, document: data });
  } catch (error: any) {
    console.error("[api/lease-contracts] error:", error);
    return res.status(500).json({ error: error?.message || "Erreur interne" });
  }
}

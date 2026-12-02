// pages/api/landlord/property-event-document-url.ts
//
// URL signée de téléchargement pour une pièce jointe d'événement
// (property_event_documents). Même logique que pages/api/receipts/
// signed-url.ts : génération côté serveur avec la clé service role,
// après vérification explicite d'appartenance — jamais de signature
// côté client, même si les policies RLS du bucket le permettraient.
import type { NextApiRequest, NextApiResponse } from "next";
import { requireApiUser } from "../../../lib/apiAuth";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });

    const auth = await requireApiUser(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    if (req.method === "POST") {
      const { documentId } = (req.body || {}) as { documentId?: string };
      if (!documentId) return res.status(400).json({ error: "documentId requis." });

      const { data: document, error: documentError } = await supabaseAdmin
        .from("property_event_documents")
        .select("id, user_id, storage_bucket, storage_path")
        .eq("id", documentId)
        .maybeSingle();
      if (documentError) throw documentError;
      if (!document || document.user_id !== auth.userId) return res.status(404).json({ error: "Document introuvable." });

      const signed = await supabaseAdmin.storage
        .from(document.storage_bucket)
        .createSignedUrl(document.storage_path, 600, { download: true });
      if (signed.error || !signed.data?.signedUrl) {
        return res.status(500).json({ error: signed.error?.message || "Signed URL échoué." });
      }

      return res.status(200).json({ ok: true, signedUrl: signed.data.signedUrl });
    }

    if (req.method === "DELETE") {
      const documentId = String(req.query.documentId || "");
      if (!documentId) return res.status(400).json({ error: "documentId requis." });

      const { data: document, error: documentError } = await supabaseAdmin
        .from("property_event_documents")
        .select("id, user_id, storage_bucket, storage_path")
        .eq("id", documentId)
        .maybeSingle();
      if (documentError) throw documentError;
      if (!document || document.user_id !== auth.userId) return res.status(404).json({ error: "Document introuvable." });

      await supabaseAdmin.storage.from(document.storage_bucket).remove([document.storage_path]);
      const { error: deleteError } = await supabaseAdmin.from("property_event_documents").delete().eq("id", documentId);
      if (deleteError) throw deleteError;

      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Method not allowed" });
  } catch (e: any) {
    console.error("[api/landlord/property-event-document-url] error:", e);
    return res.status(500).json({ error: e?.message || "Erreur interne." });
  }
}

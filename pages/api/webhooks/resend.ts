// pages/api/webhooks/resend.ts
//
// Resend signale par webhook (signé via Svix) les emails qui ne délivrent
// plus (bounce définitif, plainte spam) — jusqu'ici invisible depuis
// l'app : une quittance ou une relance peut échouer indéfiniment sans que
// le bailleur ne s'en rende compte (constaté sur contact@lokt.fr, quittance
// à Islam Avdiu jamais reçue, visible seulement dans le dashboard Resend).
// Consommé par pages/api/landlord/email-health.ts.
import crypto from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRawBody(req: NextApiRequest) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Vérification de signature Svix (schéma utilisé par Resend pour ses
// webhooks) : secret "whsec_<base64>", contenu signé
// "{svix-id}.{svix-timestamp}.{corps brut}", HMAC-SHA256 encodé en base64.
// L'en-tête svix-signature peut contenir plusieurs signatures espacées
// ("v1,xxx v1,yyy") — valide si l'une d'elles correspond.
function verifySvixSignature(params: {
  rawBody: Buffer;
  svixId: string;
  svixTimestamp: string;
  svixSignature: string;
  secret: string;
}) {
  const { rawBody, svixId, svixTimestamp, svixSignature, secret } = params;
  if (!svixId || !svixTimestamp || !svixSignature) return false;

  // Tolérance anti-rejeu : 5 minutes, comme recommandé par Svix.
  const timestampSec = Number(svixTimestamp);
  if (!Number.isFinite(timestampSec) || Math.abs(Date.now() / 1000 - timestampSec) > 300) return false;

  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signedContent = `${svixId}.${svixTimestamp}.${rawBody.toString("utf8")}`;
  const expected = crypto.createHmac("sha256", secretBytes).update(signedContent).digest("base64");
  const expectedBuf = Buffer.from(expected);

  return svixSignature.split(" ").some((part) => {
    const [, sig] = part.split(",");
    if (!sig) return false;
    const sigBuf = Buffer.from(sig);
    return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
  });
}

const RELEVANT_EVENTS = new Set(["email.bounced", "email.complained", "email.failed"]);

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method !== "POST") return res.status(405).end();

    const secret = process.env.RESEND_WEBHOOK_SECRET;
    if (!secret) return res.status(500).json({ error: "RESEND_WEBHOOK_SECRET manquant." });
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });

    const rawBody = await readRawBody(req);
    const ok = verifySvixSignature({
      rawBody,
      svixId: String(req.headers["svix-id"] || ""),
      svixTimestamp: String(req.headers["svix-timestamp"] || ""),
      svixSignature: String(req.headers["svix-signature"] || ""),
      secret,
    });
    if (!ok) return res.status(401).json({ error: "Signature invalide." });

    const event = JSON.parse(rawBody.toString("utf8"));
    const type = String(event?.type || "");
    if (!RELEVANT_EVENTS.has(type)) return res.status(200).json({ ok: true, ignored: true });

    const data = event?.data || {};
    const toRaw = data.to;
    const to = Array.isArray(toRaw) ? toRaw[0] : toRaw;
    const email = String(to || "").trim().toLowerCase();
    if (!email) return res.status(200).json({ ok: true, ignored: true, reason: "no_recipient" });

    const eventType = type === "email.bounced" ? "bounced" : type === "email.complained" ? "complained" : "failed";

    const { error } = await supabaseAdmin.from("email_delivery_issues").insert({
      email,
      event_type: eventType,
      resend_email_id: data.email_id || null,
      subject: data.subject || null,
      occurred_at: event?.created_at || new Date().toISOString(),
      raw_payload: event,
    });
    if (error) throw error;

    return res.status(200).json({ ok: true });
  } catch (error: any) {
    console.error("[webhooks/resend] error:", error);
    return res.status(500).json({ error: error?.message || "Erreur interne." });
  }
}

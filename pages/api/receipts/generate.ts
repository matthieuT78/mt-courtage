// pages/api/receipts/generate.ts
import type { NextApiRequest, NextApiResponse } from "next";
import chromium from "@sparticuz/chromium";
import puppeteerCore from "puppeteer-core";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { invalidateStorageCache } from "../../../lib/storageQuota";
import { requireApiUser, requireMatchingUser } from "../../../lib/apiAuth";
import { getLeaseRentPeriodFromDate } from "../../../lib/rentPeriod";

type Json = Record<string, any>;

const pad2 = (n: number) => String(n).padStart(2, "0");
const toISODateLocal = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function safeStr(v: any) {
  return String(v ?? "").trim();
}

// Borne haute exclusive (1er jour du mois suivant) plutôt qu'un "-31" fixe :
// invalide pour les mois à 28/29/30 jours (ex. "2026-11-31" fait échouer la
// comparaison de date côté Postgres — bug réel rencontré le 2026-11-02).
function nextMonthStart(yyyymm: string) {
  const [y, m] = yyyymm.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

function euro(n: any) {
  const x = Number(n || 0);
  try {
    return x.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  } catch {
    return `${x.toFixed(2)} €`;
  }
}

function formatDateFR(d: string | null | undefined) {
  if (!d) return "—";
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  return dt.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function yyyymmFrom(periodStart?: string | null) {
  const s = safeStr(periodStart);
  return s ? s.slice(0, 7) : toISODateLocal(new Date()).slice(0, 7);
}

function slugFilePart(input: string) {
  const s = safeStr(input)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return s || "locataire";
}

function safeFileDatePart(isoDate: string) {
  const s = safeStr(isoDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return s.slice(0, 10).replace(/[^0-9-]/g, "") || "date";
}

function escapeHtml(s: string) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}


function requireServerModule(moduleName: string): any {
  return (eval("require") as NodeRequire)(moduleName);
}

function buildDefaultQuittanceText(params: {
  landlordFullName: string;
  landlordAddressLine: string;
  tenantName: string;
  tenantAddressLine: string;
  propertyAddressLine: string;

  periodStart: string;
  periodEnd: string;

  totalAmount: number;
  rentAmount: number;
  chargesAmount: number;

  paymentMethod?: string | null;
  issuePlace?: string | null;
  issueDateISO: string;
  isProfessional?: boolean;
}) {
  const {
    landlordFullName,
    tenantName,
    propertyAddressLine,
    periodStart,
    periodEnd,
    totalAmount,
    rentAmount,
    chargesAmount,
    paymentMethod,
    issuePlace,
    issueDateISO,
    isProfessional,
  } = params;

  const lines: string[] = [];

  lines.push(
    `Je soussigné(e), ${safeStr(landlordFullName) || "le bailleur"}, reconnais avoir reçu de ${
      safeStr(tenantName) || "le locataire"
    } la somme de ${euro(totalAmount)} (dont ${euro(rentAmount)} de loyer hors charges et ${euro(
      chargesAmount
    )} de provisions sur charges), au titre du paiement du loyer et des charges pour ${isProfessional ? "les locaux situés" : "le logement situé"} :`
  );
  lines.push(safeStr(propertyAddressLine) || "—");
  lines.push("");
  lines.push(`Cette somme couvre la période du ${formatDateFR(periodStart)} au ${formatDateFR(periodEnd)}.`);
  if (safeStr(paymentMethod)) lines.push(`Mode de paiement : ${safeStr(paymentMethod)}.`);
  lines.push("");
  lines.push("La présente quittance vaut reçu pour solde de toute dette locative pour la période indiquée.");
  lines.push("");

  const place = safeStr(issuePlace) || "";
  const dateFr = formatDateFR(issueDateISO);
  lines.push(place ? `${place}, le ${dateFr}` : `Le ${dateFr}`);

  return lines.join("\n");
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";
}

export function htmlTemplatePremium(params: {
  receiptNumber: string;
  periodLabel: string;
  issueDateLabel: string;

  landlordName: string;
  landlordAddress: string;
  landlordInitials: string;

  tenantName: string;
  tenantAddress: string;
  tenantInitials: string;

  propertyAddress: string;

  rent: string;
  charges: string;
  total: string;

  textBlock: string;

  signatureName: string;
}) {
  const {
    receiptNumber,
    periodLabel,
    issueDateLabel,
    landlordName,
    landlordAddress,
    landlordInitials,
    tenantName,
    tenantAddress,
    tenantInitials,
    propertyAddress,
    rent,
    charges,
    total,
    textBlock,
    signatureName,
  } = params;

  const textHtml = escapeHtml(textBlock).replace(/\n/g, "<br/>");

  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8"/>
<style>
  @page { size: A4; margin: 0; }
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    color: #0f172a;
    background: white;
    font-size: 11px;
    line-height: 1.5;
  }

  /* ── EN-TÊTE ── */
  .top-accent { height: 3px; background: #4f46e5; }
  .accent-bar {
    padding: 18px 26px 14px;
    border-bottom: 2px solid #0f172a;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
  }
  .doc-title {
    font-size: 18px;
    font-weight: 800;
    letter-spacing: -0.01em;
    color: #0f172a;
    line-height: 1.1;
  }
  .doc-number {
    font-size: 9.5px;
    color: #64748b;
    margin-top: 3px;
    font-weight: 500;
    letter-spacing: 0.04em;
  }
  .accent-meta {
    text-align: right;
    color: #475569;
    font-size: 10px;
    line-height: 1.65;
  }
  .accent-meta strong { color: #0f172a; font-size: 11px; font-weight: 700; }

  /* ── CORPS ── */
  .body { padding: 18px 26px 22px; }

  /* ── PARTIES ── */
  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 10px; }
  .party-card {
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    padding: 11px 13px;
    background: white;
  }
  .party-role {
    display: block;
    margin-bottom: 7px;
    font-size: 8.5px; font-weight: 800; letter-spacing: 0.14em;
    text-transform: uppercase; color: #94a3b8;
  }
  .party-name  { font-size: 12px; font-weight: 700; color: #0f172a; }
  .party-addr  { font-size: 10px; color: #64748b; margin-top: 2px; line-height: 1.4; }

  /* ── LOGEMENT ── */
  .property-card {
    border: 1px solid #e2e8f0; border-radius: 6px;
    padding: 9px 13px; background: #f8fafc;
    margin-bottom: 10px;
  }
  .prop-role {
    font-size: 8.5px; font-weight: 800; letter-spacing: 0.14em;
    text-transform: uppercase; color: #94a3b8; margin-bottom: 2px;
  }
  .prop-addr { font-size: 11px; font-weight: 600; color: #0f172a; }

  /* ── MONTANTS ── */
  .amounts-wrap { border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden; margin-bottom: 10px; }
  .amounts-head {
    background: #f8fafc; padding: 7px 14px;
    font-size: 8.5px; font-weight: 800; letter-spacing: 0.14em;
    text-transform: uppercase; color: #94a3b8;
    border-bottom: 1px solid #e2e8f0;
  }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 8px 14px; border-top: 1px solid #f1f5f9; font-size: 11px; color: #334155; }
  td:last-child { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; color: #0f172a; }
  .total-row td {
    font-weight: 800; font-size: 12.5px; border-top: 2px solid #0f172a; padding: 10px 14px;
    color: #0f172a;
  }
  .total-row td:last-child { color: #0f172a; }

  /* ── TEXTE LÉGAL ── */
  .legal {
    border: 1px solid #e2e8f0;
    border-radius: 6px;
    padding: 12px 14px;
    background: #fafafa;
    margin-bottom: 10px;
    font-size: 10.5px;
    line-height: 1.7;
    color: #1e293b;
  }

  /* ── SIGNATURE ── */
  .sig-wrap {
    border: 1px solid #e2e8f0; border-radius: 6px;
    padding: 13px 16px 12px; background: white;
    display: flex; justify-content: space-between; align-items: flex-end;
    min-height: 72px; margin-bottom: 18px;
  }
  .sig-role {
    font-size: 8.5px; font-weight: 800; letter-spacing: 0.14em;
    text-transform: uppercase; color: #94a3b8; margin-bottom: 16px;
  }
  .sig-line { border-bottom: 1px solid #cbd5e1; width: 190px; margin-bottom: 5px; }
  .sig-name { font-size: 10.5px; font-weight: 700; color: #334155; }
  .sig-stamp { font-size: 9px; color: #94a3b8; text-align: right; line-height: 1.5; }

  /* ── PIED DE PAGE ── */
  .footer {
    border-top: 1px solid #f1f5f9; padding-top: 9px;
    display: flex; justify-content: space-between; align-items: center;
  }
  .footer-brand { font-size: 8px; color: #cbd5e1; }
  .footer-legal { font-size: 8px; color: #cbd5e1; text-align: right; max-width: 260px; line-height: 1.5; }
</style>
</head>
<body>

<div class="top-accent"></div>
<div class="accent-bar">
  <div>
    <div class="doc-title">Quittance de loyer</div>
    <div class="doc-number">Réf. ${escapeHtml(receiptNumber)}</div>
  </div>
  <div class="accent-meta">
    <div><strong>${escapeHtml(periodLabel)}</strong></div>
    <div>${escapeHtml(issueDateLabel)}</div>
  </div>
</div>

<div class="body">

  <div class="parties">
    <div class="party-card">
      <div class="party-role">Bailleur</div>
      <div class="party-name">${escapeHtml(landlordName || "—")}</div>
      <div class="party-addr">${escapeHtml(landlordAddress || "—")}</div>
    </div>
    <div class="party-card">
      <div class="party-role">Locataire</div>
      <div class="party-name">${escapeHtml(tenantName || "—")}</div>
      <div class="party-addr">${escapeHtml(tenantAddress || "—")}</div>
    </div>
  </div>

  <div class="property-card">
    <div class="prop-role">Logement</div>
    <div class="prop-addr">${escapeHtml(propertyAddress || "—")}</div>
  </div>

  <div class="amounts-wrap">
    <div class="amounts-head">Montants perçus</div>
    <table><tbody>
      <tr><td>Loyer hors charges</td><td>${escapeHtml(rent)}</td></tr>
      <tr><td>Provisions sur charges</td><td>${escapeHtml(charges)}</td></tr>
      <tr class="total-row"><td>Total perçu</td><td>${escapeHtml(total)}</td></tr>
    </tbody></table>
  </div>

  <div class="legal">${textHtml}</div>

  <div class="sig-wrap">
    <div>
      <div class="sig-role">Signature du bailleur</div>
      <div class="sig-line"></div>
      <div class="sig-name">${escapeHtml(signatureName || "—")}</div>
    </div>
    <div class="sig-stamp">Cachet / tampon<br/>(optionnel)</div>
  </div>

  <div class="footer">
    <div class="footer-brand">Document généré via lokt.fr</div>
    <div class="footer-legal">Cette quittance annule tous reçus antérieurs établis en règlement partiel pour la même période.</div>
  </div>

</div>
</body>
</html>`;
}

/**
 * ✅ Render HTML -> PDF
 * Règle OR : sur mac/windows => puppeteer full (pas de sparticuz)
 */
export async function renderPdfFromHtml(html: string) {
  if (String(process.env.NEXT_RUNTIME || "").toLowerCase() === "edge") {
    throw new Error("Runtime Edge incompatible avec Chromium. Utilise runtime Node.js pour /api/receipts/generate.");
  }

  const forceFull = process.env.FORCE_PUPPETEER_FULL === "1";
  const isLinux = process.platform === "linux";

  // ✅ LOCAL macOS/windows (ou si force) => puppeteer full
  if (!isLinux || forceFull) {
    const puppeteerFullRaw: any = requireServerModule("puppeteer");
    const puppeteerFull = puppeteerFullRaw.default || puppeteerFullRaw;
    const browser = await puppeteerFull.launch({ headless: "new" });

    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: "networkidle0" });

      const pdf = await page.pdf({
        format: "A4",
        printBackground: true,
        preferCSSPageSize: true,
        margin: { top: "14mm", right: "14mm", bottom: "18mm", left: "14mm" },
        pageRanges: "1",
      });

      return Buffer.from(pdf);
    } finally {
      await browser.close();
    }
  }

  // ✅ Linux serverless => puppeteer-core + @sparticuz/chromium
  const executablePath = await chromium.executablePath();

  const browser = await puppeteerCore.launch({
    args: puppeteerCore.defaultArgs({ args: chromium.args, headless: "shell" }),
    defaultViewport: {
      deviceScaleFactor: 1,
      hasTouch: false,
      height: 1080,
      isLandscape: false,
      isMobile: false,
      width: 794,
    },
    executablePath,
    headless: "shell",
  });

  try {
    const page = await browser.newPage();
    // puppeteer-core >=24.4x : "networkidle0"/"networkidle2" retirés du type
    // de setContent() (jamais vraiment supporté hors navigation réelle) —
    // "load" est désormais la valeur par défaut documentée, et suffit ici
    // puisque les <img> sont déjà dans le HTML initial (chargées avant "load").
    await page.setContent(html, { waitUntil: "load" });

    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: "14mm", right: "14mm", bottom: "18mm", left: "14mm" },
      pageRanges: "1",
    });

    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse<Json>) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });
    const auth = await requireApiUser(req, { allowInternal: true });
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });

    const { userId, leaseId, periodStart: requestedPeriodStart, periodEnd: requestedPeriodEnd, contentText } = (req.body || {}) as {
      userId?: string;
      leaseId?: string;
      periodStart?: string;
      periodEnd?: string;
      contentText?: string;
    };

    if (!userId) return res.status(400).json({ error: "userId requis." });
    const userCheck = requireMatchingUser(auth, String(userId));
    if (!userCheck.ok) return res.status(userCheck.status).json({ error: userCheck.error });
    if (!leaseId || !requestedPeriodStart || !requestedPeriodEnd) {
      return res.status(400).json({ error: "leaseId + periodStart + periodEnd requis." });
    }

    const leaseRes = await supabaseAdmin.from("leases").select("*").eq("id", leaseId).single();
    if (leaseRes.error || !leaseRes.data) return res.status(404).json({ error: "Bail introuvable." });
    const lease: any = leaseRes.data;
    if (String(lease.user_id) !== String(userId)) return res.status(403).json({ error: "Accès refusé." });

    let property: any = null;
    if (lease.property_id) {
      const pr = await supabaseAdmin.from("properties").select("*").eq("id", lease.property_id).maybeSingle();
      if (pr.data) property = pr.data;
    }

    // Un bien archivé (vendu, ou verrouillé automatiquement suite à un
    // abonnement devenu inactif, cf. syncPropertyQuota dans
    // pages/api/billing/stripe-webhook.ts) ne doit plus jamais produire de
    // nouvelle quittance — sinon le bail continue de fonctionner comme si de
    // rien n'était malgré l'archivage du bien parent.
    if (property?.status === "archived") {
      return res.status(409).json({ error: "Ce bien a été archivé : impossible de générer une nouvelle quittance." });
    }

    // Un bail sur un lot d'immeuble doit voir le nom du lot apparaître sur la
    // quittance en plus de l'adresse du bâtiment — sinon rien ne distingue les
    // quittances des différents locataires du même immeuble.
    let lot: any = null;
    if (lease.lot_id) {
      const lr = await supabaseAdmin.from("property_lots").select("*").eq("id", lease.lot_id).maybeSingle();
      if (lr.data) lot = lr.data;
    }

    // Même garde-fou que pour le bien parent, mais au niveau du lot : un
    // immeuble peut rester actif alors qu'un lot précis a été archivé (lot
    // vendu, retiré de la gestion...) — le check sur `property.status`
    // ci-dessus ne le détecte pas puisque le bâtiment lui-même reste actif.
    if (lot?.status === "archived") {
      return res.status(409).json({ error: "Ce lot a été archivé : impossible de générer une nouvelle quittance." });
    }

    let tenant: any = null;
    if (lease.tenant_id) {
      const tr = await supabaseAdmin.from("tenants").select("*").eq("id", lease.tenant_id).maybeSingle();
      if (tr.data) tenant = tr.data;
    }

    let coTenant: any = null;
    if (lease.co_tenant_id) {
      const ctr = await supabaseAdmin.from("tenants").select("full_name").eq("id", lease.co_tenant_id).maybeSingle();
      if (ctr.data) coTenant = ctr.data;
    }

    const lr = await supabaseAdmin.from("landlords").select("*").eq("user_id", userId).maybeSingle();
    const landlord: any = lr.data || null;

    const prf = await supabaseAdmin.from("profiles").select("*").eq("id", userId).maybeSingle();
    const profile: any = prf.data || null;

    const rentPeriod = getLeaseRentPeriodFromDate(lease, requestedPeriodStart);
    if (!rentPeriod) return res.status(400).json({ error: "Cette période est en dehors des dates du bail." });
    const periodStart = rentPeriod.periodStart;
    const periodEnd = rentPeriod.periodEnd;
    const rentAmount = rentPeriod.rent;
    const chargesAmount = rentPeriod.charges;
    const totalAmount = rentPeriod.total;

    // Accept payment if it covers at least up to periodEnd (handles end_date set after payment)
    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("rent_payments")
      .select("paid_at,total_amount,payment_method")
      .eq("lease_id", leaseId)
      .eq("period_start", periodStart)
      .gte("period_end", periodEnd)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (paymentError) return res.status(500).json({ error: paymentError.message });
    if (!payment?.paid_at || Number(payment.total_amount || 0) + 0.01 < totalAmount) {
      return res.status(409).json({
        error: "Quittance indisponible : confirme d’abord le paiement complet du loyer et des charges.",
      });
    }

    // Find existing receipt for same period_start in same month (period_end may differ if end_date changed)
    const yyyymm = periodStart.slice(0, 7);

    // Clean up stale draft receipts for the same month/period_start but a different period_end.
    // These accumulate when end_date changes after a receipt was created, and cause a unique
    // constraint conflict when UPDATE tries to write the new period_end.
    await supabaseAdmin
      .from("rent_receipts")
      .delete()
      .eq("lease_id", leaseId)
      .eq("period_start", periodStart)
      .eq("status", "draft")
      .neq("period_end", periodEnd);

    let receipt: any = null;
    const existing = await supabaseAdmin
      .from("rent_receipts")
      .select("*")
      .eq("lease_id", leaseId)
      .eq("period_start", periodStart)
      .gte("period_end", `${yyyymm}-01`)
      .lt("period_end", nextMonthStart(yyyymm))
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const issueDateISO = toISODateLocal(new Date());

    if (existing.data) {
      const upd = await supabaseAdmin
        .from("rent_receipts")
        .update({
          period_end: periodEnd,
          rent_amount: rentAmount,
          charges_amount: chargesAmount,
          total_amount: totalAmount,
          content_text: typeof contentText === "string" ? contentText : existing.data.content_text,
          edited_at: typeof contentText === "string" ? new Date().toISOString() : existing.data.edited_at,
          issue_date: issueDateISO,
          status: existing.data.status || "generated",
        })
        .eq("id", existing.data.id)
        .select("*")
        .single();

      if (upd.error || !upd.data) return res.status(500).json({ error: upd.error?.message || "Update quittance échoué." });
      receipt = upd.data;
    } else {
      // Upsert instead of insert: handles any residual race condition on the unique constraint.
      const ins = await supabaseAdmin
        .from("rent_receipts")
        .upsert({
          lease_id: leaseId,
          period_start: periodStart,
          period_end: periodEnd,
          rent_amount: rentAmount,
          charges_amount: chargesAmount,
          total_amount: totalAmount,
          issue_date: issueDateISO,
          issued_at: new Date().toISOString(),
          content_text: typeof contentText === "string" ? contentText : "",
          status: "generated",
          created_at: new Date().toISOString(),
        }, { onConflict: "lease_id,period_start,period_end" })
        .select("*")
        .single();

      if (ins.error || !ins.data) return res.status(500).json({ error: ins.error?.message || "Création quittance échouée." });
      receipt = ins.data;
    }

    // Numérotation séquentielle — génère QU-YYYY-NNNN si absent
    let receiptNumberSeq = (receipt as any).receipt_number as string | null;
    if (!receiptNumberSeq) {
      const year = new Date((receipt as any).created_at || issueDateISO).getFullYear();
      const { data: seqData } = await supabaseAdmin.rpc("generate_receipt_number", {
        p_user_id: userId,
        p_year: year,
      });
      receiptNumberSeq = seqData as string | null;
    }

    const landlordName =
      safeStr(landlord?.display_name) ||
      safeStr(profile?.full_name) ||
      [safeStr(profile?.first_name), safeStr(profile?.last_name)].filter(Boolean).join(" ") ||
      safeStr(landlord?.user_id) ||
      safeStr(userId);

    const landlordAddressLine1 =
      safeStr(landlord?.address_line1) || safeStr(profile?.address_line1) || safeStr(landlord?.address) || "";
    const landlordAddressLine2 = safeStr(landlord?.address_line2) || safeStr(profile?.address_line2) || "";
    const landlordPostal = safeStr(landlord?.postal_code) || safeStr(profile?.postal_code) || "";
    const landlordCity = safeStr(landlord?.city) || safeStr(profile?.city) || "";
    const landlordCountry = safeStr(landlord?.country) || safeStr(profile?.country) || "FR";

    const landlordAddress = [
      [landlordAddressLine1, landlordAddressLine2].filter(Boolean).join(" "),
      [landlordPostal, landlordCity].filter(Boolean).join(" "),
      landlordCountry,
    ]
      .filter(Boolean)
      .join(" • ");

    const issuePlace =
      safeStr(landlord?.default_issue_place) ||
      safeStr(landlord?.default_city) ||
      safeStr(landlord?.city) ||
      safeStr(profile?.city) ||
      "";

    const primaryTenantName = safeStr(tenant?.full_name) || safeStr(lease?.tenant_name) || "Locataire";
    // Le colocataire est solidaire du paiement au même titre que le locataire
    // principal — la quittance doit nommer les deux, pas seulement celui
    // enregistré comme tenant_id sur le bail. Lu en direct sur sa fiche
    // (co_tenant_id), pas sur lease.co_tenant_name qui n'est qu'un instantané
    // figé à sa sélection et ne serait plus à jour après un renommage.
    const coTenantName = safeStr(coTenant?.full_name) || safeStr(lease?.co_tenant_name);
    const tenantName = coTenantName ? `${primaryTenantName} et ${coTenantName}` : primaryTenantName;
    const tenantEmail = safeStr(tenant?.email) || "";

    const propertyLabel = safeStr(property?.label) || safeStr(lease?.property_label) || "Bien";
    const propertyAddressLine =
      [
        safeStr(property?.address_line1),
        safeStr(lot?.label) || safeStr(property?.address_line2),
        [safeStr(property?.postal_code), safeStr(property?.city)].filter(Boolean).join(" "),
        safeStr(property?.country || "FR"),
      ]
        .filter(Boolean)
        .join(", ") || "—";

    // ✅ adresse “locataire” = adresse du bien loué
    const tenantAddress = propertyAddressLine;

    const paymentMethod = safeStr((payment as any)?.payment_method) || safeStr(landlord?.default_payment_method) || safeStr(lease?.payment_method) || "";

    const defaultText = buildDefaultQuittanceText({
      landlordFullName: landlordName,
      landlordAddressLine: landlordAddress.replace(/ • /g, " "),
      tenantName,
      tenantAddressLine: tenantAddress,
      propertyAddressLine: propertyAddressLine,
      periodStart,
      periodEnd,
      totalAmount,
      rentAmount,
      chargesAmount,
      paymentMethod: paymentMethod || null,
      issuePlace: issuePlace || null,
      issueDateISO,
      isProfessional: lease?.lease_kind === "professional" || lease?.lease_kind === "commercial",
    });

    const finalText =
      typeof contentText === "string" && safeStr(contentText)
        ? safeStr(contentText)
        : defaultText;

    const periodLabel = `Période du ${formatDateFR(periodStart)} au ${formatDateFR(periodEnd)}`;
    const issueDateLabel = issuePlace ? `Émise le ${formatDateFR(issueDateISO)} · ${issuePlace}` : `Émise le ${formatDateFR(issueDateISO)}`;

    const receiptNumber = receiptNumberSeq || `QU-${periodStart.slice(0, 7).replace("-", ".")}-${String(receipt.id).slice(0, 6).toUpperCase()}`;

    const html = htmlTemplatePremium({
      receiptNumber,
      periodLabel,
      issueDateLabel,

      landlordName,
      landlordAddress: landlordAddress || "—",
      landlordInitials: initials(landlordName),

      tenantName,
      tenantAddress,
      tenantInitials: initials(tenantName),

      propertyAddress: propertyAddressLine,

      rent: euro(rentAmount),
      charges: euro(chargesAmount),
      total: euro(totalAmount),

      textBlock: finalText,

      signatureName: landlordName,
    });

    const pdfBuf = await renderPdfFromHtml(html);

    const tenantSlug = slugFilePart(tenantName);
    const pStart = safeFileDatePart(periodStart);
    const pEnd = safeFileDatePart(periodEnd);
    const filename = `quittance-${tenantSlug}-${pStart}_au_${pEnd}.pdf`;

    const storagePath = `${userId}/${receipt.lease_id}/${receipt.id}/${filename}`;

    const up = await supabaseAdmin.storage.from("rent-receipts-pdfs").upload(storagePath, pdfBuf, {
      contentType: "application/pdf",
      upsert: true,
    });
    if (up.error) return res.status(500).json({ error: `Upload PDF échoué: ${up.error.message}` });
    invalidateStorageCache(String(userId));

    const pdfUrl = `rent-receipts-pdfs:${storagePath}`;

    // --- update receipt (pas de finance)
    const upd2 = await supabaseAdmin
      .from("rent_receipts")
      .update({
        pdf_url: pdfUrl,
        content_text: finalText,
        status: receipt.status || "generated",
        ...(receiptNumberSeq ? { receipt_number: receiptNumberSeq } : {}),
      })
      .eq("id", receipt.id);

    if (upd2.error) {
      return res.status(500).json({ error: `Update quittance échoué: ${upd2.error.message}` });
    }

    const signed = await supabaseAdmin.storage.from("rent-receipts-pdfs").createSignedUrl(storagePath, 60 * 10);
    if (signed.error) return res.status(500).json({ error: `Signed URL échoué: ${signed.error.message}` });

    return res.status(200).json({
      ok: true,
      receipt_id: receipt.id,
      pdf_url: pdfUrl,
      storage_path: storagePath,
      filename,
      signedUrl: signed.data?.signedUrl || null,
      yyyymm: yyyymmFrom(periodStart),
    });
  } catch (e: any) {
    console.error("[api/receipts/generate] error:", e);
    return res.status(500).json({ error: e?.message || "Erreur interne" });
  }
}

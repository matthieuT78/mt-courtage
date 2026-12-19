// lib/landlord/assistantTools.ts
//
// Registre des actions que l'assistant IA du cockpit bailleur peut proposer.
// Chaque outil qui écrit en base réutilise la logique de validation déjà en
// place (routes API existantes, fonctions de gating par plan) au lieu de la
// redéfinir — voir le plan d'implémentation pour le détail de ce choix.
import Anthropic from "@anthropic-ai/sdk";
import { supabaseAdmin } from "../supabaseAdmin";
import { getServerUserPlan } from "../serverPermissions";
import { landlordMaxActiveProperties } from "../permissions";
import { getLeaseRentPeriod } from "../rentPeriod";
import { getLeasePaymentDueDate } from "../rentSchedule";
import { LMNP_REQUIRED_ITEMS, getLmnpItemStatus, propertyRequiresLmnpInventory, lotRequiresLmnpInventory, FURNISHED_LEASE_KINDS } from "./lmnpInventory";
import { dateToIrlQuarter, type IrlEntry } from "../irlData";
import { getIrlTable } from "../irlService";
import { expectedLeaseEndDate } from "./leaseRenewal";
import { randomUUID } from "crypto";
import { LEASE_CONTRACT_BUCKET, externalContractPdfPath, isLeaseContractKind } from "../leaseContract";
import { invalidateStorageCache } from "../storageQuota";
import { callCostUsd } from "./assistantCost";
import { overlapDaysInclusive, daysInclusive } from "./dateOverlap";
import { isSelectableLeaseLike } from "./archiveFilters";

export type AssistantToolContext = {
  userId: string;
  bearerToken: string;
  baseUrl: string;
};

export type AssistantTool = {
  name: string;
  description: string;
  input_schema: Record<string, any>;
  // Un outil "mutates" ne s'exécute jamais directement depuis le tool_use de
  // Claude : la route de chat renvoie d'abord une carte de confirmation, et
  // ne rappelle execute() qu'après un clic explicite côté utilisateur.
  mutates: boolean;
  // Un outil "navigate" n'écrit rien : il s'exécute tout de suite (comme une
  // lecture) et son résultat inclut un champ "navigation" que la route de
  // chat remonte au front pour afficher un bouton "Ouvrir" qui déclenche une
  // vraie navigation dans le cockpit (deep-link), au lieu de faire agir
  // l'assistant sur des écrans complexes/sensibles (contrat de bail, EDL...).
  navigate?: boolean;
  // Un outil "download_batch" ne mute rien mais déclenche, une fois confirmé
  // et exécuté, le téléchargement automatique de plusieurs fichiers côté
  // navigateur (voir AssistantChat.tsx) — son résultat doit inclure un champ
  // "files": Array<{ receipt_id: string; label: string }>.
  download_batch?: boolean;
  execute: (ctx: AssistantToolContext, args: Record<string, any>) => Promise<Record<string, any>>;
  // Résumé lisible affiché sur la carte de confirmation, indépendant de la
  // phrase écrite par Claude : résout les ids (bien, lot, locataire, bail) en
  // noms réels plutôt que de faire confiance à la formulation du modèle.
  summarize?: (ctx: AssistantToolContext, args: Record<string, any>) => Promise<Array<{ label: string; value: string }>>;
};

async function callInternalApi(ctx: AssistantToolContext, path: string, body: Record<string, any>) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ctx.bearerToken}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `Erreur lors de l'appel à ${path}.`);
  return data;
}

function requireAdmin() {
  if (!supabaseAdmin) throw new Error("Supabase admin non configuré.");
  return supabaseAdmin;
}

// Réplique exacte des helpers d'occupation de SectionBiens.tsx (composant cockpit) :
// on ne peut pas les importer depuis un composant React côté serveur, donc on
// garde les deux copies en phase à la main plutôt que d'introduire un import
// client->serveur artificiel.
function normalizeDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(String(value).slice(0, 10) + "T00:00:00");
  return Number.isNaN(date.getTime()) ? null : date;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function daysBetween(start: Date, end: Date) {
  return Math.max(0, Math.ceil((end.getTime() - start.getTime()) / 86400000));
}

function isLeaseUsable(lease: any) {
  const status = String(lease?.status || "").toLowerCase();
  return status !== "draft" && status !== "archived";
}

function isLeaseCurrent(lease: any, now: Date) {
  if (String(lease?.status || "").toLowerCase() !== "active") return false;
  const start = normalizeDate(lease?.start_date);
  const end = normalizeDate(lease?.end_date);
  if (!start || start.getTime() > now.getTime()) return false;
  return !end || end.getTime() >= now.getTime();
}

function occupancyDaysForWindow(leases: any[], windowStart: Date, windowEnd: Date) {
  const intervals = leases
    .filter(isLeaseUsable)
    .map((lease) => {
      const start = normalizeDate(lease?.start_date);
      const rawEnd = normalizeDate(lease?.end_date);
      if (!start) return null;
      const end = rawEnd ? addDays(rawEnd, 1) : windowEnd;
      const clippedStart = new Date(Math.max(start.getTime(), windowStart.getTime()));
      const clippedEnd = new Date(Math.min(end.getTime(), windowEnd.getTime()));
      return clippedEnd.getTime() > clippedStart.getTime() ? { start: clippedStart, end: clippedEnd } : null;
    })
    .filter(Boolean)
    .sort((a: any, b: any) => a.start.getTime() - b.start.getTime()) as Array<{ start: Date; end: Date }>;

  const merged: Array<{ start: Date; end: Date }> = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (!last || interval.start.getTime() > last.end.getTime()) {
      merged.push({ ...interval });
    } else if (interval.end.getTime() > last.end.getTime()) {
      last.end = interval.end;
    }
  }
  return merged.reduce((total, interval) => total + daysBetween(interval.start, interval.end), 0);
}

const PROPERTY_TYPE_ENUM = ["apartment", "house", "building", "garage", "parking", "commercial", "land", "other"];
const PROPERTY_TYPE_LABEL: Record<string, string> = {
  apartment: "Appartement",
  house: "Maison",
  building: "Immeuble (plusieurs lots)",
  garage: "Garage",
  parking: "Parking",
  commercial: "Local commercial",
  land: "Terrain",
  other: "Autre",
};

function euro(n: unknown) {
  const value = Number(n || 0);
  return `${value.toLocaleString("fr-FR")} €`;
}

async function resolvePropertyLabel(admin: NonNullable<typeof supabaseAdmin>, userId: string, propertyId?: string | null, lotId?: string | null) {
  if (!propertyId) return "—";
  const { data: property } = await admin.from("properties").select("label").eq("id", propertyId).eq("user_id", userId).maybeSingle();
  if (!property) return "—";
  let label = property.label || "Bien";
  if (lotId) {
    const { data: lot } = await admin.from("property_lots").select("label").eq("id", lotId).eq("user_id", userId).maybeSingle();
    if (lot?.label) label += ` — ${lot.label}`;
  }
  return label;
}

async function resolveTenantName(admin: NonNullable<typeof supabaseAdmin>, userId: string, tenantId?: string | null) {
  if (!tenantId) return "—";
  const { data: tenant } = await admin.from("tenants").select("full_name").eq("id", tenantId).eq("user_id", userId).maybeSingle();
  return tenant?.full_name || "—";
}

async function resolveLeaseSummary(admin: NonNullable<typeof supabaseAdmin>, userId: string, leaseId?: string | null) {
  if (!leaseId) return null;
  const { data: lease } = await admin.from("leases").select("property_id,lot_id,tenant_id").eq("id", leaseId).eq("user_id", userId).maybeSingle();
  if (!lease) return null;
  const [propertyLabel, tenantName] = await Promise.all([
    resolvePropertyLabel(admin, userId, lease.property_id, lease.lot_id),
    resolveTenantName(admin, userId, lease.tenant_id),
  ]);
  return { propertyLabel, tenantName };
}

async function resolvePropertyAddress(admin: NonNullable<typeof supabaseAdmin>, userId: string, propertyId?: string | null, lotId?: string | null) {
  if (!propertyId) return "";
  const { data: property } = await admin.from("properties").select("label,address_line1,postal_code,city").eq("id", propertyId).eq("user_id", userId).maybeSingle();
  if (!property) return "";
  const address = [property.address_line1, property.postal_code, property.city].filter(Boolean).join(", ");
  return address || property.label || "";
}

async function resolveLandlordIdentity(admin: NonNullable<typeof supabaseAdmin>, userId: string) {
  const { data: profile } = await admin.from("profiles").select("full_name,address_line1,postal_code,city").eq("id", userId).maybeSingle();
  const landlordName = profile?.full_name || "";
  const landlordAddress = profile
    ? [profile.address_line1, [profile.postal_code, profile.city].filter(Boolean).join(" ")].filter(Boolean).join(", ")
    : "";
  return { landlordName, landlordAddress };
}

function fmtDateFr(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(String(iso).slice(0, 10) + "T00:00:00");
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("fr-FR");
}

// Même logique de trimestre IRL par défaut que le panneau de révision du
// cockpit (IrlRevisionPanel dans SectionRevision.tsx) : le trimestre de la
// date de signature, avec repli sur le trimestre disponible le plus proche si
// pas de correspondance exacte — pour ne jamais faire deviner un trimestre à
// Claude. Note : irl_reference (lu par le panneau via un cast "as any") n'est
// pas une colonne de la table leases — vit uniquement dans le payload JSON du
// contrat de bail — donc jamais utilisable ici sans une requête séparée.
function findIrlByQuarter(table: IrlEntry[], quarter: string): IrlEntry | null {
  return table.find((e) => e.quarter === quarter) || null;
}

function computeDefaultRefQuarter(lease: { start_date?: string | null }, irlTable: IrlEntry[]): string {
  if (!lease.start_date) return "";
  const exact = dateToIrlQuarter(lease.start_date);
  if (findIrlByQuarter(irlTable, exact)) return exact;
  const [sy, sq] = exact.split("-T").map(Number);
  const startNum = sy * 4 + sq;
  for (const entry of irlTable) {
    const [ey, eq] = entry.quarter.split("-T").map(Number);
    if (ey * 4 + eq <= startNum) return entry.quarter;
  }
  return irlTable[irlTable.length - 1]?.quarter || "";
}

// Catégories Finance exposées à Loky — hors "rent" (géré uniquement via les
// quittances, jamais une écriture manuelle qui compterait le loyer deux fois)
// et "deposit_*" (gérées par le tool manage_deposit dédié, qui garde la
// cohérence avec les champs deposit_* du bail).
const FINANCE_CATEGORY_LABEL: Record<string, string> = {
  fees: "Frais plateforme / conciergerie",
  management: "Gestion / agence",
  repairs: "Entretien / travaux",
  copro: "Copropriété (non récupérable)",
  insurance: "Assurance (PNO/GLI…)",
  tax: "Taxe foncière",
  utilities: "Eau/élec/internet",
  charges_recovered: "Charges récupérées / refacturées",
  regularization: "Régularisation de charges",
  loan: "Crédit (mensualité)",
  other: "Autre",
  rent: "Loyer (quittance)",
  deposit_collected: "Caution reçue",
  deposit_returned: "Caution restituée",
  deposit_retained: "Retenue sur caution",
};

// Doit rester synchrone avec le check SQL de property_events.kind
// (supabase/migrations/20261202150000_property_events.sql) et avec
// EVENT_KIND_LABELS côté lecture (pages/api/landlord/property-history.ts).
const EVENT_KIND_LABEL: Record<string, string> = {
  sinistre: "Sinistre",
  reparation: "Réparation",
  entretien: "Entretien",
  autre: "Événement",
};

// Réplique exacte du scoring de dossier de SectionCandidatures.tsx (composant
// cockpit, fonctions computeScoreBreakdown/scoreProfile/profileBadge) — même
// raison que les helpers d'occupation plus haut : pas d'import client->serveur
// possible, les deux copies doivent être tenues à la main en phase.
const CANDIDATURE_SITUATION_SCORE: Record<string, number> = {
  fonctionnaire: 30, CDI: 25, retraite: 24,
  CDI_essai: 18, CDD: 14, independant: 10,
  etudiant: 6, autre: 5,
};

function scoreCandidatureProfile(c: any, listing: any): number {
  const totalRent = Number(listing.rent_amount || 0) + Number(listing.charges_amount || 0);
  const required = totalRent * Number(listing.income_ratio || 0);
  const candidateIncome = Number(c.net_monthly_income || 0);
  const guarantorDocsVerified = Boolean(c.guarantor_docs_identity && c.guarantor_docs_payslips);
  let referenceIncome = candidateIncome;
  if (c.has_guarantor && c.guarantor_type === "individual" && c.guarantor_income && guarantorDocsVerified) {
    referenceIncome = Math.max(candidateIncome, Number(c.guarantor_income || 0));
  } else if (c.has_guarantor && c.guarantor_type === "visale") {
    referenceIncome = Math.max(candidateIncome, required);
  }
  const ratio = required > 0 ? referenceIncome / required : 0;
  const incomeScore = ratio >= 1.5 ? 40 : ratio >= 1.25 ? 35 : ratio >= 1.0 ? 28 : ratio >= 0.85 ? 18 : ratio >= 0.67 ? 8 : 0;
  const situScore = CANDIDATURE_SITUATION_SCORE[c.professional_situation ?? ""] ?? 0;
  const docsScore = [c.docs_identity, c.docs_payslips, c.docs_tax, c.docs_address].filter(Boolean).length * 5;
  const guarantorScore = c.has_guarantor ? 10 : 0;
  return Math.min(100, incomeScore + situScore + docsScore + guarantorScore);
}

function candidatureProfileLevel(score: number): string {
  if (score >= 72) return "Profil solide";
  if (score >= 48) return "Profil acceptable";
  return "Profil risqué";
}

export const assistantTools: AssistantTool[] = [
  {
    name: "list_properties",
    description: "Liste les biens du compte (id, libellé, type, adresse, ville, statut, services délégués à une agence le cas échéant). delegated_services peut contenir 'bail_edl' : dans ce cas, le contrat de bail ET l'état des lieux sont gérés par une agence externe — lokt.fr ne propose alors que l'import du PDF fourni par l'agence, pas la saisie guidée. À utiliser pour retrouver l'id d'un bien mentionné par son nom ou son adresse avant toute autre action.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    execute: async (ctx) => {
      const admin = requireAdmin();
      const { data, error } = await admin
        .from("properties")
        .select("id,label,type,address_line1,city,status,delegated_services,delegation_agency_name")
        .eq("user_id", ctx.userId)
        .neq("status", "archived")
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return { properties: data || [] };
    },
  },
  {
    name: "list_lots",
    description: "Liste les lots d'un immeuble (bien de type 'building'). Nécessaire avant de créer un bail ou une annonce sur un immeuble à plusieurs lots.",
    input_schema: {
      type: "object",
      properties: { property_id: { type: "string", description: "Id du bien immeuble (obtenu via list_properties)." } },
      required: ["property_id"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data, error } = await admin
        .from("property_lots")
        .select("id,label,surface_m2,status")
        .eq("user_id", ctx.userId)
        .eq("property_id", String(args.property_id))
        .neq("status", "archived")
        .order("sort_order", { ascending: true });
      if (error) throw new Error(error.message);
      return { lots: data || [] };
    },
  },
  {
    name: "list_tenants",
    description: "Liste les locataires du compte (id, nom, email). À utiliser pour retrouver l'id d'un locataire mentionné par son nom avant de créer un bail.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    execute: async (ctx) => {
      const admin = requireAdmin();
      const { data, error } = await admin
        .from("tenants")
        .select("id,full_name,email")
        .eq("user_id", ctx.userId)
        .order("created_at", { ascending: false });
      if (error) throw new Error(error.message);
      return { tenants: data || [] };
    },
  },
  {
    name: "list_leases",
    description: "Liste les baux du compte avec le bien et le locataire associés, y compris le dépôt de garantie (montant prévu, encaissé, restitué/retenu) et receipts_disabled (bail délégué à une agence : aucune quittance lokt n'est jamais générée pour ce bail, par conception — ne jamais présenter ça comme une anomalie). Utile pour retrouver le lease_id d'un bail existant ou répondre directement à une question sur la caution.",
    input_schema: {
      type: "object",
      properties: { status: { type: "string", enum: ["active", "ended"], description: "Filtre optionnel sur le statut du bail." } },
      required: [],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      let query = admin
        .from("leases")
        .select(
          "id,status,property_id,lot_id,tenant_id,co_tenant_id,co_tenant_name,co_tenant_email,rent_amount,charges_amount,start_date,end_date,deposit_amount,deposit_paid_at,deposit_paid_amount,deposit_returned_at,deposit_returned_amount,deposit_retained_amount,deposit_retained_reason,receipts_disabled"
        )
        .eq("user_id", ctx.userId)
        .order("created_at", { ascending: false });
      if (args.status) query = query.eq("status", String(args.status));
      const { data: leases, error } = await query;
      if (error) throw new Error(error.message);
      const propertyIds = Array.from(new Set((leases || []).map((l: any) => l.property_id).filter(Boolean)));
      const tenantIds = Array.from(
        new Set((leases || []).flatMap((l: any) => [l.tenant_id, l.co_tenant_id]).filter(Boolean))
      );
      const [{ data: properties }, { data: tenants }] = await Promise.all([
        propertyIds.length
          ? admin.from("properties").select("id,label").eq("user_id", ctx.userId).in("id", propertyIds)
          : Promise.resolve({ data: [] as any[] }),
        tenantIds.length
          ? admin.from("tenants").select("id,full_name").eq("user_id", ctx.userId).in("id", tenantIds)
          : Promise.resolve({ data: [] as any[] }),
      ]);
      const propertyById = new Map((properties || []).map((p: any) => [p.id, p.label]));
      const tenantById = new Map((tenants || []).map((t: any) => [t.id, t.full_name]));
      return {
        leases: (leases || []).map((l: any) => ({
          ...l,
          property_label: propertyById.get(l.property_id) || null,
          tenant_name: tenantById.get(l.tenant_id) || null,
          co_tenant_name: l.co_tenant_id ? tenantById.get(l.co_tenant_id) || l.co_tenant_name || null : null,
        })),
      };
    },
  },
  {
    name: "update_lease_reminder_email",
    description: "Modifie l'email de notification du bailleur pour un bail précis — celui qui reçoit les confirmations de paiement en un clic et les relances automatiques (alerte 'Email bailleur manquant', champ reminder_email renvoyé par list_leases). À utiliser si l'utilisateur veut recevoir ces notifications sur une autre adresse que celle de son compte, ou pour corriger un bail où ce champ est vide. Omettre reminder_email (ou envoyer une chaîne vide) remet l'email du compte par défaut.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        reminder_email: { type: "string", description: "Nouvel email de notification. Vide/omis = revient à l'email du compte." },
      },
      required: ["lease_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin.from("leases").select("id").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      let email = args.reminder_email != null ? String(args.reminder_email).trim() : "";
      if (!email) {
        const { data: authUser } = await admin.auth.admin.getUserById(ctx.userId);
        email = authUser?.user?.email || "";
      }
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Email de notification invalide.");

      const { error } = await admin
        .from("leases")
        .update({ reminder_email: email, updated_at: new Date().toISOString() })
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId);
      if (error) throw new Error(error.message);
      return { ok: true, reminder_email: email };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "Nouvel email de notification", value: args.reminder_email ? String(args.reminder_email) : "Email du compte (par défaut)" });
      return rows;
    },
  },
  {
    name: "list_rent_payments",
    description: "Donne le statut de paiement du loyer d'un bail pour un ou plusieurs mois : payé (avec date, montant et si une quittance a réellement été générée) ou non encore payé (avec l'échéance attendue). À utiliser pour répondre directement à 'est-ce que X a payé son loyer ?' ou 'pourquoi je n'ai pas de quittance ?' — ne redirige jamais ces questions vers open_quittances, et ne déduis jamais qu'une quittance existe du simple fait qu'un loyer est payé : utilise le champ has_receipt, jamais une supposition. Si un mois renvoie out_of_lease_range=true, ce mois est simplement antérieur au début du bail (lease_start_date) ou postérieur à sa fin (lease_end_date) : dis-le explicitement, ne présente JAMAIS ça comme un loyer manquant/en retard, et ne propose jamais de le confirmer ou de relancer le locataire pour ce mois-là.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_month: { type: "string", description: "Mois à vérifier, format YYYY-MM. Par défaut le mois en cours (voir la date du jour donnée en instructions)." },
        months: { type: "number", description: "Nombre de mois à vérifier en remontant depuis period_month, 1 par défaut (max 12)." },
      },
      required: ["lease_id"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,start_date,end_date,rent_amount,charges_amount,payment_day,payment_type,receipts_disabled")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      const monthsCount = Math.min(12, Math.max(1, Number(args.months) || 1));
      const baseMonth = /^\d{4}-\d{2}$/.test(String(args.period_month || "")) ? String(args.period_month) : new Date().toISOString().slice(0, 7);
      const [baseYear, baseMonthNum] = baseMonth.split("-").map(Number);
      const months = Array.from({ length: monthsCount }, (_, i) => {
        const d = new Date(Date.UTC(baseYear, baseMonthNum - 1 - i, 1));
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      });

      // Un mois hors bail (avant le début, après la fin) doit rester dans la
      // réponse au lieu d'être simplement omis : un tableau vide est ambigu pour
      // le modèle (aucun moyen de distinguer "hors bail" de "rien en base"), ce
      // qui l'amenait à présenter un mois antérieur au bail comme un loyer
      // manquant/en retard et à proposer de le confirmer ou de relancer dessus.
      const monthPeriods = months.map((m) => ({ month: m, period: getLeaseRentPeriod(lease, m) }));
      const validPeriods = monthPeriods.filter((mp) => mp.period) as Array<{ month: string; period: NonNullable<ReturnType<typeof getLeaseRentPeriod>> }>;

      const [{ data: paymentsRows }, { data: receiptsRows }] = validPeriods.length
        ? await Promise.all([
            admin
              .from("rent_payments")
              .select("period_start,period_end,paid_at,total_amount,payment_method")
              .eq("lease_id", args.lease_id)
              .in("period_start", validPeriods.map((mp) => mp.period.periodStart)),
            admin
              .from("rent_receipts")
              .select("period_start,status,pdf_url")
              .eq("lease_id", args.lease_id)
              .in("period_start", validPeriods.map((mp) => mp.period.periodStart)),
          ])
        : [{ data: [] as any[] }, { data: [] as any[] }];
      const byStart = new Map((paymentsRows || []).map((row: any) => [row.period_start, row]));
      const receiptByStart = new Map((receiptsRows || []).map((row: any) => [row.period_start, row]));

      const leaseStart = lease.start_date ? String(lease.start_date).slice(0, 10) : null;
      const leaseEnd = lease.end_date ? String(lease.end_date).slice(0, 10) : null;

      return {
        receipts_disabled: !!lease.receipts_disabled,
        payments: monthPeriods.map(({ month, period }) => {
          if (!period) {
            const beforeStart = leaseStart ? `${month}-01` < leaseStart : false;
            return {
              period_month: month,
              out_of_lease_range: true,
              reason: beforeStart ? "before_lease_start" : "after_lease_end",
              lease_start_date: leaseStart,
              lease_end_date: leaseEnd,
            };
          }
          const row = byStart.get(period.periodStart) as any;
          const receipt = receiptByStart.get(period.periodStart) as any;
          const dueDate = getLeasePaymentDueDate(lease, month);
          return {
            period_start: period.periodStart,
            period_end: period.periodEnd,
            due_date: dueDate ? dueDate.toISOString().slice(0, 10) : null,
            expected_amount: period.total,
            paid: !!row?.paid_at,
            paid_at: row?.paid_at || null,
            paid_amount: row?.total_amount ?? null,
            payment_method: row?.payment_method || null,
            has_receipt: !!receipt?.pdf_url,
          };
        }),
      };
    },
  },
  {
    name: "extract_lease_document",
    description: "Analyse un document PDF (ex. un bail déjà rédigé par une agence) que l'utilisateur vient de joindre dans la conversation, et en extrait les informations locataire/bien/bail sous forme structurée. À appeler dès qu'un message utilisateur contient une annotation '[Pièce jointe : chemin_document=\"...\", nom_fichier=\"...\"]' — utilise EXACTEMENT le chemin et le nom donnés dans cette annotation comme staging_path/file_name, ne les invente et ne les modifie jamais. Ne crée rien : présente ensuite à l'utilisateur ce qui a été compris (avec les champs manquants ou incertains signalés dans notes) et demande explicitement s'il souhaite créer le locataire/bien/bail correspondants avant d'appeler le moindre outil d'écriture — ne les enchaîne jamais automatiquement à la suite de cet outil. Une fois le bail effectivement créé (create_lease confirmé) à partir de ce document, propose ensuite d'appeler attach_lease_document avec le même staging_path/file_name pour classer le PDF original dans le bail.",
    input_schema: {
      type: "object",
      properties: {
        staging_path: { type: "string", description: "Chemin exact donné dans l'annotation [Pièce jointe : chemin_document=\"...\"] du message utilisateur." },
        file_name: { type: "string", description: "Nom de fichier donné dans la même annotation (nom_fichier=\"...\")." },
      },
      required: ["staging_path"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const path = String(args.staging_path || "");
      // Un utilisateur ne doit jamais pouvoir faire lire un fichier hors de son
      // propre emplacement de transit (ex. en donnant le chemin d'un autre
      // compte) : la seule garantie qu'on ait ici est ce préfixe, imposé côté
      // serveur par document-upload-url.ts, jamais choisi par le client.
      if (!path.startsWith(`${ctx.userId}/loky-imports/`)) {
        throw new Error("Document introuvable ou non autorisé.");
      }
      const { data: file, error: downloadError } = await admin.storage.from(LEASE_CONTRACT_BUCKET).download(path);
      if (downloadError || !file) throw new Error("Document introuvable — a-t-il bien fini d'être envoyé ?");
      const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");

      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new Error("Extraction indisponible (clé API manquante).");
      const client = new Anthropic({ apiKey });
      // Sonnet plutôt que le modèle Haiku utilisé pour la conversation : un bail
      // scanné par une agence est souvent une image de mauvaise qualité, la
      // lecture de document bénéficie nettement d'un modèle plus capable — ce
      // n'est qu'un seul appel ponctuel par import, pas le coût de la boucle.
      const model = process.env.ANTHROPIC_DOCUMENT_MODEL || "claude-sonnet-5";
      const response = await client.messages.create({
        model,
        max_tokens: 1500,
        messages: [
          {
            role: "user",
            content: [
              { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } },
              {
                type: "text",
                text: `Ce document est probablement un bail de location. Extrais les informations dans EXACTEMENT ce format JSON, sans aucun texte avant ou après, sans bloc markdown \`\`\` :
{
  "is_lease": boolean (false si ce document n'est manifestement pas un bail de location),
  "tenant": { "full_name": string|null, "email": string|null, "phone": string|null },
  "property": { "label": string|null (nom court, ex. "Appartement rue de Paris"), "address_line1": string|null, "postal_code": string|null, "city": string|null, "type": "apartment"|"house"|"commercial"|"land"|"other"|null, "surface_m2": number|null, "rooms": number|null },
  "lease": { "start_date": string|null (YYYY-MM-DD), "end_date": string|null (YYYY-MM-DD), "rent_amount": number|null, "charges_amount": number|null, "deposit_amount": number|null, "payment_day": number|null, "lease_kind": "furnished_primary"|"furnished_student"|"mobility"|"empty_primary"|"professional"|"commercial"|"other"|null },
  "notes": string (en français, signale ce qui est absent du document, ambigu, ou qu'il faudra faire confirmer par l'utilisateur — chaîne vide si rien à signaler)
}
N'invente jamais une valeur absente du document : utilise null. Les montants sont en euros, nombres sans symbole.`,
              },
            ],
          },
        ],
      });
      const extraCostUsd = callCostUsd(response.usage as any, model);
      const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
      let parsed: Record<string, any>;
      try {
        const raw = (textBlock?.text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Le document n'a pas pu être analysé (réponse inattendue). Réessaie, ou renseigne les informations manuellement.");
      }
      if (parsed.is_lease === false) {
        return { is_lease: false, notes: parsed.notes || "Ce document ne ressemble pas à un bail de location.", _extra_cost_usd: extraCostUsd };
      }
      return { ...parsed, staging_path: path, file_name: args.file_name || null, _extra_cost_usd: extraCostUsd };
    },
  },
  {
    name: "extract_invoice_document",
    description: "Analyse un document PDF (facture fournisseur : travaux, assurance, taxe, copropriété...) que l'utilisateur vient de joindre dans la conversation, et en extrait fournisseur/montant/date/catégorie sous forme structurée. À appeler dès qu'un message utilisateur contient une annotation '[Pièce jointe : chemin_document=\"...\", nom_fichier=\"...\"]' ET que le contexte laisse penser à une facture plutôt qu'à un bail (sinon utiliser extract_lease_document) — utilise EXACTEMENT le chemin et le nom donnés dans cette annotation comme staging_path/file_name, ne les invente et ne les modifie jamais. Ne crée rien : présente ensuite à l'utilisateur ce qui a été compris (avec les champs manquants ou incertains signalés dans notes) et demande explicitement confirmation avant d'appeler add_finance_transaction. Une fois cette écriture créée et confirmée, propose ensuite d'appeler attach_invoice_document avec le même staging_path/file_name pour classer la facture d'origine dans cette écriture.",
    input_schema: {
      type: "object",
      properties: {
        staging_path: { type: "string", description: "Chemin exact donné dans l'annotation [Pièce jointe : chemin_document=\"...\"] du message utilisateur." },
        file_name: { type: "string", description: "Nom de fichier donné dans la même annotation (nom_fichier=\"...\")." },
      },
      required: ["staging_path"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const path = String(args.staging_path || "");
      if (!path.startsWith(`${ctx.userId}/loky-imports/`)) {
        throw new Error("Document introuvable ou non autorisé.");
      }
      const { data: file, error: downloadError } = await admin.storage.from(LEASE_CONTRACT_BUCKET).download(path);
      if (downloadError || !file) throw new Error("Document introuvable — a-t-il bien fini d'être envoyé ?");
      const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");

      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new Error("Extraction indisponible (clé API manquante).");
      const client = new Anthropic({ apiKey });
      const model = process.env.ANTHROPIC_DOCUMENT_MODEL || "claude-sonnet-5";
      const response = await client.messages.create({
        model,
        max_tokens: 1000,
        messages: [
          {
            role: "user",
            content: [
              { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } },
              {
                type: "text",
                text: `Ce document est probablement une facture fournisseur liée à un bien locatif. Extrais les informations dans EXACTEMENT ce format JSON, sans aucun texte avant ou après, sans bloc markdown \`\`\` :
{
  "is_invoice": boolean (false si ce document n'est manifestement pas une facture/justificatif de dépense),
  "vendor": string|null (nom du fournisseur/émetteur),
  "amount": number|null (montant TTC total à payer, en euros, sans symbole),
  "invoice_date": string|null (YYYY-MM-DD, date de la facture ou d'échéance),
  "category": one of ["fees","management","repairs","copro","insurance","tax","utilities","charges_recovered","regularization","loan","other"]|null — devine la plus probable parmi : fees=frais plateforme/conciergerie, management=gestion/agence, repairs=entretien/travaux (plombier, électricien...), copro=charges de copropriété, insurance=assurance (PNO/GLI...), tax=taxe foncière, utilities=eau/électricité/internet, charges_recovered=charges récupérées/refacturées, regularization=régularisation de charges, loan=crédit/mensualité, other=si aucune ne correspond clairement,
  "label": string|null (libellé court, ex. "Facture Plombier Dupont"),
  "notes": string (en français, signale ce qui est absent du document, ambigu, ou une éventuelle distinction HT/TVA/TTC visible — chaîne vide si rien à signaler)
}
N'invente jamais une valeur absente du document : utilise null. Les montants sont en euros, nombres sans symbole.`,
              },
            ],
          },
        ],
      });
      const extraCostUsd = callCostUsd(response.usage as any, model);
      const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
      let parsed: Record<string, any>;
      try {
        const raw = (textBlock?.text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Le document n'a pas pu être analysé (réponse inattendue). Réessaie, ou renseigne les informations manuellement.");
      }
      if (parsed.is_invoice === false) {
        return { is_invoice: false, notes: parsed.notes || "Ce document ne ressemble pas à une facture.", _extra_cost_usd: extraCostUsd };
      }
      return { ...parsed, staging_path: path, file_name: args.file_name || null, _extra_cost_usd: extraCostUsd };
    },
  },
  {
    name: "extract_property_tax_document",
    description: "Analyse un AVIS DE TAXE FONCIÈRE (pas une facture fournisseur) que l'utilisateur vient de joindre dans la conversation, et en extrait le montant total de taxe foncière ET, séparément, le montant de la ligne TEOM (taxe d'enlèvement des ordures ménagères) qui figure dans le détail du calcul sur ce même document. À utiliser à la place de extract_invoice_document dès que l'utilisateur mentionne la taxe foncière, la TEOM ou les ordures ménagères : extract_invoice_document ne sait extraire qu'un seul montant total, il ne peut pas isoler la ligne TEOM à l'intérieur du document — ne jamais dire à l'utilisateur que la TEOM n'est pas sur ce document avant d'avoir essayé cet outil-ci.",
    input_schema: {
      type: "object",
      properties: {
        staging_path: { type: "string", description: "Chemin exact donné dans l'annotation [Pièce jointe : chemin_document=\"...\"] du message utilisateur." },
        file_name: { type: "string", description: "Nom de fichier donné dans la même annotation (nom_fichier=\"...\")." },
      },
      required: ["staging_path"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const path = String(args.staging_path || "");
      if (!path.startsWith(`${ctx.userId}/loky-imports/`)) {
        throw new Error("Document introuvable ou non autorisé.");
      }
      const { data: file, error: downloadError } = await admin.storage.from(LEASE_CONTRACT_BUCKET).download(path);
      if (downloadError || !file) throw new Error("Document introuvable — a-t-il bien fini d'être envoyé ?");
      const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");

      const apiKey = process.env.ANTHROPIC_API_KEY;
      if (!apiKey) throw new Error("Extraction indisponible (clé API manquante).");
      const client = new Anthropic({ apiKey });
      const model = process.env.ANTHROPIC_DOCUMENT_MODEL || "claude-sonnet-5";
      const response = await client.messages.create({
        model,
        max_tokens: 500,
        messages: [
          {
            role: "user",
            content: [
              { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } },
              {
                type: "text",
                text: `Ce document est probablement un avis de taxe foncière français. Extrais les informations dans EXACTEMENT ce format JSON, sans aucun texte avant ou après, sans bloc markdown :
{
  "is_property_tax_notice": boolean (false si ce document n'est manifestement pas un avis de taxe foncière),
  "property_tax_total": number|null (montant total à payer de la taxe foncière, en euros, sans symbole — case "Montant à payer" ou total en bas de l'avis),
  "teom_amount": number|null (montant de la ligne "TEOM" ou "Taxe d'enlèvement des ordures ménagères", distincte du total — souvent une ligne à part dans le détail du calcul, pas le total),
  "year": number|null (année d'imposition visible sur l'avis),
  "notes": string (en français, signale ce qui est absent, ambigu, ou si la ligne TEOM n'apparaît pas séparément sur ce document — chaîne vide si rien à signaler)
}
N'invente jamais une valeur absente du document : utilise null.`,
              },
            ],
          },
        ],
      });
      const extraCostUsd = callCostUsd(response.usage as any, model);
      const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
      let parsed: Record<string, any>;
      try {
        const raw = (textBlock?.text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Le document n'a pas pu être analysé (réponse inattendue). Réessaie, ou renseigne les montants manuellement.");
      }
      if (parsed.is_property_tax_notice === false) {
        return { is_property_tax_notice: false, notes: parsed.notes || "Ce document ne ressemble pas à un avis de taxe foncière.", _extra_cost_usd: extraCostUsd };
      }
      return { ...parsed, staging_path: path, file_name: args.file_name || null, _extra_cost_usd: extraCostUsd };
    },
  },
  {
    name: "compute_teom_recovery",
    description: "Calcule le montant de TEOM récupérable auprès du ou des locataires pour un bien et une période de taxe donnés, à partir du montant TEOM extrait de l'avis (extract_property_tax_document). Résout automatiquement l'occupation depuis TOUS les baux du bien qui chevauchent la période (baux terminés inclus) — s'il y a eu plusieurs locataires sur l'année (changement en cours d'exercice), répartit le montant au prorata des jours d'occupation de chacun, et calcule aussi la part restant à la charge du propriétaire pour les éventuels jours de vacance locative entre deux baux. N'invente jamais ce prorata toi-même ni ne suppose un seul locataire sur toute l'année, c'est cet outil qui résout la situation réelle. La taxe foncière n'est pas une charge collective répartie par tantièmes comme les charges de copropriété : chaque lot a son propre avis, déjà spécifique à ce logement — lot_share_percent vaut donc 100 dans l'immense majorité des cas (bien simple), sans avoir besoin de le demander. Ne demander une quote-part différente que si le bien est un immeuble à plusieurs lots recevant un avis global pour tout l'immeuble.",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string" },
        period_start: { type: "string", description: "Début de la période de taxe, YYYY-MM-DD (généralement 1er janvier de l'année d'imposition)." },
        period_end: { type: "string", description: "Fin de la période de taxe, YYYY-MM-DD (généralement 31 décembre de l'année d'imposition)." },
        teom_amount: { type: "number", description: "Montant TEOM extrait de l'avis." },
        lot_share_percent: { type: "number", description: "Quote-part du lot dans la taxe foncière, en %. 100 si non précisé." },
      },
      required: ["property_id", "period_start", "period_end", "teom_amount"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const propertyId = String(args.property_id);
      const periodStart = String(args.period_start);
      const periodEnd = String(args.period_end);
      const teomAmount = Number(args.teom_amount || 0);
      const lotSharePercent = Math.min(100, Math.max(0, Number(args.lot_share_percent ?? 100)));
      const teomAfterLotShare = teomAmount * (lotSharePercent / 100);
      const periodDays = overlapDaysInclusive(periodStart, periodEnd, periodStart, periodEnd);

      const { data: leases } = await admin.from("leases").select("id,start_date,end_date,tenant_id").eq("user_id", ctx.userId).eq("property_id", propertyId);

      // Tous les baux qui chevauchent la période, pas seulement le plus long —
      // un changement de locataire en cours d'année donne plusieurs entrées.
      const overlapping = (leases || [])
        .map((l: any) => ({
          lease: l,
          occupancyStart: l.start_date > periodStart ? l.start_date : periodStart,
          occupancyEnd: l.end_date && l.end_date < periodEnd ? l.end_date : periodEnd,
          occupiedDays: overlapDaysInclusive(periodStart, periodEnd, l.start_date, l.end_date || periodEnd),
        }))
        .filter((x) => x.occupiedDays > 0)
        .sort((a, b) => (a.occupancyStart < b.occupancyStart ? -1 : a.occupancyStart > b.occupancyStart ? 1 : 0));

      const propertyLabel = await resolvePropertyLabel(admin, ctx.userId, propertyId);

      if (overlapping.length === 0) {
        return { property_label: propertyLabel, error: "Aucun bail trouvé sur ce bien ne chevauche la période de taxe indiquée — impossible de calculer un prorata d'occupation." };
      }

      const tenantIds = Array.from(new Set(overlapping.map((x) => x.lease.tenant_id).filter(Boolean)));
      const { data: tenantRows } = tenantIds.length
        ? await admin.from("tenants").select("id,full_name").in("id", tenantIds)
        : { data: [] as any[] };
      const nameByTenantId = new Map((tenantRows || []).map((t: any) => [t.id, t.full_name || "—"]));

      const tenantShares = overlapping.map((x) => {
        const rate = periodDays > 0 ? x.occupiedDays / periodDays : 0;
        return {
          lease_id: x.lease.id,
          tenant_name: nameByTenantId.get(x.lease.tenant_id) || "—",
          occupancy_start: x.occupancyStart,
          occupancy_end: x.occupancyEnd,
          occupied_days: x.occupiedDays,
          occupancy_rate_percent: Math.round(rate * 1000) / 10,
          recoverable_amount: Math.round(teomAfterLotShare * rate * 100) / 100,
        };
      });

      const coveredDays = overlapping.reduce((sum, x) => sum + x.occupiedDays, 0);
      const vacantDays = Math.max(0, periodDays - coveredDays);
      const totalRecoverable = Math.round(tenantShares.reduce((s, t) => s + t.recoverable_amount, 0) * 100) / 100;

      return {
        property_label: propertyLabel,
        period_days: periodDays,
        lot_share_percent: lotSharePercent,
        teom_amount: teomAmount,
        tenant_count: tenantShares.length,
        tenant_shares: tenantShares,
        vacant_days: vacantDays,
        total_recoverable_amount: totalRecoverable,
        owner_retained_amount: Math.round((teomAfterLotShare - totalRecoverable) * 100) / 100,
      };
    },
  },
  {
    name: "compute_preavis",
    description: "Calcule la durée légale de préavis de congé et la date de fin de préavis — même calcul que le Calculateur de préavis de la Boîte à outils. Ne couvre que les baux d'habitation (loi du 6 juillet 1989, vide ou meublé). Si lease_id est fourni, résout automatiquement le type de bail (vide/meublé) depuis lease_kind, ou renvoie une erreur explicite si le bail est professionnel/commercial/autre (régime de préavis différent, hors périmètre de cet outil) — dans ce cas, informe l'utilisateur plutôt que de deviner une durée. Zone tendue et motif du bailleur ne sont pertinents que pour un congé bailleur sur bail vide — ne les demande pas dans les autres cas.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string", description: "Pour résoudre automatiquement le type de bail (vide/meublé). Optionnel si bail_type est fourni directement." },
        bail_type: { type: "string", enum: ["vide", "meuble"], description: "Requis si lease_id est omis." },
        given_by: { type: "string", enum: ["locataire", "bailleur"], description: "Qui donne le congé." },
        motif: { type: "string", enum: ["vente", "habiter", "autre"], description: "Motif du congé bailleur — uniquement pertinent si given_by='bailleur' et bail_type='vide'." },
        zone_tendue: { type: "boolean", description: "Uniquement pertinent si given_by='locataire' et bail_type='vide' (réduit le préavis locataire à 1 mois)." },
        notification_date: { type: "string", description: "Date de notification du congé, YYYY-MM-DD. Par défaut aujourd'hui." },
      },
      required: ["given_by"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      let bailType = args.bail_type === "meuble" ? "meuble" : args.bail_type === "vide" ? "vide" : null;
      if (!bailType && args.lease_id) {
        const admin = requireAdmin();
        const { data: lease } = await admin.from("leases").select("lease_kind").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
        if (lease) {
          const kind = String(lease.lease_kind || "");
          if (FURNISHED_LEASE_KINDS.has(kind)) {
            bailType = "meuble";
          } else if (kind === "empty_primary") {
            bailType = "vide";
          } else {
            // professional/commercial/other : hors loi du 6 juillet 1989, le régime de
            // préavis n'est ni "vide" ni "meublé" (bail professionnel, 3-6-9 commercial,
            // ou non déterminé) — ne jamais retomber silencieusement sur "vide" comme
            // avant ce correctif, ça donnait une règle légale fausse pour ces baux.
            const kindLabel =
              kind === "professional" ? "professionnel" : kind === "commercial" ? "commercial" : "autre / non déterminé";
            throw new Error(
              `Ce calculateur ne s'applique qu'aux baux d'habitation (loi du 6 juillet 1989, vide ou meublé). Ce bail est de type "${kindLabel}", dont le régime de préavis est différent et n'est pas couvert par cet outil.`
            );
          }
        }
      }
      if (!bailType) throw new Error("Indique le type de bail (vide ou meublé), ou un lease_id pour le résoudre automatiquement.");

      const by = args.given_by === "bailleur" ? "bailleur" : "locataire";
      const motif = ["vente", "habiter", "autre"].includes(args.motif) ? args.motif : "habiter";
      const zoneTendue = Boolean(args.zone_tendue);

      let months: number;
      let rule: string;
      if (by === "locataire") {
        if (bailType === "meuble") { months = 1; rule = "Bail meublé : préavis locataire toujours 1 mois (art. 25-8 loi 89-462)."; }
        else if (zoneTendue) { months = 1; rule = "Bail vide, zone tendue : préavis réduit à 1 mois (art. 15 loi 89-462)."; }
        else { months = 3; rule = "Bail vide, hors zone tendue : préavis 3 mois (art. 15 loi 89-462). Réduction à 1 mois possible en cas de mutation, perte d'emploi ou raisons de santé."; }
      } else if (bailType === "meuble") {
        months = 3; rule = "Bail meublé : préavis bailleur 3 mois avant l'échéance (art. 25-8 loi 89-462).";
      } else if (motif === "vente") {
        months = 6; rule = "Bail vide, congé pour vente : préavis 6 mois avant l'échéance (art. 15 loi 89-462). Droit de préemption du locataire.";
      } else if (motif === "habiter") {
        months = 6; rule = "Bail vide, congé pour habiter : préavis 6 mois avant l'échéance (art. 15 loi 89-462). Justificatif requis.";
      } else {
        months = 6; rule = "Bail vide, congé pour autre motif légitime et sérieux : préavis 6 mois avant l'échéance (art. 15 loi 89-462).";
      }

      const notifDate = args.notification_date || new Date().toISOString().slice(0, 10);
      const [y, m, d] = notifDate.split("-").map(Number);
      const targetRaw = (m - 1) + months;
      const targetYear = y + Math.floor(targetRaw / 12);
      const targetMonth = ((targetRaw % 12) + 12) % 12;
      const daysInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
      const clampedDay = Math.min(d, daysInMonth);
      const endDate = `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;

      return { bail_type: bailType, given_by: by, months, duration_label: `${months} mois`, rule, notification_date: notifDate, preavis_end_date: endDate };
    },
  },
  {
    name: "compute_charges_allocation",
    description: "Calcule la répartition d'un montant global de charges entre les lots d'un immeuble selon une base de tantièmes — même calcul que l'outil « Répartir des charges par lots » de la Boîte à outils. Si property_id est un immeuble (type='building'), résout automatiquement ses lots, leurs tantièmes déjà enregistrés (tantiemes_base du bien, tantiemes de chaque lot) et le locataire actuellement en place pour chacun — ne demande les tantièmes à l'utilisateur que pour les lots où ils ne sont pas encore enregistrés. Sans property_id (bien simple ou immeuble non encore configuré), les lignes doivent être fournies manuellement.",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string", description: "Immeuble à lots. Préremplit lots/tantièmes/occupants — toujours le préférer à une saisie manuelle quand l'immeuble existe." },
        total_charges: { type: "number", description: "Montant global des charges à répartir." },
        total_tantiemes: { type: "number", description: "Base de tantièmes (dénominateur). Par défaut tantiemes_base du bien si property_id est fourni et déjà enregistré, sinon la somme des tantièmes des lignes." },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              tantiemes: { type: "number" },
              recoverable_percent: { type: "number", description: "Part récupérable auprès du locataire, en %. 100 par défaut (entièrement récupérable)." },
            },
            required: ["label", "tantiemes"],
          },
          description: "Lots et leurs tantièmes. Obligatoire si property_id est omis, ou pour écraser l'auto-remplissage d'un lot précis (ex. tantièmes pas encore enregistrés).",
        },
      },
      required: ["total_charges"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const total = Number(args.total_charges || 0);
      let baseTantiemes = args.total_tantiemes != null ? Number(args.total_tantiemes) : null;
      type Line = { label: string; occupant: string | null; tantiemes: number; recoverablePercent: number };
      let lines: Line[] = Array.isArray(args.lines)
        ? args.lines.map((l: any) => ({
            label: String(l.label || "Lot"),
            occupant: null,
            tantiemes: Number(l.tantiemes || 0),
            recoverablePercent: l.recoverable_percent != null ? Math.min(100, Math.max(0, Number(l.recoverable_percent))) : 100,
          }))
        : [];

      let propertyLabel: string | null = null;
      if (args.property_id) {
        const { data: property } = await admin.from("properties").select("label,address_line1,city,tantiemes_base").eq("id", args.property_id).eq("user_id", ctx.userId).maybeSingle();
        if (!property) throw new Error("Bien introuvable ou non autorisé.");
        propertyLabel = property.label || [property.address_line1, property.city].filter(Boolean).join(", ");
        if (baseTantiemes == null && property.tantiemes_base != null) baseTantiemes = Number(property.tantiemes_base);

        if (lines.length === 0) {
          const { data: lots } = await admin
            .from("property_lots")
            .select("id,label,tantiemes")
            .eq("user_id", ctx.userId)
            .eq("property_id", args.property_id)
            .neq("status", "archived")
            .order("sort_order", { ascending: true });
          if (lots && lots.length > 0) {
            const lotIds = lots.map((l: any) => l.id);
            const { data: leasesRows } = await admin.from("leases").select("lot_id,tenant_id,status,start_date").eq("user_id", ctx.userId).in("lot_id", lotIds);
            const { data: tenantRows } = await admin.from("tenants").select("id,full_name").eq("user_id", ctx.userId);
            const tenantById = new Map((tenantRows || []).map((t: any) => [t.id, t.full_name]));
            lines = lots.map((lot: any) => {
              const lotLeases = (leasesRows || []).filter((l: any) => l.lot_id === lot.id);
              const best =
                lotLeases.find((l: any) => isSelectableLeaseLike(l)) ||
                [...lotLeases].sort((a: any, b: any) => (b.start_date || "").localeCompare(a.start_date || ""))[0] ||
                null;
              return {
                label: lot.label || "Lot",
                occupant: best ? tenantById.get(best.tenant_id) || null : null,
                tantiemes: lot.tantiemes != null ? Number(lot.tantiemes) : 0,
                recoverablePercent: 100,
              };
            });
          }
        }
      }

      if (lines.length === 0) throw new Error("Aucun lot à répartir — fournis property_id (immeuble à lots) ou une liste de lignes manuelle.");

      const usedTantiemes = lines.reduce((s, l) => s + l.tantiemes, 0);
      const denominator = baseTantiemes && baseTantiemes > 0 ? baseTantiemes : usedTantiemes;
      const computed = lines.map((l) => {
        const sharePercent = denominator > 0 ? (l.tantiemes / denominator) * 100 : 0;
        const grossAmount = denominator > 0 ? (total * l.tantiemes) / denominator : 0;
        const recoverableAmount = (grossAmount * l.recoverablePercent) / 100;
        return {
          label: l.label,
          occupant: l.occupant,
          tantiemes: l.tantiemes,
          share_percent: Math.round(sharePercent * 10) / 10,
          gross_amount: Math.round(grossAmount * 100) / 100,
          recoverable_percent: l.recoverablePercent,
          recoverable_amount: Math.round(recoverableAmount * 100) / 100,
          owner_amount: Math.round((grossAmount - recoverableAmount) * 100) / 100,
        };
      });
      const allocated = computed.reduce((s, l) => s + l.gross_amount, 0);
      const recoverableTotal = Math.round(computed.reduce((s, l) => s + l.recoverable_amount, 0) * 100) / 100;
      const ownerTotal = computed.reduce((s, l) => s + l.owner_amount, 0);
      const unallocatedAmount = Math.round(Math.max(0, total - allocated) * 100) / 100;
      const overAllocatedTantiemes = baseTantiemes && baseTantiemes > 0 ? Math.max(0, usedTantiemes - baseTantiemes) : 0;

      return {
        property_label: propertyLabel,
        total_charges: total,
        base_tantiemes: denominator,
        used_tantiemes: usedTantiemes,
        over_allocated_tantiemes: overAllocatedTantiemes,
        lines: computed,
        recoverable_total: recoverableTotal,
        owner_total: Math.round((ownerTotal + unallocatedAmount) * 100) / 100,
      };
    },
  },
  {
    name: "compute_charge_regularization",
    description: "Calcule le solde de régularisation annuelle des charges locatives (provisions versées vs dépenses réelles récupérables) — même calcul que l'outil « Régulariser les charges locatives » de la Boîte à outils. Si lease_id est fourni, résout automatiquement le bien/locataire concerné et préremplit la provision mensuelle depuis charges_amount du bail (modifiable). Toujours demander à l'utilisateur le détail des dépenses réelles (motif + montant + part récupérable) — ne jamais les inventer.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string", description: "Pour résoudre automatiquement bien/locataire/provision mensuelle." },
        period_start: { type: "string" },
        period_end: { type: "string" },
        monthly_provision: { type: "number", description: "Provision mensuelle versée. Par défaut charges_amount du bail si lease_id est fourni." },
        manual_provisions_total: { type: "number", description: "Total des provisions versées sur la période, si connu directement — prime sur monthly_provision × durée si fourni." },
        expenses: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              amount: { type: "number" },
              recoverable_percent: { type: "number", description: "Part récupérable auprès du locataire, en %. 100 par défaut." },
            },
            required: ["label", "amount"],
          },
        },
      },
      required: ["period_start", "period_end", "expenses"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      let propertyLabel: string | null = null;
      let tenantName: string | null = null;
      let monthlyProvision = args.monthly_provision != null ? Number(args.monthly_provision) : null;

      if (args.lease_id) {
        const { data: lease } = await admin
          .from("leases")
          .select("id,property_id,lot_id,tenant_id,charges_amount")
          .eq("id", args.lease_id)
          .eq("user_id", ctx.userId)
          .maybeSingle();
        if (!lease) throw new Error("Bail introuvable ou non autorisé.");
        propertyLabel = await resolvePropertyLabel(admin, ctx.userId, lease.property_id, lease.lot_id);
        tenantName = await resolveTenantName(admin, ctx.userId, lease.tenant_id);
        if (monthlyProvision == null) monthlyProvision = Number(lease.charges_amount || 0);
      }

      const periodStart = String(args.period_start);
      const periodEnd = String(args.period_end);
      const periodDays = daysInclusive(periodStart, periodEnd);
      const estimatedMonths = periodDays > 0 ? periodDays / 30.4375 : 0;
      const paid =
        args.manual_provisions_total != null ? Number(args.manual_provisions_total) : (monthlyProvision || 0) * estimatedMonths;

      const expensesInput: Array<{ label: string; amount: number; recoverable_percent?: number }> = Array.isArray(args.expenses) ? args.expenses : [];
      if (expensesInput.length === 0) throw new Error("Indique au moins une dépense réelle (motif, montant, part récupérable).");
      const expenses = expensesInput.map((e) => {
        const amount = Number(e.amount || 0);
        const recoverablePercent = e.recoverable_percent != null ? Math.min(100, Math.max(0, Number(e.recoverable_percent))) : 100;
        return { label: e.label, amount, recoverable_percent: recoverablePercent, recoverable_amount: Math.round(((amount * recoverablePercent) / 100) * 100) / 100 };
      });
      const real = Math.round(expenses.reduce((s, e) => s + e.recoverable_amount, 0) * 100) / 100;
      const delta = Math.round((real - paid) * 100) / 100;

      return {
        property_label: propertyLabel,
        tenant_name: tenantName,
        period_start: periodStart,
        period_end: periodEnd,
        period_days: periodDays,
        monthly_provision: monthlyProvision,
        provisions_paid: Math.round(paid * 100) / 100,
        expenses,
        real_recoverable_expenses: real,
        balance: Math.abs(delta),
        tenant_owes: delta > 0,
      };
    },
  },
  {
    name: "create_property",
    description: "Crée un nouveau bien. Pour un immeuble à plusieurs lots (type='building'), fournir la liste des lots dans 'lots' : chacun sera créé rattaché à l'immeuble. Action irréversible sans suppression manuelle ensuite : nécessite confirmation.",
    input_schema: {
      type: "object",
      properties: {
        type: { type: "string", enum: PROPERTY_TYPE_ENUM, description: "Type de bien." },
        label: { type: "string", description: "Nom donné au bien (ex. 'Studio rue de Paris')." },
        address_line1: { type: "string" },
        postal_code: { type: "string" },
        city: { type: "string" },
        surface_m2: { type: "number", description: "Surface en m², sans objet pour un immeuble (les lots ont leur propre surface)." },
        rooms: { type: "number" },
        lots: {
          type: "array",
          description: "Uniquement si type='building' : un ou plusieurs lots à créer.",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              surface_m2: { type: "number" },
              rooms: { type: "number" },
            },
            required: ["label"],
          },
        },
      },
      required: ["type", "label", "address_line1"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const plan = await getServerUserPlan(ctx.userId);
      const { count, error: countError } = await admin
        .from("properties")
        .select("id", { count: "exact", head: true })
        .eq("user_id", ctx.userId)
        .neq("status", "archived");
      if (countError) throw new Error(countError.message);
      const maxActiveProperties = landlordMaxActiveProperties(plan);
      if ((count || 0) >= maxActiveProperties) {
        throw new Error(`Limite de biens atteinte pour votre abonnement (${maxActiveProperties} bien(s) actif(s) maximum). Passez à un plan supérieur pour en ajouter un de plus.`);
      }

      const addressLine1 = String(args.address_line1 || "").trim();
      const postalCode = args.postal_code ? String(args.postal_code).trim() : null;
      const city = args.city ? String(args.city).trim() : null;

      // Le formulaire manuel (AddressAutocomplete) récupère le code INSEE en
      // même temps que l'adresse, au moment où l'utilisateur sélectionne une
      // suggestion — Loky collecte l'adresse en texte libre, sans ce passage.
      // Sans code INSEE, lib/cityPriceData.ts ne peut jamais rattacher ce bien
      // aux comparables de marché (écran Performance) : repli best-effort sur
      // la même API Adresse (BAN) que pages/api/address-search.ts, jamais
      // bloquant si elle échoue ou s'il n'y a pas de résultat.
      let inseeCode: string | null = null;
      try {
        const q = [addressLine1, postalCode, city].filter(Boolean).join(" ");
        if (q) {
          const url = new URL("https://api-adresse.data.gouv.fr/search/");
          url.searchParams.set("q", q);
          url.searchParams.set("limit", "1");
          const resp = await fetch(url.toString(), { signal: AbortSignal.timeout(5000) });
          if (resp.ok) {
            const data = await resp.json();
            inseeCode = data?.features?.[0]?.properties?.citycode || null;
          }
        }
      } catch {
        // best-effort — le bien se crée quand même sans code INSEE
      }

      const payload = {
        user_id: ctx.userId,
        type: String(args.type),
        label: String(args.label || "").trim(),
        address_line1: addressLine1,
        postal_code: postalCode,
        city,
        insee_code: inseeCode,
        surface_m2: args.surface_m2 != null ? Number(args.surface_m2) : null,
        rooms: args.rooms != null ? Number(args.rooms) : null,
        status: "active",
      };
      const { data: property, error } = await admin.from("properties").insert(payload).select("id,label").single();
      if (error) throw new Error(error.message);

      let createdLots: Array<{ id: string; label: string }> = [];
      if (args.type === "building" && Array.isArray(args.lots) && args.lots.length > 0) {
        const lotsPayload = args.lots.map((lot: any, index: number) => ({
          property_id: property.id,
          user_id: ctx.userId,
          label: String(lot.label || `Lot ${index + 1}`).trim(),
          surface_m2: lot.surface_m2 != null ? Number(lot.surface_m2) : null,
          rooms: lot.rooms != null ? Number(lot.rooms) : null,
          sort_order: index,
        }));
        const { data: lots, error: lotsError } = await admin.from("property_lots").insert(lotsPayload).select("id,label");
        if (lotsError) throw new Error(lotsError.message);
        createdLots = lots || [];
      }

      return { property_id: property.id, label: property.label, lots: createdLots };
    },
    summarize: async (_ctx, args) => {
      const rows = [
        { label: "Type", value: PROPERTY_TYPE_LABEL[String(args.type)] || String(args.type || "—") },
        { label: "Nom", value: String(args.label || "—") },
        { label: "Adresse", value: [args.address_line1, args.postal_code, args.city].filter(Boolean).join(", ") || "—" },
      ];
      if (Array.isArray(args.lots) && args.lots.length > 0) {
        rows.push({ label: "Lots", value: args.lots.map((lot: any) => lot.label).filter(Boolean).join(", ") });
      }
      return rows;
    },
  },
  {
    name: "declare_property_event",
    description:
      "Déclare un événement de suivi sur un bien (ou un lot d'immeuble) : sinistre, réparation, entretien ou autre. Non légal — ne modifie jamais le bail ni aucune autre donnée contractuelle, sert uniquement à garder une trace dans l'historique du bien (visible dans l'onglet Biens, panneau 'Historique des événements'). Résous d'abord property_id via list_properties (et lot_id via list_lots si l'immeuble a plusieurs lots) à partir du nom/adresse donné par l'utilisateur — ne jamais inventer un id. Optionnel : transaction_id pour relier cet événement à une écriture Finance déjà existante (résous-la via list_finance_transactions si l'utilisateur veut faire ce lien) — cet outil ne crée JAMAIS de nouvelle écriture Finance, voir add_finance_transaction pour ça.",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string", description: "Bien concerné, résolu via list_properties." },
        lot_id: { type: "string", description: "Optionnel : lot précis si le bien est un immeuble (type='building'), résolu via list_lots." },
        kind: { type: "string", enum: ["sinistre", "reparation", "entretien", "autre"], description: "Type d'événement." },
        title: { type: "string", description: "Titre court (ex. 'Fuite robinet cuisine')." },
        description: { type: "string", description: "Détails optionnels." },
        occurred_at: { type: "string", description: "Date de l'événement, YYYY-MM-DD. Par défaut aujourd'hui si l'utilisateur ne précise pas de date." },
        transaction_id: { type: "string", description: "Optionnel : écriture Finance déjà existante à lier, résolue via list_finance_transactions." },
      },
      required: ["property_id", "kind", "title"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/landlord/property-events", {
        propertyId: String(args.property_id),
        lotId: args.lot_id ? String(args.lot_id) : null,
        kind: String(args.kind),
        title: String(args.title),
        description: args.description ? String(args.description) : null,
        occurredAt: args.occurred_at ? String(args.occurred_at) : new Date().toISOString().slice(0, 10),
        transactionId: args.transaction_id ? String(args.transaction_id) : null,
      });
      return { event_id: data.id };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const rows: Array<{ label: string; value: string }> = [
        { label: "Bien", value: await resolvePropertyLabel(admin, ctx.userId, args.property_id, args.lot_id) },
        { label: "Type", value: EVENT_KIND_LABEL[String(args.kind)] || String(args.kind || "—") },
        { label: "Titre", value: String(args.title || "—") },
        { label: "Date", value: args.occurred_at ? String(args.occurred_at) : "Aujourd'hui" },
      ];
      if (args.description) rows.push({ label: "Description", value: String(args.description) });
      return rows;
    },
  },
  {
    name: "create_tenant",
    description: "Crée une fiche locataire minimale (nom, email, téléphone). Nécessaire avant de créer un bail si le locataire n'existe pas encore.",
    input_schema: {
      type: "object",
      properties: {
        full_name: { type: "string" },
        email: { type: "string" },
        phone: { type: "string" },
      },
      required: ["full_name"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const email = args.email ? String(args.email).trim() : null;

      // Même garde-fou que SectionLocataires.tsx : le bailleur signe depuis sa
      // session déjà authentifiée (pas via un lien emailé comme le locataire),
      // partager son email créerait une vraie ambiguïté sur qui a signé quoi
      // (cf. /api/signatures/create, qui le bloque déjà mais seulement au
      // moment de la signature — plus tard que nécessaire).
      if (email) {
        const ownerRes = await admin.auth.admin.getUserById(ctx.userId);
        const ownerEmail = ownerRes.data?.user?.email;
        if (ownerEmail && email.toLowerCase() === ownerEmail.trim().toLowerCase()) {
          throw new Error("Le locataire ne peut pas avoir le même email que le bailleur.");
        }
      }

      const payload = {
        user_id: ctx.userId,
        full_name: String(args.full_name || "").trim(),
        email,
        phone: args.phone ? String(args.phone).trim() : null,
      };
      const { data, error } = await admin.from("tenants").insert(payload).select("id,full_name").single();
      if (error) throw new Error(error.message);
      return { tenant_id: data.id, full_name: data.full_name };
    },
    summarize: async (_ctx, args) => [
      { label: "Nom", value: String(args.full_name || "—") },
      { label: "Email", value: args.email ? String(args.email) : "—" },
      { label: "Téléphone", value: args.phone ? String(args.phone) : "—" },
    ],
  },
  {
    name: "update_tenant",
    description: "Modifie le nom, l'email, le téléphone ou les notes d'une fiche locataire existante.",
    input_schema: {
      type: "object",
      properties: {
        tenant_id: { type: "string" },
        full_name: { type: "string" },
        email: { type: "string" },
        phone: { type: "string" },
        notes: { type: "string" },
      },
      required: ["tenant_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const patch: Record<string, any> = {};
      if (args.full_name) patch.full_name = String(args.full_name).trim();
      if (args.email !== undefined) patch.email = args.email ? String(args.email).trim() : null;
      if (args.phone !== undefined) patch.phone = args.phone ? String(args.phone).trim() : null;
      if (args.notes !== undefined) patch.notes = args.notes ? String(args.notes).trim() : null;
      if (Object.keys(patch).length === 0) throw new Error("Indique au moins un champ à modifier (nom, email, téléphone, notes).");

      // Même garde-fou qu'à la création (cf. create_tenant).
      if (patch.email) {
        const ownerRes = await admin.auth.admin.getUserById(ctx.userId);
        const ownerEmail = ownerRes.data?.user?.email;
        if (ownerEmail && String(patch.email).toLowerCase() === ownerEmail.trim().toLowerCase()) {
          throw new Error("Le locataire ne peut pas avoir le même email que le bailleur.");
        }
      }
      const { data, error } = await admin.from("tenants").update(patch).eq("id", args.tenant_id).eq("user_id", ctx.userId).select("id,full_name").maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Locataire introuvable ou non autorisé.");
      return { tenant_id: data.id, full_name: data.full_name };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const tenantName = await resolveTenantName(admin, ctx.userId, args.tenant_id);
      const rows: Array<{ label: string; value: string }> = [{ label: "Locataire", value: tenantName }];
      if (args.full_name) rows.push({ label: "Nouveau nom", value: String(args.full_name) });
      if (args.email !== undefined) rows.push({ label: "Nouvel email", value: args.email ? String(args.email) : "(supprimé)" });
      if (args.phone !== undefined) rows.push({ label: "Nouveau téléphone", value: args.phone ? String(args.phone) : "(supprimé)" });
      if (args.notes !== undefined) rows.push({ label: "Notes", value: args.notes ? String(args.notes) : "(supprimées)" });
      return rows;
    },
  },
  {
    name: "delete_tenant",
    description: "Supprime définitivement une fiche locataire. Refusé si ce locataire a le moindre historique de bail (même terminé) — dans ce cas, propose d'archiver la fiche à la place (via terminate_lease si un bail est encore actif, ou explique que l'historique doit être conservé).",
    input_schema: {
      type: "object",
      properties: { tenant_id: { type: "string" } },
      required: ["tenant_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      // Un colocataire est rattaché via co_tenant_id, pas tenant_id — sans ce
      // deuxième filtre, sa fiche paraîtrait supprimable alors qu'elle est
      // référencée par un bail (la contrainte FK bloquerait la suppression avec
      // une erreur SQL brute au lieu de ce message clair).
      const { count } = await admin
        .from("leases")
        .select("id", { count: "exact", head: true })
        .or(`tenant_id.eq.${args.tenant_id},co_tenant_id.eq.${args.tenant_id}`)
        .eq("user_id", ctx.userId);
      if ((count || 0) > 0) {
        throw new Error("Suppression impossible : ce locataire a un historique de bail (même terminé). Les données (quittances, comptabilité) doivent être conservées — le bail archivé suffit à le masquer du cockpit actif.");
      }
      const { error } = await admin.from("tenants").delete().eq("id", args.tenant_id).eq("user_id", ctx.userId);
      if (error) throw new Error(error.message);
      return { ok: true };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const tenantName = await resolveTenantName(admin, ctx.userId, args.tenant_id);
      return [{ label: "Locataire", value: tenantName }, { label: "Conséquence", value: "Suppression définitive de la fiche" }];
    },
  },
  {
    name: "restore_tenant",
    description: "Restaure une fiche locataire archivée (ne réactive pas un bail terminé pour autant).",
    input_schema: {
      type: "object",
      properties: { tenant_id: { type: "string" } },
      required: ["tenant_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data, error } = await admin
        .from("tenants")
        .update({ archived_at: null, archived_reason: null })
        .eq("id", args.tenant_id)
        .eq("user_id", ctx.userId)
        .select("id,full_name")
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) throw new Error("Locataire introuvable ou non autorisé.");
      return { tenant_id: data.id, full_name: data.full_name };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const tenantName = await resolveTenantName(admin, ctx.userId, args.tenant_id);
      return [{ label: "Locataire", value: tenantName }];
    },
  },
  {
    name: "invite_tenant_portal",
    description: "Invite un locataire à créer son espace locataire lokt.fr (quittances, documents, suivi de loyer, et messagerie si activée). Nécessite que le locataire ait un email enregistré. Réservé aux abonnements payants.",
    input_schema: {
      type: "object",
      properties: {
        tenant_id: { type: "string" },
        messaging_enabled: { type: "boolean", description: "Active aussi la messagerie avec ce locataire. Vrai par défaut." },
      },
      required: ["tenant_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/tenant-portal/invite", {
        tenantId: args.tenant_id,
        messagingEnabled: args.messaging_enabled !== false,
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const tenantName = await resolveTenantName(admin, ctx.userId, args.tenant_id);
      return [
        { label: "Locataire", value: tenantName },
        { label: "Messagerie", value: args.messaging_enabled === false ? "Désactivée" : "Activée" },
      ];
    },
  },
  {
    name: "toggle_tenant_messaging",
    description: "Active ou désactive la messagerie avec un locataire déjà invité au portail (n'invite pas au portail lui-même : utiliser invite_tenant_portal si ce n'est pas encore fait).",
    input_schema: {
      type: "object",
      properties: {
        tenant_id: { type: "string" },
        messaging_enabled: { type: "boolean" },
      },
      required: ["tenant_id", "messaging_enabled"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/tenant-portal/toggle-messaging", {
        tenantId: args.tenant_id,
        messagingEnabled: !!args.messaging_enabled,
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const tenantName = await resolveTenantName(admin, ctx.userId, args.tenant_id);
      return [
        { label: "Locataire", value: tenantName },
        { label: "Messagerie", value: args.messaging_enabled ? "Activée" : "Désactivée" },
      ];
    },
  },
  {
    name: "create_lease",
    description: "Crée un bail entre un bien (ou un lot d'immeuble) et un locataire. Pour un immeuble, lot_id est obligatoire. Toutes les règles existantes s'appliquent (un seul bail actif par lot, limite de baux actifs selon le plan).",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string" },
        lot_id: { type: "string", description: "Obligatoire si le bien est un immeuble (type='building')." },
        tenant_id: { type: "string" },
        start_date: { type: "string", description: "Date de début au format YYYY-MM-DD." },
        rent_amount: { type: "number" },
        charges_amount: { type: "number" },
        deposit_amount: { type: "number" },
        payment_day: { type: "number", description: "Jour du mois d'échéance du loyer, 1-28." },
        lease_kind: {
          type: "string",
          enum: ["furnished_primary", "furnished_student", "mobility", "empty_primary", "professional", "commercial", "other"],
          description: "Type de location. Demande-le explicitement si ce n'est pas clair (meublé résidence principale, meublé étudiant, mobilité, nu résidence principale, professionnel, commercial, autre) : ne suppose jamais 'meublé' par défaut. 'commercial' pour un locataire commerçant/artisan (régime 3-6-9) — ne pas confondre avec 'professional', réservé aux professions libérales.",
        },
      },
      required: ["property_id", "tenant_id", "start_date", "rent_amount", "lease_kind"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const payload: Record<string, any> = {
        property_id: args.property_id,
        lot_id: args.lot_id || null,
        tenant_id: args.tenant_id,
        start_date: args.start_date,
        rent_amount: Number(args.rent_amount),
        charges_amount: args.charges_amount != null ? Number(args.charges_amount) : 0,
        deposit_amount: args.deposit_amount != null ? Number(args.deposit_amount) : null,
        payment_day: args.payment_day != null ? Number(args.payment_day) : 1,
        lease_kind: args.lease_kind || "furnished_primary",
        status: "active",
      };
      // Le formulaire conversationnel de Loky n'offre pas de champ end_date :
      // sans ce calcul, le bail garderait end_date à null indéfiniment et ne
      // serait jamais détecté par le panneau "Logement en transition" (voir
      // expectedLeaseEndDate). null pour bail mobilité/"autre", sans durée fixe.
      payload.end_date = expectedLeaseEndDate(payload.start_date, payload.lease_kind);
      const data = await callInternalApi(ctx, "/api/landlord/leases", { userId: ctx.userId, payload });
      const leaseId = data?.id;
      const isFurnished = ["furnished_primary", "furnished_student", "mobility"].includes(String(payload.lease_kind));
      const nextSteps: Array<{ section: string; link: Record<string, any>; label: string }> = [];
      if (leaseId) {
        nextSteps.push({
          section: "baux",
          link: { leaseId, openContract: true },
          label: "Créer ou importer le contrat de bail",
        });
        nextSteps.push({
          section: "etat_des_lieux",
          link: { leaseId },
          label: "Faire l'état des lieux d'entrée",
        });
        if (isFurnished) {
          nextSteps.push({
            section: "inventaire",
            link: { propertyId: args.property_id, lotId: args.lot_id || undefined },
            label: "Vérifier l'inventaire LMNP de ce logement",
          });
        }
      }
      return { ...data, next_steps: nextSteps };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const [propertyLabel, tenantName] = await Promise.all([
        resolvePropertyLabel(admin, ctx.userId, args.property_id, args.lot_id),
        resolveTenantName(admin, ctx.userId, args.tenant_id),
      ]);
      const rows = [
        { label: "Bien", value: propertyLabel },
        { label: "Locataire", value: tenantName },
        { label: "Début", value: String(args.start_date || "—") },
        { label: "Loyer", value: euro(args.rent_amount) + (args.charges_amount ? ` + ${euro(args.charges_amount)} charges` : "") },
      ];
      if (args.deposit_amount != null) rows.push({ label: "Dépôt", value: euro(args.deposit_amount) });
      return rows;
    },
  },
  {
    name: "attach_lease_document",
    description: "Classe dans le bail le PDF précédemment importé (via extract_lease_document) et déplace le fichier de son emplacement de transit vers le dossier définitif du bail. À appeler seulement après que le bail correspondant a été créé (create_lease confirmé) et que l'utilisateur a confirmé vouloir y attacher ce document. Un bail ne peut avoir qu'un seul document de contrat : si un contrat existe déjà pour ce bail, il est remplacé.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string", description: "Id du bail venant d'être créé." },
        staging_path: { type: "string", description: "Chemin renvoyé par extract_lease_document pour ce document, inchangé." },
        file_name: { type: "string", description: "Nom de fichier renvoyé par extract_lease_document, si connu." },
      },
      required: ["lease_id", "staging_path"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const path = String(args.staging_path || "");
      if (!path.startsWith(`${ctx.userId}/loky-imports/`)) {
        throw new Error("Document introuvable ou non autorisé.");
      }
      const { data: lease } = await admin
        .from("leases")
        .select("id,lease_kind")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable.");
      const contractKind = isLeaseContractKind(lease.lease_kind) ? lease.lease_kind : "other";

      const documentId = randomUUID();
      const finalPath = externalContractPdfPath(ctx.userId, lease.id, documentId);
      const { error: moveError } = await admin.storage.from(LEASE_CONTRACT_BUCKET).move(path, finalPath);
      if (moveError) throw new Error(moveError.message || "Déplacement du document impossible.");

      const { error: upsertError } = await admin
        .from("lease_contract_documents")
        .upsert(
          {
            id: documentId,
            user_id: ctx.userId,
            lease_id: lease.id,
            contract_kind: contractKind,
            document_source: "external",
            external_pdf_url: `${LEASE_CONTRACT_BUCKET}:${finalPath}`,
            original_file_name: String(args.file_name || "bail-importé.pdf").slice(0, 180),
            pdf_url: null,
            signed_pdf_url: null,
            generated_at: null,
            status: "signed",
            signed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "lease_id" }
        );
      if (upsertError) throw new Error(upsertError.message);
      invalidateStorageCache(ctx.userId);

      return {
        ok: true,
        next_steps: [{ section: "baux", link: { leaseId: lease.id, openContract: true }, label: "Voir le contrat classé" }],
      };
    },
    summarize: async (ctx, args) => {
      const summary = await resolveLeaseSummary(requireAdmin(), ctx.userId, args.lease_id);
      return [
        { label: "Bail", value: summary ? `${summary.tenantName} — ${summary.propertyLabel}` : "—" },
        { label: "Document", value: String(args.file_name || "bail importé") },
      ];
    },
  },
  {
    name: "confirm_payment",
    description: "Confirme qu'un loyer a été reçu pour un bail et une période donnés. C'est l'action à utiliser quand l'utilisateur dit qu'un locataire a payé ou demande une quittance : confirmer le paiement génère automatiquement la quittance PDF dans la foulée (exactement comme le bouton 'Confirmer le paiement' de l'écran Quittances) — il n'existe pas d'action séparée pour 'juste générer' une quittance sans paiement confirmé.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_start: { type: "string", description: "YYYY-MM-DD" },
        period_end: { type: "string", description: "YYYY-MM-DD" },
        payment_method: { type: "string", description: "Optionnel : mode de paiement si différent de celui du bail." },
      },
      required: ["lease_id", "period_start", "period_end"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const confirmData = await callInternalApi(ctx, "/api/payments/confirm", {
        userId: ctx.userId,
        leaseId: args.lease_id,
        periodStart: args.period_start,
        periodEnd: args.period_end,
        ...(args.payment_method ? { paymentMethodOverride: args.payment_method } : {}),
      });

      const { data: lease } = await admin.from("leases").select("receipts_disabled").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
      let receiptGenerated = false;
      let receiptSent = false;
      if (!lease?.receipts_disabled) {
        try {
          const generated = await callInternalApi(ctx, "/api/receipts/generate", {
            userId: ctx.userId,
            leaseId: args.lease_id,
            periodStart: args.period_start,
            periodEnd: args.period_end,
          });
          receiptGenerated = true;

          // Même comportement par défaut que le bouton "Confirmer le paiement"
          // de l'écran Quittances (case "Envoyer la quittance" cochée par
          // défaut, cf. SectionQuittances.tsx) — sans cet appel, confirmer un
          // paiement via Loky générait le PDF mais ne l'envoyait jamais au
          // locataire, malgré la description de cet outil qui promet un
          // comportement identique au bouton manuel.
          if (generated?.receipt_id) {
            try {
              await callInternalApi(ctx, "/api/receipts/send", {
                userId: ctx.userId,
                receiptId: generated.receipt_id,
                resendOnly: false,
              });
              receiptSent = true;
            } catch {
              // Le paiement et la quittance restent confirmés/générés même si
              // l'envoi échoue ponctuellement — rattrapable depuis Quittances
              // (resend_receipt) ou via l'alerte "Quittance à finaliser".
            }
          }
        } catch {
          // Le paiement reste confirmé même si la génération PDF échoue ponctuellement
          // (ex. service PDF indisponible) — l'utilisateur pourra régénérer depuis l'écran Quittances.
        }
      }

      return {
        ...confirmData,
        receipt_generated: receiptGenerated,
        receipt_sent: receiptSent,
        next_steps: [{ section: "quittances", link: {}, label: "Voir la quittance dans Quittances" }],
      };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "Période", value: `${args.period_start || "—"} → ${args.period_end || "—"}` });
      return rows;
    },
  },
  {
    name: "open_quittances",
    description: "Ouvre l'écran Quittances. À utiliser quand l'utilisateur veut voir/gérer ses quittances lui-même plutôt que de confirmer un paiement précis via confirm_payment.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    navigate: true,
    execute: async () => ({
      navigation: { section: "quittances", link: {}, label: "Ouvrir les quittances" },
    }),
  },
  {
    name: "preview_payment_reminder",
    description: "Prépare (sans envoyer) le contenu d'une relance de loyer impayé ou partiel pour un bail et une période donnés : montant manquant, canaux disponibles, texte proposé. À appeler avant send_payment_reminder pour montrer le message à l'utilisateur.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_start: { type: "string" },
        period_end: { type: "string" },
        reason: { type: "string", enum: ["unpaid", "partial"] },
      },
      required: ["lease_id", "period_start", "period_end"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/payments/reminder", {
        userId: ctx.userId,
        leaseId: args.lease_id,
        periodStart: args.period_start,
        periodEnd: args.period_end,
        reason: args.reason || "unpaid",
        action: "preview",
      });
      return data;
    },
  },
  {
    name: "send_payment_reminder",
    description: "Envoie une relance de loyer impayé/partiel au locataire. Toujours appeler preview_payment_reminder juste avant pour connaître le texte et les canaux disponibles.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_start: { type: "string" },
        period_end: { type: "string" },
        reason: { type: "string", enum: ["unpaid", "partial"] },
        channels: { type: "array", items: { type: "string", enum: ["email", "messaging"] } },
        body: { type: "string", description: "Texte du message, obtenu via preview_payment_reminder (éventuellement ajusté à la demande de l'utilisateur)." },
      },
      required: ["lease_id", "period_start", "period_end", "body"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/payments/reminder", {
        userId: ctx.userId,
        leaseId: args.lease_id,
        periodStart: args.period_start,
        periodEnd: args.period_end,
        reason: args.reason || "unpaid",
        channels: Array.isArray(args.channels) && args.channels.length ? args.channels : ["email"],
        body: args.body,
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
      }
      rows.push({ label: "Période", value: `${args.period_start || "—"} → ${args.period_end || "—"}` });
      rows.push({ label: "Canaux", value: Array.isArray(args.channels) && args.channels.length ? args.channels.join(", ") : "email" });
      if (args.body) rows.push({ label: "Message", value: String(args.body) });
      return rows;
    },
  },
  {
    name: "create_listing",
    description: "Aide à trouver un locataire pour un bien (ou un lot d'immeuble) en publiant une annonce afin de recevoir des candidatures. À utiliser quand l'utilisateur veut chercher/trouver un locataire, pas seulement quand il dit explicitement 'publier une annonce'.",
    input_schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        address: { type: "string", description: "Adresse affichée sur l'annonce (par défaut, celle du bien)." },
        property_id: { type: "string" },
        lot_id: { type: "string", description: "Obligatoire si le bien est un immeuble." },
        rent_amount: { type: "number" },
        charges_amount: { type: "number" },
        property_type: { type: "string" },
        surface_m2: { type: "number" },
        available_at: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["title", "property_id", "rent_amount"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/candidature/create-listing", {
        title: args.title,
        address: args.address || "",
        property_id: args.property_id,
        lot_id: args.lot_id || null,
        rent_amount: Number(args.rent_amount),
        charges_amount: args.charges_amount != null ? Number(args.charges_amount) : 0,
        property_type: args.property_type || null,
        surface_m2: args.surface_m2 != null ? Number(args.surface_m2) : null,
        available_at: args.available_at || null,
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const propertyLabel = await resolvePropertyLabel(admin, ctx.userId, args.property_id, args.lot_id);
      return [
        { label: "Titre", value: String(args.title || "—") },
        { label: "Bien", value: propertyLabel },
        { label: "Loyer", value: euro(args.rent_amount) + (args.charges_amount ? ` + ${euro(args.charges_amount)} charges` : "") },
      ];
    },
  },
  {
    name: "list_candidatures",
    description: "Liste les candidatures reçues sur les annonces de location publiées (voir create_listing), avec pour chacune un score de dossier (0-100) et un niveau ('Profil solide' ≥72, 'Profil acceptable' ≥48, sinon 'Profil risqué') calculés exactement comme l'écran Candidatures du cockpit — ne recalcule jamais ce score toi-même à partir des champs bruts. À utiliser pour répondre à 'qui a postulé sur mon annonce ?', 'quel est le meilleur dossier ?', 'tel candidat a-t-il un garant/un dossier complet ?'. Une annonce sans aucune candidature est normal, ne le présente jamais comme une anomalie.",
    input_schema: {
      type: "object",
      properties: {
        listing_id: { type: "string", description: "Limite le résultat à une seule annonce." },
        status: { type: "string", enum: ["submitted", "accepted", "rejected", "waitlist", "converted"], description: "Filtre optionnel sur le statut de la candidature." },
      },
      required: [],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      let query = admin
        .from("rental_listings")
        .select(
          "id,title,address,rent_amount,charges_amount,income_ratio,status,created_at,candidatures(id,first_name,last_name,email,phone,professional_situation,employer_name,net_monthly_income,has_guarantor,guarantor_type,guarantor_income,guarantor_docs_identity,guarantor_docs_payslips,docs_identity,docs_payslips,docs_tax,docs_address,status,submitted_at,landlord_note)"
        )
        .eq("user_id", ctx.userId)
        .order("created_at", { ascending: false });
      if (args.listing_id) query = query.eq("id", String(args.listing_id));
      const { data, error } = await query;
      if (error) throw new Error(error.message);

      const listings = (data || []).map((listing: any) => {
        const candidatures = (listing.candidatures || [])
          .filter((c: any) => !args.status || c.status === args.status)
          .map((c: any) => {
            const score = scoreCandidatureProfile(c, listing);
            return {
              id: c.id,
              name: [c.first_name, c.last_name].filter(Boolean).join(" ") || null,
              email: c.email,
              phone: c.phone,
              professional_situation: c.professional_situation,
              employer_name: c.employer_name,
              net_monthly_income: c.net_monthly_income,
              has_guarantor: c.has_guarantor,
              guarantor_type: c.guarantor_type,
              docs_complete: Boolean(c.docs_identity && c.docs_payslips && c.docs_tax && c.docs_address),
              status: c.status,
              submitted_at: c.submitted_at,
              landlord_note: c.landlord_note,
              score,
              profile_level: candidatureProfileLevel(score),
            };
          })
          .sort((a: any, b: any) => b.score - a.score);
        return {
          id: listing.id,
          title: listing.title,
          address: listing.address,
          rent_amount: listing.rent_amount,
          charges_amount: listing.charges_amount,
          status: listing.status,
          created_at: listing.created_at,
          candidatures,
        };
      });
      return { listings };
    },
  },
  {
    name: "terminate_lease",
    description: "Gère le départ d'un locataire sur un bail. Un bail SANS colocataire n'a qu'un seul dénouement : le bail se termine (exit_date requis). Un bail AVEC colocataire (co_tenant_id renvoyé par list_leases) a 3 dénouements possibles — il faut fournir departure_scope pour préciser lequel, jamais le deviner : 'both' (les deux partent, le bail se termine, exit_date requis), 'primary_only' (seul le locataire principal part, le colocataire devient locataire principal du même bail qui continue, pas d'exit_date), 'co_tenant_only' (seul le colocataire part, le bail continue avec le même locataire principal, pas d'exit_date). Action significative et peu réversible : à utiliser seulement quand l'utilisateur confirme clairement qui part (ex. 'résilie le bail de Julien', 'le colocataire de Julien part mais lui reste'), jamais sur une simple question du type 'quelle est la date de fin de ce bail ?'. Si le bail a un colocataire et que l'utilisateur ne précise pas qui part, demande-le avant d'appeler l'outil.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        departure_scope: {
          type: "string",
          enum: ["both", "primary_only", "co_tenant_only"],
          description: "Requis seulement si le bail a un colocataire. 'both' = les deux partent (bail résilié). 'primary_only' = le principal part, le colocataire devient principal (bail continue). 'co_tenant_only' = le colocataire part seul (bail continue).",
        },
        exit_date: { type: "string", description: "Date de sortie effective, YYYY-MM-DD. Requis seulement quand le bail se termine (pas de colocataire, ou departure_scope='both')." },
        reason: { type: "string", description: "Motif du départ (optionnel)." },
      },
      required: ["lease_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,tenant_id,co_tenant_id,start_date,status,lease_kind")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");
      if (lease.status === "ended") throw new Error("Ce bail est déjà terminé.");

      // Bail professionnel/commercial : avenant signé requis (régime hors loi
      // du 6 juillet 1989). Bail d'habitation : la solidarité de la partie qui
      // part cesse automatiquement 6 mois après son congé (art. 8-1 IV),
      // aucun avenant n'est nécessaire pour ce seul départ/promotion — même
      // logique que le formulaire "Modifier" dans SectionBaux.tsx.
      const isProfessional = lease.lease_kind === "professional" || lease.lease_kind === "commercial";
      const departureNextStep = isProfessional
        ? { section: "baux" as const, link: { leaseId: args.lease_id }, label: "Régénérer et faire signer l'avenant (hors loi de 1989)" }
        : { section: "baux" as const, link: { leaseId: args.lease_id }, label: "Voir le bail (aucun avenant requis pour ce départ)" };

      const hasCoTenant = !!lease.co_tenant_id;
      const scope = hasCoTenant ? String(args.departure_scope || "") : "both";
      if (hasCoTenant && !["both", "primary_only", "co_tenant_only"].includes(scope)) {
        throw new Error(
          "Ce bail a un colocataire : précise departure_scope ('both' si les deux partent, 'primary_only' si seul le principal part et le colocataire devient principal, 'co_tenant_only' si seul le colocataire part)."
        );
      }

      if (scope === "primary_only") {
        const data = await callInternalApi(ctx, "/api/landlord/promote-co-tenant", { userId: ctx.userId, leaseId: args.lease_id });
        return {
          ok: true,
          ...data,
          next_steps: [departureNextStep],
        };
      }

      if (scope === "co_tenant_only") {
        const data = await callInternalApi(ctx, "/api/landlord/remove-co-tenant", { userId: ctx.userId, leaseId: args.lease_id });
        return {
          ok: true,
          ...data,
          next_steps: [departureNextStep],
        };
      }

      // scope === "both" : le bail se termine, tenant_id ET co_tenant_id (s'il existe) sont archivés.
      if (!args.exit_date) throw new Error("exit_date requis pour mettre fin au bail.");
      const exitDate = String(args.exit_date);
      if (exitDate < lease.start_date) throw new Error("La date de sortie doit être postérieure au début du bail.");

      const now = new Date().toISOString();
      const { error: leaseErr } = await admin
        .from("leases")
        .update({ status: "ended", end_date: exitDate, auto_reminder_enabled: false, auto_quittance_enabled: false, updated_at: now })
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId);
      if (leaseErr) throw new Error(leaseErr.message);

      const archivedReason = args.reason ? String(args.reason) : "Départ du locataire";
      const tenantIdsToArchive = [lease.tenant_id, lease.co_tenant_id].filter(Boolean) as string[];
      const { error: tenantErr } = await admin
        .from("tenants")
        .update({ archived_at: now, archived_reason: archivedReason })
        .in("id", tenantIdsToArchive)
        .eq("user_id", ctx.userId);
      if (tenantErr) throw new Error(tenantErr.message);

      // Même geste que restrictPortalMessaging dans SectionLocataires.tsx : coupe
      // la messagerie (plus de relation locative en cours) sans révoquer l'accès
      // au portail (quittances/bail/EDL restent consultables indéfiniment).
      // Oublié ici jusqu'au 2026-11-18 : un départ traité par Loky laissait la
      // messagerie active, contrairement au même départ fait manuellement.
      try {
        await admin
          .from("tenant_portal_access")
          .update({ messaging_enabled: false, updated_at: now })
          .in("tenant_id", tenantIdsToArchive)
          .eq("landlord_user_id", ctx.userId)
          .in("status", ["invited", "active"]);
      } catch {
        // Non bloquant.
      }

      return {
        ok: true,
        next_steps: [{ section: "etat_des_lieux", link: { leaseId: args.lease_id }, label: "Faire l'état des lieux de sortie" }],
      };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("tenant_id,co_tenant_id")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const coTenantName = lease?.co_tenant_id ? await resolveTenantName(admin, ctx.userId, lease.co_tenant_id) : null;
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire principal", value: leaseInfo.tenantName });
      }
      if (coTenantName) rows.push({ label: "Colocataire", value: coTenantName });

      const scope = lease?.co_tenant_id ? String(args.departure_scope || "") : "both";
      if (scope === "primary_only") {
        rows.push({ label: "Conséquence", value: `${coTenantName || "Le colocataire"} devient locataire principal, le bail continue, ${leaseInfo?.tenantName || "l'ancien principal"} est archivé` });
      } else if (scope === "co_tenant_only") {
        rows.push({ label: "Conséquence", value: `${coTenantName || "Le colocataire"} quitte le bail qui continue, sa fiche est archivée` });
      } else {
        rows.push({ label: "Date de sortie", value: String(args.exit_date || "—") });
        rows.push({ label: "Conséquence", value: "Bail clôturé, locataire(s) archivé(s), quittances/relances automatiques arrêtées" });
      }
      return rows;
    },
  },
  {
    name: "cancel_payment",
    description: "Annule un paiement confirmé par erreur pour un bail et une période donnés : remet le loyer en attente et supprime la quittance/écriture Finance associée. À utiliser quand l'utilisateur dit s'être trompé en confirmant un paiement.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_start: { type: "string", description: "YYYY-MM-DD" },
        period_end: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["lease_id", "period_start", "period_end"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/receipts/cancel-payment", {
        userId: ctx.userId,
        leaseId: args.lease_id,
        periodStart: args.period_start,
        periodEnd: args.period_end,
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "Période", value: `${args.period_start || "—"} → ${args.period_end || "—"}` });
      return rows;
    },
  },
  {
    name: "resend_receipt",
    description: "Renvoie par email une quittance déjà générée pour un bail et un mois donnés. Nécessite qu'un paiement ait déjà été confirmé pour ce mois (confirm_payment) — sinon il n'y a pas de quittance à renvoyer.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_month: { type: "string", description: "Mois de la quittance, YYYY-MM." },
      },
      required: ["lease_id", "period_month"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const yyyymm = String(args.period_month);
      const [y, m] = yyyymm.split("-").map(Number);
      // Borne haute exclusive (1er jour du mois suivant) plutôt qu'un "-31"
      // fixe : invalide pour les mois à 28/29/30 jours (ex. "2026-06-31"
      // fait échouer la comparaison de date côté Postgres).
      const nextMonthStart = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
      const { data: receipt } = await admin
        .from("rent_receipts")
        .select("id,pdf_url")
        .eq("lease_id", args.lease_id)
        .gte("period_start", `${yyyymm}-01`)
        .lt("period_start", nextMonthStart)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!receipt) throw new Error("Aucune quittance trouvée pour cette période — confirme d'abord le paiement (confirm_payment).");
      const data = await callInternalApi(ctx, "/api/receipts/send", { userId: ctx.userId, receiptId: receipt.id, resendOnly: true });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "Mois", value: String(args.period_month || "—") });
      return rows;
    },
  },
  {
    name: "get_receipt_download_link",
    description: "Génère un lien de téléchargement direct (valable 10 minutes) vers le PDF d'une quittance déjà générée, pour un bail et un mois donnés. À utiliser quand l'utilisateur veut le PDF de la quittance directement dans la conversation (ex. 'donne-moi le lien de la quittance de mars', 'télécharge-la moi'). Présente le lien renvoyé (download_url) sous forme de lien markdown avec un libellé court, ex. [Télécharger la quittance de mars 2026 (PDF)](download_url) — ne colle JAMAIS l'URL brute en clair dans le texte, elle est illisible et casse l'affichage.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_month: { type: "string", description: "Mois de la quittance, YYYY-MM." },
      },
      required: ["lease_id", "period_month"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const yyyymm = String(args.period_month);
      const [y, m] = yyyymm.split("-").map(Number);
      const nextMonthStart = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
      const { data: receipt } = await admin
        .from("rent_receipts")
        .select("id,pdf_url,period_start,period_end")
        .eq("lease_id", args.lease_id)
        .gte("period_start", `${yyyymm}-01`)
        .lt("period_start", nextMonthStart)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!receipt?.pdf_url) throw new Error("Aucune quittance PDF disponible pour cette période — confirme d'abord le paiement (confirm_payment).");
      const data = await callInternalApi(ctx, "/api/receipts/signed-url", { receiptId: receipt.id, pdf_url: receipt.pdf_url, expiresIn: 600 });
      return {
        download_url: data.signedUrl,
        expires_in_seconds: 600,
        period_start: receipt.period_start,
        period_end: receipt.period_end,
      };
    },
  },
  {
    name: "list_receipts_for_download",
    description: "Liste les quittances PDF déjà générées sur une période (ex. 'toutes les quittances de 2026', 'les quittances de janvier à mars'), tous biens confondus sauf si lease_id est précisé. Ne télécharge rien directement : après confirmation de l'utilisateur, tous les PDF trouvés se téléchargent automatiquement dans son navigateur. À utiliser dès que l'utilisateur demande plusieurs quittances à la fois (sinon utiliser get_receipt_download_link pour une seule quittance précise).",
    input_schema: {
      type: "object",
      properties: {
        period_start: { type: "string", description: "Début de la période, YYYY-MM (inclus)." },
        period_end: { type: "string", description: "Fin de la période, YYYY-MM (inclus)." },
        lease_id: { type: "string", description: "Optionnel : limite la recherche à un seul bail. Par défaut, tous les baux du bailleur." },
      },
      required: ["period_start", "period_end"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const periodStart = String(args.period_start);
      const periodEnd = String(args.period_end);
      const [ey, em] = periodEnd.split("-").map(Number);
      const periodEndExclusive = new Date(Date.UTC(em === 12 ? ey + 1 : ey, em === 12 ? 0 : em, 1)).toISOString().slice(0, 10);

      let leaseIds: string[];
      if (args.lease_id) {
        leaseIds = [String(args.lease_id)];
      } else {
        const { data: leases } = await admin.from("leases").select("id").eq("user_id", ctx.userId);
        leaseIds = (leases || []).map((l: any) => l.id);
      }
      if (leaseIds.length === 0) return { files: [], count: 0 };

      const { data: receipts, error } = await admin
        .from("rent_receipts")
        .select("id,lease_id,period_start,period_end,pdf_url")
        .in("lease_id", leaseIds)
        .not("pdf_url", "is", null)
        .gte("period_start", `${periodStart}-01`)
        .lt("period_start", periodEndExclusive)
        .order("period_start", { ascending: true });
      if (error) throw new Error(error.message);
      if (!receipts || receipts.length === 0) return { files: [], count: 0 };

      const uniqueLeaseIds = Array.from(new Set(receipts.map((r: any) => r.lease_id)));
      const { data: leaseRows } = await admin.from("leases").select("id,property_id").in("id", uniqueLeaseIds);
      const propertyIdByLease = new Map((leaseRows || []).map((l: any) => [l.id, l.property_id]));
      const propertyIds = Array.from(new Set(Array.from(propertyIdByLease.values()).filter(Boolean)));
      const { data: propertyRows } = propertyIds.length
        ? await admin.from("properties").select("id,label").in("id", propertyIds).eq("user_id", ctx.userId)
        : { data: [] as any[] };
      const labelByProperty = new Map((propertyRows || []).map((p: any) => [p.id, p.label]));

      const monthLabel = (yyyymm: string) => {
        const [y, m] = yyyymm.split("-").map(Number);
        return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
      };

      const files = receipts.map((r: any) => {
        const propertyLabel = labelByProperty.get(propertyIdByLease.get(r.lease_id)) || "Bien";
        return { receipt_id: r.id, label: `${propertyLabel} — ${monthLabel(String(r.period_start).slice(0, 7))}` };
      });

      return { files, count: files.length };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const periodStart = String(args.period_start);
      const periodEnd = String(args.period_end);
      const [ey, em] = periodEnd.split("-").map(Number);
      const periodEndExclusive = new Date(Date.UTC(em === 12 ? ey + 1 : ey, em === 12 ? 0 : em, 1)).toISOString().slice(0, 10);
      let leaseIds: string[];
      if (args.lease_id) {
        leaseIds = [String(args.lease_id)];
      } else {
        const { data: leases } = await admin.from("leases").select("id").eq("user_id", ctx.userId);
        leaseIds = (leases || []).map((l: any) => l.id);
      }
      const { count } = leaseIds.length
        ? await admin
            .from("rent_receipts")
            .select("id", { count: "exact", head: true })
            .in("lease_id", leaseIds)
            .not("pdf_url", "is", null)
            .gte("period_start", `${periodStart}-01`)
            .lt("period_start", periodEndExclusive)
        : { count: 0 };
      return [
        { label: "Période", value: `${periodStart} → ${periodEnd}` },
        { label: "Quittances trouvées", value: String(count || 0) },
      ];
    },
    download_batch: true,
  },
  {
    name: "manage_deposit",
    description: "Encaisse, restitue ou annule une opération sur le dépôt de garantie d'un bail. action='collect' encaisse la caution ; action='return' la restitue (avec retenue éventuelle et motif obligatoire si retenue) ; action='cancel_collect'/'cancel_return' annule l'opération correspondante déjà enregistrée. Pour une retenue (action='return'), SI l'utilisateur précise ce qu'elle couvre, décompose-la avec imputed_rent_amount (part loyers/charges impayés — compte comme un revenu locatif, car encaissé via la caution plutôt qu'un virement) et damage_amount (part dommages/réparations — n'est pas un revenu locatif). Cette décomposition change la façon dont la retenue remonte dans Finance/Performance/la déclaration fiscale : ne la néglige pas si l'information est disponible dans la conversation. Si l'utilisateur ne précise aucune répartition, utilise simplement retained_amount — la retenue sera alors traitée par défaut comme ne comptant pas en revenu (cas prudent par défaut).",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        action: { type: "string", enum: ["collect", "return", "cancel_collect", "cancel_return"] },
        paid_at: { type: "string", description: "Date d'encaissement YYYY-MM-DD (action='collect')." },
        paid_amount: { type: "number", description: "Montant encaissé, sinon le montant du dépôt prévu au bail (action='collect')." },
        returned_at: { type: "string", description: "Date de restitution YYYY-MM-DD (action='return')." },
        returned_amount: { type: "number", description: "Montant restitué au locataire (action='return')." },
        retained_amount: { type: "number", description: "Montant retenu, si applicable (action='return'). Utilisé seulement si imputed_rent_amount/damage_amount ne sont pas fournis." },
        retained_reason: { type: "string", description: "Motif de la retenue — obligatoire si un montant est retenu (action='return'). Sert aussi de libellé pour la part dommages si damage_amount est fourni sans damage_reason." },
        imputed_rent_amount: { type: "number", description: "Part de la retenue correspondant à des loyers/charges impayés désormais compensés (action='return') — compte comme un revenu locatif. Ne fournir que si l'utilisateur distingue explicitement cette part du reste." },
        damage_amount: { type: "number", description: "Part de la retenue correspondant à des dommages/réparations (action='return') — ne compte pas comme un revenu locatif. Ne fournir que si l'utilisateur distingue explicitement cette part du reste." },
        damage_reason: { type: "string", description: "Motif de la part dommages si distinct de retained_reason (ex. nature du dégât) — optionnel, retained_reason sert de repli." },
      },
      required: ["lease_id", "action"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const action = String(args.action);
      const imputedRentAmount = Number(args.imputed_rent_amount || 0);
      const damageAmount = Number(args.damage_amount || 0);
      const hasBreakdown = action === "return" && (imputedRentAmount > 0 || damageAmount > 0);
      const data = await callInternalApi(ctx, "/api/deposits", {
        userId: ctx.userId,
        leaseId: args.lease_id,
        action,
        paid_at: args.paid_at,
        paid_amount: args.paid_amount,
        returned_at: args.returned_at,
        returned_amount: args.returned_amount,
        retained_amount: args.retained_amount,
        retained_reason: args.retained_reason,
        // period_start/period_end volontairement omis : Loky ne connaît pas forcément le mois
        // précis compensé, et l'API ferme la quittance du mois concerné seulement si elle est
        // présente — sans elle, le montant compte quand même en revenu, juste sans clôturer de
        // quittance précise (dégradation sans casse, voir pages/api/deposits/index.ts).
        ...(hasBreakdown
          ? {
              imputed_months: imputedRentAmount > 0 ? [{ amount: imputedRentAmount }] : [],
              damage_items: damageAmount > 0 ? [{ label: String(args.damage_reason || args.retained_reason || "Dommages"), amount: damageAmount }] : [],
            }
          : {}),
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      const action = String(args.action);
      rows.push({ label: "Action", value: { collect: "Encaisser la caution", return: "Restituer la caution", cancel_collect: "Annuler l'encaissement", cancel_return: "Annuler la restitution" }[action] || action });
      if (action === "collect") {
        rows.push({ label: "Montant", value: args.paid_amount != null ? euro(args.paid_amount) : "Montant prévu au bail" });
        rows.push({ label: "Date", value: String(args.paid_at || "—") });
      }
      if (action === "return") {
        if (args.returned_amount != null) rows.push({ label: "Restitué", value: euro(args.returned_amount) });
        const imputedRentAmount = Number(args.imputed_rent_amount || 0);
        const damageAmount = Number(args.damage_amount || 0);
        if (imputedRentAmount > 0) rows.push({ label: "Retenu — loyers/charges", value: euro(imputedRentAmount) });
        if (damageAmount > 0) rows.push({ label: "Retenu — dommages", value: euro(damageAmount) });
        if (imputedRentAmount <= 0 && damageAmount <= 0 && args.retained_amount != null) rows.push({ label: "Retenu", value: euro(args.retained_amount) });
        if (args.retained_reason) rows.push({ label: "Motif retenue", value: String(args.retained_reason) });
        if (args.damage_reason) rows.push({ label: "Motif dommages", value: String(args.damage_reason) });
        rows.push({ label: "Date", value: String(args.returned_at || "—") });
      }
      return rows;
    },
  },
  {
    name: "add_finance_transaction",
    description: "Ajoute une écriture manuelle dans Finance (charge ou recette hors loyer, ex. travaux, assurance, taxe foncière, crédit). Ne jamais utiliser pour un loyer (géré uniquement via confirm_payment/quittances) ni pour le dépôt de garantie (voir manage_deposit). Le bien concerné est obligatoire (même règle que le formulaire manuel) : fournis property_id, ou à défaut lease_id (le bien sera déduit du bail) — ne laisse jamais les deux vides, résous d'abord via list_properties/list_leases si l'utilisateur n'a donné qu'un nom/une adresse.",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string", description: "Bien concerné. Obligatoire sauf si lease_id est fourni (le bien sera alors déduit du bail)." },
        lease_id: { type: "string", description: "Optionnel : bail concerné. Si fourni sans property_id, le bien du bail est utilisé automatiquement." },
        direction: { type: "string", enum: ["in", "out"], description: "'in' = recette, 'out' = dépense." },
        category: { type: "string", enum: ["fees", "management", "repairs", "copro", "insurance", "tax", "utilities", "charges_recovered", "regularization", "loan", "other"] },
        label: { type: "string", description: "Libellé court de l'écriture." },
        amount: { type: "number" },
        occurred_at: { type: "string", description: "Date de l'écriture, YYYY-MM-DD." },
        status: {
          type: "string",
          enum: ["received", "expected", "paid"],
          description: "Statut de l'écriture. Par défaut (si omis) : 'received' pour une recette, 'paid' pour une dépense. Utilise explicitement 'expected' pour une recette pas encore encaissée — notamment une charge récupérable (ex. TEOM) facturée au locataire mais pas encore payée : sans ça elle serait vue à tort comme déjà réglée.",
        },
        occupancy_start: {
          type: "string",
          description: "Uniquement pour une récupération de TEOM (category=charges_recovered) via compute_teom_recovery : date de début d'occupation retenue pour ce calcul (occupancy_start de la part concernée), YYYY-MM-DD.",
        },
        assumed_occupancy_end: {
          type: "string",
          description: "Uniquement pour une récupération de TEOM (category=charges_recovered) via compute_teom_recovery, pour un locataire encore en place : date d'occupation supposée au moment du calcul (occupancy_end de la part concernée), YYYY-MM-DD. Avec occupancy_start, permet de détecter plus tard un départ anticipé qui rendrait le montant trop élevé.",
        },
        notes: { type: "string" },
      },
      required: ["direction", "category", "amount", "occurred_at"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      // Le bien est un champ obligatoire (même invariant que le formulaire
      // manuel de Finance) : si seul le bail est fourni, on résout le bien
      // depuis le bail plutôt que de faire confiance à ce que le modèle ait
      // pensé à passer aussi property_id — sinon l'écriture se crée avec un
      // bien vide, invisible tant qu'on ne rouvre pas l'écriture.
      let propertyId = args.property_id ? String(args.property_id) : null;
      if (!propertyId && args.lease_id) {
        const { data: lease } = await admin
          .from("leases")
          .select("property_id")
          .eq("id", String(args.lease_id))
          .eq("user_id", ctx.userId)
          .maybeSingle();
        propertyId = lease?.property_id || null;
      }
      if (!propertyId) {
        throw new Error("Le bien concerné est obligatoire : précise un bien ou un bail existant avant de créer cette écriture.");
      }
      const payload = {
        user_id: ctx.userId,
        property_id: propertyId,
        lease_id: args.lease_id || null,
        receipt_id: null,
        direction: String(args.direction),
        status: args.status ? String(args.status) : args.direction === "in" ? "received" : "paid",
        category: String(args.category),
        label: args.label ? String(args.label).trim() : null,
        amount: Number(args.amount),
        notes: args.notes ? String(args.notes).trim() : null,
        occurred_at: String(args.occurred_at),
        updated_at: new Date().toISOString(),
      };
      const { data, error } = await admin.from("transactions").insert(payload).select("id").single();
      if (error) throw new Error(error.message);

      // Garde-fou TEOM : si cette écriture est une récupération calculée
      // avec une occupation supposée, on la mémorise pour que le cron
      // landlord-alerts puisse détecter un départ anticipé plus tard.
      if (String(args.category) === "charges_recovered" && args.lease_id && args.occupancy_start && args.assumed_occupancy_end) {
        await admin.from("teom_recovery_charges").insert({
          user_id: ctx.userId,
          transaction_id: data.id,
          lease_id: String(args.lease_id),
          occupancy_start: String(args.occupancy_start),
          assumed_occupancy_end: String(args.assumed_occupancy_end),
        });
      }

      return { transaction_id: data.id };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const rows: Array<{ label: string; value: string }> = [];
      if (args.property_id) rows.push({ label: "Bien", value: await resolvePropertyLabel(admin, ctx.userId, args.property_id) });
      rows.push({ label: "Catégorie", value: FINANCE_CATEGORY_LABEL[String(args.category)] || String(args.category || "—") });
      rows.push({ label: "Sens", value: args.direction === "in" ? "Recette" : "Dépense" });
      rows.push({ label: "Montant", value: euro(args.amount) });
      rows.push({ label: "Date", value: String(args.occurred_at || "—") });
      if (args.label) rows.push({ label: "Libellé", value: String(args.label) });
      return rows;
    },
  },
  {
    name: "attach_invoice_document",
    description: "Classe dans une écriture Finance le PDF de facture précédemment importé (via extract_invoice_document) et déplace le fichier de son emplacement de transit vers le dossier définitif de l'écriture. Fonctionne aussi bien juste après la création d'une écriture (add_finance_transaction confirmé) que pour attacher rétroactivement un justificatif manquant sur une écriture déjà existante (ex. 'ajoute cette facture à l'écriture X') — dans les deux cas, demande d'abord confirmation à l'utilisateur avant d'appeler cet outil.",
    input_schema: {
      type: "object",
      properties: {
        transaction_id: { type: "string", description: "Id de l'écriture venant d'être créée." },
        staging_path: { type: "string", description: "Chemin renvoyé par extract_invoice_document pour ce document, inchangé." },
        file_name: { type: "string", description: "Nom de fichier renvoyé par extract_invoice_document, si connu." },
      },
      required: ["transaction_id", "staging_path"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const path = String(args.staging_path || "");
      if (!path.startsWith(`${ctx.userId}/loky-imports/`)) {
        throw new Error("Document introuvable ou non autorisé.");
      }
      const { data: transaction } = await admin
        .from("transactions")
        .select("id,property_id")
        .eq("id", args.transaction_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!transaction) throw new Error("Écriture introuvable.");

      const { data: file, error: downloadError } = await admin.storage.from(LEASE_CONTRACT_BUCKET).download(path);
      if (downloadError || !file) throw new Error("Document introuvable — a-t-il bien fini d'être envoyé ?");
      const buffer = Buffer.from(await file.arrayBuffer());

      const documentId = randomUUID();
      const finalPath = `${ctx.userId}/${transaction.id}/${documentId}.pdf`;
      const { error: uploadError } = await admin.storage
        .from("finance-documents")
        .upload(finalPath, buffer, { contentType: "application/pdf", upsert: true });
      if (uploadError) throw new Error(uploadError.message || "Classement du document impossible.");
      // Best-effort : le classement a déjà réussi à ce stade (upload + ligne
      // transaction_documents à venir), une erreur de nettoyage du fichier de
      // transit ne doit pas faire échouer l'action aux yeux de l'utilisateur.
      await admin.storage.from(LEASE_CONTRACT_BUCKET).remove([path]).catch(() => {});

      const { error: insertError } = await admin.from("transaction_documents").insert({
        user_id: ctx.userId,
        transaction_id: transaction.id,
        property_id: transaction.property_id || null,
        storage_bucket: "finance-documents",
        storage_path: finalPath,
        file_name: String(args.file_name || "facture.pdf").slice(0, 180),
        mime_type: "application/pdf",
        size_bytes: buffer.byteLength,
        document_kind: "invoice",
        updated_at: new Date().toISOString(),
      });
      if (insertError) throw new Error(insertError.message);
      invalidateStorageCache(ctx.userId);

      return {
        ok: true,
        next_steps: [{ section: "finance", link: { financeTab: "finance" }, label: "Voir l'écriture classée" }],
      };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: transaction } = await admin
        .from("transactions")
        .select("label,category")
        .eq("id", args.transaction_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      return [
        { label: "Écriture", value: transaction?.label || FINANCE_CATEGORY_LABEL[String(transaction?.category)] || "—" },
        { label: "Document", value: String(args.file_name || "facture importée") },
      ];
    },
  },
  {
    name: "list_finance_transactions",
    description: "Liste les écritures Finance existantes (charges, recettes, loyers, dépôts) ET renvoie un résumé chiffré déjà calculé (total encaissé, total dépensé, net, montants en attente non confirmés). Pour toute question de type cashflow/bilan/'combien j'ai gagné', utilise TOUJOURS les chiffres du champ summary tels quels — ne resomme jamais les lignes de transactions toi-même, et ne mélange jamais summary.pending_in_not_confirmed (non reçu) avec summary.total_in_confirmed (déjà reçu). À utiliser aussi pour toute question sur les écritures/charges déjà enregistrées (ex. 'quelles sont mes écritures récurrentes pour tel bien ?') — jamais open_declaration_helper pour ce type de question, qui sert uniquement à préparer une déclaration fiscale.",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string", description: "Optionnel : filtrer sur un bien." },
        lease_id: { type: "string", description: "Optionnel : filtrer sur un bail." },
        recurring_only: { type: "boolean", description: "Si vrai, ne renvoie que les écritures récurrentes (modèles), pas leurs occurrences passées générées." },
        limit: { type: "number", description: "Nombre maximum d'écritures détaillées renvoyées dans 'transactions', 30 par défaut (max 100) — n'affecte pas le calcul de 'summary', qui porte sur l'ensemble des écritures correspondant au filtre." },
      },
      required: [],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const requestedLimit = Math.min(100, Math.max(1, Number(args.limit) || 30));
      let query = admin
        .from("transactions")
        .select("id,property_id,lease_id,direction,status,category,label,amount,occurred_at,is_recurring,recurrence_frequency,recurrence_since,recurrence_end_date,notes")
        .eq("user_id", ctx.userId)
        .order("occurred_at", { ascending: false })
        .limit(500);
      if (args.property_id) query = query.eq("property_id", String(args.property_id));
      if (args.lease_id) query = query.eq("lease_id", String(args.lease_id));
      if (args.recurring_only) query = query.eq("is_recurring", true);
      const { data, error } = await query;
      if (error) throw new Error(error.message);
      const rows = data || [];

      // Résumé calculé ici, jamais laissé au modèle : seules les écritures
      // confirmées (received/paid) comptent comme du cashflow réel — une
      // écriture "expected" (non confirmée) reste distincte pour ne jamais
      // être présentée comme déjà encaissée/payée.
      let totalIn = 0;
      let totalOut = 0;
      let pendingIn = 0;
      let pendingOut = 0;
      for (const t of rows) {
        const amount = Number(t.amount || 0);
        const confirmed = t.status === "received" || t.status === "paid";
        if (t.direction === "in") {
          if (confirmed) totalIn += amount;
          else pendingIn += amount;
        } else {
          if (confirmed) totalOut += amount;
          else pendingOut += amount;
        }
      }

      return {
        summary: {
          total_in_confirmed: Math.round(totalIn * 100) / 100,
          total_out_confirmed: Math.round(totalOut * 100) / 100,
          net_confirmed: Math.round((totalIn - totalOut) * 100) / 100,
          pending_in_not_confirmed: Math.round(pendingIn * 100) / 100,
          pending_out_not_confirmed: Math.round(pendingOut * 100) / 100,
          transactions_counted_in_summary: rows.length,
        },
        transactions: rows.slice(0, requestedLimit).map((t: any) => ({
          ...t,
          category_label: FINANCE_CATEGORY_LABEL[t.category] || t.category,
        })),
      };
    },
  },
  {
    name: "open_finance",
    description: "Ouvre l'écran Finance (grand livre des écritures, trésorerie). À utiliser quand l'utilisateur veut consulter/gérer lui-même ses écritures plutôt que d'obtenir la réponse directement via list_finance_transactions.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    navigate: true,
    execute: async () => ({
      navigation: { section: "finance", link: { financeTab: "finance" }, label: "Ouvrir Finance" },
    }),
  },
  {
    name: "open_performance",
    description: "Ouvre l'écran Performance (cash-flow par bien, rentabilité, plan d'action d'optimisation). À proposer pour une question de cashflow/rentabilité/analyse de performance quand l'utilisateur veut explorer lui-même le détail — jamais open_finance pour ce type de question, qui n'affiche que le grand livre des écritures sans calcul de rentabilité.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    navigate: true,
    execute: async () => ({
      navigation: { section: "performance", link: {}, label: "Ouvrir Performance" },
    }),
  },
  {
    name: "get_occupancy_stats",
    description: "Calcule directement le taux d'occupation du parc — global et bien par bien (immeuble = un taux par lot) — sur une fenêtre glissante de 12 mois, avec le nombre de biens occupés/vacants maintenant, le turnover (nouvelles entrées locataire sur 12 mois) et l'ancienneté moyenne du locataire en place. Même calcul que le bloc \"Pilotage occupation\" de l'écran Biens. Utilise EXCLUSIVEMENT les chiffres renvoyés (occupancy_rate_12m, occupied_now, vacant_now, turnover_12m, average_current_tenant_days, per_unit) pour répondre à toute question sur le taux d'occupation / la vacance des biens — ne recalcule jamais ça toi-même à partir de list_properties/list_leases, tu ferais des erreurs. Termine en proposant open_biens (jamais open_performance) seulement si l'utilisateur veut explorer le détail visuellement.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    execute: async (ctx) => {
      const admin = requireAdmin();
      const now = new Date();
      const windowEnd = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1);
      const windowStart = addDays(windowEnd, -365);

      const [{ data: properties, error: propsError }, { data: lots, error: lotsError }, { data: leases, error: leasesError }] = await Promise.all([
        admin.from("properties").select("id,label,type").eq("user_id", ctx.userId).neq("status", "archived"),
        admin.from("property_lots").select("id,label,property_id,status,sort_order").eq("user_id", ctx.userId),
        admin.from("leases").select("id,status,property_id,lot_id,start_date,end_date").eq("user_id", ctx.userId),
      ]);
      if (propsError) throw new Error(propsError.message);
      if (lotsError) throw new Error(lotsError.message);
      if (leasesError) throw new Error(leasesError.message);

      const activeLotsByProperty = new Map<string, any[]>();
      for (const lot of lots || []) {
        if (String((lot as any)?.status || "active").toLowerCase() === "archived") continue;
        const pid = (lot as any)?.property_id;
        if (!pid) continue;
        if (!activeLotsByProperty.has(pid)) activeLotsByProperty.set(pid, []);
        activeLotsByProperty.get(pid)!.push(lot);
      }
      for (const arr of activeLotsByProperty.values()) arr.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

      type Unit = { label: string; leases: any[] };
      const units: Unit[] = [];
      for (const property of properties || []) {
        const propertyLots = (property as any)?.type === "building" ? activeLotsByProperty.get((property as any).id) || [] : [];
        if (propertyLots.length > 0) {
          for (const lot of propertyLots) {
            units.push({
              label: `${(property as any).label} — ${(lot as any).label}`,
              leases: (leases || []).filter((l: any) => l.lot_id === (lot as any).id),
            });
          }
        } else {
          units.push({ label: (property as any).label, leases: (leases || []).filter((l: any) => l.property_id === (property as any).id) });
        }
      }

      const rows = units.map(({ label, leases: unitLeases }) => {
        const usableLeases = unitLeases.filter(isLeaseUsable);
        const firstLeaseStart =
          usableLeases
            .map((l: any) => normalizeDate(l?.start_date))
            .filter((d): d is Date => Boolean(d))
            .sort((a, b) => a.getTime() - b.getTime())[0] || null;
        const analysisStart =
          firstLeaseStart && firstLeaseStart.getTime() > windowStart.getTime() && firstLeaseStart.getTime() < windowEnd.getTime()
            ? firstLeaseStart
            : windowStart;
        const analysisDays = Math.max(1, daysBetween(analysisStart, windowEnd));
        const currentLease =
          unitLeases
            .filter((l: any) => isLeaseCurrent(l, now))
            .sort((a: any, b: any) => (normalizeDate(b?.start_date)?.getTime() || 0) - (normalizeDate(a?.start_date)?.getTime() || 0))[0] || null;
        const occupiedDays12m = occupancyDaysForWindow(unitLeases, analysisStart, windowEnd);
        const vacancyDays12m = Math.max(0, analysisDays - occupiedDays12m);
        const turnover12m = unitLeases.filter((l: any) => {
          const start = normalizeDate(l?.start_date);
          return start && start.getTime() >= windowStart.getTime() && start.getTime() < windowEnd.getTime() && isLeaseUsable(l);
        }).length;
        const currentStart = normalizeDate(currentLease?.start_date);
        const currentTenantDays = currentStart ? daysBetween(currentStart, now) : null;
        return {
          label,
          occupied_now: !!currentLease,
          current_tenant_days: currentTenantDays,
          occupancy_rate_12m: Math.round((occupiedDays12m / analysisDays) * 1000) / 10,
          vacancy_days_12m: vacancyDays12m,
          turnover_12m: turnover12m,
          analysisDays,
          occupiedDays12m,
        };
      });

      const totalWindowDays = Math.max(1, rows.reduce((sum, r) => sum + r.analysisDays, 0));
      const totalOccupiedDays = rows.reduce((sum, r) => sum + r.occupiedDays12m, 0);
      const occupiedNow = rows.filter((r) => r.occupied_now).length;
      const currentDurations = rows.map((r) => r.current_tenant_days).filter((d): d is number => d != null);
      const averageCurrentTenantDays = currentDurations.length
        ? Math.round(currentDurations.reduce((sum, d) => sum + d, 0) / currentDurations.length)
        : null;

      return {
        total_units: rows.length,
        occupied_now: occupiedNow,
        vacant_now: rows.length - occupiedNow,
        occupancy_rate_12m: rows.length ? Math.round((totalOccupiedDays / totalWindowDays) * 1000) / 10 : 0,
        average_vacancy_days_12m: rows.length ? Math.round(rows.reduce((sum, r) => sum + r.vacancy_days_12m, 0) / rows.length) : 0,
        turnover_12m: rows.reduce((sum, r) => sum + r.turnover_12m, 0),
        average_current_tenant_days: averageCurrentTenantDays,
        per_unit: rows.map((r) => ({
          label: r.label,
          occupied_now: r.occupied_now,
          occupancy_rate_12m: r.occupancy_rate_12m,
          vacancy_days_12m: r.vacancy_days_12m,
          turnover_12m: r.turnover_12m,
        })),
      };
    },
  },
  {
    name: "open_biens",
    description: "Ouvre l'écran Biens, dont le bloc \"Pilotage occupation\" affiche le taux d'occupation du parc (12 mois), le nombre de biens occupés/vacants, le turnover et l'ancienneté des locataires. À proposer seulement après avoir donné les chiffres via get_occupancy_stats, si l'utilisateur veut explorer le détail visuellement — jamais open_performance pour une question d'occupation, cet écran-là calcule la rentabilité et le cash-flow, pas l'occupation.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    navigate: true,
    execute: async () => ({
      navigation: { section: "biens", link: {}, label: "Ouvrir Biens" },
    }),
  },
  {
    name: "delete_finance_transaction",
    description: "Supprime une écriture Finance simple (non récurrente). Refuse si l'écriture est liée à une quittance automatique (utiliser cancel_payment) ou à une opération de dépôt de garantie (utiliser manage_deposit) ou si elle fait partie d'une série récurrente (utiliser stop_recurring_transaction).",
    input_schema: {
      type: "object",
      properties: { transaction_id: { type: "string" } },
      required: ["transaction_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin
        .from("transactions")
        .select("id,receipt_id,category,is_recurring,recurrence_parent_id")
        .eq("id", args.transaction_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!tx) throw new Error("Écriture introuvable ou non autorisée.");
      if (tx.receipt_id) throw new Error("Cette écriture est liée à une quittance automatique — annule le paiement concerné via cancel_payment plutôt que de la supprimer directement.");
      if (["deposit_collected", "deposit_returned", "deposit_retained"].includes(String(tx.category))) {
        throw new Error("Cette écriture concerne un dépôt de garantie — utilise manage_deposit pour l'annuler proprement.");
      }
      if (tx.is_recurring || tx.recurrence_parent_id) throw new Error("Cette écriture fait partie d'une série récurrente — utilise stop_recurring_transaction pour l'arrêter proprement.");
      const { error } = await admin.from("transactions").delete().eq("id", args.transaction_id).eq("user_id", ctx.userId);
      if (error) throw new Error(error.message);
      return { ok: true };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin.from("transactions").select("label,category,amount,occurred_at,property_id").eq("id", args.transaction_id).eq("user_id", ctx.userId).maybeSingle();
      if (!tx) return [];
      const rows: Array<{ label: string; value: string }> = [];
      if (tx.property_id) rows.push({ label: "Bien", value: await resolvePropertyLabel(admin, ctx.userId, tx.property_id) });
      rows.push({ label: "Écriture", value: tx.label || FINANCE_CATEGORY_LABEL[tx.category] || tx.category });
      rows.push({ label: "Montant", value: euro(tx.amount) });
      rows.push({ label: "Date", value: String(tx.occurred_at || "—") });
      return rows;
    },
  },
  {
    name: "stop_recurring_transaction",
    description: "Arrête une écriture Finance récurrente à partir d'aujourd'hui : ferme la série et supprime les occurrences futures pas encore échues. Les occurrences passées restent inchangées.",
    input_schema: {
      type: "object",
      properties: { transaction_id: { type: "string", description: "Id de l'écriture récurrente (le modèle, pas une occurrence générée)." } },
      required: ["transaction_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin.from("transactions").select("id,is_recurring").eq("id", args.transaction_id).eq("user_id", ctx.userId).maybeSingle();
      if (!tx) throw new Error("Écriture introuvable ou non autorisée.");
      if (!tx.is_recurring) throw new Error("Cette écriture n'est pas une récurrente — utilise delete_finance_transaction pour la supprimer directement.");
      const today = new Date().toISOString().slice(0, 10);
      const { error: upErr } = await admin
        .from("transactions")
        .update({ recurrence_end_date: today, updated_at: new Date().toISOString() })
        .eq("id", args.transaction_id)
        .eq("user_id", ctx.userId);
      if (upErr) throw new Error(upErr.message);
      const { error: delErr } = await admin
        .from("transactions")
        .delete()
        .eq("recurrence_parent_id", args.transaction_id)
        .eq("user_id", ctx.userId)
        .gt("occurred_at", today);
      if (delErr) throw new Error(delErr.message);
      return { ok: true };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin.from("transactions").select("label,category,amount,property_id").eq("id", args.transaction_id).eq("user_id", ctx.userId).maybeSingle();
      if (!tx) return [];
      const rows: Array<{ label: string; value: string }> = [];
      if (tx.property_id) rows.push({ label: "Bien", value: await resolvePropertyLabel(admin, ctx.userId, tx.property_id) });
      rows.push({ label: "Écriture", value: tx.label || FINANCE_CATEGORY_LABEL[tx.category] || tx.category });
      rows.push({ label: "Montant", value: euro(tx.amount) });
      rows.push({ label: "Conséquence", value: "Arrêtée à partir d'aujourd'hui, occurrences futures supprimées" });
      return rows;
    },
  },
  {
    name: "update_finance_transaction",
    description: "Modifie une écriture Finance simple (non récurrente) déjà créée : montant, libellé, catégorie, date et/ou notes. Jamais pour une écriture récurrente (utilise update_recurring_transaction) ni pour une écriture liée à un loyer/une quittance (le montant d'un loyer se corrige uniquement via confirm_payment).",
    input_schema: {
      type: "object",
      properties: {
        transaction_id: { type: "string" },
        amount: { type: "number" },
        label: { type: "string" },
        category: { type: "string", enum: ["fees", "management", "repairs", "copro", "insurance", "tax", "utilities", "charges_recovered", "regularization", "loan", "other"] },
        occurred_at: { type: "string", description: "YYYY-MM-DD." },
        notes: { type: "string" },
      },
      required: ["transaction_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin
        .from("transactions")
        .select("id,is_recurring,recurrence_parent_id,receipt_id")
        .eq("id", args.transaction_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!tx) throw new Error("Écriture introuvable ou non autorisée.");
      if (tx.is_recurring || tx.recurrence_parent_id) throw new Error("Cette écriture est récurrente — utilise update_recurring_transaction.");
      if (tx.receipt_id) throw new Error("Cette écriture est liée à un loyer confirmé — son montant se corrige uniquement via confirm_payment, pas directement.");
      if (args.amount == null && !args.label && !args.category && !args.occurred_at && args.notes == null) {
        throw new Error("Indique au moins un champ à modifier (montant, libellé, catégorie, date ou notes).");
      }

      const patch: Record<string, any> = { updated_at: new Date().toISOString() };
      if (args.amount != null) patch.amount = Number(args.amount);
      if (args.label) patch.label = String(args.label).trim();
      if (args.category) patch.category = String(args.category);
      if (args.occurred_at) patch.occurred_at = String(args.occurred_at);
      if (args.notes != null) patch.notes = String(args.notes).trim() || null;

      const { error } = await admin.from("transactions").update(patch).eq("id", args.transaction_id).eq("user_id", ctx.userId);
      if (error) throw new Error(error.message);
      return { ok: true };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin.from("transactions").select("label,category,amount,property_id").eq("id", args.transaction_id).eq("user_id", ctx.userId).maybeSingle();
      const rows: Array<{ label: string; value: string }> = [];
      if (tx?.property_id) rows.push({ label: "Bien", value: await resolvePropertyLabel(admin, ctx.userId, tx.property_id) });
      rows.push({ label: "Écriture", value: tx?.label || FINANCE_CATEGORY_LABEL[String(tx?.category)] || String(tx?.category || "—") });
      if (tx) rows.push({ label: "Montant actuel", value: euro(tx.amount) });
      if (args.amount != null) rows.push({ label: "Nouveau montant", value: euro(args.amount) });
      if (args.label) rows.push({ label: "Nouveau libellé", value: String(args.label) });
      if (args.category) rows.push({ label: "Nouvelle catégorie", value: FINANCE_CATEGORY_LABEL[String(args.category)] || String(args.category) });
      if (args.occurred_at) rows.push({ label: "Nouvelle date", value: String(args.occurred_at) });
      return rows;
    },
  },
  {
    name: "update_recurring_transaction",
    description: "Modifie le montant et/ou le libellé d'une écriture Finance récurrente. scope='future' (par défaut) ne change que les prochaines occurrences, scope='all' modifie aussi les occurrences déjà enregistrées.",
    input_schema: {
      type: "object",
      properties: {
        transaction_id: { type: "string" },
        amount: { type: "number" },
        label: { type: "string" },
        scope: { type: "string", enum: ["future", "all"], description: "'future' par défaut." },
      },
      required: ["transaction_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin.from("transactions").select("id,is_recurring").eq("id", args.transaction_id).eq("user_id", ctx.userId).maybeSingle();
      if (!tx) throw new Error("Écriture introuvable ou non autorisée.");
      if (!tx.is_recurring) throw new Error("Cette écriture n'est pas une récurrente.");
      if (args.amount == null && !args.label) throw new Error("Indique au moins un montant ou un libellé à modifier.");

      const patch: Record<string, any> = { updated_at: new Date().toISOString() };
      if (args.amount != null) patch.amount = Number(args.amount);
      if (args.label) patch.label = String(args.label).trim();

      const { error: pErr } = await admin.from("transactions").update(patch).eq("id", args.transaction_id).eq("user_id", ctx.userId);
      if (pErr) throw new Error(pErr.message);

      const scope = args.scope === "all" ? "all" : "future";
      let childQuery = admin.from("transactions").update(patch).eq("recurrence_parent_id", args.transaction_id).eq("user_id", ctx.userId);
      if (scope === "future") {
        const today = new Date().toISOString().slice(0, 10);
        childQuery = childQuery.gt("occurred_at", today);
      }
      const { error: cErr } = await childQuery;
      if (cErr) throw new Error(cErr.message);
      return { ok: true };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: tx } = await admin.from("transactions").select("label,category,amount,property_id").eq("id", args.transaction_id).eq("user_id", ctx.userId).maybeSingle();
      const rows: Array<{ label: string; value: string }> = [];
      if (tx?.property_id) rows.push({ label: "Bien", value: await resolvePropertyLabel(admin, ctx.userId, tx.property_id) });
      rows.push({ label: "Écriture", value: tx?.label || FINANCE_CATEGORY_LABEL[String(tx?.category)] || String(tx?.category || "—") });
      if (args.amount != null) rows.push({ label: "Nouveau montant", value: euro(args.amount) });
      if (args.label) rows.push({ label: "Nouveau libellé", value: String(args.label) });
      rows.push({ label: "Portée", value: args.scope === "all" ? "Toutes les occurrences" : "Occurrences futures uniquement" });
      return rows;
    },
  },
  {
    name: "send_rent_revision",
    description: "Envoie au locataire la notification de révision annuelle du loyer selon l'IRL (Indice de Référence des Loyers). Résout automatiquement le trimestre de référence et le dernier IRL publié si non précisés — ne demande les trimestres à l'utilisateur que s'il veut les changer explicitement.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        ref_quarter: { type: "string", description: "Trimestre IRL de référence (ex. '2023-T2'). Calculé automatiquement si omis." },
        new_quarter: { type: "string", description: "Nouveau trimestre IRL à appliquer. Dernier publié par défaut si omis." },
      },
      required: ["lease_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,start_date,rent_amount,irl_sent_at")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");
      if (lease.irl_sent_at) throw new Error("Une révision est déjà en cours pour ce bail — annule-la d'abord (cancel_rent_revision) pour en renvoyer une nouvelle.");

      const irlTable = await getIrlTable();
      const refQuarter = String(args.ref_quarter || computeDefaultRefQuarter(lease, irlTable));
      const newQuarter = String(args.new_quarter || irlTable[0]?.quarter || "");
      if (!findIrlByQuarter(irlTable, refQuarter)) throw new Error(`Trimestre IRL de référence inconnu : ${refQuarter}`);
      if (!findIrlByQuarter(irlTable, newQuarter)) throw new Error(`Trimestre IRL inconnu : ${newQuarter}`);

      const data = await callInternalApi(ctx, "/api/landlord/send-revision", { userId: ctx.userId, leaseId: args.lease_id, refQuarter, newQuarter });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin.from("leases").select("start_date,rent_amount").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const irlTable = await getIrlTable();
      const refQuarter = String(args.ref_quarter || (lease ? computeDefaultRefQuarter(lease, irlTable) : ""));
      const newQuarter = String(args.new_quarter || irlTable[0]?.quarter || "");
      const refEntry = findIrlByQuarter(irlTable, refQuarter);
      const newEntry = findIrlByQuarter(irlTable, newQuarter);
      const currentRent = Number(lease?.rent_amount || 0);
      const newRent = refEntry && newEntry && refEntry.value > 0 ? Math.round(((currentRent * newEntry.value) / refEntry.value) * 100) / 100 : null;
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "IRL référence", value: refEntry?.label || refQuarter || "—" });
      rows.push({ label: "Nouvel IRL", value: newEntry?.label || newQuarter });
      rows.push({ label: "Loyer actuel", value: euro(currentRent) });
      if (newRent != null) rows.push({ label: "Nouveau loyer", value: euro(newRent) });
      return rows;
    },
  },
  {
    name: "cancel_rent_revision",
    description: "Annule une révision de loyer IRL envoyée mais pas encore appliquée.",
    input_schema: {
      type: "object",
      properties: { lease_id: { type: "string" } },
      required: ["lease_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const data = await callInternalApi(ctx, "/api/landlord/cancel-revision", { userId: ctx.userId, leaseId: args.lease_id });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      return leaseInfo ? [{ label: "Bien", value: leaseInfo.propertyLabel }, { label: "Locataire", value: leaseInfo.tenantName }] : [];
    },
  },
  {
    name: "generate_mise_en_demeure",
    description: "Génère une mise en demeure de payer (PDF) pour un locataire en impayé. Calcule lui-même les mois impayés réels du bail sur la période demandée — ne jamais laisser Claude inventer les montants ou les mois.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        months: { type: "number", description: "Nombre de mois à vérifier en remontant depuis aujourd'hui pour détecter les impayés, 6 par défaut (max 24)." },
        signature_place: { type: "string", description: "Ville depuis laquelle le courrier est signé. Par défaut la ville du bien." },
      },
      required: ["lease_id"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,property_id,lot_id,tenant_id,rent_amount,charges_amount")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      const { data: tenant } = await admin.from("tenants").select("full_name").eq("id", lease.tenant_id).eq("user_id", ctx.userId).maybeSingle();
      const propertyAddress = await resolvePropertyAddress(admin, ctx.userId, lease.property_id, lease.lot_id);
      const { data: property } = await admin.from("properties").select("city").eq("id", lease.property_id).eq("user_id", ctx.userId).maybeSingle();

      const monthsCount = Math.min(24, Math.max(1, Number(args.months) || 6));
      const currentMonth = new Date().toISOString().slice(0, 7);
      const [by, bm] = currentMonth.split("-").map(Number);
      const months = Array.from({ length: monthsCount }, (_, i) => {
        const d = new Date(Date.UTC(by, bm - 1 - i, 1));
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      });
      const periods = months.map((m) => getLeaseRentPeriod(lease, m)).filter((p): p is NonNullable<typeof p> => !!p);
      const { data: paymentsRows } = await admin
        .from("rent_payments")
        .select("period_start,paid_at,total_amount")
        .eq("lease_id", args.lease_id)
        .in("period_start", periods.map((p) => p.periodStart));
      const byStart = new Map((paymentsRows || []).map((r: any) => [r.period_start, r]));

      const unpaidRows = periods
        .filter((p) => {
          const row = byStart.get(p.periodStart) as any;
          return !row?.paid_at || Number(row.total_amount || 0) + 0.01 < p.total;
        })
        .map((p) => {
          const row = byStart.get(p.periodStart) as any;
          const missing = Math.round((p.total - Number(row?.total_amount || 0)) * 100) / 100;
          return { period: new Date(`${p.periodStart}T00:00:00`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" }), amount: missing };
        });

      if (unpaidRows.length === 0) {
        throw new Error("Aucun impayé détecté sur cette période pour ce bail — vérifie la situation avant d'envoyer une mise en demeure.");
      }

      const totalAmount = Math.round(unpaidRows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
      const todayISO = new Date().toISOString().slice(0, 10);
      const deadline = new Date();
      deadline.setDate(deadline.getDate() + 8);
      const signaturePlace = args.signature_place || property?.city || "";
      if (!signaturePlace) throw new Error("Indique la ville depuis laquelle envoyer ce courrier (lieu de signature).");

      const data = await callInternalApi(ctx, "/api/lease-contracts/generate-mise-en-demeure", {
        userId: ctx.userId,
        tenantName: tenant?.full_name || "Locataire",
        propertyAddress,
        unpaidRows,
        totalAmount,
        deadlineDate: deadline.toISOString().slice(0, 10),
        signaturePlace,
        signatureDate: todayISO,
      });
      return { ...data, unpaid_rows: unpaidRows, total_amount: totalAmount };
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "Document", value: "Mise en demeure de payer (PDF), montants calculés depuis les paiements réels" });
      return rows;
    },
  },
  {
    name: "generate_conge",
    description: "Génère une lettre de congé bailleur (PDF) : reprise, vente ou motif légitime. Ne s'applique qu'aux baux d'habitation (vide, meublé, étudiant, mobilité) — refuse pour un bail professionnel/commercial/autre (régime de congé différent, hors périmètre de cet outil) : informe l'utilisateur plutôt que d'essayer de contourner. Effet légal fort et délais de préavis stricts — ne jamais inventer le motif, le bénéficiaire ou le prix de vente : les demander explicitement à l'utilisateur si absents. Toujours confirmer avec l'utilisateur la date d'effet exacte du congé (échéance ou anniversaire du bail) avant d'appeler cet outil.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        kind: { type: "string", enum: ["reprise", "vente", "motif"] },
        lease_end_date: { type: "string", description: "Date d'effet du congé (échéance/anniversaire du bail), YYYY-MM-DD — à confirmer explicitement avec l'utilisateur, jamais devinée." },
        signature_place: { type: "string", description: "Ville depuis laquelle le courrier est signé. Par défaut la ville du bien." },
        beneficiary_name: { type: "string", description: "Obligatoire si kind='reprise'." },
        beneficiary_relationship: { type: "string", description: "Lien avec le bailleur (kind='reprise')." },
        beneficiary_current_address: { type: "string" },
        sale_price: { type: "number", description: "Obligatoire si kind='vente'." },
        sale_conditions: { type: "string" },
        motif_description: { type: "string", description: "Obligatoire si kind='motif' : description précise et réelle donnée par l'utilisateur, jamais inventée." },
      },
      required: ["lease_id", "kind", "lease_end_date"],
    },
    mutates: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,property_id,lot_id,tenant_id,start_date,lease_kind")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      const kind = String(args.kind);
      if (!["reprise", "vente", "motif"].includes(kind)) throw new Error("Motif de congé invalide.");
      if (kind === "reprise" && !args.beneficiary_name) throw new Error("Le nom du bénéficiaire de la reprise est requis.");
      if (kind === "vente" && !args.sale_price) throw new Error("Le prix de vente est requis pour un congé pour vente.");
      if (kind === "motif" && !args.motif_description) throw new Error("La description précise du motif légitime est requise.");

      const { data: tenant } = await admin.from("tenants").select("full_name").eq("id", lease.tenant_id).eq("user_id", ctx.userId).maybeSingle();
      const propertyAddress = await resolvePropertyAddress(admin, ctx.userId, lease.property_id, lease.lot_id);
      const { data: property } = await admin.from("properties").select("city").eq("id", lease.property_id).eq("user_id", ctx.userId).maybeSingle();
      const signaturePlace = args.signature_place || property?.city || "";
      if (!signaturePlace) throw new Error("Indique la ville depuis laquelle envoyer ce courrier (lieu de signature).");

      const data = await callInternalApi(ctx, "/api/lease-contracts/generate-conge", {
        userId: ctx.userId,
        leaseId: args.lease_id,
        kind,
        tenantName: tenant?.full_name || "Locataire",
        propertyAddress,
        leaseStartDate: lease.start_date,
        leaseEndDate: args.lease_end_date,
        bailType: lease.lease_kind,
        signaturePlace,
        signatureDate: new Date().toISOString().slice(0, 10),
        beneficiaryName: args.beneficiary_name,
        beneficiaryRelationship: args.beneficiary_relationship,
        beneficiaryCurrentAddress: args.beneficiary_current_address,
        salePrice: args.sale_price != null ? Number(args.sale_price) : undefined,
        saleConditions: args.sale_conditions,
        motifDescription: args.motif_description,
      });
      return data;
    },
    summarize: async (ctx, args) => {
      const admin = requireAdmin();
      const leaseInfo = await resolveLeaseSummary(admin, ctx.userId, args.lease_id);
      const rows: Array<{ label: string; value: string }> = [];
      if (leaseInfo) {
        rows.push({ label: "Bien", value: leaseInfo.propertyLabel });
        rows.push({ label: "Locataire", value: leaseInfo.tenantName });
      }
      rows.push({ label: "Motif", value: { reprise: "Reprise du logement", vente: "Vente du logement", motif: "Motif légitime et sérieux" }[String(args.kind)] || String(args.kind) });
      rows.push({ label: "Date d'effet", value: String(args.lease_end_date || "—") });
      if (args.kind === "reprise" && args.beneficiary_name) rows.push({ label: "Bénéficiaire", value: String(args.beneficiary_name) });
      if (args.kind === "vente" && args.sale_price != null) rows.push({ label: "Prix de vente", value: euro(args.sale_price) });
      if (args.kind === "motif" && args.motif_description) rows.push({ label: "Motif détaillé", value: String(args.motif_description) });
      return rows;
    },
  },
  {
    name: "generate_attestation",
    description: "Génère le texte d'un courrier/attestation locataire courant : demande de justificatif d'assurance habitation, déclaration d'entrée du locataire, déclaration de départ du locataire, ou attestation de fin de bail — même 4 modèles que l'écran Modèles de documents. Ne produit ni PDF ni enregistrement (comme le modèle correspondant côté cockpit) : renvoie uniquement le texte du courrier, à afficher intégralement dans le chat pour que l'utilisateur puisse le copier. Résout automatiquement le nom/l'adresse du bailleur (profil), le locataire et l'adresse du logement à partir du bail.",
    input_schema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["demande-assurance", "declaration-entree", "declaration-depart", "attestation-fin-bail"] },
        lease_id: { type: "string" },
        event_date: { type: "string", description: "Date d'entrée/de départ/de fin de bail, YYYY-MM-DD. Par défaut start_date (entrée) ou end_date (départ/fin de bail) du bail — ignoré pour demande-assurance." },
        signature_place: { type: "string", description: "Ville de signature. Par défaut la ville du bien." },
      },
      required: ["kind", "lease_id"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const kind = String(args.kind);
      if (!["demande-assurance", "declaration-entree", "declaration-depart", "attestation-fin-bail"].includes(kind)) {
        throw new Error("Type d'attestation invalide.");
      }
      const { data: lease } = await admin
        .from("leases")
        .select("id,property_id,lot_id,tenant_id,start_date,end_date")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      const [{ landlordName, landlordAddress }, tenantName, propertyAddress, propertyCity] = await Promise.all([
        resolveLandlordIdentity(admin, ctx.userId),
        resolveTenantName(admin, ctx.userId, lease.tenant_id),
        resolvePropertyAddress(admin, ctx.userId, lease.property_id, lease.lot_id),
        admin.from("properties").select("city").eq("id", lease.property_id).eq("user_id", ctx.userId).maybeSingle().then((r) => r.data?.city || ""),
      ]);

      const defaultEventDate = kind === "declaration-entree" ? lease.start_date : kind === "declaration-depart" || kind === "attestation-fin-bail" ? lease.end_date : null;
      const eventDate = args.event_date || defaultEventDate;
      if (kind !== "demande-assurance" && !eventDate) {
        throw new Error("Indique la date d'événement (entrée/départ/fin de bail) — ce bail n'a pas de date correspondante enregistrée.");
      }
      const signaturePlace = args.signature_place || propertyCity || "";
      if (!signaturePlace) throw new Error("Indique la ville depuis laquelle envoyer ce courrier (lieu de signature).");

      const today = fmtDateFr(new Date().toISOString().slice(0, 10));
      const eventDateFR = eventDate ? fmtDateFr(eventDate) : null;
      const leaseStartFR = fmtDateFr(lease.start_date);
      const landlord = landlordName || "[Nom du bailleur]";
      const tenant = tenantName || "[Nom du locataire]";
      const address = propertyAddress || "[adresse du logement]";
      const header = `${signaturePlace}, le ${today}\n\n${landlord}\n${landlordAddress || "[Adresse du bailleur]"}`;
      const signature = `\n\n${signaturePlace}, le ${today}\n\n\n___________________________\n${landlord}`;

      let letter: string;
      if (kind === "demande-assurance") {
        letter = `${header}\n\nÀ l'attention de ${tenant}\n\nObjet : Demande de justificatif d'assurance habitation — ${address}\n\nMadame, Monsieur,\n\nConformément à l'article 7g de la loi n° 89-462 du 6 juillet 1989, vous êtes tenu(e) de vous assurer contre les risques locatifs (incendie, dégât des eaux, explosion) pour le logement que vous occupez au ${address}, et de me justifier de cette assurance chaque année à ma demande.\n\nJe vous remercie de bien vouloir me faire parvenir une attestation d'assurance habitation en cours de validité dans les meilleurs délais.\n\nÀ défaut de réponse de votre part dans un délai raisonnable, je me réserve la possibilité de souscrire moi-même une assurance pour votre compte, dont le coût vous serait refacturé avec le loyer, conformément à la loi.\n\nVeuillez agréer, Madame, Monsieur, l'expression de mes salutations distinguées.${signature}`;
      } else if (kind === "declaration-entree") {
        letter = `${header}\n\nObjet : Déclaration d'entrée dans les lieux\n\nJe soussigné(e) ${landlord}, propriétaire du logement situé ${address}, atteste que ${tenant} occupe ce logement à titre de résidence depuis le ${eventDateFR}${leaseStartFR ? `, dans le cadre du bail signé le ${leaseStartFR}` : ""}.\n\nLa présente attestation est délivrée à l'intéressé(e) pour servir et valoir ce que de droit.${signature}`;
      } else if (kind === "declaration-depart") {
        letter = `${header}\n\nObjet : Déclaration de départ du locataire\n\nJe soussigné(e) ${landlord}, propriétaire du logement situé ${address}, atteste que ${tenant} a quitté ce logement le ${eventDateFR}, mettant fin à son occupation à titre de résidence.\n\nLa présente attestation est délivrée à l'intéressé(e) pour servir et valoir ce que de droit.${signature}`;
      } else {
        letter = `${header}\n\nObjet : Attestation de fin de bail\n\nJe soussigné(e) ${landlord}, atteste que le bail conclu avec ${tenant} pour le logement situé ${address}${leaseStartFR ? `, ayant débuté le ${leaseStartFR}` : ""}, a pris fin le ${eventDateFR}.\n\nLa présente attestation est délivrée à l'intéressé(e) pour servir et valoir ce que de droit.${signature}`;
      }
      return { letter };
    },
  },
  {
    name: "generate_restitution_depot",
    description: "Génère le texte du courrier de restitution du dépôt de garantie (avec ou sans retenues justifiées), délai légal inclus (1 mois sans dégradation constatée à l'état des lieux de sortie, 2 mois sinon). Ne produit ni PDF ni enregistrement : renvoie uniquement le texte du courrier, à afficher intégralement dans le chat. Résout automatiquement bailleur/locataire/logement/montant du dépôt à partir du bail (deposit_amount, voir list_leases) — ne jamais inventer un montant de dépôt.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        exit_date: { type: "string", description: "Date de remise des clés, YYYY-MM-DD. Par défaut end_date du bail." },
        has_issues: { type: "boolean", description: "Des dégradations ont été constatées à l'état des lieux de sortie (porte le délai légal à 2 mois)." },
        retenues: {
          type: "array",
          items: { type: "object", properties: { motif: { type: "string" }, amount: { type: "number" } }, required: ["motif", "amount"] },
          description: "Retenues sur le dépôt avec justificatif (motif + montant). Omis ou vide = restitution intégrale.",
        },
        restitution_mode: { type: "string", enum: ["virement", "cheque"], description: "Mode de restitution du solde, virement par défaut." },
        tenant_new_address: { type: "string", description: "Nouvelle adresse du locataire, pour l'envoi du courrier (optionnel)." },
        signature_place: { type: "string" },
      },
      required: ["lease_id"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,property_id,lot_id,tenant_id,end_date,deposit_amount")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");
      const depositAmount = Number(lease.deposit_amount || 0);
      if (depositAmount <= 0) throw new Error("Ce bail n'a pas de montant de dépôt de garantie enregistré (deposit_amount) — vérifie via list_leases avant de générer ce courrier.");

      const [{ landlordName, landlordAddress }, tenantName, propertyAddress, propertyCity] = await Promise.all([
        resolveLandlordIdentity(admin, ctx.userId),
        resolveTenantName(admin, ctx.userId, lease.tenant_id),
        resolvePropertyAddress(admin, ctx.userId, lease.property_id, lease.lot_id),
        admin.from("properties").select("city").eq("id", lease.property_id).eq("user_id", ctx.userId).maybeSingle().then((r) => r.data?.city || ""),
      ]);

      const exitDate = args.exit_date || lease.end_date;
      const retenues: Array<{ motif: string; amount: number }> = Array.isArray(args.retenues) ? args.retenues : [];
      const totalRetenues = Math.round(retenues.reduce((s, r) => s + Math.max(0, Number(r.amount) || 0), 0) * 100) / 100;
      const montantRestitue = Math.max(0, Math.round((depositAmount - totalRetenues) * 100) / 100);
      const delaiMois = args.has_issues ? 2 : 1;
      const mode = args.restitution_mode === "cheque" ? "cheque" : "virement";
      const signaturePlace = args.signature_place || propertyCity || "";
      if (!signaturePlace) throw new Error("Indique la ville depuis laquelle envoyer ce courrier (lieu de signature).");

      const today = fmtDateFr(new Date().toISOString().slice(0, 10));
      const landlord = landlordName || "[Nom du bailleur]";
      const retenuesBlock =
        retenues.length > 0
          ? `\nDéductions effectuées sur justificatifs :\n${retenues.map((r) => `  - ${r.motif} : ${euro(r.amount)}`).join("\n")}\n\nTotal des retenues : ${euro(totalRetenues)}\n`
          : "\nAucune retenue n'est effectuée.\n";
      const modeEnvoi = mode === "virement" ? "par virement bancaire sur le compte dont vous m'aurez communiqué les coordonnées" : "par chèque adressé à votre nouvelle adresse";

      const letter = `${signaturePlace}, le ${today}

${landlord}
${landlordAddress || "[Adresse du bailleur]"}

À l'attention de ${tenantName || "[Nom du locataire]"}${args.tenant_new_address ? `\n${args.tenant_new_address}` : ""}

Objet : Restitution du dépôt de garantie — ${propertyAddress || "[adresse du logement]"}

Madame, Monsieur,

Suite à la restitution des clés du logement situé ${propertyAddress || "[adresse]"}${exitDate ? ` le ${fmtDateFr(exitDate)}` : ""}, je procède à la régularisation du dépôt de garantie conformément à l'article 22 de la loi n° 89-462 du 6 juillet 1989.

Dépôt de garantie initial : ${euro(depositAmount)}
${retenuesBlock}
Montant restitué : ${euro(montantRestitue)}

Je vous adresse ce solde ${modeEnvoi} dans un délai de ${delaiMois} mois à compter de la remise des clés, conformément à la loi.${retenues.length > 0 ? "\n\nLes justificatifs correspondant aux retenues effectuées (devis, factures) vous sont joints au présent courrier." : ""}

Veuillez agréer, Madame, Monsieur, l'expression de mes salutations distinguées.

${signaturePlace}, le ${today}


___________________________
${landlord}`;

      return { letter, deposit_amount: depositAmount, total_retenues: totalRetenues, montant_restitue: montantRestitue, delai_mois: delaiMois };
    },
  },
  {
    name: "generate_regularisation_charges",
    description: "Génère le texte du courrier de régularisation annuelle des charges locatives récupérables (provisions encaissées vs charges réelles, complément dû ou trop-perçu calculé automatiquement). Ne produit ni PDF ni enregistrement : renvoie uniquement le texte du courrier, à afficher intégralement dans le chat. Résout automatiquement bailleur/locataire/logement à partir du bail — demande toujours la période, les provisions encaissées et le détail des charges réelles à l'utilisateur, ne les invente jamais.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        period_start: { type: "string", description: "Début de la période de régularisation, YYYY-MM-DD." },
        period_end: { type: "string", description: "Fin de la période de régularisation, YYYY-MM-DD." },
        provisions: { type: "number", description: "Provisions sur charges encaissées sur la période." },
        charges: {
          type: "array",
          items: { type: "object", properties: { motif: { type: "string" }, amount: { type: "number" } }, required: ["motif", "amount"] },
          description: "Détail des postes de charges réelles récupérables (eau, chauffage collectif, TEOM, entretien parties communes...).",
        },
        est_copropriete: { type: "boolean", description: "Logement en copropriété (décompte du syndic) — true par défaut. Mettre false pour une maison / facturation directe." },
        signature_place: { type: "string" },
      },
      required: ["lease_id", "period_start", "period_end", "provisions", "charges"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin
        .from("leases")
        .select("id,property_id,lot_id,tenant_id")
        .eq("id", args.lease_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      const [{ landlordName, landlordAddress }, tenantName, propertyAddress, propertyCity] = await Promise.all([
        resolveLandlordIdentity(admin, ctx.userId),
        resolveTenantName(admin, ctx.userId, lease.tenant_id),
        resolvePropertyAddress(admin, ctx.userId, lease.property_id, lease.lot_id),
        admin.from("properties").select("city").eq("id", lease.property_id).eq("user_id", ctx.userId).maybeSingle().then((r) => r.data?.city || ""),
      ]);

      const charges: Array<{ motif: string; amount: number }> = Array.isArray(args.charges) ? args.charges : [];
      if (charges.length === 0) throw new Error("Indique au moins un poste de charges réelles.");
      const provisions = Math.max(0, Number(args.provisions) || 0);
      const totalCharges = Math.round(charges.reduce((s, c) => s + Math.max(0, Number(c.amount) || 0), 0) * 100) / 100;
      const regularisation = Math.round((totalCharges - provisions) * 100) / 100;
      const estCopropriete = args.est_copropriete !== false;
      const signaturePlace = args.signature_place || propertyCity || "";
      if (!signaturePlace) throw new Error("Indique la ville depuis laquelle envoyer ce courrier (lieu de signature).");

      const today = fmtDateFr(new Date().toISOString().slice(0, 10));
      const landlord = landlordName || "[Nom du bailleur]";
      const periodLabel = args.period_start && args.period_end ? `du ${fmtDateFr(args.period_start)} au ${fmtDateFr(args.period_end)}` : "[période à préciser]";
      const chargesBlock = charges.map((c) => `  - ${c.motif} : ${euro(c.amount)}`).join("\n");
      const base = estCopropriete ? "selon le décompte de charges de copropriété établi par le syndic" : "selon les factures réelles de la période";
      const resultBlock =
        regularisation > 0
          ? `Solde restant dû par le locataire : ${euro(regularisation)}. Je vous remercie de bien vouloir régulariser cette somme dans les meilleurs délais.`
          : regularisation < 0
          ? `Trop-perçu à vous rembourser : ${euro(Math.abs(regularisation))}. Ce montant vous sera restitué dans les meilleurs délais.`
          : "Les provisions versées correspondent exactement aux charges réelles de la période : aucune somme n'est due de part et d'autre.";

      const letter = `${signaturePlace}, le ${today}

${landlord}
${landlordAddress || "[Adresse du bailleur]"}

À l'attention de ${tenantName || "[Nom du locataire]"}
${propertyAddress || "[Adresse du logement]"}

Objet : Régularisation annuelle des charges locatives — période ${periodLabel}

Madame, Monsieur,

Conformément à l'article 23 de la loi n° 89-462 du 6 juillet 1989 et au décret n° 87-713 du 26 août 1987, je procède à la régularisation annuelle des charges locatives du logement situé ${propertyAddress || "[adresse du logement]"}, pour la période ${periodLabel}.

Provisions sur charges encaissées sur la période : ${euro(provisions)}

Charges réelles récupérables (${base}) :
${chargesBlock}

Total des charges réelles récupérables : ${euro(totalCharges)}

${resultBlock}

Conformément à la loi, les justificatifs (décompte de charges de copropriété et/ou factures) sont tenus à votre disposition et vous seront communiqués sur simple demande pendant une durée de 6 mois à compter de l'envoi du présent décompte.

Veuillez agréer, Madame, Monsieur, l'expression de mes salutations distinguées.

${signaturePlace}, le ${today}


___________________________
${landlord}`;

      return { letter, total_charges: totalCharges, provisions, regularisation };
    },
  },
  {
    name: "open_lease_contract",
    description: "Ouvre l'assistant de contrat de bail (génération PDF ou import d'un contrat existant, mentions légales, signature) pour un bail déjà créé. À proposer systématiquement après la création d'un bail, ou si l'utilisateur demande à créer/importer un contrat.",
    input_schema: {
      type: "object",
      properties: { lease_id: { type: "string" } },
      required: ["lease_id"],
    },
    mutates: false,
    navigate: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin.from("leases").select("id").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");
      return {
        navigation: {
          section: "baux",
          link: { leaseId: args.lease_id, openContract: true },
          label: "Créer ou importer le contrat de bail",
        },
      };
    },
  },
  {
    name: "open_etat_des_lieux",
    description: "Ouvre la section état des lieux pour un bail déjà créé, prêt à réaliser l'état des lieux d'entrée ou de sortie. À proposer après la création d'un bail, ou si l'utilisateur demande à faire un état des lieux. Renvoie edl_delegated=true si le bien est délégué à une agence (bail_edl) : dans ce cas, dis clairement à l'utilisateur que la saisie guidée est désactivée pour ce bien et que seul l'import du PDF fourni par l'agence est possible — ne dis jamais qu'il pourra 'créer' l'état des lieux normalement.",
    input_schema: {
      type: "object",
      properties: { lease_id: { type: "string" } },
      required: ["lease_id"],
    },
    mutates: false,
    navigate: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin.from("leases").select("id,property_id").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");
      const { data: property } = await admin
        .from("properties")
        .select("delegated_services,delegation_agency_name")
        .eq("id", lease.property_id)
        .eq("user_id", ctx.userId)
        .maybeSingle();
      const edlDelegated = !!property?.delegated_services?.includes("bail_edl");
      return {
        edl_delegated: edlDelegated,
        delegation_agency_name: edlDelegated ? property?.delegation_agency_name || null : null,
        navigation: {
          section: "etat_des_lieux",
          link: { leaseId: args.lease_id },
          label: "Ouvrir l'état des lieux pour ce bail",
        },
      };
    },
  },
  {
    name: "get_edl_download_link",
    description: "Génère un lien de téléchargement direct (valable 10 minutes) vers le PDF d'un état des lieux (entrée ou sortie) déjà finalisé pour un bail. À utiliser quand l'utilisateur veut le PDF de l'état des lieux directement dans la conversation (ex. 'donne-moi le lien de l'état des lieux d'entrée', 'télécharge l'EDL de sortie'). Si report_type n'est pas précisé et que le bail a un état des lieux d'entrée ET de sortie finalisés, demande lequel avant d'appeler l'outil plutôt que d'en choisir un au hasard. Présente le lien renvoyé (download_url) sous forme de lien markdown avec un libellé court, ex. [Télécharger l'état des lieux d'entrée (PDF)](download_url) — ne colle JAMAIS l'URL brute en clair dans le texte, elle est illisible et casse l'affichage.",
    input_schema: {
      type: "object",
      properties: {
        lease_id: { type: "string" },
        report_type: { type: "string", enum: ["entry", "exit"], description: "Entrée ou sortie. Si omis et qu'un seul état des lieux finalisé existe pour ce bail, celui-ci est utilisé automatiquement." },
      },
      required: ["lease_id"],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: lease } = await admin.from("leases").select("id").eq("id", args.lease_id).eq("user_id", ctx.userId).maybeSingle();
      if (!lease) throw new Error("Bail introuvable ou non autorisé.");

      let query = admin
        .from("inventory_reports")
        .select("id,report_type,status,pdf_url,performed_at")
        .eq("lease_id", args.lease_id)
        .eq("user_id", ctx.userId)
        .in("status", ["ready", "signed", "archived"]);
      if (args.report_type) query = query.eq("report_type", String(args.report_type));
      const { data: reports } = await query;

      const available = (reports || []).filter((r: any) => r.pdf_url);
      if (available.length === 0) {
        throw new Error(
          "Aucun état des lieux finalisé (avec PDF) trouvé pour ce bail" +
            (args.report_type ? ` de type ${args.report_type === "entry" ? "entrée" : "sortie"}` : "") +
            "."
        );
      }
      if (available.length > 1) {
        throw new Error(
          `Plusieurs états des lieux finalisés existent pour ce bail (${available.map((r: any) => (r.report_type === "entry" ? "entrée" : "sortie")).join(", ")}) — précise lequel (entrée ou sortie).`
        );
      }
      const report = available[0] as any;

      const rawPdfUrl = String(report.pdf_url);
      const sepIndex = rawPdfUrl.indexOf(":");
      if (sepIndex === -1) throw new Error("pdf_url invalide.");
      const bucket = rawPdfUrl.slice(0, sepIndex);
      const path = rawPdfUrl.slice(sepIndex + 1);

      const { data: signed, error: signErr } = await admin.storage.from(bucket).createSignedUrl(path, 600);
      if (signErr || !signed?.signedUrl) throw new Error(signErr?.message || "Impossible de générer le lien.");

      return {
        download_url: signed.signedUrl,
        expires_in_seconds: 600,
        report_type: report.report_type,
        performed_at: report.performed_at,
      };
    },
  },
  {
    name: "list_lmnp_inventory_status",
    description: "Liste UNIQUEMENT les biens/lots éligibles à l'inventaire LMNP (bail meublé actif — furnished_primary, furnished_student ou mobility ; jamais un bien loué nu), avec pour chacun le % de conformité et le détail des éléments obligatoires manquants ou en quantité insuffisante. Appelle-le AVANT de proposer une liste de biens pour une question d'inventaire LMNP : ne propose jamais un bien non meublé, et donne directement le détail de ce qui manque plutôt que de renvoyer l'utilisateur voir l'écran lui-même.",
    input_schema: {
      type: "object",
      properties: { property_id: { type: "string", description: "Optionnel : limite le résultat à un seul bien (utile une fois le bien identifié)." } },
      required: [],
    },
    mutates: false,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const [{ data: properties, error: propErr }, { data: lots, error: lotsErr }, { data: leases, error: leasesErr }] = await Promise.all([
        admin.from("properties").select("id,label,type,delegated_services,status").eq("user_id", ctx.userId).neq("status", "archived"),
        admin.from("property_lots").select("id,label,property_id,status").eq("user_id", ctx.userId).neq("status", "archived"),
        admin.from("leases").select("id,property_id,lot_id,status,lease_kind").eq("user_id", ctx.userId),
      ]);
      if (propErr) throw new Error(propErr.message);
      if (lotsErr) throw new Error(lotsErr.message);
      if (leasesErr) throw new Error(leasesErr.message);

      const allProperties = properties || [];
      const allLots = lots || [];
      const allLeases = leases || [];

      type Target = { property_id: string; lot_id: string | null; label: string };
      const targets: Target[] = [];
      for (const property of allProperties) {
        if (args.property_id && property.id !== String(args.property_id)) continue;
        if (property.type === "building") {
          const lotsForProperty = allLots.filter((l: any) => l.property_id === property.id);
          for (const lot of lotsForProperty) {
            if (lotRequiresLmnpInventory(lot.id, allLeases)) {
              targets.push({ property_id: property.id, lot_id: lot.id, label: `${property.label} — ${lot.label}` });
            }
          }
        } else if (propertyRequiresLmnpInventory(property.id, allLeases, allProperties)) {
          targets.push({ property_id: property.id, lot_id: null, label: property.label });
        }
      }

      if (targets.length === 0) {
        return { eligible_properties: [], note: "Aucun bien meublé actif (bail furnished_primary/furnished_student/mobility) — l'inventaire LMNP ne s'applique à aucun bien pour l'instant." };
      }

      const results = await Promise.all(
        targets.map(async (target) => {
          let query = admin
            .from("property_inventory_items")
            .select("label,is_required_lmnp,actual_quantity,required_quantity,condition")
            .eq("user_id", ctx.userId)
            .eq("property_id", target.property_id);
          query = target.lot_id ? query.eq("lot_id", target.lot_id) : query.is("lot_id", null);
          const { data: items, error } = await query;
          if (error) throw new Error(error.message);

          const required = (items || []).filter((i: any) => i.is_required_lmnp);
          const requiredLabels = new Set(required.map((i: any) => String(i.label).trim().toLowerCase()));
          const neverTracked = LMNP_REQUIRED_ITEMS.filter((canonical) => !requiredLabels.has(canonical.label.toLowerCase()));
          const incomplete = required.filter((i: any) => ["missing", "partial", "replace"].includes(getLmnpItemStatus(i)));
          const requiredOk = required.filter((i: any) => getLmnpItemStatus(i) === "ok").length;
          const requiredTotal = required.length + neverTracked.length;
          const compliancePercent = requiredTotal ? Math.round((requiredOk / requiredTotal) * 100) : 0;

          const missingLabels = [
            ...neverTracked.map((i) => i.label),
            ...incomplete.map((i: any) => i.label),
          ];

          return {
            property_id: target.property_id,
            lot_id: target.lot_id,
            label: target.label,
            compliance_percent: compliancePercent,
            missing_or_incomplete_items: missingLabels,
          };
        })
      );

      return { eligible_properties: results };
    },
  },
  {
    name: "open_inventaire_lmnp",
    description: "Ouvre l'inventaire mobilier LMNP pour un bien (et un lot si c'est un immeuble), prêt à vérifier ou compléter les obligations de logement meublé. À proposer si le bail créé est meublé, ou si l'utilisateur demande à voir/compléter l'inventaire.",
    input_schema: {
      type: "object",
      properties: {
        property_id: { type: "string" },
        lot_id: { type: "string", description: "Si le bien est un immeuble (type='building')." },
      },
      required: ["property_id"],
    },
    mutates: false,
    navigate: true,
    execute: async (ctx, args) => {
      const admin = requireAdmin();
      const { data: property } = await admin.from("properties").select("id").eq("id", args.property_id).eq("user_id", ctx.userId).maybeSingle();
      if (!property) throw new Error("Bien introuvable ou non autorisé.");
      return {
        navigation: {
          section: "inventaire",
          link: { propertyId: args.property_id, lotId: args.lot_id || undefined },
          label: "Ouvrir l'inventaire LMNP pour ce bien",
        },
      };
    },
  },
  {
    name: "open_declaration_helper",
    description: "Ouvre l'aide à la déclaration fiscale (Finance) qui calcule micro-BIC vs réel, LMNP vs nu, avec les vrais chiffres du compte. À proposer pour une question de choix de régime fiscal ou de préparation de déclaration, plutôt que de répondre soi-même (l'outil calcule avec les vraies données, pas une estimation générique).",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    navigate: true,
    execute: async () => ({
      navigation: { section: "finance", link: { financeTab: "declaration" }, label: "Ouvrir l'aide à la déclaration" },
    }),
  },
  {
    name: "find_help_content",
    description: "Liste les guides pratiques et articles de blog gratuits de lokt.fr (titres + liens réels). À utiliser pour une question générale de droit locatif, fiscalité, gestion ou investissement qui sort du périmètre des actions de l'assistant : choisis 1-2 entrées les plus pertinentes dans la liste renvoyée et cite leur url exacte — n'invente JAMAIS un titre ou un lien qui n'est pas dans le résultat de cet outil.",
    input_schema: { type: "object", properties: {}, required: [] },
    mutates: false,
    execute: async () => {
      const { GUIDES } = await import("../guides");
      const { getAllPostsMeta } = await import("../blog");
      const guides = GUIDES.map((g) => ({ title: g.title, url: `/guides/${g.slug}`, category: g.category }));
      const articles = (await getAllPostsMeta()).map((p) => ({
        title: p.frontmatter.title,
        url: `/blog/${p.slug}`,
        category: p.frontmatter.category || null,
      }));
      return { guides, articles };
    },
  },
];

export function getAssistantTool(name: string): AssistantTool | undefined {
  return assistantTools.find((t) => t.name === name);
}

export function assistantToolDefinitionsForClaude() {
  return assistantTools.map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema }));
}

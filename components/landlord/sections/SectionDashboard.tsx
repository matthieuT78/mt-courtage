// components/landlord/sections/SectionDashboard.tsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/router";
import { ArrowTrendingUpIcon, ArrowUturnLeftIcon, BellIcon, CalendarDaysIcon, CheckCircleIcon, ChevronDownIcon, HomeModernIcon, InformationCircleIcon, LinkIcon, NoSymbolIcon, PaperAirplaneIcon, UserCircleIcon, WrenchScrewdriverIcon, XMarkIcon } from "@heroicons/react/24/outline";
import { KpiCard, SectionTitle, formatEuro, fmtDate, Pill } from "../UiBits";
import { cx } from "../ui/uiHelpers";
import type { Lease, Property, PropertyFinance, PropertyLot, RentPayment, RentReceipt, Tenant } from "../../../lib/landlord/types";
import type { LandlordSectionKey } from "../SidebarNav";
import type { Profile } from "../../../hooks/useProfile";
import { supabase } from "../../../lib/supabaseClient";
import { getLeaseRentPeriod } from "../../../lib/rentPeriod";
import { getLeasePaymentDueDate } from "../../../lib/rentSchedule";
import { isActivePropertyLike } from "../../../lib/landlord/archiveFilters";
import { isLmnpItemCompliant, lotRequiresLmnpInventory, propertyRequiresLmnpInventory } from "../../../lib/landlord/lmnpInventory";
import { computeOnboardingStatus } from "../../../lib/landlord/onboardingStatus";
import { computeLeaseWatchInfo, isLeaseActiveOn } from "../../../lib/landlord/leaseRenewal";
import { isReceivedIncome as isReceivedIncomeTransaction, isRecurringFlow as isRecurringFlowTransaction } from "../../../lib/landlord/performanceCalc";
import { DONNEES_IMMO_FALLBACK } from "../../../lib/donnees-reference";
import type { Plan } from "../../../lib/permissions";
import { TransitionPanel } from "./TransitionPanel";
import { ReferralBanner } from "../ReferralBanner";

// Exemples de commandes Loky affichés sous forme de texte (non cliquable —
// trop peu de chances qu'une suggestion générique corresponde exactement à
// ce que l'utilisateur veut faire). Change une fois par jour, pas à chaque
// rendu, pour que l'ensemble reste stable sur une session.
const LOKY_SUGGESTIONS_POOL = [
  "Créer un bail",
  "Confirmer un paiement reçu",
  "Chercher un nouveau locataire",
  "Créer un bien",
  "Renvoyer la dernière quittance",
  "Vérifier si un loyer est en retard",
  "Créer un état des lieux",
  "Calculer le dépôt de garantie",
  "Relancer un locataire pour une pièce manquante",
  "Résumer les paiements du mois",
  "Mettre à jour le loyer d'un bail",
  "Retrouver un document archivé",
];

function getDailyLokySuggestions(count = 3): string[] {
  const now = new Date();
  const startOfYear = new Date(now.getFullYear(), 0, 0);
  const dayOfYear = Math.floor((now.getTime() - startOfYear.getTime()) / 86_400_000);
  const pool = LOKY_SUGGESTIONS_POOL;
  const startIndex = dayOfYear % pool.length;
  return Array.from({ length: count }, (_, i) => pool[(startIndex + i) % pool.length]);
}

type DashboardAlert = {
  tone: "emerald" | "amber" | "red";
  title: string;
  desc: string;
  action?: string;
};

type AlertSnoozeState = Record<string, { ignored?: boolean; until?: string }>;

type TransactionRow = {
  id: string;
  occurred_at: string;
  direction: "in" | "out";
  amount: number;
  property_id?: string | null;
  status?: string | null;
  category?: string | null;
  is_recurring?: boolean | null;
  recurrence_parent_id?: string | null;
  recurrence_frequency?: string | null;
  recurrence_since?: string | null;
  recurrence_end_date?: string | null;
};

const pad2 = (value: number) => String(value).padStart(2, "0");
const toISODate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const addMonths = (d: Date, delta: number) => new Date(d.getFullYear(), d.getMonth() + delta, 1);
const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};
const daysBetween = (start: Date, end: Date) => Math.max(0, Math.ceil((end.getTime() - start.getTime()) / 86400000));
const normalizeDate = (value?: string | null) => {
  if (!value) return null;
  const d = new Date(String(value).slice(0, 10) + "T00:00:00");
  return Number.isNaN(d.getTime()) ? null : d;
};
const monthLabel = (key: string) => {
  const [year, month] = key.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString("fr-FR", { month: "short" });
};
const clampPct = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
function isLeaseUsable(lease: Lease) {
  const status = String(lease?.status || "").toLowerCase();
  return status !== "draft" && status !== "archived";
}

// Consolidé le 2026-12-02 dans lib/landlord/leaseRenewal.ts (isLeaseActiveOn) —
// cette fonction était dupliquée verbatim dans SectionBiens.tsx avec le même
// bug de reconduction tacite, corrigé une fois dans chaque copie avant d'être
// fusionné en une seule source.
function isLeaseCurrent(lease: Lease, now: Date) {
  return isLeaseActiveOn(lease, now);
}

function occupancyDaysForWindow(leases: Lease[], windowStart: Date, windowEnd: Date) {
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

function paymentStatusForLease(lease: Lease, yyyymm: string, payment?: RentPayment | null) {
  const rentPeriod = getLeaseRentPeriod(lease, yyyymm);
  const expectedTotal = Number(rentPeriod?.total || 0);
  const paidTotal = Number(payment?.total_amount || 0);

  if (!payment?.paid_at) return { label: "À suivre", missing: expectedTotal, incomplete: false };
  if (paidTotal + 0.01 < expectedTotal) {
    return { label: "Paiement incomplet", missing: Math.max(0, expectedTotal - paidTotal), incomplete: true };
  }
  return { label: "Encaissé", missing: 0, incomplete: false };
}

// "Pourquoi" plutôt que "quoi" : ces textes s'affichent au survol du petit
// icône d'info sur chaque étape de la mise en route, pour un nouvel
// utilisateur qui ne devine pas ce que chaque étape lui apporte.
const ONBOARDING_STEP_WHY: Record<string, string> = {
  profil: "Votre nom et votre adresse apparaissent sur les quittances, baux et états des lieux générés. Sans ça, ces documents ne sont pas utilisables tels quels.",
  biens: "La fiche du bien (adresse, type, surface) sert de base à tout le reste : loyers, quittances, performance, déclarations fiscales.",
  locataires: "Le dossier locataire (nom, email) permet d'envoyer automatiquement les quittances et les relances de loyer, sans ressaisir l'information à chaque fois.",
  baux: "La location relie le bien, le locataire et le loyer. C'est elle qui déclenche le suivi des paiements, les quittances et les alertes d'échéance.",
  finance: "Prix d'achat et taux de crédit alimentent votre trésorerie (encaissé vs dépenses) juste ici sur ce tableau de bord, et débloquent l'analyse complète de rentabilité (cash-flow, rendement net) dans Performance.",
};

function actionTarget(action?: string): LandlordSectionKey | null {
  const a = (action || "").toLowerCase();
  if (a.includes("bien") || a.includes("logement")) return "biens";
  if (a.includes("locataire")) return "locataires";
  if (a.includes("bail")) return "baux";
  if (a.includes("quittance") || a.includes("retard") || a.includes("paiement")) return "quittances";
  if (a.includes("déclaration") || a.includes("declaration")) return "finance";
  if (a.includes("inventaire")) return "inventaire";
  if (a.includes("état") || a.includes("etat")) return "etat_des_lieux";
  if (a.includes("finance")) return "finance";
  return null;
}

function priorityActionId(input: { title: string; target?: LandlordSectionKey | null; cta?: string; desc?: string }) {
  return [input.target || "info", input.cta || "", input.title, input.desc || ""]
    .join("|")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 140);
}

function isSnoozeActive(entry?: { ignored?: boolean; until?: string } | null) {
  if (!entry) return false;
  if (entry.ignored) return true;
  if (!entry.until) return false;
  const until = new Date(entry.until).getTime();
  return Number.isFinite(until) && until > Date.now();
}

export function SectionDashboard({
  monthRange,
  monthlyExpected,
  monthlyPaid,
  lateCount,
  depositTotal,
  healthScore,
  alerts,
  activeLeases,
  leases,
  payments,
  receipts,
  leaseIdsWithContract,
  leaseContractGeneratedAtByLease,
  propertyById,
  tenantById,
  properties,
  propertyLots,
  propertyFinance,
  propertiesCount,
  tenantsCount,
  leasesCount,
  onGo,
  onNavigateDeep,
  onPrepareDeparture,
  onRefresh,
  onOpenAssistant,
  userId,
  planLabel,
  plan,
  showTransitionPanel = true,
  profile,
  profileLoaded = false,
  eventsRefreshKey,
}: {
  monthRange: { startISO: string; endISO: string };
  monthlyExpected: number;
  monthlyPaid: number;
  lateCount: number;
  depositTotal: number;
  healthScore: number;
  alerts: DashboardAlert[];
  activeLeases: Lease[];
  leases: Lease[];
  payments: RentPayment[];
  receipts: RentReceipt[];
  leaseIdsWithContract?: Set<string>;
  leaseContractGeneratedAtByLease?: Map<string, string>;
  propertyById: Map<string, Property>;
  tenantById: Map<string, Tenant>;
  properties: Property[];
  propertyLots?: PropertyLot[];
  propertyFinance: PropertyFinance[];
  propertiesCount: number;
  tenantsCount: number;
  leasesCount: number;
  onGo: (k: LandlordSectionKey) => void;
  onNavigateDeep?: (section: LandlordSectionKey, link?: { leaseId?: string; openPanel?: "irl" | "deposit"; depositAction?: "collect" | "return"; openCreate?: boolean; openContract?: boolean; prefillTenantId?: string; prefillPropertyId?: string; prefillCandidatureEmail?: string; propertyId?: string; lotId?: string; financeTab?: "finance" | "declaration"; openPropertyEventId?: string }) => void;
  onPrepareDeparture?: (leaseId: string) => void;
  onRefresh?: () => Promise<void>;
  onOpenAssistant?: (presetMessage?: string) => void;
  userId?: string;
  planLabel?: string;
  plan?: Plan;
  showTransitionPanel?: boolean;
  profile?: Profile | null;
  profileLoaded?: boolean;
  // Incrémenté par DashboardShell après la création d'un événement depuis sa
  // propre modale (pastille flottante, hors de ce composant) — sans ça,
  // "Dossiers en cours" ne se recharge qu'au montage (sur `userId`) et un
  // événement tout juste créé n'apparaît qu'après un rafraîchissement manuel
  // de la page.
  eventsRefreshKey?: number;
}) {
  const router = useRouter();
  const ratio = monthlyExpected > 0 ? clampPct((monthlyPaid / monthlyExpected) * 100) : 0;

  // Sur un immeuble, plusieurs baux partagent le même bien — sans le nom du
  // lot, impossible de savoir quel logement une alerte ou une carte concerne.
  const lotById = useMemo(() => {
    const m = new Map<string, PropertyLot>();
    for (const lot of Array.isArray(propertyLots) ? propertyLots : []) m.set(lot.id, lot);
    return m;
  }, [propertyLots]);
  const leasePropertyLabel = (lease: Pick<Lease, "property_id" | "lot_id">) => {
    const property = propertyById.get(lease.property_id);
    const lot = (lease as any).lot_id ? lotById.get((lease as any).lot_id) : null;
    const base = (property as any)?.label || (property as any)?.address_line1 || (property as any)?.city || "Bien";
    return lot ? `${base} · ${lot.label}` : base;
  };

  // ── Événements contextuels (anniversaires + baux expirants) ──────────────
  const contextualEvents = useMemo(() => {
    const now = new Date();
    const events: Array<{
      type: "anniversary" | "expiring";
      leaseId: string;
      tenantName: string;
      propertyLabel: string;
      days: number;
      urgency: "high" | "medium" | "low";
    }> = [];

    for (const l of activeLeases) {
      const tenant   = tenantById.get(l.tenant_id);
      const tenantName    = tenant?.full_name    || (l as any).tenant_name    || "Locataire";
      const propertyLabel = leasePropertyLabel(l);

      // Prochain anniversaire du bail (révision IRL) — clampé au dernier jour
      // réel du mois cible : un bail démarré un 29 février ne doit pas rouler
      // au 1er mars les années non bissextiles (même pattern que
      // nextLeaseAnniversary dans pages/api/cron/landlord-alerts.ts).
      if (l.start_date && Number(l.rent_amount || 0) > 0) {
        const start = new Date(l.start_date + "T00:00:00");
        const annMonth = start.getMonth();
        const annDay = start.getDate();
        const anniversaryForYear = (year: number) => {
          const lastDay = new Date(year, annMonth + 1, 0).getDate();
          return new Date(year, annMonth, Math.min(annDay, lastDay));
        };
        let ann = anniversaryForYear(now.getFullYear());
        if (ann.getTime() <= now.getTime()) ann = anniversaryForYear(now.getFullYear() + 1);
        const days = Math.ceil((ann.getTime() - now.getTime()) / 86400000);
        if (days <= 60) {
          events.push({ type: "anniversary", leaseId: l.id, tenantName, propertyLabel, days, urgency: days <= 14 ? "high" : days <= 30 ? "medium" : "low" });
        }
      }

      // Bail approchant son échéance réelle (reconduction tacite déroulée —
      // sinon un bail déjà reconduit plusieurs fois, dont la date de fin
      // d'origine reste dans le passé, n'apparaîtrait jamais ici). Ignoré tant
      // que la reconduction tacite s'applique encore (renewalEnabled) : sinon
      // ce bail continue tout seul sans action du bailleur, même signal trompeur
      // que celui corrigé dans TransitionPanel.tsx (isInTransition).
      const watchInfo = computeLeaseWatchInfo(l, now);
      if (watchInfo.watchDate && !watchInfo.renewalEnabled) {
        const days = Math.ceil((watchInfo.watchDate.getTime() - now.getTime()) / 86400000);
        if (days >= 0 && days <= 90) {
          events.push({ type: "expiring", leaseId: l.id, tenantName, propertyLabel, days, urgency: days <= 30 ? "high" : "medium" });
        }
      }
    }

    return events.sort((a, b) => a.days - b.days).slice(0, 6);
  }, [activeLeases, tenantById, propertyById, lotById]);
  const remainingToCollect = Math.max(0, monthlyExpected - monthlyPaid);
  const currentMonthPayments = useMemo(
    () =>
      (Array.isArray(payments) ? payments : []).filter(
        (p) => String(p.period_start || "") >= monthRange.startISO && String(p.period_start || "") <= monthRange.endISO
      ),
    [payments, monthRange]
  );
  const currentMonthReceipts = useMemo(
    () =>
      (Array.isArray(receipts) ? receipts : []).filter(
        (receipt) =>
          String(receipt.period_start || "") >= monthRange.startISO &&
          String(receipt.period_start || "") <= monthRange.endISO
      ),
    [receipts, monthRange]
  );
  const receiptCoverage = activeLeases.length > 0 ? clampPct((currentMonthReceipts.length / activeLeases.length) * 100) : 0;

  const occupancySnapshot = useMemo(() => {
    const activeProperties = (Array.isArray(properties) ? properties : []).filter(isActivePropertyLike);
    const allLeases = Array.isArray(leases) ? leases : [];
    const allLots = Array.isArray(propertyLots) ? propertyLots : [];
    const now = new Date();
    const windowEnd = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1);
    const windowStart = addDays(windowEnd, -365);

    // Un immeuble avec des lots compte une unité d'occupation par lot, pas une
    // seule pour tout le bâtiment — sinon un immeuble à moitié vide passerait
    // pour "occupé" dès qu'un seul lot a un locataire. Un bien simple garde
    // exactement le même calcul qu'avant (une unité = le bien).
    type OccupancyUnit = { property: any; leases: Lease[] };
    const units: OccupancyUnit[] = [];
    for (const property of activeProperties) {
      const lots = (property as any)?.type === "building"
        ? allLots.filter((lot: any) => lot?.property_id === property.id && String(lot?.status || "active").toLowerCase() !== "archived")
        : [];
      if (lots.length > 0) {
        for (const lot of lots) {
          units.push({ property, leases: allLeases.filter((lease) => (lease as any)?.lot_id === lot.id) });
        }
      } else {
        units.push({ property, leases: allLeases.filter((lease) => lease?.property_id === property?.id) });
      }
    }

    const rows = units.map(({ property, leases: propertyLeases }) => {
      const usableLeases = propertyLeases.filter(isLeaseUsable);
      const firstLeaseStart =
        usableLeases
          .map((lease) => normalizeDate(lease?.start_date))
          .filter((date): date is Date => Boolean(date))
          .sort((a, b) => a.getTime() - b.getTime())[0] || null;
      const analysisStart =
        firstLeaseStart && firstLeaseStart.getTime() > windowStart.getTime() && firstLeaseStart.getTime() < windowEnd.getTime()
          ? firstLeaseStart
          : windowStart;
      const analysisDays = Math.max(1, daysBetween(analysisStart, windowEnd));
      const occupiedDays = occupancyDaysForWindow(propertyLeases, analysisStart, windowEnd);
      const currentLease = propertyLeases.some((lease) => isLeaseCurrent(lease, now));

      return {
        property,
        currentLease,
        analysisDays,
        occupiedDays,
        vacancyDays: Math.max(0, analysisDays - occupiedDays),
        historyIsShort: analysisDays < 90,
      };
    });

    const totalKnownDays = rows.reduce((sum, row) => sum + row.analysisDays, 0);
    const totalOccupiedDays = rows.reduce((sum, row) => sum + row.occupiedDays, 0);
    // Taux 12 mois glissants — vue "performance" moyenne, cf. SectionBiens.tsx (occupancyRate12m).
    const rate = totalKnownDays > 0 ? Math.round((totalOccupiedDays / totalKnownDays) * 100) : 0;
    const vacantCount = rows.filter((row) => !row.currentLease).length;
    const occupiedCount = rows.length - vacantCount;
    // Taux instant T — y a-t-il un bien sans bail actif maintenant.
    const instantRate = rows.length > 0 ? Math.round((occupiedCount / rows.length) * 100) : 0;
    const shortHistoryCount = rows.filter((row) => row.currentLease && row.historyIsShort).length;

    return {
      total: rows.length,
      rate,
      instantRate,
      occupiedCount,
      vacantCount,
      shortHistoryCount,
    };
  }, [leases, properties, propertyLots]);

  const [lokyDraft, setLokyDraft] = useState("");
  const [transactions, setTransactions] = useState<TransactionRow[]>([]);
  const [transactionsLoading, setTransactionsLoading] = useState(false);
  const [transactionsError, setTransactionsError] = useState<string | null>(null);
  const [accountingPropertyId, setAccountingPropertyId] = useState<string>("");
  const [alertSnoozes, setAlertSnoozes] = useState<AlertSnoozeState>({});
  const [openAlertMenuId, setOpenAlertMenuId] = useState<string | null>(null);
  const [showSnoozedModal, setShowSnoozedModal] = useState(false);
  const [scoreHovered, setScoreHovered] = useState(false);
  // Bandeau saisonnier "aide à la déclaration" — la campagne de déclaration en ligne se
  // déroule environ d'avril à mi-juin. Fenêtre volontairement large (pas de date exacte
  // par département) plutôt qu'une date en dur à maintenir chaque année.
  const declarationYear = new Date().getFullYear() - 1;
  const isDeclarationSeason = (() => {
    const now = new Date();
    const m = now.getMonth(); // 0 = janvier
    return (m === 3 || m === 4) || (m === 5 && now.getDate() <= 15); // avril, mai, 1-15 juin
  })();
  const declarationBannerStorageKey = `lokt.declarationBannerDismissed.${declarationYear}`;
  const [declarationBannerDismissed, setDeclarationBannerDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try { return window.localStorage.getItem(declarationBannerStorageKey) === "1"; } catch { return false; }
  });
  const dismissDeclarationBanner = () => {
    setDeclarationBannerDismissed(true);
    try { window.localStorage.setItem(declarationBannerStorageKey, "1"); } catch { /* noop */ }
  };
  const [weatherAlerts, setWeatherAlerts] = useState<import("../../../pages/api/weather/alerts").WeatherAlert[]>([]);
  const [weatherLoaded, setWeatherLoaded] = useState(false);
  // Replié par défaut : les risques météo sont utiles mais pas l'essentiel du cockpit,
  // surtout avec plusieurs biens où la liste peut devenir longue.
  const [weatherExpanded, setWeatherExpanded] = useState(false);
  const [lmnpInventoryCompliance, setLmnpInventoryCompliance] = useState<
    Array<{ unitId: string; label: string; compliance: number; missingCount: number }>
  >([]);
  // Taux moyens marché (crédit immobilier) — table publique mise à jour
  // manuellement chaque trimestre, fallback local si Supabase indisponible.
  const [marketLoanRates, setMarketLoanRates] = useState<Array<{ duree_ans: number; taux_moyen: number }>>(
    DONNEES_IMMO_FALLBACK.taux_credit_immobilier.donnees
  );
  const scoreHoverTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onScoreEnter = () => { if (scoreHoverTimeout.current) clearTimeout(scoreHoverTimeout.current); setScoreHovered(true); };
  const onScoreLeave = () => { scoreHoverTimeout.current = setTimeout(() => setScoreHovered(false), 180); };

  const alertSnoozeStorageKey = useMemo(() => {
    const u = (userId || "").trim();
    return `lokt:dashboard-alert-snoozes:${u || "anon"}`;
  }, [userId]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(alertSnoozeStorageKey);
      setAlertSnoozes(raw ? JSON.parse(raw) : {});
    } catch {
      setAlertSnoozes({});
    }
  }, [alertSnoozeStorageKey]);

  useEffect(() => {
    if (!supabase) return;
    let cancelled = false;
    (async () => {
      try {
        const { data } = await supabase
          .from("donnees_reference")
          .select("data")
          .eq("key", "taux_credit_immobilier")
          .maybeSingle();
        const donnees = (data?.data as any)?.donnees;
        if (!cancelled && Array.isArray(donnees) && donnees.length > 0) setMarketLoanRates(donnees);
      } catch {
        // fallback local déjà en place
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const active = (properties || []).filter(
      (p) => p.city?.trim() && String(p.status || "").toLowerCase() !== "archived"
    );
    if (!active.length) return;
    let cancelled = false;
    fetch("/api/weather/alerts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        properties: active.map((p) => ({ id: p.id, label: p.label, city: p.city, postal_code: p.postal_code })),
      }),
    })
      .then((r) => r.json())
      .then((data) => { if (!cancelled && Array.isArray(data.alerts)) setWeatherAlerts(data.alerts); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setWeatherLoaded(true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [properties?.map((p) => p.id).join(",")]);

  const saveAlertSnoozes = (next: AlertSnoozeState) => {
    setAlertSnoozes(next);
    try {
      window.localStorage.setItem(alertSnoozeStorageKey, JSON.stringify(next));
    } catch {
      // Le masquage reste en mémoire si localStorage est indisponible.
    }
  };

  const unsnoozeAction = (id: string) => {
    const next = { ...alertSnoozes };
    delete next[id];
    saveAlertSnoozes(next);
  };

  useEffect(() => {
    if (!openAlertMenuId) return;

    const closeOnOutsideClick = (event: MouseEvent | TouchEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-alert-snooze-menu]")) return;
      setOpenAlertMenuId(null);
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("touchstart", closeOnOutsideClick);

    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("touchstart", closeOnOutsideClick);
    };
  }, [openAlertMenuId]);

  const snoozePriorityAction = (id: string, mode: "tomorrow" | "forever") => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const next = {
      ...alertSnoozes,
      [id]: mode === "forever" ? { ignored: true } : { until: tomorrow.toISOString() },
    };
    saveAlertSnoozes(next);
    setOpenAlertMenuId(null);
  };

  // -----------------------------
  // Onboarding: persistence + auto-hide
  // -----------------------------
  const storageKey = useMemo(() => {
    const u = (userId || "").trim();
    return `imp:onboarding_done_at:${u || "anon"}`;
  }, [userId]);

  const [doneAtISO, setDoneAtISO] = useState<string | null>(null);
  const [manuallyDismissed, setManuallyDismissed] = useState(false);
  const [justCompleted, setJustCompleted] = useState(false);
  const prevPercentRef = useRef<number>(-1);

  const dismissedKey = useMemo(() => `imp:onboarding_dismissed:${(userId || "").trim() || "anon"}`, [userId]);

  useEffect(() => {
    try {
      const value = window.localStorage.getItem(storageKey);
      if (value) setDoneAtISO(value);
      if (window.localStorage.getItem(dismissedKey) === "1") setManuallyDismissed(true);
    } catch {
      // localStorage indisponible : l'onboarding reste purement visuel.
    }
  }, [storageKey, dismissedKey]);

  // Sync cross-device : si doneAtISO n'est pas dans localStorage (autre device),
  // on le récupère depuis Supabase app_settings.
  useEffect(() => {
    if (!supabase || !userId || doneAtISO) return;
    const key = `onboarding_done_at:${userId}`;
    (async () => {
      try {
        const { data } = await supabase
          .from("app_settings")
          .select("value_json")
          .eq("key", key)
          .maybeSingle();
        const iso = data?.value_json?.done_at;
        if (iso) {
          setDoneAtISO(iso);
          try { window.localStorage.setItem(storageKey, iso); } catch { /* ignore */ }
        }
      } catch {
        // table absente ou RLS : on ignore silencieusement.
      }
    })();
  }, [userId, doneAtISO, storageKey]);

  const onboarding = useMemo(
    // Liste brute (pas activeLeases, filtrée par date de début) : un bail déjà
    // créé mais qui démarre plus tard ne doit pas faire perpétuellement échouer
    // l'étape "Créer une location" de cette checklist.
    () => computeOnboardingStatus({ properties, tenantById, activeLeases: leases, propertyFinance, profile, profileLoaded }),
    [leases, properties, propertyFinance, tenantById, profile, profileLoaded]
  );

  const shouldHideOnboarding = useMemo(() => {
    // Laisse le temps d'afficher l'état "Mise en route terminée" quelques
    // secondes avant de repasser à la logique de masquage habituelle.
    if (justCompleted) return false;
    if (manuallyDismissed) return true;
    const activeProps = (properties || []).filter(
      (p) => String(p.status || "").toLowerCase() !== "archived"
    );
    // Une fois la mise en route complétée une première fois, ce gros widget
    // disparaît définitivement tant que l'utilisateur a au moins un bien actif
    // — c'est volontaire : c'est un guide de première prise en main, pas un
    // rappel permanent. Si l'utilisateur régresse plus tard (ex. plus aucun
    // bien lié à une location), la relance se fait via la carte d'alerte
    // "Terminer la mise en route" dans priorityActions (plus bas, basée
    // uniquement sur onboarding.percent), pas en rouvrant ce widget.
    if (doneAtISO && activeProps.length > 0) return true;
    if (onboarding.percent < 100) return false;
    return true;
  }, [doneAtISO, manuallyDismissed, onboarding.percent, properties, justCompleted]);

  const linkSuggestions = useMemo(() => {
    const activeLeasedTenantIds = new Set(
      (leases || [])
        .filter(l => String(l.status || "").toLowerCase() === "active")
        .flatMap(l => [l.tenant_id, (l as any).co_tenant_id].filter(Boolean))
    );
    const freeTenants = Array.from(tenantById.values()).filter(
      t => !(t as any).archived_at && !activeLeasedTenantIds.has(t.id)
    );
    return freeTenants.slice(0, 3).map(tenant => ({ tenant }));
  }, [leases, tenantById]);

  useEffect(() => {
    const previous = prevPercentRef.current;
    const current = onboarding.percent;
    prevPercentRef.current = current;

    // Si doneAtISO est déjà connu (restauré depuis localStorage/app_settings),
    // la mise en route a déjà été complétée par le passé : rien à enregistrer
    // de plus.
    if (doneAtISO) return;

    // On enregistre dès qu'on observe 100%, même si la transition depuis un
    // état incomplet n'a pas eu lieu sur CE composant (ex. la dernière étape
    // a été complétée depuis un autre onglet — Finance, Locataires… — puis
    // l'utilisateur navigue ensuite vers le tableau de bord : au premier
    // montage, percent vaut déjà 100 et `previous` reste à sa valeur initiale
    // -1, donc l'ancienne condition `previous >= 0 && previous < 100` ne se
    // déclenchait jamais). Sans cet enregistrement, doneAtISO ne serait jamais
    // posé, et une régression ultérieure (ex. départ locataire) rouvrirait le
    // gros widget faute de mémoire d'une complétion pourtant bien réelle.
    if (current === 100) {
      const nowISO = new Date().toISOString();
      setDoneAtISO(nowISO);

      // L'animation "Mise en route terminée" ne s'affiche que si on a
      // réellement vu la transition en direct sur ce composant — sinon
      // l'utilisateur verrait une célébration pour un travail déjà fait plus
      // tôt, sur un autre onglet.
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (previous >= 0 && previous < 100) {
        setJustCompleted(true);
        timer = setTimeout(() => setJustCompleted(false), 4000);
      }

      try {
        window.localStorage.setItem(storageKey, nowISO);
      } catch {
        // ignore
      }

      (async () => {
        try {
          if (!supabase || !userId) return;
          const key = `onboarding_done_at:${userId}`;
          await supabase.from("app_settings").upsert({ key, value_json: { done_at: nowISO } }, { onConflict: "key" });
        } catch {
          // On ne bloque pas le dashboard si cette table/policy n'est pas disponible.
        }
      })();

      return () => { if (timer) clearTimeout(timer); };
    }
  }, [onboarding.percent, storageKey, userId, doneAtISO]);

  useEffect(() => {
    if (!supabase || !userId) return;
    let mounted = true;

    const start = addMonths(new Date(new Date().getFullYear(), new Date().getMonth(), 1), -5);

    (async () => {
      setTransactionsLoading(true);
      setTransactionsError(null);
      try {
        const { data, error } = await supabase
          .from("transactions")
          .select("id, occurred_at, direction, amount, property_id, status, category, is_recurring, recurrence_parent_id, recurrence_frequency, recurrence_since, recurrence_end_date")
          .eq("user_id", userId)
          .gte("occurred_at", toISODate(start))
          .order("occurred_at", { ascending: true });

        if (error) throw error;
        if (mounted) setTransactions(((data || []) as TransactionRow[]) || []);
      } catch (e: any) {
        if (mounted) setTransactionsError(e?.message || "Impossible de charger les écritures comptables.");
      } finally {
        if (mounted) setTransactionsLoading(false);
      }
    })();

    return () => {
      mounted = false;
    };
  }, [userId]);

  // ── Dossiers événements ouverts (property_events, pas "fermé") ────────
  // Suivi, pas une alerte système (pas de seuil d'âge — l'idée est de voir
  // tout ce qui n'est pas encore classé "fermé", dès le départ, pour que le
  // statut serve vraiment à quelque chose plutôt que d'être écrit une fois
  // et jamais revisité).
  type OpenPropertyEvent = { id: string; property_id: string; lot_id: string | null; kind: string; title: string; status: string; occurred_at: string };
  const EVENT_KIND_LABEL: Record<string, string> = { sinistre: "Sinistre", reparation: "Réparation", entretien: "Entretien", autre: "Événement" };
  const EVENT_STATUS_STEPS: { value: string; label: string }[] = [
    { value: "ouvert", label: "Ouvert" },
    { value: "en_cours", label: "En cours" },
    { value: "ferme", label: "Fermé" },
  ];
  const [openPropertyEvents, setOpenPropertyEvents] = useState<OpenPropertyEvent[]>([]);
  const loadOpenPropertyEvents = async () => {
    if (!supabase || !userId) return;
    const { data, error } = await supabase
      .from("property_events")
      .select("id, property_id, lot_id, kind, title, status, occurred_at")
      .eq("user_id", userId)
      .neq("status", "ferme")
      .order("occurred_at", { ascending: true });
    if (!error) setOpenPropertyEvents((data || []) as OpenPropertyEvent[]);
  };
  useEffect(() => {
    loadOpenPropertyEvents();
  }, [userId, eventsRefreshKey]);

  const setPropertyEventStatus = async (eventId: string, nextStatus: string) => {
    if (!supabase) return;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) return;
      const resp = await fetch(`/api/landlord/property-events?id=${encodeURIComponent(eventId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (resp.ok) await loadOpenPropertyEvents();
    } catch {
      // best-effort — la carte reste affichée si la mise à jour échoue, l'utilisateur peut réessayer
    }
  };

  // ── Emails locataire/co-locataire qui ne délivrent plus ────────────────
  // Resend sait déjà qu'une adresse a définitivement bounce ou s'est
  // plainte (dashboard "Suppressed"), mais rien ne le remontait jusqu'ici au
  // bailleur — une quittance peut échouer indéfiniment sans que personne ne
  // s'en rende compte. Voir pages/api/webhooks/resend.ts (alimente) et
  // pages/api/landlord/email-health.ts (ce check).
  const [bouncedEmails, setBouncedEmails] = useState<Map<string, { eventType: string; occurredAt: string }>>(new Map());
  useEffect(() => {
    if (!supabase) return;
    const emails = Array.from(
      new Set(
        activeLeases.flatMap((lease) => {
          const tenant = tenantById.get(lease.tenant_id);
          const coTenant = (lease as any).co_tenant_id ? tenantById.get((lease as any).co_tenant_id) : null;
          return [tenant?.email, coTenant?.email].filter(Boolean) as string[];
        })
      )
    );
    if (!emails.length) { setBouncedEmails(new Map()); return; }
    let cancelled = false;
    (async () => {
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;
        if (!token) return;
        const resp = await fetch("/api/landlord/email-health", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ emails }),
        });
        if (!resp.ok || cancelled) return;
        const json = await resp.json();
        setBouncedEmails(new Map(Object.entries(json.issues || {})));
      } catch {
        // best-effort — une alerte en moins ne doit jamais bloquer le reste du dashboard
      }
    })();
    return () => { cancelled = true; };
  }, [activeLeases, tenantById]);

  // ── Conformité inventaire LMNP ────────────────────────────────────────
  // Unité = un lot pour un immeuble qui en a un de meublé, sinon le bien
  // lui-même — chaque lot d'un immeuble a sa propre conformité, un lot loué nu
  // dans un immeuble par ailleurs meublé ne doit pas fausser la moyenne du bien.
  const lmnpUnits = useMemo(() => {
    const units: Array<{ unitId: string; propertyId: string; lotId: string | null; label: string }> = [];
    for (const property of properties || []) {
      if (String(property.status || "").toLowerCase() === "archived") continue;
      if ((property as any).type === "building") {
        const lots = (propertyLots || []).filter(
          (lot: any) => lot.property_id === property.id && String(lot.status || "active").toLowerCase() !== "archived"
        );
        for (const lot of lots) {
          if (lotRequiresLmnpInventory(lot.id, leases)) {
            units.push({ unitId: lot.id, propertyId: property.id, lotId: lot.id, label: `${property.label || "Immeuble"} — ${lot.label}` });
          }
        }
      } else if (propertyRequiresLmnpInventory(property.id, leases, properties)) {
        units.push({ unitId: property.id, propertyId: property.id, lotId: null, label: (property as any).label || (property as any).address_line1 || "Bien" });
      }
    }
    return units;
  }, [properties, propertyLots, leases]);

  useEffect(() => {
    if (!supabase || !userId) return;
    if (!lmnpUnits.length) { setLmnpInventoryCompliance([]); return; }
    const propertyIds = Array.from(new Set(lmnpUnits.map((u) => u.propertyId)));

    let mounted = true;
    (async () => {
      try {
        const { data } = await supabase
          .from("property_inventory_items")
          .select("property_id, lot_id, is_required_lmnp, actual_quantity, required_quantity, condition")
          .eq("user_id", userId)
          .eq("is_required_lmnp", true)
          .in("property_id", propertyIds);

        if (!mounted) return;
        const byUnit = new Map<string, { ok: number; total: number }>();
        for (const item of data || []) {
          const unitId = item.lot_id || item.property_id;
          const entry = byUnit.get(unitId) || { ok: 0, total: 0 };
          entry.total++;
          if (isLmnpItemCompliant(item)) entry.ok++;
          byUnit.set(unitId, entry);
        }
        setLmnpInventoryCompliance(
          lmnpUnits.map((unit) => {
            const { ok, total } = byUnit.get(unit.unitId) || { ok: 0, total: 0 };
            return {
              unitId: unit.unitId,
              label: unit.label,
              compliance: total > 0 ? Math.round((ok / total) * 100) : 0,
              missingCount: total - ok,
            };
          })
        );
      } catch {
        // On ignore silencieusement — la table peut ne pas exister en dev
      }
    })();
    return () => { mounted = false; };
  }, [userId, propertyFinance, lmnpUnits]);

  const accountingMonths = useMemo(() => {
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), 1);
    const defaultMonths = Array.from({ length: 6 }, (_, index) => monthKey(addMonths(base, index - 5)));
    const activeMonthKeys = new Set<string>();
    const scopedTransactions = transactions.filter((tx) => !accountingPropertyId || (tx.property_id || "") === accountingPropertyId);

    if (scopedTransactions.length > 0) {
      for (const tx of scopedTransactions) {
        const d = normalizeDate(tx.occurred_at);
        if (!d) continue;
        const amount = Number(tx.amount || 0);
        if (amount > 0) activeMonthKeys.add(monthKey(d));
      }
    } else {
      for (const payment of payments) {
        if (accountingPropertyId) {
          const lease = activeLeases.find((l) => l.id === payment.lease_id);
          if ((lease?.property_id || "") !== accountingPropertyId) continue;
        }
        const d = normalizeDate(payment.period_start);
        if (!d || !payment.paid_at || Number(payment.total_amount || 0) <= 0) continue;
        activeMonthKeys.add(monthKey(d));
      }
    }

    const activeMonths = Array.from(activeMonthKeys).sort();
    if (activeMonths.length === 1) {
      const first = normalizeDate(`${activeMonths[0]}-01`);
      if (first) return Array.from({ length: 6 }, (_, index) => monthKey(addMonths(first, index)));
    }

    return defaultMonths;
  }, [accountingPropertyId, activeLeases, payments, transactions]);

  const accountingSeries = useMemo(() => {
    const byMonth = new Map(accountingMonths.map((key) => [key, { key, income: 0, expense: 0 }]));
    let scopedReceivedIncomeCount = 0;

    for (const tx of transactions) {
      if (accountingPropertyId && (tx.property_id || "") !== accountingPropertyId) continue;
      const d = normalizeDate(tx.occurred_at);
      if (!d) continue;
      const key = monthKey(d);
      const row = byMonth.get(key);
      if (!row) continue;
      if (!isRecurringFlowTransaction(tx) && isReceivedIncomeTransaction(tx)) {
        row.income += Number(tx.amount || 0);
        scopedReceivedIncomeCount += 1;
      } else if (!isRecurringFlowTransaction(tx) && tx.direction === "out") {
        row.expense += Number(tx.amount || 0);
      }
    }

    if (scopedReceivedIncomeCount === 0) {
      for (const payment of payments) {
        if (accountingPropertyId) {
          const lease = activeLeases.find((l) => l.id === payment.lease_id);
          if ((lease?.property_id || "") !== accountingPropertyId) continue;
        }
        const d = normalizeDate(payment.period_start);
        if (!d || !payment.paid_at) continue;
        const row = byMonth.get(monthKey(d));
        if (row) row.income += Number(payment.total_amount || 0);
      }
    }

    // Charges structurelles par mois, identique à Finance/Performance :
    // les récurrents parents (is_recurring) remplacent property_finance par catégorie (loan),
    // les autres s'ajoutent. Filtre date-aware via recurrence_since/end_date.
    const scopedFinance = (propertyFinance || []).filter((fin) => !accountingPropertyId || fin.property_id === accountingPropertyId);
    const recurringParentsByProperty = new Map<string, TransactionRow[]>();
    for (const tx of transactions) {
      if (!tx.is_recurring || !tx.property_id) continue;
      if (accountingPropertyId && tx.property_id !== accountingPropertyId) continue;
      const list = recurringParentsByProperty.get(tx.property_id) || [];
      list.push(tx);
      recurringParentsByProperty.set(tx.property_id, list);
    }
    const recurringForMonth = (monthStart: Date) => {
      let total = 0;
      for (const fin of scopedFinance) {
        const activeTxs = (recurringParentsByProperty.get(fin.property_id) || []).filter((t) => {
          const since = t.recurrence_since ? normalizeDate(t.recurrence_since) : null;
          const end = t.recurrence_end_date ? normalizeDate(t.recurrence_end_date) : null;
          if (since && monthStart < new Date(since.getFullYear(), since.getMonth(), 1)) return false;
          if (end && monthStart > new Date(end.getFullYear(), end.getMonth(), 1)) return false;
          return true;
        });
        let hasLoanTx = false, hasTaxTx = false, loanTx = 0, taxTx = 0, fixedTx = 0;
        for (const t of activeTxs) {
          const divisor = t.recurrence_frequency === "quarterly" ? 3 : t.recurrence_frequency === "yearly" ? 12 : 1;
          const amt = (Number(t.amount || 0) / divisor) * (t.direction === "out" ? 1 : -1);
          if (t.category === "loan") { loanTx += amt; hasLoanTx = true; }
          else if (t.category === "tax") { taxTx += amt; hasTaxTx = true; }
          else fixedTx += amt;
        }
        const finSince = fin.recurring_since ? normalizeDate(fin.recurring_since) : null;
        const finActive = !finSince || monthStart >= new Date(finSince.getFullYear(), finSince.getMonth(), 1);
        total += hasLoanTx ? loanTx : finActive ? Number(fin.loan_monthly || 0) + Number(fin.loan_insurance_monthly || 0) : 0;
        total += hasTaxTx ? taxTx : finActive ? Number(fin.property_tax_yearly || 0) / 12 + Number(fin.cfe_yearly || 0) / 12 : 0;
        total += fixedTx + (finActive ? Number(fin.fixed_charges_monthly || 0) + Number(fin.pno_insurance_monthly || 0) +
          Number(fin.copro_charges_monthly || 0) +
          Number(fin.bank_fees_monthly || 0) + Number(fin.maintenance_monthly || 0) + Number(fin.rental_tax_monthly || 0) : 0);
      }
      return total;
    };

    for (const row of byMonth.values()) {
      const monthStart = new Date(row.key + "-01T00:00:00");
      row.expense += recurringForMonth(monthStart);
    }

    return Array.from(byMonth.values());
  }, [accountingMonths, accountingPropertyId, activeLeases, payments, propertyFinance, transactions]);

  const accountingTotals = useMemo(() => {
    const income = accountingSeries.reduce((sum, row) => sum + row.income, 0);
    const expense = accountingSeries.reduce((sum, row) => sum + row.expense, 0);
    return { income, expense, net: income - expense };
  }, [accountingSeries]);

  const maxChartValue = Math.max(1, ...accountingSeries.flatMap((row) => [row.income, row.expense]));

  const leaseCards = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const in90Days = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 90);
    const currentMonth = monthRange.startISO.slice(0, 7);

    return activeLeases.map((lease) => {
      const tenant = tenantById.get(lease.tenant_id);
      const coTenantId = (lease as any).co_tenant_id;
      const coTenant = coTenantId ? tenantById.get(coTenantId) : null;
      const payment = currentMonthPayments.find((p) => p.lease_id === lease.id);
      const receipt = currentMonthReceipts.find((r) => r.lease_id === lease.id);
      const rentPeriod = getLeaseRentPeriod(lease, currentMonth);
      const total = Number(rentPeriod?.total || 0);
      const endDate = normalizeDate(lease.end_date);
      // Échéance réelle à surveiller (déroule la reconduction tacite) plutôt
      // que la date de fin brute, figée sur le contrat d'origine et jamais
      // avancée par les renouvellements silencieux — sinon un bail reconduit
      // depuis longtemps reste signalé "à surveiller" indéfiniment. Ignoré si
      // la reconduction tacite s'applique encore (renewalEnabled) : le bail se
      // poursuit tout seul sans action du bailleur, ce n'est pas une échéance.
      const watchInfo = computeLeaseWatchInfo(lease, now);
      const leaseEndingSoon = !!watchInfo.watchDate && !watchInfo.renewalEnabled && watchInfo.watchDate <= in90Days;
      const paymentState = paymentStatusForLease(lease, currentMonth, payment);
      const dueDate = getLeasePaymentDueDate(lease, currentMonth);
      const paymentStatus =
        paymentState.label !== "À suivre"
          ? paymentState.label
          : dueDate && dueDate > today
          ? "À venir"
          : dueDate && dueDate < today
          ? "En retard"
          : "À confirmer";

      return {
        lease,
        propertyLabel: leasePropertyLabel(lease),
        tenantName: tenant?.full_name || "Locataire",
        coTenantName: coTenant?.full_name || (coTenantId ? (lease as any).co_tenant_name || null : null),
        total,
        paymentStatus,
        missingAmount: paymentState.missing,
        incompletePayment: paymentState.incomplete,
        dueDate,
        hasReceipt: !!receipt,
        // Bail délégué à une agence (bail_edl) : aucune quittance lokt n'est
        // jamais générée par conception, l'absence de quittance n'est donc
        // pas une anomalie à signaler pour ce bail.
        receiptsDisabled: !!(lease as any).receipts_disabled,
        receiptSent: !!receipt?.sent_at,
        leaseEndingSoon,
        watchDate: watchInfo.watchDate,
        endDate,
      };
    });
  }, [activeLeases, currentMonthPayments, currentMonthReceipts, monthRange.startISO, propertyById, lotById, tenantById]);

  const rentsToCollect = useMemo(
    () =>
      leaseCards
        .filter((card) => card.paymentStatus !== "Encaissé" && card.paymentStatus !== "À venir")
        .sort((a, b) => {
          if (a.paymentStatus === "En retard" && b.paymentStatus !== "En retard") return -1;
          if (a.paymentStatus !== "En retard" && b.paymentStatus === "En retard") return 1;
          return a.propertyLabel.localeCompare(b.propertyLabel);
        }),
    [leaseCards]
  );

  const upcomingRents = useMemo(() => leaseCards.filter((card) => card.paymentStatus === "À venir"), [leaseCards]);
  const upcomingTotal = useMemo(() => upcomingRents.reduce((sum, card) => sum + card.total, 0), [upcomingRents]);
  const hasOnlyUpcomingRents = upcomingRents.length > 0 && rentsToCollect.length === 0;
  const nextDueDate = useMemo(() => {
    const timestamps = upcomingRents.map((card) => card.dueDate?.getTime()).filter((value): value is number => Number.isFinite(value));
    return timestamps.length > 0 ? new Date(Math.min(...timestamps)) : null;
  }, [upcomingRents]);

  const incompletePayments = useMemo(
    () => leaseCards.filter((card) => card.paymentStatus === "Paiement incomplet"),
    [leaseCards]
  );

  // ── Radar de renégociation de crédit ──────────────────────────────────
  // Estimation indicative : capital restant dû et nouvelle mensualité
  // recalculés par la formule d'annuité standard à partir de la mensualité,
  // du taux et de la durée restante déclarés en Finance — pas un chiffre
  // certifié (frais de rachat, assurance et éligibilité du bailleur ne sont
  // pas pris en compte).
  const loanRenegotiationOpportunities = useMemo(() => {
    if (!marketLoanRates.length) return [];
    const activePropertyIds = new Set(
      (properties || []).filter((p) => String(p.status || "").toLowerCase() !== "archived").map((p) => p.id)
    );
    const RATE_GAP_THRESHOLD = 0.6; // points, écart jugé pertinent pour envisager une renégociation
    const MIN_REMAINING_MONTHS = 24; // en dessous, les frais de rachat rognent le gain
    const MIN_MONTHLY_SAVING = 20; // € — sous ce seuil, pas assez significatif pour alerter

    const opportunities: Array<{ propertyId: string; label: string; currentRate: number; marketRate: number; termYears: number; monthlySaving: number }> = [];

    const now = new Date();

    for (const fin of propertyFinance || []) {
      if (!activePropertyIds.has(fin.property_id)) continue;
      const rate = Number(fin.loan_rate_percent || 0);
      const monthly = Number(fin.loan_monthly || 0);
      // loan_remaining_months n'est presque jamais renseigné en pratique — on dérive la
      // durée restante depuis loan_end_year, précisément si loan_end_month est connu,
      // sinon avec l'hypothèse d'une fin au milieu de l'année déclarée.
      const remainingMonths = fin.loan_remaining_months
        ? Number(fin.loan_remaining_months)
        : fin.loan_end_year
        ? fin.loan_end_month != null
          ? (Number(fin.loan_end_year) * 12 + (Number(fin.loan_end_month) - 1)) - (now.getFullYear() * 12 + now.getMonth())
          : (Number(fin.loan_end_year) - now.getFullYear()) * 12 + 6 - now.getMonth()
        : 0;
      if (!rate || !monthly || remainingMonths < MIN_REMAINING_MONTHS) continue;

      const remainingYears = remainingMonths / 12;
      const bucket = marketLoanRates.reduce((closest, d) =>
        Math.abs(d.duree_ans - remainingYears) < Math.abs(closest.duree_ans - remainingYears) ? d : closest,
        marketLoanRates[0]
      );
      const marketRate = Number(bucket?.taux_moyen || 0);
      if (!marketRate || rate - marketRate < RATE_GAP_THRESHOLD) continue;

      const i = rate / 100 / 12;
      const iMarket = marketRate / 100 / 12;
      const n = remainingMonths;
      const capital = i > 0 ? (monthly * (1 - Math.pow(1 + i, -n))) / i : monthly * n;
      const newMonthly = iMarket > 0 ? (capital * iMarket) / (1 - Math.pow(1 + iMarket, -n)) : capital / n;
      const monthlySaving = monthly - newMonthly;
      if (monthlySaving < MIN_MONTHLY_SAVING) continue;

      const property = propertyById.get(fin.property_id);
      const label = (property as any)?.label || (property as any)?.address_line1 || "Bien";
      opportunities.push({ propertyId: fin.property_id, label, currentRate: rate, marketRate, termYears: bucket.duree_ans, monthlySaving });
    }

    return opportunities.sort((a, b) => b.monthlySaving - a.monthlySaving);
  }, [propertyFinance, properties, propertyById, marketLoanRates]);

  const { priorityActions, snoozedActions } = useMemo(() => {
    const actions: Array<{
      id?: string;
      tone: "red" | "amber" | "emerald" | "indigo";
      title: string;
      desc: string;
      details?: string[];
      target?: LandlordSectionKey;
      onClick?: () => void;
      cta?: string;
      snoozable?: boolean;
      // Clé de regroupement visuel : deux alertes qui portent sur le même bail
      // sont affichées comme une seule carte avec des sous-lignes plutôt que
      // comme deux tuiles indépendantes sans lien apparent entre elles. Posée
      // uniquement quand l'alerte concerne sans ambiguïté un seul bail (jamais
      // sur un total agrégé portant sur plusieurs baux à la fois).
      leaseId?: string;
    }> = [];
    const onboardingIncomplete = onboarding.percent < 100;
    // La bannière de mise en route (plus haut dans ce même écran) couvre déjà
    // exactement cette information avec plus de détail (étapes, progression) :
    // la dupliquer ici comme une alerte de plus n'apporte rien et produisait
    // deux cartes identiques à la suite l'une de l'autre.

    // Bail actif unique sur un bien donné — permet de rattacher une alerte
    // portant sur un bien (ex. inventaire LMNP) au bail correspondant pour le
    // regroupement visuel, seulement quand ce lien est sans ambiguïté.
    const singleLeaseIdForProperty = (propertyId: string): string | undefined => {
      const matches = activeLeases.filter((lease) => lease.property_id === propertyId);
      return matches.length === 1 ? matches[0].id : undefined;
    };

    const leasesMissingContract = activeLeases.filter((lease) => {
      if (leaseIdsWithContract?.has(lease.id)) return false;
      const property = propertyById.get(lease.property_id);
      const delegated = Array.isArray((property as any)?.delegated_services) ? (property as any).delegated_services : [];
      return !delegated.includes("bail_edl");
    });

    for (const lease of leasesMissingContract) {
      const tenant = tenantById.get(lease.tenant_id);
      const propertyLabel = leasePropertyLabel(lease);
      const tenantName = tenant?.full_name || (lease as any).tenant_name || "Locataire";
      actions.push({
        id: `missing-contract-${lease.id}`,
        tone: "amber",
        title: "Contrat de bail non généré",
        desc: `${propertyLabel} · ${tenantName} : cette location est active mais aucun contrat de bail n'a encore été généré ou archivé dans lokt.`,
        onClick: () => onNavigateDeep?.("baux", { leaseId: lease.id, openContract: true }),
        cta: "Générer le contrat",
        leaseId: lease.id,
      });
    }

    const depositsUncollected = activeLeases.filter(
      (lease) => Number((lease as any).deposit_amount || 0) > 0 && !(lease as any).deposit_paid_at
    );
    for (const lease of depositsUncollected) {
      const tenant = tenantById.get(lease.tenant_id);
      const propertyLabel = leasePropertyLabel(lease);
      const tenantName = tenant?.full_name || (lease as any).tenant_name || "Locataire";
      actions.push({
        id: `deposit-not-collected-${lease.id}`,
        tone: "amber",
        title: "Caution non encaissée",
        desc: `${propertyLabel} · ${tenantName} : le dépôt de garantie (${formatEuro(Number((lease as any).deposit_amount || 0))}) n'a pas encore été confirmé comme encaissé.`,
        onClick: () => onNavigateDeep?.("baux", { leaseId: lease.id, openPanel: "deposit", depositAction: "collect" }),
        cta: "Confirmer la caution",
        leaseId: lease.id,
      });
    }

    const coTenantsMissingEmail = activeLeases.filter((lease) => {
      const coTenantId = (lease as any).co_tenant_id;
      return !!coTenantId && !tenantById.get(coTenantId)?.email;
    });
    for (const lease of coTenantsMissingEmail) {
      const tenant = tenantById.get(lease.tenant_id);
      const coTenant = tenantById.get((lease as any).co_tenant_id);
      const propertyLabel = leasePropertyLabel(lease);
      const tenantName = tenant?.full_name || (lease as any).tenant_name || "Locataire";
      const coTenantName = coTenant?.full_name || (lease as any).co_tenant_name || "Le co-locataire";
      actions.push({
        id: `co-tenant-email-missing-${lease.id}`,
        tone: "amber",
        title: "Email co-locataire manquant",
        desc: `${propertyLabel} · ${tenantName} : ${coTenantName} n'a pas d'email — il ne reçoit ni quittances ni invitation à signer le bail.`,
        onClick: () => onNavigateDeep?.("baux", { leaseId: lease.id }),
        cta: "Ouvrir la location",
        leaseId: lease.id,
      });
    }

    const EMAIL_ISSUE_LABEL: Record<string, string> = {
      bounced: "n'existe plus ou refuse les emails (bounce définitif)",
      complained: "a signalé vos emails comme spam",
      failed: "n'a pas pu recevoir le dernier email envoyé",
    };
    for (const lease of activeLeases) {
      const tenant = tenantById.get(lease.tenant_id);
      const coTenant = (lease as any).co_tenant_id ? tenantById.get((lease as any).co_tenant_id) : null;
      const propertyLabel = leasePropertyLabel(lease);
      for (const [person, email] of [
        [tenant?.full_name || (lease as any).tenant_name || "Le locataire", tenant?.email],
        [coTenant?.full_name || (lease as any).co_tenant_name || "Le co-locataire", coTenant?.email],
      ] as const) {
        if (!email) continue;
        const issue = bouncedEmails.get(email.toLowerCase());
        if (!issue) continue;
        actions.push({
          id: `email-bounced-${lease.id}-${email}`,
          tone: "red",
          title: "Email qui ne délivre plus",
          desc: `${propertyLabel} · ${email} (${person}) ${EMAIL_ISSUE_LABEL[issue.eventType] || "a un problème de délivrabilité"} — quittances et relances ne lui parviennent plus depuis.`,
          onClick: () => onNavigateDeep?.("baux", { leaseId: lease.id }),
          cta: "Corriger l'adresse",
          leaseId: lease.id,
        });
      }
    }

    // Obligation légale (art. 7g loi du 6 juillet 1989) pour une résidence
    // principale, nue ou meublée, y compris bail mobilité. Une date (pas un
    // simple booléen) : l'attestation doit être renouvelée chaque année.
    const leasesMissingInsurance = activeLeases.filter((lease) => {
      const kind = String((lease as any).lease_kind || "furnished_primary");
      if (!["furnished_primary", "furnished_student", "mobility", "empty_primary"].includes(kind)) return false;
      // Bail & état des lieux délégués : c'est l'agence qui réclame l'attestation
      // (document de conformité, comme le dépôt de garantie et l'EDL), pas le
      // bailleur depuis lokt.
      const property = propertyById.get(lease.property_id);
      const delegated = Array.isArray((property as any)?.delegated_services) ? (property as any).delegated_services : [];
      if (delegated.includes("bail_edl")) return false;
      const receivedAt = (lease as any).insurance_certificate_received_at as string | null | undefined;
      if (!receivedAt) return true;
      const [y, m, d] = receivedAt.slice(0, 10).split("-").map(Number);
      if (!y || !m || !d) return true;
      return daysBetween(new Date(y, m - 1, d), new Date()) > 365;
    });
    for (const lease of leasesMissingInsurance) {
      const tenant = tenantById.get(lease.tenant_id);
      const propertyLabel = leasePropertyLabel(lease);
      const tenantName = tenant?.full_name || (lease as any).tenant_name || "Locataire";
      const expired = !!(lease as any).insurance_certificate_received_at;
      actions.push({
        id: `insurance-certificate-${lease.id}`,
        tone: "amber",
        title: expired ? "Attestation d'assurance à renouveler" : "Attestation d'assurance manquante",
        desc: `${propertyLabel} · ${tenantName} : ${expired ? "l'attestation d'assurance habitation date de plus d'un an" : "aucune attestation d'assurance habitation enregistrée"}.`,
        onClick: () => onNavigateDeep?.("baux", { leaseId: lease.id }),
        cta: "Ouvrir la location",
        leaseId: lease.id,
      });
    }

    // DPE obligatoire, annexé au bail — pas de date de référence en base
    // (contrairement à l'assurance) donc on ne détecte que l'absence, pas la
    // péremption à 10 ans. energy_class du lot prime sur celle du bien.
    const leasesMissingDpe = activeLeases.filter((lease) => {
      const property = propertyById.get(lease.property_id);
      // Bail & diagnostics délégués : c'est l'agence qui prépare le DDT, pas le bailleur depuis lokt.
      const delegated = Array.isArray((property as any)?.delegated_services) ? (property as any).delegated_services : [];
      if (delegated.includes("bail_edl")) return false;
      const lot = (lease as any).lot_id ? lotById.get((lease as any).lot_id) : null;
      const effectiveEnergyClass = (lot as any)?.energy_class || (property as any)?.energy_class || null;
      return !effectiveEnergyClass;
    });
    for (const lease of leasesMissingDpe) {
      const propertyLabel = leasePropertyLabel(lease);
      actions.push({
        id: `dpe-missing-${lease.id}`,
        tone: "amber",
        title: "DPE manquant",
        desc: `${propertyLabel} : aucune classe énergétique (DPE) renseignée pour ce logement — obligatoire en annexe du bail.`,
        onClick: () => onNavigateDeep?.("biens", { propertyId: lease.property_id }),
        cta: "Renseigner le DPE",
        leaseId: lease.id,
      });
    }

    // Après une promotion de colocataire, le bail signé garde les anciennes
    // parties tant qu'il n'est pas régénéré — se résout tout seul dès que le
    // document est régénéré (generated_at devient postérieur à la promotion),
    // pas besoin de recalculer/effacer un drapeau à la main.
    const leasesNeedingAvenant = activeLeases.filter((lease) => {
      const promotedAt = (lease as any).co_tenant_promoted_at;
      if (!promotedAt) return false;
      const generatedAt = leaseContractGeneratedAtByLease?.get(lease.id);
      return !generatedAt || generatedAt < promotedAt;
    });
    for (const lease of leasesNeedingAvenant) {
      const tenant = tenantById.get(lease.tenant_id);
      const propertyLabel = leasePropertyLabel(lease);
      const tenantName = tenant?.full_name || (lease as any).tenant_name || "Locataire";
      actions.push({
        id: `avenant-pending-${lease.id}`,
        tone: "amber",
        title: "Avenant à faire signer",
        desc: `${propertyLabel} · ${tenantName} : le bail signé mentionne encore l'ancien locataire suite à une promotion de colocataire — régénère-le et fais-le signer.`,
        onClick: () => onNavigateDeep?.("baux", { leaseId: lease.id, openContract: true }),
        cta: "Ouvrir le bail",
        leaseId: lease.id,
      });
    }

    if (lateCount > 0) {
      const lateCards = leaseCards.filter((card) => card.paymentStatus === "En retard");
      const lateDetails = lateCards
        .slice(0, 3)
        .map((card) => `${card.propertyLabel} · ${card.tenantName} · ${formatEuro(card.total)}`);

      actions.push({
        tone: "red",
        title: `${lateCount} paiement${lateCount > 1 ? "s" : ""} en retard`,
        desc: "Confirmez le paiement s’il est arrivé, sinon relancez le locataire.",
        details: lateDetails,
        target: "quittances",
        cta: "Voir les retards",
        leaseId: lateCards.length === 1 ? lateCards[0].lease.id : undefined,
      });
    }

    if (incompletePayments.length > 0) {
      actions.push({
        tone: "amber",
        title: `${incompletePayments.length} paiement${incompletePayments.length > 1 ? "s" : ""} incomplet${incompletePayments.length > 1 ? "s" : ""}`,
        desc: "La quittance reste bloquée tant que le loyer et les charges ne sont pas réglés en totalité. Vous pouvez relancer le locataire.",
        details: incompletePayments
          .slice(0, 3)
          .map((card) => `${card.propertyLabel} · ${card.tenantName} · reste ${formatEuro(card.missingAmount || 0)}`),
        target: "quittances",
        cta: "Traiter le solde",
        leaseId: incompletePayments.length === 1 ? incompletePayments[0].lease.id : undefined,
      });
    }

    if (monthlyExpected > 0 && remainingToCollect > 0 && lateCount === 0 && rentsToCollect.length > 0) {
      const pendingDetails = rentsToCollect
        .slice(0, 3)
        .map((card) => `${card.propertyLabel} · ${card.tenantName} · ${formatEuro(card.total)} à confirmer`);
      const hasAutomaticReminder = rentsToCollect.some((card) => !!card.lease.auto_reminder_enabled);

      actions.push({
        tone: ratio >= 70 ? "amber" : "red",
        title: `${formatEuro(remainingToCollect)} reste à encaisser`,
        desc: hasAutomaticReminder
          ? `Encaissement à ${ratio}%. Les rappels email activés suivent le calendrier de chaque bail. Vous pouvez aussi confirmer les loyers depuis Quittances.`
          : `Encaissement à ${ratio}%. Aucun rappel email automatique n’est activé pour ces baux : confirmez manuellement les loyers depuis Quittances.`,
        details: pendingDetails.length ? pendingDetails : ["Contrôlez les paiements du mois et marquez les loyers reçus."],
        target: "quittances",
        cta: "Confirmer les loyers",
        leaseId: rentsToCollect.length === 1 ? rentsToCollect[0].lease.id : undefined,
      });
    }

    const missingReceiptCards = leaseCards.filter((card) => card.paymentStatus === "Encaissé" && !card.hasReceipt && !card.receiptsDisabled);
    if (missingReceiptCards.length > 0) {
      const missingReceiptDetails = missingReceiptCards.slice(0, 3).map((card) => `${card.propertyLabel} · ${card.tenantName}`);

      actions.push({
        tone: "amber",
        title: "Quittances du mois à finaliser",
        desc: `${missingReceiptCards.length} quittance${missingReceiptCards.length > 1 ? "s" : ""} à générer après confirmation du paiement.`,
        details: missingReceiptDetails,
        target: "quittances",
        cta: "Gérer les quittances",
        leaseId: missingReceiptCards.length === 1 ? missingReceiptCards[0].lease.id : undefined,
      });
    }

    const endingSoonCards = leaseCards.filter((card) => card.leaseEndingSoon);
    if (endingSoonCards.length > 0) {
      actions.push({
        tone: "amber",
        title: `${endingSoonCards.length} bail${endingSoonCards.length > 1 ? "s" : ""} à surveiller`,
        desc: "Par défaut le bail se reconduit tacitement sans action de votre part. Décidez si vous laissez reconduire, proposez un avenant, ou préparez un congé.",
        details: endingSoonCards
          .slice(0, 3)
          .map((card) => `${card.propertyLabel} · ${card.tenantName} · échéance ${card.watchDate ? fmtDate(toISODate(card.watchDate)) : "—"}`),
        target: "locataires",
        cta: "Voir les baux concernés",
        leaseId: endingSoonCards.length === 1 ? endingSoonCards[0].lease.id : undefined,
      });
    }

    // ── LMNP compliance ──────────────────────────────────────────────────
    const activePropertyIds = new Set(
      (properties || [])
        .filter((p) => String(p.status || "").toLowerCase() !== "archived")
        .map((p) => p.id)
    );
    const lmnpIssues = (propertyFinance || [])
      .filter((fin) => activePropertyIds.has(fin.property_id))
      .filter((fin) => fin.tax_regime === "lmnp_micro" || fin.tax_regime === "lmnp_real")
      .map((fin) => {
        const property = propertyById.get(fin.property_id);
        const label = (property as any)?.label || (property as any)?.address_line1 || "Bien";
        const missing: string[] = [];
        if (!Number(fin.purchase_price || 0)) missing.push("prix d'achat");
        // Un bien migré vers le calculateur d'amortissement (loan_amount renseigné) calcule
        // ses intérêts dynamiquement (voir lib/landlord/loanAmortization.ts) — loan_interest_monthly
        // reste volontairement vide dans ce cas, ce n'est pas une donnée manquante.
        if (
          fin.tax_regime === "lmnp_real" &&
          !Number(fin.loan_interest_monthly || 0) &&
          !Number(fin.loan_amount || 0)
        )
          missing.push("intérêts d'emprunt");
        return missing.length ? { label, missing } : null;
      })
      .filter((x): x is { label: string; missing: string[] } => x !== null);

    if (lmnpIssues.length > 0) {
      actions.push({
        tone: "amber",
        title: `${lmnpIssues.length} bien${lmnpIssues.length > 1 ? "s" : ""} LMNP incomplet${lmnpIssues.length > 1 ? "s" : ""}`,
        desc: "Des données fiscales manquent pour vos biens LMNP. Le rendement calculé et la préparation de votre déclaration ne seront pas fiables.",
        details: lmnpIssues.slice(0, 3).map((b) => `${b.label} · manque ${b.missing.join(", ")}`),
        target: "finance",
        cta: "Compléter Finance",
        snoozable: true,
      });
    }

    // ── Inventaire LMNP non conforme ──────────────────────────────────────
    const lmnpInventoryIssues = lmnpInventoryCompliance
      .filter((d) => d.compliance < 100)
      .map((d) => ({ label: d.label, compliance: d.compliance, missingCount: d.missingCount, unitId: d.unitId }));

    if (lmnpInventoryIssues.length > 0) {
      const allEmpty = lmnpInventoryIssues.every((b) => b.compliance === 0 && b.missingCount === 0);
      const shown = lmnpInventoryIssues.slice(0, 3);
      const remaining = lmnpInventoryIssues.length - shown.length;
      actions.push({
        tone: "amber",
        title: `Inventaire LMNP${lmnpInventoryIssues.length > 1 ? ` (${lmnpInventoryIssues.length} biens)` : ""} non conforme`,
        desc: allEmpty
          ? "Vos biens meublés n'ont pas encore d'inventaire réglementaire. La liste des 18 éléments obligatoires garantit la qualification LMNP en cas de contrôle."
          : "L'inventaire de mobilier obligatoire n'est pas complet sur certains biens meublés. Un bien non conforme peut perdre son statut LMNP.",
        details: [
          ...shown.map((b) =>
            b.compliance === 0 && b.missingCount === 0
              ? `${b.label} · inventaire à créer`
              : `${b.label} · ${b.compliance}% conforme · ${b.missingCount} élément${b.missingCount > 1 ? "s" : ""} manquant${b.missingCount > 1 ? "s" : ""}`
          ),
          ...(remaining > 0 ? [`+ ${remaining} autre${remaining > 1 ? "s" : ""} bien${remaining > 1 ? "s" : ""} non conforme${remaining > 1 ? "s" : ""}`] : []),
        ],
        target: "inventaire",
        cta: "Vérifier l'inventaire",
        snoozable: true,
        leaseId: lmnpInventoryIssues.length === 1 ? singleLeaseIdForProperty(lmnpInventoryIssues[0].unitId) : undefined,
      });
    }

    // ── Radar de renégociation de crédit ────────────────────────────────
    if (loanRenegotiationOpportunities.length > 0) {
      const shown = loanRenegotiationOpportunities.slice(0, 3);
      const remaining = loanRenegotiationOpportunities.length - shown.length;
      actions.push({
        tone: "indigo",
        title: `${loanRenegotiationOpportunities.length} crédit${loanRenegotiationOpportunities.length > 1 ? "s" : ""} potentiellement à renégocier`,
        desc: "Écart estimé avec le taux moyen marché (Observatoire Crédit Logement/CSA, mis à jour trimestriellement). Estimation indicative à partir de vos données Finance — ne tient pas compte des frais de rachat ni de votre éligibilité personnelle.",
        details: [
          ...shown.map((o) => `${o.label} · ${o.currentRate}% vs ${o.marketRate}% marché (${o.termYears} ans) · ~${formatEuro(o.monthlySaving)}/mois estimé`),
          ...(remaining > 0 ? [`+ ${remaining} autre${remaining > 1 ? "s" : ""} bien${remaining > 1 ? "s" : ""}`] : []),
        ],
        target: "finance",
        cta: "Voir mes crédits",
        snoozable: true,
      });
    }

    for (const alert of alerts) {
      // Cas particulier : ne correspond à aucune section interne, direction
      // la page tarifs plutôt que d'être silencieusement ignorée.
      if (alert.title === "Seuil Pro dépassé") {
        actions.push({
          tone: alert.tone === "red" ? "red" : alert.tone === "amber" ? "amber" : "emerald",
          title: alert.title,
          desc: alert.desc,
          onClick: () => router.push("/tarifs"),
          cta: alert.action,
        });
        continue;
      }
      const target = actionTarget(alert.action);
      if (!target) continue;
      // Pendant la mise en route, on masque uniquement les invites "créez votre
      // premier X" — redondantes avec la checklist d'onboarding elle-même.
      // Filtrer par section entière (biens/locataires/baux) masquerait à tort
      // toute autre alerte ciblant ces sections, comme la caution non
      // encaissée ci-dessous, qui doit rester visible dès la sortie de
      // l'onboarding (mandatoryStepsComplete peut être vrai alors que Finance,
      // le seul step restant, laisse onboardingIncomplete à true).
      const isFirstStepPrompt =
        alert.title === "Ajoutez votre premier logement" ||
        alert.title === "Ajoutez un locataire" ||
        alert.title === "Aucun bail actif";
      if (onboardingIncomplete && isFirstStepPrompt) continue;
      if (actions.some((action) => action.target === target && action.title === alert.title)) continue;
      actions.push({
        tone: alert.tone === "red" ? "red" : alert.tone === "amber" ? "amber" : "emerald",
        title: alert.title,
        desc: alert.desc,
        target,
        cta: alert.action,
      });
    }

    const allActions = actions.map((action) => ({ ...action, id: action.id || priorityActionId(action) }));
    const visibleActions = allActions.filter((action) => !isSnoozeActive(alertSnoozes[action.id]));
    const snoozed = allActions.filter((action) => isSnoozeActive(alertSnoozes[action.id]));

    if (visibleActions.length === 0) {
      const hasSnoozed = allActions.length > 0;
      return {
        snoozedActions: snoozed,
        priorityActions: [{
          id: "no-urgent-action",
          tone: "emerald" as const,
          title: hasSnoozed ? "Alertes mises de côté" : "Rien d’urgent aujourd’hui",
          desc: hasSnoozed
            ? "Vous avez masqué des alertes. Cliquez pour les voir et les réactiver si besoin."
            : "Le mois est propre. Surveillez simplement les encaissements et les charges.",
          onClick: hasSnoozed ? () => setShowSnoozedModal(true) : undefined,
          cta: hasSnoozed ? "Voir les alertes masquées" : undefined,
          snoozable: false,
        }],
      };
    }

    return { priorityActions: visibleActions.slice(0, 5), snoozedActions: snoozed };
  }, [
    activeLeases,
    alertSnoozes,
    alerts,
    bouncedEmails,
    currentMonthReceipts.length,
    incompletePayments,
    lateCount,
    leaseCards,
    leaseIdsWithContract,
    leaseContractGeneratedAtByLease,
    loanRenegotiationOpportunities,
    monthlyExpected,
    onNavigateDeep,
    onboarding.doneCount,
    onboarding.next,
    onboarding.percent,
    onboarding.steps.length,
    onboarding.sub,
    lmnpInventoryCompliance,
    properties,
    propertyById,
    lotById,
    propertyFinance,
    rentsToCollect,
    ratio,
    remainingToCollect,
    tenantById,
  ]);

  // Regroupe les alertes qui partagent le même leaseId sous une seule carte
  // (en-tête bien/locataire + sous-lignes) au lieu de tuiles indépendantes
  // sans lien apparent — deux alertes sur le même bail sont deux symptômes
  // du même problème, pas deux problèmes différents.
  const priorityActionGroups = useMemo(() => {
    type Action = (typeof priorityActions)[number];
    const groups: Array<{ key: string; leaseId?: string; label: string; sub: string; actions: Action[] }> = [];
    const singles: Array<{ key: string; action: Action }> = [];
    const byLease = new Map<string, Action[]>();

    for (const action of priorityActions) {
      if (!action.leaseId) continue;
      const list = byLease.get(action.leaseId) || [];
      list.push(action);
      byLease.set(action.leaseId, list);
    }

    const groupedLeaseIds = new Set<string>();
    for (const [leaseId, list] of byLease) {
      if (list.length > 1) groupedLeaseIds.add(leaseId);
    }

    for (const action of priorityActions) {
      const key = action.id || `${action.title}-${priorityActions.indexOf(action)}`;
      if (action.leaseId && groupedLeaseIds.has(action.leaseId)) continue; // rendu via le groupe
      singles.push({ key, action });
    }

    for (const leaseId of groupedLeaseIds) {
      const list = byLease.get(leaseId) || [];
      const card = leaseCards.find((c) => c.lease.id === leaseId);
      groups.push({
        key: `lease-group-${leaseId}`,
        leaseId,
        label: card ? `${card.propertyLabel} · ${card.tenantName}` : "Bail",
        sub: `${list.length} points à traiter sur ce bail`,
        actions: list,
      });
    }

    // Ordre d'affichage : on suit l'ordre d'apparition d'origine, un groupe
    // prenant la place de sa première alerte membre.
    const order: Array<{ type: "single"; key: string; action: Action } | { type: "group"; key: string; group: (typeof groups)[number] }> = [];
    const seenGroupKeys = new Set<string>();
    for (const action of priorityActions) {
      if (action.leaseId && groupedLeaseIds.has(action.leaseId)) {
        const group = groups.find((g) => g.leaseId === action.leaseId)!;
        if (!seenGroupKeys.has(group.key)) {
          seenGroupKeys.add(group.key);
          order.push({ type: "group", key: group.key, group });
        }
        continue;
      }
      const single = singles.find((s) => s.action === action)!;
      order.push({ type: "single", key: single.key, action: single.action });
    }
    return order;
  }, [priorityActions, leaseCards]);

  const healthDetails = useMemo(() => {
    const hasActiveLease = activeLeases.length > 0;
    const rows = [
      {
        label: "Encaissement",
        value: monthlyExpected === 0 ? "À configurer" : hasOnlyUpcomingRents ? "À venir" : `${ratio}%`,
        tone: monthlyExpected === 0 ? "amber" : hasOnlyUpcomingRents ? "emerald" : ratio >= 95 ? "emerald" : ratio >= 70 ? "amber" : "red",
        desc:
          monthlyExpected === 0
            ? "Créez un bail actif pour générer les loyers attendus."
            : hasOnlyUpcomingRents
            ? `${formatEuro(upcomingTotal)} attendu${nextDueDate ? ` le ${fmtDate(toISODate(nextDueDate))}` : " prochainement"}. Aucune confirmation n’est requise aujourd’hui.`
            : remainingToCollect > 0
            ? `${formatEuro(remainingToCollect)} reste à confirmer dans Quittances.`
            : "Tous les loyers attendus sont confirmés.",
        target: monthlyExpected === 0 ? ("baux" as LandlordSectionKey) : !hasOnlyUpcomingRents && remainingToCollect > 0 ? ("quittances" as LandlordSectionKey) : null,
      },
      {
        label: "Retards",
        value: lateCount > 0 ? `${lateCount}` : "0",
        tone: !hasActiveLease ? "amber" : lateCount > 0 ? "red" : "emerald",
        desc: !hasActiveLease
          ? "Aucun bail actif à suivre pour le moment."
          : lateCount > 0
          ? "Traitez les paiements échus non confirmés."
          : "Aucun loyer échu en retard.",
        target: lateCount > 0 ? ("quittances" as LandlordSectionKey) : null,
      },
      {
        label: "Quittances",
        value: activeLeases.length === 0 ? "À créer" : hasOnlyUpcomingRents ? "À venir" : `${receiptCoverage}%`,
        tone: activeLeases.length === 0 ? "amber" : hasOnlyUpcomingRents ? "emerald" : receiptCoverage >= 100 ? "emerald" : receiptCoverage >= 50 ? "amber" : "red",
        desc:
          activeLeases.length === 0
            ? "Créez un bail actif pour démarrer le workflow."
            : hasOnlyUpcomingRents
            ? "La quittance sera à générer après confirmation du paiement."
            : receiptCoverage < 100
            ? "Certaines quittances du mois ne sont pas encore prêtes."
            : "Les quittances du mois sont prêtes.",
        target: activeLeases.length === 0 ? ("baux" as LandlordSectionKey) : !hasOnlyUpcomingRents && receiptCoverage < 100 ? ("quittances" as LandlordSectionKey) : null,
      },
      {
        label: "Occupation",
        value: occupancySnapshot.total > 0 ? `${occupancySnapshot.occupiedCount}/${occupancySnapshot.total}` : "—",
        tone: occupancySnapshot.vacantCount === 0 ? "emerald" : occupancySnapshot.vacantCount === 1 ? "amber" : "red",
        desc: occupancySnapshot.vacantCount
          ? `${occupancySnapshot.vacantCount} logement${occupancySnapshot.vacantCount > 1 ? "s" : ""} sans bail actif · moy. 12 mois ${occupancySnapshot.rate}%.`
          : `Tous les biens connus ont un bail actif · moy. 12 mois ${occupancySnapshot.rate}%.`,
        target: occupancySnapshot.vacantCount || occupancySnapshot.rate < 100 ? ("biens" as LandlordSectionKey) : null,
      },
    ] as const;
    return rows;
  }, [activeLeases.length, hasOnlyUpcomingRents, lateCount, monthlyExpected, nextDueDate, occupancySnapshot, ratio, receiptCoverage, remainingToCollect, upcomingTotal]);

  const toneFromPercent = (percent: number) =>
    (percent >= 100 ? "emerald" : percent >= 66 ? "indigo" : percent >= 33 ? "amber" : "slate");

  const renderSnoozeMenu = (actionId: string, variant: "standalone" | "nested" = "standalone") => (
    <div className="relative" data-alert-snooze-menu>
      <button
        type="button"
        onClick={() => setOpenAlertMenuId(openAlertMenuId === actionId ? null : actionId)}
        className={
          "inline-flex h-7 shrink-0 items-center justify-center rounded-full border border-red-200 bg-red-50 px-2.5 text-[0.68rem] font-semibold text-red-700 opacity-100 shadow-sm transition hover:border-red-300 hover:bg-red-100 md:opacity-0 " +
          (variant === "nested" ? "md:group-hover/row:opacity-100" : "md:group-hover:opacity-100")
        }
        aria-expanded={openAlertMenuId === actionId}
      >
        Masquer
      </button>
      {openAlertMenuId === actionId && (
        <div className="absolute right-0 top-9 z-20 w-[min(18rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-2 shadow-[0_18px_45px_rgba(15,23,42,0.16)] lg:w-72">
          <div className="px-2 pb-2 pt-1">
            <p className="text-sm font-semibold text-slate-950">Masquer cette alerte</p>
            <p className="mt-0.5 text-xs leading-5 text-slate-500">Choisissez si elle doit revenir demain ou disparaître de ce cockpit.</p>
          </div>
          <div className="grid gap-1">
            <button type="button" onClick={() => snoozePriorityAction(actionId, "tomorrow")}
              className="flex items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold text-slate-800 transition hover:bg-[#635bff]/5 hover:text-[#4f46e5]">
              <BellIcon className="h-4 w-4 text-[#635bff]" aria-hidden="true" /> Me le rappeler demain
            </button>
            <button type="button" onClick={() => snoozePriorityAction(actionId, "forever")}
              className="flex items-center gap-3 rounded-xl px-3 py-2 text-left text-sm font-semibold text-slate-800 transition hover:bg-red-50 hover:text-red-700">
              <NoSymbolIcon className="h-4 w-4 text-slate-500" aria-hidden="true" /> Ignorer définitivement
            </button>
          </div>
        </div>
      )}
    </div>
  );

  // Ligne compacte utilisée pour une alerte affichée à l'intérieur d'une
  // carte groupée (même bail que d'autres alertes) — reprend le même
  // comportement (clic, CTA, masquer) qu'une carte autonome, en plus dense.
  const renderNestedActionRow = (action: (typeof priorityActions)[number]) => {
    const toneDot =
      action.tone === "red" ? "bg-red-500" : action.tone === "amber" ? "bg-amber-500" : action.tone === "indigo" ? "bg-[#635bff]" : "bg-emerald-500";
    return (
      <div key={action.id || action.title} className="group/row relative flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <button
          type="button"
          onClick={() => { if (action.onClick) { action.onClick(); } else if (action.target) { onGo(action.target); } }}
          disabled={!action.target && !action.onClick}
          className={"flex min-w-0 flex-1 items-start gap-2.5 text-left " + (action.target || action.onClick ? "cursor-pointer" : "cursor-default")}
        >
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${toneDot}`} />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-slate-900">{action.title}</span>
            <span className="mt-0.5 block text-xs leading-5 text-slate-500">{action.desc}</span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2 pl-4 sm:pl-0">
          {action.cta ? (
            <button
              type="button"
              onClick={() => { if (action.onClick) { action.onClick(); } else if (action.target) { onGo(action.target); } }}
              className="shrink-0 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              {action.cta}
            </button>
          ) : null}
          {action.snoozable !== false && action.id ? renderSnoozeMenu(action.id, "nested") : null}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4 sm:space-y-5">

      {/* ═══════════════════════════════════════════════════
          HERO
      ═══════════════════════════════════════════════════ */}
      <div className="relative">
      <section className="overflow-hidden rounded-3xl border border-slate-200 shadow-sm">

        {/* Gradient header — compact, une seule ligne sur desktop plutôt que 4 blocs empilés */}
        <div className="relative overflow-hidden bg-gradient-to-br from-[#4338ca] via-[#4d9cff] to-[#06b6d4] px-4 py-3 sm:px-7 sm:py-5">
          <div className="pointer-events-none absolute inset-0" style={{ backgroundImage: "radial-gradient(rgba(255,255,255,0.10) 1px, transparent 1px)", backgroundSize: "20px 20px" }} />
          <div className="relative flex flex-wrap items-center justify-between gap-4 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <h2 className="text-lg font-bold text-white sm:text-xl">Bonjour, voici le point du jour</h2>
                <span className="text-xs text-white/50">{fmtDate(monthRange.startISO)} → {fmtDate(monthRange.endISO)}</span>
                {planLabel && (
                  <span className="rounded-full border border-white/15 bg-white/8 px-2 py-0.5 text-[0.6rem] font-semibold text-white/50">
                    Plan {planLabel}
                  </span>
                )}
              </div>

              {/* Revenu mensuel */}
              {monthlyExpected > 0 ? (
                <div className="mt-2 flex flex-wrap items-baseline gap-2">
                  <span className="text-2xl font-extrabold text-white sm:text-3xl">{formatEuro(monthlyExpected)}</span>
                  <span className="text-sm text-white/60">attendus ce mois</span>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${ratio >= 95 ? "bg-emerald-400/25 text-white" : ratio >= 70 ? "bg-amber-400/25 text-white" : "bg-red-400/25 text-white"}`}>
                    {hasOnlyUpcomingRents ? "À venir" : `${ratio}% encaissé`}
                  </span>
                </div>
              ) : (
                <div className="mt-2">
                  <span className="text-sm text-white/50">Aucun loyer configuré ce mois</span>
                </div>
              )}
            </div>

            {/* Score — hover → weather popover */}
            <div
              onMouseEnter={onScoreEnter}
              onMouseLeave={onScoreLeave}
              className="flex shrink-0 cursor-default items-center gap-2 rounded-2xl bg-white/15 px-3 py-1.5 backdrop-blur transition-all duration-150 hover:bg-white/22 sm:gap-3 sm:px-4 sm:py-2.5"
            >
              <div className="hidden text-right sm:block">
                <p className="text-[0.58rem] font-semibold uppercase tracking-widest text-white/55">Score</p>
                <p className="text-[0.62rem] font-semibold text-white/70">
                  {healthScore >= 90 ? "Excellent" : healthScore >= 75 ? "Bon" : healthScore >= 50 ? "À améliorer" : "À traiter"}
                </p>
              </div>
              <p className="text-lg font-extrabold leading-none text-white sm:text-3xl">
                {healthScore}<span className="text-[0.6rem] font-semibold text-white/45 sm:text-xs">/100</span>
              </p>
            </div>
          </div>
        </div>

        {/* ── Loky — entrée principale, juste sous l'en-tête ── */}
        {onOpenAssistant && (
          <div className="border-t border-slate-100 bg-white px-3 py-3 sm:px-5 sm:py-4">
            <div className="rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-50 via-indigo-50 to-cyan-50 p-3 transition hover:border-indigo-200 sm:p-4">
              <button
                type="button"
                onClick={() => onOpenAssistant()}
                className="flex w-full items-center gap-3 text-left"
              >
                <img src="/loky-avatar.png" alt="Loky" className="h-10 w-10 shrink-0 rounded-full object-cover shadow-sm sm:h-14 sm:w-14" />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-bold text-slate-900 sm:text-lg">Loky, ton assistant IA</span>
                  <span className="mt-0.5 block text-sm text-slate-600">Dis-moi ce que tu veux faire, je m'en occupe — bail, paiement, locataire…</span>
                </span>
              </button>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const text = lokyDraft.trim();
                  if (!text) return;
                  onOpenAssistant(text);
                  setLokyDraft("");
                }}
                className="mt-3 flex items-center gap-2 rounded-full border border-indigo-200 bg-white pl-4 pr-1.5 py-1.5 shadow-sm focus-within:border-indigo-400"
              >
                <input
                  type="text"
                  value={lokyDraft}
                  onChange={(e) => setLokyDraft(e.target.value)}
                  placeholder="Écrivez à Loky…"
                  className="min-w-0 flex-1 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!lokyDraft.trim()}
                  aria-label="Envoyer à Loky"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-r from-indigo-600 to-cyan-500 text-white transition disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <PaperAirplaneIcon className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            </div>

            <p className="mt-2.5 px-1 text-xs italic text-slate-400">
              Par exemple : {getDailyLokySuggestions().map((s) => `« ${s} »`).join(" · ")}
            </p>
          </div>
        )}

        {/* ── KPI strip — tuiles individuelles avec coins arrondis ── */}
        <div className="grid grid-cols-2 gap-2 bg-[#f1f5f9] px-3 pb-3 pt-2 sm:grid-cols-4">
          <button type="button" onClick={() => onGo("quittances")}
            className="flex min-h-[108px] flex-col gap-1 rounded-2xl bg-white px-4 py-4 text-left shadow-sm transition hover:shadow-md active:scale-[0.98]">
            <p className="text-[0.62rem] font-semibold uppercase tracking-wide text-slate-400">Encaissement</p>
            <p className={`text-2xl font-extrabold ${hasOnlyUpcomingRents ? "text-emerald-600" : ratio >= 95 ? "text-emerald-600" : ratio >= 70 ? "text-amber-600" : "text-red-600"}`}>
              {hasOnlyUpcomingRents ? "À venir" : `${ratio}%`}
            </p>
            {monthlyExpected > 0 && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div className={`h-full rounded-full transition-all duration-700 ${ratio >= 95 ? "bg-emerald-500" : ratio >= 70 ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${Math.min(100, ratio)}%` }} />
              </div>
            )}
            <p className="text-[0.68rem] text-slate-500">{formatEuro(monthlyPaid)} / {formatEuro(monthlyExpected)}</p>
          </button>

          <button type="button" onClick={() => lateCount > 0 ? onGo("quittances") : undefined}
            className={`flex min-h-[108px] flex-col gap-1 rounded-2xl bg-white px-4 py-4 text-left shadow-sm transition ${lateCount > 0 ? "cursor-pointer hover:shadow-md active:scale-[0.98]" : "cursor-default"}`}>
            <p className="text-[0.62rem] font-semibold uppercase tracking-wide text-slate-400">Retards</p>
            <p className={`text-2xl font-extrabold ${lateCount > 0 ? "text-red-600" : "text-emerald-600"}`}>{lateCount}</p>
            <span className={`inline-flex self-start rounded-full px-2 py-0.5 text-[0.62rem] font-semibold ${lateCount > 0 ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700"}`}>
              {lateCount > 0 ? `${lateCount} en retard` : "Aucun retard"}
            </span>
            <p className="text-[0.68rem] text-slate-500">{lateCount > 0 ? "Action requise →" : "Tout est à jour"}</p>
          </button>

          <button type="button" onClick={() => onGo("biens")}
            className="flex min-h-[108px] flex-col gap-1 rounded-2xl bg-white px-4 py-4 text-left shadow-sm transition hover:shadow-md active:scale-[0.98]">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[0.62rem] font-semibold uppercase tracking-wide text-slate-400">Occupation</p>
              <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[0.6rem] font-semibold text-slate-500">
                12 mois {occupancySnapshot.rate}%
              </span>
            </div>
            <p className={`text-2xl font-extrabold ${occupancySnapshot.vacantCount === 0 ? "text-emerald-600" : occupancySnapshot.vacantCount === 1 ? "text-amber-600" : "text-red-600"}`}>
              {occupancySnapshot.total > 0 ? `${occupancySnapshot.occupiedCount}/${occupancySnapshot.total}` : "—"}
            </p>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div className={`h-full rounded-full ${occupancySnapshot.vacantCount === 0 ? "bg-emerald-500" : occupancySnapshot.vacantCount === 1 ? "bg-amber-500" : "bg-red-500"}`} style={{ width: `${occupancySnapshot.instantRate}%` }} />
            </div>
            <p className="text-[0.68rem] text-slate-500">
              {occupancySnapshot.vacantCount > 0
                ? `${occupancySnapshot.vacantCount} logement${occupancySnapshot.vacantCount > 1 ? "s" : ""} vacant${occupancySnapshot.vacantCount > 1 ? "s" : ""} maintenant`
                : "Tout est loué maintenant"}
            </p>
          </button>

          <button type="button" onClick={() => onGo("baux")}
            className="flex min-h-[108px] flex-col gap-1 rounded-2xl bg-white px-4 py-4 text-left shadow-sm transition hover:shadow-md active:scale-[0.98]">
            <p className="text-[0.62rem] font-semibold uppercase tracking-wide text-slate-400">Dépôts en gestion</p>
            <p className="text-2xl font-extrabold text-indigo-600">{depositTotal > 0 ? formatEuro(depositTotal) : "—"}</p>
            <p className="text-[0.68rem] text-slate-500">
              {activeLeases.length} bail{activeLeases.length > 1 ? "s" : ""} actif{activeLeases.length > 1 ? "s" : ""}
              {receiptCoverage > 0 ? ` · quittances ${receiptCoverage}%` : ""}
            </p>
          </button>
        </div>
      </section>

      {/* ── Weather popover (score badge hover) ───────────────── */}
      {scoreHovered && (
        <div
          onMouseEnter={onScoreEnter}
          onMouseLeave={onScoreLeave}
          className="absolute right-0 top-[148px] z-50 w-72 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_20px_60px_rgba(15,23,42,0.18)]"
        >
          {/* Header météo */}
          <div className={`px-4 py-3 ${
            healthScore >= 90 ? "bg-amber-50" :
            healthScore >= 75 ? "bg-sky-50" :
            healthScore >= 50 ? "bg-slate-100" :
            "bg-slate-200"
          }`}>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Score de gestion</p>
                <p className="text-sm font-bold text-slate-900">
                  {healthScore >= 90 ? "Temps superbe" : healthScore >= 75 ? "Beau fixe" : healthScore >= 50 ? "Ciel variable" : "Perturbé"}
                </p>
              </div>
              <div className="text-right">
                <p className="text-3xl leading-none">
                  {healthScore >= 90 ? "☀️" : healthScore >= 75 ? "🌤️" : healthScore >= 50 ? "⛅" : "🌧️"}
                </p>
                <p className="mt-0.5 text-xs font-bold text-slate-600">{healthScore}/100</p>
              </div>
            </div>
          </div>
          {/* Lignes par KPI */}
          <div className="divide-y divide-slate-100">
            {healthDetails.map((detail) => {
              const icon = detail.tone === "emerald" ? "☀️" : detail.tone === "amber" ? "⛅" : detail.tone === "red" ? "🌧️" : "🌤️";
              return (
                <button
                  key={detail.label}
                  type="button"
                  onClick={() => { detail.target && onGo(detail.target); setScoreHovered(false); }}
                  disabled={!detail.target}
                  className={"flex w-full items-center gap-3 px-4 py-3 text-left " + (detail.target ? "hover:bg-slate-50" : "cursor-default")}
                >
                  <span className="text-base leading-none">{icon}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-slate-800">{detail.label}</p>
                    <p className="truncate text-[0.68rem] text-slate-500">{detail.desc}</p>
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.62rem] font-bold ${
                    detail.tone === "emerald" ? "bg-emerald-50 text-emerald-700" :
                    detail.tone === "amber" ? "bg-amber-50 text-amber-700" :
                    detail.tone === "red" ? "bg-red-50 text-red-700" :
                    "bg-slate-100 text-slate-600"
                  }`}>{detail.value}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      </div>{/* end relative wrapper */}

      {/* ── Bandeau saisonnier déclaration fiscale ────────────── */}
      {isDeclarationSeason && !declarationBannerDismissed && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200 bg-indigo-50 px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-500 text-white">
              <CalendarDaysIcon className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <p className="text-sm font-semibold text-indigo-900">Déclaration {declarationYear} : c'est la saison</p>
              <p className="text-xs text-indigo-700">Préparez vos revenus locatifs avec l'aide à la déclaration — recettes, charges et régime comparés automatiquement.</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => (onNavigateDeep ? onNavigateDeep("finance", { financeTab: "declaration" }) : onGo("finance"))}
              className="rounded-full bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Préparer ma déclaration
            </button>
            <button
              type="button"
              onClick={dismissDeclarationBanner}
              className="rounded-full p-1.5 text-indigo-400 hover:bg-indigo-100 hover:text-indigo-600"
              aria-label="Masquer"
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* ── Mise en route ─────────────────────────────────────── */}
      {!shouldHideOnboarding && (
        <div className={`rounded-3xl border-2 ${
          onboarding.percent === 0
            ? "border-[#635bff]/25 bg-gradient-to-br from-[#635bff]/[0.07] via-[#00d4ff]/[0.04] to-transparent"
            : "border-amber-300 bg-gradient-to-br from-amber-50 to-orange-50/40"
        }`}>
          {/* En-tête */}
          <div className="flex items-center gap-4 px-5 py-5 sm:px-6">
            <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-sm ${
              onboarding.percent === 0
                ? "bg-gradient-to-br from-[#635bff] to-[#00d4ff] text-white"
                : "bg-amber-400 text-white"
            }`}>
              {onboarding.percent === 0
                ? <HomeModernIcon className="h-6 w-6" aria-hidden="true" />
                : <BellIcon className="h-6 w-6" aria-hidden="true" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className={`text-base font-bold leading-snug ${onboarding.percent === 0 ? "text-slate-900" : "text-amber-900"}`}>
                {onboarding.percent === 0
                  ? `Mise en route — ${onboarding.headline}`
                  : `Mise en route · ${onboarding.doneCount}/${onboarding.steps.length} étapes terminées`}
              </p>
              {onboarding.next && (
                <p className={`mt-0.5 text-sm ${onboarding.percent === 0 ? "text-slate-500" : "text-amber-700"}`}>
                  {onboarding.sub}
                </p>
              )}
            </div>
            {/* Barre de progression */}
            <div className="hidden w-20 shrink-0 sm:block">
              <div className={`h-2 overflow-hidden rounded-full ${onboarding.percent === 0 ? "bg-[#635bff]/15" : "bg-amber-200"}`}>
                <div className={`h-full transition-all duration-700 ${onboarding.percent === 0 ? "bg-gradient-to-r from-[#635bff] to-[#00d4ff]" : "bg-amber-500"}`}
                  style={{ width: `${onboarding.percent}%` }} />
              </div>
              <p className={`mt-1 text-center text-xs font-bold ${onboarding.percent === 0 ? "text-[#635bff]" : "text-amber-600"}`}>
                {onboarding.percent}%
              </p>
            </div>
          </div>

          {/* Étapes */}
          <div className={`px-5 pb-5 sm:px-6 ${
            onboarding.percent === 0
              ? "border-t border-[#635bff]/15 bg-white/60 pt-4"
              : "border-t border-amber-200 bg-white/50 pt-4"
          }`}>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              {onboarding.steps.map((step) => (
                <button key={step.key} type="button"
                  onClick={() => {
                    if (step.key === "profil") { router.push("/mon-compte/profil?highlight=1"); return; }
                    const k = step.key as LandlordSectionKey;
                    if (step.done) { onGo(k); return; }
                    const extra = k === "finance" && onboarding.financeIncompletePropertyId
                      ? { prefillPropertyId: onboarding.financeIncompletePropertyId }
                      : {};
                    if (onNavigateDeep) { onNavigateDeep(k, { openCreate: true, ...extra }); } else { onGo(k); }
                  }}
                  className={`flex items-start gap-3 rounded-2xl border px-4 py-3.5 text-left transition ${
                    step.done
                      ? "border-emerald-200 bg-emerald-50 hover:bg-emerald-100"
                      : "border-slate-200 bg-white shadow-sm hover:border-[#635bff]/40 hover:bg-[#635bff]/5 hover:shadow"
                  }`}>
                  <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${step.done ? "bg-emerald-500" : "bg-slate-200"}`}>
                    {step.done
                      ? <CheckCircleIcon className="h-5 w-5 text-white" aria-hidden="true" />
                      : step.key === "profil"
                      ? <UserCircleIcon className="h-5 w-5 text-slate-400" aria-hidden="true" />
                      : <span className="h-2.5 w-2.5 rounded-full bg-white" />}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className={`text-sm font-semibold ${step.done ? "text-emerald-800" : "text-slate-800"}`}>{step.label}</p>
                      {!step.done && ONBOARDING_STEP_WHY[step.key] ? (
                        <span className="group/tip relative inline-flex shrink-0">
                          <span className={`inline-flex ${onboarding.next?.key === step.key ? "animate-pulse text-[#635bff]" : "text-slate-300"}`}>
                            <InformationCircleIcon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <span className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 w-56 -translate-x-1/2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-normal leading-4 text-white opacity-0 shadow-lg transition-opacity duration-100 group-hover/tip:opacity-100">
                            {ONBOARDING_STEP_WHY[step.key]}
                          </span>
                        </span>
                      ) : null}
                    </div>
                    <p className={`mt-0.5 text-xs leading-4 ${step.done ? "text-emerald-600" : "text-slate-500"}`}>
                      {step.key === "profil" ? "Nom, adresse, coordonnées"
                        : step.key === "biens" ? "Adresse, infos, statut"
                        : step.key === "locataires" ? "Nom, email, contact"
                        : step.key === "baux" ? ((step as any).desc || "Bien, locataire et loyer")
                        : "Prix et taux crédit"}
                    </p>
                  </div>
                </button>
              ))}
            </div>
            {onboarding.next && (
              <div className="mt-4 flex justify-end">
                <button type="button"
                  onClick={() => {
                    if (onboarding.next!.key === "profil") { router.push("/mon-compte/profil?highlight=1"); return; }
                    const k = onboarding.next!.key as LandlordSectionKey;
                    const extra = k === "finance" && onboarding.financeIncompletePropertyId
                      ? { prefillPropertyId: onboarding.financeIncompletePropertyId }
                      : {};
                    if (onNavigateDeep) { onNavigateDeep(k, { openCreate: true, ...extra }); } else { onGo(k); }
                  }}
                  className="rounded-full bg-gradient-to-r from-[#635bff] to-[#4f46e5] px-6 py-2.5 text-sm font-semibold text-white shadow-md transition hover:from-[#4f46e5] hover:to-[#4338ca] hover:shadow-lg">
                  {onboarding.percent === 0
                    ? `Commencer : ${onboarding.next.label} →`
                    : `Continuer : ${onboarding.next.label} →`}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Logements en transition (juste sous la mise en route, avant les alertes) ── */}
      {userId && showTransitionPanel && (
        <TransitionPanel
          leases={leases}
          propertyById={propertyById}
          tenantById={tenantById}
          userId={userId}
          plan={plan}
          onGo={(k, link) => { if (link) { onNavigateDeep?.(k, link as any); } else { onGo(k); } }}
          onRefresh={onRefresh || (async () => {})}
        />
      )}

      {/* ── Alertes (déplacées juste au-dessus de la météo : c'est le cœur du cockpit) ── */}
      {priorityActionGroups.length > 0 && (
        <div className="space-y-2">
          {priorityActionGroups.map((entry) => {
            if (entry.type === "group") {
              const { group } = entry;
              return (
                <div key={entry.key} className="overflow-hidden rounded-2xl border border-red-200 bg-white shadow-sm">
                  <button
                    type="button"
                    onClick={() => group.leaseId && onNavigateDeep?.("baux", { leaseId: group.leaseId })}
                    className="flex w-full flex-col gap-2 border-b border-red-100 bg-red-50/60 px-4 py-3 text-left sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-red-100 text-xs font-bold text-red-700">!</span>
                      <div>
                        <p className="text-sm font-bold text-slate-900">{group.label}</p>
                        <p className="text-xs text-red-700">{group.sub}</p>
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full border border-red-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-red-700">Ouvrir ce bail →</span>
                  </button>
                  <div className="divide-y divide-slate-100">
                    {group.actions.map((action) => renderNestedActionRow(action))}
                  </div>
                </div>
              );
            }

            const { action } = entry;
            return (
              <div
                key={entry.key}
                className="group relative overflow-visible rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-slate-300 hover:shadow-md"
              >
                <button type="button" onClick={() => { if (action.onClick) { action.onClick(); } else if (action.target) { onGo(action.target); } }} disabled={!action.target && !action.onClick}
                  className={"block w-full rounded-2xl px-3 py-3 text-left " + (action.target || action.onClick ? "cursor-pointer" : "cursor-default")}>
                  <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:pr-20 md:pr-24">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className={
                        "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold " +
                        (action.tone === "red" ? "bg-red-50 text-red-700" : action.tone === "amber" ? "bg-amber-50 text-amber-700" : action.tone === "indigo" ? "bg-[#635bff]/10 text-[#4f46e5]" : "bg-emerald-50 text-emerald-700")
                      }>!</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-[0.62rem] font-semibold uppercase tracking-[0.13em] text-slate-500">Alerte</span>
                          <span className="h-1 w-1 rounded-full bg-slate-300" />
                          <p className="text-sm font-semibold tracking-tight text-slate-950">{action.title}</p>
                        </div>
                        <p className="mt-1 max-w-3xl text-sm leading-5 text-slate-600">{action.desc}</p>
                        {action.details?.length ? (
                          <ul className="mt-1.5 space-y-0.5">
                            {action.details.map((d, i) => (
                              <li key={i} className="break-words text-xs font-semibold text-slate-500">{d}</li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    </div>
                    {action.cta ? (
                      <span className="hidden shrink-0 rounded-full bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white md:inline-flex">{action.cta}</span>
                    ) : null}
                  </div>
                </button>
                {action.snoozable !== false && action.id ? (
                  <div className="px-3 pb-3 sm:absolute sm:right-3 sm:top-1/2 sm:z-20 sm:-translate-y-1/2 sm:px-0 sm:pb-0">
                    {renderSnoozeMenu(action.id)}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* ── Dossiers événements ouverts/en cours ────────────────
          Rendu séparément de priorityActions (pas soumis à son .slice(0, 5))
          : un dossier de suivi par ligne, jamais tronqué, jamais regroupé —
          sinon avec plusieurs dossiers ouverts à la fois, certains
          disparaissaient silencieusement derrière la limite des 5 cartes
          d'alertes (retour direct, 2026-12-02). */}
      {openPropertyEvents.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-violet-200 bg-white shadow-sm">
          <div className="flex items-center gap-3 border-b border-violet-100 bg-violet-50/60 px-4 py-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-violet-100 text-violet-700">
              <WrenchScrewdriverIcon className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <p className="text-sm font-bold text-slate-900">Dossiers en cours</p>
              <p className="text-xs text-violet-700">{openPropertyEvents.length} événement{openPropertyEvents.length > 1 ? "s" : ""} pas encore classé{openPropertyEvents.length > 1 ? "s" : ""} "fermé"</p>
            </div>
          </div>
          <div className="divide-y divide-slate-100">
            {openPropertyEvents.map((ev) => {
              const property = propertyById.get(ev.property_id);
              const propertyLabel = (property as any)?.label || (property as any)?.address_line1 || "Bien";
              const currentIdx = EVENT_STATUS_STEPS.findIndex((s) => s.value === ev.status);
              return (
                <div key={ev.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => onNavigateDeep?.("biens", { propertyId: ev.property_id, lotId: ev.lot_id || undefined, openPropertyEventId: ev.id })}
                    className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-900">{EVENT_KIND_LABEL[ev.kind] || "Événement"} — {ev.title}</span>
                      <span className="mt-0.5 block text-xs text-slate-500">{propertyLabel} · déclaré le {fmtDate(ev.occurred_at)}</span>
                    </span>
                  </button>
                  <div className="flex shrink-0 items-center pl-4 sm:pl-0" onClick={(e) => e.stopPropagation()}>
                    {EVENT_STATUS_STEPS.map((step, idx) => {
                      const reached = idx <= currentIdx;
                      const isCurrent = idx === currentIdx;
                      return (
                        <React.Fragment key={step.value}>
                          {idx > 0 ? <span className={cx("h-px w-3", reached ? "bg-violet-400" : "bg-slate-200")} /> : null}
                          <button
                            type="button"
                            onClick={() => setPropertyEventStatus(ev.id, step.value)}
                            className={cx(
                              "rounded-full px-2.5 py-1 text-xs transition",
                              isCurrent
                                ? "bg-violet-600 font-bold text-white"
                                : reached
                                ? "bg-violet-100 font-semibold text-violet-700 hover:bg-violet-200"
                                : "bg-slate-100 font-semibold text-slate-400 hover:bg-slate-200"
                            )}
                          >
                            {step.label}
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── Alertes météo biens ──────────────────────────────── */}
      {/* Risques climatiques sur les biens — toujours visible après chargement, mais réductible :
          avec plusieurs biens la liste peut devenir longue alors que ce n'est pas l'essentiel du cockpit. */}
      {weatherLoaded && (
        weatherAlerts.length > 0 ? (
          /* ── État alerte ── */
          <div className="overflow-hidden rounded-2xl border border-amber-200 bg-amber-50 shadow-sm">
            <button
              type="button"
              onClick={() => setWeatherExpanded((v) => !v)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left"
              aria-expanded={weatherExpanded}
            >
              {/* Icône météo composée — nuage + éclair */}
              <span className="relative shrink-0">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100">
                  <svg viewBox="0 0 24 24" className="h-5 w-5 text-amber-600" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M19 16.9A5 5 0 0 0 18 7h-1.26a8 8 0 1 0-11.62 9"/>
                    <polyline points="13 11 9 17 15 17 11 23"/>
                  </svg>
                </span>
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-amber-900">Risques climatiques sur vos biens</p>
                <p className="text-[0.65rem] text-amber-700">Événements pouvant affecter vos logements dans les 3 prochains jours</p>
              </div>
              <span className="ml-auto shrink-0 rounded-full bg-amber-200 px-2.5 py-0.5 text-[0.65rem] font-bold text-amber-800">
                {weatherAlerts.length} risque{weatherAlerts.length > 1 ? "s" : ""}
              </span>
              <ChevronDownIcon className={`h-4 w-4 shrink-0 text-amber-600 transition-transform ${weatherExpanded ? "rotate-180" : ""}`} aria-hidden="true" />
            </button>
            {weatherExpanded && (
            <div className="divide-y divide-amber-100 border-t border-amber-200/70">
              {weatherAlerts.map((a) => {
                const dayLabel = a.day === "today" ? "Aujourd'hui" : a.day === "tomorrow" ? "Demain" : "Après-demain";
                return (
                  <div key={a.propertyId + a.type} className="flex items-start gap-3 px-4 py-2.5">
                    <span className="mt-0.5 text-lg leading-none">{a.icon}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-slate-900">
                        {a.message}
                        <span className="ml-1.5 font-normal text-slate-500">· {a.propertyLabel}</span>
                      </p>
                      <p className="text-[0.68rem] text-amber-700">{a.tip}</p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.62rem] font-semibold ${
                      a.severity === "high" ? "bg-orange-100 text-orange-700" : "bg-amber-100 text-amber-700"
                    }`}>
                      {dayLabel}
                    </span>
                  </div>
                );
              })}
            </div>
            )}
          </div>
        ) : (
          /* ── État calme ── */
          <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 shadow-sm">
            {/* Icône composée : soleil + bouclier en badge */}
            <span className="relative shrink-0">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-100">
                <svg viewBox="0 0 24 24" className="h-5 w-5 text-emerald-600" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4"/>
                  <line x1="12" y1="2" x2="12" y2="4"/><line x1="12" y1="20" x2="12" y2="22"/>
                  <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
                  <line x1="2" y1="12" x2="4" y2="12"/><line x1="20" y1="12" x2="22" y2="12"/>
                  <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
                </svg>
              </span>
              <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 ring-2 ring-emerald-50">
                <svg viewBox="0 0 24 24" className="h-2.5 w-2.5 text-white" fill="currentColor" aria-hidden="true">
                  <path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-1.5 13.5l-3-3 1.06-1.06 1.94 1.94 4.44-4.44 1.06 1.06-5.5 5.5z"/>
                </svg>
              </span>
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-emerald-900">Risques climatiques sur vos biens</p>
              <p className="text-[0.68rem] text-emerald-700">Aucun événement à risque détecté sur vos logements dans les 3 prochains jours</p>
            </div>
            <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[0.62rem] font-semibold text-emerald-700">
              Protégé ✓
            </span>
          </div>
        )
      )}

      {/* ── Agenda contextuel ─────────────────────────────────────────────── */}
      {contextualEvents.length > 0 && (
        <div className="space-y-2">
          <p className="px-1 text-[0.68rem] font-semibold uppercase tracking-wider text-slate-400">À faire</p>
          {contextualEvents.map((evt) => {
            const isHigh   = evt.urgency === "high";
            const isMedium = evt.urgency === "medium";
            const bgIcon   = isHigh ? "bg-red-100" : isMedium ? "bg-amber-100" : "bg-indigo-50";
            const clrIcon  = isHigh ? "text-red-600" : isMedium ? "text-amber-600" : "text-indigo-500";
            const bgBadge  = isHigh ? "bg-red-100 text-red-700" : isMedium ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-600";
            const dayLabel = evt.days === 0 ? "Aujourd'hui" : evt.days === 1 ? "Demain" : `Dans ${evt.days}j`;
            return (
              <button
                key={`${evt.type}-${evt.leaseId}`}
                type="button"
                onClick={() => onNavigateDeep?.("baux", evt.type === "anniversary" ? { leaseId: evt.leaseId, openPanel: "irl" } : { leaseId: evt.leaseId })}
                className="flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-indigo-200 hover:bg-indigo-50 hover:shadow-sm active:scale-[0.99]"
              >
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${bgIcon}`}>
                  {evt.type === "anniversary"
                    ? <ArrowTrendingUpIcon className={`h-4 w-4 ${clrIcon}`} aria-hidden="true" />
                    : <CalendarDaysIcon    className={`h-4 w-4 ${clrIcon}`} aria-hidden="true" />
                  }
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {evt.type === "anniversary" ? "Réviser le loyer" : "Bail se termine"} · {evt.tenantName}
                  </p>
                  <p className="text-xs text-slate-500">{evt.propertyLabel}</p>
                </div>
                <div className="shrink-0 text-right">
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${bgBadge}`}>{dayLabel}</span>
                  {evt.type === "anniversary" && (
                    <p className="mt-0.5 text-[0.68rem] text-indigo-500">Réviser avec IRL →</p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* ── Liens manquants ──────────────────────────────────────────────────── */}
      {linkSuggestions.length > 0 && (
        <div className="space-y-2">
          <p className="px-1 text-[0.68rem] font-semibold uppercase tracking-wider text-slate-400">Locations à créer</p>
          {linkSuggestions.map(({ tenant }) => (
            <button
              key={tenant.id}
              type="button"
              onClick={() => onNavigateDeep?.("baux", { openCreate: true, prefillTenantId: tenant.id })}
              className="flex w-full items-center gap-3 rounded-2xl border border-indigo-100 bg-indigo-50/60 px-4 py-3 text-left transition hover:border-indigo-300 hover:bg-indigo-50 hover:shadow-sm active:scale-[0.99]"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-100">
                <LinkIcon className="h-4 w-4 text-indigo-600" aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-slate-900">
                  {tenant.full_name || "Locataire"}
                </p>
                <p className="text-xs text-slate-500">Locataire non lié à un bien via une location</p>
              </div>
              <span className="shrink-0 text-xs font-semibold text-indigo-600">Lier →</span>
            </button>
          ))}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════
          MAIN GRID
      ═══════════════════════════════════════════════════ */}
      {/* Grid 4 cellules : les items de la même ligne CSS partagent la même hauteur */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr),minmax(0,2fr)]">

          {/* Loyers du mois — tableau par bail */}
          {leaseCards.length > 0 && (
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Loyers du mois</p>
                  <p className="text-xs text-slate-500">{fmtDate(monthRange.startISO)} — {fmtDate(monthRange.endISO)}</p>
                </div>
                <button type="button" onClick={() => onGo("quittances")}
                  className="rounded-full bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-700">
                  Gérer →
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {leaseCards.map((card) => (
                  <button key={card.lease.id} type="button" onClick={() => onGo("quittances")}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-slate-50">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100">
                      <HomeModernIcon className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-900">{card.propertyLabel}</p>
                      <p className="truncate text-xs text-slate-500">
                        {card.tenantName}
                        {card.leaseEndingSoon ? <span className="ml-2 font-semibold text-amber-600">· Fin bail proche</span> : null}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-bold text-slate-900">{card.total > 0 ? formatEuro(card.total) : "—"}</p>
                      {card.dueDate && <p className="text-xs text-slate-400">Éch. {fmtDate(toISODate(card.dueDate))}</p>}
                    </div>
                    <div className="flex shrink-0 min-w-[96px] flex-col items-end gap-1">
                      <span className={`rounded-full px-2.5 py-0.5 text-[0.62rem] font-semibold ${
                        card.paymentStatus === "Encaissé" ? "bg-emerald-50 text-emerald-700" :
                        card.paymentStatus === "En retard" ? "bg-red-50 text-red-700" :
                        card.paymentStatus === "À venir" ? "bg-sky-50 text-sky-700" :
                        "bg-amber-50 text-amber-700"
                      }`}>{card.paymentStatus}</span>
                      <span className={`rounded-full px-2.5 py-0.5 text-[0.6rem] font-semibold ${
                        card.hasReceipt ? "bg-emerald-50 text-emerald-600" :
                        card.receiptsDisabled ? "bg-slate-100 text-slate-400" :
                        card.paymentStatus === "Encaissé" ? "bg-amber-50 text-amber-600" :
                        "bg-slate-100 text-slate-400"
                      }`}>
                        {card.hasReceipt ? "Quittance ✓" : card.receiptsDisabled ? "Déléguée" : card.paymentStatus === "Encaissé" ? "Quittance ⚠" : "Quittance —"}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* ── Trésorerie (col 2, row 1 — même hauteur que Loyers) ── */}
          <section className="flex flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:row-start-1 lg:col-start-2">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <p className="text-sm font-semibold text-slate-900">Trésorerie 6 mois</p>
                <p className="text-xs text-slate-500">Encaissé vs dépenses</p>
              </div>
              <button type="button" onClick={() => onGo("finance")} className="text-xs font-semibold text-indigo-600 hover:text-indigo-800">
                Finance →
              </button>
            </div>
            <div className="flex flex-1 items-end gap-1.5">
              {accountingSeries.map((row) => {
                const incH = maxChartValue > 0 ? Math.max(2, (row.income / maxChartValue) * 88) : 2;
                const expH = maxChartValue > 0 && row.expense > 0 ? Math.max(2, (row.expense / maxChartValue) * 88) : 0;
                return (
                  <div key={row.key} className="flex flex-1 flex-col items-center">
                    <div className="flex w-full items-end justify-center gap-0.5">
                      <div className="flex-1 rounded-t bg-emerald-400" style={{ height: `${incH}px`, minHeight: "2px" }} title={`Encaissé ${formatEuro(row.income)}`} />
                      {expH > 0 && <div className="flex-1 rounded-t bg-rose-400" style={{ height: `${expH}px` }} title={`Dépenses ${formatEuro(row.expense)}`} />}
                    </div>
                    <p className="mt-1.5 text-[0.6rem] text-slate-400">{monthLabel(row.key)}</p>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-100 pt-3">
              {[
                { label: "Encaissé", value: formatEuro(accountingTotals.income), cls: "text-emerald-600" },
                { label: "Dépenses", value: formatEuro(accountingTotals.expense), cls: "text-rose-600" },
                { label: "Net", value: formatEuro(accountingTotals.net), cls: accountingTotals.net >= 0 ? "text-slate-900" : "text-red-600" },
              ].map(({ label, value, cls }) => (
                <div key={label} className="text-center">
                  <p className="text-[0.6rem] text-slate-400">{label}</p>
                  <p className={`text-xs font-bold ${cls}`}>{value}</p>
                </div>
              ))}
            </div>
            {transactionsLoading && <p className="mt-2 text-[0.65rem] text-slate-400">Chargement des écritures…</p>}
            {transactionsError && <p className="mt-2 text-[0.65rem] text-red-600">{transactionsError}</p>}
          </section>

      </div>

      <section className="rounded-[1.75rem] border border-slate-200 bg-white p-4 shadow-sm sm:rounded-3xl sm:p-5">
        <SectionTitle
          kicker="Mois en cours"
          title="Encaissement et quittances"
          desc="La lecture opérationnelle du mois : ce qui est prévu, reçu, restant et documenté."
          right={
            <div className="flex flex-wrap gap-2">
              <Pill tone={hasOnlyUpcomingRents ? "emerald" : ratio >= 95 ? "emerald" : ratio >= 70 ? "amber" : "red"}>
                Encaissement {hasOnlyUpcomingRents ? "à venir" : `${ratio}%`}
              </Pill>
              <Pill tone={hasOnlyUpcomingRents ? "emerald" : receiptCoverage >= 100 ? "emerald" : receiptCoverage >= 50 ? "amber" : "red"}>
                Quittances {hasOnlyUpcomingRents ? "après paiement" : `${receiptCoverage}%`}
              </Pill>
            </div>
          }
        />

        <div className="-mx-1 mt-4 flex snap-x gap-3 overflow-x-auto px-1 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 sm:pb-0 xl:grid-cols-5">
          <div className="min-w-[170px] snap-start sm:min-w-0"><KpiCard title="Attendu" value={formatEuro(monthlyExpected)} hint="Loyers + charges" /></div>
          <div className="min-w-[170px] snap-start sm:min-w-0"><KpiCard title="Encaissé" value={formatEuro(monthlyPaid)} hint={`${ratio}% du mois`} tone={ratio >= 95 ? "emerald" : "slate"} /></div>
          <div className="min-w-[170px] snap-start sm:min-w-0">
            <KpiCard
              title="À encaisser"
              value={formatEuro(remainingToCollect)}
              hint={upcomingTotal > 0 && rentsToCollect.length === 0 ? `${formatEuro(upcomingTotal)} à venir` : remainingToCollect > 0 ? "À suivre" : "OK"}
              tone={rentsToCollect.length > 0 ? "amber" : "emerald"}
            />
          </div>
          <div className="min-w-[170px] snap-start sm:min-w-0"><KpiCard title="Retards" value={String(lateCount)} hint={lateCount > 0 ? "Action requise" : "Aucun retard"} tone={lateCount > 0 ? "red" : "emerald"} /></div>
          <div className="min-w-[170px] snap-start sm:min-w-0"><KpiCard title="Dépôts" value={formatEuro(depositTotal)} hint="Baux actifs" tone="indigo" /></div>
        </div>

        <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <p className="text-sm font-semibold text-slate-900">Loyers du mois à encaisser</p>
              <p className="mt-1 text-xs text-slate-600">
                Liste opérationnelle des loyers non confirmés sur la période affichée.
              </p>
            </div>
            {rentsToCollect.length > 0 ? (
              <button
                type="button"
                onClick={() => onGo("quittances")}
                className="inline-flex shrink-0 items-center justify-center rounded-full bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Confirmer les loyers
              </button>
            ) : null}
          </div>

          {rentsToCollect.length === 0 ? (
            <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-sm text-emerald-900">
              {upcomingRents.length > 0
                ? `Aucune action aujourd’hui. Prochaine échéance : ${fmtDate(toISODate(upcomingRents[0].dueDate!))}.`
                : "Tous les loyers attendus du mois sont confirmés."}
            </div>
          ) : (
            <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="grid grid-cols-[1.2fr,0.9fr,0.7fr,0.7fr] gap-3 border-b border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-500">
                <span>Bien</span>
                <span>Locataire</span>
                <span>Statut</span>
                <span className="text-right">Montant</span>
              </div>
              <div className="divide-y divide-slate-100">
                {rentsToCollect.map((card) => (
                  <button
                    key={card.lease.id}
                    type="button"
                    onClick={() => onGo("quittances")}
                    className="grid w-full grid-cols-[1.2fr,0.9fr,0.7fr,0.7fr] gap-3 px-3 py-2.5 text-left text-sm hover:bg-slate-50"
                  >
                    <span className="truncate font-semibold text-slate-900">{card.propertyLabel}</span>
                    <span className="truncate text-slate-700">{card.tenantName}</span>
                    <span>
                      <Pill tone={card.paymentStatus === "En retard" ? "red" : "amber"}>{card.paymentStatus}</Pill>
                    </span>
                    <span className="text-right font-semibold text-slate-900">{formatEuro(card.total)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <SectionTitle
          kicker="Par bien"
          title="Statut du parc"
          desc="Une lecture rapide par bail actif : paiement, quittance, montant et événement à surveiller."
        />

        {leaseCards.length === 0 ? (
          <div className="mt-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-5 text-sm text-slate-700">
            Aucun bail actif. Ajoutez un bien, un locataire, puis créez un bail pour activer le suivi.
          </div>
        ) : (
          <div className="mt-4 overflow-hidden rounded-2xl border border-slate-200">
            <div className="grid grid-cols-[1.3fr,0.8fr,0.8fr,0.8fr,auto] gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-600">
              <span>Bien / locataire</span>
              <span>Paiement</span>
              <span>Quittance</span>
              <span className="text-right">Mensuel</span>
              <span className="sr-only">Actions</span>
            </div>
            <div className="divide-y divide-slate-100 bg-white">
              {leaseCards.slice(0, 8).map((card) => (
                <div key={card.lease.id} className="grid grid-cols-[1.3fr,0.8fr,0.8fr,0.8fr,auto] items-center gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-900">{card.propertyLabel}</p>
                    <p className="truncate text-xs text-slate-600">
                      {card.tenantName}
                      {card.coTenantName ? ` + ${card.coTenantName}` : ""}
                    </p>
                    {card.leaseEndingSoon ? (
                      <p className="mt-1 text-xs font-semibold text-amber-700">Échéance à surveiller : {card.watchDate ? fmtDate(toISODate(card.watchDate)) : "—"}</p>
                    ) : null}
                  </div>
                  <div>
                    <Pill tone={card.paymentStatus === "Encaissé" ? "emerald" : card.paymentStatus === "En retard" ? "red" : "amber"}>
                      {card.paymentStatus}
                    </Pill>
                  </div>
                  <div>
                    <Pill
                      tone={
                        card.hasReceipt
                          ? card.receiptSent
                            ? "emerald"
                            : "indigo"
                          : card.receiptsDisabled
                          ? "slate"
                          : card.paymentStatus === "Encaissé"
                          ? "amber"
                          : "slate"
                      }
                    >
                      {card.hasReceipt
                        ? card.receiptSent
                          ? "Prête & envoyée"
                          : "Prête"
                        : card.receiptsDisabled
                        ? "Déléguée"
                        : card.paymentStatus === "Encaissé"
                        ? "À générer"
                        : "Après paiement"}
                    </Pill>
                  </div>
                  <p className="text-right font-semibold text-slate-900">{formatEuro(card.total)}</p>
                  {card.leaseEndingSoon ? (
                    <button
                      type="button"
                      onClick={() => onPrepareDeparture?.(card.lease.id)}
                      className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-700 hover:bg-amber-100"
                    >
                      Échéance proche
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPrepareDeparture?.(card.lease.id)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Départ
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ── Parrainage ─────────────────────────────────────────────────── */}
      {/* Bannière discrète : le lien/stats/récompense restent dans Mon
          Compte > Abonnement (ReferralCard), ici juste de quoi capter
          l'attention et renvoyer vers /parrainage pour le détail. */}
      <ReferralBanner />

      {/* ── Modal alertes masquées ─────────────────────────────────────── */}
      {showSnoozedModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center p-4">
          <button
            type="button"
            className="absolute inset-0 bg-slate-950/30"
            onClick={() => setShowSnoozedModal(false)}
            aria-label="Fermer"
          />
          <div className="relative w-full max-w-lg rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <p className="text-sm font-semibold text-slate-900">Alertes masquées</p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {snoozedActions.length} alerte{snoozedActions.length > 1 ? "s" : ""} mise{snoozedActions.length > 1 ? "s" : ""} de côté — cliquez sur Réactiver pour la faire réapparaître dans le cockpit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSnoozedModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto p-4 space-y-2">
              {snoozedActions.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-4">Aucune alerte masquée.</p>
              ) : (
                snoozedActions.map((action) => (
                  <div key={action.id} className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3">
                    <span className={
                      "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold " +
                      (action.tone === "red" ? "bg-red-50 text-red-700" : action.tone === "amber" ? "bg-amber-50 text-amber-700" : action.tone === "indigo" ? "bg-[#635bff]/10 text-[#4f46e5]" : "bg-emerald-50 text-emerald-700")
                    }>!</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-slate-900">{action.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500 leading-5">{action.desc}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => unsnoozeAction(action.id!)}
                      className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <ArrowUturnLeftIcon className="h-3 w-3" />
                      Réactiver
                    </button>
                  </div>
                ))
              )}
            </div>
            {snoozedActions.length > 0 && (
              <div className="border-t border-slate-100 px-5 py-3 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    snoozedActions.forEach((a) => unsnoozeAction(a.id!));
                    setShowSnoozedModal(false);
                  }}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Tout réactiver
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

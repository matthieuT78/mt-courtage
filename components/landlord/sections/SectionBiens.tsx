// components/landlord/sections/SectionBiens.tsx
import React, { useEffect, useMemo, useState } from "react";
import { xhrUploadDirect } from "../../../lib/uploadWithProgress";
import { DELEGATED_SERVICES } from "../../../lib/landlord/delegatedServices";
import { isLeaseActiveOn } from "../../../lib/landlord/leaseRenewal";
import { UploadProgressBar } from "../../UploadProgressBar";
import Link from "next/link";
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowTrendingUpIcon,
  BanknotesIcon,
  BellAlertIcon,
  BuildingOffice2Icon,
  BuildingStorefrontIcon,
  ChartBarIcon,
  CheckBadgeIcon,
  ChevronDownIcon,
  ClockIcon,
  CubeIcon,
  DocumentTextIcon,
  EllipsisHorizontalCircleIcon,
  ExclamationTriangleIcon,
  HomeIcon,
  HomeModernIcon,
  KeyIcon,
  MapIcon,
  PaperClipIcon,
  PencilIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
  TruckIcon,
  UsersIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { supabase } from "../../../lib/supabaseClient";
import { SectionTitle } from "../UiBits";
import { ExpandableSection } from "../ui/ExpandableSection";
import { badge, cx, pluralFR } from "../ui/uiHelpers";
import { NiceSelect } from "../ui/NiceSelect";
import { usePermissions } from "../../PermissionProvider";
import { PropertyDpePanel } from "../PropertyDpePanel";
import AddressAutocomplete from "../../forms/AddressAutocomplete";

type Props = {
  userId: string;
  properties?: any[];
  propertyLots?: any[];
  leases?: any[];
  tenants?: any[];
  photos?: any[];
  onRefresh: () => Promise<void>;
  deepLink?: { key: number; openCreate?: boolean; propertyId?: string; lotId?: string; highlightDelegation?: boolean; openPropertyEventId?: string } | null;
  onNavigateDeep?: (section: string, link?: { openCreate?: boolean; prefillTenantId?: string; prefillPropertyId?: string }) => void;
};

const CREATE_ID = "__create__";
const FREE_PROPERTY_LIMIT = 1;

const PROPERTY_TYPES = [
  { key: "apartment", label: "Appartement", icon: HomeModernIcon, bg: "bg-indigo-100", text: "text-indigo-700" },
  { key: "house", label: "Maison", icon: HomeIcon, bg: "bg-amber-100", text: "text-amber-700" },
  { key: "building", label: "Immeuble (plusieurs lots)", icon: BuildingOffice2Icon, bg: "bg-violet-100", text: "text-violet-700" },
  { key: "garage", label: "Garage", icon: CubeIcon, bg: "bg-slate-200", text: "text-slate-700" },
  { key: "parking", label: "Parking", icon: TruckIcon, bg: "bg-sky-100", text: "text-sky-700" },
  { key: "commercial", label: "Local commercial", icon: BuildingStorefrontIcon, bg: "bg-rose-100", text: "text-rose-700" },
  { key: "land", label: "Terrain", icon: MapIcon, bg: "bg-lime-100", text: "text-lime-700" },
  { key: "other", label: "Autre", icon: EllipsisHorizontalCircleIcon, bg: "bg-slate-100", text: "text-slate-600" },
] as const;

const PROPERTY_TYPE_LABELS: Record<string, string> = Object.fromEntries(PROPERTY_TYPES.map((t) => [t.key, t.label]));
const propertyTypeMeta = (type?: string | null) => PROPERTY_TYPES.find((t) => t.key === type) || PROPERTY_TYPES[PROPERTY_TYPES.length - 1];

const DPE_OPTIONS = ["", "A", "B", "C", "D", "E", "F", "G"] as const;
// Couleurs officielles de l'étiquette énergie (DPE : vert → rouge, GES : mauve
// clair → violet foncé) — le code couleur est universellement reconnu (arrêté
// du 22 décembre 2021), plus parlant qu'une icône générique pour ces classes.
const DPE_COLORS: Record<string, string> = {
  A: "bg-[#00A651] text-white",
  B: "bg-[#4CB848] text-white",
  C: "bg-[#A0CD3C] text-slate-900",
  D: "bg-[#FFF200] text-slate-900",
  E: "bg-[#FBB03B] text-slate-900",
  F: "bg-[#F26A21] text-white",
  G: "bg-[#ED1C24] text-white",
};
const GES_COLORS: Record<string, string> = {
  A: "bg-[#EFE6F6] text-slate-900",
  B: "bg-[#DCC7EE] text-slate-900",
  C: "bg-[#C9A8E6] text-slate-900",
  D: "bg-[#B389DD] text-slate-900",
  E: "bg-[#9B68D2] text-white",
  F: "bg-[#7F45C4] text-white",
  G: "bg-[#5E2A99] text-white",
};
// Plages officielles associées à chaque classe (arrêté du 22 décembre 2021).
const DPE_RANGES: Record<string, string> = {
  A: "≤ 50 kWh/m²/an",
  B: "51 à 90 kWh/m²/an",
  C: "91 à 150 kWh/m²/an",
  D: "151 à 230 kWh/m²/an",
  E: "231 à 330 kWh/m²/an",
  F: "331 à 450 kWh/m²/an",
  G: "> 450 kWh/m²/an",
};
const GES_RANGES: Record<string, string> = {
  A: "≤ 5 kg CO₂/m²/an",
  B: "6 à 10 kg CO₂/m²/an",
  C: "11 à 20 kg CO₂/m²/an",
  D: "21 à 35 kg CO₂/m²/an",
  E: "36 à 55 kg CO₂/m²/an",
  F: "56 à 80 kg CO₂/m²/an",
  G: "> 80 kg CO₂/m²/an",
};
function classPill(prefix: string, letter: string, colors: Record<string, string>) {
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.65rem] font-semibold", colors[letter] || "bg-slate-100 text-slate-600")}>
      {prefix} {letter}
    </span>
  );
}
const isNew = (createdAt?: string | null) =>
  !!createdAt && Date.now() - new Date(createdAt).getTime() < 24 * 60 * 60 * 1000;
const SUBSCRIPTION_URL = "/tarifs";

const EMPTY = {
  id: null as string | null,
  type: "apartment",
  label: "",
  address_line1: "",
  postal_code: "",
  city: "",
  insee_code: "",
  description: "",
  surface_m2: "",
  rooms: "",
  energy_class: "",
  energy_value: "",
  ghg_class: "",
  delegated_services: [] as string[],
  delegation_agency_name: "",
};

function photoUrl(photo: any): string | null {
  if (!photo) return null;
  if (photo.storage_bucket && photo.storage_path) {
    const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (!base) return null;
    return `${base}/storage/v1/object/public/${photo.storage_bucket}/${photo.storage_path}`;
  }
  return null;
}

const toNumOrNull = (v: string) => {
  const n = Number(String(v || "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

function isArchived(p: any) {
  return (p?.status || "").toLowerCase() === "archived";
}

const normalizeDate = (value?: string | null) => {
  if (!value) return null;
  const date = new Date(String(value).slice(0, 10) + "T00:00:00");
  return Number.isNaN(date.getTime()) ? null : date;
};

const addDays = (date: Date, days: number) => {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
};

const daysBetween = (start: Date, end: Date) => Math.max(0, Math.ceil((end.getTime() - start.getTime()) / 86400000));

const pct = (value: number) => {
  if (!Number.isFinite(value)) return "—";
  return `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
};

function formatDateFR(dateStr?: string | null): string {
  if (!dateStr) return "—";
  const d = new Date(String(dateStr).slice(0, 10) + "T00:00:00");
  if (!Number.isFinite(d.getTime())) return dateStr;
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" });
}

function durationLabel(days: number | null | undefined) {
  if (days == null || !Number.isFinite(days) || days < 0) return "—";
  if (days < 31) return `${days} j`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return `${months} mois`;
  const years = Math.floor(months / 12);
  const restMonths = months % 12;
  return restMonths ? `${years} an${years > 1 ? "s" : ""} ${restMonths} mois` : `${years} an${years > 1 ? "s" : ""}`;
}

function isLeaseUsable(lease: any) {
  const status = String(lease?.status || "").toLowerCase();
  return status !== "draft" && status !== "archived";
}

// Consolidé le 2026-12-02 dans lib/landlord/leaseRenewal.ts (isLeaseActiveOn) —
// copie verbatim de SectionDashboard.tsx, fusionnée en une seule source après
// correction séparée du même bug de reconduction tacite dans les deux.
function isLeaseCurrent(lease: any, now: Date) {
  return isLeaseActiveOn(lease, now);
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

function clampPercent(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function occupancyTone(value: number) {
  if (value >= 95) return "emerald" as const;
  if (value >= 80) return "sky" as const;
  if (value >= 60) return "amber" as const;
  return "red" as const;
}

function occupancyLabel(value: number) {
  if (value >= 95) return "Très stable";
  if (value >= 80) return "Sous contrôle";
  if (value >= 60) return "À surveiller";
  return "Vacance forte";
}

function toneClasses(tone: "emerald" | "sky" | "amber" | "red" | "slate") {
  if (tone === "emerald") return { text: "text-emerald-700", bg: "bg-emerald-500", soft: "bg-emerald-50", border: "border-emerald-200" };
  if (tone === "sky") return { text: "text-sky-700", bg: "bg-sky-500", soft: "bg-sky-50", border: "border-sky-200" };
  if (tone === "amber") return { text: "text-amber-700", bg: "bg-amber-500", soft: "bg-amber-50", border: "border-amber-200" };
  if (tone === "red") return { text: "text-red-700", bg: "bg-red-500", soft: "bg-red-50", border: "border-red-200" };
  return { text: "text-slate-700", bg: "bg-slate-500", soft: "bg-slate-50", border: "border-slate-200" };
}

function rowSignal(row: { currentLease: any; vacancyDays12m: number; turnover12m: number; occupancyRate12m: number }) {
  if (!row.currentLease) return { tone: "red" as const, label: "Vacant", detail: "Remettre en location ou compléter le bail en cours." };
  if (row.turnover12m >= 2) return { tone: "amber" as const, label: "Turnover élevé", detail: "Vérifier loyer, qualité du logement ou profil locataire." };
  if (row.occupancyRate12m >= 95) return { tone: "emerald" as const, label: "Stable", detail: "Occupation solide sur 12 mois." };
  if (row.vacancyDays12m >= 30) return { tone: "amber" as const, label: "Vacance notable", detail: "Revoir délai de relocation et attractivité." };
  return { tone: "sky" as const, label: "Correct", detail: "Suivi normal du bien." };
}

export function SectionBiens({ userId, properties, propertyLots, leases, tenants, photos, onRefresh, deepLink, onNavigateDeep }: Props) {
  const { loading: permissionsLoading, maxActiveProperties } = usePermissions();
  const safeProperties = Array.isArray(properties) ? properties : [];
  const safePropertyLots = Array.isArray(propertyLots) ? propertyLots : [];
  const safeLeases = Array.isArray(leases) ? leases : [];
  const safeTenants = Array.isArray(tenants) ? tenants : [];
  const safePhotos = Array.isArray(photos) ? photos : [];

  // Lots actifs groupés par bien — un immeuble sans lot configuré se comporte comme
  // un bien simple (une seule "unité" = le bien), donc aucune régression possible.
  const activeLotsByProperty = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const lot of safePropertyLots) {
      if (String(lot?.status || "active").toLowerCase() === "archived") continue;
      const pid = lot?.property_id;
      if (!pid) continue;
      if (!m.has(pid)) m.set(pid, []);
      m.get(pid)!.push(lot);
    }
    for (const arr of m.values()) arr.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    return m;
  }, [safePropertyLots]);

  const [expandedId, setExpandedId] = useState<string | null>(null); // "__create__" ou propertyId

  // Sans ce verrou, le geste de scroll tactile sur mobile passe à travers la
  // modale (pourtant scrollable) et fait défiler la page en arrière-plan à la
  // place — la modale paraît alors tronquée sans moyen d'atteindre le bouton
  // "Créer le bien" en bas du formulaire.
  useEffect(() => {
    if (!expandedId) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [expandedId]);

  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [uploadPhotoProgress, setUploadPhotoProgress] = useState<number | null>(null);
  // Erreurs de validation par champ, indexées par formId ("create" ou propertyId)
  const [fieldErrors, setFieldErrors] = useState<
    Record<string, { label?: string; address_line1?: string; surface_m2?: string; rooms?: string; energy_value?: string }>
  >({});

  const photosByProperty = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const ph of safePhotos) {
      const pid = ph?.property_id;
      if (!pid) continue;
      if (!m.has(pid)) m.set(pid, []);
      m.get(pid)!.push(ph);
    }
    return m;
  }, [safePhotos]);

  const { actifs, archives } = useMemo(() => {
    const a = safeProperties.filter((p) => !isArchived(p));
    const ar = safeProperties.filter((p) => isArchived(p));
    return { actifs: a, archives: ar };
  }, [safeProperties]);

  const tenantById = useMemo(() => {
    const m = new Map<string, any>();
    for (const tenant of safeTenants) {
      if (tenant?.id) m.set(tenant.id, tenant);
    }
    return m;
  }, [safeTenants]);

  const parcStats = useMemo(() => {
    const now = new Date();
    const windowEnd = addDays(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 1);
    const windowStart = addDays(windowEnd, -365);
    const windowDays = Math.max(1, daysBetween(windowStart, windowEnd));

    // Une "unité" = un lot pour un immeuble qui en a, sinon le bien lui-même — pour
    // qu'un immeuble à plusieurs lots compte plusieurs occupations distinctes au lieu
    // de se réduire à un seul bail (comme un bien simple, qui garde exactement le
    // même calcul qu'avant : une unité = le bien).
    type Unit = { unitId: string; property: any; lot: any | null; leases: any[] };
    const units: Unit[] = [];
    for (const property of actifs) {
      const lots = property?.type === "building" ? activeLotsByProperty.get(property.id) || [] : [];
      if (lots.length > 0) {
        for (const lot of lots) {
          units.push({ unitId: lot.id, property, lot, leases: safeLeases.filter((lease) => lease?.lot_id === lot.id) });
        }
      } else {
        units.push({ unitId: property.id, property, lot: null, leases: safeLeases.filter((lease) => lease?.property_id === property?.id) });
      }
    }

    const rows = units.map(({ unitId, property, lot, leases: propertyLeases }) => {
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
      const currentLease =
        propertyLeases
          .filter((lease) => isLeaseCurrent(lease, now))
          .sort((a, b) => (normalizeDate(b?.start_date)?.getTime() || 0) - (normalizeDate(a?.start_date)?.getTime() || 0))[0] || null;
      const currentTenant = currentLease ? tenantById.get(currentLease.tenant_id) : null;
      const occupiedDays12m = occupancyDaysForWindow(propertyLeases, analysisStart, windowEnd);
      const vacancyDays12m = Math.max(0, analysisDays - occupiedDays12m);
      const turnover12m = propertyLeases.filter((lease) => {
        const start = normalizeDate(lease?.start_date);
        return start && start.getTime() >= windowStart.getTime() && start.getTime() < windowEnd.getTime() && isLeaseUsable(lease);
      }).length;
      const currentStart = normalizeDate(currentLease?.start_date);
      const currentTenantDays = currentStart ? daysBetween(currentStart, now) : null;

      return {
        unitId,
        property,
        lot,
        currentLease,
        currentTenant,
        currentTenantDays,
        analysisDays,
        analysisStart,
        occupiedDays12m,
        vacancyDays12m,
        occupancyRate12m: (occupiedDays12m / analysisDays) * 100,
        turnover12m,
      };
    });

    const totalWindowDays = Math.max(1, rows.reduce((sum, row) => sum + row.analysisDays, 0));
    const totalOccupiedDays = rows.reduce((sum, row) => sum + row.occupiedDays12m, 0);
    const occupiedNow = rows.filter((row) => row.currentLease).length;
    const currentDurations = rows.map((row) => row.currentTenantDays).filter((days): days is number => days != null);
    const averageCurrentTenantDays = currentDurations.length
      ? Math.round(currentDurations.reduce((sum, days) => sum + days, 0) / currentDurations.length)
      : null;

    return {
      rows,
      occupiedNow,
      averageCurrentTenantDays,
      occupancyRate12m: rows.length ? (totalOccupiedDays / totalWindowDays) * 100 : 0,
      averageVacancyDays12m: rows.length ? Math.round(rows.reduce((sum, row) => sum + row.vacancyDays12m, 0) / rows.length) : 0,
      turnover12m: rows.reduce((sum, row) => sum + row.turnover12m, 0),
      vacantNow: rows.filter((row) => !row.currentLease).length,
      attentionCount: rows.filter((row) => !row.currentLease || row.turnover12m >= 2 || row.vacancyDays12m >= 30).length,
    };
  }, [actifs, safeLeases, tenantById, activeLotsByProperty]);
  const activePropertyCount = actifs.length;
  const activePropertyLimit = permissionsLoading ? FREE_PROPERTY_LIMIT : Math.max(maxActiveProperties, FREE_PROPERTY_LIMIT);
  const hasFreeLimit = activePropertyLimit === FREE_PROPERTY_LIMIT;
  const freeLimitReached = activePropertyCount >= activePropertyLimit;
  const upgradeMessage =
    activePropertyLimit === FREE_PROPERTY_LIMIT
      ? "L’offre gratuite inclut 1 logement actif. Pour ajouter ou restaurer un 2e logement, vous devez souscrire à un abonnement."
      : `Votre abonnement permet ${activePropertyLimit} logements actifs. Passez à l’offre supérieure pour en ajouter davantage.`;

  const [createForm, setCreateForm] = useState(EMPTY);
  const [editForms, setEditForms] = useState<Record<string, typeof EMPTY>>({});
  const [highlightCreate, setHighlightCreate] = useState(false);
  const [highlightDelegation, setHighlightDelegation] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [archiveBlockedId, setArchiveBlockedId] = useState<string | null>(null);
  const [occupancyOpen, setOccupancyOpen] = useState(false);

  // Historique par bien (phase 1, lecture seule) — chargé à la demande à
  // l'ouverture du modal, pas pour tout le parc au chargement de la page.
  // Un panneau latéral plutôt qu'un modal centré : un historique peut être
  // long, et un modal centré devient vite peu pratique à faire défiler. Le
  // panneau prend toute la hauteur de l'écran, avec un en-tête fixe et une
  // liste qui défile en dessous.
  type HistoryEvent = {
    date: string;
    tone: "good" | "warn" | "idle";
    text: string;
    source: "lease" | "payment" | "reminder" | "finance" | "event" | "inventory";
    receiptId?: string;
    eventId?: string;
    description?: string;
    status?: string;
    attachments?: { id: string; fileName: string; mimeType: string | null }[];
    kind?: string;
    title?: string;
    transactionId?: string;
    reportId?: string;
  };
  const EVENT_STATUS_STEPS: { value: string; label: string }[] = [
    { value: "ouvert", label: "Ouvert" },
    { value: "en_cours", label: "En cours" },
    { value: "ferme", label: "Fermé" },
  ];
  const EVENT_STATUS_BADGE: Record<string, string> = {
    ouvert: "bg-violet-100 text-violet-700",
    en_cours: "bg-amber-100 text-amber-700",
    ferme: "bg-emerald-100 text-emerald-700",
  };
  const [historyPanel, setHistoryPanel] = useState<{ propertyId: string; lotId: string | null; label: string } | null>(null);
  const [historyPanelVisible, setHistoryPanelVisible] = useState(false);
  const [historyById, setHistoryById] = useState<Map<string, HistoryEvent[] | "loading" | "error">>(new Map());
  const [receiptDownload, setReceiptDownload] = useState<Map<string, "loading" | "error">>(new Map());
  const [inventoryDownload, setInventoryDownload] = useState<Map<string, "loading" | "error">>(new Map());
  const [updatingEventStatusId, setUpdatingEventStatusId] = useState<string | null>(null);
  const [attachmentUploadingEventId, setAttachmentUploadingEventId] = useState<string | null>(null);
  const [attachmentDownload, setAttachmentDownload] = useState<Map<string, "loading" | "error">>(new Map());
  const [attachmentError, setAttachmentError] = useState<Map<string, string>>(new Map());

  const fetchHistory = async (propertyId: string, lotId: string | null): Promise<HistoryEvent[] | "error"> => {
    const key = lotId || propertyId;
    setHistoryById((prev) => new Map(prev).set(key, "loading"));
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const params = new URLSearchParams({ propertyId });
      if (lotId) params.set("lotId", lotId);
      const resp = await fetch(`/api/landlord/property-history?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Erreur de chargement.");
      const events: HistoryEvent[] = json.events || [];
      setHistoryById((prev) => new Map(prev).set(key, events));
      return events;
    } catch (e: any) {
      setHistoryById((prev) => new Map(prev).set(key, "error"));
      return "error";
    }
  };

  const openHistoryPanel = (propertyId: string, lotId: string | null, label: string) => {
    setHistoryPanel({ propertyId, lotId, label });
    requestAnimationFrame(() => setHistoryPanelVisible(true));
    // Toujours recharger, jamais servir le cache tel quel : un événement a pu
    // être déclaré depuis un autre point d'entrée (pastille flottante du
    // cockpit, Loky) qui n'a aucun moyen d'invalider ce cache-ci — le servir
    // sans réseau montrait une liste obsolète à la réouverture du panneau.
    fetchHistory(propertyId, lotId);
  };

  const closeHistoryPanel = () => {
    setHistoryPanelVisible(false);
    window.setTimeout(() => setHistoryPanel(null), 250);
    closeEventForm();
  };

  const EVENT_KIND_OPTIONS: { value: string; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { value: "sinistre", label: "Sinistre", icon: ExclamationTriangleIcon },
    { value: "reparation", label: "Réparation", icon: WrenchScrewdriverIcon },
    { value: "entretien", label: "Entretien", icon: SparklesIcon },
    { value: "autre", label: "Autre", icon: EllipsisHorizontalCircleIcon },
  ];
  const [eventFormOpen, setEventFormOpen] = useState(false);
  const [eventForm, setEventForm] = useState({
    kind: "entretien",
    title: "",
    description: "",
    occurredAt: new Date().toISOString().slice(0, 10),
    transactionId: "",
  });
  const [eventFormFile, setEventFormFile] = useState<File | null>(null);
  const [eventFormSubmitting, setEventFormSubmitting] = useState(false);
  const [eventFormError, setEventFormError] = useState<string | null>(null);
  const [propertyTransactions, setPropertyTransactions] = useState<
    Map<string, { id: string; label: string | null; category: string | null; amount: number | null }[] | "loading" | "error">
  >(new Map());
  const [deletingEventId, setDeletingEventId] = useState<string | null>(null);

  const openEventForm = () => {
    if (!historyPanel) return;
    setEventForm({ kind: "entretien", title: "", description: "", occurredAt: new Date().toISOString().slice(0, 10), transactionId: "" });
    setEventFormFile(null);
    setEventFormError(null);
    setEventFormOpen(true);
    const propertyId = historyPanel.propertyId;
    if (propertyTransactions.has(propertyId)) return;
    setPropertyTransactions((prev) => new Map(prev).set(propertyId, "loading"));
    (async () => {
      try {
        if (!supabase) throw new Error("Supabase non initialisé.");
        const { data, error } = await supabase
          .from("transactions")
          .select("id, label, category, amount")
          .eq("user_id", userId)
          .eq("property_id", propertyId)
          .order("occurred_at", { ascending: false })
          .limit(50);
        if (error) throw error;
        setPropertyTransactions((prev) => new Map(prev).set(propertyId, data || []));
      } catch {
        setPropertyTransactions((prev) => new Map(prev).set(propertyId, "error"));
      }
    })();
  };

  const closeEventForm = () => {
    setEventFormOpen(false);
    setEventFormFile(null);
    setEventFormError(null);
  };

  const submitEventForm = async () => {
    if (!historyPanel) return;
    const title = eventForm.title.trim();
    if (!title) {
      setEventFormError("Titre requis.");
      return;
    }
    setEventFormSubmitting(true);
    setEventFormError(null);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch("/api/landlord/property-events", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          propertyId: historyPanel.propertyId,
          lotId: historyPanel.lotId,
          kind: eventForm.kind,
          title,
          description: eventForm.description.trim() || null,
          occurredAt: eventForm.occurredAt,
          transactionId: eventForm.transactionId || null,
        }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Erreur lors de l'enregistrement.");
      setEventFormOpen(false);
      // La pièce jointe éventuelle est envoyée juste après la création, avec
      // l'id qui vient d'être attribué — pas d'étape intermédiaire visible
      // pour l'utilisateur, uploadEventAttachment() rafraîchit déjà l'historique.
      if (eventFormFile && json?.id) {
        await uploadEventAttachment(json.id, eventFormFile);
        setEventFormFile(null);
      } else {
        await fetchHistory(historyPanel.propertyId, historyPanel.lotId);
      }
    } catch (e: any) {
      setEventFormError(e?.message || "Erreur lors de l'enregistrement.");
    } finally {
      setEventFormSubmitting(false);
    }
  };

  const updateEventStatus = async (eventId: string, status: string) => {
    if (!historyPanel) return;
    setUpdatingEventStatusId(eventId);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch(`/api/landlord/property-events?id=${encodeURIComponent(eventId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Mise à jour impossible.");
      await fetchHistory(historyPanel.propertyId, historyPanel.lotId);
    } catch (e: any) {
      window.alert(e?.message || "Mise à jour impossible.");
    } finally {
      setUpdatingEventStatusId(null);
    }
  };

  const uploadEventAttachment = async (eventId: string, file: File) => {
    if (!historyPanel) return;
    setAttachmentError((prev) => {
      const next = new Map(prev);
      next.delete(eventId);
      return next;
    });
    if (file.size > 10 * 1024 * 1024) {
      setAttachmentError((prev) => new Map(prev).set(eventId, "Fichier > 10 Mo refusé."));
      return;
    }
    setAttachmentUploadingEventId(eventId);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      if (!userId) throw new Error("userId manquant.");
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) throw new Error("Session expirée.");
      const safeName = file.name.replace(/[^\w.\-]+/g, "_");
      const path = `${userId}/${eventId}/${Date.now()}-${safeName}`;
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
      const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
      await xhrUploadDirect(supabaseUrl, "property-event-documents", path, accessToken, anonKey, file, () => {}, false);
      const { error: insErr } = await supabase.from("property_event_documents").insert({
        user_id: userId,
        event_id: eventId,
        storage_bucket: "property-event-documents",
        storage_path: path,
        file_name: file.name,
        mime_type: file.type || null,
        size_bytes: file.size,
      });
      if (insErr) throw insErr;
      await fetchHistory(historyPanel.propertyId, historyPanel.lotId);
    } catch (e: any) {
      setAttachmentError((prev) => new Map(prev).set(eventId, e?.message || "Erreur d'envoi."));
    } finally {
      setAttachmentUploadingEventId(null);
    }
  };

  const downloadEventAttachment = async (documentId: string) => {
    setAttachmentDownload((prev) => new Map(prev).set(documentId, "loading"));
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch("/api/landlord/property-event-document-url", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ documentId }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok || !json?.signedUrl) throw new Error(json?.error || "Téléchargement impossible.");
      window.open(json.signedUrl, "_blank", "noopener,noreferrer");
      setAttachmentDownload((prev) => {
        const next = new Map(prev);
        next.delete(documentId);
        return next;
      });
    } catch (e: any) {
      setAttachmentDownload((prev) => new Map(prev).set(documentId, "error"));
    }
  };

  const deleteEventAttachment = async (documentId: string) => {
    if (!historyPanel) return;
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch(`/api/landlord/property-event-document-url?documentId=${encodeURIComponent(documentId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Suppression impossible.");
      await fetchHistory(historyPanel.propertyId, historyPanel.lotId);
    } catch (e: any) {
      window.alert(e?.message || "Suppression impossible.");
    }
  };

  // Édition d'un événement : cliquer la ligne dans le fil ouvre cette popup
  // plutôt que d'éditer en ligne (retour direct : "je veux que ça m'ouvre une
  // popup"). Le statut et les pièces jointes restent gérés par les mêmes
  // fonctions que la vue en ligne (updateEventStatus/uploadEventAttachment/...),
  // donc leurs changements sont immédiatement reflétés sans étape propre à la
  // popup — seuls kind/titre/description/date/lien Finance passent par un vrai
  // brouillon (editForm) tant que "Enregistrer" n'a pas été cliqué.
  const [editingEvent, setEditingEvent] = useState<HistoryEvent | null>(null);
  const [editForm, setEditForm] = useState({ kind: "entretien", title: "", description: "", occurredAt: "", transactionId: "" });
  const [editFormSubmitting, setEditFormSubmitting] = useState(false);
  const [editFormError, setEditFormError] = useState<string | null>(null);

  const openEditEventModal = (ev: HistoryEvent) => {
    if (!ev.eventId || !historyPanel) return;
    setEditingEvent(ev);
    setEditForm({
      kind: ev.kind || "autre",
      title: ev.title || "",
      description: ev.description || "",
      occurredAt: ev.date,
      transactionId: ev.transactionId || "",
    });
    setEditFormError(null);
    const propertyId = historyPanel.propertyId;
    if (propertyTransactions.has(propertyId)) return;
    setPropertyTransactions((prev) => new Map(prev).set(propertyId, "loading"));
    (async () => {
      try {
        if (!supabase) throw new Error("Supabase non initialisé.");
        const { data, error } = await supabase
          .from("transactions")
          .select("id, label, category, amount")
          .eq("user_id", userId)
          .eq("property_id", propertyId)
          .order("occurred_at", { ascending: false })
          .limit(50);
        if (error) throw error;
        setPropertyTransactions((prev) => new Map(prev).set(propertyId, data || []));
      } catch {
        setPropertyTransactions((prev) => new Map(prev).set(propertyId, "error"));
      }
    })();
  };

  const closeEditEventModal = () => {
    setEditingEvent(null);
    setEditFormError(null);
  };

  const submitEditEvent = async () => {
    if (!editingEvent?.eventId || !historyPanel) return;
    const title = editForm.title.trim();
    if (!title) {
      setEditFormError("Titre requis.");
      return;
    }
    setEditFormSubmitting(true);
    setEditFormError(null);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch(`/api/landlord/property-events?id=${encodeURIComponent(editingEvent.eventId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          kind: editForm.kind,
          title,
          description: editForm.description.trim() || null,
          occurredAt: editForm.occurredAt,
          transactionId: editForm.transactionId || null,
        }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Mise à jour impossible.");
      await fetchHistory(historyPanel.propertyId, historyPanel.lotId);
      setEditingEvent(null);
    } catch (e: any) {
      setEditFormError(e?.message || "Mise à jour impossible.");
    } finally {
      setEditFormSubmitting(false);
    }
  };

  const deleteEvent = async (eventId: string) => {
    if (!historyPanel) return;
    setDeletingEventId(eventId);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch(`/api/landlord/property-events?id=${encodeURIComponent(eventId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Suppression impossible.");
      await fetchHistory(historyPanel.propertyId, historyPanel.lotId);
    } catch (e: any) {
      window.alert(e?.message || "Suppression impossible.");
    } finally {
      setDeletingEventId(null);
    }
  };

  const downloadReceipt = async (receiptId: string) => {
    setReceiptDownload((prev) => new Map(prev).set(receiptId, "loading"));
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch("/api/receipts/signed-url", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ receiptId, download: true }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok || !json?.signedUrl) throw new Error(json?.error || "Téléchargement impossible.");
      window.open(json.signedUrl, "_blank", "noopener,noreferrer");
      setReceiptDownload((prev) => {
        const next = new Map(prev);
        next.delete(receiptId);
        return next;
      });
    } catch (e: any) {
      setReceiptDownload((prev) => new Map(prev).set(receiptId, "error"));
    }
  };

  const HISTORY_SOURCE_META: Record<HistoryEvent["source"], { icon: any; bg: string; text: string }> = {
    lease: { icon: KeyIcon, bg: "bg-indigo-50", text: "text-indigo-600" },
    payment: { icon: BanknotesIcon, bg: "bg-emerald-50", text: "text-emerald-600" },
    reminder: { icon: BellAlertIcon, bg: "bg-amber-50", text: "text-amber-600" },
    finance: { icon: DocumentTextIcon, bg: "bg-sky-50", text: "text-sky-600" },
    event: { icon: WrenchScrewdriverIcon, bg: "bg-violet-50", text: "text-violet-600" },
    inventory: { icon: CheckBadgeIcon, bg: "bg-teal-50", text: "text-teal-600" },
  };

  const downloadInventoryPdf = async (reportId: string) => {
    setInventoryDownload((prev) => new Map(prev).set(reportId, "loading"));
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée.");
      const resp = await fetch(`/api/inventory/pdf-url?reportId=${encodeURIComponent(reportId)}&userId=${encodeURIComponent(userId)}&download=1`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok || !json?.signedUrl) throw new Error(json?.error || "Téléchargement impossible.");
      window.open(json.signedUrl, "_blank", "noopener,noreferrer");
      setInventoryDownload((prev) => {
        const next = new Map(prev);
        next.delete(reportId);
        return next;
      });
    } catch (e: any) {
      setInventoryDownload((prev) => new Map(prev).set(reportId, "error"));
    }
  };

  useEffect(() => {
    if (!deepLink?.openCreate) return;
    setExpandedId(CREATE_ID);
    setHighlightCreate(true);
    setTimeout(() => {
      document.getElementById("biens-create-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
    setTimeout(() => setHighlightCreate(false), 2500);
  }, [deepLink]);

  useEffect(() => {
    if (!deepLink?.propertyId) return;
    const p = safeProperties.find((x) => x?.id === deepLink.propertyId);
    if (!p) return;
    // Lien profond depuis la carte "Suivi" de l'accueil (dossier événement
    // ouvert) : ouvre directement le panneau historique de ce bien puis
    // l'édition du dossier concerné, plutôt que la fiche du bien — il faut
    // attendre la réponse de fetchHistory (pas se fier à historyById, qui ne
    // serait pas encore à jour dans cette fermeture) pour retrouver
    // l'événement par son id avant de pouvoir ouvrir sa popup d'édition.
    if (deepLink.openPropertyEventId) {
      const lotId = deepLink.lotId || null;
      setHistoryPanel({ propertyId: p.id, lotId, label: p.label || "Bien" });
      requestAnimationFrame(() => setHistoryPanelVisible(true));
      (async () => {
        const events = await fetchHistory(p.id, lotId);
        if (Array.isArray(events)) {
          const ev = events.find((e) => e.eventId === deepLink.openPropertyEventId);
          if (ev) openEditEventModal(ev);
        }
      })();
      return;
    }
    openPropertyModal(p);
    if (deepLink.highlightDelegation) {
      setTimeout(() => {
        document.getElementById("biens-delegation-section")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 80);
      setHighlightDelegation(true);
      setTimeout(() => setHighlightDelegation(false), 2500);
    }
  }, [deepLink]);

  const validate = (f: typeof EMPTY, formId: string): boolean => {
    const label = (f.label || "").trim();
    const addr1 = (f.address_line1 || "").trim();
    const errors: { label?: string; address_line1?: string; surface_m2?: string; rooms?: string; energy_value?: string } = {};
    if (!label) errors.label = "Champ obligatoire";
    if (!addr1) errors.address_line1 = "Champ obligatoire";

    const surface = f.surface_m2 ? toNumOrNull(f.surface_m2) : null;
    if (f.surface_m2 && (surface == null || surface <= 0)) {
      errors.surface_m2 = "Surface invalide.";
    } else if (surface != null && surface > 100000) {
      errors.surface_m2 = "Surface irréaliste.";
    }

    const rooms = f.rooms ? toNumOrNull(f.rooms) : null;
    if (f.rooms && (rooms == null || rooms < 0)) {
      errors.rooms = "Ne peut pas être négatif.";
    } else if (rooms != null && rooms > 200) {
      errors.rooms = "Nombre de pièces irréaliste.";
    }

    const energyValue = f.energy_value ? toNumOrNull(f.energy_value) : null;
    if (f.energy_value && (energyValue == null || energyValue < 0)) {
      errors.energy_value = "Ne peut pas être négatif.";
    } else if (energyValue != null && energyValue > 2000) {
      errors.energy_value = "Valeur DPE irréaliste (kWh/m²/an).";
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, [formId]: errors }));
      return false;
    }
    setFieldErrors((prev) => { const next = { ...prev }; delete next[formId]; return next; });
    return true;
  };

  const safeRefresh = async () => {
    try {
      await onRefresh?.();
    } catch (e) {
      console.error("[SectionBiens] onRefresh error:", e);
    }
  };

  const hydrateEditForm = (p: any) => {
    if (!p?.id) return;

    setEditForms((prev) => {
      if (prev[p.id]) return prev;

      return {
        ...prev,
        [p.id]: {
          ...EMPTY,
          ...p,
          id: p.id,
          label: p.label ?? "",
          address_line1: p.address_line1 ?? "",
          postal_code: p.postal_code ?? "",
          city: p.city ?? "",
          description: p.description ?? "",
          surface_m2: p.surface_m2 != null ? String(p.surface_m2) : "",
          rooms: p.rooms != null ? String(p.rooms) : "",
          energy_class: p.energy_class ?? "",
          energy_value: p.energy_value != null ? String(p.energy_value) : "",
          ghg_class: p.ghg_class ?? "",
          delegated_services: Array.isArray(p.delegated_services) ? p.delegated_services : [],
          delegation_agency_name: p.delegation_agency_name ?? "",
        },
      };
    });
  };

  // hydrate quand on ouvre une row bien
  useEffect(() => {
    if (!expandedId || expandedId === CREATE_ID) return;
    const p = safeProperties.find((x) => x?.id === expandedId);
    if (!p) return;
    hydrateEditForm(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandedId]);

  const saveProperty = async (propertyId?: string) => {
    if (!userId) {
      setErr("userId manquant.");
      return;
    }

    setSaving(true);
    setErr(null);
    setOk(null);

    try {
      if (!supabase) throw new Error("Supabase non initialisé (env manquantes ?).");

      const isEdit = !!propertyId;
      if (!isEdit && freeLimitReached) throw new Error(upgradeMessage);

      const form = isEdit ? editForms[propertyId!] : createForm;
      if (!form) throw new Error("Formulaire introuvable.");

      const formId = propertyId || "create";
      if (!validate(form, formId)) return;

      const selectedIsArchived = isEdit ? isArchived(safeProperties.find((p) => p?.id === propertyId)) : false;

      const payload = {
        user_id: userId,
        type: form.type,
        label: (form.label || "").trim(),
        address_line1: (form.address_line1 || "").trim(),
        postal_code: (form.postal_code || "").trim() || null,
        city: (form.city || "").trim() || null,
        insee_code: (form.insee_code || "").trim() || null,
        description: (form.description || "").trim() || null,
        surface_m2: form.surface_m2 ? toNumOrNull(form.surface_m2) : null,
        rooms: form.rooms ? toNumOrNull(form.rooms) : null,
        energy_class: (form.energy_class || "").trim() || null,
        energy_value: form.energy_value ? toNumOrNull(form.energy_value) : null,
        ghg_class: (form.ghg_class || "").trim() || null,
        delegated_services: Array.isArray(form.delegated_services) ? form.delegated_services : [],
        delegation_agency_name: (form.delegation_agency_name || "").trim() || null,
        status: isEdit ? (selectedIsArchived ? "archived" : "active") : "active",
      };

      let newPropertyId: string | null = null;

      if (isEdit) {
        const { error } = await supabase.from("properties").update(payload).eq("id", propertyId).eq("user_id", userId);
        if (error) throw error;
        closePropertyModal();
        setOk("Bien mis à jour ✅");
      } else {
        const { data, error } = await supabase.from("properties").insert(payload).select("id").single();
        if (error) throw error;

        newPropertyId = (data as any)?.id ?? null;

        // Les lots saisis avant que l'immeuble n'existe (formulaire de création)
        // sont insérés d'un coup ici, une fois le bien créé — c'est ce qui évite
        // à l'utilisateur de valider une première fois puis de tout re-saisir.
        if (newPropertyId && pendingLots.length > 0) {
          const { error: lotsError } = await supabase.from("property_lots").insert(
            pendingLots.map((lot, index) => ({
              property_id: newPropertyId,
              user_id: userId,
              label: lot.label,
              surface_m2: lot.surface_m2,
              rooms: lot.rooms,
              energy_class: lot.energy_class,
              ghg_class: lot.ghg_class,
              energy_value: lot.energy_value,
              description: lot.description,
              sort_order: index,
            }))
          );
          if (lotsError) throw lotsError;
          setPendingLots([]);
        }

        closePropertyModal();
        setOk("Bien créé ✅");
      }

      await safeRefresh();
    } catch (e: any) {
      console.error("[saveProperty] error:", e);
      setErr(e?.message || "Erreur lors de l’enregistrement.");
    } finally {
      setSaving(false);
    }
  };

  const archive = async (id: string) => {
    setErr(null);
    setOk(null);

    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      if (!userId) throw new Error("userId manquant.");

      const { error } = await supabase
        .from("properties")
        .update({ status: "archived" })
        .eq("id", id)
        .eq("user_id", userId);
      if (error) throw error;

      setOk("Bien archivé ✅");
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Impossible d’archiver ce bien.");
    }
  };

  const restore = async (id: string) => {
    setErr(null);
    setOk(null);

    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      if (!userId) throw new Error("userId manquant.");
      if (freeLimitReached) throw new Error(upgradeMessage);

      const { error } = await supabase
        .from("properties")
        .update({ status: "active" })
        .eq("id", id)
        .eq("user_id", userId);
      if (error) throw error;

      setOk("Bien restauré ✅");
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Impossible de restaurer ce bien.");
    }
  };

  const hasAnyLeaseForProperty = (propertyId: string) =>
    safeLeases.some((l) => l?.property_id === propertyId);

  const hasActiveLeaseForProperty = (propertyId: string) =>
    safeLeases.some((l) => l?.property_id === propertyId && String(l?.status || "").toLowerCase() === "active");

  const activeTenantNameForProperty = (propertyId: string) => {
    const lease = safeLeases.find((l) => l?.property_id === propertyId && String(l?.status || "").toLowerCase() === "active");
    const tenant = lease ? safeTenants.find((t) => t?.id === lease.tenant_id) : null;
    if (!tenant) return null;
    return tenant.full_name || [tenant.first_name, tenant.last_name].filter(Boolean).join(" ") || null;
  };

  const remove = async (id: string) => {
    if (hasAnyLeaseForProperty(id)) {
      setErr("Suppression impossible : ce bien a un historique de bail. Archivez-le pour le masquer des vues actives — les données (quittances, comptabilité) sont conservées.");
      return;
    }

    setErr(null);
    setOk(null);

    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      if (!userId) throw new Error("userId manquant.");

      await supabase.from("property_finance").delete().eq("property_id", id).eq("user_id", userId);
      await supabase.from("property_inventory_items").delete().eq("property_id", id).eq("user_id", userId);

      const { error } = await supabase.from("properties").delete().eq("id", id).eq("user_id", userId);
      if (error) throw error;

      setOk("Bien supprimé ✅");
      if (expandedId === id) setExpandedId(null);
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Suppression impossible.");
    }
  };

  const uploadPhoto = async (file: File, propertyId: string) => {
    setErr(null);
    setOk(null);

    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      if (!userId) throw new Error("userId manquant.");

      if (file.size > 2 * 1024 * 1024) throw new Error("Image > 2 Mo refusée.");

      const safeName = file.name.replace(/[^\w.\-]+/g, "_");
      const path = `${userId}/${propertyId}/${Date.now()}-${safeName}`;

      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData.session?.access_token;
      if (!accessToken) throw new Error("Session expirée.");

      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
      const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

      setUploadPhotoProgress(0);
      await xhrUploadDirect(supabaseUrl, "property-photos", path, accessToken, anonKey, file, (pct) => setUploadPhotoProgress(pct), false);
      setUploadPhotoProgress(null);

      const { error: insErr } = await supabase.from("property_photos").insert({
        user_id: userId,
        property_id: propertyId,
        storage_bucket: "property-photos",
        storage_path: path,
        original_name: file.name,
        mime_type: file.type || null,
        size_bytes: file.size,
      });
      if (insErr) throw insErr;

      setOk("Photo ajoutée ✅");
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Erreur upload.");
      setUploadPhotoProgress(null);
    }
  };

  const deletePhoto = async (photo: any) => {
    setErr(null);
    setOk(null);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      if (photo.storage_bucket && photo.storage_path) {
        await supabase.storage.from(photo.storage_bucket).remove([photo.storage_path]);
      }
      const { error: delErr } = await supabase.from("property_photos").delete().eq("id", photo.id);
      if (delErr) throw delErr;
      setOk("Photo supprimée ✅");
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Erreur lors de la suppression de la photo.");
    }
  };

  const EMPTY_NEW_LOT = {
    label: "",
    surface_m2: "",
    rooms: "",
    energy_class: "",
    ghg_class: "",
    energy_value: "",
    description: "",
  };
  const [addLotOpenFor, setAddLotOpenFor] = useState<string | null>(null);
  const [newLotForm, setNewLotForm] = useState<Record<string, typeof EMPTY_NEW_LOT>>({});
  const [lotBusyId, setLotBusyId] = useState<string | null>(null);
  const [expandedLotId, setExpandedLotId] = useState<string | null>(null);
  const [lotNumDrafts, setLotNumDrafts] = useState<Record<string, { surface_m2?: string; rooms?: string; energy_value?: string }>>({});

  // Lots saisis pendant la création d'un immeuble, avant que le bien
  // n'existe en base — insérés en une seule fois avec le bien à la
  // validation, pour ne jamais forcer un premier enregistrement juste
  // pour "débloquer" la saisie des lots.
  type PendingLot = {
    id: string;
    label: string;
    surface_m2: number | null;
    rooms: number | null;
    energy_class: string | null;
    ghg_class: string | null;
    energy_value: number | null;
    description: string | null;
  };
  const [pendingLots, setPendingLots] = useState<PendingLot[]>([]);

  // Un lot est un bien à part entière : on lui demande les mêmes caractéristiques
  // qu'un appartement classique (surface, pièces, DPE, GES, description) dès sa
  // création — pas seulement un nom à compléter plus tard.
  const addLot = async (propertyId: string | null) => {
    const key = propertyId || "create";
    const form = newLotForm[key] || EMPTY_NEW_LOT;
    const label = form.label.trim();
    if (!label) return;
    setErr(null);
    setOk(null);

    const lotData = {
      label,
      surface_m2: form.surface_m2 ? toNumOrNull(form.surface_m2) : null,
      rooms: form.rooms ? Math.round(toNumOrNull(form.rooms) ?? 0) : null,
      energy_class: form.energy_class || null,
      ghg_class: form.ghg_class || null,
      energy_value: form.energy_value ? toNumOrNull(form.energy_value) : null,
      description: form.description.trim() || null,
    };

    if (!propertyId) {
      // Le bien n'existe pas encore : mêmes règles de limite de plan que pour un
      // lot ajouté après coup, mais calculées sur les lots déjà saisis localement.
      if (pendingLots.length > 0) {
        const otherUnits = actifs.reduce((sum, p) => {
          const lots = activeLotsByProperty.get(p.id) || [];
          return sum + (lots.length > 0 ? lots.length : 1);
        }, 0);
        if (otherUnits + pendingLots.length + 1 > activePropertyLimit) {
          setErr(upgradeMessage);
          return;
        }
      }
      setPendingLots((prev) => [...prev, { id: `pending-${Date.now()}-${prev.length}`, ...lotData }]);
      setNewLotForm((prev) => ({ ...prev, [key]: EMPTY_NEW_LOT }));
      return;
    }

    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const existing = activeLotsByProperty.get(propertyId) || [];
      // Le 1er lot d'un immeuble ne change rien au total (il remplace juste le bien
      // lui-même comme unité) ; à partir du 2e, chaque lot ajoute une unité de plus —
      // sans ce garde-fou, un immeuble permettrait de contourner la limite du plan.
      if (existing.length > 0) {
        const totalUnits = actifs.reduce((sum, p) => {
          const lots = activeLotsByProperty.get(p.id) || [];
          return sum + (lots.length > 0 ? lots.length : 1);
        }, 0);
        if (totalUnits >= activePropertyLimit) {
          setErr(upgradeMessage);
          return;
        }
      }
      const { error } = await supabase.from("property_lots").insert({
        property_id: propertyId,
        user_id: userId,
        ...lotData,
        sort_order: existing.length,
      });
      if (error) throw error;
      // Le formulaire reste ouvert, vidé, pour enchaîner rapidement l'ajout des
      // lots suivants d'un même immeuble sans avoir à rouvrir le bloc à chaque fois.
      setNewLotForm((prev) => ({ ...prev, [key]: EMPTY_NEW_LOT }));
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Impossible d’ajouter ce lot.");
    }
  };

  const renameLot = async (lotId: string, label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    if (pendingLots.some((l) => l.id === lotId)) {
      setPendingLots((prev) => prev.map((l) => (l.id === lotId ? { ...l, label: trimmed } : l)));
      return;
    }
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { error } = await supabase.from("property_lots").update({ label: trimmed }).eq("id", lotId).eq("user_id", userId);
      if (error) throw error;
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Impossible de renommer ce lot.");
    }
  };

  const updateLot = async (lotId: string, patch: Record<string, any>) => {
    if (pendingLots.some((l) => l.id === lotId)) {
      setPendingLots((prev) => prev.map((l) => (l.id === lotId ? { ...l, ...patch } : l)));
      return;
    }
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { error } = await supabase.from("property_lots").update(patch).eq("id", lotId).eq("user_id", userId);
      if (error) throw error;
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Impossible de mettre à jour ce lot.");
    }
  };

  const removeLot = async (lotId: string) => {
    if (pendingLots.some((l) => l.id === lotId)) {
      setPendingLots((prev) => prev.filter((l) => l.id !== lotId));
      return;
    }
    const hasLease = safeLeases.some((l) => l?.lot_id === lotId);
    if (hasLease) {
      setErr("Suppression impossible : ce lot a un historique de bail. Archivez-le pour le masquer — les données sont conservées.");
      return;
    }
    setLotBusyId(lotId);
    setErr(null);
    setOk(null);
    try {
      if (!supabase) throw new Error("Supabase non initialisé.");
      const { error } = await supabase.from("property_lots").delete().eq("id", lotId).eq("user_id", userId);
      if (error) throw error;
      await safeRefresh();
    } catch (e: any) {
      setErr(e?.message || "Impossible de retirer ce lot.");
    } finally {
      setLotBusyId(null);
    }
  };

  const clearFieldError = (formId: string, field: "label" | "address_line1" | "surface_m2" | "rooms" | "energy_value") => {
    setFieldErrors((prev) => {
      if (!prev[formId]?.[field]) return prev;
      const next = { ...prev, [formId]: { ...prev[formId], [field]: undefined } };
      return next;
    });
  };

  const renderForm = (
    form: typeof EMPTY,
    setForm: (updater: (prev: typeof EMPTY) => typeof EMPTY) => void,
    propertyId?: string | null
  ) => {
    const formId = propertyId || "create";
    const fErr = fieldErrors[formId] ?? {};
    const selectedPhotos = propertyId ? (photosByProperty.get(propertyId) ?? []) : [];
    return (
      <>
        <div className="space-y-1">
          <span className="text-xs text-slate-700">Type de bien</span>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {PROPERTY_TYPES.map((t) => {
              const Icon = t.icon;
              const selected = form.type === t.key;
              // "Immeuble" n'a de sens que si le plan autorise plus d'un logement actif —
              // sinon un compte gratuit pourrait contourner la limite via des lots
              // illimités sur un seul bien. Affiché grisé plutôt que masqué, pour rester
              // découvrable (édition d'un immeuble existant après downgrade : jamais grisé).
              const locked = t.key === "building" && activePropertyLimit <= 1 && !selected;
              return (
                <button
                  key={t.key}
                  type="button"
                  disabled={locked}
                  onClick={() => setForm((s) => ({ ...s, type: t.key }))}
                  title={locked ? "Disponible à partir d'un abonnement payant" : undefined}
                  className={cx(
                    "flex flex-col items-center gap-1.5 rounded-xl border p-3 text-center transition",
                    locked
                      ? "cursor-not-allowed border-slate-200 bg-slate-50 opacity-60"
                      : selected
                      ? "border-[#635bff] bg-indigo-50/60 ring-1 ring-[#635bff]"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  )}
                >
                  <span className={cx("flex h-9 w-9 items-center justify-center rounded-full", locked ? "bg-slate-200 text-slate-400" : cx(t.bg, t.text))}>
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className={cx("text-xs font-medium", locked ? "text-slate-400" : selected ? "text-[#635bff]" : "text-slate-700")}>{t.label}</span>
                  {locked ? <span className="text-[0.6rem] font-semibold text-amber-600">Payant</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3 space-y-1">
          <span className="text-xs text-slate-700">Nom du bien *</span>
          <input
            className={`w-full rounded-xl border px-3 py-2 text-sm bg-white ${fErr.label ? "border-red-400 ring-1 ring-red-300" : "border-slate-300"}`}
            placeholder="Ex : Appartement rue Victor Hugo"
            value={form.label}
            onChange={(e) => { clearFieldError(formId, "label"); setForm((s) => ({ ...s, label: e.target.value })); }}
          />
          {fErr.label ? <p className="text-xs font-medium text-red-600">{fErr.label}</p> : null}
        </div>

        <div className="mt-3 space-y-1">
          <span className="text-xs text-slate-700">Adresse (ligne 1) *</span>
          <AddressAutocomplete
            id={`property_${propertyId || "new"}_address1`}
            hint={false}
            placeholder="Numéro et rue"
            className={`w-full rounded-xl border px-3 py-2 text-sm bg-white ${fErr.address_line1 ? "border-red-400 ring-1 ring-red-300" : "border-slate-300"}`}
            addressLine1={form.address_line1}
            postalCode={form.postal_code}
            city={form.city}
            onAddressLine1Change={(v) => { clearFieldError(formId, "address_line1"); setForm((s) => ({ ...s, address_line1: v })); }}
            onPostalCodeChange={(v) => setForm((s) => ({ ...s, postal_code: v }))}
            onCityChange={(v) => setForm((s) => ({ ...s, city: v }))}
            onInseeCodeChange={(v) => setForm((s) => ({ ...s, insee_code: v }))}
          />
          {fErr.address_line1 ? <p className="text-xs font-medium text-red-600">{fErr.address_line1}</p> : null}
        </div>

        {form.type === "building" ? (
          <p className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600">
            Surface, pièces et DPE se renseignent par lot ci-dessous — un immeuble n’a pas une surface ou un DPE unique représentatif de tous ses logements.
          </p>
        ) : (
          <>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-xs text-slate-700">Surface</span>
                <input
                  className={`w-full rounded-xl border px-3 py-2 text-sm bg-white ${fErr.surface_m2 ? "border-red-400 ring-1 ring-red-300" : "border-slate-300"}`}
                  placeholder="Surface (m²)"
                  value={form.surface_m2}
                  onChange={(e) => { clearFieldError(formId, "surface_m2"); setForm((s) => ({ ...s, surface_m2: e.target.value })); }}
                />
                {fErr.surface_m2 ? <p className="text-xs font-medium text-red-600">{fErr.surface_m2}</p> : null}
              </label>
              <label className="space-y-1">
                <span className="text-xs text-slate-700">Pièces</span>
                <input
                  className={`w-full rounded-xl border px-3 py-2 text-sm bg-white ${fErr.rooms ? "border-red-400 ring-1 ring-red-300" : "border-slate-300"}`}
                  placeholder="Nb. de pièces"
                  value={form.rooms}
                  onChange={(e) => { clearFieldError(formId, "rooms"); setForm((s) => ({ ...s, rooms: e.target.value })); }}
                />
                {fErr.rooms ? <p className="text-xs font-medium text-red-600">{fErr.rooms}</p> : null}
              </label>
              <label className="space-y-1">
                <span className="text-xs text-slate-700">DPE</span>
                <NiceSelect
                  placeholder="Classe (A–G)"
                  value={form.energy_class}
                  onChange={(value) => setForm((s) => ({ ...s, energy_class: value }))}
                  options={DPE_OPTIONS.filter((o) => o !== "").map((o) => ({
                    value: o,
                    label: `Classe ${o}`,
                    subtitle: DPE_RANGES[o],
                    badgeText: o,
                    badgeClassName: DPE_COLORS[o],
                  }))}
                />
              </label>
            </div>

            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <input
                  className={`w-full rounded-xl border px-3 py-2 text-sm bg-white ${fErr.energy_value ? "border-red-400 ring-1 ring-red-300" : "border-slate-300"}`}
                  placeholder="kWh/m²/an"
                  value={form.energy_value}
                  onChange={(e) => { clearFieldError(formId, "energy_value"); setForm((s) => ({ ...s, energy_value: e.target.value })); }}
                />
                {fErr.energy_value ? <p className="text-xs font-medium text-red-600">{fErr.energy_value}</p> : null}
              </div>
              <NiceSelect
                placeholder="GES (A–G)"
                value={form.ghg_class}
                onChange={(value) => setForm((s) => ({ ...s, ghg_class: value }))}
                options={DPE_OPTIONS.filter((o) => o !== "").map((o) => ({
                  value: o,
                  label: `Classe ${o}`,
                  subtitle: GES_RANGES[o],
                  badgeText: o,
                  badgeClassName: GES_COLORS[o],
                }))}
              />
            </div>
          </>
        )}

        <textarea
          className="mt-3 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
          rows={3}
          placeholder="Description (étage, balcon, etc.)"
          value={form.description}
          onChange={(e) => setForm((s) => ({ ...s, description: e.target.value }))}
        />

        {(() => {
          // En création, l'immeuble n'existe pas encore : les lots saisis restent
          // en mémoire (pendingLots) jusqu'à la validation du formulaire.
          const lotsList: any[] = propertyId ? activeLotsByProperty.get(propertyId) || [] : pendingLots;
          return form.type === "building" ? (
          <div className="mt-4 rounded-2xl border border-violet-200 bg-violet-50/50 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900">Lots de cet immeuble</p>
              {badge("emerald", `${lotsList.length} lot(s)`)}
            </div>
            <p className="text-xs text-slate-600">
              {propertyId
                ? "Un crédit et une fiche finance pour tout l’immeuble, mais un bail par lot — chaque lot pourra avoir son propre locataire."
                : "Renseigne tous les lots maintenant : ils seront créés en même temps que l’immeuble, en un seul clic sur « Créer le bien »."}
            </p>

            <div className="space-y-1.5">
              {lotsList.map((lot: any) => {
                const isExpanded = expandedLotId === lot.id;
                const draft = lotNumDrafts[lot.id] || {};
                return (
                  <div key={lot.id} className="rounded-xl border border-slate-200 bg-white">
                    <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <input
                        className="min-w-[8rem] flex-1 border-none bg-transparent text-sm font-medium text-slate-900 focus:outline-none"
                        defaultValue={lot.label}
                        onBlur={(e) => {
                          if (e.target.value.trim() && e.target.value.trim() !== lot.label) renameLot(lot.id, e.target.value);
                        }}
                      />
                      <input
                        className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-700"
                        placeholder="m²"
                        inputMode="decimal"
                        value={draft.surface_m2 ?? (lot.surface_m2 != null ? String(lot.surface_m2) : "")}
                        onChange={(e) => setLotNumDrafts((prev) => ({ ...prev, [lot.id]: { ...prev[lot.id], surface_m2: e.target.value } }))}
                        onBlur={(e) => {
                          setLotNumDrafts((prev) => { const { [lot.id]: _drop, ...rest } = prev; return rest; });
                          const parsed = e.target.value.trim() === "" ? null : toNumOrNull(e.target.value);
                          if (parsed !== (lot.surface_m2 ?? null)) updateLot(lot.id, { surface_m2: parsed });
                        }}
                      />
                      <input
                        className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-xs text-slate-700"
                        placeholder="pièces"
                        inputMode="numeric"
                        value={draft.rooms ?? (lot.rooms != null ? String(lot.rooms) : "")}
                        onChange={(e) => setLotNumDrafts((prev) => ({ ...prev, [lot.id]: { ...prev[lot.id], rooms: e.target.value } }))}
                        onBlur={(e) => {
                          setLotNumDrafts((prev) => { const { [lot.id]: _drop, ...rest } = prev; return rest; });
                          const parsed = e.target.value.trim() === "" ? null : Math.round(toNumOrNull(e.target.value) ?? 0);
                          if (parsed !== (lot.rooms ?? null)) updateLot(lot.id, { rooms: parsed });
                        }}
                      />
                      <div className="w-44 shrink-0">
                        <NiceSelect
                          placeholder="DPE —"
                          value={lot.energy_class || ""}
                          onChange={(value) => updateLot(lot.id, { energy_class: value || null })}
                          options={DPE_OPTIONS.filter((o) => o !== "").map((o) => ({
                            value: o,
                            label: `Classe ${o}`,
                            subtitle: DPE_RANGES[o],
                            badgeText: o,
                            badgeClassName: DPE_COLORS[o],
                          }))}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedLotId(isExpanded ? null : lot.id)}
                        className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
                        aria-label={isExpanded ? "Réduire" : "Plus de détails (GES, DPE)"}
                      >
                        <ChevronDownIcon className={cx("h-4 w-4 transition-transform", isExpanded ? "rotate-180" : "")} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeLot(lot.id)}
                        disabled={lotBusyId === lot.id}
                        className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-50"
                        aria-label={`Retirer ${lot.label}`}
                      >
                        <TrashIcon className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                    {isExpanded ? (
                      <div className="border-t border-slate-100 px-3 py-3 space-y-3">
                        <div className="grid max-w-md gap-3 sm:grid-cols-2">
                          <label className="block space-y-1">
                            <span className="text-xs text-slate-700">GES</span>
                            <NiceSelect
                              placeholder="Classe (A–G)"
                              value={lot.ghg_class || ""}
                              onChange={(value) => updateLot(lot.id, { ghg_class: value || null })}
                              options={DPE_OPTIONS.filter((o) => o !== "").map((o) => ({
                                value: o,
                                label: `Classe ${o}`,
                                subtitle: GES_RANGES[o],
                                badgeText: o,
                                badgeClassName: GES_COLORS[o],
                              }))}
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-xs text-slate-700">kWh/m²/an</span>
                            <input
                              className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-700"
                              inputMode="decimal"
                              value={draft.energy_value ?? (lot.energy_value != null ? String(lot.energy_value) : "")}
                              onChange={(e) => setLotNumDrafts((prev) => ({ ...prev, [lot.id]: { ...prev[lot.id], energy_value: e.target.value } }))}
                              onBlur={(e) => {
                                setLotNumDrafts((prev) => { const { [lot.id]: _drop, ...rest } = prev; return rest; });
                                const parsed = e.target.value.trim() === "" ? null : toNumOrNull(e.target.value);
                                if (parsed !== (lot.energy_value ?? null)) updateLot(lot.id, { energy_value: parsed });
                              }}
                            />
                          </label>
                        </div>
                        <label className="block max-w-md space-y-1">
                          <span className="text-xs text-slate-700">Description (étage, balcon, etc.)</span>
                          <textarea
                            className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-700"
                            rows={2}
                            defaultValue={lot.description || ""}
                            onBlur={(e) => {
                              const value = e.target.value.trim() || null;
                              if (value !== (lot.description || null)) updateLot(lot.id, { description: value });
                            }}
                          />
                        </label>
                        {propertyId ? (
                          <PropertyDpePanel propertyId={propertyId} lotId={lot.id} propertyLabel={lot.label} />
                        ) : (
                          <p className="text-xs text-slate-500">
                            Le DPE pourra être importé une fois l’immeuble créé.
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {addLotOpenFor === formId ? (
              <div className="rounded-xl border-2 border-dashed border-[#635bff]/40 bg-indigo-50/30 p-3 space-y-2">
                <p className="text-xs font-semibold text-slate-700">Nouveau lot — mêmes infos qu’un bien classique, sauf l’adresse (héritée de l’immeuble)</p>
                <input
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  placeholder="Nom du lot * — Ex : Lot 1, Appt 2B, Rez-de-chaussée…"
                  value={newLotForm[formId]?.label ?? ""}
                  onChange={(e) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), label: e.target.value } }))}
                  onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addLot(propertyId ?? null); } }}
                />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <input
                    className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-700"
                    placeholder="Surface (m²)"
                    inputMode="decimal"
                    value={newLotForm[formId]?.surface_m2 ?? ""}
                    onChange={(e) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), surface_m2: e.target.value } }))}
                  />
                  <input
                    className="rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-700"
                    placeholder="Pièces"
                    inputMode="numeric"
                    value={newLotForm[formId]?.rooms ?? ""}
                    onChange={(e) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), rooms: e.target.value } }))}
                  />
                  <NiceSelect
                    placeholder="DPE —"
                    value={newLotForm[formId]?.energy_class ?? ""}
                    onChange={(value) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), energy_class: value } }))}
                    options={DPE_OPTIONS.filter((o) => o !== "").map((o) => ({
                      value: o,
                      label: `Classe ${o}`,
                      subtitle: DPE_RANGES[o],
                      badgeText: o,
                      badgeClassName: DPE_COLORS[o],
                    }))}
                  />
                  <NiceSelect
                    placeholder="GES —"
                    value={newLotForm[formId]?.ghg_class ?? ""}
                    onChange={(value) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), ghg_class: value } }))}
                    options={DPE_OPTIONS.filter((o) => o !== "").map((o) => ({
                      value: o,
                      label: `Classe ${o}`,
                      subtitle: GES_RANGES[o],
                      badgeText: o,
                      badgeClassName: GES_COLORS[o],
                    }))}
                  />
                </div>
                <input
                  className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-700"
                  placeholder="kWh/m²/an"
                  inputMode="decimal"
                  value={newLotForm[formId]?.energy_value ?? ""}
                  onChange={(e) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), energy_value: e.target.value } }))}
                />
                <textarea
                  className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs text-slate-700"
                  rows={2}
                  placeholder="Description (étage, balcon, etc.)"
                  value={newLotForm[formId]?.description ?? ""}
                  onChange={(e) => setNewLotForm((prev) => ({ ...prev, [formId]: { ...(prev[formId] || EMPTY_NEW_LOT), description: e.target.value } }))}
                />
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => addLot(propertyId ?? null)}
                    disabled={!(newLotForm[formId]?.label ?? "").trim()}
                    className="rounded-xl bg-slate-950 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    {propertyId ? "Créer ce lot" : "Ajouter ce lot"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddLotOpenFor(null)}
                    className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Terminer
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => { setAddLotOpenFor(formId); setNewLotForm((prev) => ({ ...prev, [formId]: prev[formId] || EMPTY_NEW_LOT })); }}
                className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-slate-300 bg-white px-3 py-3 text-sm font-semibold text-slate-600 hover:border-[#635bff]/50 hover:bg-indigo-50/40 hover:text-[#635bff]"
              >
                <PlusIcon className="h-4 w-4" aria-hidden="true" />
                Ajouter un lot
              </button>
            )}
          </div>
          ) : null;
        })()}

        {/* ── Gestion de ce bien ── */}
        <div
          id="biens-delegation-section"
          className={cx(
            "mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-3 transition",
            highlightDelegation ? "ring-2 ring-orange-400 ring-offset-2" : ""
          )}
        >
          <div>
            <p className="text-sm font-semibold text-slate-900">Comment ce bien est géré ?</p>
            <p className="mt-0.5 text-xs text-slate-500">Cochez les services pris en charge par un tiers. lokt désactivera les alertes correspondantes pour ce bien.</p>
          </div>
          <input
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            placeholder="Nom de l'agence ou du gestionnaire (optionnel)"
            value={form.delegation_agency_name}
            onChange={(e) => setForm((s) => ({ ...s, delegation_agency_name: e.target.value }))}
          />
          <div className="space-y-2">
            {DELEGATED_SERVICES.map((svc) => {
              const checked = (form.delegated_services || []).includes(svc.key);
              return (
                <label key={svc.key} className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 hover:border-[#635bff]/40 transition">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[#635bff]"
                    checked={checked}
                    onChange={() =>
                      setForm((s) => ({
                        ...s,
                        delegated_services: checked
                          ? (s.delegated_services || []).filter((k) => k !== svc.key)
                          : [...(s.delegated_services || []), svc.key],
                      }))
                    }
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{svc.label}</p>
                    <p className="text-xs text-slate-500">{svc.desc}</p>
                    {checked && (
                      <p className="mt-1 text-xs font-medium text-[#635bff]">
                        → Pris en charge par un tiers, alertes lokt désactivées pour ce service.
                      </p>
                    )}
                  </div>
                </label>
              );
            })}
          </div>
          {(form.delegated_services || []).length > 0 && (
            <p className="text-xs text-[#635bff] font-medium">
              {(form.delegated_services || []).length === DELEGATED_SERVICES.length
                ? "Toutes les alertes liées à ce bien sont désactivées."
                : `${(form.delegated_services || []).length} service(s) délégué(s) — alertes correspondantes désactivées.`}
            </p>
          )}
        </div>

        {propertyId && form.type !== "building" ? <PropertyDpePanel propertyId={propertyId} propertyLabel={form.label} /> : null}

        {propertyId ? (
          <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900">Photos</p>
              {badge("emerald", `${selectedPhotos.length} photo(s)`)}
            </div>
            <div>
              <label className="text-[0.7rem] text-slate-600">Ajouter une photo (2 Mo max)</label>
              <input
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f && propertyId) uploadPhoto(f, propertyId);
                  e.currentTarget.value = "";
                }}
                className="mt-1 block text-xs"
              />
            </div>
            <UploadProgressBar progress={uploadPhotoProgress} className="mt-2" />

            {selectedPhotos.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-2">
                {selectedPhotos.slice(0, 10).map((ph: any) => (
                  <div key={ph.id || ph.storage_path} className="group relative h-16 w-16 shrink-0">
                    <a
                      href={photoUrl(ph) || undefined}
                      target="_blank"
                      rel="noreferrer"
                      className="block h-16 w-16 overflow-hidden rounded-xl border border-slate-200 bg-white"
                      title="Ouvrir"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={photoUrl(ph) || ""} alt="" className="h-full w-full object-cover" />
                    </a>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (window.confirm("Supprimer cette photo ?")) deletePhoto(ph);
                      }}
                      title="Supprimer la photo"
                      aria-label="Supprimer la photo"
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-white shadow-sm opacity-0 transition-opacity group-hover:opacity-100 hover:bg-red-600"
                    >
                      <XMarkIcon className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-600">Aucune photo pour l’instant.</p>
            )}
          </div>
        ) : null}
      </>
    );
  };

  const openPropertyModal = (p: any) => {
    setErr(null);
    setOk(null);
    hydrateEditForm(p);
    setExpandedId(p.id);
  };

  const closePropertyModal = () => {
    setExpandedId(null);
    setCreateForm(EMPTY);
    setPendingLots([]);
    setConfirmDeleteId(null);
    setArchiveBlockedId(null);
    setErr(null);
    setOk(null);
  };

  const renderPropertyTile = (p: any, archived: boolean) => {
    const pPhotos = photosByProperty.get(p.id) ?? [];
    const meta = propertyTypeMeta(p.type);
    const Icon = meta.icon;
    const cover = photoUrl(pPhotos[0]);
    const unitRows = !archived ? parcStats.rows.filter((r) => r.property.id === p.id) : [];
    const isBuilding = p.type === "building" && unitRows.length > 0 && unitRows.some((r) => r.lot);
    const statusRow = unitRows[0] ?? null;
    const tenantName = statusRow?.currentTenant
      ? statusRow.currentTenant.full_name ||
        [statusRow.currentTenant.first_name, statusRow.currentTenant.last_name].filter(Boolean).join(" ") ||
        "Locataire"
      : null;
    const occupiedLots = isBuilding ? unitRows.filter((r) => r.currentLease).length : 0;

    return (
      <button
        key={p.id}
        type="button"
        onClick={() => openPropertyModal(p)}
        className={cx(
          "flex flex-col overflow-hidden rounded-2xl border text-left transition hover:shadow-md",
          archived ? "border-slate-200 bg-white opacity-90" : "border-slate-200 bg-white hover:border-slate-300"
        )}
      >
        <div className="relative h-28 w-full shrink-0">
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover} alt="" className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#6072ff] via-[#4d9cff] to-[#5bcbd5]">
              <Icon className="h-10 w-10 text-white/90" aria-hidden="true" />
            </div>
          )}
          <div
            className={cx(
              "absolute inset-x-0 bottom-0 p-3",
              cover ? "bg-gradient-to-t from-black/70 via-black/20 to-transparent" : "bg-gradient-to-t from-black/25 to-transparent"
            )}
          >
            <div className="flex items-baseline gap-1.5 min-w-0">
              <p className="truncate text-sm font-semibold text-white">{p.label || "Bien"}</p>
              {isNew(p.created_at) && <em className="shrink-0 text-[0.65rem] font-medium text-indigo-200">new</em>}
            </div>
            <p className="truncate text-xs text-white/85">
              {(p.address_line1 || "Adresse manquante") + " • " + (p.city || "—")}
            </p>
          </div>
        </div>

        <div className="flex flex-1 flex-col gap-2 p-4">
          {archived ? (
            <p className="text-sm text-slate-500">Bien archivé</p>
          ) : isBuilding ? (
            <p className="text-sm font-medium text-slate-900">
              {occupiedLots}/{unitRows.length} lot{unitRows.length > 1 ? "s" : ""} occupé{occupiedLots > 1 ? "s" : ""}
            </p>
          ) : tenantName ? (
            <p className="text-sm font-medium text-slate-900">{tenantName} • Bail actif</p>
          ) : (
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-slate-700">Aucun locataire</p>
              <p className="text-xs text-slate-500">Pas de bail enregistré</p>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            {badge(archived ? "amber" : "emerald", archived ? "Archivé" : "Actif")}
            {p.surface_m2 ? badge("slate", `${p.surface_m2} m²`) : null}
            {p.rooms ? badge("slate", `${p.rooms} pièces`) : null}
            {pPhotos.length ? badge("emerald", `${pPhotos.length} photo(s)`) : badge("slate", "0 photo")}
            {p.energy_class ? classPill("DPE", p.energy_class, DPE_COLORS) : null}
            {p.ghg_class ? classPill("GES", p.ghg_class, GES_COLORS) : null}
          </div>

          {/* La carte ne fait que déclencher — le contenu (le fil complet)
              vit dans un vrai modal, pas replié ici. Pour un immeuble
              multi-lots, l'accès par lot se fait depuis "Lecture par bien"
              (panneau Pilotage occupation) plutôt que depuis la tuile, qui
              n'a pas de lot par défaut à cibler. */}
          {!archived && !isBuilding ? (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                openHistoryPanel(p.id, null, p.label || "Bien");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  openHistoryPanel(p.id, null, p.label || "Bien");
                }
              }}
              className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-400 hover:bg-slate-50"
            >
              <ClockIcon className="h-3.5 w-3.5" aria-hidden="true" />
              Voir l'historique des événements
            </span>
          ) : null}

          <span className="mt-auto inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-slate-950 px-4 py-2 text-xs font-semibold text-white">
            Gérer ce bien
          </span>
        </div>
      </button>
    );
  };

  const activeProperty = expandedId && expandedId !== CREATE_ID ? safeProperties.find((x) => x?.id === expandedId) : null;
  const activeForm = activeProperty
    ? editForms[activeProperty.id] ?? {
        ...EMPTY,
        id: activeProperty.id,
        label: activeProperty.label ?? "",
        address_line1: activeProperty.address_line1 ?? "",
        postal_code: activeProperty.postal_code ?? "",
        city: activeProperty.city ?? "",
        insee_code: activeProperty.insee_code ?? "",
        description: activeProperty.description ?? "",
        surface_m2: activeProperty.surface_m2 != null ? String(activeProperty.surface_m2) : "",
        rooms: activeProperty.rooms != null ? String(activeProperty.rooms) : "",
        energy_class: activeProperty.energy_class ?? "",
        energy_value: activeProperty.energy_value != null ? String(activeProperty.energy_value) : "",
        ghg_class: activeProperty.ghg_class ?? "",
        delegated_services: Array.isArray(activeProperty.delegated_services) ? activeProperty.delegated_services : [],
        delegation_agency_name: activeProperty.delegation_agency_name ?? "",
      }
    : null;

  return (
    <div className="rounded-2xl border border-slate-200 bg-white shadow-sm p-5 space-y-5">
      <SectionTitle
        kicker="Biens"
        title="Parc immobilier"
        desc={
          hasFreeLimit
            ? "Renseignez les logements à suivre dans lokt.fr. L’offre gratuite inclut 1 logement actif ; l’ajout d’un 2e logement nécessite un abonnement."
            : `Renseignez les logements à suivre dans lokt.fr. Votre abonnement permet jusqu’à ${activePropertyLimit} logements actifs.`
        }
      />

      {err ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>
      ) : null}
      {ok ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{ok}</div>
      ) : null}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <button
          type="button"
          onClick={() => setOccupancyOpen((v) => !v)}
          className="flex w-full flex-wrap items-center justify-between gap-3 bg-gradient-to-br from-[#6072ff] via-[#4d9cff] to-[#5bcbd5] px-4 py-3 text-left text-white sm:px-5"
        >
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-white/18 shadow-sm backdrop-blur">
              <ChartBarIcon className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="text-sm font-semibold">Pilotage occupation</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-lg font-bold tabular-nums">{pct(parcStats.occupancyRate12m)}</span>
            {badge(occupancyTone(parcStats.occupancyRate12m), occupancyLabel(parcStats.occupancyRate12m))}
            <ChevronDownIcon className={cx("h-4 w-4 transition-transform", occupancyOpen ? "rotate-180" : "")} aria-hidden="true" />
          </div>
        </button>

        {occupancyOpen ? (
          <>
        <div className="grid border-b border-slate-200 bg-slate-50 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              icon: HomeModernIcon,
              label: "Biens occupés",
              value: `${parcStats.occupiedNow}/${actifs.length || 0}`,
              detail: parcStats.vacantNow ? `${parcStats.vacantNow} vacant${parcStats.vacantNow > 1 ? "s" : ""}` : "parc entièrement occupé",
              tone: parcStats.vacantNow ? ("amber" as const) : ("emerald" as const),
            },
            {
              icon: ArrowTrendingUpIcon,
              label: "Turnover",
              value: String(parcStats.turnover12m),
              detail: `entrée${parcStats.turnover12m > 1 ? "s" : ""} locataire / 12 mois`,
              tone: parcStats.turnover12m >= 2 ? ("amber" as const) : ("sky" as const),
            },
            {
              icon: ClockIcon,
              label: "Ancienneté",
              value: durationLabel(parcStats.averageCurrentTenantDays),
              detail: "locataire actuel moyen",
              tone: "slate" as const,
            },
            {
              icon: ExclamationTriangleIcon,
              label: "Points d’attention",
              value: String(parcStats.attentionCount),
              detail: "vacance, turnover ou bail manquant",
              tone: parcStats.attentionCount ? ("amber" as const) : ("emerald" as const),
            },
          ].map((item) => {
            const Icon = item.icon;
            const tone = toneClasses(item.tone);
            return (
              <div key={item.label} className="border-b border-slate-200 px-4 py-4 last:border-b-0 sm:border-r sm:last:border-r-0 lg:border-b-0">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[0.68rem] font-semibold uppercase tracking-[0.16em] text-slate-500">{item.label}</p>
                    <p className="mt-1 text-2xl font-bold tabular-nums text-slate-950">{item.value}</p>
                    <p className="mt-1 text-xs text-slate-600">{item.detail}</p>
                  </div>
                  <span className={cx("inline-flex h-9 w-9 items-center justify-center rounded-lg border", tone.soft, tone.border, tone.text)}>
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {parcStats.rows.length ? (
          <div className="p-4 sm:p-5">
            <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-sm font-semibold text-slate-950">Lecture par bien</p>
                <p className="text-xs text-slate-600">{parcStats.averageVacancyDays12m} jour(s) de vacance moyenne par logement actif, sur la période connue.</p>
              </div>
              <div className="hidden items-center gap-3 text-[0.7rem] font-semibold text-slate-500 sm:flex">
                <span>Remplissage</span>
                <span>Stabilité</span>
              </div>
            </div>

            <div className="space-y-2">
              {parcStats.rows.map((row) => {
                const signal = rowSignal(row);
                const occupancy = clampPercent(row.occupancyRate12m);
                const occupancyClasses = toneClasses(occupancyTone(row.occupancyRate12m));
                const signalClasses = toneClasses(signal.tone);

                return (
                  <div key={row.unitId} className="rounded-xl border border-slate-200 bg-white px-3 py-3 shadow-sm">
                    <div className="grid gap-3 lg:grid-cols-[1.4fr_1fr_1.4fr_10rem] lg:items-center">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
                            <HomeModernIcon className="h-4 w-4" aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-950">
                              {row.property.label || "Bien"}
                              {row.lot ? <span className="font-normal text-slate-500"> — {row.lot.label}</span> : null}
                            </p>
                            <p className="truncate text-xs text-slate-500">{row.property.city || row.property.address_line1 || "Adresse à compléter"}</p>
                          </div>
                        </div>
                      </div>

                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                          <UsersIcon className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                          <span className="truncate">{row.currentTenant?.full_name || "Vacant"}</span>
                        </div>
                        <p className="mt-1 text-xs text-slate-500">
                          {row.currentLease
                            ? `Présent depuis ${durationLabel(row.currentTenantDays)} (${formatDateFR(row.currentLease.start_date)})`
                            : `${row.vacancyDays12m} j vacants sur 12 mois glissants`}
                        </p>
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-xs font-semibold text-slate-600">{pct(row.occupancyRate12m)}</p>
                          <p className="text-xs text-slate-500">{row.vacancyDays12m} j vides</p>
                        </div>
                        <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                          <div className={cx("h-full rounded-full", occupancyClasses.bg)} style={{ width: `${occupancy}%` }} />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                        <button
                          type="button"
                          onClick={() =>
                            openHistoryPanel(
                              row.property.id,
                              row.lot?.id ?? null,
                              row.lot ? `${row.property.label || "Bien"} — ${row.lot.label}` : row.property.label || "Bien"
                            )
                          }
                          className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[0.7rem] font-semibold text-slate-700 transition hover:border-slate-400 hover:bg-slate-50"
                        >
                          <ClockIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Historique
                        </button>
                        <span className={cx("inline-flex rounded-full border px-2.5 py-1 text-[0.7rem] font-semibold", signalClasses.soft, signalClasses.border, signalClasses.text)}>
                          {signal.label}
                        </span>
                        <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[0.7rem] font-semibold text-slate-700">
                          {pluralFR(row.turnover12m, "rotation")}
                        </span>
                      </div>
                    </div>
                    <p className="mt-2 border-t border-slate-100 pt-2 text-xs text-slate-500">{signal.detail}</p>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="p-4 sm:p-5">
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-700">
              Ajoute un bien et un bail pour obtenir les statistiques d’occupation.
            </div>
          </div>
        )}
          </>
        ) : null}
      </div>

      {/* CTA Ajouter un bien */}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            setErr(null);
            setOk(null);
            if (expandedId !== CREATE_ID) setPendingLots([]);
            setExpandedId(expandedId === CREATE_ID ? null : CREATE_ID);
          }}
          className={cx(
            "inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow-lg transition-all duration-200",
            expandedId === CREATE_ID
              ? "bg-slate-700 shadow-slate-200 hover:bg-slate-600"
              : "bg-gradient-to-r from-[#635bff] to-[#00d4ff] shadow-indigo-200 hover:shadow-indigo-300 hover:scale-[1.02] active:scale-[0.98]"
          )}
        >
          <HomeModernIcon className="h-4 w-4" />
          Ajouter un bien
        </button>
      </div>

      {expandedId && (expandedId === CREATE_ID || activeProperty) ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4 py-8 backdrop-blur-sm"
          onClick={(e) => { if (e.target === e.currentTarget) closePropertyModal(); }}
        >
          <div
            id="biens-create-form"
            className={cx(
              "max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-indigo-100 bg-white shadow-2xl",
              highlightCreate ? "ring-2 ring-[#635bff] ring-offset-2" : ""
            )}
          >
            {/* Barre gradient */}
            <div className="h-1 bg-gradient-to-r from-[#635bff] via-[#00d4ff] to-[#00e5a8]" />

            {/* En-tête */}
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-50">
                  {expandedId === CREATE_ID ? (
                    <HomeModernIcon className="h-5 w-5 text-[#635bff]" />
                  ) : (
                    React.createElement(propertyTypeMeta(activeProperty?.type).icon, { className: "h-5 w-5 text-[#635bff]" })
                  )}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    {expandedId === CREATE_ID ? "Nouveau bien" : activeProperty?.label || "Bien"}
                  </p>
                  <p className="text-xs text-slate-500">
                    {expandedId === CREATE_ID
                      ? freeLimitReached
                        ? hasFreeLimit ? "Limite gratuite atteinte : 1 logement actif." : `Limite atteinte : ${activePropertyLimit} logements actifs.`
                        : "Nom + Adresse (ligne 1) obligatoires."
                      : (PROPERTY_TYPE_LABELS[activeProperty?.type] || activeProperty?.type || "—") +
                        " • " +
                        (activeProperty?.address_line1 || "Adresse manquante") +
                        " • " +
                        (activeProperty?.city || "—")}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closePropertyModal}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
              >
                <XMarkIcon className="h-4 w-4" />
              </button>
            </div>

            {/* Contenu */}
            <div className="p-5">
              {err ? (
                <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>
              ) : null}
              {ok ? (
                <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{ok}</div>
              ) : null}

              {expandedId === CREATE_ID ? (
                freeLimitReached ? (
                  <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
                    <p className="font-semibold">Vous avez déjà {pluralFR(activePropertyCount, "logement actif")}.</p>
                    <p className="mt-1">
                      {hasFreeLimit
                        ? "L’offre gratuite permet de gérer 1 logement. Pour créer un 2e logement et continuer votre gestion locative, passez sur une offre adaptée."
                        : "Votre abonnement actuel a atteint sa limite de logements actifs. Passez sur une offre supérieure pour continuer."}
                    </p>
                    <Link
                      href={SUBSCRIPTION_URL}
                      className="mt-3 inline-flex rounded-full bg-amber-900 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-800"
                    >
                      Voir les abonnements
                    </Link>
                  </div>
                ) : (
                  renderForm(createForm, (updater) => setCreateForm((prev) => updater(prev)), null)
                )
              ) : activeProperty ? (
                archiveBlockedId === activeProperty.id ? (
                  <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-950">
                    <p className="font-semibold">Impossible d’archiver ce bien</p>
                    <p className="mt-2 leading-6">
                      Il y a un bail actif sur ce bien
                      {activeTenantNameForProperty(activeProperty.id) ? (
                        <>
                          {" "}
                          avec <strong>{activeTenantNameForProperty(activeProperty.id)}</strong>
                        </>
                      ) : null}
                      . Pour archiver ce bien, finalisez d’abord le bail : utilisez le bouton « Gérer le départ » du
                      locataire dans la section Locataires, et suivez le workflow de départ complet (état des lieux de
                      sortie, restitution du dépôt de garantie…).
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => { onNavigateDeep?.("locataires"); closePropertyModal(); }}
                        className="rounded-full bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                      >
                        Aller à la section Locataires
                      </button>
                      <button
                        type="button"
                        onClick={() => setArchiveBlockedId(null)}
                        className="rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        Retour
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => { archive(activeProperty.id); setArchiveBlockedId(null); }}
                      disabled={saving}
                      className="mt-4 text-xs font-medium text-red-700 underline decoration-dotted hover:text-red-900 disabled:opacity-60"
                    >
                      Cas particulier (bien vendu, transfert de gestion…) — archiver quand même
                    </button>
                  </div>
                ) : (
                  renderForm(
                    activeForm!,
                    (updater) => setEditForms((m) => ({ ...m, [activeProperty.id]: updater(m[activeProperty.id] ?? activeForm!) })),
                    activeProperty.id
                  )
                )
              ) : null}

              <div className="mt-4 flex flex-wrap gap-2">
                {expandedId === CREATE_ID ? (
                  <>
                    <button
                      type="button"
                      onClick={() => saveProperty(undefined)}
                      disabled={saving || freeLimitReached}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#635bff] to-[#00d4ff] px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-indigo-100 hover:shadow-indigo-200 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-60 disabled:pointer-events-none"
                    >
                      <PlusIcon className="h-4 w-4" />
                      {saving ? "Enregistrement…" : freeLimitReached ? "Abonnement requis" : "Créer le bien"}
                    </button>

                    <button
                      type="button"
                      onClick={closePropertyModal}
                      disabled={saving}
                      className="rounded-xl border border-slate-200 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition disabled:opacity-60"
                    >
                      Annuler
                    </button>
                  </>
                ) : activeProperty ? (
                  <>
                    <button
                      type="button"
                      onClick={() => saveProperty(activeProperty.id)}
                      disabled={saving}
                      className="rounded-full bg-emerald-600 px-5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60"
                    >
                      {saving ? "Enregistrement…" : "Mettre à jour"}
                    </button>
                    <button
                      type="button"
                      onClick={closePropertyModal}
                      className="rounded-full border border-slate-200 bg-white px-5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Annuler
                    </button>

                    {isArchived(activeProperty) ? (
                      <>
                        <button
                          type="button"
                          onClick={() => restore(activeProperty.id)}
                          disabled={saving || freeLimitReached}
                          className="rounded-full bg-slate-900 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
                        >
                          {freeLimitReached ? "Abonnement requis" : "Restaurer"}
                        </button>
                        {freeLimitReached ? (
                          <Link
                            href={SUBSCRIPTION_URL}
                            className="rounded-full border border-amber-200 bg-amber-50 px-5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                          >
                            Voir les abonnements
                          </Link>
                        ) : null}
                      </>
                    ) : hasActiveLeaseForProperty(activeProperty.id) ? (
                      <button
                        type="button"
                        onClick={() => setArchiveBlockedId(activeProperty.id)}
                        disabled={saving}
                        className="rounded-full border border-amber-300 bg-amber-50 px-5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-60"
                        title="Ce bien a un bail actif"
                      >
                        Archiver
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => archive(activeProperty.id)}
                        disabled={saving}
                        className="rounded-full border border-slate-300 bg-white px-5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                      >
                        Archiver
                      </button>
                    )}

                    {!hasAnyLeaseForProperty(activeProperty.id) ? (
                      confirmDeleteId === activeProperty.id ? (
                        <span className="inline-flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-1.5">
                          <span className="text-xs font-medium text-red-700">Confirmer ?</span>
                          <button
                            type="button"
                            onClick={() => { void remove(activeProperty.id); setConfirmDeleteId(null); }}
                            disabled={saving}
                            className="rounded-full bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-60"
                          >
                            Supprimer
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            Retour
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(activeProperty.id)}
                          disabled={saving}
                          className="rounded-full border border-red-200 bg-white px-5 py-2 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60"
                        >
                          Supprimer
                        </button>
                      )
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {historyPanel ? (
        <div className="fixed inset-0 z-[60] flex justify-end">
          <div
            className={cx(
              "absolute inset-0 bg-slate-900/30 backdrop-blur-[1px] transition-opacity duration-300",
              historyPanelVisible ? "opacity-100" : "opacity-0"
            )}
            onClick={closeHistoryPanel}
          />
          <div
            className={cx(
              "relative flex h-full w-full max-w-md flex-col bg-white shadow-2xl transition-transform duration-300 ease-out",
              historyPanelVisible ? "translate-x-0" : "translate-x-full"
            )}
          >
            <div className="h-1 shrink-0 bg-gradient-to-r from-[#635bff] via-[#00d4ff] to-[#00e5a8]" />

            <div className="flex shrink-0 items-center justify-between border-b border-slate-100 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-indigo-50">
                  <ClockIcon className="h-5 w-5 text-[#635bff]" aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <p className="text-base font-semibold text-slate-900">Historique des événements</p>
                  <p className="truncate text-sm text-slate-500">{historyPanel.label}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeHistoryPanel}
                className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="shrink-0 border-b border-slate-100 px-5 py-3">
              {!eventFormOpen ? (
                <button
                  type="button"
                  onClick={openEventForm}
                  className="flex w-full items-center justify-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-4 py-2 text-xs font-semibold text-violet-700 transition hover:border-violet-300 hover:bg-violet-100"
                >
                  <WrenchScrewdriverIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  Déclarer un événement
                </button>
              ) : (
                <p className="text-xs font-semibold uppercase tracking-wide text-violet-600">Nouvel événement</p>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              {eventFormOpen ? (
                <div className="mb-5 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-slate-600">Type</span>
                      <NiceSelect
                        value={eventForm.kind}
                        onChange={(value) => setEventForm((f) => ({ ...f, kind: value || "autre" }))}
                        options={EVENT_KIND_OPTIONS}
                        icon={EVENT_KIND_OPTIONS.find((o) => o.value === eventForm.kind)?.icon}
                        allowClear={false}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-medium text-slate-600">Date</span>
                      <input
                        type="date"
                        value={eventForm.occurredAt}
                        onChange={(e) => setEventForm((f) => ({ ...f, occurredAt: e.target.value }))}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 transition hover:border-slate-400 focus:border-[#635bff] focus:outline-none focus:ring-2 focus:ring-[#635bff]/10"
                      />
                    </label>
                  </div>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Titre</span>
                    <input
                      type="text"
                      value={eventForm.title}
                      onChange={(e) => setEventForm((f) => ({ ...f, title: e.target.value }))}
                      placeholder="Ex : Fuite robinet cuisine"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 transition hover:border-slate-400 focus:border-[#635bff] focus:outline-none focus:ring-2 focus:ring-[#635bff]/10"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Description (optionnel)</span>
                    <textarea
                      value={eventForm.description}
                      onChange={(e) => setEventForm((f) => ({ ...f, description: e.target.value }))}
                      rows={2}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 transition hover:border-slate-400 focus:border-[#635bff] focus:outline-none focus:ring-2 focus:ring-[#635bff]/10"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Lier à une écriture Finance (optionnel)</span>
                    {(() => {
                      const txEntry = propertyTransactions.get(historyPanel.propertyId);
                      if (txEntry === "loading") return <p className="text-xs text-slate-500">Chargement…</p>;
                      if (txEntry === "error") return <p className="text-xs text-red-600">Impossible de charger les écritures.</p>;
                      const txs = (txEntry as { id: string; label: string | null; category: string | null; amount: number | null }[]) || [];
                      return (
                        <NiceSelect
                          value={eventForm.transactionId}
                          onChange={(value) => setEventForm((f) => ({ ...f, transactionId: value }))}
                          placeholder="Aucune"
                          icon={BanknotesIcon}
                          options={txs.map((t) => ({
                            value: t.id,
                            label: t.label || t.category || "Écriture",
                            subtitle: t.amount != null ? `${Number(t.amount).toLocaleString("fr-FR")} €` : undefined,
                            icon: BanknotesIcon,
                          }))}
                        />
                      );
                    })()}
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Pièce jointe (optionnel)</span>
                    {eventFormFile ? (
                      <div className="flex items-center gap-1.5 rounded-lg bg-white px-2.5 py-1.5 text-xs text-slate-700">
                        <PaperClipIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{eventFormFile.name}</span>
                        <button
                          type="button"
                          onClick={() => setEventFormFile(null)}
                          aria-label="Retirer le fichier"
                          className="shrink-0 text-slate-400 hover:text-red-600"
                        >
                          <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-dashed border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-violet-600 transition hover:border-violet-300 hover:bg-violet-50">
                        <PaperClipIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        Joindre un fichier
                        <input
                          type="file"
                          className="hidden"
                          accept=".pdf,.jpg,.jpeg,.png,.webp"
                          onChange={(e) => {
                            const file = e.target.files?.[0] || null;
                            e.target.value = "";
                            setEventFormFile(file);
                          }}
                        />
                      </label>
                    )}
                  </label>
                  {eventFormError ? <p className="text-xs text-red-600">{eventFormError}</p> : null}
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={closeEventForm}
                      className="rounded-full px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      onClick={submitEventForm}
                      disabled={eventFormSubmitting}
                      className="rounded-full bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-700 disabled:opacity-60"
                    >
                      {eventFormSubmitting ? "Enregistrement…" : "Enregistrer"}
                    </button>
                  </div>
                </div>
              ) : null}

              {(() => {
                const key = historyPanel.lotId || historyPanel.propertyId;
                const entry = historyById.get(key);
                if (entry === "loading") {
                  return <p className="py-6 text-center text-sm text-slate-500">Chargement de l'historique…</p>;
                }
                if (entry === "error") {
                  return <p className="py-6 text-center text-sm text-red-600">Impossible de charger l'historique de ce bien.</p>;
                }
                const events = (entry as HistoryEvent[] | undefined) || [];
                if (!events.length) {
                  return (
                    <p className="py-6 text-center text-sm text-slate-500">
                      Rien à afficher pour l'instant — l'historique se remplit au fil des loyers, baux et écritures.
                    </p>
                  );
                }
                return (
                  <ol className="space-y-0">
                    {events.map((ev, i) => {
                      const meta = HISTORY_SOURCE_META[ev.source];
                      const EvIcon = meta.icon;
                      const isLast = i === events.length - 1;
                      const dlState = ev.receiptId
                        ? receiptDownload.get(ev.receiptId)
                        : ev.reportId
                        ? inventoryDownload.get(ev.reportId)
                        : undefined;
                      const rowBody = (
                        <div className="min-w-0">
                          <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{formatDateFR(ev.date)}</p>
                          <p className="mt-0.5 text-sm text-slate-800">{ev.text}</p>
                          {ev.description ? <p className="mt-0.5 text-xs text-slate-500 line-clamp-1">{ev.description}</p> : null}
                          {ev.source === "event" && ev.eventId ? (
                            <div className="mt-1 flex items-center gap-2">
                              <span
                                className={cx(
                                  "rounded-full px-1.5 py-0.5 text-[0.62rem] font-semibold",
                                  EVENT_STATUS_BADGE[ev.status || "ouvert"]
                                )}
                              >
                                {EVENT_STATUS_STEPS.find((s) => s.value === (ev.status || "ouvert"))?.label}
                              </span>
                              {ev.attachments && ev.attachments.length > 0 ? (
                                <span className="flex items-center gap-0.5 text-[0.62rem] font-semibold text-slate-400">
                                  <PaperClipIcon className="h-3 w-3" aria-hidden="true" />
                                  {ev.attachments.length}
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                          {dlState === "error" ? (
                            <p className="mt-0.5 text-xs text-red-600">Téléchargement impossible — réessaie.</p>
                          ) : null}
                        </div>
                      );
                      return (
                        <li key={i} className="flex gap-3">
                          <div className="flex flex-col items-center">
                            <span className={cx("flex h-8 w-8 shrink-0 items-center justify-center rounded-full", meta.bg)}>
                              <EvIcon className={cx("h-4 w-4", meta.text)} aria-hidden="true" />
                            </span>
                            {!isLast ? <span className="mt-1 w-px flex-1 bg-slate-200" /> : null}
                          </div>
                          {ev.receiptId ? (
                            <button
                              type="button"
                              onClick={() => downloadReceipt(ev.receiptId!)}
                              disabled={dlState === "loading"}
                              className={cx(
                                "group -mt-1.5 flex min-w-0 flex-1 items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-slate-50",
                                isLast ? "mb-0" : "mb-3.5"
                              )}
                            >
                              {rowBody}
                              <span className="mt-1 shrink-0 text-slate-400 transition group-hover:text-[#635bff]">
                                {dlState === "loading" ? (
                                  <ArrowPathIcon className="h-4 w-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
                                )}
                              </span>
                            </button>
                          ) : ev.eventId ? (
                            <button
                              type="button"
                              onClick={() => openEditEventModal(ev)}
                              className={cx(
                                "group -mt-1.5 flex min-w-0 flex-1 items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-slate-50",
                                isLast ? "mb-0" : "mb-3.5"
                              )}
                            >
                              {rowBody}
                              <PencilIcon className="mt-1 h-3.5 w-3.5 shrink-0 text-slate-300 transition group-hover:text-violet-600" aria-hidden="true" />
                            </button>
                          ) : ev.reportId ? (
                            <button
                              type="button"
                              onClick={() => downloadInventoryPdf(ev.reportId!)}
                              disabled={dlState === "loading"}
                              className={cx(
                                "group -mt-1.5 flex min-w-0 flex-1 items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-slate-50",
                                isLast ? "mb-0" : "mb-3.5"
                              )}
                            >
                              {rowBody}
                              <span className="mt-1 shrink-0 text-slate-400 transition group-hover:text-[#635bff]">
                                {dlState === "loading" ? (
                                  <ArrowPathIcon className="h-4 w-4 animate-spin" aria-hidden="true" />
                                ) : (
                                  <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
                                )}
                              </span>
                            </button>
                          ) : (
                            <div className={cx("min-w-0 flex-1 pb-5", isLast ? "pb-0" : "")}>{rowBody}</div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                );
              })()}
            </div>
          </div>
        </div>
      ) : null}

      {editingEvent?.eventId ? (() => {
        // Statut/pièces jointes affichés "en direct" depuis historyById (déjà
        // tenu à jour par updateEventStatus/uploadEventAttachment/...), pas
        // depuis la snapshot figée au moment de l'ouverture de la popup —
        // sinon un changement de statut ou un upload ne se verrait qu'après
        // avoir refermé/rouvert la popup.
        const key = historyPanel ? historyPanel.lotId || historyPanel.propertyId : null;
        const entry = key ? historyById.get(key) : undefined;
        const live = Array.isArray(entry) ? entry.find((e) => e.eventId === editingEvent.eventId) || editingEvent : editingEvent;
        const txEntry = historyPanel ? propertyTransactions.get(historyPanel.propertyId) : undefined;
        const txs = (txEntry as { id: string; label: string | null; category: string | null; amount: number | null }[] | undefined) || [];

        return (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 px-4 py-8 backdrop-blur-[1px]"
            onClick={(e) => { if (e.target === e.currentTarget) closeEditEventModal(); }}
          >
            <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-2xl border border-violet-100 bg-white shadow-2xl">
              <div className="h-1 bg-gradient-to-r from-[#635bff] via-[#00d4ff] to-[#00e5a8]" />
              <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-violet-50">
                    <WrenchScrewdriverIcon className="h-5 w-5 text-violet-600" aria-hidden="true" />
                  </div>
                  <p className="text-base font-semibold text-slate-900">Modifier l'événement</p>
                </div>
                <button
                  type="button"
                  onClick={closeEditEventModal}
                  className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                >
                  <XMarkIcon className="h-5 w-5" />
                </button>
              </div>

              <div className="space-y-4 p-5">
                <div>
                  <p className="mb-1.5 text-xs font-medium text-slate-600">Statut</p>
                  <div className="flex items-center">
                    {EVENT_STATUS_STEPS.map((step, idx) => {
                      const currentIdx = EVENT_STATUS_STEPS.findIndex((s) => s.value === (live.status || "ouvert"));
                      const reached = idx <= currentIdx;
                      const isCurrent = idx === currentIdx;
                      return (
                        <React.Fragment key={step.value}>
                          {idx > 0 ? <span className={cx("h-px w-3", reached ? "bg-violet-400" : "bg-slate-200")} /> : null}
                          <button
                            type="button"
                            onClick={() => updateEventStatus(editingEvent.eventId!, step.value)}
                            disabled={updatingEventStatusId === editingEvent.eventId}
                            className={cx(
                              "rounded-full px-2.5 py-1 text-xs font-semibold transition",
                              isCurrent
                                ? "bg-violet-600 text-white"
                                : reached
                                ? "bg-violet-100 text-violet-700 hover:bg-violet-200"
                                : "bg-slate-100 text-slate-400 hover:bg-slate-200"
                            )}
                          >
                            {step.label}
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Type</span>
                    <select
                      value={editForm.kind}
                      onChange={(e) => setEditForm((f) => ({ ...f, kind: e.target.value }))}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800"
                    >
                      {EVENT_KIND_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs font-medium text-slate-600">Date</span>
                    <input
                      type="date"
                      value={editForm.occurredAt}
                      onChange={(e) => setEditForm((f) => ({ ...f, occurredAt: e.target.value }))}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800"
                    />
                  </label>
                </div>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Titre</span>
                  <input
                    type="text"
                    value={editForm.title}
                    onChange={(e) => setEditForm((f) => ({ ...f, title: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Description (optionnel)</span>
                  <textarea
                    value={editForm.description}
                    onChange={(e) => setEditForm((f) => ({ ...f, description: e.target.value }))}
                    rows={2}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800"
                  />
                </label>

                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Lier à une écriture Finance (optionnel)</span>
                  {txEntry === "loading" ? (
                    <p className="text-xs text-slate-500">Chargement…</p>
                  ) : txEntry === "error" ? (
                    <p className="text-xs text-red-600">Impossible de charger les écritures.</p>
                  ) : (
                    <select
                      value={editForm.transactionId}
                      onChange={(e) => setEditForm((f) => ({ ...f, transactionId: e.target.value }))}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800"
                    >
                      <option value="">Aucune</option>
                      {txs.map((t) => (
                        <option key={t.id} value={t.id}>
                          {(t.label || t.category || "Écriture") + (t.amount != null ? ` — ${Number(t.amount).toLocaleString("fr-FR")} €` : "")}
                        </option>
                      ))}
                    </select>
                  )}
                </label>

                <div>
                  <p className="mb-1.5 text-xs font-medium text-slate-600">Pièces jointes</p>
                  <div className="space-y-1">
                    {(live.attachments || []).map((doc) => {
                      const docDlState = attachmentDownload.get(doc.id);
                      return (
                        <div key={doc.id} className="flex items-center gap-1.5 rounded-lg bg-slate-50 px-2 py-1">
                          <button
                            type="button"
                            onClick={() => downloadEventAttachment(doc.id)}
                            disabled={docDlState === "loading"}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs text-slate-700 transition hover:text-violet-700"
                          >
                            <PaperClipIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                            <span className="truncate">{doc.fileName}</span>
                            {docDlState === "loading" ? (
                              <ArrowPathIcon className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
                            ) : null}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (window.confirm("Supprimer ce fichier ?")) deleteEventAttachment(doc.id);
                            }}
                            aria-label="Supprimer le fichier"
                            className="shrink-0 text-slate-300 transition hover:text-red-600"
                          >
                            <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                    <label className="inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-violet-600 transition hover:text-violet-700">
                      {attachmentUploadingEventId === editingEvent.eventId ? (
                        <>
                          <ArrowPathIcon className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          Envoi…
                        </>
                      ) : (
                        <>
                          <PaperClipIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          Joindre un fichier
                        </>
                      )}
                      <input
                        type="file"
                        className="hidden"
                        accept=".pdf,.jpg,.jpeg,.png,.webp"
                        disabled={attachmentUploadingEventId === editingEvent.eventId}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) uploadEventAttachment(editingEvent.eventId!, file);
                        }}
                      />
                    </label>
                    {attachmentError.get(editingEvent.eventId) ? (
                      <p className="text-xs text-red-600">{attachmentError.get(editingEvent.eventId)}</p>
                    ) : null}
                  </div>
                </div>

                {editFormError ? <p className="text-xs text-red-600">{editFormError}</p> : null}

                <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm("Supprimer cet événement ?")) {
                        deleteEvent(editingEvent.eventId!);
                        closeEditEventModal();
                      }
                    }}
                    disabled={deletingEventId === editingEvent.eventId}
                    className="rounded-full px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50"
                  >
                    Supprimer
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={closeEditEventModal}
                      className="rounded-full px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      onClick={submitEditEvent}
                      disabled={editFormSubmitting}
                      className="rounded-full bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-700 disabled:opacity-60"
                    >
                      {editFormSubmitting ? "Enregistrement…" : "Enregistrer"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })() : null}

      <div className="grid gap-4">

        {/* ✅ ACTIFS */}
        <ExpandableSection
          title="Actifs"
          subtitle="Clique une tuile pour modifier."
          right={badge("emerald", pluralFR(actifs.length, "bien"))}
          defaultOpen={true}
        >
          {actifs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-700">
              Aucun logement actif.
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {actifs.map((p: any) => renderPropertyTile(p, false))}
            </div>
          )}
        </ExpandableSection>

        {/* ✅ ARCHIVÉS */}
        <ExpandableSection
          title="Archivés"
          subtitle="Restaure si besoin, ou supprime."
          right={badge("amber", pluralFR(archives.length, "bien"))}
          defaultOpen={false}
        >
          {archives.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-3 py-4 text-sm text-slate-700">
              Aucun bien archivé.
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {archives.map((p: any) => renderPropertyTile(p, true))}
            </div>
          )}
        </ExpandableSection>
      </div>
    </div>
  );
}

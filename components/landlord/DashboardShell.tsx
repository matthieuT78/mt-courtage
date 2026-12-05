// components/landlord/DashboardShell.tsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import AppFooter from "../AppFooter";
import {
  BuildingOfficeIcon,
  EllipsisHorizontalCircleIcon,
  ExclamationTriangleIcon,
  HomeModernIcon,
  MoonIcon,
  SparklesIcon,
  SunIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { NiceSelect } from "./ui/NiceSelect";
import { LockedPremiumSection, StatCard, type LockedSectionConfig } from "./LockedPremiumSection";
import { SidebarNav, LandlordSectionKey, type SearchItem } from "./SidebarNav";
import { supabase } from "../../lib/supabaseClient";
import { isActivePropertyLike } from "../../lib/landlord/archiveFilters";
import {
  DEFAULT_LANDLORD_NAV_ORDER,
  LANDLORD_NAV_ITEMS,
  getLandlordNavItems,
  normalizeLandlordNavOrder,
} from "./navigation";

import { SectionDashboard } from "./sections/SectionDashboard";
import { SectionBiens } from "./sections/SectionBiens";
import { SectionLocataires } from "./sections/SectionLocataires";
import { SectionBaux } from "./sections/SectionBaux";
import { SectionMessagerie } from "./sections/SectionMessagerie";
import { SectionAlertes } from "./sections/SectionAlertes";
import { SectionQuittances } from "./sections/SectionQuittances";
import { SectionFinance } from "./sections/SectionFinance";
import { SectionPerformance } from "./sections/SectionPerformance";
import { SectionEtatDesLieux } from "./sections/SectionEtatDesLieux";
import { SectionInventaire } from "./sections/SectionInventaire";
import { SectionOutils } from "./sections/SectionOutils";
import { SectionDocumentsTemplates } from "./sections/SectionDocumentsTemplates";
import { SectionCandidatures } from "./sections/SectionCandidatures";
import { usePermissions } from "../PermissionProvider";
import { getBillingPlan } from "../../lib/billingPlans";
import { planAllowsPerformance, planAllowsTools, planAllowsDocumentSharing, planAllowsCandidatures } from "../../lib/permissions";
import ContactChat from "../ChatContact";
import AssistantChat from "./AssistantChat";

function MobileBottomNav({
  active,
  onChange,
  moreOpen,
  setMoreOpen,
  navOrder,
  onContactClick,
  onDeclareEventClick,
}: {
  active: LandlordSectionKey;
  onChange: (k: LandlordSectionKey) => void;
  moreOpen: boolean;
  setMoreOpen: (open: boolean) => void;
  navOrder: LandlordSectionKey[];
  onContactClick?: () => void;
  onDeclareEventClick?: () => void;
}) {
  const orderedItems = getLandlordNavItems(navOrder);
  const items = orderedItems.slice(0, 4);
  const moreItems = orderedItems.slice(4);
  const moreIsActive = moreItems.some((item) => item.key === active);
  const go = (key: LandlordSectionKey) => {
    setMoreOpen(false);
    onChange(key);
  };

  return (
    <>
      <div
        className={
          "fixed inset-0 z-40 bg-slate-950/25 transition-opacity lg:hidden " +
          (moreOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0")
        }
        onClick={() => setMoreOpen(false)}
        aria-hidden={!moreOpen}
      />
      <div
        className={
          "fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+5rem)] z-50 mx-auto max-w-md rounded-[1.75rem] border border-slate-200 bg-white p-3 shadow-[0_24px_70px_rgba(15,23,42,0.22)] transition-all duration-200 lg:hidden " +
          (moreOpen ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-4 opacity-0")
        }
      >
        <div className="mb-2 flex items-center justify-between px-1">
          <div>
            <p className="text-sm font-semibold text-slate-950">Plus</p>
            <p className="text-xs text-slate-500">Toutes les sections bailleur</p>
          </div>
          <button
            type="button"
            onClick={() => setMoreOpen(false)}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-200 text-slate-500"
            aria-label="Fermer"
          >
            <XMarkIcon className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {moreItems.map((item) => {
            const Icon = item.icon;
            const isActive = item.key === active;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => go(item.key)}
                className={
                  "flex min-h-[78px] flex-col items-center justify-center gap-1.5 rounded-2xl border px-2 text-center text-[0.72rem] font-semibold transition " +
                  (isActive
                    ? "border-[#635bff]/20 bg-[#eef2ff] text-[#4f46e5]"
                    : "border-slate-200 bg-slate-50 text-slate-700")
                }
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span className="leading-tight">{item.shortLabel || item.label}</span>
              </button>
            );
          })}
          {onDeclareEventClick && (
            <button
              type="button"
              onClick={() => { setMoreOpen(false); onDeclareEventClick(); }}
              className="flex min-h-[78px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 px-2 text-center text-[0.72rem] font-semibold text-slate-700 transition hover:bg-slate-100"
            >
              <WrenchScrewdriverIcon className="h-5 w-5 text-violet-600" aria-hidden="true" />
              <span className="leading-tight">Événement</span>
            </button>
          )}
          {onContactClick && (
            <button
              type="button"
              onClick={onContactClick}
              className="flex min-h-[78px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 px-2 text-center text-[0.72rem] font-semibold text-slate-700 transition hover:bg-slate-100"
            >
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              <span className="leading-tight">Aide</span>
            </button>
          )}
        </div>
      </div>

      <nav className="fixed inset-x-0 bottom-0 z-50 border-t border-slate-200 bg-white/95 px-2 pb-[calc(env(safe-area-inset-bottom)+0.35rem)] pt-1.5 shadow-[0_-18px_45px_rgba(15,23,42,0.12)] backdrop-blur-xl lg:hidden">
        <div className="mx-auto grid max-w-md grid-cols-5 gap-1">
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = item.key === active;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onChange(item.key)}
                className={
                  "flex min-h-[58px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[0.68rem] font-semibold transition " +
                  (isActive
                    ? "bg-[#eef2ff] text-[#4f46e5]"
                    : "text-slate-500 hover:bg-slate-50 hover:text-slate-900")
                }
              >
                <span
                  className={
                    "flex h-7 w-7 items-center justify-center rounded-xl transition " +
                    (isActive ? "bg-gradient-to-br from-[#635bff] to-[#00b7ff] text-white shadow-sm" : "bg-transparent")
                  }
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <span className="leading-none">{item.shortLabel || item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen(!moreOpen)}
            className={
              "flex min-h-[58px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-[0.68rem] font-semibold transition " +
              (moreIsActive || moreOpen
                ? "bg-[#eef2ff] text-[#4f46e5]"
                : "text-slate-500 hover:bg-slate-50 hover:text-slate-900")
            }
          >
            <span
              className={
                "flex h-7 w-7 items-center justify-center rounded-xl text-lg leading-none transition " +
                (moreIsActive || moreOpen ? "bg-gradient-to-br from-[#635bff] to-[#00b7ff] text-white shadow-sm" : "bg-transparent")
              }
            >
              ···
            </span>
            <span className="leading-none">Plus</span>
          </button>
        </div>
      </nav>
    </>
  );
}

export function DashboardShell(props: any) {
  const router = useRouter();
  const { loading: permissionsLoading, plan, maxActiveProperties } = usePermissions();
  const [active, setActive] = useState<LandlordSectionKey>("dashboard");
  const [messagingTenantId, setMessagingTenantId] = useState<string | null>(null);
  const [departureTenantId, setDepartureTenantId] = useState<string | null>(null);
  const [departureChoiceLeaseId, setDepartureChoiceLeaseId] = useState<string | null>(null);
  const [promotingCoTenant, setPromotingCoTenant] = useState(false);
  const [departureChoiceError, setDepartureChoiceError] = useState<string | null>(null);
  const [promotionSuccess, setPromotionSuccess] = useState<{ oldName: string; newName: string } | null>(null);
  const [submittedCandidaturesCount, setSubmittedCandidaturesCount] = useState(0);
  const [unreadMessagesCount, setUnreadMessagesCount] = useState(0);
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [navOrder, setNavOrder] = useState<LandlordSectionKey[]>(DEFAULT_LANDLORD_NAV_ORDER);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarPad, setSidebarPad] = useState("0px");
  const [contactOpen, setContactOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantPreset, setAssistantPreset] = useState<{ key: number; text: string } | null>(null);
  const openAssistant = (presetMessage?: string) => {
    if (presetMessage) setAssistantPreset({ key: Date.now(), text: presetMessage });
    setAssistantOpen(true);
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const deepLinkKeyRef = useRef(0);
  const [deepLink, setDeepLink] = useState<{ key: number; leaseId?: string; openPanel?: "irl" | "deposit"; openCreate?: boolean; openContract?: boolean; prefillTenantId?: string; prefillPropertyId?: string; prefillLotId?: string; prefillCandidatureEmail?: string; propertyId?: string; lotId?: string; highlightDelegation?: boolean; openPropertyEventId?: string } | null>(null);

  useEffect(() => {
    const updatePad = () => {
      setSidebarPad(window.innerWidth >= 1024 ? (sidebarCollapsed ? "72px" : "280px") : "0px");
    };
    updatePad();
    window.addEventListener("resize", updatePad);
    return () => window.removeEventListener("resize", updatePad);
  }, [sidebarCollapsed]);

  useEffect(() => {
    try {
      setSidebarCollapsed(window.localStorage.getItem("lokt:sidebar-collapsed") === "1");
    } catch { /* ignore */ }
  }, []);

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try { window.localStorage.setItem("lokt:sidebar-collapsed", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  const isDark = !!props?.isDark;
  const onToggleDark = props?.onToggleDark as (() => void) | undefined;

  const userId: string = props?.user?.id || "";
  const userEmail: string | undefined = props?.user?.email;

  const profile = props?.profile ?? null;
  const profileLoaded: boolean = !!props?.profileLoaded;

  const properties = Array.isArray(props?.properties) ? props.properties : [];
  const propertyLots = Array.isArray(props?.propertyLots) ? props.propertyLots : [];

  // "Déclarer un événement" — pastille flottante séparée du bouton Loky,
  // visible sur tout le cockpit bailleur (pas une section précise) puisque
  // dupliquée ici plutôt que dans SectionDashboard.tsx. Voir docs/02c-biens.md
  // pour le détail de la fonctionnalité elle-même (même écriture que le
  // formulaire du panneau historique d'un bien dans SectionBiens.tsx).
  const EVENT_KIND_OPTIONS: { value: string; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { value: "sinistre", label: "Sinistre", icon: ExclamationTriangleIcon },
    { value: "reparation", label: "Réparation", icon: WrenchScrewdriverIcon },
    { value: "entretien", label: "Entretien", icon: SparklesIcon },
    { value: "autre", label: "Autre", icon: EllipsisHorizontalCircleIcon },
  ];
  const activeEventProperties = useMemo(
    () => (Array.isArray(properties) ? properties.filter(isActivePropertyLike) : []),
    [properties]
  );
  const [eventModalOpen, setEventModalOpen] = useState(false);
  // Incrémenté après chaque création réussie, pour que SectionDashboard
  // recharge "Dossiers en cours" — ce compteur et la liste des événements ne
  // vivent pas dans le même composant (modale ici, liste dans
  // SectionDashboard.tsx), rien ne les reliait avant.
  const [eventsRefreshKey, setEventsRefreshKey] = useState(0);
  const [eventForm, setEventForm] = useState({
    propertyId: "",
    lotId: "",
    kind: "entretien",
    title: "",
    description: "",
    occurredAt: new Date().toISOString().slice(0, 10),
  });
  const [eventFormSubmitting, setEventFormSubmitting] = useState(false);
  const [eventFormError, setEventFormError] = useState<string | null>(null);
  const eventSelectedProperty = activeEventProperties.find((p: any) => p.id === eventForm.propertyId);
  const eventLotsForSelectedProperty = useMemo(
    () =>
      eventSelectedProperty?.type === "building" && Array.isArray(propertyLots)
        ? propertyLots.filter((l: any) => l.property_id === eventForm.propertyId)
        : [],
    [eventSelectedProperty, propertyLots, eventForm.propertyId]
  );

  const openEventModal = () => {
    setEventForm({
      propertyId: activeEventProperties[0]?.id || "",
      lotId: "",
      kind: "entretien",
      title: "",
      description: "",
      occurredAt: new Date().toISOString().slice(0, 10),
    });
    setEventFormError(null);
    setEventModalOpen(true);
  };

  const submitEventModal = async () => {
    const title = eventForm.title.trim();
    if (!eventForm.propertyId) {
      setEventFormError("Choisis un bien.");
      return;
    }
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
          propertyId: eventForm.propertyId,
          lotId: eventForm.lotId || null,
          kind: eventForm.kind,
          title,
          description: eventForm.description.trim() || null,
          occurredAt: eventForm.occurredAt,
          transactionId: null,
        }),
      });
      const json = await resp.json().catch(() => null);
      if (!resp.ok) throw new Error(json?.error || "Erreur lors de l'enregistrement.");
      setEventModalOpen(false);
      setEventsRefreshKey((k) => k + 1);
    } catch (e: any) {
      setEventFormError(e?.message || "Erreur lors de l'enregistrement.");
    } finally {
      setEventFormSubmitting(false);
    }
  };
  const propertyFinance = Array.isArray(props?.propertyFinance) ? props.propertyFinance : [];
  const tenants = Array.isArray(props?.tenants) ? props.tenants : [];
  const leases = Array.isArray(props?.leases) ? props.leases : [];
  const payments = Array.isArray(props?.payments) ? props.payments : [];
  const receipts = Array.isArray(props?.receipts) ? props.receipts : [];
  const photos = Array.isArray(props?.photos) ? props.photos : [];

  const propertyById = props?.propertyById instanceof Map ? props.propertyById : new Map();
  const tenantById = props?.tenantById instanceof Map ? props.tenantById : new Map();

  const refresh = props?.refresh;
  const landlord = props?.landlord;

  const monthRange = props?.monthRange;
  const monthlyExpected = props?.monthlyExpected;
  const monthlyPaid = props?.monthlyPaid;
  const lateCount = props?.lateCount;
  const depositTotal = props?.depositTotal;
  const alerts = props?.alerts;
  const activeLeases = Array.isArray(props?.activeLeases) ? props.activeLeases : [];
  const leaseIdsWithContract = props?.leaseIdsWithContract instanceof Set ? props.leaseIdsWithContract : new Set();
  const leaseContractGeneratedAtByLease =
    props?.leaseContractGeneratedAtByLease instanceof Map ? props.leaseContractGeneratedAtByLease : new Map();

  const healthScore = Number(props?.healthScore || 0);
  const overLimit = !!props?.overLimit;
  const activePropertiesCount = properties.filter((property: any) => String(property?.status || "").toLowerCase() !== "archived").length;
  const propertyLimitLabel = maxActiveProperties >= 999999 ? "illimité" : `${maxActiveProperties} logement${maxActiveProperties > 1 ? "s" : ""}`;
  const isFreePlan = plan === "calc_full";
  // getBillingPlan() ne couvre que les offres payantes — sans ce repli, le
  // plan gratuit affichait l'identifiant technique brut ("calc_full") dans
  // l'UI au lieu du nom grand public déjà utilisé sur /tarifs ("Gratuit").
  const planLabel = getBillingPlan(plan)?.name || (isFreePlan ? "Gratuit" : plan === "agence" ? "Agence" : plan);
  const canUsePerformance = planAllowsPerformance(plan);
  const canUseTools = planAllowsTools(plan);
  const canShareDocuments = planAllowsDocumentSharing(plan);
  const canUseCandidatures = planAllowsCandidatures(plan);

  useEffect(() => {
    if (!userId) return;
    let mounted = true;
    const storageKey = `landlord_nav_order:${userId}`;

    try {
      const stored = window.localStorage.getItem(storageKey);
      if (stored) setNavOrder(normalizeLandlordNavOrder(JSON.parse(stored)));
    } catch {
      // L'ordre par défaut reste disponible.
    }

    (async () => {
      if (!supabase) return;
      try {
        const { data, error } = await supabase
          .from("app_settings")
          .select("value_json")
          .eq("key", storageKey)
          .maybeSingle();
        if (error || !mounted) return;
        const order = (data?.value_json as any)?.order;
        if (order) {
          const clean = normalizeLandlordNavOrder(order);
          setNavOrder(clean);
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(clean));
          } catch {
            // ignore
          }
        }
      } catch {
        // La préférence locale suffit si la table/policy n'est pas encore disponible.
      }
    })();

    return () => {
      mounted = false;
    };
  }, [userId]);

  const rentFeedback = useMemo(() => {
    const result = typeof router.query.rentResult === "string" ? router.query.rentResult : "";
    if (!result) return null;
    const month = typeof router.query.month === "string" ? router.query.month : "";
    const amount = typeof router.query.amount === "string" ? Number(router.query.amount || 0) : null;
    const suffix = month ? ` (${month})` : "";

    if (result === "paid_full") {
      return {
        tone: "emerald" as const,
        title: `Loyer encaissé${suffix}`,
        desc:
          router.query.email === "sent"
            ? "Le paiement complet a été enregistré. La quittance a été générée et envoyée au locataire."
            : "Le paiement complet a été enregistré. La quittance est prête, mais l’email n’a pas été envoyé automatiquement.",
      };
    }
    if (result === "partial") {
      return {
        tone: "amber" as const,
        title: `Paiement incomplet enregistré${suffix}`,
        desc: `Le montant reçu${amount != null && Number.isFinite(amount) ? ` (${amount.toLocaleString("fr-FR", { style: "currency", currency: "EUR" })})` : ""} a été ajouté au suivi. La quittance reste bloquée jusqu’au règlement complet, avec relance possible depuis Quittances.`,
      };
    }
    if (result === "unpaid") {
      return {
        tone: "red" as const,
        title: `Loyer non payé${suffix}`,
        desc: "Aucun encaissement n’a été ajouté. Le paiement reste à traiter et vous pouvez relancer le locataire depuis Quittances.",
      };
    }
    return {
      tone: "red" as const,
      title: "Action non prise en compte",
      desc: typeof router.query.reason === "string" ? router.query.reason : "Le lien est peut-être expiré ou déjà utilisé.",
    };
  }, [router.query]);

  useEffect(() => {
    if (!supabase || !userId) return;
    (async () => {
      const [listingsRes, threadsRes] = await Promise.all([
        supabase.from("rental_listings").select("id").eq("user_id", userId).eq("status", "active"),
        supabase.from("tenant_message_threads").select("id").eq("landlord_user_id", userId),
      ]);

      // Candidatures soumises
      if (!listingsRes.data?.length) {
        setSubmittedCandidaturesCount(0);
      } else {
        const { count } = await supabase
          .from("candidatures")
          .select("id", { count: "exact", head: true })
          .in("listing_id", listingsRes.data.map((l: any) => l.id))
          .eq("status", "submitted");
        setSubmittedCandidaturesCount(count ?? 0);
      }

      // Messages non lus
      if (!threadsRes.data?.length) {
        setUnreadMessagesCount(0);
      } else {
        const { count } = await supabase
          .from("tenant_messages")
          .select("id", { count: "exact", head: true })
          .in("thread_id", threadsRes.data.map((t: any) => t.id))
          .eq("sender_role", "tenant")
          .is("read_at", null);
        setUnreadMessagesCount(count ?? 0);
      }
    })();
  }, [userId]);

  useEffect(() => {
    const tab = typeof router.query.tab === "string" ? router.query.tab : "";
    if (tab === "simulateurs") {
      setActive("outils");
      return;
    }
    // Un tab absent (URL "/espace-bailleur" nue) doit revenir au cockpit — sinon
    // le retour arrière (swipe/bouton) depuis un autre onglet vers cette URL ne
    // remet pas visuellement la section dashboard, faute de correspondance ici.
    if (!tab) {
      setActive("dashboard");
      return;
    }
    const validTabs: LandlordSectionKey[] = [...DEFAULT_LANDLORD_NAV_ORDER];
    if (validTabs.includes(tab as LandlordSectionKey)) setActive(tab as LandlordSectionKey);
  }, [router.query.tab]);

  // Un changement d'onglet doit créer une vraie entrée d'historique : sinon le
  // geste de retour natif (swipe iOS, bouton Android) saute par-dessus le
  // cockpit et renvoie directement hors de l'app, sur la page d'accueil
  // publique — puisque "/espace-bailleur" reste alors la même unique entrée
  // pour toutes les sections visitées.
  const pushTabUrl = (k: LandlordSectionKey) => {
    const nextUrl = k === "dashboard" ? "/espace-bailleur" : `/espace-bailleur?tab=${k}`;
    if (router.asPath !== nextUrl) {
      router.push(nextUrl, undefined, { shallow: true });
    }
  };

  const onChangeTab = (k: LandlordSectionKey) => {
    setActive(k);
    // Une navigation "plate" (pas via navigateDeep) doit effacer tout deepLink laissé par une
    // action précédente — sinon un openCreate resté en mémoire se redéclenche silencieusement
    // au remount de la section suivante, alors que ce clic ne demandait rien de tel.
    setDeepLink(null);
    setMobileMoreOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
    pushTabUrl(k);
  };

  function navigateDeep(section: LandlordSectionKey, link?: { leaseId?: string; openPanel?: "irl" | "deposit"; depositAction?: "collect" | "return"; openCreate?: boolean; openContract?: boolean; prefillTenantId?: string; prefillPropertyId?: string; prefillLotId?: string; prefillCandidatureEmail?: string; propertyId?: string; lotId?: string; highlightDelegation?: boolean; financeTab?: "finance" | "declaration"; openPropertyEventId?: string }) {
    setActive(section);
    setMobileMoreOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
    pushTabUrl(section);
    let resolvedLink = link;
    if (link?.prefillCandidatureEmail && !link?.prefillTenantId) {
      const email = link.prefillCandidatureEmail.toLowerCase().trim();
      const found = tenants.find((t) => (t.email || "").toLowerCase().trim() === email);
      if (found) resolvedLink = { ...link, prefillTenantId: found.id };
    }
    setDeepLink(resolvedLink ? { ...resolvedLink, key: ++deepLinkKeyRef.current } : null);
  }

  // Point d'entrée unique pour "gérer le départ d'un locataire", quel que soit
  // le bouton d'origine (carte du tableau de bord ou bail dans la section
  // Baux) : décoche la reconduction tacite du bail avant de naviguer vers la
  // fiche locataire, pour que ce clic — et lui seul — fasse apparaître le bail
  // dans le panneau "Logement en transition" (voir isInTransition,
  // TransitionPanel.tsx). Centralisé ici plutôt que dupliqué par bouton pour
  // qu'un futur point d'entrée en hérite automatiquement.
  // Un bail avec colocataire a 3 dénouements possibles, pas un seul : les deux
  // partent (le bail se termine, cas ci-dessous inchangé), seul le colocataire
  // part (le bail continue, déjà couvert par "Modifier" → retirer le
  // colocataire), ou seul le locataire principal part et le colocataire reste
  // (le bail continue, le colocataire est promu locataire principal). On ne
  // peut pas deviner lequel sans demander.
  async function handlePrepareDeparture(leaseId: string) {
    const lease = leases.find((l: any) => l.id === leaseId);
    if (lease?.co_tenant_id) {
      setDepartureChoiceError(null);
      setDepartureChoiceLeaseId(leaseId);
      return;
    }
    await runFullDeparture(leaseId);
  }

  async function runFullDeparture(leaseId: string) {
    const lease = leases.find((l: any) => l.id === leaseId);
    if (lease && (lease as any).auto_renewal_enabled !== false && supabase) {
      try {
        await supabase
          .from("leases")
          .update({ auto_renewal_enabled: false, updated_at: new Date().toISOString() })
          .eq("id", leaseId)
          .eq("user_id", userId);
        await refresh?.();
      } catch {
        // Non bloquant : même en cas d'échec, on laisse le bailleur continuer
        // vers la gestion du départ — il pourra décocher la reconduction
        // manuellement depuis le formulaire du bail.
      }
    }
    if (lease) setDepartureTenantId(lease.tenant_id);
    setDepartureChoiceLeaseId(null);
    onChangeTab("locataires");
  }

  // Le colocataire devient le locataire principal du même bail (continuité :
  // même date de début, même historique de paiements/quittances) — pas un
  // nouveau bail. Comme les parties du bail changent, un avenant signé par
  // toutes les parties reste nécessaire ; on ne le génère pas automatiquement
  // ici, on guide vers "Modifier ce bail" qui régénère déjà le PDF à partir de
  // l'état courant du bail.
  async function promoteCoTenantToPrimary(leaseId: string) {
    const lease = leases.find((l: any) => l.id === leaseId);
    if (!lease?.co_tenant_id || !supabase) return;
    setPromotingCoTenant(true);
    setDepartureChoiceError(null);
    try {
      // Traité côté serveur (pas un simple .update() client) pour pouvoir aussi
      // envoyer l'email de trace immédiate avec le client admin, sans exposer la
      // clé Resend au navigateur — voir pages/api/landlord/promote-co-tenant.ts.
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) throw new Error("Session expirée. Reconnecte-toi.");
      const res = await fetch("/api/landlord/promote-co-tenant", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ userId, leaseId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || "Promotion impossible.");

      await refresh?.();
      setDepartureChoiceLeaseId(null);
      // Ne passe pas par departureTenantId/"locataires" : ce déclencheur suppose un
      // vrai départ (workflow EDL/caution) et, l'ancien locataire n'ayant plus aucun
      // bail actif après la promotion, il archiverait sa fiche instantanément et
      // sans explication — correct pour un départ classique, surprenant ici.
      navigateDeep("baux", { leaseId });
      setPromotionSuccess({ oldName: json.oldName, newName: json.newName });
    } catch (e: any) {
      setDepartureChoiceError(e?.message || "Impossible de mettre à jour le bail.");
    } finally {
      setPromotingCoTenant(false);
    }
  }

  // ── Index de recherche ────────────────────────────────────────────────────
  const searchItems = useMemo<SearchItem[]>(() => {
    const items: SearchItem[] = [];

    // Sections nav — avec synonymes dans sublabel
    const NAV_SUBLABELS: Partial<Record<LandlordSectionKey, string>> = {
      dashboard:      "accueil, vue d'ensemble, synthèse, résumé",
      locataires:     "locataire, résident, occupant, contact",
      biens:          "logement, appartement, studio, maison, immeuble, lot",
      baux:           "contrat, location, loyer, bail, révision",
      quittances:     "loyer, paiement, reçu, quittance, justificatif",
      finance:        "argent, compte, dépenses, recettes, comptabilité",
      performance:    "rentabilité, rendement, cash-flow, investissement",
      outils:         "simulateur, calculateur, outil, estimer",
      etat_des_lieux: "visite, clés, entrée, sortie, état du logement",
      messagerie:     "message, email, courrier, contacter",
      alertes:        "notification, rappel, alerte, mail automatique",
      inventaire:     "meubles, mobilier, équipement, meublé",
      parametres:     "compte, profil, réglages, configuration",
      documents:      "fichiers, PDF, pièces jointes, documents",
    };
    for (const key of navOrder) {
      const nav = LANDLORD_NAV_ITEMS[key];
      if (!nav) continue;
      items.push({ id: `s:${key}`, label: nav.label, sublabel: NAV_SUBLABELS[key], category: "section", icon: nav.icon, onSelect: () => onChangeTab(key) });
    }

    // Fonctionnalités intégrées — sublabels = mots-clés utilisateur (pas de jargon technique)
    const FEATURES: Array<{ label: string; sublabel: string; section: LandlordSectionKey }> = [
      // Baux
      { label: "Révision du loyer",         sublabel: "augmenter loyer, IRL, indice INSEE, indexation, révision annuelle", section: "baux" },
      { label: "Dépôt de garantie",          sublabel: "caution, remboursement, restitution, sortie locataire", section: "baux" },
      { label: "Renouvellement de bail",     sublabel: "reconduction, fin de bail, préavis, congé propriétaire", section: "baux" },
      { label: "Contrat de bail",            sublabel: "rédiger contrat, location, bail PDF, signature", section: "baux" },
      { label: "Encadrement des loyers",     sublabel: "zone tendue, plafond loyer, loyer de référence, Paris, Lyon", section: "baux" },
      // Quittances
      { label: "Quittance de loyer",         sublabel: "envoyer quittance, PDF, reçu, récépissé, justificatif paiement", section: "quittances" },
      { label: "Valider un paiement",        sublabel: "confirmer paiement, loyer reçu, encaisser, virement, prélèvement", section: "quittances" },
      { label: "Impayé / retard de loyer",  sublabel: "loyer non payé, relance, retard, impayé, recouvrement, dette", section: "quittances" },
      // Finance
      { label: "Grand livre",                sublabel: "comptabilité, écritures, transactions, historique, virements", section: "finance" },
      { label: "Charges récurrentes",        sublabel: "crédit, emprunt, assurance, copropriété, taxe foncière, frais fixes", section: "finance" },
      { label: "Trésorerie",                 sublabel: "graphique loyers, flux argent, entrées sorties, bilan mensuel", section: "finance" },
      // Performance
      { label: "Rentabilité",                sublabel: "rendement, cash-flow, ratio, bénéfice, calcul investissement, gain", section: "performance" },
      { label: "Plan d'action",              sublabel: "améliorer gestion, conseils, score, optimiser loyer, priorités", section: "performance" },
      // Outils
      { label: "Simulateur rentabilité",     sublabel: "calculer rendement, brut net, investir, retour sur investissement", section: "outils" },
      { label: "Simulateur révision IRL",    sublabel: "estimer nouveau loyer, calcul IRL, simulation augmentation loyer", section: "outils" },
      { label: "Vendre ou louer",            sublabel: "arbitrage, plus-value, comparateur, revendre, stratégie", section: "outils" },
      { label: "Calcul charges locatives",   sublabel: "répartition charges, eau, chauffage, TEOM, récupérer charges", section: "outils" },
      // Déclaration
      { label: "Déclaration fiscale",        sublabel: "impôts, revenus fonciers, 2044, réduction impôt, déductible", section: "finance" },
      { label: "LMNP",                       sublabel: "meublé, amortissement, bilan comptable, BIC réel, non professionnel", section: "finance" },
      { label: "Micro-foncier",              sublabel: "abattement 30%, nu, revenus fonciers, régime micro", section: "finance" },
      // État des lieux
      { label: "État des lieux d'entrée",   sublabel: "entrer locataire, remise clés, photos, inventaire état, signature", section: "etat_des_lieux" },
      { label: "État des lieux de sortie",  sublabel: "sortir locataire, rendre clés, dégradations, retenue caution", section: "etat_des_lieux" },
      // Documents & Modèles
      { label: "Modèles de lettres",         sublabel: "courrier, lettre révision, congé, relance, mise en demeure, LRAR", section: "documents" },
      { label: "Documents locataire",        sublabel: "partager fichiers, PDF, pièces jointes, attestation assurance", section: "documents" },
      // Alertes
      { label: "Alertes & rappels",          sublabel: "notification, rappel échéance, automatique, mail, loyer manquant", section: "alertes" },
      // Messagerie
      { label: "Envoyer un message",         sublabel: "contacter locataire, messagerie, email, courrier, notification", section: "messagerie" },
      // Inventaire
      { label: "Inventaire LMNP",             sublabel: "liste meubles, meublé, équipement, cuisine, literie, électroménager", section: "inventaire" },
      // Dashboard
      { label: "Score bailleur",             sublabel: "santé portefeuille, indicateur, performance globale, tableau de bord", section: "dashboard" },
      { label: "Risque climatique",          sublabel: "inondation, sécheresse, aléas naturels, DPE, passoire, zone risque", section: "dashboard" },
    ];
    for (const f of FEATURES) {
      items.push({ id: `fn:${f.label}`, label: f.label, sublabel: f.sublabel, category: "fonction", onSelect: () => onChangeTab(f.section) });
    }

    // Baux actifs
    for (const l of leases) {
      if (["archived", "ended"].includes(String((l as any).status || ""))) continue;
      const prop = propertyById.get((l as any).property_id);
      const ten  = tenantById.get((l as any).tenant_id);
      const name = ten?.full_name || (l as any).tenant_name;
      if (!name) continue;
      items.push({ id: `bail:${(l as any).id}`, label: name, sublabel: (prop as any)?.label || (prop as any)?.city, category: "bail", onSelect: () => onChangeTab("baux") });
    }

    // Biens
    for (const p of properties) {
      const label = (p as any).label || (p as any).city;
      if (!label) continue;
      items.push({ id: `bien:${(p as any).id}`, label, sublabel: (p as any).city !== label ? (p as any).city : undefined, category: "bien", onSelect: () => onChangeTab("biens") });
    }

    // Locataires
    for (const t of tenants) {
      if (!(t as any).full_name) continue;
      items.push({ id: `loc:${(t as any).id}`, label: (t as any).full_name, sublabel: (t as any).email || undefined, category: "locataire", onSelect: () => onChangeTab("locataires") });
    }

    return items;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navOrder, leases, properties, tenants, propertyById, tenantById]);

  // ── Cmd+K → focus barre de recherche ─────────────────────────────────────
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (sidebarCollapsed) setSidebarCollapsed(false);
        setTimeout(() => searchInputRef.current?.focus(), 50);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sidebarCollapsed]);

  const lockedSection = useMemo<LockedSectionConfig | null>(() => {
    if (permissionsLoading) return null;
    if (active === "performance" && !canUsePerformance) {
      return {
        eyebrow: "Fonctionnalité lokt·plus",
        title: "Sachez enfin si chacun de vos biens vous rapporte vraiment",
        desc:
          "lokt·plus transforme vos loyers, charges et crédit déjà saisis en rendement, cash-flow et plan d’action concret par logement — plus besoin d’un tableur à jour à côté.",
        requiredPlan: "lokt·plus",
        planId: "landlord_15",
        cta: "Débloquer le pilotage performance",
        features: [
          "Rendement net et cash-flow calculés automatiquement, bien par bien",
          "Plan d’action priorisé : le bien qui vous coûte de l’argent, identifié en un coup d’œil",
          "Alertes concrètes : vacance locative, retard de loyer, caution non encaissée, révision IRL oubliée",
          "Simulateur de renégociation de crédit basé sur les taux de marché réels",
          "Comparatif micro-foncier / réel pour repérer les économies d’impôt possibles",
          "Jusqu’à 15 logements actifs",
        ],
        preview: (
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label="Rendement brut" value="6,2 %" tone="emerald" />
            <StatCard label="Cash-flow mensuel" value="+180 €" tone="indigo" />
            <StatCard label="Charges / loyers" value="18 %" />
          </div>
        ),
      };
    }
    if (active === "outils" && !canUseTools) {
      return {
        eyebrow: "Fonctionnalité lokt·plus",
        title: "Les calculs fastidieux, faits pour vous en quelques secondes",
        desc:
          "Répartition d’eau au prorata des relevés, charges par tantièmes, régularisation TEOM… lokt·plus fait le calcul et garde la trace justificative, là où un tableur vous fait tout refaire à la main chaque année.",
        requiredPlan: "lokt·plus",
        planId: "landlord_15",
        cta: "Débloquer la boîte à outils",
        features: [
          "Facturation eau au prorata des relevés, par compteur, avec historique et justificatifs",
          "Répartition des charges de copropriété par lot, à partir des tantièmes",
          "TEOM récupérable isolée automatiquement depuis l’avis de taxe foncière",
          "Régularisation annuelle des charges : provisions versées vs dépenses réelles, solde calculé",
          "Calculateur de préavis légal (bail vide/meublé, zone tendue, auteur du congé)",
          "Simulateurs de décision : LMNP vs location nue, révision IRL, conserver ou vendre",
        ],
        preview: (
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label="Répartition eau" value="42,80 €" tone="indigo" />
            <StatCard label="TEOM régularisée" value="96,00 €" />
            <StatCard label="Charges tantièmes" value="211,50 €" tone="emerald" />
          </div>
        ),
      };
    }
    if (active === "candidatures" && !canUseCandidatures) {
      return {
        eyebrow: "Fonctionnalité lokt·one",
        title: "Choisissez votre locataire sur des données, pas sur un feeling",
        desc:
          "Publiez votre annonce, lokt génère un lien unique à partager où vous voulez. Chaque candidat dépose son dossier directement en ligne — plus besoin de courir après les pièces manquantes par email. lokt calcule un score sur 100 pour chaque profil, vous comparez d’un coup d’œil, et un clic suffit pour créer le bail avec les infos du candidat déjà remplies.",
        requiredPlan: "lokt·one",
        planId: "landlord_5",
        cta: "Débloquer les candidatures",
        features: [
          "Lien unique généré en 2 minutes, à partager n’importe où",
          "Le candidat dépose son dossier en ligne, sans allers-retours email",
          "Score automatique sur 100 (revenus, stabilité, garant, pièces fournies)",
          "Classement des candidats mis à jour en temps réel",
          "Un clic pour créer le bail — coordonnées et revenus déjà repris, sans ressaisie",
          "Agenda de visite intégré : proposez des créneaux, les candidats réservent eux-mêmes",
          "Dossiers non retenus supprimés automatiquement à la clôture, conforme RGPD",
        ],
        preview: (
          <div className="space-y-2 text-left">
            {[
              { name: "Camille R.", score: 92 },
              { name: "Antoine D.", score: 78 },
              { name: "Sophie M.", score: 64 },
            ].map((c) => (
              <div key={c.name} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-2.5">
                <span className="text-sm font-medium text-slate-800">{c.name}</span>
                <span className={`text-sm font-semibold ${c.score >= 85 ? "text-emerald-600" : c.score >= 70 ? "text-amber-600" : "text-slate-500"}`}>
                  Score {c.score}/100
                </span>
              </div>
            ))}
          </div>
        ),
      };
    }
    if (active === "messagerie" && !canShareDocuments) {
      return {
        eyebrow: "Fonctionnalité lokt·one",
        title: "Un canal direct avec vos locataires, sans donner votre numéro perso",
        desc:
          "Chaque locataire invité sur son espace peut vous écrire directement — question sur un paiement, une panne, un document. Tout reste centralisé et tracé dans lokt, pas éparpillé entre SMS et emails.",
        requiredPlan: "lokt·one",
        planId: "landlord_5",
        cta: "Débloquer la messagerie",
        features: [
          "Un fil de discussion par locataire, centralisé et privé — fini les échanges par SMS ou numéro perso",
          "Le locataire est notifié par email à chaque nouveau message, aucune demande ne se perd",
          "Accusé de lecture horodaté : sachez quand votre message a été vu",
          "Historique conservé avec le dossier du bail, consultable à tout moment",
          "Inclus avec le portail locataire lokt·one : quittances, bail et état des lieux en ligne pour le locataire",
          "Activable ou désactivable par locataire, à tout moment",
        ],
        preview: (
          <div className="space-y-2 text-left">
            {[
              { name: "Paul T.", msg: "Bonjour, le chauffe-eau fait un bruit bizarre depuis hier.", time: "09:14" },
              { name: "Camille R.", msg: "Merci pour la quittance, tout est en ordre 👍", time: "Hier" },
            ].map((c) => (
              <div key={c.name} className="rounded-xl border border-slate-200 bg-white px-4 py-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-800">{c.name}</span>
                  <span className="text-xs text-slate-400">{c.time}</span>
                </div>
                <p className="mt-0.5 truncate text-sm text-slate-600">{c.msg}</p>
              </div>
            ))}
          </div>
        ),
      };
    }
    return null;
  }, [active, canUsePerformance, canUseTools, canShareDocuments, canUseCandidatures, permissionsLoading]);

  const content = useMemo(() => {
    if (!userId) {
      return (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Chargement utilisateur… (userId manquant)
        </div>
      );
    }

    if (lockedSection) return <LockedPremiumSection config={lockedSection} />;

    switch (active) {
      case "dashboard":
        return (
          <SectionDashboard
            userId={userId}
            onGo={onChangeTab}
            onNavigateDeep={navigateDeep}
            onRefresh={refresh}
            onOpenAssistant={openAssistant}
            eventsRefreshKey={eventsRefreshKey}
            planLabel={planLabel}
            plan={plan}
            // Toujours affiché : la caution à restituer est une obligation légale
            // indépendante de l'accès aux candidatures, qui ne doit pas la masquer.
            showTransitionPanel
            propertiesCount={properties.length}
            properties={properties}
            propertyLots={propertyLots}
            propertyFinance={propertyFinance}
            tenantsCount={tenants.length}
            leasesCount={leases.length}
            monthRange={monthRange}
            monthlyExpected={monthlyExpected}
            monthlyPaid={monthlyPaid}
            lateCount={lateCount}
            depositTotal={depositTotal}
            healthScore={healthScore}
            alerts={alerts}
            activeLeases={activeLeases}
            leases={leases}
            payments={payments}
            receipts={receipts}
            leaseIdsWithContract={leaseIdsWithContract}
            leaseContractGeneratedAtByLease={leaseContractGeneratedAtByLease}
            propertyById={propertyById}
            tenantById={tenantById}
            profile={profile}
            profileLoaded={profileLoaded}
            onPrepareDeparture={handlePrepareDeparture}
          />
        );

      case "biens":
        return <SectionBiens userId={userId} properties={properties} propertyLots={propertyLots} leases={leases} tenants={tenants} photos={photos} onRefresh={refresh} deepLink={deepLink} onNavigateDeep={navigateDeep} />;

      case "locataires":
        return (
          <SectionLocataires
            userId={userId}
            userEmail={userEmail}
            tenants={tenants}
            leases={leases}
            properties={properties}
            propertyLots={propertyLots}
            payments={payments}
            onRefresh={refresh}
            deepLink={deepLink}
            initialDepartureTenantId={departureTenantId}
            onDepartureOpened={() => setDepartureTenantId(null)}
            onOpenExitInventory={() => onChangeTab("etat_des_lieux")}
            onNavigateDeep={navigateDeep}
            onPrepareDeparture={handlePrepareDeparture}
            onContactTenant={(tenantId) => {
              setMessagingTenantId(tenantId);
              onChangeTab("messagerie");
            }}
          />
        );

      case "baux":
        return (
          <SectionBaux
            userId={userId}
            userEmail={userEmail}
            leases={leases}
            properties={properties}
            propertyLots={propertyLots}
            tenants={tenants}
            payments={payments}
            receipts={receipts}
            onRefresh={refresh}
            deepLink={deepLink}
            onNavigateDeep={navigateDeep}
            onPrepareDeparture={handlePrepareDeparture}
          />
        );

      case "quittances":
        return (
          <SectionQuittances
            userId={userId}
            userEmail={userEmail}
            landlord={landlord}
            receipts={receipts}
            leases={leases}
            payments={payments} // ✅ AJOUT (important pour Payé / À payer / Retards)
            propertyById={propertyById}
            propertyLots={propertyLots}
            tenantById={tenantById}
            onRefresh={refresh}
          />
        );

      case "messagerie":
        return <SectionMessagerie initialTenantId={messagingTenantId} onTenantSelected={() => setMessagingTenantId(null)} />;

      case "alertes":
        return <SectionAlertes userId={userId} plan={plan} />;

      case "finance":
        return (
          <SectionFinance
            userId={userId}
            leases={leases}
            payments={payments}
            receipts={receipts}
            propertyById={propertyById}
            properties={properties}
            onRefresh={refresh}
            deepLink={deepLink}
            onOpenAssistant={openAssistant}
          />
        );

      case "performance":
        return <SectionPerformance userId={userId} leases={leases} propertyLots={propertyLots} payments={payments} propertyById={propertyById} onNavigateDeep={navigateDeep} />;

      case "outils":
        return <SectionOutils userId={userId} properties={properties} propertyLots={propertyLots} leases={leases} tenants={tenants} plan={plan} onRefresh={refresh} />;

      case "etat_des_lieux":
        return <SectionEtatDesLieux userId={userId} leases={leases} properties={properties} propertyLots={propertyLots} tenants={tenants} propertyFinance={propertyFinance} onRefresh={refresh} onNavigateToBaux={() => onChangeTab("baux")} onNavigateToInventaire={() => onChangeTab("inventaire")} deepLink={deepLink} />;

      case "inventaire":
        return <SectionInventaire userId={userId} properties={properties} propertyLots={propertyLots} propertyFinance={propertyFinance} leases={leases} deepLink={deepLink} />;

      case "candidatures":
        return <SectionCandidatures userId={userId} onNavigate={setActive} onNavigateDeep={navigateDeep} onRefresh={refresh} />;

      case "documents":
        return <SectionDocumentsTemplates userId={userId} userEmail={userEmail} properties={properties} tenants={tenants} leases={leases} profile={profile} />;



      default:
        return (
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          Onglet inconnu : <span className="font-mono">{String(active)}</span>
        </div>
      );
    }
  }, [
    active,
    departureTenantId,
    messagingTenantId,
    plan,
    lockedSection,
    userId,
    userEmail,
    properties,
    propertyFinance,
    tenants,
    leases,
    payments,
    receipts,
    photos,
    propertyById,
    tenantById,
    refresh,
    landlord,
    monthRange,
    monthlyExpected,
    monthlyPaid,
    lateCount,
    depositTotal,
    alerts,
    activeLeases,
    leaseIdsWithContract,
    navOrder,
    eventsRefreshKey,
  ]);

  const activeLabel = LANDLORD_NAV_ITEMS[active]?.label || "Espace bailleur";

  return (
    <div>
      {/* ── Mobile sticky header (hidden on desktop) ─────────── */}
      <div className="sticky top-0 z-30 mb-3 border-b border-slate-200 bg-white/90 px-3 py-2 backdrop-blur-xl lg:hidden">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[0.68rem] font-semibold lowercase tracking-[0.2em] text-slate-500">lokt.fr</p>
            <p className="truncate text-base font-semibold text-slate-950">{activeLabel}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full border border-[#635bff]/20 bg-[#635bff]/5 px-2.5 py-1 text-[0.68rem] font-semibold text-[#4f46e5]">
              Santé {healthScore}
            </span>
            {onToggleDark && (
              <button
                type="button"
                onClick={onToggleDark}
                className={`flex h-8 w-8 items-center justify-center rounded-full transition ${
                  isDark
                    ? "bg-[#635bff]/15 text-[#9b96ff]"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
                aria-label={isDark ? "Mode clair" : "Mode sombre"}
              >
                {isDark ? (
                  <SunIcon className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <MoonIcon className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* ── Desktop sidebar — position:fixed, collapsible ──────── */}
      <aside
        className="fixed bottom-0 left-0 top-[4.5rem] z-20 hidden overflow-hidden lg:block"
        style={{
          width: sidebarCollapsed ? "72px" : "280px",
          padding: sidebarCollapsed ? "8px" : "12px",
          transition: "width 280ms cubic-bezier(0.4,0,0.2,1), padding 280ms cubic-bezier(0.4,0,0.2,1)",
        }}
      >
        <SidebarNav
          active={active}
          onChange={onChangeTab}
          healthScore={healthScore}
          overLimit={overLimit}
          navOrder={navOrder}
          isDark={isDark}
          onToggleDark={onToggleDark}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebar}
          onContactClick={() => setContactOpen(true)}
          searchItems={searchItems}
          searchInputRef={searchInputRef}
          navBadges={{
            ...(submittedCandidaturesCount > 0 ? { candidatures: submittedCandidaturesCount } : {}),
            ...(unreadMessagesCount > 0 ? { messagerie: unreadMessagesCount } : {}),
          }}
        />
      </aside>

      {/* ── Contenu principal — décalé à droite du sidebar (desktop only) ── */}
      <div
        style={{
          paddingLeft: sidebarPad,
          transition: "padding-left 280ms cubic-bezier(0.4,0,0.2,1)",
        }}
      >
        <div className="px-3 pb-24 pt-2 sm:px-4 sm:pb-24 sm:pt-4 lg:px-6 lg:py-6 lg:pb-10">


          {/* Rent feedback banner */}
          {rentFeedback ? (
            <div
              className={
                "mb-4 rounded-3xl border p-4 shadow-sm " +
                (rentFeedback.tone === "emerald"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-950"
                  : rentFeedback.tone === "amber"
                  ? "border-amber-200 bg-amber-50 text-amber-950"
                  : "border-red-200 bg-red-50 text-red-900")
              }
            >
              <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                <div>
                  <p className="text-sm font-semibold">{rentFeedback.title}</p>
                  <p className="mt-1 text-sm opacity-90">{rentFeedback.desc}</p>
                </div>
                <button
                  type="button"
                  onClick={() => router.replace("/espace-bailleur?tab=quittances", undefined, { shallow: true })}
                  className="self-start rounded-full border border-current/20 bg-white/70 px-3 py-1.5 text-xs font-semibold hover:bg-white md:self-auto"
                >
                  Masquer
                </button>
              </div>
            </div>
          ) : null}

          <section className="min-w-0 space-y-4">{content}</section>
        </div>
        <div className="pb-24 lg:pb-0">
          <div className="border-t border-slate-200 bg-slate-50 px-4 py-4 text-center">
            <a
              href="https://fr.trustpilot.com/review/lokt.fr"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-[#635bff]"
            >
              <span aria-hidden className="text-[#00b67a]">★★★★★</span>
              Vous appréciez lokt.fr ? Laissez un avis sur Trustpilot
            </a>
          </div>
          <AppFooter />
        </div>
      </div>

      {/* ── Mobile bottom nav ─────────────────────────────────── */}
      <MobileBottomNav
        active={active}
        onChange={onChangeTab}
        moreOpen={mobileMoreOpen}
        setMoreOpen={setMobileMoreOpen}
        navOrder={navOrder}
        onContactClick={() => { setMobileMoreOpen(false); setContactOpen(true); }}
        onDeclareEventClick={openEventModal}
      />

      {/* ── Modal contact (desktop + mobile) ─────────────────── */}
      <ContactChat open={contactOpen} onClose={() => setContactOpen(false)} />

      {/* ── Déclarer un événement — pastille flottante séparée, desktop only ──
          Volontairement un second bouton indépendant plutôt qu'une entrée
          cachée dans le menu de Loky : les deux font des choses différentes
          (Loky = chatbot, celui-ci = ouvre directement le formulaire), les
          mélanger derrière un seul bouton rendait cette action invisible
          ("apparaît de nulle part" dixit le retour direct) à qui ne cherche
          qu'à ouvrir Loky. Masqué sur mobile (retour direct : deux pastilles
          empilées + la barre de nav à 5 icônes, ça fait trop de chrome fixe
          sur un petit écran, et ça recouvrait carrément des tuiles de
          contenu) — sur mobile, la même action vit dans le menu "Plus" de
          MobileBottomNav à la place. Visible sur tout le cockpit bailleur
          (pas une section précise), juste au-dessus du bouton Loky. */}
      {!assistantOpen && (
        <button
          type="button"
          onClick={openEventModal}
          className="group fixed bottom-[6.25rem] right-6 z-40 hidden h-14 items-center overflow-hidden rounded-full bg-white shadow-[0_12px_30px_rgba(15,23,42,0.18)] ring-1 ring-slate-200 transition-all duration-300 hover:ring-violet-300 lg:flex lg:hover:pl-5"
          aria-label="Déclarer un événement"
          title="Déclarer un événement"
        >
          <span className="hidden max-w-0 overflow-hidden whitespace-nowrap text-sm font-semibold text-violet-700 opacity-0 transition-all duration-300 lg:inline-block lg:group-hover:mr-3 lg:group-hover:max-w-[11rem] lg:group-hover:opacity-100">
            Déclarer un événement
          </span>
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-violet-50">
            <WrenchScrewdriverIcon className="h-6 w-6 text-violet-600" aria-hidden="true" />
          </span>
        </button>
      )}

      {/* ── Loky — bouton flottant, visible sur toutes les sections ──
          Sur desktop (lg:), au survol : le bouton s'élargit vers la gauche
          (padding + max-width du label animés), donnant l'impression que
          l'icône — toujours ancrée à droite — glisse vers la gauche pour
          laisser apparaître "Discutez avec Loky". Comportement inchangé sur
          mobile (le label reste hidden, pas de vrai hover tactile fiable). */}
      {!assistantOpen && (
        <button
          type="button"
          onClick={() => setAssistantOpen(true)}
          className="group fixed bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] right-4 z-40 flex h-14 items-center overflow-hidden rounded-full bg-gradient-to-r from-indigo-700 to-cyan-500 shadow-[0_18px_40px_rgba(79,70,229,0.35)] transition-all duration-300 hover:opacity-95 lg:bottom-6 lg:right-6 lg:hover:pl-5"
          aria-label="Ouvrir Loky"
          title="Loky"
        >
          <span className="hidden max-w-0 overflow-hidden whitespace-nowrap text-sm font-semibold text-white opacity-0 transition-all duration-300 lg:inline-block lg:group-hover:mr-3 lg:group-hover:max-w-[11rem] lg:group-hover:opacity-100">
            Discutez avec Loky
          </span>
          <span className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full">
            <img src="/loky-avatar.png" alt="Loky" className="h-full w-full object-cover" />
          </span>
        </button>
      )}

      {eventModalOpen ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/30 px-4 py-8 backdrop-blur-[1px]"
          onClick={(e) => { if (e.target === e.currentTarget) setEventModalOpen(false); }}
        >
          <div
            className="event-modal-3d w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-[0_2px_6px_-2px_rgba(15,23,42,0.12),0_24px_48px_-16px_rgba(15,23,42,0.35)]"
            style={{ transformStyle: "preserve-3d" }}
          >
            <style jsx>{`
              .event-modal-3d {
                animation: event-modal-pop-in 0.32s cubic-bezier(0.16, 1, 0.3, 1) both;
              }
              @keyframes event-modal-pop-in {
                from {
                  opacity: 0;
                  transform: perspective(1200px) rotateX(10deg) scale(0.93) translateY(14px);
                }
                to {
                  opacity: 1;
                  transform: perspective(1200px) rotateX(0deg) scale(1) translateY(0);
                }
              }
              @media (prefers-reduced-motion: reduce) {
                .event-modal-3d {
                  animation: none;
                }
              }
            `}</style>
            <div className="flex items-start justify-between gap-3 px-5 pb-4 pt-5">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#635bff] to-[#00d4ff] shadow-sm">
                  <WrenchScrewdriverIcon className="h-5 w-5 text-white" aria-hidden="true" />
                </div>
                <div>
                  <p className="text-base font-bold text-slate-900">Déclarer un événement</p>
                  <p className="text-xs text-slate-500">Sinistre, réparation, entretien — garde une trace, pièce jointe comprise.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEventModalOpen(false)}
                className="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              >
                <XMarkIcon className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-slate-600">Bien</span>
                <NiceSelect
                  icon={HomeModernIcon}
                  value={eventForm.propertyId}
                  onChange={(value) => setEventForm((f) => ({ ...f, propertyId: value, lotId: "" }))}
                  placeholder="Choisir…"
                  options={activeEventProperties.map((p: any) => ({
                    value: p.id,
                    label: p.label || p.address_line1 || "Bien",
                    subtitle: p.city || undefined,
                  }))}
                />
              </label>

              {eventLotsForSelectedProperty.length > 0 ? (
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-slate-600">Lot</span>
                  <NiceSelect
                    icon={BuildingOfficeIcon}
                    value={eventForm.lotId}
                    onChange={(value) => setEventForm((f) => ({ ...f, lotId: value }))}
                    placeholder="Tout l'immeuble"
                    options={eventLotsForSelectedProperty.map((l: any) => ({ value: l.id, label: l.label }))}
                  />
                </label>
              ) : null}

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

              {eventFormError ? <p className="text-xs text-red-600">{eventFormError}</p> : null}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEventModalOpen(false)}
                  className="rounded-full px-3 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={submitEventModal}
                  disabled={eventFormSubmitting}
                  className="rounded-full bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-violet-700 disabled:opacity-60"
                >
                  {eventFormSubmitting ? "Enregistrement…" : "Enregistrer"}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      <AssistantChat
        open={assistantOpen}
        onClose={() => setAssistantOpen(false)}
        onNavigate={(section, link) => navigateDeep(section as LandlordSectionKey, link)}
        initialMessage={assistantPreset}
      />

      {/* ── Choix du départ sur un bail avec colocataire ───────── */}
      {departureChoiceLeaseId ? (() => {
        const lease = leases.find((l: any) => l.id === departureChoiceLeaseId);
        if (!lease) return null;
        const tenantName = tenantById.get(lease.tenant_id)?.full_name || (lease as any).tenant_name || "Le locataire";
        const coTenantName = tenantById.get((lease as any).co_tenant_id)?.full_name || (lease as any).co_tenant_name || "Le colocataire";
        return (
          <div className="fixed inset-0 z-[220] flex items-end justify-center p-4 sm:items-center">
            <button
              type="button"
              className="absolute inset-0 bg-slate-950/30"
              onClick={() => !promotingCoTenant && setDepartureChoiceLeaseId(null)}
              aria-label="Fermer"
            />
            <div className="relative w-full max-w-md rounded-3xl border border-slate-200 bg-white p-5 shadow-2xl">
              <p className="text-sm font-semibold text-slate-950">Qui quitte le logement ?</p>
              <p className="mt-1 text-xs leading-5 text-slate-600">
                Ce bail a un locataire ({tenantName}) et un colocataire ({coTenantName}) — le départ n'est pas le même
                selon qui s'en va.
              </p>
              {departureChoiceError ? (
                <p className="mt-3 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700">{departureChoiceError}</p>
              ) : null}
              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  disabled={promotingCoTenant}
                  onClick={() => runFullDeparture(departureChoiceLeaseId)}
                  className="w-full rounded-xl border border-slate-200 bg-white p-3 text-left text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                >
                  Les deux quittent le logement
                  <span className="block text-xs font-normal text-slate-500">Le bail se termine — parcours de départ habituel.</span>
                </button>
                <button
                  type="button"
                  disabled={promotingCoTenant}
                  onClick={() => promoteCoTenantToPrimary(departureChoiceLeaseId)}
                  className="w-full rounded-xl border border-slate-200 bg-white p-3 text-left text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                >
                  {promotingCoTenant ? "Mise à jour…" : `Seulement ${tenantName} (locataire principal)`}
                  <span className="block text-xs font-normal text-slate-500">
                    Le bail continue avec {coTenantName} comme locataire principal — pense à formaliser le changement
                    par un avenant signé (régénère le bail depuis "Bail").
                  </span>
                </button>
              </div>
              {/* Pas un vrai "départ" au sens de ce bouton (pas d'EDL, pas de caution, le
                  bail continue à l'identique) — un simple lien vers "Modifier", pas une
                  action au même niveau que les deux ci-dessus. */}
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Seulement {coTenantName} qui part, {tenantName} reste ? Ce n'est pas un départ — retire le
                colocataire directement depuis{" "}
                <button
                  type="button"
                  onClick={() => {
                    setDepartureChoiceLeaseId(null);
                    navigateDeep("baux", { leaseId: departureChoiceLeaseId! });
                  }}
                  className="font-semibold text-[#635bff] underline underline-offset-2 hover:text-[#4f47cc]"
                >
                  "Modifier" sur ce bail
                </button>
                .
              </p>
              <button
                type="button"
                onClick={() => !promotingCoTenant && setDepartureChoiceLeaseId(null)}
                disabled={promotingCoTenant}
                className="mt-3 text-xs font-semibold text-slate-500 underline underline-offset-2 hover:text-slate-700 disabled:opacity-50"
              >
                Annuler
              </button>
            </div>
          </div>
        );
      })() : null}

      {/* ── Confirmation après promotion du colocataire ────────── */}
      {promotionSuccess ? (
        <div className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-2xl border border-emerald-200 bg-white p-4 shadow-2xl sm:inset-x-auto sm:right-6">
          <div className="flex items-start justify-between gap-3">
            <p className="text-sm font-semibold text-slate-950">Bail mis à jour ✅</p>
            <button
              type="button"
              onClick={() => setPromotionSuccess(null)}
              className="shrink-0 text-slate-400 hover:text-slate-600"
              aria-label="Fermer"
            >
              <XMarkIcon className="h-4 w-4" />
            </button>
          </div>
          <p className="mt-1 text-xs leading-5 text-slate-600">
            {promotionSuccess.newName} est maintenant locataire principal de ce bail. La fiche de{" "}
            {promotionSuccess.oldName} a été archivée automatiquement — restaure-la depuis Locataires si son départ
            n'était pas définitif. Il reste une chose à faire toi-même : régénère et fais signer un avenant depuis
            "Bail" (les parties ont changé).
          </p>
        </div>
      ) : null}
    </div>
  );
}

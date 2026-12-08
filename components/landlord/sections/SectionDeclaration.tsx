import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { supabase } from "../../../lib/supabaseClient";
import type { Property } from "../../../lib/landlord/types";
import { computeLoanAmortization } from "../../../lib/landlord/loanAmortization";
import { usePermissions } from "../../PermissionProvider";
import { planAllowsPerformance } from "../../../lib/permissions";
import { LockedPremiumSection, StatCard } from "../LockedPremiumSection";

type Regime = "lmnp_micro" | "lmnp_reel" | "nu_micro" | "nu_reel" | "pinel";
// Depuis la loi Le Meur (n°2024-1039 du 19/11/2024, applicable aux revenus 2025
// déclarés en 2026) : meuble_saisonnier (tourisme non classé) → abattement 30 %,
// seuil 15 000 € ; meuble_saisonnier_classe (tourisme classé) → abattement 50 %,
// seuil 77 700 € (aligné sur la location longue durée, fini le régime à 71 %/188 700 €).
type LocationKind = "meuble_longue" | "meuble_saisonnier" | "meuble_saisonnier_classe";

type Stored = {
  id: string;
  data: Record<string, unknown>;
};

type Transaction = {
  id: string;
  user_id: string;
  property_id: string | null;
  occurred_at: string;
  direction: "in" | "out";
  status: "expected" | "received" | "paid";
  category: string;
  label: string | null;
  amount: number;
  notes: string | null;
  is_recurring?: boolean | null;
  recurrence_parent_id?: string | null;
};

type ImportTotals = {
  rows: Transaction[];
  grossRent: number;
  chargesRecovered: number;
  otherIncome: number;
  propertyTax: number;
  insurance: number;
  copro: number;
  repairs: number;
  managementFees: number;
  utilities: number;
  otherExpenses: number;
};

type PropertyFinance = {
  property_id: string;
  tax_regime?: string | null;
  purchase_price?: number | null;
  notary_fees?: number | null;
  agency_fees?: number | null;
  works?: number | null;
  loan_interest_monthly?: number | null;
  loan_insurance_monthly?: number | null;
  cfe_yearly?: number | null;
  loan_amount?: number | null;
  loan_rate_percent?: number | null;
  loan_start_date?: string | null;
  loan_duration_months?: number | null;
  loan_deferral_type?: "partial" | "total" | null;
  loan_deferral_months?: number | null;
};

type Props = {
  userId: string;
  properties?: Property[];
  propertyFinance?: PropertyFinance[];
};

function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(" ");
}

function eur(n: number) {
  if (!Number.isFinite(n)) return "0 €";
  return new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(n);
}

function toNumber(v: unknown) {
  const n = typeof v === "number" ? v : parseFloat(String(v || "").replace(",", "."));
  return Number.isFinite(n) ? Math.max(0, n) : 0;
}

function currentYear() {
  return new Date().getFullYear();
}

function yearRange(year: number) {
  return { start: `${year}-01-01`, end: `${year}-12-31` };
}

// FR-locale number for CSV (comma decimal, no currency symbol)
function csvNum(n: number) {
  if (!Number.isFinite(n)) return "0";
  return n.toFixed(2).replace(".", ",");
}

function csvCell(value: string | number | null | undefined) {
  const raw = value == null ? "" : String(value);
  return `"${raw.replace(/"/g, '""')}"`;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <p className="text-[0.7rem] uppercase tracking-[0.18em] text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold text-slate-900">{value}</p>
      {sub ? <p className="mt-1 text-xs text-slate-600">{sub}</p> : null}
    </div>
  );
}

function Field({ label, value, onChange, hint }: { label: string; value: number; onChange: (v: number) => void; hint?: string }) {
  return (
    <div className="space-y-1">
      <label className="text-xs font-semibold text-slate-700">{label}</label>
      {hint ? <p className="text-[0.7rem] text-slate-500 leading-4">{hint}</p> : null}
      <input
        type="number"
        value={value}
        onChange={(e) => onChange(toNumber(e.target.value))}
        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
        min={0}
      />
    </div>
  );
}

const REGIME_LABELS: Record<Regime, string> = {
  lmnp_micro: "LMNP · Micro-BIC",
  lmnp_reel: "LMNP · Réel",
  nu_micro: "Location nue · Micro-foncier",
  nu_reel: "Location nue · Réel",
  pinel: "Pinel",
};

function regimeLabel(regime: Regime) {
  return REGIME_LABELS[regime] || regime;
}

function statusToneClass(tone: "emerald" | "amber" | "red" | "slate") {
  if (tone === "emerald") return "border-emerald-200 bg-emerald-50 text-emerald-900";
  if (tone === "amber") return "border-amber-200 bg-amber-50 text-amber-900";
  if (tone === "red") return "border-red-200 bg-red-50 text-red-800";
  return "border-slate-200 bg-slate-50 text-slate-700";
}

// Catégories Finance qui ne sont pas des revenus fiscaux
// "deposit_retained" (retenue sur caution) doit aussi être exclue des recettes
// importées depuis Finance comme les deux autres : sans ça, une retenue tombe
// par défaut dans "otherIncome" (ligne 538, aucune catégorie "rent"/"charges_recovered"
// ne la capte), mélangée aux vraies autres recettes sans que l'utilisateur le sache.
const DEPOSIT_CATEGORIES = new Set(["deposit_collected", "deposit_returned", "deposit_retained", "deposit"]);

// Plafond légal d'imputation du déficit foncier sur le revenu global — le
// surplus éventuel se reporte 10 ans sur les revenus fonciers (jamais perdu,
// mais jamais imputable sur le revenu global au-delà de ce plafond). Un
// plafond doublé à 21 400 € existe pour des travaux de rénovation
// énergétique spécifiques (2023-2027) — pas détectable ici automatiquement,
// signalé en note plutôt qu'appliqué par défaut.
const DEFICIT_FONCIER_IMPUTABLE_CAP = 10_700;

// Taux de réduction d'impôt Pinel "classique" selon durée d'engagement et année d'acquisition —
// le dispositif a été dégressif en 2023 puis 2024 avant sa fermeture aux nouveaux investissements
// au 1er janvier 2025. Le "Pinel+" (logements répondant à des critères renforcés) conserve les
// taux d'origine même en 2023/2024, mais ce statut n'est pas saisi ici : à vérifier avec l'acte.
const PINEL_RATES_DEFAULT: Record<number, number> = { 6: 0.12, 9: 0.18, 12: 0.21 }; // ≤ 2022 et Pinel+
const PINEL_RATES_BY_YEAR: Record<number, Record<number, number>> = {
  2023: { 6: 0.105, 9: 0.15, 12: 0.175 },
  2024: { 6: 0.09, 9: 0.12, 12: 0.14 },
};

function pinelRateFor(acqYear: number, commitmentYears: number): number {
  if (acqYear >= 2025) return 0; // dispositif fermé aux nouveaux investissements depuis 2025
  const byYear = PINEL_RATES_BY_YEAR[acqYear];
  return (byYear ?? PINEL_RATES_DEFAULT)[commitmentYears] ?? PINEL_RATES_DEFAULT[commitmentYears] ?? 0.12;
}

export function SectionDeclaration({ userId, properties, propertyFinance }: Props) {
  const { loading: permissionsLoading, plan } = usePermissions();
  const isPremium = planAllowsPerformance(plan);

  const brandBg = "bg-gradient-to-r from-indigo-700 to-cyan-500";
  const brandText = "text-white";
  const brandHover = "hover:opacity-95";

  const safeProperties = Array.isArray(properties) ? properties : [];
  const propertyById = useMemo(() => new Map(safeProperties.map((p) => [p.id, p])), [safeProperties]);

  // Détecte un bailleur en société (SCI...) pour avertir que cet outil calcule une
  // déclaration à l'impôt sur le revenu (micro-foncier/BIC, abattements personnels) —
  // inapplicable telle quelle à une SCI à l'IS. Gap trouvé en audit le 2026-12-08 : ce
  // composant n'avait jusqu'ici aucun moyen de savoir que le bailleur est une société,
  // `company_name` (même champ utilisé par LeaseContractWizard.tsx pour détecter
  // `landlord_is_company`) n'étant lu nulle part ici.
  const [companyName, setCompanyName] = useState<string | null>(null);
  useEffect(() => {
    if (!supabase || !userId) return;
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from("profiles").select("company_name").eq("id", userId).maybeSingle();
      if (!cancelled) setCompanyName((data as { company_name?: string | null } | null)?.company_name || null);
    })();
    return () => { cancelled = true; };
  }, [userId]);

  // Grouper les biens par catégorie fiscale (depuis property_finance.tax_regime)
  const fiscalGroups = useMemo(() => {
    const lmnp: string[] = [];
    const nu: string[] = [];
    const pinel: string[] = [];
    for (const fin of propertyFinance || []) {
      const tr = fin.tax_regime || "";
      if (tr === "lmnp_micro" || tr === "lmnp_real") lmnp.push(fin.property_id);
      else if (tr === "nu_micro" || tr === "nu_real") nu.push(fin.property_id);
      else if (tr === "pinel") pinel.push(fin.property_id);
    }
    return { lmnp, nu, pinel };
  }, [propertyFinance]);

  const years = useMemo(() => {
    const y = currentYear();
    return [y, y - 1, y - 2, y - 3];
  }, []);

  const [year, setYear] = useState<number>(years[1] ?? currentYear() - 1);
  const [regime, setRegime] = useState<Regime>("lmnp_micro");

  // Pinel ne peut couvrir qu'UN SEUL bien à la fois dans ce dossier : contrairement au
  // nu/LMNP (où agréger plusieurs biens d'un même régime dans une seule déclaration est
  // correct), chaque investissement Pinel a sa propre année d'acquisition, son propre prix
  // et sa propre durée d'engagement — les mélanger fausserait le calcul de réduction. Bug
  // trouvé en audit le 2026-12-08 : l'ancien code dérivait toujours le 1er bien Pinel tout
  // en agrégeant les loyers de TOUS les biens Pinel dessus.
  const [pinelPropertyId, setPinelPropertyId] = useState<string | null>(null);
  useEffect(() => {
    if (!pinelPropertyId || !fiscalGroups.pinel.includes(pinelPropertyId)) {
      setPinelPropertyId(fiscalGroups.pinel[0] ?? null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiscalGroups.pinel.join(",")]);

  // IDs des biens contribuant au régime actif (après déclaration de `regime`)
  const relevantPropertyIds = useMemo(() => {
    if (regime.startsWith("lmnp")) return new Set(fiscalGroups.lmnp);
    if (regime.startsWith("nu")) return new Set(fiscalGroups.nu);
    if (regime === "pinel") return new Set(pinelPropertyId ? [pinelPropertyId] : []);
    return new Set<string>();
  }, [regime, fiscalGroups, pinelPropertyId]);

  // Hypothèses de l'estimation suggérée pour l'amortissement immobilier — volontairement
  // visibles et modifiables plutôt que cachées dans un calcul : lokt propose un point de
  // départ raisonnable, pas un calcul par composants (gros-œuvre/toiture/façades...) comme
  // le ferait un comptable — cf. discussion sur le positionnement "aide", pas "comptable".
  const [immoTerrainPercent, setImmoTerrainPercent] = useState(15);
  const [immoDurationYears, setImmoDurationYears] = useState(30);

  // Intérêts d'emprunt, assurance emprunteur et CFE sont saisis une fois pour toutes dans
  // Finance (mensualités) mais n'apparaissent jamais dans les transactions importées ci-dessous
  // (aucune catégorie de transaction ne correspond aux intérêts seuls) — sans ce calcul, ces
  // charges pourtant réelles et déductibles restent invisibles ici et finissent oubliées de la
  // déclaration transmise au comptable.
  const financeEstimates = useMemo(() => {
    const relevant = (propertyFinance || []).filter((f) => relevantPropertyIds.has(f.property_id));
    // Si loan_amount est renseigné, l'intérêt réel de l'année vient du tableau d'amortissement
    // (la part d'intérêts diminue chaque mois) — sinon, repli sur l'ancien chiffre fixe saisi à
    // la main pour les biens non migrés (voir lib/landlord/loanAmortization.ts).
    const interestAnnual = relevant.reduce((sum, f) => {
      if (f.loan_amount && f.loan_start_date && f.loan_duration_months) {
        const schedule = computeLoanAmortization({
          amount: Number(f.loan_amount),
          ratePercent: Number(f.loan_rate_percent || 0),
          startDate: f.loan_start_date,
          durationMonths: Number(f.loan_duration_months),
          deferralType: f.loan_deferral_type,
          deferralMonths: f.loan_deferral_months,
        });
        if (schedule) return sum + schedule.interestForYear(year);
      }
      return sum + toNumber(f.loan_interest_monthly) * 12;
    }, 0);
    // Estimation simplifiée de l'amortissement annuel du bâtiment : (prix d'achat + frais de
    // notaire + frais d'agence + travaux) moins la part terrain (non amortissable), divisé par
    // la durée choisie. Réutilise les mêmes données que Pinel (property_finance), déjà saisies
    // pour le prêt — jamais redemandées à l'utilisateur.
    const immoAmortizationAnnual = relevant.reduce((sum, f) => {
      const acqBase = (f.purchase_price || 0) + (f.notary_fees || 0) + (f.agency_fees || 0) + (f.works || 0);
      if (acqBase <= 0 || immoDurationYears <= 0) return sum;
      return sum + (acqBase * (1 - immoTerrainPercent / 100)) / immoDurationYears;
    }, 0);
    return {
      interestAnnual,
      loanInsuranceAnnual: relevant.reduce((sum, f) => sum + toNumber(f.loan_insurance_monthly) * 12, 0),
      cfeAnnual: relevant.reduce((sum, f) => sum + toNumber(f.cfe_yearly), 0),
      immoAmortizationAnnual: Math.round(immoAmortizationAnnual),
    };
  }, [propertyFinance, relevantPropertyIds, year, immoTerrainPercent, immoDurationYears]);

  const [locationKind, setLocationKind] = useState<LocationKind>("meuble_longue");
  // Recettes
  const [grossRent, setGrossRent] = useState(0);
  const [chargesRecovered, setChargesRecovered] = useState(0);
  const [otherIncome, setOtherIncome] = useState(0);
  const [depositReceived, setDepositReceived] = useState(0);

  // Charges déductibles communes
  const [interest, setInterest] = useState(0);
  const [insurance, setInsurance] = useState(0);
  const [propertyTax, setPropertyTax] = useState(0);
  const [copro, setCopro] = useState(0);
  const [repairs, setRepairs] = useState(0);
  const [managementFees, setManagementFees] = useState(0);
  const [utilities, setUtilities] = useState(0);
  const [otherExpenses, setOtherExpenses] = useState(0);
  // Empêche le bouton "Ajouter" l'assurance emprunteur estimée de compter le même
  // montant plusieurs fois (double-clic, ou nouvelle visite après l'avoir déjà
  // appliquée) — remis à false partout où insurance est réinitialisé/rechargé.
  const [loanInsuranceApplied, setLoanInsuranceApplied] = useState(false);

  // LMNP réel : amortissements du mobilier ET du bâtiment (hors terrain), tous deux
  // déductibles en LMNP non-pro réel sous la même règle (ne peut jamais créer de déficit).
  // ✅ Correction du 2026-12-08 : l'amortissement immobilier était absent — un commentaire
  // affirmait à tort que "l'immobilier n'est pas déductible en LMNP non-professionnel",
  // ce qui est faux (amortissable sur 25-40 ans, seul le terrain ne l'est pas). C'était le
  // poste le plus sous-estimé de l'outil, souvent bien plus lourd que le mobilier.
  const [amortizationMobilier, setAmortizationMobilier] = useState(0);
  const [amortizationImmobilier, setAmortizationImmobilier] = useState(0);
  // Stock d'amortissements non utilisés des exercices précédents (reportés indéfiniment en
  // LMNP non-pro) — un seul pool blended mobilier+immobilier, pas deux pools séparés : répartir
  // un plafonnement entre deux catégories d'actifs est un arbitrage comptable réel, sans règle
  // légale qui l'impose, et lokt ne doit pas se substituer à ce choix.
  const [lmnpCarryForward, setLmnpCarryForward] = useState(0);

  // Nu réel / Pinel : CFE (Cotisation Foncière des Entreprises)
  const [cfe, setCfe] = useState(0);

  // Déficit foncier reporté des exercices antérieurs (nu réel / Pinel) — ✅ ajouté le 2026-12-08.
  // Contrairement au LMNP (report illimité dans le temps, un seul pool suffit), le déficit
  // foncier a une vraie règle légale d'expiration à 10 ans qu'on ne peut pas se permettre
  // d'ignorer avec un simple total — d'où un registre par année d'origine plutôt qu'un
  // nombre unique, pour pouvoir expirer les plus anciens et avertir avant qu'ils n'expirent.
  type FoncierDeficitEntry = { year: number; amount: number };
  const [foncierDeficitLedger, setFoncierDeficitLedger] = useState<FoncierDeficitEntry[]>([]);

  // Pinel
  const [pinelAddress, setPinelAddress] = useState("");
  const [pinelAcqYear, setPinelAcqYear] = useState<number>(currentYear() - 1);
  const [pinelAcqPrice, setPinelAcqPrice] = useState(0);
  const [pinelCommitmentYears, setPinelCommitmentYears] = useState<number>(6);

  const [showGuide, setShowGuide] = useState(() => {
    try { return localStorage.getItem("lokt_decl_guide_dismissed") !== "1"; } catch { return true; }
  });
  const dismissGuide = () => {
    setShowGuide(false);
    try { localStorage.setItem("lokt_decl_guide_dismissed", "1"); } catch { /* noop */ }
  };

  const [loading, setLoading] = useState(false);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rowId, setRowId] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ImportTotals | null>(null);

  const isLmnp = regime.startsWith("lmnp");
  const isNu = regime.startsWith("nu");
  const isPinel = regime === "pinel";
  const isReal = regime.endsWith("reel");
  const isMicro = regime.endsWith("micro");

  // Recettes fiscales (hors dépôt de garantie)
  const receiptsTotal = grossRent + chargesRecovered + otherIncome;

  // Charges communes (toutes options) — hors CFE (spécifique nu réel)
  const commonCharges = interest + insurance + propertyTax + copro + repairs + managementFees + utilities + otherExpenses;

  // Abattement micro-BIC selon type de meublé (barème post loi Le Meur, revenus 2025+)
  // Longue durée / tourisme classé : 50% → base = 50%
  // Tourisme non classé : 30% → base = 70%
  const microBicRate = locationKind === "meuble_saisonnier" ? 0.7 : 0.5;
  const microBicBase = Math.max(0, receiptsTotal * microBicRate);

  // Micro-foncier : abattement 30% → base = 70%
  const microFoncierBase = Math.max(0, receiptsTotal * 0.7);

  // LMNP réel : calcul en deux étapes (règle fiscale : amortissements ne peuvent pas créer un déficit BIC non-pro)
  // Étape 1 : résultat avant amortissements — la CFE est déductible en LMNP réel comme en nu réel,
  // d'où son champ commun aux deux régimes (auparavant réservé au nu réel par erreur).
  const resultBeforeAmort = receiptsTotal - commonCharges - cfe;
  // Étape 2 : déficit BIC réel (charges > recettes, hors amortissements) — reportable 10 ans sur BIC non-pro
  const lmnpBicDeficit = Math.min(0, resultBeforeAmort);
  // Étape 3 : amortissements disponibles = mobilier N + stock reporté des années précédentes
  const amortizationTotal = amortizationMobilier + amortizationImmobilier + lmnpCarryForward;
  // Étape 4 : amortissements effectivement déduits (plafonnés au résultat disponible)
  const amortizationUsed = Math.min(amortizationTotal, Math.max(0, resultBeforeAmort));
  // Étape 5 : stock à reporter sur N+1 (sans limite de durée)
  const amortizationDeferred = amortizationTotal - amortizationUsed;
  // Résultat fiscal : 0 si amortissements couvrent, bénéfice sinon
  const realLmnpBase = Math.max(0, resultBeforeAmort) - amortizationUsed;

  // Nu réel : résultat net (peut être négatif → déficit foncier imputable 10 700 €/an sur revenu global)
  const realNuBase = receiptsTotal - commonCharges - cfe;
  const isFoncierReal = (isNu && isReal) || isPinel; // nu_reel ou pinel — le LMNP a son propre mécanisme (BIC), pas celui-ci

  // Règle BOFIP vérifiée (déficit foncier) : la part du déficit qui provient des intérêts
  // d'emprunt n'est JAMAIS imputable sur le revenu global, quel que soit son montant — elle se
  // reporte uniquement sur les revenus fonciers des 10 années suivantes. Seule la part venant
  // des AUTRES charges est imputable sur le revenu global, plafonnée à 10 700 €/an. Ordre de
  // calcul : d'abord les recettes couvrent les intérêts, puis ce qui reste couvre les autres
  // charges (CFE incluse) — pas une simple somme globale plafonnée comme le faisait le 1er fix.
  const netAfterInterest = receiptsTotal - interest;
  const deficitFromInterestOnly = isFoncierReal ? Math.max(0, -netAfterInterest) : 0;
  const incomeLeftForOtherCharges = Math.max(0, netAfterInterest);
  const otherChargesForFoncier = commonCharges - interest + cfe;
  const deficitFromOtherCharges = isFoncierReal ? Math.max(0, otherChargesForFoncier - incomeLeftForOtherCharges) : 0;
  // Part imputable cette année sur le revenu global (plafonnée, hors intérêts)
  const deficitImputableThisYear = Math.min(deficitFromOtherCharges, DEFICIT_FONCIER_IMPUTABLE_CAP);
  // Part qui part obligatoirement en report foncier (intérêts + surplus au-delà du plafond)
  const deficitToCarryThisYear = deficitFromInterestOnly + Math.max(0, deficitFromOtherCharges - DEFICIT_FONCIER_IMPUTABLE_CAP);

  // Registre des déficits fonciers reportés : consommé du plus ancien au plus récent contre un
  // résultat positif de l'année, les entrées de plus de 10 ans n'étant plus utilisables.
  const foncierLedgerActive = useMemo(
    () => (foncierDeficitLedger || []).filter((e) => e.year + 10 >= year).sort((a, b) => a.year - b.year),
    [foncierDeficitLedger, year]
  );
  const foncierLedgerExpired = useMemo(
    () => (foncierDeficitLedger || []).filter((e) => e.year + 10 < year),
    [foncierDeficitLedger, year]
  );
  const foncierLedgerConsumption = useMemo(() => {
    let remaining = isFoncierReal ? Math.max(0, realNuBase) : 0;
    const consumed: Array<{ year: number; used: number; left: number }> = [];
    for (const entry of foncierLedgerActive) {
      const used = Math.min(entry.amount, remaining);
      remaining -= used;
      consumed.push({ year: entry.year, used, left: entry.amount - used });
    }
    return { consumed, totalUsed: consumed.reduce((s, e) => s + e.used, 0) };
  }, [foncierLedgerActive, isFoncierReal, realNuBase]);
  // Résultat net foncier réellement à déclarer après application des reports antérieurs
  const foncierTaxableAfterLedger = Math.max(0, realNuBase) - foncierLedgerConsumption.totalUsed;
  // Registre mis à jour en fin d'année (entrées consommées réduites, expirées retirées, nouveau
  // déficit de l'année ajouté) — c'est ce qui sera proposé en report sur le dossier N+1.
  const foncierLedgerNext: FoncierDeficitEntry[] = [
    ...foncierLedgerConsumption.consumed.filter((e) => e.left > 0).map((e) => ({ year: e.year, amount: e.left })),
    ...(deficitToCarryThisYear > 0 ? [{ year, amount: deficitToCarryThisYear }] : []),
  ];

  // Pinel : revenu foncier = same base as nu réel, mais avec réduction d'impôt séparée
  const pinelRate = pinelRateFor(pinelAcqYear, pinelCommitmentYears);
  const pinelAcqPriceCapped = Math.min(pinelAcqPrice, 300_000);
  const pinelTotalReduction = pinelAcqPriceCapped * pinelRate;
  const pinelYearlyReduction = pinelCommitmentYears > 0 ? Math.round(pinelTotalReduction / pinelCommitmentYears) : 0;
  const pinelRevenusBase = realNuBase; // Pinel = location nue, base imposable = réel ou micro-foncier

  // Base imposable selon régime actif — utilisée dans les stats de synthèse
  const taxableApprox =
    regime === "lmnp_micro" ? microBicBase :
    regime === "lmnp_reel" ? realLmnpBase :
    regime === "nu_micro" ? microFoncierBase :
    regime === "nu_reel" ? (realNuBase >= 0 ? foncierTaxableAfterLedger : realNuBase) :
    isPinel ? (pinelRevenusBase >= 0 ? foncierTaxableAfterLedger : pinelRevenusBase) :
    0;

  // Charges affichées dans la stat "Charges" (contextualisées)
  const chargesStatDisplay =
    regime === "nu_reel" ? commonCharges + cfe :
    regime === "lmnp_reel" ? commonCharges + cfe + amortizationUsed :
    commonCharges;

  const recommendedMode = isLmnp
    ? realLmnpBase < microBicBase
      ? "Le réel LMNP semble plus favorable à vérifier."
      : "Le micro-BIC semble suffisant à ce stade."
    : isNu
    ? (realNuBase >= 0 ? foncierTaxableAfterLedger : realNuBase) < microFoncierBase
      ? "Le réel foncier semble plus favorable à vérifier."
      : "Le micro-foncier semble suffisant à ce stade."
    : "";

  const categoryLabel =
    isLmnp ? `LMNP — ${isMicro ? "Micro-BIC" : "Réel"} (${fiscalGroups.lmnp.length} bien${fiscalGroups.lmnp.length > 1 ? "s" : ""})` :
    isPinel ? `Pinel (${fiscalGroups.pinel.length} bien${fiscalGroups.pinel.length > 1 ? "s" : ""})` :
    isNu ? `Location nue — ${isMicro ? "Micro-foncier" : "Réel"} (${fiscalGroups.nu.length} bien${fiscalGroups.nu.length > 1 ? "s" : ""})` :
    "Catégorie à définir";

  // Extrait de resetFormFields pour être réutilisable : doit aussi se redéclencher quand
  // l'utilisateur change la sélection du bien Pinel après coup (pas seulement au chargement
  // initial) — bug trouvé en re-testant le sélecteur multi-biens : changer la sélection
  // mettait à jour le dossier ciblé (bon bien scopé pour le calcul) mais laissait les champs
  // adresse/prix affichés sur l'ANCIEN bien, ce qui aurait fait sauvegarder le mauvais prix
  // d'acquisition pour le nouveau bien si l'utilisateur ne les corrigeait pas à la main.
  const applyPinelPropertyAutofill = (propertyId: string | null) => {
    if (!propertyId) { setPinelAddress(""); setPinelAcqPrice(0); return; }
    const p = propertyById.get(propertyId);
    const addr = p ? [p.address_line1, p.postal_code, p.city].filter(Boolean).join(", ") : "";
    setPinelAddress(addr || "");
    const fin = (propertyFinance || []).find((f) => f.property_id === propertyId);
    const total = fin ? (fin.purchase_price || 0) + (fin.notary_fees || 0) + (fin.agency_fees || 0) + (fin.works || 0) : 0;
    setPinelAcqPrice(total);
  };

  const resetFormFields = () => {
    setRowId(null);
    setLocationKind("meuble_longue");
    setGrossRent(0); setChargesRecovered(0); setOtherIncome(0); setDepositReceived(0);
    setInterest(0); setInsurance(0); setLoanInsuranceApplied(false); setPropertyTax(0); setCopro(0);
    setRepairs(0); setManagementFees(0); setUtilities(0); setOtherExpenses(0);
    setAmortizationMobilier(0); setAmortizationImmobilier(0); setImmoTerrainPercent(15); setImmoDurationYears(30);
    setLmnpCarryForward(0); setCfe(0);
    setFoncierDeficitLedger([]);
    setPinelCommitmentYears(6);
    // Pinel : auto-fill depuis la fiche bien + Finance plutôt que vider les champs
    if (isPinel) applyPinelPropertyAutofill(pinelPropertyId);
    else { setPinelAddress(""); setPinelAcqPrice(0); }
  };

  const load = async () => {
    if (!supabase || !userId || !isPremium) return;
    setLoading(true);
    setErr(null);
    setInfo(null);

    try {
      const { data, error } = await supabase
        .from("tax_declarations")
        .select("*")
        .eq("user_id", userId)
        .eq("year", year)
        .eq("regime", regime)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        resetFormFields();
        setInfo("Aucune préparation sauvegardée pour ce bien / exercice.");
        return;
      }

      const d = ((data as Stored).data || {}) as Record<string, unknown>;
      setRowId((data as Stored).id);
      setLocationKind((d.locationKind as LocationKind) || "meuble_longue");
      setGrossRent(toNumber(d.grossRent));
      setChargesRecovered(toNumber(d.chargesRecovered));
      setOtherIncome(toNumber(d.otherIncome));
      setDepositReceived(toNumber(d.depositReceived));
      setInterest(toNumber(d.interest));
      setInsurance(toNumber(d.insurance));
      setLoanInsuranceApplied(false);
      setPropertyTax(toNumber(d.propertyTax));
      setCopro(toNumber(d.copro));
      setRepairs(toNumber(d.repairs));
      setManagementFees(toNumber(d.managementFees));
      setUtilities(toNumber(d.utilities));
      setOtherExpenses(toNumber(d.otherExpenses));
      // Backward compat: anciens dossiers avaient "amortization" (sans split)
      setAmortizationMobilier(toNumber(d.amortizationMobilier ?? d.amortization));
      setAmortizationImmobilier(toNumber(d.amortizationImmobilier));
      setImmoTerrainPercent(Number.isFinite(d.immoTerrainPercent) ? (d.immoTerrainPercent as number) : 15);
      setImmoDurationYears(Number.isFinite(d.immoDurationYears) ? (d.immoDurationYears as number) : 30);
      setLmnpCarryForward(toNumber(d.lmnpCarryForward));
      setFoncierDeficitLedger(
        Array.isArray(d.foncierDeficitLedger)
          ? (d.foncierDeficitLedger as unknown[])
              .map((e) => ({ year: Number((e as FoncierDeficitEntry)?.year), amount: toNumber((e as FoncierDeficitEntry)?.amount) }))
              .filter((e) => Number.isFinite(e.year) && e.amount > 0)
          : []
      );
      setCfe(toNumber(d.cfe));
      setPinelAddress(String(d.pinelAddress || ""));
      setPinelAcqYear(Number.isFinite(d.pinelAcqYear) ? (d.pinelAcqYear as number) : currentYear() - 1);
      setPinelAcqPrice(toNumber(d.pinelAcqPrice));
      setPinelCommitmentYears(Number.isFinite(d.pinelCommitmentYears) ? (d.pinelCommitmentYears as number) : 6);
      setInfo("Préparation chargée ✅");
    } catch (e: unknown) {
      setErr((e as Error)?.message || "Impossible de charger la préparation.");
    } finally {
      setLoading(false);
    }
  };

  const save = async () => {
    if (!supabase || !userId || !isPremium) return;
    setLoading(true);
    setErr(null);
    setInfo(null);

    try {
      const payload = {
        user_id: userId,
        year,
        regime,
        data: {
          locationKind,
          grossRent,
          chargesRecovered,
          otherIncome,
          depositReceived,
          interest,
          insurance,
          propertyTax,
          copro,
          repairs,
          managementFees,
          utilities,
          otherExpenses,
          amortizationMobilier,
          amortizationImmobilier,
          immoTerrainPercent,
          immoDurationYears,
          lmnpCarryForward,
          // Marque explicitement ce report comme saisi par l'utilisateur sur CE dossier
          // (par opposition à un report auto-propagé depuis N-1, voir plus bas) — sert de
          // garde-fou pour ne jamais écraser une valeur que l'utilisateur a lui-même tapée.
          lmnpCarryForwardAuto: false,
          foncierDeficitLedger,
          // Même garde-fou que lmnpCarryForwardAuto, appliqué au registre de déficit foncier.
          foncierDeficitLedgerAuto: false,
          cfe,
          pinelAddress,
          pinelAcqYear,
          pinelAcqPrice,
          pinelCommitmentYears,
          savedAt: new Date().toISOString(),
        },
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await supabase
        .from("tax_declarations")
        .upsert(payload, { onConflict: "user_id,year,regime" })
        .select("id")
        .single();

      if (error) throw error;
      setRowId((data as { id: string })?.id || null);

      // Report automatique du stock d'amortissements non utilisés sur le dossier N+1 —
      // évite de compter sur le bailleur pour se souvenir de retaper ce montant lui-même.
      // Garde-fou (bug corrigé le 2026-12-08) : si le dossier N+1 a déjà un report saisi
      // à la main par l'utilisateur (lmnpCarryForwardAuto === false), on ne l'écrase JAMAIS
      // — l'ancien code remplaçait silencieusement n'importe quelle valeur déjà présente.
      // ✅ Re-audit du 2026-12-08 : la condition `amortizationDeferred > 0` empêchait de
      // propager un retour à 0 — un dossier N ressaisi qui consomme intégralement un report
      // auparavant non-nul ne corrigeait jamais le N+1 déjà propagé avec l'ancienne valeur.
      // Toujours propager (même 0), le garde-fou manuel protège déjà des cas à préserver.
      let carryForwardNote = "";
      if (regime === "lmnp_reel") {
        const nextYear = year + 1;
        const { data: nextRow, error: nextErr } = await supabase
          .from("tax_declarations")
          .select("data")
          .eq("user_id", userId)
          .eq("year", nextYear)
          .eq("regime", regime)
          .maybeSingle();
        const nextExistingData = (nextRow as Stored | null)?.data as Record<string, unknown> | undefined;
        const nextIsManuallySet = nextExistingData?.lmnpCarryForwardAuto === false;
        if (!nextErr && !nextIsManuallySet) {
          const nextData = { ...(nextExistingData || {}), lmnpCarryForward: amortizationDeferred, lmnpCarryForwardAuto: true };
          const { error: carryErr } = await supabase
            .from("tax_declarations")
            .upsert({ user_id: userId, year: nextYear, regime, data: nextData, updated_at: new Date().toISOString() }, { onConflict: "user_id,year,regime" });
          if (!carryErr) {
            carryForwardNote = amortizationDeferred > 0
              ? ` · ${eur(amortizationDeferred)} reporté automatiquement sur ${nextYear}`
              : ` · aucun report restant, dossier ${nextYear} mis à jour`;
          }
        } else if (nextIsManuallySet) {
          carryForwardNote = ` · report sur ${nextYear} non modifié (déjà saisi manuellement)`;
        }
      }

      // Même mécanique pour le déficit foncier (nu réel / Pinel) : propage le registre mis à
      // jour (entrées consommées réduites, expirées retirées, nouveau déficit de l'année ajouté)
      // sur le dossier N+1, sans jamais écraser un registre déjà corrigé à la main.
      // ✅ Re-audit du 2026-12-08 : même bug que le report LMNP ci-dessus — une condition sur la
      // longueur du registre empêchait de propager un retour à vide (registre entièrement
      // consommé cette année), laissant une valeur périmée sur N+1 si elle avait été propagée
      // avant cette consommation. Toujours propager, même un registre vide.
      if (regime === "nu_reel" || regime === "pinel") {
        const nextYear = year + 1;
        const { data: nextRow, error: nextErr } = await supabase
          .from("tax_declarations")
          .select("data")
          .eq("user_id", userId)
          .eq("year", nextYear)
          .eq("regime", regime)
          .maybeSingle();
        const nextExistingData = (nextRow as Stored | null)?.data as Record<string, unknown> | undefined;
        const nextIsManuallySet = nextExistingData?.foncierDeficitLedgerAuto === false;
        if (!nextErr && !nextIsManuallySet) {
          const nextData = { ...(nextExistingData || {}), foncierDeficitLedger: foncierLedgerNext, foncierDeficitLedgerAuto: true };
          const { error: carryErr } = await supabase
            .from("tax_declarations")
            .upsert({ user_id: userId, year: nextYear, regime, data: nextData, updated_at: new Date().toISOString() }, { onConflict: "user_id,year,regime" });
          if (!carryErr) {
            carryForwardNote += foncierLedgerNext.length > 0
              ? ` · déficit foncier reporté sur ${nextYear}`
              : ` · aucun déficit foncier restant, dossier ${nextYear} mis à jour`;
          }
        } else if (nextIsManuallySet) {
          carryForwardNote += ` · registre déficit foncier sur ${nextYear} non modifié (déjà saisi manuellement)`;
        }
      }

      setInfo(`Dossier déclaration sauvegardé ✅${carryForwardNote}`);
    } catch (e: unknown) {
      setErr((e as Error)?.message || "Erreur de sauvegarde.");
    } finally {
      setLoading(false);
    }
  };

  const buildImportTotals = (rows: Transaction[]): ImportTotals => {
    // Exclure les dépôts de garantie et les parents récurrents (templates).
    // Les instances enfants (recurrence_parent_id != null) sont des paiements réels → conservées.
    const receivedIncome = rows.filter(
      (r) => r.direction === "in" && r.status === "received" && !DEPOSIT_CATEGORIES.has(r.category) && r.is_recurring !== true
    );
    const paidExpenses = rows.filter((r) => r.direction === "out" && r.status === "paid" && r.is_recurring !== true);
    const sum = (list: Transaction[]) => list.reduce((acc, r) => acc + Number(r.amount || 0), 0);

    return {
      rows,
      grossRent: sum(receivedIncome.filter((r) => r.category === "rent")),
      chargesRecovered: sum(receivedIncome.filter((r) => r.category === "charges_recovered")),
      otherIncome: sum(receivedIncome.filter((r) => r.category !== "rent" && r.category !== "charges_recovered")),
      propertyTax: sum(paidExpenses.filter((r) => r.category === "tax")),
      insurance: sum(paidExpenses.filter((r) => r.category === "insurance")),
      copro: sum(paidExpenses.filter((r) => r.category === "copro")),
      repairs: sum(paidExpenses.filter((r) => r.category === "repairs")),
      managementFees: sum(paidExpenses.filter((r) => r.category === "management" || r.category === "fees")),
      utilities: sum(paidExpenses.filter((r) => r.category === "utilities")),
      // "loan" = mensualité crédit (capital + intérêts) → jamais déductible tel quel ; les
      // intérêts seuls ne sont jamais une catégorie de transaction saisie par l'utilisateur
      // (personne ne catégorise une écriture "intérêt d'emprunt" à part), ils viennent
      // uniquement du calcul financeEstimates (tableau d'amortissement, voir plus haut) —
      // ne pas réintroduire de champ "interest" ici, il serait toujours à 0.
      otherExpenses: sum(
        paidExpenses.filter((r) => !["tax", "insurance", "copro", "repairs", "management", "fees", "utilities", "loan"].includes(r.category))
      ),
    };
  };

  const applyImportPreview = (preview = importPreview) => {
    if (!preview) return;
    setGrossRent(preview.grossRent);
    setChargesRecovered(preview.chargesRecovered);
    setOtherIncome(preview.otherIncome);
    setPropertyTax(preview.propertyTax);
    setInsurance(preview.insurance);
    setLoanInsuranceApplied(false);
    setCopro(preview.copro);
    setRepairs(preview.repairs);
    setManagementFees(preview.managementFees);
    setUtilities(preview.utilities);
    setOtherExpenses(preview.otherExpenses);
    setImportPreview(null);
    setInfo(`Montants Finance appliqués ✅ (${preview.rows.length} écriture${preview.rows.length > 1 ? "s" : ""})`);
  };

  const importFromFinance = async () => {
    if (!supabase || !userId || !isPremium) return;
    setLoading(true);
    setErr(null);
    setInfo(null);

    try {
      const { start, end } = yearRange(year);
      let query = supabase
        .from("transactions")
        .select("*")
        .eq("user_id", userId)
        .gte("occurred_at", start)
        .lte("occurred_at", end)
        .order("occurred_at", { ascending: true });

      if (relevantPropertyIds.size > 0) query = query.in("property_id", Array.from(relevantPropertyIds));
      const { data, error } = await query;
      if (error) throw error;

      const rows = (data || []) as Transaction[];
      const preview = buildImportTotals(rows);
      setImportPreview(preview);
      setInfo(`Finance a trouvé ${rows.length} écriture${rows.length > 1 ? "s" : ""} (dépôts exclus). Vérifiez l'aperçu avant application.`);
    } catch (e: unknown) {
      setErr((e as Error)?.message || "Impossible d'importer depuis Finance.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!permissionsLoading && isPremium) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, year, regime, permissionsLoading, isPremium]);

  // Vue d'ensemble transversale : statut par catégorie fiscale (LMNP / Nu / Pinel) pour
  // l'année sélectionnée, sans devoir cliquer sur chaque onglet pour le découvrir.
  type CategorySummary = { hasData: boolean; receiptsTotal: number; savedRegime: Regime | null };
  const emptySummary: CategorySummary = { hasData: false, receiptsTotal: 0, savedRegime: null };
  const [categorySummaries, setCategorySummaries] = useState<Record<"lmnp" | "nu" | "pinel", CategorySummary>>({
    lmnp: emptySummary,
    nu: emptySummary,
    pinel: emptySummary,
  });

  useEffect(() => {
    if (!supabase || !userId || !isPremium) return;
    const hasAnyCat = fiscalGroups.lmnp.length > 0 || fiscalGroups.nu.length > 0 || fiscalGroups.pinel.length > 0;
    if (!hasAnyCat) return;
    let cancelled = false;

    (async () => {
      const regimesToFetch: Regime[] = [];
      if (fiscalGroups.lmnp.length > 0) regimesToFetch.push("lmnp_reel", "lmnp_micro");
      if (fiscalGroups.nu.length > 0) regimesToFetch.push("nu_reel", "nu_micro");
      if (fiscalGroups.pinel.length > 0) regimesToFetch.push("pinel");

      const { data, error } = await supabase
        .from("tax_declarations")
        .select("regime,data")
        .eq("user_id", userId)
        .eq("year", year)
        .in("regime", regimesToFetch);
      if (cancelled || error) return;

      const byRegime = new Map<string, Record<string, unknown>>(
        (data || []).map((row: any) => [row.regime as string, (row.data || {}) as Record<string, unknown>])
      );

      const summarize = (regimes: Regime[]): CategorySummary => {
        for (const r of regimes) {
          const d = byRegime.get(r);
          if (!d) continue;
          const gross = toNumber(d.grossRent) + toNumber(d.chargesRecovered) + toNumber(d.otherIncome);
          const hasData = r === "pinel" ? toNumber(d.pinelAcqPrice) > 0 : gross > 0;
          if (hasData) return { hasData: true, receiptsTotal: gross, savedRegime: r };
        }
        return emptySummary;
      };

      if (!cancelled) {
        setCategorySummaries({
          lmnp: summarize(["lmnp_reel", "lmnp_micro"]),
          nu: summarize(["nu_reel", "nu_micro"]),
          pinel: summarize(["pinel"]),
        });
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, year, isPremium, fiscalGroups]);

  const alerts = useMemo(() => {
    const list: Array<{ tone: "amber" | "red" | "emerald"; text: string }> = [];

    if (depositReceived > 0)
      list.push({ tone: "amber", text: "Dépôt de garantie saisi : ne l'intégrez pas aux recettes sauf s'il est conservé définitivement." });

    if (isNu && receiptsTotal > 15000 && isMicro)
      list.push({ tone: "red", text: "Plafond micro-foncier dépassé : les recettes > 15 000 € imposent le régime réel foncier." });

    if (isLmnp && isMicro) {
      const microBicCeiling = locationKind === "meuble_saisonnier" ? 15_000 : 77_700;
      if (receiptsTotal > microBicCeiling)
        list.push({ tone: "red", text: `Plafond micro-BIC dépassé : les recettes > ${eur(microBicCeiling)} imposent le régime réel.` });
    }

    if (isMicro && interest > 0)
      list.push({ tone: "amber", text: `Intérêts d'emprunt (${eur(interest)}) : non déductibles en régime micro (abattement forfaitaire). Inutile de les saisir sauf pour comparaison réel.` });

    if (isLmnp && realLmnpBase + 1000 < microBicBase)
      list.push({ tone: "amber", text: "Le réel LMNP semble plus favorable que le micro-BIC. À confirmer avec un comptable." });

    if (isNu && !isPinel && (realNuBase >= 0 ? foncierTaxableAfterLedger : realNuBase) + 1000 < microFoncierBase)
      list.push({ tone: "amber", text: "Le réel foncier semble plus favorable que le micro-foncier. Vérifiez les charges déductibles." });

    if (regime === "lmnp_reel" && amortizationMobilier === 0 && amortizationImmobilier === 0 && lmnpCarryForward === 0)
      list.push({ tone: "amber", text: "LMNP réel sans amortissement mobilier ni immobilier : le résultat est probablement surévalué. Indiquez les amortissements pratiqués (une estimation du bâtiment est suggérée ci-dessous)." });

    if (regime === "lmnp_reel" && amortizationDeferred > 0)
      list.push({ tone: "amber", text: `${eur(amortizationDeferred)} d'amortissements non utilisés à reporter sur ${year + 1}. Ce montant sera reporté automatiquement dans le dossier ${year + 1} lors de la sauvegarde.` });

    if (isPinel && pinelAcqPrice === 0)
      list.push({ tone: "amber", text: "Renseignez le prix d'acquisition pour calculer votre réduction d'impôt Pinel." });

    if (isPinel && pinelAcqYear >= 2025)
      list.push({ tone: "red", text: "Le dispositif Pinel est fermé aux nouveaux investissements depuis le 1ᵉʳ janvier 2025 : aucune réduction d'impôt Pinel classique n'est possible pour cette acquisition." });

    if (isPinel && (pinelAcqYear === 2023 || pinelAcqYear === 2024))
      list.push({ tone: "amber", text: `Taux Pinel dégressif ${pinelAcqYear} appliqué (${(pinelRate * 100).toFixed(1)} %). Si votre logement est labellisé "Pinel+", les taux d'origine (12/18/21 %) s'appliquent à la place — vérifiez votre acte d'acquisition.` });

    if (chargesRecovered > 0 && isNu)
      list.push({ tone: "amber", text: `Charges récupérées (${eur(chargesRecovered)}) : en location nue, elles s'ajoutent aux revenus fonciers mais ne sont pas déductibles comme charges propriétaire.` });

    if (commonCharges === 0 && receiptsTotal > 0 && !isMicro)
      list.push({ tone: "amber", text: "Aucune charge saisie en régime réel : importez Finance ou vérifiez vos justificatifs." });

    if (list.length === 0)
      list.push({ tone: "emerald", text: "Aucune incohérence évidente détectée. Gardez tous les justificatifs avant déclaration." });

    return list;
  }, [
    depositReceived, isNu, receiptsTotal, isLmnp, realLmnpBase, microBicBase, realNuBase, microFoncierBase,
    amortizationMobilier, amortizationImmobilier, amortizationDeferred, lmnpCarryForward, locationKind,
    regime, commonCharges, isPinel, pinelAcqPrice, pinelAcqYear, pinelRate, chargesRecovered, interest, isMicro, year,
    foncierTaxableAfterLedger,
  ]);

  const exportDossier = () => {
    const rows: Array<[string, string]> = [
      ["Année", String(year)],
      ["Catégorie", categoryLabel],
      ["Régime choisi", regimeLabel(regime)],
      ["Recettes loyers", csvNum(grossRent)],
      ["Charges récupérées", csvNum(chargesRecovered)],
      ["Autres recettes", csvNum(otherIncome)],
      ["Dépôt garantie (indicatif)", csvNum(depositReceived)],
      ["Intérêts d'emprunt", csvNum(interest)],
      ["Assurances", csvNum(insurance)],
      ["Taxe foncière", csvNum(propertyTax)],
      ["Copropriété", csvNum(copro)],
      ["Travaux / entretien", csvNum(repairs)],
      ["Gestion / agence", csvNum(managementFees)],
      ["Eau / élec / internet", csvNum(utilities)],
      ["Autres charges", csvNum(otherExpenses)],
      ...(regime === "lmnp_reel" ? [
        ["Amortissements mobilier N", csvNum(amortizationMobilier)],
        ["Amortissements immobilier N (estimation)", csvNum(amortizationImmobilier)],
        ["Amortissements reportés N-1", csvNum(lmnpCarryForward)],
        ["Amortissements total disponibles", csvNum(amortizationTotal)],
        ["Amortissements effectivement déduits", csvNum(amortizationUsed)],
        ["Amortissements à reporter N+1", csvNum(amortizationDeferred)],
      ] as Array<[string, string]> : []),
      ...(isReal ? [["CFE (Cotisation Foncière)", csvNum(cfe)]] as Array<[string, string]> : []),
      ...(isFoncierReal ? [
        ["Déficit foncier reporté consommé cette année", csvNum(foncierLedgerConsumption.totalUsed)],
        ["Déficit foncier à reporter après cette année", csvNum(foncierLedgerNext.reduce((s, e) => s + e.amount, 0))],
        ["Déficit foncier expiré (>10 ans)", csvNum(foncierLedgerExpired.reduce((s, e) => s + e.amount, 0))],
      ] as Array<[string, string]> : []),
      ["---", "---"],
      ["Micro-BIC (base imposable)", csvNum(microBicBase)],
      ["Micro-foncier (base imposable)", csvNum(microFoncierBase)],
      ["Réel LMNP (résultat)", csvNum(realLmnpBase)],
      ["Réel Nu (résultat)", csvNum(realNuBase)],
      ["Régime actif — base estimée", csvNum(taxableApprox)],
      ...(isPinel ? [
        ["Réduction Pinel totale", csvNum(pinelTotalReduction)],
        ["Réduction Pinel annuelle", csvNum(pinelYearlyReduction)],
      ] as Array<[string, string]> : []),
      ["Lecture", recommendedMode],
    ];

    const csv = [["Champ", "Valeur (€)"], ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n");
    const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `dossier-declaration-${year}-${regime}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };


  // Guide de déclaration : montant exact à reporter + formulaire + cases (indicatifs)
  const declarationGuide = useMemo(() => {
    // En LMNP réel, même sans recettes on peut avoir un déficit BIC ou des amortissements à reporter
    const lmnpReelHasData = regime === "lmnp_reel" && (receiptsTotal > 0 || commonCharges > 0 || amortizationTotal > 0 || cfe > 0);
    if (receiptsTotal === 0 && regime !== "pinel" && !lmnpReelHasData) return null;
    if (regime === "pinel" && pinelAcqPrice === 0) return null;
    if (regime === "lmnp_micro") return {
      montantLabel: "Recettes brutes à déclarer",
      montant: receiptsTotal,
      montantNote: `Les impôts appliquent ensuite l'abattement ${locationKind === "meuble_saisonnier" ? "30 %" : "50 %"} automatiquement — base imposable résultante : ${eur(microBicBase)}`,
      formulaire: "2042-C-PRO",
      caseHint: "Section « Locations meublées non professionnelles / Micro-BIC » — case recettes brutes (ex : 5ND)",
      isDeficit: false,
      needsAccountant: false,
      accountantNote: null,
    };
    if (regime === "lmnp_reel") {
      // Cas A : déficit BIC (charges > recettes, hors amortissements) — reportable 10 ans sur BIC non-pro
      if (lmnpBicDeficit < 0) return {
        montantLabel: "Déficit BIC à reporter",
        montant: Math.abs(lmnpBicDeficit),
        montantNote: `Vos charges (${eur(commonCharges + cfe)}) dépassent vos recettes (${eur(receiptsTotal)}). Ce déficit BIC non-professionnel n'est pas imputable sur le revenu global — il se reporte 10 ans sur les BIC non-pro.${amortizationTotal > 0 ? ` Les ${eur(amortizationTotal)} d'amortissements sont mis en réserve et reportés sans limite de durée.` : ""}`,
        formulaire: "2031 + 2042-C-PRO",
        caseHint: "Section « BIC non professionnels / Réel » — case déficit (ex : 5NL)",
        isDeficit: true,
        needsAccountant: true,
        accountantNote: "Le formulaire 2031 (liasse fiscale) est obligatoire. Un comptable ou l'adhésion à un CGA est fortement recommandé.",
      };
      // Cas B : résultat positif ou nul après amortissements
      return {
        montantLabel: realLmnpBase > 0 ? "Bénéfice à déclarer" : "Résultat nul",
        montant: realLmnpBase,
        montantNote: realLmnpBase > 0
          ? `Résultat net après charges et amortissements mobiliers (${eur(amortizationUsed)} déduits).${amortizationDeferred > 0 ? ` ${eur(amortizationDeferred)} d'amortissements non utilisés sont reportés sur ${year + 1} sans limite de durée.` : ""}`
          : `Vos amortissements (${eur(amortizationUsed)} déduits sur ${eur(amortizationTotal)} disponibles) couvrent intégralement le résultat.${amortizationDeferred > 0 ? ` ${eur(amortizationDeferred)} sont reportés sur ${year + 1} sans limite de durée.` : ""}`,
        formulaire: "2031 + 2042-C-PRO",
        caseHint: realLmnpBase > 0
          ? "Section « BIC non professionnels / Réel » — case bénéfice (ex : 5NK)"
          : "Section « BIC non professionnels / Réel » — résultat nul, case bénéfice (ex : 5NK) = 0",
        isDeficit: false,
        needsAccountant: true,
        accountantNote: "Le formulaire 2031 (liasse fiscale) est obligatoire. Un comptable ou l'adhésion à un CGA est fortement recommandé pour le LMNP réel.",
      };
    }
    if (regime === "nu_micro") return {
      montantLabel: "Recettes brutes à déclarer",
      montant: receiptsTotal,
      montantNote: `Les impôts appliquent l'abattement 30 % automatiquement — base imposable résultante : ${eur(microFoncierBase)}. Plafond micro-foncier : 15 000 €/an.`,
      formulaire: "2042",
      caseHint: "Section « Revenus fonciers / Micro-foncier » — case revenus bruts (ex : 4BE)",
      isDeficit: false,
      needsAccountant: false,
      accountantNote: null,
    };
    if (regime === "nu_reel") {
      const rawDeficit = Math.max(0, -realNuBase);
      const ledgerUsedNote = foncierLedgerConsumption.totalUsed > 0
        ? ` ${eur(foncierLedgerConsumption.totalUsed)} de déficit foncier reporté des années précédentes ont été imputés dessus.`
        : "";
      const expiredNote = foncierLedgerExpired.length > 0
        ? ` ⚠️ ${eur(foncierLedgerExpired.reduce((s, e) => s + e.amount, 0))} de report (${foncierLedgerExpired.map((e) => e.year).join(", ")}) ont dépassé le délai légal de 10 ans et ne sont plus utilisables.`
        : "";
      return {
        montantLabel: realNuBase >= 0 ? "Revenu net foncier à déclarer" : "Déficit foncier imputable sur le revenu global",
        montant: realNuBase >= 0 ? foncierTaxableAfterLedger : deficitImputableThisYear,
        montantNote: realNuBase >= 0
          ? `Revenus locatifs nets après déduction de toutes les charges réelles.${ledgerUsedNote}${expiredNote}`
          : deficitToCarryThisYear > 0
          ? `Déficit total de ${eur(rawDeficit)} — seuls ${eur(deficitImputableThisYear)} sont imputables sur le revenu global cette année (plafond légal : 10 700 €/an, hors intérêts d'emprunt qui ne sont jamais imputables sur le revenu global). Le surplus de ${eur(deficitToCarryThisYear)} n'est pas perdu : il se reporte sur vos revenus fonciers des 10 années suivantes.${expiredNote}`
          : `Déficit de ${eur(rawDeficit)}, intégralement imputable sur le revenu global (sous le plafond légal de 10 700 €, hors intérêts).${expiredNote}`,
        formulaire: "2044 + 2042",
        caseHint: realNuBase >= 0
          ? "Formulaire 2044 → reporter en case revenus nets (ex : 4BA sur la 2042)"
          : "Formulaire 2044 → case déficit imputable revenu global (ex : 4BC) ou report (ex : 4BB — ligne 451, case 4BD pour le suivi du report)",
        isDeficit: realNuBase < 0,
        needsAccountant: false,
        accountantNote: "Le formulaire 2044 détaille chaque charge déductible, y compris le suivi du déficit reporté par année d'origine. Faisable seul, mais une vérification ligne par ligne s'impose.",
      };
    }
    if (regime === "pinel") return {
      montantLabel: "Réduction d'impôt annuelle",
      montant: pinelYearlyReduction,
      montantNote: `${(pinelRate * 100).toFixed(0)} % × ${eur(pinelAcqPriceCapped)}${pinelAcqPrice > 300_000 ? ` (plafond légal 300 000 € appliqué sur ${eur(pinelAcqPrice)})` : ""} = ${eur(pinelTotalReduction)} sur ${pinelCommitmentYears} ans. Les revenus fonciers nets (${eur(pinelRevenusBase >= 0 ? foncierTaxableAfterLedger : pinelRevenusBase)}${pinelRevenusBase >= 0 && foncierLedgerConsumption.totalUsed > 0 ? `, après imputation de ${eur(foncierLedgerConsumption.totalUsed)} de déficit foncier reporté` : ""}) sont à déclarer séparément sur la 2044.`,
      formulaire: "2042-C + 2044",
      caseHint: "Cases réduction Pinel (ex : 7QA pour 6 ans, 7QB pour 9 ans, 7QC pour 12 ans) — vérifiez l'année de votre investissement",
      isDeficit: false,
      needsAccountant: false,
      accountantNote: "La réduction Pinel est plafonnée à 300 000 € d'investissement. Vérifiez votre acte d'acquisition et votre bail.",
    };
    return null;
  }, [
    regime, receiptsTotal, microBicBase, microFoncierBase, realLmnpBase, realNuBase,
    pinelYearlyReduction, pinelRevenusBase, pinelTotalReduction, pinelAcqPrice, pinelAcqPriceCapped,
    pinelCommitmentYears, pinelRate, locationKind,
    lmnpBicDeficit, amortizationUsed, amortizationDeferred, amortizationTotal, commonCharges, year, cfe,
    deficitImputableThisYear, deficitToCarryThisYear, foncierTaxableAfterLedger,
    foncierLedgerConsumption, foncierLedgerExpired,
  ]);

  // Mouvements de dépôt de garantie (encaissement/restitution/retenue) sur
  // l'année sélectionnée, pour les biens du régime affiché — contrairement
  // aux autres montants du formulaire, calculé à la volée à l'export plutôt
  // que stocké, puisqu'il doit refléter Finance au moment de la transmission
  // au comptable plutôt qu'une saisie manuelle resaisie chaque année.
  const loadDepositMovements = async (): Promise<Array<{ date: string; property: string; tenant: string; label: string; amount: number; sign: "+" | "-" }>> => {
    if (!supabase || !userId) return [];
    const { start, end } = yearRange(year);
    let query = supabase
      .from("transactions")
      .select("occurred_at,property_id,lease_id,category,label,amount")
      .eq("user_id", userId)
      .in("category", ["deposit_collected", "deposit_returned", "deposit_retained"])
      .gte("occurred_at", start)
      .lte("occurred_at", end)
      .order("occurred_at", { ascending: true });
    if (relevantPropertyIds.size > 0) query = query.in("property_id", Array.from(relevantPropertyIds));
    const { data, error } = await query;
    if (error || !data || data.length === 0) return [];

    const leaseIds = Array.from(new Set(data.map((r: any) => r.lease_id).filter(Boolean)));
    let tenantByLeaseId = new Map<string, string>();
    if (leaseIds.length > 0) {
      const { data: leaseRows } = await supabase.from("leases").select("id,tenant_id").in("id", leaseIds);
      const tenantIds = Array.from(new Set((leaseRows || []).map((l: any) => l.tenant_id).filter(Boolean)));
      const { data: tenantRows } = tenantIds.length
        ? await supabase.from("tenants").select("id,full_name").in("id", tenantIds)
        : { data: [] as any[] };
      const nameByTenantId = new Map((tenantRows || []).map((t: any) => [t.id, t.full_name || ""]));
      tenantByLeaseId = new Map((leaseRows || []).map((l: any) => [l.id, nameByTenantId.get(l.tenant_id) || ""]));
    }

    return data.map((r: any) => ({
      date: new Date(String(r.occurred_at) + "T00:00:00").toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" }),
      property: properties?.find((p) => p.id === r.property_id)?.label || "—",
      tenant: (r.lease_id && tenantByLeaseId.get(r.lease_id)) || "—",
      label: r.label || (r.category === "deposit_collected" ? "Dépôt encaissé" : r.category === "deposit_returned" ? "Dépôt restitué" : "Dépôt retenu"),
      amount: Number(r.amount || 0),
      sign: r.category === "deposit_collected" ? ("+" as const) : ("-" as const),
    }));
  };

  // Récap PDF prêt à imprimer/transmettre — distinct du CSV (données brutes pour import
  // comptable) : ici on veut un document lisible pour ses propres archives.
  const exportPdf = async () => {
    setPdfExporting(true);
    setErr(null);
    try {
      const depositMovements = await loadDepositMovements();
      const rows: Array<[string, string]> = [
        ["Recettes loyers", eur(grossRent)],
        ["Charges récupérées", eur(chargesRecovered)],
        ["Autres recettes", eur(otherIncome)],
        ...(isReal ? [
          ["Intérêts d'emprunt", eur(interest)],
          ["Assurance", eur(insurance)],
          ["Taxe foncière", eur(propertyTax)],
          ["Copropriété", eur(copro)],
          ["Travaux / réparations", eur(repairs)],
          ["Frais de gestion", eur(managementFees)],
          ["Eau, électricité, divers", eur(utilities)],
          ["Autres charges", eur(otherExpenses)],
        ] as Array<[string, string]> : []),
        ...(regime === "lmnp_reel" ? [
          ["Amortissements mobilier N", eur(amortizationMobilier)],
          ["Amortissements immobilier N (estimation)", eur(amortizationImmobilier)],
          ["Amortissements reportés N-1", eur(lmnpCarryForward)],
          ["Amortissements effectivement déduits", eur(amortizationUsed)],
          ["Amortissements à reporter N+1", eur(amortizationDeferred)],
        ] as Array<[string, string]> : []),
        ...(isReal ? [["CFE (Cotisation Foncière)", eur(cfe)]] as Array<[string, string]> : []),
        ...(isFoncierReal ? [
          ["Déficit foncier reporté consommé cette année", eur(foncierLedgerConsumption.totalUsed)],
          ["Déficit foncier à reporter après cette année", eur(foncierLedgerNext.reduce((s, e) => s + e.amount, 0))],
          ["Déficit foncier expiré (>10 ans)", eur(foncierLedgerExpired.reduce((s, e) => s + e.amount, 0))],
        ] as Array<[string, string]> : []),
        ...(isPinel ? [
          ["Prix d'acquisition retenu (plafonné)", eur(pinelAcqPriceCapped)],
          ["Réduction Pinel totale", eur(pinelTotalReduction)],
          ["Réduction Pinel annuelle", eur(pinelYearlyReduction)],
        ] as Array<[string, string]> : []),
      ];

      const { data: sessionData } = await supabase!.auth.getSession();
      const res = await fetch("/api/declaration/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionData.session?.access_token}` },
        body: JSON.stringify({ year, categoryLabel, regimeLabel: regimeLabel(regime), rows, guide: declarationGuide, depositMovements }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j?.error || "Export PDF impossible.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `declaration-${year}-${regime}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      setErr((e as Error)?.message || "Export PDF impossible.");
    } finally {
      setPdfExporting(false);
    }
  };

  if (!permissionsLoading && !isPremium) {
    return (
      <LockedPremiumSection config={{
        eyebrow: "Fonctionnalité lokt·plus",
        title: "Ne laissez plus votre comptable (ou vous) deviner le meilleur régime",
        desc: "lokt·plus reprend vos recettes et charges déjà enregistrées, compare micro et régime réel bien par bien, et prépare une synthèse prête à transmettre — plus besoin de tout reconstituer à la main en mars.",
        requiredPlan: "lokt·plus",
        planId: "landlord_15",
        cta: "Débloquer l’aide à la déclaration",
        features: [
          "Import automatique des recettes et charges Finance",
          "Comparaison micro-BIC / régime réel par bien",
          "Alertes d'incohérence sur vos montants saisis",
          "Export synthèse à transmettre à votre comptable",
        ],
        preview: (
          <div className="grid gap-3 sm:grid-cols-2">
            <StatCard label="Micro-BIC (abattement 50 %)" value="1 840 €" />
            <StatCard label="Régime réel (charges réelles)" value="1 120 €" tone="emerald" />
          </div>
        ),
      }} />
    );
  }

  const noCat = fiscalGroups.lmnp.length === 0 && fiscalGroups.nu.length === 0 && fiscalGroups.pinel.length === 0;
  const hasCat = !noCat;

  return (
    <div className="space-y-5">

      {companyName && (
        <section className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4">
          <ExclamationTriangleIcon className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
          <div className="text-sm text-red-800">
            <p className="font-semibold">Votre profil indique une société ({companyName}).</p>
            <p className="mt-1 text-xs leading-5">
              Cet outil calcule une déclaration à l'impôt sur le revenu (micro-foncier/micro-BIC, régime réel personnel) — ces règles ne s'appliquent pas à une SCI
              soumise à l'impôt sur les sociétés (taux IS, pas d'abattement personnel, liasse différente). Si votre société est à l'IS, ne vous fiez pas à ces chiffres : rapprochez-vous de votre comptable.
            </p>
          </div>
        </section>
      )}

      {/* ── Guide explicatif (masquable) ── */}
      {showGuide && (
        <section className="relative overflow-hidden rounded-3xl border border-[#635bff]/20 bg-gradient-to-br from-[#635bff]/5 via-white to-cyan-50 p-5">
          <button
            type="button"
            onClick={dismissGuide}
            className="absolute right-4 top-4 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Fermer"
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
          <p className="text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-[#635bff]">Comment ça marche</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#635bff] text-xs font-bold text-white">1</span>
              <div>
                <p className="text-sm font-semibold text-slate-900">Choisissez la catégorie à traiter</p>
                <p className="mt-0.5 text-xs leading-5 text-slate-500">
                  Vos biens sont classés automatiquement — <strong>LMNP</strong>, <strong>location nue</strong> ou <strong>Pinel</strong> — selon le régime configuré dans Finance. La carte "À compléter" indique ce qu'il reste à faire.
                </p>
              </div>
            </div>
            <div className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#635bff] text-xs font-bold text-white">2</span>
              <div>
                <p className="text-sm font-semibold text-slate-900">Importez vos loyers</p>
                <p className="mt-0.5 text-xs leading-5 text-slate-500">
                  Cliquez <strong>Importer Finance</strong> pour récupérer en un clic vos loyers et charges de l'exercice, ou saisissez-les manuellement.
                </p>
              </div>
            </div>
            <div className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#635bff] text-xs font-bold text-white">3</span>
              <div>
                <p className="text-sm font-semibold text-slate-900">Choisissez micro ou réel</p>
                <p className="mt-0.5 text-xs leading-5 text-slate-500">
                  Les deux options sont comparées automatiquement, avec un badge "Plus favorable" sur celle qui vous fait payer le moins d'impôt.
                </p>
              </div>
            </div>
            <div className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#635bff] text-xs font-bold text-white">4</span>
              <div>
                <p className="text-sm font-semibold text-slate-900">Obtenez le montant à déclarer</p>
                <p className="mt-0.5 text-xs leading-5 text-slate-500">
                  Le montant exact, le formulaire et la case à remplir s'affichent automatiquement. Sauvegardez, puis exportez en PDF (vos archives) ou CSV (votre comptable).
                </p>
              </div>
            </div>
          </div>
          <div className="mt-4 flex items-center justify-between">
            <p className="text-[0.67rem] leading-5 text-slate-400">
              Aide à la préparation uniquement — non un logiciel officiel. Vérifiez sur <strong className="text-slate-500">impots.gouv.fr</strong> avant de déclarer.
            </p>
            <a
              href="/guides/declarer-revenus-locatifs"
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 ml-4 rounded-full border border-[#635bff]/30 bg-white px-3 py-1.5 text-[0.72rem] font-semibold text-[#635bff] hover:bg-[#635bff]/5 transition"
            >
              Guide complet →
            </a>
          </div>
        </section>
      )}

      {/* ── Header ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-[#635bff]">Aide à la déclaration</p>
          <h2 className="mt-1 text-2xl font-semibold text-slate-950">Revenus locatifs {year}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={year} onChange={(e) => setYear(parseInt(e.target.value, 10))} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900">
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          <button type="button" onClick={importFromFinance} disabled={loading} className={cx("inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold", brandBg, brandText, brandHover, loading && "opacity-60")}>
            <ArrowPathIcon className="h-4 w-4" />
            {loading ? "Chargement…" : "Importer Finance"}
          </button>
        </div>
      </div>

      <p className="text-xs leading-5 text-slate-500">
        lokt.fr n'est ni juriste ni expert-comptable : cette page aide à préparer votre déclaration, elle ne remplace pas l'avis d'un professionnel. Vérifiez les montants avant de déclarer.
      </p>

      {err && <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{err}</div>}
      {info && <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{info}</div>}

      {/* Import preview */}
      {importPreview && (
        <div className="rounded-2xl border border-[#635bff]/25 bg-[#635bff]/5 px-4 py-4">
          <p className="text-sm font-semibold text-slate-950">
            Finance — {importPreview.rows.length} écriture{importPreview.rows.length > 1 ? "s" : ""} trouvée{importPreview.rows.length > 1 ? "s" : ""}
          </p>
          <p className="mt-1 text-xs text-slate-600">
            Loyers : {eur(importPreview.grossRent)} · Assurance : {eur(importPreview.insurance)} · Taxe foncière : {eur(importPreview.propertyTax)}
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => applyImportPreview()} className={cx("rounded-full px-4 py-1.5 text-sm font-semibold", brandBg, brandText)}>Appliquer</button>
            <button type="button" onClick={() => setImportPreview(null)} className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Ignorer</button>
          </div>
        </div>
      )}

      {/* Suggestions Finance : intérêts / assurance emprunteur / CFE — jamais couverts par
          l'import de transactions ci-dessus (voir commentaire sur financeEstimates). */}
      {isReal && !isPinel && (financeEstimates.interestAnnual > 0 || financeEstimates.loanInsuranceAnnual > 0 || financeEstimates.cfeAnnual > 0 || (isLmnp && financeEstimates.immoAmortizationAnnual > 0)) && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-4">
          <p className="text-sm font-semibold text-amber-900">Suggestions depuis vos réglages Finance</p>
          <p className="mt-1 text-xs text-amber-800">
            Estimés à partir de vos mensualités renseignées dans Finance (× 12) — à vérifier avec votre relevé d'intérêts bancaire annuel avant de transmettre au comptable, le montant réel varie légèrement d'une mensualité à l'autre.
          </p>
          <div className="mt-3 space-y-2">
            {financeEstimates.interestAnnual > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2">
                <span className="text-sm text-slate-800">Intérêts d'emprunt estimés : <strong>{eur(financeEstimates.interestAnnual)}</strong> (actuellement saisi : {eur(interest)})</span>
                <button type="button" onClick={() => setInterest(financeEstimates.interestAnnual)} className="shrink-0 rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100">Appliquer</button>
              </div>
            )}
            {financeEstimates.loanInsuranceAnnual > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2">
                <span className="text-sm text-slate-800">Assurance emprunteur estimée : <strong>{eur(financeEstimates.loanInsuranceAnnual)}</strong> (s'ajoute à l'assurance déjà saisie : {eur(insurance)})</span>
                <button
                  type="button"
                  disabled={loanInsuranceApplied}
                  onClick={() => {
                    setInsurance(insurance + financeEstimates.loanInsuranceAnnual);
                    setLoanInsuranceApplied(true);
                  }}
                  className="shrink-0 rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {loanInsuranceApplied ? "Ajoutée ✓" : "Ajouter"}
                </button>
              </div>
            )}
            {financeEstimates.cfeAnnual > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-white px-3 py-2">
                <span className="text-sm text-slate-800">CFE estimée : <strong>{eur(financeEstimates.cfeAnnual)}</strong> (actuellement saisi : {eur(cfe)})</span>
                <button type="button" onClick={() => setCfe(financeEstimates.cfeAnnual)} className="shrink-0 rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100">Appliquer</button>
              </div>
            )}
            {isLmnp && financeEstimates.immoAmortizationAnnual > 0 && (
              <div className="rounded-xl border border-amber-200 bg-white px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm text-slate-800">
                    Amortissement immobilier estimé : <strong>{eur(financeEstimates.immoAmortizationAnnual)}</strong> (actuellement saisi : {eur(amortizationImmobilier)})
                  </span>
                  <button type="button" onClick={() => setAmortizationImmobilier(financeEstimates.immoAmortizationAnnual)} className="shrink-0 rounded-full border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100">Appliquer</button>
                </div>
                <p className="mt-2 text-[0.7rem] leading-4 text-slate-500">
                  Estimation simplifiée = (prix d'achat + frais + travaux) × part amortissable ÷ durée. La méthode par composants de votre comptable (gros-œuvre, toiture, façades...) peut donner un chiffre différent — affinez les hypothèses :
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-700">
                  <label className="flex items-center gap-1.5">
                    Part terrain (non amortissable)
                    <input type="number" min={0} max={100} value={immoTerrainPercent} onChange={(e) => setImmoTerrainPercent(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} className="w-16 rounded-lg border border-slate-300 px-2 py-1" />%
                  </label>
                  <label className="flex items-center gap-1.5">
                    Durée d'amortissement
                    <input type="number" min={1} max={60} value={immoDurationYears} onChange={(e) => setImmoDurationYears(Math.max(1, Number(e.target.value) || 1))} className="w-16 rounded-lg border border-slate-300 px-2 py-1" /> ans
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Aucun régime configuré ── */}
      {noCat && (
        <section className="rounded-3xl border border-amber-200 bg-amber-50 p-6">
          <p className="font-semibold text-amber-900">Aucun régime fiscal configuré</p>
          <p className="mt-2 text-sm leading-6 text-amber-800">
            Rendez-vous dans <strong>Finance → Stratégie financière</strong> pour définir le régime de chaque bien :{" "}
            <strong>LMNP</strong> (meublé), <strong>location nue</strong> ou <strong>Pinel</strong>.
            Cette information est nécessaire pour préparer votre déclaration.
          </p>
        </section>
      )}

      {/* ── Vue d'ensemble par catégorie fiscale ── */}
      {hasCat && (
        <div className="grid gap-3 sm:grid-cols-3">
          {fiscalGroups.lmnp.length > 0 && (
            <button type="button" onClick={() => setRegime(isLmnp ? regime : categorySummaries.lmnp.savedRegime || "lmnp_micro")}
              className={cx("rounded-2xl border-2 p-4 text-left transition", isLmnp ? "border-[#635bff] bg-[#635bff]/5" : "border-slate-200 bg-white hover:border-slate-300")}>
              <p className="text-xs font-semibold text-slate-500">
                Meublé LMNP{fiscalGroups.lmnp.length > 1 ? ` · ${fiscalGroups.lmnp.length} biens` : ""}
              </p>
              <p className="mt-1 text-xl font-bold text-slate-950">
                {categorySummaries.lmnp.hasData ? eur(categorySummaries.lmnp.receiptsTotal) : "—"}
              </p>
              <span className={cx("mt-2 inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-semibold",
                categorySummaries.lmnp.hasData ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800")}>
                {categorySummaries.lmnp.hasData ? "Prêt" : "À compléter"}
              </span>
            </button>
          )}
          {fiscalGroups.nu.length > 0 && (
            <button type="button" onClick={() => setRegime(isNu ? regime : categorySummaries.nu.savedRegime || "nu_micro")}
              className={cx("rounded-2xl border-2 p-4 text-left transition", isNu ? "border-[#635bff] bg-[#635bff]/5" : "border-slate-200 bg-white hover:border-slate-300")}>
              <p className="text-xs font-semibold text-slate-500">
                Location nue{fiscalGroups.nu.length > 1 ? ` · ${fiscalGroups.nu.length} biens` : ""}
              </p>
              <p className="mt-1 text-xl font-bold text-slate-950">
                {categorySummaries.nu.hasData ? eur(categorySummaries.nu.receiptsTotal) : "—"}
              </p>
              <span className={cx("mt-2 inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-semibold",
                categorySummaries.nu.hasData ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800")}>
                {categorySummaries.nu.hasData ? "Prêt" : "À compléter"}
              </span>
            </button>
          )}
          {fiscalGroups.pinel.length > 0 && (
            <button type="button" onClick={() => setRegime("pinel")}
              className={cx("rounded-2xl border-2 p-4 text-left transition", isPinel ? "border-[#635bff] bg-[#635bff]/5" : "border-slate-200 bg-white hover:border-slate-300")}>
              <p className="text-xs font-semibold text-slate-500">
                Pinel{fiscalGroups.pinel.length > 1 ? ` · ${fiscalGroups.pinel.length} biens` : ""}
              </p>
              <p className="mt-1 text-xl font-bold text-slate-950">
                {categorySummaries.pinel.hasData ? eur(categorySummaries.pinel.receiptsTotal) : "—"}
              </p>
              <span className={cx("mt-2 inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-semibold",
                categorySummaries.pinel.hasData ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800")}>
                {categorySummaries.pinel.hasData ? "Prêt" : "À compléter"}
              </span>
            </button>
          )}
        </div>
      )}

      {/* ── Carte catégorie ── */}
      {hasCat && (
        <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">

          {/* Biens inclus */}
          <div className="border-b border-slate-100 bg-slate-50 px-5 py-3">
            <p className="text-xs text-slate-500">
              {(isLmnp ? fiscalGroups.lmnp : isPinel ? fiscalGroups.pinel : fiscalGroups.nu)
                .map((id) => { const p = propertyById.get(id); return p?.label || p?.address_line1 || "Bien"; })
                .join(" · ")}
            </p>
          </div>

          <div className="space-y-7 p-5">

            {/* Régime (non Pinel) */}
            {!isPinel && (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Régime</p>
                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1">
                  {(isLmnp
                    ? [["lmnp_micro", "Micro-BIC"], ["lmnp_reel", "Réel"]] as const
                    : [["nu_micro", "Micro-foncier"], ["nu_reel", "Réel foncier"]] as const
                  ).map(([r, label]) => (
                    <button key={r} type="button" onClick={() => setRegime(r as Regime)}
                      className={cx("rounded-lg px-4 py-2 text-sm font-semibold transition", regime === r ? "bg-white text-slate-950 shadow-sm" : "text-slate-500 hover:text-slate-700")}>
                      {label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-xs text-slate-400">
                  {isMicro
                    ? isLmnp ? `Abattement ${locationKind === "meuble_saisonnier" ? "30 %" : "50 %"} appliqué automatiquement par les impôts` : "Abattement 30 % appliqué automatiquement par les impôts"
                    : "Vous déduisez vos charges réelles — renseignez-les ci-dessous"}
                </p>
                {isLmnp && isMicro && (
                  <select value={locationKind} onChange={(e) => setLocationKind(e.target.value as LocationKind)}
                    className="mt-2 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
                    <option value="meuble_longue">Meublé longue durée (abattement 50 %)</option>
                    <option value="meuble_saisonnier">Meublé de tourisme non classé (abattement 30 %, seuil 15 000 €)</option>
                    <option value="meuble_saisonnier_classe">Meublé de tourisme classé (abattement 50 %)</option>
                  </select>
                )}
              </div>
            )}

            {/* Comparaison visuelle micro / réel */}
            {!isPinel && (receiptsTotal > 0 || commonCharges > 0) && (() => {
              const microVal = isLmnp ? microBicBase : microFoncierBase;
              const reelVal = isLmnp ? realLmnpBase : (realNuBase >= 0 ? foncierTaxableAfterLedger : realNuBase);
              const microBetter = microVal <= reelVal;
              const microKey = (isLmnp ? "lmnp_micro" : "nu_micro") as Regime;
              const reelKey = (isLmnp ? "lmnp_reel" : "nu_reel") as Regime;
              return (
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Comparaison des régimes</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <button type="button" onClick={() => setRegime(microKey)}
                      className={cx("rounded-2xl border-2 p-4 text-left transition", regime === microKey ? "border-[#635bff] bg-[#635bff]/5" : "border-slate-200 bg-white hover:border-slate-300")}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-500">{isLmnp ? "Micro-BIC" : "Micro-foncier"}</p>
                        {microBetter && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[0.65rem] font-semibold text-emerald-800">Plus favorable</span>}
                      </div>
                      <p className="mt-1 text-2xl font-bold text-slate-950">{eur(microVal)}</p>
                      <p className="mt-0.5 text-xs text-slate-500">base imposable estimée</p>
                    </button>
                    <button type="button" onClick={() => setRegime(reelKey)}
                      className={cx("rounded-2xl border-2 p-4 text-left transition", regime === reelKey ? "border-[#635bff] bg-[#635bff]/5" : "border-slate-200 bg-white hover:border-slate-300")}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-500">Réel</p>
                        {!microBetter && <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[0.65rem] font-semibold text-emerald-800">Plus favorable</span>}
                      </div>
                      <p className="mt-1 text-2xl font-bold text-slate-950">{eur(reelVal)}</p>
                      <p className="mt-0.5 text-xs text-slate-500">résultat net estimé</p>
                    </button>
                  </div>
                  <p className="mt-2 text-[0.68rem] text-slate-400">Comparaison indicative sur les montants déjà saisis — cliquez une carte pour basculer de régime.</p>
                </div>
              );
            })()}

            {/* Recettes */}
            {!isPinel && (
              <div>
                <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Recettes {year}</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Loyers perçus (€)" value={grossRent} onChange={setGrossRent} hint="Total des loyers hors charges encaissés sur l'année (utilisez « Importer Finance » pour le remplir automatiquement)." />
                  <Field label="Charges récupérées (€)" value={chargesRecovered} onChange={setChargesRecovered} hint="Provisions sur charges payées par le locataire et que vous récupérez (eau, entretien parties communes...)." />
                  <Field label="Autres recettes (€)" value={otherIncome} onChange={setOtherIncome} hint="Indemnités, remboursements d'assurance ou tout autre revenu lié à ce bien." />
                  <Field label="Dépôt de garantie reçu (€)" value={depositReceived} onChange={setDepositReceived} hint="Indicatif — ne pas l'inclure dans les recettes fiscales." />
                </div>
              </div>
            )}

            {/* Charges déductibles (réel uniquement) */}
            {isReal && !isPinel && (
              <div>
                <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Charges déductibles</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Intérêts d'emprunt (€)" value={interest} onChange={setInterest} hint="Part intérêts de vos mensualités de crédit — le capital remboursé n'est jamais déductible." />
                  <Field label="Assurance (€)" value={insurance} onChange={setInsurance} hint="Assurance propriétaire non occupant (PNO), garantie loyers impayés (GLI)..." />
                  <Field label="Taxe foncière (€)" value={propertyTax} onChange={setPropertyTax} hint="Montant payé dans l'année, hors part refacturée au locataire (ordures ménagères)." />
                  <Field label="Charges copropriété (€)" value={copro} onChange={setCopro} hint="Appels de fonds courants payés à la copropriété." />
                  <Field label="Travaux / réparations (€)" value={repairs} onChange={setRepairs} hint="Entretien et réparations — pas les travaux d'agrandissement, non déductibles de la même façon." />
                  <Field label="Frais de gestion (€)" value={managementFees} onChange={setManagementFees} hint="Honoraires d'agence, frais de comptabilité, adhésion à un centre de gestion agréé..." />
                  <Field label="Eau, électricité, divers (€)" value={utilities} onChange={setUtilities} hint="Charges locatives que vous payez et ne récupérez pas auprès du locataire." />
                  <Field label="Autres charges (€)" value={otherExpenses} onChange={setOtherExpenses} hint="Tout autre frais réel lié à la location non listé ci-dessus." />
                  {isLmnp && <Field label="Amortissements mobilier N (€)" value={amortizationMobilier} onChange={setAmortizationMobilier} hint="Mobilier et équipements de l'année — amortissable sur 5-10 ans." />}
                  {isLmnp && <Field label="Amortissements immobilier N (€)" value={amortizationImmobilier} onChange={setAmortizationImmobilier} hint="Bâtiment hors terrain, amortissable sur 25-40 ans — une estimation est suggérée plus haut si vos données d'achat sont renseignées." />}
                  {isLmnp && <Field label="Amortissements reportés N-1 (€)" value={lmnpCarryForward} onChange={setLmnpCarryForward} hint="Stock non utilisé des exercices précédents, mobilier + immobilier confondus (reportable sans limite) — pré-rempli automatiquement depuis l'année dernière, ou à saisir vous-même la 1ère année si vous arrivez avec un historique déjà en cours." />}
                  <Field label="CFE (€)" value={cfe} onChange={setCfe} hint="Cotisation Foncière des Entreprises, si vous y êtes soumis — déductible en réel foncier comme en LMNP réel." />
                </div>
              </div>
            )}

            {/* Pinel */}
            {isPinel && (
              <div>
                <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Dispositif Pinel</p>
                {fiscalGroups.pinel.length > 1 && (
                  <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
                    <p className="font-semibold">Vous avez {fiscalGroups.pinel.length} biens en Pinel.</p>
                    <p className="mt-1">
                      Ce dossier ne peut préparer qu'un seul bien à la fois (année d'acquisition, prix et durée d'engagement propres à chaque investissement).
                      Choisissez le bien ci-dessous, enregistrez/exportez, puis changez de sélection pour préparer le dossier du bien suivant.
                    </p>
                    <label className="mt-2 block text-[0.7rem] font-semibold text-amber-900">Bien concerné par ce dossier</label>
                    <select
                      value={pinelPropertyId ?? ""}
                      onChange={(e) => {
                        const id = e.target.value || null;
                        setPinelPropertyId(id);
                        applyPinelPropertyAutofill(id);
                      }}
                      className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-slate-900"
                    >
                      {fiscalGroups.pinel.map((id) => {
                        const p = propertyById.get(id);
                        const label = p ? [p.address_line1, p.postal_code, p.city].filter(Boolean).join(", ") || p.label : id;
                        return <option key={id} value={id}>{label}</option>;
                      })}
                    </select>
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label className="text-xs font-semibold text-slate-700">Adresse du bien</label>
                    <p className="text-[0.7rem] text-slate-500 leading-4">Sert uniquement de repère visuel dans vos dossiers — n'affecte aucun calcul.</p>
                    <input value={pinelAddress} onChange={(e) => setPinelAddress(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                      placeholder="Ex : 12 rue des Lilas, 75011 Paris" />
                    {pinelAddress && (propertyById.get(pinelPropertyId ?? "")?.address_line1) &&
                      pinelAddress.startsWith(propertyById.get(pinelPropertyId ?? "")?.address_line1 ?? "___") && (
                      <p className="mt-1 text-[0.68rem] text-slate-400">Récupéré depuis la fiche bien</p>
                    )}
                  </div>
                  <Field label="Année d'acquisition" value={pinelAcqYear} onChange={setPinelAcqYear} hint="Détermine le taux de réduction : il a baissé en 2023 puis 2024, et le dispositif est fermé depuis 2025." />
                  <div>
                    <Field label="Prix d'acquisition (€)" value={pinelAcqPrice} onChange={setPinelAcqPrice} hint="Prix d'achat + frais de notaire + travaux, plafonné à 300 000 € pour le calcul de la réduction." />
                    {pinelAcqPrice > 0 && (() => {
                      const fin = (propertyFinance || []).find((f) => f.property_id === pinelPropertyId);
                      const total = (fin?.purchase_price || 0) + (fin?.notary_fees || 0) + (fin?.agency_fees || 0) + (fin?.works || 0);
                      return total > 0 && pinelAcqPrice === total
                        ? <p className="mt-1 text-[0.68rem] text-slate-400">Récupéré depuis Finance (achat + frais + travaux)</p>
                        : null;
                    })()}
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-slate-700">Durée d'engagement</label>
                    <p className="text-[0.7rem] text-slate-500 leading-4">Plus l'engagement est long, plus la réduction totale est élevée — mais votre argent reste bloqué plus longtemps dans ce bien.</p>
                    <select value={pinelCommitmentYears} onChange={(e) => setPinelCommitmentYears(Number(e.target.value))}
                      className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
                      <option value={6}>6 ans — réduction {(pinelRateFor(pinelAcqYear, 6) * 100).toFixed(1).replace(/\.0$/, "")} %</option>
                      <option value={9}>9 ans — réduction {(pinelRateFor(pinelAcqYear, 9) * 100).toFixed(1).replace(/\.0$/, "")} %</option>
                      <option value={12}>12 ans — réduction {(pinelRateFor(pinelAcqYear, 12) * 100).toFixed(1).replace(/\.0$/, "")} %</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {/* Revenus fonciers Pinel (loyers + charges récupérées) */}
            {isPinel && (
              <div>
                <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Revenus fonciers {year}</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Loyers perçus (€)" value={grossRent} onChange={setGrossRent} hint="Total des loyers hors charges encaissés sur l'année." />
                  <Field label="Charges récupérées (€)" value={chargesRecovered} onChange={setChargesRecovered} hint="Provisions sur charges payées par le locataire et que vous récupérez." />
                  <Field label="Autres recettes (€)" value={otherIncome} onChange={setOtherIncome} hint="Indemnités, remboursements d'assurance ou tout autre revenu lié à ce bien." />
                </div>
              </div>
            )}

            {/* Charges déductibles Pinel (formulaire 2044, régime réel foncier) */}
            {isPinel && (
              <div>
                <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">Charges déductibles (formulaire 2044)</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Intérêts d'emprunt (€)" value={interest} onChange={setInterest} hint="Part intérêts de vos mensualités de crédit — le capital remboursé n'est jamais déductible." />
                  <Field label="Assurance (€)" value={insurance} onChange={setInsurance} hint="Assurance propriétaire non occupant (PNO), garantie loyers impayés (GLI)..." />
                  <Field label="Taxe foncière (€)" value={propertyTax} onChange={setPropertyTax} hint="Montant payé dans l'année, hors part refacturée au locataire." />
                  <Field label="Charges copropriété (€)" value={copro} onChange={setCopro} hint="Appels de fonds courants payés à la copropriété." />
                  <Field label="Travaux / réparations (€)" value={repairs} onChange={setRepairs} hint="Entretien et réparations — pas les travaux d'agrandissement." />
                  <Field label="Frais de gestion (€)" value={managementFees} onChange={setManagementFees} hint="Honoraires d'agence, frais de comptabilité..." />
                </div>
              </div>
            )}

            {/* Registre du déficit foncier reporté (nu réel / Pinel) — ✅ ajouté le 2026-12-08 */}
            {isFoncierReal && (
              <div className="rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-sm font-semibold text-slate-900">Déficit foncier reporté des années précédentes</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  Un déficit foncier non entièrement imputé une année se reporte sur vos revenus fonciers des 10 années suivantes — au-delà, il expire légalement. Si vous arrivez avec un historique déjà en cours (avant d'utiliser lokt), ajoutez-le ici pour chaque année d'origine.
                </p>
                {foncierLedgerExpired.length > 0 && (
                  <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                    <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                    <span>
                      {eur(foncierLedgerExpired.reduce((s, e) => s + e.amount, 0))} de report ({foncierLedgerExpired.map((e) => e.year).join(", ")}) {foncierLedgerExpired.length > 1 ? "ont dépassé" : "a dépassé"} le délai légal de 10 ans et ne {foncierLedgerExpired.length > 1 ? "sont" : "est"} plus utilisable{foncierLedgerExpired.length > 1 ? "s" : ""} pour cette déclaration — ils seront exclus du report proposé pour {year + 1} au prochain enregistrement (vous pouvez aussi les retirer manuellement ci-dessous).
                    </span>
                  </div>
                )}
                <div className="mt-3 space-y-2">
                  {foncierDeficitLedger.map((entry, i) => {
                    const expiresYear = entry.year + 10;
                    const isNearExpiry = expiresYear - year <= 2 && expiresYear >= year;
                    return (
                      <div key={i} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                        <label className="flex items-center gap-1.5 text-xs text-slate-600">
                          Origine
                          <input
                            type="number"
                            value={entry.year}
                            onChange={(e) => {
                              const next = [...foncierDeficitLedger];
                              next[i] = { ...next[i], year: Number(e.target.value) || entry.year };
                              setFoncierDeficitLedger(next);
                            }}
                            className="w-20 rounded-lg border border-slate-300 px-2 py-1"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-xs text-slate-600">
                          Montant
                          <input
                            type="number"
                            value={entry.amount}
                            onChange={(e) => {
                              const next = [...foncierDeficitLedger];
                              next[i] = { ...next[i], amount: Math.max(0, Number(e.target.value) || 0) };
                              setFoncierDeficitLedger(next);
                            }}
                            className="w-24 rounded-lg border border-slate-300 px-2 py-1"
                          />
                          €
                        </label>
                        <span className="text-xs text-slate-500">expire en {expiresYear}{isNearExpiry ? " ⚠️ bientôt" : ""}</span>
                        <button
                          type="button"
                          onClick={() => setFoncierDeficitLedger(foncierDeficitLedger.filter((_, j) => j !== i))}
                          className="ml-auto rounded-lg border border-red-200 px-2 py-1 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          Retirer
                        </button>
                      </div>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setFoncierDeficitLedger([...foncierDeficitLedger, { year: year - 1, amount: 0 }])}
                  className="mt-3 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  + Ajouter un report antérieur
                </button>
              </div>
            )}

            {/* ── Ce que vous déclarez ── */}
            {declarationGuide ? (
              <div className="rounded-3xl border-2 border-[#635bff]/20 bg-gradient-to-br from-[#635bff]/5 to-white p-5">
                <p className="text-[0.68rem] font-semibold uppercase tracking-[0.18em] text-[#635bff]">Ce que vous déclarez aux impôts</p>
                <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="text-xs text-slate-500">{declarationGuide.montantLabel}</p>
                    <p className="mt-0.5 text-3xl font-bold tracking-tight text-slate-950">
                      {declarationGuide.isDeficit ? "−" : ""}{eur(declarationGuide.montant)}
                    </p>
                    <p className="mt-2 max-w-md text-xs leading-5 text-slate-600">{declarationGuide.montantNote}</p>
                  </div>
                  <div className="shrink-0 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                    <p className="text-[0.68rem] font-semibold uppercase tracking-[0.12em] text-slate-400">Formulaire</p>
                    <p className="mt-0.5 text-lg font-bold text-slate-950">{declarationGuide.formulaire}</p>
                    <p className="mt-1 text-xs leading-5 text-slate-500">{declarationGuide.caseHint}</p>
                  </div>
                </div>
                {declarationGuide.needsAccountant && declarationGuide.accountantNote && (
                  <div className="mt-3 flex items-start gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2">
                    <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <p className="text-xs leading-5 text-amber-900">{declarationGuide.accountantNote}</p>
                  </div>
                )}
                {!declarationGuide.needsAccountant && declarationGuide.accountantNote && (
                  <p className="mt-2 text-xs leading-5 text-slate-500">{declarationGuide.accountantNote}</p>
                )}
                <div className="mt-3 flex flex-wrap items-start justify-between gap-2">
                  <p className="text-[0.67rem] leading-5 text-slate-400">
                    <ExclamationTriangleIcon className="mr-1 inline h-3 w-3 text-amber-400" />
                    Cases indicatives — les numéros changent chaque année. Vérifiez sur{" "}
                    <strong className="text-slate-500">impots.gouv.fr</strong> avant de déclarer.
                    lokt.fr n'est pas un logiciel de déclaration officiel.
                  </p>
                  <a
                    href="/guides/declarer-revenus-locatifs"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 rounded-full border border-[#635bff]/30 bg-white px-3 py-1.5 text-[0.72rem] font-semibold text-[#635bff] hover:bg-[#635bff]/5 transition"
                  >
                    Guide complet →
                  </a>
                </div>
              </div>
            ) : receiptsTotal === 0 && !isPinel ? (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-6 text-center">
                <p className="text-sm text-slate-500">Aucune recette renseignée pour {categoryLabel}.</p>
                <button
                  type="button"
                  onClick={importFromFinance}
                  disabled={loading}
                  className={cx("inline-flex items-center gap-2 rounded-full px-5 py-2 text-sm font-semibold", brandBg, brandText, brandHover, loading && "opacity-60")}
                >
                  <ArrowPathIcon className="h-4 w-4" />
                  Importer depuis Finance
                </button>
                <p className="text-xs text-slate-400">ou saisissez les loyers manuellement dans le champ "Recettes" ci-dessus</p>
              </div>
            ) : null}

            {/* Alertes */}
            {alerts.filter((a) => a.tone !== "emerald").length > 0 && (
              <div className="space-y-2">
                {alerts.filter((a) => a.tone !== "emerald").map((alert, idx) => (
                  <div key={idx} className={cx("flex items-start gap-2 rounded-2xl border px-3 py-2 text-sm",
                    alert.tone === "red" ? "border-red-200 bg-red-50 text-red-800" : "border-amber-200 bg-amber-50 text-amber-900")}>
                    <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                    {alert.text}
                  </div>
                ))}
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
              <p className="text-xs text-slate-400">
                {regimeLabel(regime)} · {year}{rowId ? " · Sauvegardé ✓" : ""}
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={save} disabled={loading}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-60">
                  {loading ? "Sauvegarde…" : "Sauvegarder"}
                </button>
                <button type="button" onClick={exportPdf} disabled={pdfExporting}
                  className="inline-flex items-center gap-2 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-60">
                  <ArrowDownTrayIcon className="h-4 w-4" />
                  {pdfExporting ? "Génération…" : "Exporter PDF"}
                </button>
                <button type="button" onClick={exportDossier}
                  className={cx("inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold", brandBg, brandText, brandHover)}>
                  <ArrowDownTrayIcon className="h-4 w-4" />
                  Exporter CSV
                </button>
              </div>
            </div>

          </div>
        </section>
      )}
    </div>
  );
}

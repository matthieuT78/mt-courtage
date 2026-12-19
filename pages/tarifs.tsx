import { useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import AppHeader from "../components/AppHeader";
import AppFooter from "../components/AppFooter";
import { PAID_BILLING_PLANS } from "../lib/billingPlans";
import { supabase } from "../lib/supabaseClient";
import { useScrollReveal } from "../hooks/useScrollReveal";

type Billing = "monthly" | "yearly";

function cx(...c: Array<string | false | null | undefined>) {
  return c.filter(Boolean).join(" ");
}

function formatEuroAmount(value: number) {
  return value.toLocaleString("fr-FR", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function priceLabel(plan: (typeof PAID_BILLING_PLANS)[number], billing: Billing) {
  if (plan.monthlyPrice == null || plan.yearlyPrice == null) return plan.priceLabel;
  return billing === "monthly" ? `${formatEuroAmount(plan.monthlyPrice)} € / mois` : `${formatEuroAmount(plan.yearlyPrice)} € / an`;
}

function PlanCard({
  plan,
  billing,
  loading,
  onCheckout,
  revealDelay,
}: {
  plan: (typeof PAID_BILLING_PLANS)[number];
  billing: Billing;
  loading: boolean;
  onCheckout: (planId: string) => void;
  revealDelay?: number;
}) {
  return (
    <article
      data-scroll-reveal
      data-reveal-delay={revealDelay ?? 0}
      className={cx(
        "flex h-full flex-col rounded-[1.5rem] border bg-white p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md sm:rounded-[1.75rem] sm:p-5",
        plan.recommended ? "border-[#635bff]/30 ring-2 ring-[#635bff]/10" : "border-slate-200"
      )}
    >
      <div className="flex min-h-[3.65rem] items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-900">{plan.name}</p>
          <p className="mt-1 max-w-[11rem] text-xs leading-5 text-slate-500">{plan.audience}</p>
        </div>
        {plan.recommended ? (
          <span className="shrink-0 rounded-full border border-[#635bff]/20 bg-[#635bff]/10 px-2 py-0.5 text-[0.68rem] font-semibold text-[#3f37c9]">
            Recommandé
          </span>
        ) : null}
      </div>

      <div className="mt-3 min-h-[4.5rem]">
        <p className="text-2xl font-semibold leading-tight text-slate-950">{priceLabel(plan, billing)}</p>
        <p className="mt-1 text-xs text-slate-600">
          {billing === "monthly" ? `${plan.yearlyPrice} € / an` : "2 mois offerts"}
        </p>
      </div>

      <p className="inline-flex w-fit rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[0.7rem] font-semibold text-emerald-800">
        Sans engagement
      </p>

      <p className="mt-4 text-sm leading-6 text-slate-600">{plan.description}</p>

      <ul className="mt-4 flex-1 space-y-2 text-sm text-slate-700">
        <li className="font-semibold text-slate-900">{plan.limitLabel}</li>
        {plan.features.map((feature) => (
          <li key={feature} className="flex gap-2">
            <span className="text-[#635bff]">✓</span>
            <span>{feature}</span>
          </li>
        ))}
      </ul>

      <button
        type="button"
        onClick={() => onCheckout(plan.id)}
        disabled={loading}
        className={cx(
          "mt-5 inline-flex w-full items-center justify-center rounded-full px-4 py-2 text-sm font-semibold text-white",
          plan.recommended ? "bg-gradient-to-r from-[#635bff] via-[#00d4ff] to-[#00e5a8] hover:opacity-95" : "bg-slate-950 hover:bg-slate-800",
          loading && "opacity-60"
        )}
      >
        {loading ? "Redirection Stripe…" : "Souscrire"}
      </button>
    </article>
  );
}

export default function TarifsPage() {
  const router = useRouter();
  const title = "Tarifs gestion locative gratuite 2026 | lokt.fr";
  const description =
    "Comparez les offres lokt.fr : gestion locative gratuite pour un logement actif, lokt·one pour les candidatures et l'automatisation, lokt·plus pour le pilotage et les outils bailleur.";
  const pageUrl = "https://lokt.fr/tarifs";
  const ogImage = "https://lokt.fr/lokt-logo.jpg";
  const pricingJsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "lokt.fr",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: pageUrl,
    description,
    // lokt·pro retiré : pas de prix fixé (monthlyPrice: null dans
    // lib/billingPlans.ts) — un Offer schema.org sans `price` ni
    // `priceSpecification` est invalide pour Google (Rich Results), mieux
    // vaut l'omettre que publier une offre incomplète.
    offers: [
      { "@type": "Offer", name: "Gratuit", price: "0", priceCurrency: "EUR", availability: "https://schema.org/InStock" },
      { "@type": "Offer", name: "lokt·one", price: "6.90", priceCurrency: "EUR", availability: "https://schema.org/InStock" },
      { "@type": "Offer", name: "lokt·plus", price: "11.90", priceCurrency: "EUR", availability: "https://schema.org/InStock" },
    ],
  };
  const tarifsFaq = [
    {
      q: "lokt.fr est-il vraiment gratuit ?",
      a: "Oui. Le plan Gratuit permet de gérer 1 logement actif sans limite de durée et sans carte bancaire : bien, bail, locataire, quittances manuelles et PDF, contrat de bail et état des lieux numériques, signature électronique, 25 Mo de stockage et 4 alertes essentielles sont inclus.",
    },
    {
      q: "Quelle est la différence entre le plan Gratuit et lokt·one ?",
      a: "lokt·one débloque les candidatures en ligne (lien dédié, scoring, RGPD), les quittances envoyées automatiquement, le portail locataire, le partage de documents par email, les accusés de réception horodatés et les relances automatiques. Le plan Gratuit couvre la gestion manuelle d'un logement, sans ces automatisations.",
    },
    {
      q: "Combien coûte un abonnement lokt.fr ?",
      a: "lokt·one est à 6,90 €/mois (jusqu'à 2 logements actifs), lokt·plus à 11,90 €/mois (jusqu'à 15 logements actifs). En facturation annuelle, 2 mois sont offerts par rapport au tarif mensuel. Les deux plans sont sans engagement.",
    },
    {
      q: "Puis-je résilier mon abonnement à tout moment ?",
      a: "Oui. Tous les plans lokt.fr sont sans engagement : vous pouvez résilier à tout moment depuis votre espace bailleur. L'abonnement reste actif jusqu'à la fin de la période déjà payée, puis le compte repasse automatiquement au plan Gratuit.",
    },
    {
      q: "lokt.fr prend-il une commission sur mes loyers ?",
      a: "Non. Contrairement à une agence de gestion locative, qui facture en moyenne 7 à 8 % du loyer encaissé en frais de gestion courante, lokt.fr fonctionne avec un abonnement fixe : le montant ne varie jamais selon vos loyers encaissés.",
    },
    {
      q: "Qu'est-ce qu'un « logement actif » ?",
      a: "C'est l'unité de facturation de lokt.fr : un logement suivi activement (avec ou sans bail en cours). Un logement archivé ou sans suivi locatif actif ne compte pas dans la limite de votre plan.",
    },
    {
      q: "Loky, l'assistant IA, est-il inclus dans le prix ?",
      a: "Le plan Gratuit inclut 15 messages par mois avec Loky. L'accès complet est inclus dès le plan lokt·one, avec un usage étendu sur lokt·plus.",
    },
    {
      q: "L'abonnement lokt.fr est-il déductible fiscalement ?",
      a: "Pour un bailleur LMNP, Pinel ou investisseur locatif, l'abonnement peut s'inscrire dans les frais de gestion du bien. La déduction effective dépend toutefois du régime fiscal choisi et de votre situation : lokt.fr ne remplace pas un conseil fiscal personnalisé, à valider avec votre expert-comptable.",
    },
    {
      q: "Qu'est-ce que lokt·pro ?",
      a: "lokt·pro est une offre pour les agences et gestionnaires, pas encore commercialisée, centrée sur la gestion documentaire (dossiers locataires, justificatifs, assurances, diagnostics, accès équipe, traçabilité). Les agences intéressées peuvent déjà contacter lokt.fr pour cadrer le besoin, ou intégrer dès maintenant le widget simulateur gratuit de lokt.fr sur leur site.",
    },
  ];
  const jsonLdItems = [
    pricingJsonLd,
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Accueil", item: "https://lokt.fr" },
        { "@type": "ListItem", position: 2, name: "Tarifs", item: pageUrl },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      inLanguage: "fr-FR",
      mainEntity: tarifsFaq.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
  ];
  useScrollReveal();
  const [billing, setBilling] = useState<Billing>("monthly");
  const [checkoutLoading, setCheckoutLoading] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Redirige systématiquement vers mon-compte/abonnement plutôt que
  // d'appeler Stripe directement ici : cette page avait sa propre logique de
  // paiement dupliquée, jamais mise à jour en même temps que l'autre
  // (ex: gestion du changement de plan sans redirection) — un même fix posé
  // ici et oublié là-bas, cf. incident du 2026-11-13 (issue #2). Un seul
  // chemin d'abonnement/changement de plan à maintenir désormais.
  const startCheckout = async (planId: string) => {
    setCheckoutError(null);
    setCheckoutLoading(planId);

    try {
      if (!supabase) throw new Error("Authentification indisponible.");
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      const redirect = `/mon-compte/abonnement?plan=${encodeURIComponent(planId)}&billing=${billing}`;

      if (!token) {
        router.push(`/mon-compte?mode=register&redirect=${encodeURIComponent(redirect)}`);
        return;
      }

      router.push(redirect);
    } catch (error: any) {
      setCheckoutError(error?.message || "Impossible de démarrer le paiement.");
      setCheckoutLoading(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#f6f9fc] flex flex-col">
      <Head>
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta name="robots" content="index, follow" />
        <link rel="canonical" href={pageUrl} />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="lokt.fr" />
        <meta property="og:locale" content="fr_FR" />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <meta property="og:url" content={pageUrl} />
        <meta property="og:image" content={ogImage} />
        <meta property="og:image:alt" content="Tarifs de l'espace bailleur lokt.fr" />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={description} />
        <meta name="twitter:image" content={ogImage} />
        {jsonLdItems.map((schema, index) => (
          <script key={index} type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />
        ))}
      </Head>

      <AppHeader staticMode />
      <main className="flex-1">
        <section className="relative overflow-hidden border-b border-slate-200 bg-white px-4 pb-10 pt-10 sm:pb-16 sm:pt-14">
          {/* Ligne accent top */}
          <div aria-hidden className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-[#635bff]/60 to-transparent" />
          {/* Orbes statiques */}
          <div aria-hidden className="pointer-events-none absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full bg-[#635bff]/[0.08] blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -right-24 top-16 h-[380px] w-[380px] rounded-full bg-[#00d4ff]/[0.06] blur-3xl" />
          <div className="relative mx-auto max-w-6xl">
            <div className="grid gap-6 sm:gap-8 lg:grid-cols-[1fr,360px] lg:items-end">
              <div>
                <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-[0.72rem] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  Tarifs espace bailleur
                </div>
                <h1 className="mt-5 max-w-3xl font-semibold leading-[0.99] sm:mt-6">
                  <span className="block text-[2.55rem] text-slate-950 sm:text-6xl">Gratuit pour gérer.</span>
                  <span className="mt-1 block text-[2rem] bg-clip-text text-transparent bg-gradient-to-r from-[#635bff] to-[#00b4d8] sm:text-5xl">Payant quand lokt.fr fait plus.</span>
                </h1>
                <p className="mt-5 max-w-3xl text-[0.98rem] leading-7 text-slate-600 sm:mt-6 sm:text-lg">
                  Un logement gratuit pour gérer un locataire en place — bail, état des lieux et signature électronique inclus, sans limite de durée. lokt·one débloque les candidatures, automatise les quittances et ouvre le portail locataire. lokt·plus ajoute le pilotage financier et la boîte à outils bailleur.
                </p>
              </div>

              <div className="rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-xl shadow-[#635bff]/10 sm:rounded-[1.75rem]">
                <p className="text-sm font-semibold text-slate-950">Facturation</p>
                <div className="mt-3 inline-flex rounded-xl border border-slate-200 bg-[#f6f9fc] p-1">
                  {(["monthly", "yearly"] as Billing[]).map((value) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setBilling(value)}
                      className={cx(
                        "rounded-lg px-4 py-2 text-xs font-semibold transition",
                        billing === value ? "bg-slate-950 text-white" : "text-slate-700 hover:bg-white"
                      )}
                    >
                      {value === "monthly" ? "Mensuel" : "Annuel"}
                    </button>
                  ))}
                </div>
                <p className="mt-3 text-xs text-slate-600">L’annuel garde une remise lisible, sans engagement complexe.</p>
              </div>
            </div>
          </div>
        </section>

        <section className="px-4 pb-2 pt-2 sm:pt-4">
          <div className="mx-auto max-w-6xl">
            <div data-scroll-reveal data-reveal-delay="0" className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-white shadow-sm sm:rounded-[1.75rem]">
              <div className="px-4 py-5 sm:px-6 sm:py-6">
                <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-[#635bff]">Pourquoi payer un abonnement plutôt qu'une agence ?</p>
                <h2 className="mt-1 font-semibold leading-tight text-slate-950">
                  <span className="block text-xl sm:text-2xl">0 % de commission sur votre loyer.</span>
                </h2>
                <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                  Pour un loyer de 800 €/mois, une agence facture en moyenne 7 à 8 % de frais de gestion courante
                  (encaissement, quittances, relances), souvent complétés par des frais de mise en location. lokt.fr
                  ne prend jamais de commission sur votre loyer : vous payez un abonnement fixe, quel que soit le montant encaissé.
                </p>
                <div className="mt-5 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Agence (gestion courante)</p>
                    <p className="mt-2 text-2xl font-semibold text-slate-900">~700 à 800 € / an</p>
                    <p className="mt-1 text-xs text-slate-500">7 à 8 % du loyer annuel, en plus des frais de mise en location facturés à part.</p>
                  </div>
                  <div className="rounded-2xl border border-[#635bff]/30 bg-[#635bff]/5 p-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#4f46e5]">lokt·plus, engagement annuel</p>
                    <p className="mt-2 text-2xl font-semibold text-slate-950">119 € / an</p>
                    <p className="mt-1 text-xs text-slate-600">Prix fixe, sans commission, quel que soit le loyer encaissé.</p>
                  </div>
                </div>
                <p className="mt-4 text-xs font-semibold text-emerald-700">
                  Soit environ 600 à 700 € d'économie par an sur ce seul poste, pour un logement.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="px-4 pb-10 pt-8 sm:pb-16 sm:pt-14">
          <div className="relative mx-auto max-w-6xl space-y-6">
          <div className="max-w-3xl pb-2">
            <p data-scroll-reveal data-reveal-delay="0" className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-[#635bff]">Choisir simplement</p>
            <h2 data-scroll-reveal data-reveal-delay="100" className="mt-2 font-semibold leading-tight text-slate-950">
              <span className="block text-3xl sm:text-4xl">Un abonnement lisible.</span>
              <span className="mt-1 block text-2xl text-cyan-600 sm:text-3xl">Le bon niveau quand il devient utile.</span>
            </h2>
          </div>

          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <article data-scroll-reveal data-reveal-delay="0" className="flex h-full flex-col rounded-[1.5rem] border border-emerald-200 bg-emerald-50 p-4 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md sm:rounded-[1.75rem] sm:p-5">
              <div className="min-h-[3.65rem]">
                <p className="text-sm font-semibold text-slate-900">Gratuit</p>
                <p className="mt-1 text-xs leading-5 text-emerald-800">Gestion manuelle</p>
              </div>
              <div className="mt-3 min-h-[4.5rem]">
                <p className="text-2xl font-semibold leading-tight text-slate-950">0 €</p>
                <p className="mt-1 text-xs text-slate-600">1 logement actif inclus</p>
              </div>
              <p className="inline-flex w-fit rounded-full border border-emerald-200 bg-white/70 px-2.5 py-1 text-[0.7rem] font-semibold text-emerald-800">
                Sans engagement
              </p>
              <ul className="mt-4 flex-1 space-y-2 text-sm text-slate-700">
                <li>✓ Bien, bail et locataire</li>
                <li>✓ Loky, ton assistant IA</li>
                <li>✓ Quittances manuelles et PDF</li>
                <li>✓ Contrat de bail et EDL numériques</li>
                <li>✓ Signature électronique du bail et de l'EDL</li>
                <li>✓ 25 Mo de stockage documentaire sécurisé</li>
                <li>✓ Finance simple</li>
                <li>✓ 4 alertes essentielles : retard de paiement, quittance à finaliser, email manquant</li>
                <li className="text-slate-500">Candidatures non incluses</li>
                <li className="text-slate-500">Quittances automatiques non incluses</li>
                <li className="text-slate-500">Portail locataire non inclus</li>
                <li className="text-slate-500">Partage de documents non inclus</li>
                <li className="text-slate-500">Alertes IRL, fin de bail, EDL non incluses</li>
              </ul>
              <Link
                href="/mon-compte?mode=register&redirect=/espace-bailleur"
                className="mt-5 inline-flex min-h-9 w-full items-center justify-center whitespace-nowrap rounded-full bg-emerald-700 px-3 py-2 text-[0.8rem] font-semibold text-white hover:bg-emerald-600"
              >
                Créer espace gratuit
              </Link>
            </article>

            {PAID_BILLING_PLANS.filter((p) => p.id !== "landlord_unlimited").map((plan, i) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                billing={billing}
                loading={checkoutLoading === plan.id}
                onCheckout={startCheckout}
                revealDelay={(i + 1) * 80}
              />
            ))}
          </section>

          {checkoutError ? (
            <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-700">
              {checkoutError}
            </div>
          ) : null}

          <section data-scroll-reveal data-reveal-delay="0" className="overflow-hidden rounded-[1.5rem] border border-slate-200 bg-white shadow-sm sm:rounded-[1.75rem]">
            <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
              <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-500">Comparatif détaillé</p>
              <h2 className="mt-1 font-semibold leading-tight text-slate-950">
                <span className="block text-xl">Ce que chaque abonnement débloque.</span>
                <span className="mt-1 block text-lg text-[#635bff]">Réellement.</span>
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-600">
                Tous les plans sont sans engagement. lokt·one débloque les candidatures et automatise le quotidien ; lokt·plus ajoute le pilotage financier et les outils métier.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="min-w-[760px] w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="bg-[#f6f9fc] text-slate-900">
                    <th className="px-4 py-3 font-semibold sm:px-5">Fonctionnalité</th>
                    <th className="px-4 py-3 font-semibold">Gratuit</th>
                    <th className="px-4 py-3 font-semibold">lokt·one</th>
                    <th className="px-4 py-3 font-semibold">lokt·plus</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-slate-700">
                  {[
                    ["Logements actifs", "1", "Jusqu’à 2", "Jusqu’à 15"],
                    ["Biens, locataires et baux", "Inclus", "Inclus", "Inclus"],
                    ["Loky, assistant IA", "Inclus", "Inclus", "Usage étendu"],
                    ["Quittances PDF manuelles", "Inclus", "Inclus", "Inclus"],
                    ["États des lieux et inventaire", "Inclus", "Inclus", "Inclus"],
                    ["Signature électronique du bail et de l'EDL (eIDAS)", "Inclus", "Inclus", "Inclus"],
                    ["Finance simple", "Inclus", "Inclus", "Inclus"],
                    ["4 alertes essentielles (retard, quittance, email manquant)", "Inclus", "Inclus", "Inclus"],
                    ["Stockage documentaire sécurisé", "25 Mo", "150 Mo", "500 Mo"],
                    ["Dossier de candidature en ligne (lien dédié, scoring, RGPD)", "Non inclus", "Inclus", "Inclus"],
                    ["Alertes IRL, fin de bail et EDL", "Non inclus", "Inclus", "Inclus"],
                    ["Validation loyer par email", "Non inclus", "Inclus", "Inclus"],
                    ["Relance bailleur automatique à J+1", "Non inclus", "Inclus", "Inclus"],
                    ["Envoi automatique des quittances", "Non inclus", "Inclus", "Inclus"],
                    ["Portail locataire (quittances, bail, EDL en ligne)", "Non inclus", "Inclus", "Inclus"],
                    ["Partage des documents avec le locataire par email", "Non inclus", "Inclus", "Inclus"],
                    ["Accusé de réception locataire horodaté", "Non inclus", "Inclus", "Inclus"],
                    ["Vue dossier bail (statut consolidé par location)", "Non inclus", "Inclus", "Inclus"],
                    ["Boîte à outils bailleur", "Non inclus", "Non inclus", "Inclus"],
                    ["Répartition eau, charges, TEOM et régularisation", "Non inclus", "Non inclus", "Inclus"],
                    ["Simulateurs bailleur", "Non inclus", "Non inclus", "Inclus"],
                    ["Performance et cash-flow par bien", "Non inclus", "Non inclus", "Inclus"],
                    ["Aide à la déclaration et exports avancés", "Non inclus", "Non inclus", "Inclus"],
                  ].map(([feature, free, starter, essential]) => (
                    <tr key={feature}>
                      <td className="px-4 py-3 font-medium text-slate-900 sm:px-5">{feature}</td>
                      <td className="px-4 py-3">{free}</td>
                      <td className="px-4 py-3">{starter}</td>
                      <td className="px-4 py-3">{essential}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="grid gap-4 lg:grid-cols-3">
            <div data-scroll-reveal data-reveal-delay="0" className="rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
              <p className="text-sm font-semibold text-slate-900">Gratuit = gestion manuelle</p>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                Un propriétaire peut tester un vrai usage : créer son logement, rattacher un bail, générer une quittance PDF, tenir ses archives et recevoir quatre alertes essentielles. Le partage avec le locataire et le portail en ligne nécessitent le plan lokt·one.
              </p>
            </div>
            <div data-scroll-reveal data-reveal-delay="80" className="rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
              <p className="text-sm font-semibold text-slate-900">lokt·one = candidatures + automatisation</p>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                Le propriétaire paie quand il cherche un nouveau locataire ou quand lokt.fr automatise son quotidien : candidatures en ligne avec scoring, validation paiement, quittances auto, relances, portail locataire, partage des documents et accusés de réception.
              </p>
            </div>
            <div data-scroll-reveal data-reveal-delay="160" className="rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
              <p className="text-sm font-semibold text-slate-900">lokt·plus = pilotage</p>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                Le palier supérieur ajoute la vision investisseur et les outils métier : rentabilité, exports finance, aide à la déclaration, répartitions d’eau, charges, TEOM, régularisation et simulateurs bailleur.
              </p>
            </div>
          </section>

          <section data-scroll-reveal data-reveal-delay="0" className="rounded-[1.5rem] border border-emerald-200 bg-emerald-50 p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
            <div className="grid gap-4 lg:grid-cols-[0.85fr,1.15fr] lg:items-center">
              <div>
                <p className="text-sm font-semibold text-emerald-950">Un coût utile pour piloter votre location</p>
                <p className="mt-2 text-sm leading-6 text-emerald-900">
                  Pour un bailleur LMNP, Pinel ou investisseur locatif, lokt.fr sert à organiser les loyers, quittances, justificatifs,
                  charges, états des lieux et exports. L’abonnement peut donc s’inscrire dans l’outillage de gestion du bien.
                </p>
              </div>
              <div className="rounded-2xl border border-emerald-200 bg-white/70 px-4 py-3 text-xs leading-5 text-emerald-950">
                À vérifier selon votre situation : la déduction fiscale éventuelle dépend du régime choisi, de l’usage réel du service et de
                la validation par votre expert-comptable ou conseil fiscal. lokt.fr aide à piloter, mais ne remplace pas un conseil fiscal personnalisé.
              </div>
            </div>
          </section>

          <section data-scroll-reveal data-reveal-delay="0" className="rounded-[1.5rem] border border-amber-200 bg-amber-50 p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
            <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm font-semibold text-amber-950">lokt·pro arrive ensuite</p>
                <p className="mt-2 max-w-3xl text-sm leading-6 text-amber-900">
                  L’offre lokt·pro n’est pas encore commercialisée. Elle sera construite autour de la gestion documentaire : dossiers
                  locataires, justificatifs, assurances, diagnostics, accès équipe et traçabilité. Les agences intéressées peuvent déjà nous
                  contacter pour cadrer le besoin — ou intégrer dès maintenant notre{" "}
                  <Link href="/widget" className="underline underline-offset-2 hover:text-amber-950">
                    widget simulateur gratuit
                  </Link>{" "}
                  sur leur site.
                </p>
              </div>
              <a
                href="mailto:contact@lokt.fr?subject=Offre%20Pro%20Agence%20lokt.fr"
                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-slate-950 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
              >
                Contacter lokt.fr
              </a>
            </div>
          </section>

          <section data-scroll-reveal data-reveal-delay="0" className="rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
            <p className="text-sm font-semibold text-slate-900">Logement actif ou bail actif ?</p>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Les limites commerciales sont exprimées en <span className="font-semibold text-slate-900">logements actifs</span> : c’est le plus clair
              pour un propriétaire. En interne, les loyers, quittances et états des lieux restent rattachés aux baux actifs. Un logement archivé ou
              sans suivi locatif actif ne doit pas compter comme un usage courant.
            </p>
          </section>

          <section data-scroll-reveal data-reveal-delay="0" className="rounded-[1.5rem] border border-slate-200 bg-slate-50 p-4 sm:rounded-[1.75rem] sm:p-5">
            <p className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-slate-500">FAQ</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight text-slate-950">Questions fréquentes sur les tarifs</h2>
            <div className="mt-5 grid gap-3">
              {tarifsFaq.map((item, i) => (
                <details key={item.q} data-scroll-reveal data-reveal-delay={`${i * 80}`} className="group rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-slate-950">
                    {item.q}
                    <span className="text-slate-400 transition group-open:rotate-180">▾</span>
                  </summary>
                  <p className="mt-3 text-sm leading-6 text-slate-600">{item.a}</p>
                </details>
              ))}
            </div>
          </section>

          <section data-scroll-reveal data-reveal-delay="0" className="rounded-[1.5rem] border border-slate-200 bg-white p-4 shadow-sm sm:rounded-[1.75rem] sm:p-5">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm font-semibold text-slate-900">Vous hésitez sur le bon plan ?</p>
                <p className="mt-1 text-sm text-slate-600">
                  Commencez gratuitement avec un logement actif. lokt.fr vous proposera l’abonnement seulement quand le besoin devient concret.
                </p>
              </div>
              <div className="grid gap-2 sm:flex sm:flex-wrap">
                <Link href="/#espace-bailleur" className="inline-flex min-h-11 items-center justify-center rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50">
                  Voir l’espace bailleur
                </Link>
                <Link href="/gestion-locative-lmnp" className="inline-flex min-h-11 items-center justify-center rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50">
                  Gestion LMNP
                </Link>
                <Link href="/mon-compte?mode=register&redirect=/espace-bailleur" className="inline-flex min-h-11 items-center justify-center rounded-full bg-slate-950 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800">
                  Démarrer gratuitement
                </Link>
              </div>
            </div>
          </section>

          <p className="text-xs text-slate-500">
            Aucune carte bancaire demandée pour le plan gratuit.
          </p>
          </div>
        </section>
      </main>
      <AppFooter />
    </div>
  );
}

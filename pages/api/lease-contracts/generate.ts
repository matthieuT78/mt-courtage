import type { NextApiRequest, NextApiResponse } from "next";
import PDFDocument from "pdfkit";
import { requireApiUser, requireMatchingUser } from "../../../lib/apiAuth";
import { contractPdfPath, LEASE_CONTRACT_BUCKET, leaseContractKindLabels } from "../../../lib/leaseContract";
import { supabaseAdmin } from "../../../lib/supabaseAdmin";
import { invalidateStorageCache } from "../../../lib/storageQuota";

const text = (value: unknown, fallback = "Non renseigné") => String(value ?? "").trim() || fallback;
const euro = (value: unknown) => Number(value || 0).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const yesNo = (value: unknown) => (value ? "Oui" : "Non");
const line = (values: unknown[]) => values.map((value) => String(value || "").trim()).filter(Boolean).join(", ");
const fiscalIdRequired = (country: unknown) => !["GP", "MQ", "GF", "RE", "YT"].includes(String(country || "FR").toUpperCase());
const propertyAddress = (data: any) =>
  line([data.property_address_line1, data.property_address_line2, data.property_postal_code, data.property_city, data.property_country]) ||
  data.property_address;

function missingRequiredFields(payload: any) {
  const d = payload.form_data || {};
  const required = [
    "landlord_name",
    "landlord_address",
    "tenant_name",
    "property_address_line1",
    "property_postal_code",
    "property_city",
    "housing_nature",
    "housing_type",
    "legal_regime",
    "building_period",
    "surface_m2",
    "main_rooms",
    "heating_method",
    "hot_water_method",
    ...(fiscalIdRequired(d.property_country) ? ["fiscal_property_id"] : []),
    "destination",
    "ict_equipment",
    "dpe_class",
    "ges_class",
    "start_date",
    "end_date",
    ...(payload.contract_kind === "mobility" ? ["mobility_reason"] : []),
    "rent_amount",
    "charges_amount",
    "charges_type",
    ...(payload.contract_kind === "mobility" ? [] : ["deposit_amount"]),
    "payment_method",
    "payment_day",
    ...(d.rent_revision_enabled ? ["irl_reference"] : []),
    ...(d.rent_controlled_area ? ["reference_rent", "reference_rent_increased"] : []),
    "signature_place",
    "signature_date",
  ];
  return required.filter((key) => String(d[key] ?? "").trim() === "");
}

export type SignedEntry = { role: "Bailleur" | "Locataire" | "Colocataire"; name: string; signedAt: Date };

// signedEntries n'est fourni que par confirm.ts, une fois la signature
// électronique entièrement recueillie (toutes les parties) — jamais au
// moment de la génération initiale, où l'on ne sait pas encore si le bail
// sera signé à la main ou électroniquement.
export function makePdf(payload: any, opts?: { signedEntries?: SignedEntry[] }) {
  return new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument({ size: "A4", margin: 54, info: { Title: "Contrat de location" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    const d = payload.form_data || {};
    const isProfessional = payload.contract_kind === "professional";
    const signedByRole = new Map((opts?.signedEntries || []).map((e) => [e.role, e]));
    const fmtSignedDate = (date: Date) =>
      date.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

    const W = doc.page.width - 108; // usable width (2 × margin 54)

    const heading = (value: string) => {
      doc.moveDown(1.4);
      doc.font("Helvetica-Bold").fontSize(11).fillColor("#0f172a").text(value.toUpperCase(), { characterSpacing: 0.3 });
      doc.moveDown(0.15);
      doc.moveTo(doc.page.margins.left, doc.y)
        .lineTo(doc.page.margins.left + W, doc.y)
        .strokeColor("#94a3b8").lineWidth(0.5).stroke();
      doc.moveDown(0.5);
      doc.font("Helvetica").fontSize(9.5).fillColor("#1e293b");
    };

    const row = (label: string, value: unknown) => {
      doc.moveDown(0.15);
      const x = doc.page.margins.left;
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#475569").text(label, x, y, { width: W * 0.42, lineBreak: false });
      doc.font("Helvetica").fontSize(9.5).fillColor("#0f172a").text(text(value), x + W * 0.44, y, { width: W * 0.56 });
    };

    const clause = (title: string, body: string) => {
      doc.moveDown(0.8);
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#0f172a").text(title);
      doc.moveDown(0.2);
      doc.font("Helvetica").fontSize(9.5).fillColor("#1e293b").text(body, { lineGap: 2 });
    };

    // ── En-tête ──────────────────────────────────────────────
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#0f172a").text("CONTRAT DE LOCATION", { align: "center", characterSpacing: 1 });
    doc.moveDown(0.35).fontSize(11).fillColor("#334155").text(leaseContractKindLabels[payload.contract_kind], { align: "center" });
    doc.moveDown(0.4).font("Helvetica").fontSize(7.5).fillColor("#64748b").text(
      isProfessional
        ? "Établi conformément à l'article 57 A de la loi n°86-1290 du 23 décembre 1986 (bail professionnel) et au droit commun des contrats (Code civil)."
        : "Établi conformément à la loi n°89-462 du 6 juillet 1989, à la loi ALUR du 24 mars 2014 et au décret n°2015-587 du 29 mai 2015.",
      { align: "center" }
    );
    doc.moveDown(0.6);
    doc.moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.margins.left + W, doc.y)
      .strokeColor("#e2e8f0").lineWidth(1).stroke();
    doc.moveDown(0.6);
    doc.fontSize(8).fillColor("#475569").text(
      isProfessional
        ? "Ce contrat a pleine valeur juridique une fois signé par les deux parties. Avant signature, joignez également les annexes obligatoires restantes : dossier de diagnostics techniques (dont DPE). Ce modèle ne couvre pas : bail commercial (activité commerciale, artisanale ou industrielle), colocation avec baux individuels, SCI comme locataire d'un local mixte, clauses spécifiques à l'activité réglementée exercée."
        : "Ce contrat a pleine valeur juridique une fois signé par les deux parties. La notice d’information est jointe en dernière page. Avant signature, joignez également les annexes obligatoires restantes : dossier de diagnostics techniques (dont DPE), état des lieux d’entrée, et inventaire du mobilier si location meublée. Ce modèle ne couvre pas : colocation avec baux individuels, logement conventionné APL/Anah, locataire personne morale, SCI, bail commercial.",
      { align: "left", lineGap: 2 }
    );

    // ── 1. Parties ───────────────────────────────────────────
    heading("1. Désignation des parties");
    row("Bailleur", d.landlord_name);
    row("Adresse du bailleur", d.landlord_address);
    if (d.mandataire_name) {
      doc.moveDown(0.4);
      row("Mandataire / gestionnaire", d.mandataire_name);
      if (d.mandataire_address) row("Adresse du mandataire", d.mandataire_address);
    }
    doc.moveDown(0.4);
    if (d.landlord_phone) row("Téléphone portable du bailleur", d.landlord_phone);
    row("Locataire", d.tenant_name);
    if (d.co_tenant_name) row(isProfessional ? "Co-preneur" : "Co-locataire", d.co_tenant_name);
    if (d.tenant_email) row("Adresse e-mail du locataire", d.tenant_email);
    if (d.tenant_phone) row("Téléphone portable du locataire", d.tenant_phone);
    if (d.garant_name) {
      doc.moveDown(0.4);
      row("Garant / caution solidaire", d.garant_name);
      if (d.garant_address) row("Adresse du garant", d.garant_address);
    }

    // ── 2. Logement ──────────────────────────────────────────
    heading("2. Objet du contrat et désignation du logement");
    row("Adresse du logement", propertyAddress(d));
    if (d.housing_nature) row("Nature du logement", d.housing_nature);
    row("Type d’habitat", d.housing_type);
    if (d.floor) row("Étage", d.floor);
    doc.moveDown(0.4);
    row("Régime juridique de l’immeuble", d.legal_regime);
    if (d.lot_number) row("Numéro de lot de copropriété", d.lot_number);
    row("Identifiant fiscal du logement", d.fiscal_property_id);
    row("Période de construction", d.building_period);
    doc.moveDown(0.4);
    row("Surface habitable", d.surface_m2 ? `${d.surface_m2} m²` : "");
    row("Nombre de pièces principales", d.main_rooms);
    row("Mode de chauffage", d.heating_method);
    row("Production d’eau chaude", d.hot_water_method);
    row("Destination des locaux", d.destination);
    row("Équipements ICT (accès internet, télévision…)", d.ict_equipment);
    if (d.other_parts) { doc.moveDown(0.4); row("Autres parties du logement", d.other_parts); }
    if (d.private_equipment) row("Équipements privatifs", d.private_equipment);
    if (d.common_equipment) row("Parties et équipements communs", d.common_equipment);
    row("Usage", isProfessional ? (d.destination || "Usage exclusivement professionnel") : "Habitation à titre de résidence principale");
    if (payload.contract_kind !== "empty_primary" && !isProfessional) { doc.moveDown(0.4); row("Mobilier principal", d.furniture_inventory); }

    // DPE & GES
    doc.moveDown(0.8);
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#0f172a")
      .text("Diagnostic de performance énergétique (DPE) et émissions de gaz à effet de serre (GES)");
    doc.moveDown(0.3);
    doc.font("Helvetica").fontSize(9.5).fillColor("#1e293b");
    row("Classe DPE", d.dpe_class || "Non renseigné");
    if (d.energy_kwh_sqm) row("Consommation énergétique estimée", `${d.energy_kwh_sqm} kWh/m²/an`);
    row("Classe GES", d.ges_class || "Non renseigné");
    if (d.ges_kgco2_sqm) row("Émissions de GES estimées", `${d.ges_kgco2_sqm} kg CO₂/m²/an`);
    if (d.estimated_energy_cost) row("Estimation annuelle des dépenses d’énergie", euro(d.estimated_energy_cost) + (d.energy_reference_year ? ` (référence ${d.energy_reference_year})` : ""));

    // ── 3. Durée ─────────────────────────────────────────────
    heading("3. Date de prise d’effet et durée");
    row("Date de prise d’effet", d.start_date);
    row("Date de fin", d.end_date);
    doc.moveDown(0.5);
    doc.font("Helvetica").fontSize(9.5).fillColor("#1e293b");
    if (payload.contract_kind === "empty_primary") {
      const landlordIsCompany = !!d.landlord_is_company;
      const durationWords = landlordIsCompany ? "six (6)" : "trois (3)";
      const landlordStatus = landlordIsCompany ? "personne morale" : "personne physique";
      doc.text(`Ce contrat est conclu pour une durée de ${durationWords} ans, le bailleur étant une ${landlordStatus} (article 10 de la loi n°89-462 du 6 juillet 1989). Il est reconduit tacitement par périodes de ${durationWords} ans. Le bailleur souhaitant donner congé doit notifier le locataire par lettre recommandée avec accusé de réception ou acte d’huissier au moins six (6) mois avant le terme du contrat.`, { lineGap: 2 });
    } else if (payload.contract_kind === "furnished_primary") {
      doc.text("Ce contrat est conclu pour une durée de un (1) an, conformément à l’article 11 de la loi n°89-462 du 6 juillet 1989. Il est reconduit tacitement par périodes d’un an. Le bailleur souhaitant donner congé doit notifier le locataire par lettre recommandée avec accusé de réception ou acte d’huissier au moins trois (3) mois avant le terme du contrat.", { lineGap: 2 });
    } else if (payload.contract_kind === "furnished_student") {
      doc.text("Ce contrat est conclu pour une durée de neuf (9) mois, conformément à l’article 25-7 de la loi n°89-462 du 6 juillet 1989. Il n’est pas reconduit tacitement à son terme. Le locataire peut donner congé à tout moment avec un préavis d’un mois.", { lineGap: 2 });
    } else if (payload.contract_kind === "mobility") {
      row("Motif d’éligibilité au bail mobilité", d.mobility_reason);
      doc.moveDown(0.4).text("Ce contrat est un bail mobilité au sens de l’article 25-12 de la loi n°89-462 du 6 juillet 1989. Il n’est ni renouvelable ni reconductible. Aucun dépôt de garantie ne peut être exigé. Le locataire peut donner congé à tout moment avec un préavis d’un mois.", { lineGap: 2 });
    } else if (isProfessional) {
      doc.text("Ce contrat est un bail professionnel au sens de l’article 57 A de la loi n°86-1290 du 23 décembre 1986. Il est conclu pour une durée minimale de six (6) ans et reconduit tacitement par périodes de six ans, sauf congé délivré par l’une des parties. Le locataire peut donner congé à tout moment, par lettre recommandée avec accusé de réception, avec un préavis de six (6) mois. Le bailleur ne peut donner congé qu’à l’échéance du contrat, avec le même préavis de six mois, sans avoir à justifier d’un motif — ce bail ne confère au locataire ni droit au renouvellement automatique ni indemnité d’éviction, à la différence d’un bail commercial.", { lineGap: 2 });
    } else {
      // contract_kind === "other" : aucun régime légal type ne correspond à ce
      // contrat (locataire personne morale hors bail professionnel, usage
      // atypique...) — dire explicitement que ce champ est à la charge des
      // parties plutôt que de laisser cette section muette, ce qui donnerait
      // l'impression d'un PDF incomplet plutôt que d'un choix assumé.
      doc.font("Helvetica-Oblique").fillColor("#64748b").text(
        "Ce contrat ne correspond à aucun des régimes légaux type proposés par ce générateur (location vide, meublée, étudiante, mobilité ou bail professionnel). La durée, les conditions de reconduction et les modalités de congé doivent être définies librement par les parties ci-dessous, et il est recommandé de faire vérifier ce contrat par un professionnel du droit avant signature.",
        { lineGap: 2 }
      );
      doc.font("Helvetica").fillColor("#1e293b");
    }
    doc.moveDown(0.5);
    doc.font("Helvetica").fontSize(9.5).text(
      isProfessional
        ? "Un état des lieux contradictoire sera établi à l’entrée dans les lieux et à la sortie du locataire. À défaut d’état des lieux d’entrée, le locataire est présumé avoir reçu les locaux en bon état de réparations locatives (article 1731 du Code civil)."
        : "Un état des lieux contradictoire sera établi à l’entrée dans les lieux et à la sortie du locataire, conformément à l’article 3-2 de la loi du 6 juillet 1989. À défaut d’état des lieux d’entrée, le logement est présumé avoir été remis en bon état de réparations locatives.",
      { lineGap: 2 }
    );

    // ── 4. Conditions financières ─────────────────────────────
    heading("4. Conditions financières");
    row("Loyer mensuel hors charges", euro(d.rent_amount));
    row("Charges mensuelles", euro(d.charges_amount));
    row("Nature des charges", d.charges_type || (payload.contract_kind === "empty_primary" ? "Provision sur charges récupérables avec régularisation annuelle" : "À préciser"));
    row("Total mensuel (loyer + charges)", euro(Number(d.rent_amount || 0) + Number(d.charges_amount || 0)));
    doc.moveDown(0.4);
    row("Modalité de règlement", d.payment_method);
    row("Date de paiement", d.payment_day ? `Le ${d.payment_day} de chaque mois` : "");
    row("Dépôt de garantie", payload.contract_kind === "mobility" ? "Aucun (bail mobilité)" : euro(d.deposit_amount));
    if (d.previous_rent) { doc.moveDown(0.4); row("Dernier loyer du précédent locataire", euro(d.previous_rent)); }
    if (d.previous_tenant_departure_date) row("Date de départ du précédent locataire", d.previous_tenant_departure_date);
    doc.moveDown(0.4);
    row(isProfessional ? "Révision annuelle du loyer (ILAT)" : "Révision annuelle du loyer (IRL)", yesNo(d.rent_revision_enabled));
    if (d.rent_revision_enabled) {
      row(isProfessional ? "Référence ILAT" : "Trimestre de référence IRL", d.irl_reference);
      doc.moveDown(0.3).font("Helvetica").fontSize(9.5).text(
        isProfessional
          ? "Le loyer d’un bail professionnel est libre : cette révision résulte d’une clause d’indexation librement convenue entre les parties, et non d’une obligation légale. Elle est calculée chaque année à la date anniversaire du contrat selon la formule : Nouveau loyer = Loyer en cours × (Nouvel ILAT / ILAT de référence), l’ILAT (indice des loyers des activités tertiaires) étant publié chaque trimestre par l’INSEE."
          : "Le loyer sera révisé chaque année à la date anniversaire du contrat selon la formule : Nouveau loyer = Loyer en cours × (Nouvel IRL / IRL de référence), conformément à l’article 17-1 de la loi du 6 juillet 1989.",
        { lineGap: 2 }
      );
    }
    doc.moveDown(0.4);
    if (!isProfessional) {
    row("Zone soumise à encadrement des loyers", yesNo(d.rent_controlled_area));
    if (d.rent_controlled_area) {
      if (d.reference_rent) row("Loyer de référence", `${euro(d.reference_rent)} / mois`);
      row("Loyer de référence majoré", d.reference_rent_increased ? `${euro(d.reference_rent_increased)} / mois` : "");
      row("Complément de loyer", d.rent_supplement ? `${euro(d.rent_supplement)} / mois` : "Aucun");
      if (d.rent_supplement_reason) row("Justification du complément", d.rent_supplement_reason);
    }
    }

    // ── 5. Clauses ───────────────────────────────────────────
    heading("5. Travaux, obligations et clauses particulières");
    if (d.recent_works) row("Travaux réalisés depuis le précédent contrat", d.recent_works);
    if (d.tenant_agency_fees) row("Honoraires imputés au locataire", euro(d.tenant_agency_fees));
    if (d.tenant_inventory_fees) row("Honoraires d’état des lieux imputés au locataire", euro(d.tenant_inventory_fees));

    // Bail résidence principale (vide/meublé/étudiant) : contrat-type fixé par le décret
    // n°2015-587 du 29 mai 2015, modifié par le décret n°2026-596 du 6 juillet 2026 —
    // clause résolutoire ramenée à six semaines (au lieu de deux mois) et restreinte à
    // trois motifs, défaut d'assurance et troubles de voisinage devenant des clauses
    // facultatives distinctes, et ajout d'une clause de servitude de résidence principale.
    // Cette réforme ne concerne ni le bail mobilité (art. 25-12, régime dérogatoire non
    // visé par le décret) ni le bail professionnel (loi n°86-1290, hors décret 2015-587) :
    // ces deux cas gardent leur clause résolutoire antérieure, inchangée.
    const isResidencePrincipaleLease = !isProfessional && payload.contract_kind !== "mobility";

    if (isProfessional) {
      clause(
        "Clause résolutoire",
        "Le contrat prévoit sa résiliation de plein droit en cas de défaut de paiement du loyer, des charges ou du dépôt de garantie, ou de manquement grave à une obligation essentielle du contrat, un mois après une mise en demeure restée infructueuse (résolution pour inexécution, articles 1224 et suivants du Code civil)."
      );
    } else if (payload.contract_kind === "mobility") {
      clause(
        "Clause résolutoire",
        "Le contrat prévoit sa résiliation de plein droit, deux mois après un commandement de payer resté infructueux, en cas de défaut de paiement du loyer ou des charges aux termes convenus, ou de défaut de souscription d’une assurance des risques locatifs (art. 24 loi du 6 juillet 1989)."
      );
    } else {
      clause(
        "Clause résolutoire",
        "Le contrat prévoit sa résiliation de plein droit, six semaines après la date d’un commandement de payer demeuré infructueux, en cas de défaut de paiement du loyer ou des charges aux termes convenus, ou de non-versement du dépôt de garantie (art. 24 de la loi n°89-462 du 6 juillet 1989 ; décret n°2015-587 du 29 mai 2015, modifié par le décret n°2026-596 du 6 juillet 2026)."
      );
    }

    if (d.annual_insurance_clause !== false) {
      clause(
        isProfessional ? "Assurance des locaux professionnels" : "Assurance habitation",
        isProfessional
          ? "Le locataire est tenu de souscrire une assurance responsabilité civile professionnelle et une assurance couvrant les risques locatifs afférents aux locaux (incendie, dégâts des eaux), et de remettre une attestation au bailleur lors de la remise des clés, puis à chaque renouvellement et sur simple demande."
          : "Le locataire est tenu de souscrire une assurance contre les risques locatifs (incendie, dégâts des eaux, responsabilité civile) et de remettre une attestation au bailleur lors de la remise des clés, puis à chaque renouvellement et sur simple demande (art. 7 g) de la loi du 6 juillet 1989)."
      );
      if (isResidencePrincipaleLease) {
        clause(
          "Clause résolutoire pour défaut d’assurance",
          "Le contrat peut être résilié de plein droit, un mois après un commandement resté infructueux, en cas de non-souscription par le locataire d’une assurance contre les risques locatifs."
        );
      }
    }

    if (isResidencePrincipaleLease) {
      clause(
        "Clause résolutoire pour troubles de voisinage",
        "Le contrat peut être résilié de plein droit en cas de troubles de voisinage constatés par une décision de justice passée en force de chose jugée."
      );
    }

    if (isResidencePrincipaleLease && d.primary_residence_servitude) {
      clause(
        "Servitude de résidence principale",
        "Le logement objet du présent contrat est soumis à l’obligation prévue à l’article L. 151-14-1 du code de l’urbanisme : il est à usage exclusif de résidence principale. En cas de non-respect de cette servitude, le contrat peut être résilié de plein droit à l’expiration d’un délai de mise en demeure fixé par le maire (décret n°2026-596 du 6 juillet 2026)."
      );
    }

    clause(
      "Obligations d’entretien du locataire",
      isProfessional
        ? "Le locataire est tenu d’entretenir les locaux en bon état et d’effectuer les réparations locatives à sa charge (articles 1728 et 1730 du Code civil). Il ne peut effectuer de transformation ou travaux sans accord écrit préalable du bailleur."
        : "Le locataire est tenu d’entretenir le logement en bon état et d’effectuer les réparations locatives à sa charge, telles que définies par le décret n°87-712 du 26 août 1987. Il ne peut effectuer de transformation ou travaux sans accord écrit préalable du bailleur (art. 7 b) et f) de la loi du 6 juillet 1989)."
    );

    clause(
      "Sous-location et cession",
      isProfessional
        ? "Le locataire ne peut sous-louer les locaux, même partiellement, ni céder le présent bail, sans l’accord écrit préalable du bailleur (clause contractuelle dérogeant à la faculté de principe de l’article 1717 du Code civil)."
        : "Le locataire ne peut sous-louer le logement, même partiellement, ni céder le présent bail, sans l’accord écrit préalable du bailleur. En cas de sous-location autorisée, le loyer payé par le sous-locataire ne peut excéder le loyer principal (art. 8 de la loi du 6 juillet 1989)."
    );

    if (d.co_tenant_name) {
      // Le bail professionnel relève de la loi n°86-1290 et du droit commun, pas de la loi de 1989 :
      // "colocataire" et le plafond de solidarité de l'art. 8-1 IV (loi ALUR) n'y ont pas cours — la
      // solidarité entre preneurs professionnels repose sur sa stipulation expresse (art. 1310 C. civ.)
      // et dure tant que le bail n'est pas modifié par avenant.
      clause(
        isProfessional ? "Solidarité entre co-preneurs" : "Solidarité entre co-locataires",
        isProfessional
          ? `Les preneurs ${text(d.tenant_name)} et ${text(d.co_tenant_name)} sont solidairement tenus de l’ensemble des obligations découlant du présent bail professionnel, notamment du paiement du loyer et des charges, cette solidarité étant expressément stipulée conformément à l’article 1310 du Code civil. Le bailleur peut réclamer à l’un ou l’autre la totalité des sommes dues sans ordre de préférence.`
          : `Les co-locataires ${text(d.tenant_name)} et ${text(d.co_tenant_name)} sont solidairement tenus de l’ensemble des obligations découlant du présent bail, notamment du paiement du loyer et des charges. Le bailleur peut réclamer à l’un ou l’autre la totalité des sommes dues sans ordre de préférence. Conformément à l’article 8-1 IV de la loi n°89-462 du 6 juillet 1989, la solidarité du co-locataire ayant donné congé — ainsi que celle de sa caution, le cas échéant — cesse au terme d’un délai de six mois après la date d’effet de ce congé, sauf si un nouveau co-locataire est entré dans les lieux avant l’expiration de ce délai.`
      );
    }

    if (!isProfessional) {
      clause(
        "Décence et performance énergétique",
        "Le bailleur certifie que le logement répond aux critères de décence définis par le décret n°2002-120 du 30 janvier 2002 et respecte les exigences de performance énergétique applicables aux logements décents (loi n°2021-1104 du 22 août 2021)."
      );
    }

    if (d.special_terms) {
      clause("Clauses particulières", d.special_terms);
    }

    // ── 6. Annexes ───────────────────────────────────────────
    heading("6. Annexes à remettre avec le contrat");
    const annexes: [string, unknown, boolean?][] = [
      ["Notice d’information bailleur-locataire (synthèse jointe en dernière page)", true],
      ["Dossier de diagnostic technique (dont DPE)", d.annex_diagnostics],
      ["État des lieux d’entrée", d.annex_inventory_report],
      ["Inventaire et état détaillé du mobilier", d.annex_furniture, payload.contract_kind !== "empty_primary" && !isProfessional],
      ["Extrait du règlement de copropriété utile au locataire", d.annex_copro],
      [isProfessional ? "Attestation d’assurance des locaux professionnels du locataire" : "Attestation d’assurance habitation du locataire", d.annex_insurance],
    ];
    for (const [label, checked, applicable = true] of annexes) {
      if (applicable) {
        doc.moveDown(0.2);
        doc.font("Helvetica").fontSize(9.5).fillColor("#0f172a")
          .text(`${checked ? "[x]" : "[ ]"}  ${label}`, { lineGap: 2 });
      }
    }

    // ── 7. Signature ─────────────────────────────────────────
    heading("7. Signatures");
    row("Fait à", d.signature_place);
    row("Le", d.signature_date);
    doc.moveDown(1.5);

    // Bloc manuscrit (ligne à signer) ou bloc électronique (mention + renvoi
    // au certificat en dernière page) selon que ce rôle a signé électroniquement
    // — jamais les deux : une ligne vide jamais remplie à côté d'une signature
    // électronique déjà recueillie n'apporte rien, juste de la confusion.
    const signatureBlock = (roleLabel: string, roleKey: SignedEntry["role"], name: string) => {
      const signed = signedByRole.get(roleKey);
      doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#0f172a").text(`${roleLabel} — ${text(name)}`);
      if (signed) {
        // Pas de ✓ Unicode : les fonts standard PDFKit (Helvetica) sont en
        // encodage WinAnsi et le rendent en caractère erroné (déjà contourné
        // de la même façon sur la page de certificat, voir lib/pdfStamp.ts).
        doc.moveDown(0.3).font("Helvetica-Bold").fontSize(8.5).fillColor("#059669").text(
          `OK — Signé électroniquement le ${fmtSignedDate(signed.signedAt)} — voir le certificat de signature en dernière page.`,
          { lineGap: 2 }
        );
      } else {
        doc.moveDown(0.3).font("Helvetica").fontSize(9).fillColor("#64748b").text("Précédée de la mention manuscrite « Lu et approuvé »");
        doc.moveDown(3.5);
        doc.moveTo(doc.page.margins.left, doc.y)
          .lineTo(doc.page.margins.left + W * 0.45, doc.y)
          .strokeColor("#94a3b8").lineWidth(0.5).stroke();
        doc.moveDown(0.3).font("Helvetica").fontSize(8).fillColor("#94a3b8").text(`Signature du ${roleLabel.toLowerCase()}`);
      }
    };

    signatureBlock("Bailleur", "Bailleur", d.landlord_name);
    doc.moveDown(2);
    signatureBlock("Locataire", "Locataire", d.tenant_name);

    if (d.co_tenant_name) {
      doc.moveDown(2);
      signatureBlock(isProfessional ? "Co-preneur" : "Co-locataire", "Colocataire", d.co_tenant_name);
    }

    doc.moveDown(2).fontSize(8).fillColor("#94a3b8").text(
      isProfessional
        ? "Ce document doit être complété par les annexes applicables. Pour toute situation particulière (activité réglementée, bail commercial, clause spécifique), consultez un professionnel du droit."
        : "Ce document doit être complété par les annexes applicables. Pour toute situation particulière (colocation avec baux individuels, logement conventionné, locataire personne morale, clause spécifique), consultez un professionnel du droit.",
      { lineGap: 2 }
    );

    // ── ANNEXE — Notice d'information ─────────────────────────
    doc.addPage();
    doc.font("Helvetica-Bold").fontSize(15).fillColor("#0f172a").text("ANNEXE", { align: "center" });
    doc.moveDown(0.2).fontSize(12.5).fillColor("#334155").text("Notice d'information relative aux droits et obligations des locataires et des bailleurs", { align: "center" });
    doc.moveDown(0.5);
    doc.font("Helvetica-Oblique").fontSize(8).fillColor("#64748b").text(
      isProfessional
        ? "Synthèse informative rédigée par lokt.fr à partir de l'article 57 A de la loi n°86-1290 du 23 décembre 1986 et du droit commun des contrats (Code civil). " +
          "Le bail professionnel laisse une large liberté contractuelle aux parties — ce document ne s'y substitue pas juridiquement et vise seulement à informer des principaux " +
          "repères applicables. En cas de doute, consultez un professionnel du droit."
        : "Synthèse informative rédigée par lokt.fr à partir des dispositions de la loi n°89-462 du 6 juillet 1989 et de ses textes d'application. " +
          "Ce document ne reproduit pas le modèle officiel fixé par l'arrêté du 29 mai 2015 et ne s'y substitue pas juridiquement — il vise à informer " +
          "les parties de leurs principaux droits et obligations. En cas de doute, consultez un professionnel du droit ou l'ADIL de votre département.",
      { align: "left", lineGap: 2 }
    );
    doc.moveDown(0.6);
    doc.moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.margins.left + W, doc.y)
      .strokeColor("#e2e8f0").lineWidth(1).stroke();

    clause(
      "1. Dossier de diagnostic technique",
      "Le bailleur doit annexer au contrat, selon la situation du logement : le diagnostic de performance énergétique (DPE) ; le constat de risque d'exposition au plomb (CREP) pour les immeubles construits avant le 1er janvier 1949 ; un état mentionnant la présence ou l'absence de matériaux amiantés pour les permis de construire antérieurs au 1er juillet 1997 ; l'état de l'installation intérieure d'électricité et de gaz si elle a plus de 15 ans ; l'état des risques naturels, miniers et technologiques (ERP) si le logement est situé dans une zone concernée par un plan de prévention des risques ; un document informant sur les nuisances sonores aériennes le cas échéant."
    );

    if (isProfessional) {
      clause(
        "2. Modalités de délivrance du congé",
        "Par le locataire : à tout moment, par lettre recommandée avec accusé de réception, avec un préavis de six mois.\nPar le bailleur : uniquement à l'échéance du contrat (ou de chaque reconduction), avec le même préavis de six mois, sans obligation de justifier d'un motif. Contrairement au bail commercial, le bail professionnel ne confère au locataire ni droit au renouvellement automatique ni indemnité d'éviction en cas de non-renouvellement."
      );

      clause(
        "3. Dépôt de garantie",
        "Aucun plafond légal n'encadre le dépôt de garantie d'un bail professionnel : son montant et ses modalités de restitution sont librement fixés par le contrat. L'usage courant est de deux mois de loyer hors charges."
      );

      clause(
        "4. Colocation et clause de solidarité",
        "En cas de pluralité de locataires (par exemple des professionnels associés), une clause de solidarité peut être insérée au contrat : chacun devient alors responsable de la totalité du loyer et des charges vis-à-vis du bailleur."
      );

      clause(
        "5. Loyer et charges",
        "Le loyer d'un bail professionnel est libre : aucun encadrement des loyers ni loyer de référence ne s'applique, contrairement au bail d'habitation. Les modalités de révision (le cas échéant) et de répartition des charges sont fixées librement par le contrat."
      );

      clause(
        "6. Justificatifs pouvant être demandés au candidat locataire",
        "Aucune liste légale ne limite les pièces exigibles pour un bail professionnel, contrairement au bail d'habitation. Le bailleur peut notamment demander un extrait Kbis ou d'immatriculation, une attestation d'inscription à l'ordre professionnel le cas échéant, un justificatif d'assurance responsabilité civile professionnelle, ou des justificatifs financiers usuels."
      );

      clause(
        "7. Procédures de recours en cas de litige",
        "En cas de litige portant sur le loyer, les charges, le dépôt de garantie ou l'état des lieux, les parties peuvent recourir à un conciliateur de justice ou à une médiation avant toute action en justice. À défaut d'accord amiable, le tribunal judiciaire est compétent."
      );
    } else {
      // Bail étudiant et bail mobilité ne sont ni reconductibles ni résiliables
      // par le bailleur à l'échéance (ils s'arrêtent simplement) — le texte
      // "congé bailleur pour reprise/vente/motif légitime" du bail vide/meublé
      // classique ne s'applique pas à eux. Le bail mobilité interdit en plus
      // tout dépôt de garantie. Sans cette distinction, l'annexe contredisait
      // le corps du contrat (section 3), qui décrit déjà ces régimes correctement
      // pour ces deux types.
      if (payload.contract_kind === "furnished_student") {
        clause(
          "2. Modalités de délivrance du congé",
          "Le bail étudiant n'est pas reconductible : il prend fin de plein droit à son terme (9 mois), sans qu'aucun congé ne soit nécessaire de la part du bailleur. Le locataire, lui, peut donner congé à tout moment avant ce terme, par lettre recommandée avec accusé de réception, acte d'huissier ou remise en main propre, avec un préavis d'un mois (article 25-7 de la loi du 6 juillet 1989)."
        );
      } else if (payload.contract_kind === "mobility") {
        clause(
          "2. Modalités de délivrance du congé",
          "Le bail mobilité n'est ni renouvelable ni reconductible : il prend fin de plein droit à son terme, sans qu'aucun congé ne soit nécessaire de la part du bailleur. Le locataire, lui, peut donner congé à tout moment avant ce terme, par lettre recommandée avec accusé de réception, acte d'huissier ou remise en main propre, avec un préavis d'un mois (article 25-12 de la loi du 6 juillet 1989)."
        );
      } else {
        clause(
          "2. Modalités de délivrance du congé",
          "Par le locataire : à tout moment, par lettre recommandée avec accusé de réception, acte d'huissier ou remise en main propre, avec un préavis de trois mois (réduit à un mois en zone tendue, ou dans certains cas particuliers : mutation, perte d'emploi, premier emploi, raisons de santé, bénéficiaire du RSA ou de l'AAH, logement social).\nPar le bailleur : uniquement à l'échéance du contrat, pour l'un des trois motifs prévus par la loi : reprise du logement pour l'habiter lui-même ou un proche, vente du logement (le locataire bénéficie alors d'un droit de préemption), ou motif légitime et sérieux. Préavis de six mois pour une location vide, trois mois pour une location meublée."
        );
      }

      clause(
        "3. Dépôt de garantie",
        payload.contract_kind === "mobility"
          ? "Aucun dépôt de garantie ne peut être exigé du locataire dans le cadre d'un bail mobilité (article 25-12 de la loi du 6 juillet 1989)."
          : "Le dépôt de garantie ne peut excéder un mois de loyer hors charges pour une location vide, deux mois pour une location meublée (y compris le bail étudiant). Il doit être restitué dans un délai maximal d'un mois si l'état des lieux de sortie est conforme à celui d'entrée, ou de deux mois dans le cas contraire, déduction faite le cas échéant des sommes justifiées restant dues au bailleur."
      );

      clause(
        "4. Colocation et clause de solidarité",
        "En cas de pluralité de locataires, une clause de solidarité peut être insérée au contrat : chaque colocataire devient alors responsable de la totalité du loyer et des charges vis-à-vis du bailleur. La solidarité d'un colocataire sortant (et celle de son garant) prend fin à la date d'effet de son congé si un nouveau colocataire le remplace au bail ; à défaut, elle s'éteint au plus tard six mois après cette date."
      );

      clause(
        "5. Encadrement des loyers",
        "Dans les zones où un dispositif d'encadrement est en vigueur, le loyer ne peut dépasser le loyer de référence majoré fixé par arrêté préfectoral, sauf complément de loyer justifié par des caractéristiques exceptionnelles du logement, précisées et motivées dans le contrat."
      );

      clause(
        "6. Pièces justificatives pouvant être demandées au candidat locataire",
        "La liste des pièces exigibles lors de la constitution du dossier de candidature est fixée par le décret n°2015-1437 du 5 novembre 2015. Le bailleur ne peut notamment pas exiger : un extrait de casier judiciaire, une photographie d'identité, la carte Vitale, un contrat de mariage ou de PACS, un dossier médical, un relevé de compte bancaire ou une attestation de bonne tenue de compte."
      );

      clause(
        "7. Procédures de conciliation et de recours en cas de litige",
        "En cas de litige portant sur le loyer, les charges, le dépôt de garantie, l'état des lieux ou la décence du logement, les parties peuvent saisir gratuitement la commission départementale de conciliation (CDC) territorialement compétente avant toute action en justice. L'Agence départementale d'information sur le logement (ADIL) peut également apporter un conseil gratuit et neutre. À défaut d'accord amiable, le tribunal judiciaire peut être saisi."
      );
    }

    doc.end();
  });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    if (!supabaseAdmin) return res.status(500).json({ error: "Supabase admin non configuré." });
    const auth = await requireApiUser(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
    const { userId, documentId } = req.body || {};
    const userCheck = requireMatchingUser(auth, String(userId || ""));
    if (!userCheck.ok) return res.status(userCheck.status).json({ error: userCheck.error });
    const { data: document } = await supabaseAdmin.from("lease_contract_documents").select("*").eq("id", documentId).eq("user_id", userId).maybeSingle();
    if (!document) return res.status(404).json({ error: "Contrat introuvable." });
    if (document.status === "archived") {
      return res.status(409).json({ error: "Ce bail est archivé et ne peut plus être régénéré." });
    }
    const missing = missingRequiredFields(document);
    if (missing.length) return res.status(400).json({ error: `Contrat incomplet : ${missing.join(", ")}.` });

    // Un bail déjà signé peut être modifié (typo, loyer, ajout d'un colocataire
    // oublié...), mais ça produit un nouveau document qui doit être signé à
    // nouveau par toutes les parties — jamais un écrasement silencieux de ce
    // qui a été réellement signé. On archive donc l'ancienne version signée
    // (copie horodatée, jamais supprimée) avant de régénérer.
    const wasSigned = !!document.signed_pdf_url;
    let previousSignedVersions = Array.isArray(document.previous_signed_versions) ? document.previous_signed_versions : [];
    if (wasSigned) {
      const [signedBucket, ...signedPathParts] = document.signed_pdf_url.split(":");
      const signedPath = signedPathParts.join(":");
      const archivedAt = new Date().toISOString();
      const oldPath = signedPath.replace(/\.signed\.pdf$/, `.old-${archivedAt.slice(0, 19).replace(/[:T]/g, "-")}.signed.pdf`);
      const { error: copyError } = await supabaseAdmin.storage.from(signedBucket).copy(signedPath, oldPath);
      if (copyError) throw copyError;
      previousSignedVersions = [...previousSignedVersions, { url: `${signedBucket}:${oldPath}`, archived_at: archivedAt }];
    }

    const pdf = await makePdf(document);
    const path = contractPdfPath(String(userId), document.lease_id, document.id);
    const { error: uploadError } = await supabaseAdmin.storage.from(LEASE_CONTRACT_BUCKET).upload(path, pdf, { contentType: "application/pdf", upsert: true });
    if (uploadError) throw uploadError;
    invalidateStorageCache(String(userId));
    const pdfUrl = `${LEASE_CONTRACT_BUCKET}:${path}`;
    const { data, error } = await supabaseAdmin
      .from("lease_contract_documents")
      .update({
        pdf_url: pdfUrl,
        status: "ready",
        generated_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...(wasSigned ? { signed_pdf_url: null, signed_at: null, previous_signed_versions: previousSignedVersions } : {}),
      })
      .eq("id", document.id)
      .select("*")
      .single();
    if (error) throw error;
    return res.status(200).json({ ok: true, document: data });
  } catch (error: any) {
    console.error("[api/lease-contracts/generate] error:", error);
    return res.status(500).json({ error: error?.message || "Génération impossible." });
  }
}

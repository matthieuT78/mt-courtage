// Génère le modèle vierge d'état des lieux téléchargeable sur
// /etats-des-lieux-documents (public/documents/modele-etat-des-lieux-lokt.pdf).
// Document statique, à remplir à la main — pas de données personnelles, pas
// de génération à la volée. À relancer manuellement si le contenu doit
// changer (`node scripts/generate-edl-template-pdf.mjs`).
import fs from "fs";
import path from "path";
import PDFDocument from "pdfkit";

const OUT_DIR = path.join(process.cwd(), "public", "documents");
const OUT_FILE = path.join(OUT_DIR, "modele-etat-des-lieux-lokt.pdf");

fs.mkdirSync(OUT_DIR, { recursive: true });

const doc = new PDFDocument({ size: "A4", margin: 54, info: { Title: "Modèle état des lieux — lokt.fr" } });
const stream = fs.createWriteStream(OUT_FILE);
doc.pipe(stream);

const W = doc.page.width - 108;
const left = doc.page.margins.left;

const heading = (value) => {
  doc.moveDown(1.1);
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#0f172a").text(value.toUpperCase(), { characterSpacing: 0.3 });
  doc.moveDown(0.15);
  doc.moveTo(left, doc.y).lineTo(left + W, doc.y).strokeColor("#94a3b8").lineWidth(0.5).stroke();
  doc.moveDown(0.5);
  doc.font("Helvetica").fontSize(9.5).fillColor("#1e293b");
};

// Une ligne "libellé + trait à remplir à la main" — le gabarit de base de
// tout le document (pas un formulaire PDF interactif, un modèle imprimable).
const blankLine = (label, widthRatio = 1) => {
  const y = doc.y;
  doc.font("Helvetica").fontSize(9).fillColor("#475569").text(label, left, y);
  const labelWidth = doc.widthOfString(label) + 8;
  doc.moveTo(left + labelWidth, y + 10).lineTo(left + W * widthRatio, y + 10).strokeColor("#cbd5e1").lineWidth(0.75).stroke();
  doc.y = y + 18;
};

const twoCol = (labelA, labelB) => {
  const y = doc.y;
  const colWidth = (W - 16) / 2;
  doc.font("Helvetica").fontSize(9).fillColor("#475569").text(labelA, left, y);
  doc.moveTo(left + doc.widthOfString(labelA) + 8, y + 10).lineTo(left + colWidth, y + 10).strokeColor("#cbd5e1").lineWidth(0.75).stroke();
  doc.font("Helvetica").fontSize(9).fillColor("#475569").text(labelB, left + colWidth + 16, y);
  doc.moveTo(left + colWidth + 16 + doc.widthOfString(labelB) + 8, y + 10).lineTo(left + W, y + 10).strokeColor("#cbd5e1").lineWidth(0.75).stroke();
  doc.y = y + 18;
};

const checkbox = (label, x, y) => {
  doc.rect(x, y - 7, 8, 8).strokeColor("#94a3b8").lineWidth(0.75).stroke();
  doc.font("Helvetica").fontSize(9).fillColor("#1e293b").text(label, x + 13, y - 8);
};

// ---------- PAGE 1 ----------
doc.font("Helvetica-Bold").fontSize(9).fillColor("#635bff").text("LOKT.FR", left, 50);
doc.font("Helvetica-Bold").fontSize(18).fillColor("#0f172a").text("Modèle d'état des lieux", left, 72);
doc.font("Helvetica").fontSize(9).fillColor("#64748b").text(
  "Modèle vierge à remplir à la main, conforme au contenu minimal prévu par le décret n° 2016-382 du 30 mars 2016.",
  left,
  96,
  { width: W }
);
doc.y = 130;

heading("Type et contexte");
{
  const y = doc.y;
  checkbox("État des lieux d'entrée", left, y + 8);
  checkbox("État des lieux de sortie", left + 180, y + 8);
  checkbox("Contradictoire (bailleur + locataire)", left + 340, y + 8);
  doc.y = y + 22;
}
twoCol("Date : ", "Lieu : ");
twoCol("Bail : ☐ Vide   ☐ Meublé   ☐ Mobilité", "Durée du bail : ");

heading("Parties");
blankLine("Bailleur (nom, adresse) : ");
blankLine("");
blankLine("Locataire(s) (nom) : ");
blankLine("Représenté par (si mandataire ou huissier) : ");

heading("Logement");
blankLine("Adresse complète : ");
twoCol("Type (appartement / maison) : ", "Étage : ");
twoCol("Nombre de pièces principales : ", "Surface (m²) : ");

heading("Relevés des compteurs");
twoCol("Eau (index) : ", "Électricité (index) : ");
blankLine("Gaz (index, si applicable) : ", 0.5);

heading("Clés, badges et équipements remis");
twoCol("Nombre de clés : ", "Badges / télécommandes : ");
blankLine("Boîte aux lettres / autres équipements remis : ");

doc.font("Helvetica").fontSize(7.5).fillColor("#94a3b8").text(
  "lokt.fr — modèle gratuit, à adapter librement. Ne remplace pas un conseil juridique personnalisé.",
  left,
  doc.page.height - 50,
  { width: W, align: "center" }
);

// ---------- PAGE 2 : pièce par pièce ----------
doc.addPage();
heading("Détail pièce par pièce");
doc.font("Helvetica").fontSize(8.5).fillColor("#64748b").text(
  "Pour chaque pièce : décrire précisément sols, murs/plafonds, portes/fenêtres, équipements et noter toute réserve. « Bon état » seul ne suffit pas — préciser l'élément, l'état constaté et sa localisation.",
  left,
  doc.y,
  { width: W }
);
doc.moveDown(0.6);

const rooms = [
  "Entrée / dégagement",
  "Séjour",
  "Cuisine",
  "Chambre 1",
  "Chambre 2",
  "Salle de bains / d'eau",
  "WC",
  "Cave / extérieur / autre",
];

const colLabels = ["Sols", "Murs / plafonds", "Portes / fenêtres", "Équipements", "Observations / réserves"];
const rowHeight = 76;

for (const room of rooms) {
  if (doc.y + rowHeight > doc.page.height - doc.page.margins.bottom - 60) doc.addPage();
  const top = doc.y;
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#0f172a").text(room, left, top);
  doc.moveTo(left, top + 14).lineTo(left + W, top + 14).strokeColor("#1e293b").lineWidth(0.75).stroke();

  const colW = W / colLabels.length;
  colLabels.forEach((label, i) => {
    const x = left + i * colW;
    doc.font("Helvetica").fontSize(7.5).fillColor("#94a3b8").text(label, x + 2, top + 19, { width: colW - 6 });
    doc.rect(x, top + 30, colW - 6, rowHeight - 34).strokeColor("#e2e8f0").lineWidth(0.75).stroke();
  });
  doc.y = top + rowHeight + 10;
}

doc.addPage();
heading("Mobilier (location meublée uniquement)");
doc.font("Helvetica").fontSize(8.5).fillColor("#64748b").text(
  "Liste légale minimale (décret n° 2015-981 du 31 juillet 2015) : literie avec couette ou couverture, dispositif d'occultation des fenêtres en chambre, plaques de cuisson, four ou four à micro-ondes, réfrigérateur et congélateur (ou compartiment à température ≤ -6°C), vaisselle, ustensiles de cuisine, table et sièges, étagères de rangement, luminaires, matériel d'entretien ménager.",
  left,
  doc.y,
  { width: W }
);
doc.moveDown(0.8);
["Conforme à la liste légale", "Mobilier manquant ou non conforme (préciser ci-dessous)"].forEach((label) => {
  const y = doc.y;
  checkbox(label, left, y + 8);
  doc.y = y + 20;
});
blankLine("Précisions : ");
blankLine("");

heading("Observations générales et réserves");
for (let i = 0; i < 5; i++) blankLine("");

heading("Signatures");
twoCol("Bailleur (ou mandataire) — signature : ", "Locataire(s) — signature : ");
doc.moveDown(2.5);
twoCol("Fait à : ", "Le : ");

doc.font("Helvetica").fontSize(7.5).fillColor("#94a3b8").text(
  "lokt.fr — modèle gratuit, à adapter librement. Ne remplace pas un conseil juridique personnalisé.",
  left,
  doc.page.height - 50,
  { width: W, align: "center" }
);

doc.end();
stream.on("finish", () => {
  console.log("Généré :", OUT_FILE);
});

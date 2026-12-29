function escapeHtml(s: string) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function articleBlock(params: { emoji: string; bg: string; kicker: string; title: string; text: string; href: string; linkLabel: string }) {
  const { emoji, bg, kicker, title, text, href, linkLabel } = params;
  return `
    <tr>
      <td style="padding:0 0 22px 0;">
        <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
          <tr>
            <td width="44" valign="top" style="padding-right:14px;">
              <div style="width:36px;height:36px;border-radius:12px;background:${bg};text-align:center;line-height:36px;font-size:18px;">${emoji}</div>
            </td>
            <td valign="top">
              <p style="margin:0 0 3px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#64748b;">${escapeHtml(kicker)}</p>
              <p style="margin:0 0 5px;font-size:15px;font-weight:700;color:#0f172a;">${escapeHtml(title)}</p>
              <p style="margin:0 0 8px;font-size:13.5px;line-height:1.55;color:#475569;">${text}</p>
              <a href="${href}" style="font-size:13px;font-weight:700;color:#4f46e5;text-decoration:none;">${escapeHtml(linkLabel)} →</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>`;
}

export function buildDecember2026NewsletterEmail(params: { baseUrl: string; unsubscribeHref: string }) {
  const { baseUrl, unsubscribeHref } = params;

  const articles = [
    articleBlock({
      emoji: "🔒",
      bg: "#eef2ff",
      kicker: "Sécurité",
      title: "On a renforcé la protection de votre compte et de vos données",
      text: "Protection anti-robots sur les connexions et inscriptions, et un audit complet de la base de données (accès cloisonnés, failles fermées) — la sécurité de vos données locataires, baux et paiements reste une priorité, pas un sujet qu'on traite une fois.",
      href: `${baseUrl}/securite`,
      linkLabel: "Voir notre page sécurité",
    }),
    articleBlock({
      emoji: "🏢",
      bg: "#f0f9ff",
      kicker: "Nouveau",
      title: "Bail commercial, local commercial, terrain : votre parc s'élargit",
      text: "Un local loué à un artisan, un commerçant, ou un terrain nu : vous pouvez désormais les déclarer directement dans votre cockpit, avec le bon régime juridique appliqué automatiquement. Une option de plus pour couvrir tout votre patrimoine, pas seulement les logements d'habitation.",
      href: `${baseUrl}/outil-gestion-locative`,
      linkLabel: "Découvrir le cockpit bailleur",
    }),
    articleBlock({
      emoji: "📅",
      bg: "#fff7ed",
      kicker: "Sur le blog en ce moment",
      title: "LMNP, taux de crédit, nouveau dispositif fiscal : ce qui change en 2027",
      text: "Plafonnement de l'amortissement LMNP (loi de finances adoptée le 18 décembre), taux de crédit qui pourraient remonter vers 4 %, nouveau dispositif Jeanbrun pour le neuf : trois dossiers à connaître avant janvier.",
      href: `${baseUrl}/blog/lmnp-2027-plafonnement-amortissement`,
      linkLabel: "Lire le dossier LMNP 2027",
    }),
  ].join("");

  return {
    subject: "Avant la fin de l'année — un mot de lokt.fr 🎄",
    html: `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width" />
  <title>lokt.fr — actualités</title>
</head>
<body style="margin:0;padding:0;background:#f4f1ea;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1ea;padding:28px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:92vw;background:#fffdf9;border:1px solid #ece6d8;border-radius:22px;overflow:hidden;">
          <tr>
            <td style="padding:0;height:6px;background:linear-gradient(90deg,#c08a4e,#8aa788 50%,#4f46e5);line-height:0;font-size:0;">&nbsp;</td>
          </tr>

          <tr>
            <td style="padding:30px 28px 6px;text-align:center;">
              <img src="https://lokt.fr/lokt-logo-small.jpg" alt="lokt.fr" height="60" style="display:inline-block;height:60px;width:auto;" />
            </td>
          </tr>

          <tr>
            <td style="padding:10px 28px 0;text-align:center;font-family:Georgia,'Times New Roman',serif;">
              <p style="margin:0;font-size:22px;line-height:1.4;color:#1f2a24;">Avant de refermer l'année 🎄</p>
            </td>
          </tr>

          <tr>
            <td style="padding:18px 28px 6px;font-family:Arial,sans-serif;color:#3f3a33;font-size:14.5px;line-height:1.65;">
              <p style="margin:0 0 14px;">Bonjour,</p>
              <p style="margin:0 0 14px;">2026 se termine, et avant d'attaquer janvier, je voulais prendre un moment pour partager avec vous ce qui a changé chez lokt.fr ces dernières semaines — et ce qui s'annonce pour 2027. Rien de très solennel, juste les quelques nouvelles qui comptent vraiment pour vous.</p>
            </td>
          </tr>

          <tr>
            <td style="padding:10px 28px 6px;">
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                ${articles}
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:8px 28px 4px;font-family:Arial,sans-serif;color:#3f3a33;font-size:14.5px;line-height:1.65;">
              <p style="margin:0 0 4px;">Merci d'être là, que vous gériez un seul logement ou tout un petit parc — c'est vous qui donnez son sens à ce qu'on construit.</p>
              <p style="margin:0;">Je vous souhaite à toutes et tous de très belles fêtes de fin d'année, et une excellente année 2027. 🎁</p>
            </td>
          </tr>

          <tr>
            <td style="padding:14px 28px 26px;">
              <img src="https://lokt.fr/signature-lokt.png" alt="lokt.fr" height="46" style="display:block;height:46px;width:auto;" />
              <p style="margin:6px 0 0;font-family:Arial,sans-serif;font-size:12px;color:#8a8372;">Matthieu, fondateur de lokt.fr</p>
            </td>
          </tr>

          <tr>
            <td style="padding:20px 28px;border-top:1px solid #ece6d8;background:#faf7f0;font-family:Arial,sans-serif;">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size:12px;"><a href="https://lokt.fr/aide" style="color:#6b6354;text-decoration:underline;">Aide &amp; contact</a></td>
                  <td style="font-size:12px;color:#cbbfa0;padding:0 8px;">·</td>
                  <td style="font-size:12px;"><a href="https://lokt.fr/tarifs" style="color:#6b6354;text-decoration:underline;">Tarifs</a></td>
                </tr>
              </table>
              <p style="margin:14px 0 0;font-size:11px;line-height:1.5;color:#b5ac98;">
                Vous recevez cet email car vous avez accepté de recevoir les actualités lokt.fr. ©&nbsp;lokt ·
                <a href="${unsubscribeHref}" style="color:#9c927c;text-decoration:underline;">Se désinscrire</a>
              </p>
            </td>
          </tr>
        </table>
        <div style="height:18px"></div>
      </td>
    </tr>
  </table>
</body>
</html>`,
  };
}

export function buildFirstNewsletterEmail(params: { baseUrl: string; unsubscribeHref: string }) {
  const { baseUrl, unsubscribeHref } = params;

  const articles = [
    articleBlock({
      emoji: "❄️",
      bg: "#eef2ff",
      kicker: "À anticiper avant le 1ᵉʳ novembre",
      title: "La trêve hivernale arrive — et elle ne suspend que l'exécution, pas la procédure",
      text: "Un commandement de payer délivré en octobre peut aboutir à un jugement avant la fin de la trêve. Attendre le printemps pour commencer repousse l'issue d'une année entière.",
      href: `${baseUrl}/blog/loyer-impaye-huit-erreurs-bailleur`,
      linkLabel: "Les 8 erreurs qui rallongent la procédure",
    }),
    articleBlock({
      emoji: "⚖️",
      bg: "#fff7ed",
      kicker: "Guide",
      title: "Audience pour loyers impayés : ce que vérifie le juge",
      text: "Un dossier d'impayé se gagne rarement à l'audience elle-même — il se gagne dans les semaines qui précèdent, quand chaque pièce et chaque délai sont vérifiés.",
      href: `${baseUrl}/blog/audience-loyers-impayes-ce-que-verifie-le-juge`,
      linkLabel: "Ce que le juge vérifie, ce qu'il peut décider",
    }),
    articleBlock({
      emoji: "🧾",
      bg: "#ecfdf5",
      kicker: "Nouveau sur le blog",
      title: "Formulaire 2042 LMNP : lequel remplir, micro-BIC ou réel",
      text: "La 2042 seule ne suffit jamais en LMNP. Le bon formulaire, la bonne case selon le régime fiscal, et un exemple chiffré sur un studio meublé.",
      href: `${baseUrl}/blog/formulaire-2042-lmnp`,
      linkLabel: "Lire le guide",
    }),
    articleBlock({
      emoji: "🏷️",
      bg: "#f0f9ff",
      kicker: "Rappel",
      title: "Vérifier son DPE avant 2028",
      text: "Les logements classés F et G seront progressivement interdits à la location. Un point sur les échéances et ce qu'il faut vérifier dès maintenant.",
      href: `${baseUrl}/blog/verifier-son-dpe-avant-2028`,
      linkLabel: "Le réflexe à prendre",
    }),
  ].join("");

  return {
    subject: "La trêve hivernale commence le 1ᵉʳ novembre — ce qu'il faut anticiper maintenant",
    html: `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width" />
  <title>lokt.fr — actualités</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:92vw;background:#ffffff;border:1px solid #e2e8f0;border-radius:20px;overflow:hidden;">
          <tr>
            <td style="padding:20px 24px;border-bottom:1px solid #f1f5f9;">
              <img src="https://lokt.fr/lokt-logo-small.jpg" alt="lokt.fr" height="38" style="display:block;height:38px;width:auto;" />
            </td>
          </tr>

          <tr>
            <td style="background:#4f46e5;background:linear-gradient(135deg,#4338ca,#4d9cff 60%,#06b6d4);padding:28px 24px;">
              <p style="margin:0;font-family:Arial,sans-serif;font-size:11px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:rgba(255,255,255,0.75);">lokt.fr — ce mois-ci</p>
              <h1 style="margin:6px 0 0;font-family:Arial,sans-serif;font-size:20px;line-height:1.35;color:#ffffff;">Trêve hivernale, déclaration LMNP et DPE : ce qu'il faut avoir en tête</h1>
            </td>
          </tr>

          <tr>
            <td style="padding:26px 24px 6px;font-family:Arial,sans-serif;color:#0f172a;">
              <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                ${articles}
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:22px 24px;border-top:1px solid #f1f5f9;background:#f8fafc;font-family:Arial,sans-serif;">
              <p style="margin:0 0 10px;font-size:12.5px;font-weight:700;color:#334155;">lokt — la gestion locative simplifiée</p>
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="font-size:12px;"><a href="https://lokt.fr/aide" style="color:#4f46e5;text-decoration:none;">Aide &amp; contact</a></td>
                  <td style="font-size:12px;color:#cbd5e1;padding:0 8px;">·</td>
                  <td style="font-size:12px;"><a href="https://lokt.fr/tarifs" style="color:#4f46e5;text-decoration:none;">Tarifs</a></td>
                </tr>
              </table>
              <p style="margin:16px 0 0;font-size:11px;line-height:1.5;color:#cbd5e1;">
                Vous recevez cet email car vous avez accepté de recevoir les actualités lokt.fr. ©&nbsp;lokt ·
                <a href="${unsubscribeHref}" style="color:#94a3b8;text-decoration:underline;">Se désinscrire</a>
              </p>
            </td>
          </tr>
        </table>
        <div style="height:18px"></div>
      </td>
    </tr>
  </table>
</body>
</html>`,
  };
}

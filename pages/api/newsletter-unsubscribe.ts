import type { NextApiRequest, NextApiResponse } from "next";
import { supabaseAdmin } from "../../lib/supabaseAdmin";
import { verifyUnsubscribeToken } from "../../lib/signedUnsubscribe";
import { unsubscribeHtmlPage } from "../../lib/unsubscribePage";

// Désinscription de la newsletter : on retombe simplement à marketing_opt_in
// = false, le même champ que la case de mon-compte/securite — pas de table
// séparée, c'est déjà la source de vérité affichée dans les réglages.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const userId = String(req.query.u || "");
  const sig = String(req.query.sig || "");

  if (!verifyUnsubscribeToken(userId, sig)) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(400).send(unsubscribeHtmlPage("Lien invalide ou expiré."));
  }
  if (!supabaseAdmin) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(500).send(unsubscribeHtmlPage("Une erreur est survenue, réessayez plus tard."));
  }

  const { error } = await supabaseAdmin.from("profiles").update({ marketing_opt_in: false }).eq("id", userId);
  if (error) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(500).send(unsubscribeHtmlPage("Une erreur est survenue, réessayez plus tard."));
  }

  // Redirige vers la section réelle des préférences email (plutôt qu'une page
  // de confirmation isolée) : même champ marketing_opt_in que la case à
  // cocher, donc l'utilisateur voit directement son compte à jour. Si pas
  // connecté dans ce navigateur, mon-compte/securite.tsx redirige déjà vers
  // la connexion avec ?redirect= pour revenir ici juste après.
  return res.redirect(302, "/mon-compte/securite?unsubscribed=1#emails");
}

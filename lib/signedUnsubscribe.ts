import crypto from "crypto";

// Signature générique (HMAC sur l'userId) réutilisée par tous les liens de
// désinscription d'email (relances d'activation, newsletter...) — seule
// l'action déclenchée côté endpoint diffère.
function secret() {
  return process.env.INTERNAL_API_SECRET || "";
}

export function signUnsubscribeToken(userId: string) {
  return crypto.createHmac("sha256", secret()).update(userId).digest("hex");
}

export function verifyUnsubscribeToken(userId: string, token: string) {
  if (!secret() || !userId || !token) return false;
  const expected = signUnsubscribeToken(userId);
  if (expected.length !== token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token));
}

export function buildUnsubscribeUrl(baseUrl: string, path: string, userId: string) {
  const sig = signUnsubscribeToken(userId);
  return `${baseUrl}${path}?u=${encodeURIComponent(userId)}&sig=${sig}`;
}

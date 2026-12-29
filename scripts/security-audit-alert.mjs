// scripts/security-audit-alert.mjs
// Tourne via GitHub Actions (.github/workflows/security-audit.yml), pas sur
// Vercel : npm audit a besoin d'un vrai `npm ci` + accès au registre, ce que
// l'environnement serverless ne fournit pas. Même logique d'exposition
// (prod vs dev, "remonte vers quelle dépendance directe") que le dashboard
// local pages/api/admin/security/scan.ts — dupliquée ici volontairement car
// ce script tourne hors de l'app Next (pas d'import de pages/api).
import fs from "node:fs";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { createClient } from "@supabase/supabase-js";

const execAsync = promisify(exec);

function parseEnvFile(path) {
  if (!fs.existsSync(path)) return {};
  return Object.fromEntries(
    fs
      .readFileSync(path, "utf8")
      .split(/\r?\n/)
      .filter((line) => line && !line.trim().startsWith("#") && line.includes("="))
      .map((line) => {
        const index = line.indexOf("=");
        const value = line.slice(index + 1).trim().replace(/^["']|["']$/g, "");
        return [line.slice(0, index).trim(), value];
      })
  );
}

const env = { ...parseEnvFile(".env.local"), ...process.env };
const TELEGRAM_BOT_TOKEN = env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_CHAT_ID = env.TELEGRAM_CHAT_ID || "";
const SUPABASE_URL = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "https://zjsflhzeujcujjqqantc.supabase.co";
const SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || "";
const FORCE_DIGEST = process.argv.includes("--digest") || new Date().getUTCDay() === 1; // digest hebdo le lundi

const STATE_KEY = "security_audit_known_urgent";
const SEVERITY_WEIGHT = { critical: 4, high: 3, moderate: 2, low: 1, info: 0 };

// Avis d'advisory qui ne concernent PAS ce déploiement précis — vérifié
// contre le code (pas de dossier app/, pas de middleware.ts, pas d'i18n,
// pas de remotePatterns configuré, pas de images.dangerouslyAllowSVG) ou une
// déclaration officielle Vercel, pas une supposition. Un avis qui ne matche
// aucune règle ici reste affiché par défaut (mieux vaut un faux positif
// visible qu'un vrai négatif silencieux).
const NOT_APPLICABLE = [
  {
    match: (v, a) => v.name === "next" && /windows-hosted/i.test(a.title),
    reason: "RCE Windows uniquement — Vercel tourne sur Linux (vercel.com/changelog/nextjs-august-2026-security-release)",
  },
  {
    match: (v, a) => v.name === "next" && /\bAVIF\b/i.test(a.title),
    reason: "Vercel a désactivé l'optimisation AVIF sur son infra managée (même source officielle)",
  },
  {
    // RCE SVG/librsvg (GHSA-2464-fhr4-w9xw, ex-CVE-2026-96889) : n'est
    // exploitable que si images.dangerouslyAllowSVG est activé dans
    // next.config.js — vérifié absent (donc false par défaut) au moment de
    // cette règle. Si ce flag est un jour ajouté au config, cette exclusion
    // devient fausse et doit être retirée.
    match: (v, a) => v.name === "next" && /\bSVG\b/i.test(a.title),
    reason: "RCE via fichiers SVG — requiert images.dangerouslyAllowSVG activé, absent de next.config.js",
  },
  {
    match: (v, a) => v.name === "next" && /Server Component|Server Action|Server Function|App Router|Cache Component|use cache/i.test(a.title),
    reason: "Fonctionnalités App Router — lokt n'a pas de dossier app/ (Pages Router exclusivement)",
  },
  {
    match: (v, a) => v.name === "next" && /Middleware/i.test(a.title),
    reason: "Aucun middleware.ts dans le repo et pas d'i18n configuré — rien à détourner",
  },
  {
    match: (v, a) => v.name === "next" && /remotePatterns/i.test(a.title),
    reason: "Aucun images.remotePatterns configuré dans next.config.js",
  },
];

async function sendTelegram(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.log("[security-audit] Telegram non configuré, message non envoyé:\n", text);
    return;
  }
  const resp = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text, parse_mode: "HTML" }),
  });
  if (!resp.ok) {
    console.error("[security-audit] Échec envoi Telegram:", resp.status, await resp.text());
  }
}

async function runAudit() {
  try {
    const { stdout } = await execAsync("npm audit --json", { maxBuffer: 20 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (e) {
    if (e.stdout) return JSON.parse(e.stdout);
    throw e;
  }
}

async function resolveRootDirects(name) {
  try {
    const { stdout } = await execAsync(`npm ls ${JSON.stringify(name)} --json`, { maxBuffer: 10 * 1024 * 1024 });
    return Object.keys(JSON.parse(stdout).dependencies || {});
  } catch (e) {
    try {
      return Object.keys(JSON.parse(e.stdout || "{}").dependencies || {});
    } catch {
      return [];
    }
  }
}

function escHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function main() {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const PROD_DEPS = new Set(Object.keys(pkg.dependencies || {}));
  const DEV_DEPS = new Set(Object.keys(pkg.devDependencies || {}));

  const audit = await runAudit();
  const rawVulns = Object.values(audit.vulnerabilities || {});

  const items = [];
  for (const v of rawVulns) {
    const allAdvisories = (v.via || []).filter((x) => typeof x === "object");
    const applicable = [];
    const excluded = [];
    for (const a of allAdvisories) {
      const rule = NOT_APPLICABLE.find((r) => r.match(v, a));
      if (rule) excluded.push({ title: a.title, reason: rule.reason });
      else applicable.push(a);
    }
    if (excluded.length) {
      console.log(`[security-audit] ${v.name} : ${excluded.length} avis écarté(s) (non applicable à ce déploiement) :`);
      for (const e of excluded) console.log(`  - ${e.title}\n    → ${e.reason}`);
    }
    // Tous les avis de ce paquet sont écartés : rien à surveiller ici.
    if (allAdvisories.length > 0 && applicable.length === 0) continue;

    const rootDirects = await resolveRootDirects(v.name);
    const prodRoots = rootDirects.filter((r) => PROD_DEPS.has(r));
    const placement = PROD_DEPS.has(v.name) ? "dependencies" : DEV_DEPS.has(v.name) ? "devDependencies" : null;
    const exposure = placement === "dependencies" || prodRoots.length > 0 ? "prod" : "dev";

    // Sévérité effective = max parmi les avis encore applicables (pas la
    // sévérité globale npm, qui reflète le pire cas y compris les avis
    // écartés ci-dessus). Si `via` ne contient que des chaînes (référence
    // croisée vers un autre paquet, pas un avis en soi), on garde la
    // sévérité globale telle quelle.
    const severity = applicable.length
      ? applicable.reduce((max, a) => (SEVERITY_WEIGHT[a.severity] > (SEVERITY_WEIGHT[max] || 0) ? a.severity : max), applicable[0].severity)
      : v.severity;
    const w = SEVERITY_WEIGHT[severity] || 0;
    const urgency = exposure === "dev" ? "faible" : w >= 4 ? "critique" : w === 3 ? "élevée" : "à surveiller";
    if (urgency !== "critique" && urgency !== "élevée") continue;

    const advisories = applicable
      .map((x) => ({ title: x.title, url: x.url, cvss: x.cvss || null, severity: x.severity }))
      .sort((a, b) => (SEVERITY_WEIGHT[b.severity] || 0) - (SEVERITY_WEIGHT[a.severity] || 0));
    const fix = v.fixAvailable === true ? "patch disponible" : v.fixAvailable && v.fixAvailable.isSemVerMajor ? `upgrade majeur → ${v.fixAvailable.name}@${v.fixAvailable.version}` : "aucun fix sans casse";

    // "Très très critique et exploitable" : pas que le label de sévérité
    // npm — on exige un score CVSS >=9 ET un vecteur confirmant une
    // exploitation réseau, sans privilège ni interaction utilisateur
    // (AV:N/PR:N/UI:N). C'est ce qui distingue un vrai "à patcher ce soir"
    // d'un "critique" théorique qui nécessite déjà un accès ou une action
    // de la victime.
    const extreme =
      severity === "critical" &&
      exposure === "prod" &&
      advisories.some((a) => {
        const vec = a.cvss?.vectorString || "";
        return (a.cvss?.score || 0) >= 9 && /AV:N/.test(vec) && /PR:N/.test(vec) && /UI:N/.test(vec);
      });

    items.push({
      key: `${v.name}|${severity}|${v.range}`,
      name: v.name,
      severity,
      urgency,
      extreme,
      rootDirects: rootDirects.join(", ") || v.name,
      fix,
      advisories,
    });
  }

  items.sort((a, b) => (SEVERITY_WEIGHT[b.severity] || 0) - (SEVERITY_WEIGHT[a.severity] || 0));

  let known = new Set();
  const supabase = SUPABASE_SERVICE_ROLE_KEY ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }) : null;
  if (supabase) {
    const { data } = await supabase.from("app_settings").select("value_json").eq("key", STATE_KEY).maybeSingle();
    known = new Set((data?.value_json && data.value_json.keys) || []);
  }

  const newItems = items.filter((i) => !known.has(i.key));
  const newExtreme = newItems.filter((i) => i.extreme);

  const fmt = (i) => `${i.extreme ? "☢️" : i.urgency === "critique" ? "🔴" : "🟠"} <b>${escHtml(i.name)}</b> (${i.severity}, prod)\nRemonte vers : ${escHtml(i.rootDirects)}\nFix : ${escHtml(i.fix)}${i.advisories[0] ? `\n${i.advisories[0].url}` : ""}`;

  // Alerte immédiate réservée aux CVE vraiment extrêmes (cf. `extreme`
  // ci-dessus) — demande explicite : pas de ping quotidien pour un
  // "critique" ordinaire, seulement pour une faille réseau sans
  // authentification ni interaction (RCE-like). Le reste attend le rappel
  // hebdo du lundi.
  if (newExtreme.length > 0) {
    const body = newExtreme.map(fmt).join("\n\n");
    await sendTelegram(
      `☢️ <b>lokt.fr — CVE critique ET exploitable</b>\n${newExtreme.length} nouvelle(s) faille(s) réseau sans authentification (score CVSS ≥9, AV:N/PR:N/UI:N)\n\n${body}`
    );
  } else {
    console.log("[security-audit] Aucune nouvelle CVE extrême (réseau, sans auth, score ≥9) — pas d'alerte immédiate.");
  }

  if (FORCE_DIGEST && items.length > 0) {
    const body = items.map(fmt).join("\n\n");
    await sendTelegram(`📋 <b>lokt.fr — rappel hebdo sécurité</b>\n${items.length} vulnérabilité(s) critique/élevée toujours ouverte(s) (exposées en prod)\n\n${body}`);
  }

  if (supabase) {
    await supabase.from("app_settings").upsert({ key: STATE_KEY, value_json: { keys: items.map((i) => i.key) } }, { onConflict: "key" });
  }

  console.log(`[security-audit] ${items.length} urgent(s) au total, ${newItems.length} nouveau(x), ${newExtreme.length} extrême(s).`);
}

main().catch((e) => {
  console.error("[security-audit] Erreur:", e);
  process.exit(1);
});

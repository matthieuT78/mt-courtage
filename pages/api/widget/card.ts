// pages/api/widget/card.ts
// Rendu HTML soigné (même donnée que summary.ts, voir lib/landlord/widgetSummary.ts)
// pensé pour être affiché par une appli "webview -> widget" iOS (Scriptable,
// Widgy...) plutôt que par Shortcuts — l'équivalent visuel de ce qu'un
// artefact Claude donnait, mais généré par lokt pour chaque bailleur plutôt
// que publié à la main sur un compte claude.ai. Page volontairement compacte
// (pensée pour un widget, pas un écran), sans dépendance externe (polices
// système, CSS inline) pour rester fiable dans un contexte de capture webview.
import type { NextApiRequest, NextApiResponse } from "next";
import { getWidgetSummary, widgetRateLimitOrThrow } from "../../../lib/landlord/widgetSummary";

function esc(v: unknown) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function euro(n: number) {
  return n.toLocaleString("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
}

function errorPage(message: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root{color-scheme:light dark;--bg:#ffffff;--fg:#0f172a;--muted:#64748b;--border:#e2e8f0;}
  @media (prefers-color-scheme:dark){:root{--bg:#0b1020;--fg:#f1f5f9;--muted:#94a3b8;--border:#1e293b;}}
  html,body{margin:0;padding:0;background:var(--bg);}
  body{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;color:var(--fg);display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px;box-sizing:border-box;}
  .card{text-align:center;max-width:280px;}
  .wordmark{font-weight:800;font-size:13px;letter-spacing:-0.02em;color:#635bff;margin-bottom:10px;}
  p{font-size:13px;line-height:1.5;color:var(--muted);margin:0;}
</style></head>
<body><div class="card"><div class="wordmark">lokt.fr</div><p>${esc(message)}</p></div></body></html>`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.method !== "GET") return res.status(405).send(errorPage("Méthode non autorisée."));

  const token = String(req.query.token || "").trim();
  if (!token) return res.status(401).send(errorPage("Lien invalide."));

  try {
    widgetRateLimitOrThrow(`card:${token}`);
  } catch {
    return res.status(429).send(errorPage("Trop d'appels, réessayez dans un instant."));
  }

  const result = await getWidgetSummary(token);
  if (result.kind !== "ok") return res.status(result.status).send(errorPage(result.error));

  const { summary, leases, generatedAt } = result.data;
  const allPaid = summary.pendingCount === 0;
  const hasLate = summary.lateCount > 0;

  const statusColor = allPaid ? "#10b981" : hasLate ? "#ef4444" : "#f59e0b";
  const statusBg = allPaid ? "rgba(16,185,129,0.12)" : hasLate ? "rgba(239,68,68,0.12)" : "rgba(245,158,11,0.12)";
  const statusLabel = allPaid ? "À jour" : hasLate ? "En retard" : "En attente";

  const rows = leases
    .slice(0, 5)
    .map((l) => {
      const dotColor = l.status === "paid" ? "#10b981" : l.status === "late" ? "#ef4444" : "#f59e0b";
      return `<div class="row">
        <span class="dot" style="background:${dotColor}"></span>
        <span class="row-label">${esc(l.property)}</span>
        <span class="row-amount">${esc(euro(l.amount))}</span>
      </div>`;
    })
    .join("");

  const updatedLabel = new Date(generatedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>lokt — loyers</title>
<style>
  :root{
    color-scheme: light dark;
    --bg:#ffffff; --fg:#0f172a; --muted:#64748b; --border:#eef1f6; --card:#f8fafc;
  }
  @media (prefers-color-scheme: dark){
    :root{ --bg:#0b1020; --fg:#f1f5f9; --muted:#94a3b8; --border:#1b2436; --card:#121a2e; }
  }
  * { box-sizing: border-box; }
  html,body{ margin:0; padding:0; }
  body{
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;
    background:var(--bg); color:var(--fg);
    -webkit-font-smoothing:antialiased;
  }
  .wrap{ padding:16px 18px; max-width:360px; margin:0 auto; }
  .top{ display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; }
  .wordmark{ font-weight:800; font-size:13px; letter-spacing:-0.02em; color:#635bff; }
  .time{ font-size:10.5px; color:var(--muted); font-variant-numeric: tabular-nums; }
  .status-pill{
    display:inline-flex; align-items:center; gap:6px;
    padding:3px 9px; border-radius:999px; font-size:11px; font-weight:700;
    color:${statusColor}; background:${statusBg}; margin-bottom:8px;
  }
  .status-pill::before{ content:""; width:6px; height:6px; border-radius:50%; background:${statusColor}; }
  .headline{ font-size:19px; font-weight:700; line-height:1.3; margin:0 0 14px; letter-spacing:-0.01em; }
  .amount{ font-variant-numeric: tabular-nums; }
  .list{ border-top:1px solid var(--border); padding-top:4px; }
  .row{ display:flex; align-items:center; gap:8px; padding:7px 0; border-bottom:1px solid var(--border); }
  .row:last-child{ border-bottom:none; }
  .dot{ width:7px; height:7px; border-radius:50%; flex-shrink:0; }
  .row-label{ flex:1; font-size:12.5px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--fg); }
  .row-amount{ font-size:12.5px; font-weight:700; font-variant-numeric: tabular-nums; color:var(--muted); }
  .more{ font-size:11px; color:var(--muted); padding-top:6px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <span class="wordmark">lokt.fr</span>
      <span class="time">MAJ ${esc(updatedLabel)}</span>
    </div>
    <div class="status-pill">${esc(statusLabel)}</div>
    <p class="headline">${
      summary.pendingCount === 0
        ? "Tous les loyers sont validés"
        : `${esc(summary.pendingCount)} loyer${summary.pendingCount > 1 ? "s" : ""} en attente — <span class="amount">${esc(euro(summary.totalPendingAmount))}</span>`
    }</p>
    <div class="list">
      ${rows}
      ${leases.length > 5 ? `<div class="more">+ ${leases.length - 5} autre${leases.length - 5 > 1 ? "s" : ""}</div>` : ""}
    </div>
  </div>
</body>
</html>`;

  return res.status(200).send(html);
}

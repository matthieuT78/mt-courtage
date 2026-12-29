export function unsubscribeHtmlPage(message: string) {
  return `<!doctype html>
<html lang="fr">
<head><meta charset="utf-8" /><title>lokt.fr</title></head>
<body style="font-family:Arial,sans-serif;background:#f1f5f9;margin:0;padding:48px 24px;">
  <div style="max-width:420px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:32px;text-align:center;">
    <p style="margin:0;font-size:15px;line-height:1.6;color:#0f172a;">${message}</p>
    <a href="https://lokt.fr" style="display:inline-block;margin-top:20px;color:#4f46e5;text-decoration:none;font-weight:700;font-size:14px;">Retour à lokt.fr</a>
  </div>
</body>
</html>`;
}

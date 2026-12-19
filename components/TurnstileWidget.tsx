// components/TurnstileWidget.tsx
//
// Wrapper Cloudflare Turnstile pour protéger les formulaires de connexion/
// inscription/mot de passe oublié contre le bourrage d'identifiants et le
// spam d'inscription. Inerte tant que NEXT_PUBLIC_TURNSTILE_SITE_KEY n'est
// pas défini : rend null, ne charge aucun script — les appelants doivent
// traiter un token manquant comme "captcha non configuré, continuer sans".
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import Script from "next/script";

export type TurnstileHandle = { reset: () => void };

type Props = {
  onToken: (token: string) => void;
  onExpire?: () => void;
};

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: Record<string, unknown>) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

export const TurnstileWidget = forwardRef<TurnstileHandle, Props>(function TurnstileWidget(
  { onToken, onExpire },
  ref
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [scriptLoaded, setScriptLoaded] = useState(false);

  useImperativeHandle(ref, () => ({
    reset: () => {
      if (window.turnstile && widgetIdRef.current) window.turnstile.reset(widgetIdRef.current);
    },
  }));

  useEffect(() => {
    if (!SITE_KEY || !scriptLoaded || !containerRef.current || !window.turnstile) return;
    widgetIdRef.current = window.turnstile.render(containerRef.current, {
      sitekey: SITE_KEY,
      callback: onToken,
      "expired-callback": () => onExpire?.(),
      "error-callback": () => onExpire?.(),
    });
    return () => {
      if (window.turnstile && widgetIdRef.current) window.turnstile.remove(widgetIdRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptLoaded]);

  if (!SITE_KEY) return null;

  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js"
        strategy="afterInteractive"
        onLoad={() => setScriptLoaded(true)}
      />
      <div ref={containerRef} />
    </>
  );
});

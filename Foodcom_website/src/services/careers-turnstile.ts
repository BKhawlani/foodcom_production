import { turnstileAction } from "./recruitment-contract.ts";
import type { Locale } from "../config/locales.ts";

interface Turnstile {
  render(container: HTMLElement, options: {
    sitekey: string; action: string; execution: "execute"; appearance: "interaction-only"; language: Locale;
    size?: "compact" | "normal";
    callback: (token: string) => void;
    "error-callback": () => void; "expired-callback": () => void; "timeout-callback": () => void;
  }): string;
  execute(widgetId: string): void;
  remove(widgetId: string): void;
}

let scriptLoad: Promise<Turnstile> | undefined;

function loadTurnstile() {
  if (!scriptLoad) {
    scriptLoad = new Promise<Turnstile>((resolve, reject) => {
      const script = document.createElement("script");
      const fail = () => {
        script.remove();
        reject(new Error("Turnstile unavailable"));
      };
      const timeout = window.setTimeout(fail, 12_000);
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onerror = () => { window.clearTimeout(timeout); fail(); };
      script.onload = () => {
        window.clearTimeout(timeout);
        const api = (window as Window & { turnstile?: Turnstile }).turnstile;
        if (api) resolve(api);
        else fail();
      };
      document.head.append(script);
    }).catch((error: unknown) => {
      scriptLoad = undefined;
      throw error;
    });
  }
  return scriptLoad;
}

export async function getTurnstileToken(
  container: HTMLElement, siteKey: string, language: Locale,
  { action = turnstileAction, size }: { action?: string; size?: "compact" | "normal" } = {},
) {
  const api = await loadTurnstile();
  let widget: string | undefined;
  let timeout: number | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => reject(new Error("Turnstile challenge failed"));
      timeout = window.setTimeout(fail, 120_000);
      widget = api.render(container, {
        sitekey: siteKey, action, execution: "execute", appearance: "interaction-only", language,
        ...(size && { size }),
        callback: resolve, "error-callback": fail, "expired-callback": fail, "timeout-callback": fail,
      });
      api.execute(widget);
    });
  } finally {
    window.clearTimeout(timeout);
    if (widget !== undefined) api.remove(widget);
  }
}

import type { Locale } from "../config/locales.ts";
import { getTurnstileToken } from "../services/careers-turnstile.ts";
import { enhanceInternationalPhone } from "./international-phone.ts";

type ErrorCopy = "invalid" | "rateLimit" | "verification" | "unavailable" | "conflict";
const length = (value: string) => Array.from(value).length;
const form = document.querySelector<HTMLFormElement>("[data-contact-form]");
const contactSubmitApi = import.meta.env.CMS_PREVIEW && import.meta.env.CMS_PREVIEW_ID
  ? `/api/admin/cms/previews/${encodeURIComponent(import.meta.env.CMS_PREVIEW_ID)}/submission-disabled/contact`
  : "/api/contact/submit";

if (form) initialize(form);

function initialize(form: HTMLFormElement) {
  const fields = form.querySelector<HTMLFieldSetElement>("fieldset")!;
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const challenge = form.querySelector<HTMLElement>("[data-contact-challenge]")!;
  const live = form.querySelector<HTMLElement>("[data-contact-live]")!;
  const error = form.querySelector<HTMLElement>("[data-contact-error]")!;
  const errorMessage = error.querySelector<HTMLElement>("[data-contact-error-copy]")!;
  const validation = form.querySelector<HTMLElement>("[data-contact-validation]")!;
  const success = form.querySelector<HTMLElement>("[data-contact-success]")!;
  const reference = success.querySelector<HTMLElement>("[data-contact-reference]")!;
  const phoneHint = form.querySelector<HTMLElement>("#contact-phone-hint");
  const phone = enhanceInternationalPhone(form.elements.namedItem("phone") as HTMLInputElement, 8);
  let busy = false;
  let attempt: { fingerprint: string; key: string } | undefined;

  function highlight(names: string[], enabled: boolean) {
    let first: HTMLElement | undefined;
    for (const name of names) {
      const field = form.elements.namedItem(name);
      const note = document.getElementById(`contact-${name}-error`);
      if (!(field instanceof HTMLElement) || !note) continue;
      const descriptions = (field.getAttribute("aria-describedby") ?? "").split(" ")
        .filter(id => id && id !== note.id);
      if (name === "phone" && phoneHint) {
        phoneHint.hidden = enabled;
        const hintIndex = descriptions.indexOf(phoneHint.id);
        if (enabled && hintIndex !== -1) descriptions.splice(hintIndex, 1);
        if (!enabled && hintIndex === -1) descriptions.push(phoneHint.id);
      }
      if (enabled) {
        field.setAttribute("aria-invalid", "true");
        descriptions.push(note.id);
        first ??= field;
      } else field.removeAttribute("aria-invalid");
      note.hidden = !enabled;
      if (descriptions.length) field.setAttribute("aria-describedby", descriptions.join(" "));
      else field.removeAttribute("aria-describedby");
    }
    return first;
  }

  function showError(copy: ErrorCopy) {
    errorMessage.textContent = error.dataset[copy] ?? "";
    error.hidden = false;
  }

  form.addEventListener("input", event => {
    const field = event.target;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement) {
      highlight([field.name], false);
    }
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy) return;
    error.hidden = true;
    success.hidden = true;
    validation.textContent = "";
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const email = form.elements.namedItem("email") as HTMLInputElement;
    const payload = {
      full_name: value("full_name"), company: value("company") || null, email: value("email"),
      phone: phone.normalized(), category: value("category"), message: value("message"),
      language: form.dataset.locale as Locale,
    };
    highlight(Object.keys(payload), false);
    const invalid = [
      ...(length(payload.full_name) < 2 || length(payload.full_name) > 150 ? ["full_name"] : []),
      ...(payload.company && length(payload.company) > 150 ? ["company"] : []),
      ...(!payload.email || email.validity.typeMismatch || !payload.email.split("@")[1]?.includes(".") ? ["email"] : []),
      ...(!payload.phone ? ["phone"] : []),
      ...(!payload.category ? ["category"] : []),
      ...(length(payload.message) < 10 || length(payload.message) > 4000 ? ["message"] : []),
    ];
    if (invalid.length) {
      validation.textContent = validation.dataset.invalid ?? "";
      highlight(invalid, true)?.focus();
      return;
    }
    busy = true;
    fields.disabled = true;
    button.disabled = true;
    live.textContent = live.dataset.sending ?? "";
    let focus: HTMLElement | undefined;
    try {
      const config = await fetch("/api/contact/config", {
        credentials: "omit", signal: AbortSignal.timeout(10000),
      });
      if (!config.ok) {
        showError(config.status === 429 ? "rateLimit" : "unavailable");
        return;
      }
      const { siteKey } = await config.json();
      if (typeof siteKey !== "string" || !siteKey) {
        showError("unavailable");
        return;
      }
      let token: string;
      try {
        token = await getTurnstileToken(challenge, siteKey, payload.language, {
          action: "contact_submit", size: challenge.clientWidth < 300 ? "compact" : "normal",
        });
      } catch {
        showError("verification");
        return;
      }
      const fingerprint = JSON.stringify(payload);
      if (attempt?.fingerprint !== fingerprint) attempt = { fingerprint, key: crypto.randomUUID() };
      const result = await fetch(contactSubmitApi, {
        method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, turnstile_token: token, idempotency_key: attempt.key }),
        signal: AbortSignal.timeout(20000),
      });
      const reply = await result.json().catch(() => null);
      if (result.ok && reply?.success === true && typeof reply.reference === "string" &&
          /^FC-\d{8}-[A-F0-9]{16}$/.test(reply.reference)) {
        form.reset();
        attempt = undefined;
        reference.textContent = reply.reference;
        success.hidden = false;
        focus = success;
      } else if (result.status === 429) showError("rateLimit");
      else if (result.status === 422) {
        if (Array.isArray(reply?.fields)) focus = highlight(reply.fields.filter((name: unknown) => typeof name === "string"), true);
        if (focus) validation.textContent = validation.dataset.invalid ?? "";
        else showError("invalid");
      } else if (reply?.code === "verification") showError("verification");
      else if (reply?.code === "idempotency_conflict") {
        attempt = undefined;
        showError("conflict");
      } else showError("unavailable");
    } catch {
      showError("unavailable");
    } finally {
      fields.disabled = false;
      button.disabled = false;
      live.textContent = "";
      busy = false;
      (focus ?? button).focus({ preventScroll: !focus });
    }
  });
  form.dataset.enhanced = "true";
}

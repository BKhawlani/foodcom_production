import type { Locale } from "../config/locales.ts";
import {
  callingCode, defaultPhoneRegion, exampleNationalPhone, phoneRegions, readPhone, westernDigits, type PhoneRegion,
} from "../services/international-phone.ts";

const flags = import.meta.glob<string>("/node_modules/country-flag-icons/3x2/*.svg", {
  eager: true, import: "default", query: "?url&no-inline",
});

function showFlag(element: HTMLElement, region: PhoneRegion) {
  const flag = element.querySelector<HTMLImageElement>("img")!;
  const url = flags[`/node_modules/country-flag-icons/3x2/${region}.svg`];
  if (url) flag.src = url;
  flag.hidden = !url;
  element.querySelector("[data-phone-globe]")?.toggleAttribute("hidden", Boolean(url));
}

export function enhanceInternationalPhone(input: HTMLInputElement, minDigits: number) {
  const field = input.closest<HTMLElement>("[data-phone-input]")!;
  const locale = field.dataset.locale as Locale;
  const trigger = field.querySelector<HTMLButtonElement>("[data-phone-trigger]")!;
  const popup = field.querySelector<HTMLElement>("[popover]")!;
  const search = popup.querySelector<HTMLInputElement>("input")!;
  const list = popup.querySelector<HTMLUListElement>("ul")!;
  const empty = popup.querySelector<HTMLElement>("[role=status]")!;
  const template = field.querySelector<HTMLTemplateElement>("template")!;
  const displayNames = new Intl.DisplayNames(locale, { type: "region" });
  const englishNames = new Intl.DisplayNames("en", { type: "region" });
  const name = (id: PhoneRegion) => id.startsWith("+") ? field.dataset.service! : displayNames.of(id)!;
  const normalize = (value: string) => westernDigits(value).trim().toLocaleLowerCase(locale)
    .normalize("NFD").replace(/[\p{M}ـ]/gu, "").replace(/ı/g, "i");
  type Choice = { id: PhoneRegion; label: string; code: string; searchKey: string };
  let options: Choice[] | undefined;
  let active = -1;
  let matches: Choice[] = [];
  let region: PhoneRegion = defaultPhoneRegion;
  let viewport: AbortController | undefined;

  function select(id: PhoneRegion) {
    region = id;
    const code = callingCode(id);
    showFlag(trigger, id);
    trigger.querySelector("[data-phone-code]")!.textContent = code;
    trigger.setAttribute("aria-label", `${field.dataset.label}: ${name(id)} ${code}`);
    input.placeholder = exampleNationalPhone(id, locale) || field.dataset.placeholder!;
  }

  function highlight(index: number) {
    list.children[active]?.removeAttribute("data-active");
    active = index;
    const row = list.children[index];
    if (!row) {
      search.removeAttribute("aria-activedescendant");
      return;
    }
    row.setAttribute("data-active", "");
    search.setAttribute("aria-activedescendant", row.id);
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function filter() {
    options ??= phoneRegions.map((id) => {
      const label = name(id);
      return {
        id, label, code: callingCode(id),
        searchKey: normalize(`${label} ${id.startsWith("+") ? "" : englishNames.of(id)}`),
      };
    }).sort((a, b) => a.label.localeCompare(b.label, locale));
    const query = normalize(search.value);
    const code = query.replace(/^00/, "+").replace(/^\+/, "").replace(/\s/g, "");
    matches = /^[+\d\s]+$/.test(query)
      ? options.filter((option) => option.code.slice(1).startsWith(code))
      : options.filter((option) => option.searchKey.includes(query));
    highlight(-1);
    list.replaceChildren(...matches.map(({ id, label, code }, index) => {
      const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
      row.id = `${list.id}-${id.replace("+", "service-")}`;
      row.dataset.index = String(index);
      row.setAttribute("aria-selected", String(id === region));
      row.querySelector("[data-phone-name]")!.textContent = label;
      row.querySelector("bdi")!.textContent = code;
      showFlag(row, id);
      return row;
    }));
    empty.hidden = matches.length > 0;
    list.scrollTop = 0;
  }

  function position() {
    const anchor = field.getBoundingClientRect();
    const view = window.visualViewport;
    const top = view?.offsetTop ?? 0;
    const left = view?.offsetLeft ?? 0;
    const right = left + (view?.width ?? document.documentElement.clientWidth);
    const bottom = top + (view?.height ?? window.innerHeight);
    if (anchor.bottom <= top || anchor.top >= bottom) {
      popup.hidePopover();
      return;
    }
    const margin = 8;
    const gap = 4;
    const width = Math.min(right - left - margin * 2, Math.max(anchor.width, 280));
    const start = getComputedStyle(field).direction === "rtl" ? anchor.right - width : anchor.left;
    const below = bottom - anchor.bottom - gap - margin;
    const above = anchor.top - top - gap - margin;
    const openAbove = below < 250 && above > below;
    popup.style.setProperty("--phone-popup-left", `${Math.min(right - width - margin, Math.max(left + margin, start))}px`);
    popup.style.setProperty("--phone-popup-width", `${width}px`);
    popup.style.setProperty("--phone-popup-height", `${Math.min(330, Math.max(openAbove ? above : below, 86))}px`);
    popup.style.top = openAbove ? "auto" : `${anchor.bottom + gap}px`;
    popup.style.bottom = openAbove ? `${window.innerHeight - anchor.top + gap}px` : "auto";
  }

  function choose(option?: Choice) {
    if (!option) return;
    select(option.id);
    popup.hidePopover();
    input.focus({ preventScroll: true });
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function applyInternational(value: string) {
    const parsed = readPhone(value, region, minDigits);
    if (!parsed?.international) return false;
    const { number } = parsed;
    const code = `+${number.countryCallingCode}` as const;
    const possible = number.getPossibleCountries();
    const id = number.country ?? (possible.some((country) => country === region) ? region : possible[0]) ?? code;
    if (!phoneRegions.includes(id)) return false;
    select(id);
    input.value = number.formatNational();
    return true;
  }

  input.addEventListener("paste", (event) => {
    const text = event.clipboardData?.getData("text") ?? "";
    if (!applyInternational(text)) return;
    event.preventDefault();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  function normalizeDigits() {
    const value = westernDigits(input.value);
    if (input.value === value) return;
    const { selectionStart, selectionEnd, selectionDirection } = input;
    input.value = value;
    input.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  }
  input.addEventListener("input", (event) => {
    if (!(event instanceof InputEvent) || !event.isComposing) normalizeDigits();
  });
  input.addEventListener("compositionend", normalizeDigits);
  input.addEventListener("blur", () => {
    if (applyInternational(input.value)) input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  input.form?.addEventListener("reset", () => {
    select(defaultPhoneRegion);
    if (popup.matches(":popover-open")) popup.hidePopover();
  });

  if (typeof popup.showPopover === "function") {
    trigger.disabled = false;
    trigger.addEventListener("click", (event) => {
      if (popup.matches(":popover-open")) return popup.hidePopover();
      search.value = "";
      search.dir = "auto";
      filter();
      popup.showPopover();
      position();
      const focus = event.detail === 0 || !matchMedia("(pointer: coarse)").matches ? search : popup;
      focus.focus({ preventScroll: true });
    });
    trigger.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" || popup.matches(":popover-open")) return;
      event.preventDefault();
      trigger.click();
    });
    popup.addEventListener("toggle", () => {
      const open = popup.matches(":popover-open");
      trigger.setAttribute("aria-expanded", String(open));
      viewport?.abort();
      if (!open) return;
      viewport = new AbortController();
      const settings = { passive: true, signal: viewport.signal };
      window.addEventListener("resize", position, settings);
      window.addEventListener("scroll", position, settings);
      window.visualViewport?.addEventListener("resize", position, settings);
      window.visualViewport?.addEventListener("scroll", position, settings);
    });
    popup.addEventListener("focusout", (event) => {
      if (event.relatedTarget instanceof Node && !popup.contains(event.relatedTarget)) popup.hidePopover();
    });
    search.addEventListener("input", (event) => {
      event.stopPropagation();
      search.dir = /^[+\d\s]+$/.test(westernDigits(search.value)) ? "ltr" : "auto";
      filter();
    });
    popup.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        popup.hidePopover();
        trigger.focus({ preventScroll: true });
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (event.target !== search) search.focus({ preventScroll: true });
        if (!matches.length) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        const last = matches.length - 1;
        highlight(active < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, active + step)));
      } else if (event.key === "Enter" && event.target === search) {
        event.preventDefault();
        choose(matches[active] ?? (matches.length === 1 ? matches[0] : undefined));
      }
    });
    list.addEventListener("mousedown", (event) => event.preventDefault());
    list.addEventListener("click", (event) => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-index]") : null;
      if (row) choose(matches[Number(row.dataset.index)]);
    });
  }

  return { normalized: () => readPhone(input.value, region, minDigits)?.number.number };
}

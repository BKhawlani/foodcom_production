import type { Locale } from "../config/locales.ts";
import type { RegionOption } from "../i18n/region-options.ts";

export function enhanceRegionField(
  field: HTMLElement,
  options: readonly RegionOption[],
  locale: Locale,
  text: { noRegions: string; invalidRegion: string },
) {
  const input = field.querySelector<HTMLInputElement>("[role=combobox]")!;
  const value = field.querySelector<HTMLInputElement>("[type=hidden]")!;
  const popup = field.querySelector<HTMLElement>(".careers-region__popup")!;
  const list = field.querySelector<HTMLElement>("[role=listbox]")!;
  const empty = field.querySelector<HTMLElement>("[data-region-empty]")!;
  const error = field.querySelector<HTMLElement>("[data-region-error]")!;
  const normalize = (query: string) => query.trim().toLocaleLowerCase(locale)
    .normalize("NFD").replace(/\p{M}/gu, "").replace(/[ـ]/g, "").replace(/ı/g, "i");
  const searchable = options.map((option) => ({ ...option, search: normalize(option.label) }));
  let matches: RegionOption[] = [];
  let active = -1;
  let previous = "";

  function setValue(code: string) {
    if (value.value === code) return;
    value.value = code;
    value.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function showError(invalid: boolean) {
    error.textContent = invalid ? text.invalidRegion : "";
    error.hidden = !invalid;
    if (invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }

  const isValid = () => !input.value.trim() || Boolean(value.value);

  function validate() {
    const valid = isValid();
    showError(!valid);
    return valid;
  }

  function highlight(index: number) {
    list.children[active]?.removeAttribute("data-active");
    active = index;
    const option = list.children[index];
    if (!option) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    option.setAttribute("data-active", "");
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function open(query: string) {
    if (popup.hidden) previous = value.value;
    highlight(-1);
    const needle = normalize(query);
    const exactCode = searchable.find((option) => option.code.toLowerCase() === needle);
    matches = searchable.filter((option) => option !== exactCode && option.search.includes(needle));
    if (exactCode) matches.unshift(exactCode);
    list.replaceChildren(...matches.map((option, index) => {
      const row = document.createElement("li");
      row.id = `${list.id}-${option.code}`;
      row.role = "option";
      row.dataset.index = String(index);
      row.setAttribute("aria-selected", String(option.code === value.value));
      row.textContent = option.label;
      return row;
    }));
    popup.hidden = false;
    list.scrollTop = 0;
    input.setAttribute("aria-expanded", "true");
    list.hidden = matches.length === 0;
    empty.hidden = matches.length !== 0;
    empty.textContent = matches.length === 0 ? text.noRegions : "";
  }

  function close() {
    highlight(-1);
    popup.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function choose(option?: RegionOption) {
    const previousText = input.value;
    const code = option?.code ?? "";
    const unchangedCode = value.value === code;
    input.value = option?.label ?? "";
    setValue(code);
    if (unchangedCode && previousText !== input.value) input.dispatchEvent(new Event("change", { bubbles: true }));
    showError(false);
    close();
  }

  input.addEventListener("input", () => {
    open(input.value);
    setValue("");
    if (input.hasAttribute("aria-invalid")) validate();
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
  });
  input.addEventListener("click", () => {
    if (popup.hidden) open(value.value ? "" : input.value);
  });
  input.addEventListener("blur", () => {
    close();
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (popup.hidden) open(value.value ? "" : input.value);
      const last = matches.length - 1;
      if (last < 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      highlight(active < 0 ? (step > 0 ? 0 : last) : Math.min(last, Math.max(0, active + step)));
    } else if (event.key === "Escape" && !popup.hidden) {
      event.preventDefault();
      choose(options.find((option) => option.code === previous));
    } else if (event.key === "Enter" && !popup.hidden) {
      event.preventDefault();
      const option = matches[active] ?? (matches.length === 1 ? matches[0] : undefined);
      if (option) choose(option);
    }
  });
  list.addEventListener("mousedown", (event) => event.preventDefault());
  list.addEventListener("click", (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-index]") : null;
    const option = row ? matches[Number(row.dataset.index)] : undefined;
    if (option) choose(option);
  });

  return { input, value, validate };
}

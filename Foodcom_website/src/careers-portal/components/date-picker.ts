import type { Locale } from "../../config/locales.ts";

interface DatePickerOptions {
  id: string;
  locale: Locale;
  label: string;
  placeholder: string;
  value: string;
  min?: string;
  max?: string;
}

interface CalendarDate { year: number; month: number; day: number }

let activePicker: { host: HTMLElement; close: (restoreFocus: boolean) => void } | null = null;
let outsideListenerInstalled = false;

const weekdayFormatters = new Map<string, Intl.DateTimeFormat>();
const monthFormatters = new Map<string, Intl.DateTimeFormat>();

function parseIso(value: string): CalendarDate | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? { year, month: month - 1, day }
    : null;
}

function isoDate(date: CalendarDate): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month + 1).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

function monthStart(year: number, month: number): Date {
  return new Date(year, month, 1);
}

function monthLabel(locale: Locale, year: number, month: number): string {
  let formatter = monthFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { month: "long" });
    monthFormatters.set(locale, formatter);
  }
  return formatter.format(monthStart(year, month));
}

function localizedDate(locale: Locale, value: string): string {
  const date = parseIso(value);
  if (!date) return "";
  return new Intl.DateTimeFormat(locale, { day: "2-digit", month: "2-digit", year: "numeric" })
    .format(new Date(date.year, date.month, date.day));
}

function dateWithinRange(value: string, min: string, max: string): boolean {
  return (!min || value >= min) && (!max || value <= max);
}

export function createDatePicker(options: DatePickerOptions) {
  const rtl = options.locale === "ar";
  const host = document.createElement("div");
  host.className = "portal-date-picker";
  host.dir = rtl ? "rtl" : "ltr";

  const input = document.createElement("input");
  input.type = "text";
  input.id = options.id;
  input.className = "portal-application-input portal-date-picker__input";
  input.dir = rtl ? "rtl" : "ltr";
  input.lang = options.locale;
  input.readOnly = true;
  input.autocomplete = "off";
  input.placeholder = options.placeholder;
  input.value = localizedDate(options.locale, options.value);
  input.setAttribute("aria-haspopup", "dialog");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-label", options.label);

  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.className = "portal-date-picker__trigger";
  openButton.setAttribute("aria-label", rtl ? "فتح التقويم" : "Open calendar");
  openButton.setAttribute("aria-haspopup", "dialog");
  openButton.setAttribute("aria-expanded", "false");
  openButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="16" rx="1.5"/><path d="M7.5 3v4M16.5 3v4M4 9.5h16M7.5 13h.01M12 13h.01M16.5 13h.01M7.5 17h.01M12 17h.01"/></svg>';

  const panel = document.createElement("div");
  panel.className = "portal-date-picker__panel";
  panel.dir = rtl ? "rtl" : "ltr";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", rtl ? "اختيار التاريخ" : "Choose date");
  panel.hidden = true;

  const controls = document.createElement("div");
  controls.className = "portal-date-picker__controls";
  const monthSelect = document.createElement("select");
  monthSelect.className = "portal-date-picker__select";
  monthSelect.setAttribute("aria-label", rtl ? "الشهر" : "Month");
  const yearSelect = document.createElement("select");
  yearSelect.className = "portal-date-picker__select portal-date-picker__year";
  yearSelect.setAttribute("aria-label", rtl ? "السنة" : "Year");
  controls.append(monthSelect, yearSelect);

  const calendar = document.createElement("div");
  calendar.className = "portal-date-picker__calendar";
  calendar.setAttribute("role", "grid");
  const days = document.createElement("div");
  days.className = "portal-date-picker__weekdays";
  days.setAttribute("role", "row");
  let weekdayFormatter = weekdayFormatters.get(options.locale);
  if (!weekdayFormatter) {
    weekdayFormatter = new Intl.DateTimeFormat(options.locale, { weekday: "short" });
    weekdayFormatters.set(options.locale, weekdayFormatter);
  }
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const cell = document.createElement("span");
    cell.setAttribute("role", "columnheader");
    cell.textContent = weekdayFormatter.format(new Date(2023, 0, 1 + weekday));
    days.append(cell);
  }
  calendar.append(days);
  const grid = document.createElement("div");
  grid.className = "portal-date-picker__days";
  grid.setAttribute("role", "rowgroup");
  calendar.append(grid);
  panel.append(controls, calendar);
  host.append(input, openButton, panel);

  const today = new Date();
  const initial = parseIso(options.value) ?? { year: today.getFullYear(), month: today.getMonth(), day: today.getDate() };
  let viewYear = initial.year;
  let viewMonth = initial.month;
  let selectedValue = parseIso(options.value) ? options.value : "";
  let open = false;

  const minDate = options.min ?? "";
  const maxDate = options.max ?? "";
  const minYear = parseIso(minDate)?.year ?? Math.max(1, today.getFullYear() - 120);
  const maxYear = parseIso(maxDate)?.year ?? today.getFullYear() + 100;

  for (let month = 0; month < 12; month += 1) {
    const item = document.createElement("option");
    item.value = String(month);
    item.textContent = monthLabel(options.locale, 2024, month);
    monthSelect.append(item);
  }
  for (let year = minYear; year <= maxYear; year += 1) {
    const item = document.createElement("option");
    item.value = String(year);
    item.textContent = new Intl.NumberFormat(options.locale, { useGrouping: false }).format(year);
    yearSelect.append(item);
  }

  function renderCalendar() {
    monthSelect.value = String(viewMonth);
    yearSelect.value = String(viewYear);
    grid.replaceChildren();
    const firstWeekday = monthStart(viewYear, viewMonth).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
    for (let index = 0; index < cellCount; index += 1) {
      const dayNumber = index - firstWeekday + 1;
      const cell = document.createElement("div");
      cell.setAttribute("role", "gridcell");
      if (dayNumber < 1 || dayNumber > daysInMonth) {
        cell.className = "portal-date-picker__empty-day";
      } else {
        const dayValue = isoDate({ year: viewYear, month: viewMonth, day: dayNumber });
        const button = document.createElement("button");
        button.type = "button";
        button.className = "portal-date-picker__day";
        button.textContent = new Intl.NumberFormat(options.locale, { useGrouping: false }).format(dayNumber);
        button.setAttribute("aria-label", new Intl.DateTimeFormat(options.locale, { dateStyle: "full" }).format(new Date(viewYear, viewMonth, dayNumber)));
        button.setAttribute("aria-selected", String(dayValue === selectedValue));
        button.disabled = !dateWithinRange(dayValue, minDate, maxDate);
        button.addEventListener("click", () => {
          selectedValue = dayValue;
          input.value = localizedDate(options.locale, dayValue);
          input.dispatchEvent(new CustomEvent<string>("datechange", { detail: dayValue, bubbles: true }));
          close();
        });
        cell.append(button);
      }
      grid.append(cell);
    }
  }

  function close(restoreFocus = true) {
    if (!open) return;
    open = false;
    if (activePicker?.host === host) activePicker = null;
    panel.hidden = true;
    input.setAttribute("aria-expanded", "false");
    openButton.setAttribute("aria-expanded", "false");
    if (restoreFocus) input.focus();
  }

  function show() {
    if (open) return;
    activePicker?.close(false);
    open = true;
    activePicker = { host, close };
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
    openButton.setAttribute("aria-expanded", "true");
    renderCalendar();
    monthSelect.focus();
  }

  monthSelect.addEventListener("change", () => { viewMonth = Number(monthSelect.value); renderCalendar(); });
  yearSelect.addEventListener("change", () => { viewYear = Number(yearSelect.value); renderCalendar(); });
  input.addEventListener("click", show);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
      event.preventDefault();
      show();
    } else if (event.key === "Escape") close(false);
  });
  openButton.addEventListener("click", () => { if (open) close(false); else show(); });
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });
  if (!outsideListenerInstalled) {
    outsideListenerInstalled = true;
    document.addEventListener("pointerdown", (event) => {
      if (activePicker && event.target instanceof Node && !activePicker.host.contains(event.target)) activePicker.close(false);
    });
  }

  return {
    element: host,
    input,
    get value() { return selectedValue; },
    setValue(value: string) {
      selectedValue = parseIso(value) ? value : "";
      input.value = localizedDate(options.locale, selectedValue);
      const parsed = parseIso(selectedValue);
      if (parsed) { viewYear = parsed.year; viewMonth = parsed.month; }
      if (open) renderCalendar();
    },
  };
}

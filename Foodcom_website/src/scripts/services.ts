const fadeDuration = 450;

export function enhanceServices(section: HTMLElement) {
  const interactive = section.querySelector<HTMLElement>("[data-service-interactive]");
  const accordion = section.querySelector<HTMLElement>("[data-service-accordion]");
  const stage = section.querySelector<HTMLElement>("[data-service-stage]");
  const tablist = interactive?.querySelector<HTMLElement>("[role=tablist]");
  if (!interactive || !accordion || !stage || !tablist) return;

  const tabs = [...tablist.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const panels = [...accordion.querySelectorAll<HTMLElement>("[data-service-panel]")];
  const anchors = [...section.querySelectorAll<HTMLElement>("[data-service-anchor]")];
  if (!tabs.length || tabs.length !== panels.length) return;

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let selected = 0;
  let requested = selected;
  let request = 0;
  let transitionEnd = 0;
  let cleanupTimer: number | undefined;

  function setTabStop(index: number) {
    tabs.forEach((tab, position) => { tab.tabIndex = position === index ? 0 : -1; });
  }

  function applySelection() {
    tabs.forEach((tab, index) => tab.setAttribute("aria-selected", String(index === selected)));
    panels.forEach((panel, index) => {
      panel.toggleAttribute("data-active", index === selected);
      panel.inert = index !== selected;
    });
  }

  function clearTransition() {
    window.clearTimeout(cleanupTimer);
    transitionEnd = 0;
    for (const panel of panels) {
      panel.removeAttribute("data-entering");
      panel.removeAttribute("data-leaving");
    }
  }

  async function select(index: number) {
    const ticket = ++request;
    const panel = panels[index];
    requested = index;
    if (!panel || index === selected) return;

    const photo = panel.querySelector("img");
    if (photo) {
      photo.loading = "eager";
      await photo.decode().catch(() => {});
    }
    if (ticket !== request) return;

    // Finish the visible fade before committing the latest selection.
    const remaining = transitionEnd - performance.now();
    if (remaining > 0) await new Promise((resolve) => window.setTimeout(resolve, remaining));
    if (ticket !== request) return;

    const focusWasInPanel = panels[selected]?.contains(document.activeElement);
    clearTransition();
    if (!reducedMotion.matches) {
      panels[selected]?.setAttribute("data-leaving", "");
      panel.setAttribute("data-entering", "");
      transitionEnd = performance.now() + fadeDuration;
      cleanupTimer = window.setTimeout(clearTransition, fadeDuration);
    }

    selected = index;
    applySelection();

    if (!tablist?.contains(document.activeElement)) setTabStop(index);
    if (focusWasInPanel) panel.querySelector<HTMLButtonElement>("[data-service-next]")?.focus({ preventScroll: true });

    const tab = tabs[index];
    if (tab && tablist && tablist.scrollWidth > tablist.clientWidth) {
      const bounds = tablist.getBoundingClientRect();
      const button = tab.getBoundingClientRect();
      if (button.left < bounds.left) tablist.scrollLeft += button.left - bounds.left;
      else if (button.right > bounds.right) tablist.scrollLeft += button.right - bounds.right;
    }
  }

  panels.forEach((panel, index) => {
    const tab = tabs[index];
    if (!tab) return;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    const next = panel.querySelector<HTMLButtonElement>("[data-service-next]");
    if (next) {
      next.hidden = false;
      next.addEventListener("click", () => { void select((requested + 1) % tabs.length); });
    }
    stage.append(panel);
  });

  const rtl = getComputedStyle(section).direction === "rtl";
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => {
      setTabStop(index);
      void select(index);
    });
    tab.addEventListener("keydown", (event) => {
      let next: number;
      switch (event.key) {
        case "ArrowRight": next = (index + (rtl ? -1 : 1) + tabs.length) % tabs.length; break;
        case "ArrowLeft": next = (index + (rtl ? 1 : -1) + tabs.length) % tabs.length; break;
        case "Home": next = 0; break;
        case "End": next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      setTabStop(next);
      tabs[next]?.focus();
    });
  });

  reducedMotion.addEventListener("change", clearTransition);
  applySelection();
  accordion.hidden = true;
  interactive.hidden = false;

  function selectFragment() {
    const index = anchors.findIndex((anchor) => location.hash === `#${anchor.id}`);
    if (index >= 0) void select(index);
  }

  window.addEventListener("hashchange", selectFragment);
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>("a[data-service-link]")
      : null;
    // The browser skips hashchange when the same footer link is followed again.
    if (link?.href === location.href) selectFragment();
  });
  selectFragment();
}

import { Map, Marker, Popup, setWorkerUrl } from "maplibre-gl";
import type { LngLatLike } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import stylesheetUrl from "maplibre-gl/dist/maplibre-gl.css?url";
import type { Locale } from "../config/locales.ts";
import { contactMapStyle } from "../config/contact-map-style.ts";

setWorkerUrl(workerUrl);

let stylesheetReady: Promise<void> | undefined;
function loadStylesheet() {
  stylesheetReady ??= new Promise<void>((resolve, reject) => {
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = stylesheetUrl;
    stylesheet.onload = () => resolve();
    stylesheet.onerror = () => reject(new Error("Map stylesheet could not be loaded"));
    document.head.append(stylesheet);
  });
  return stylesheetReady;
}

function coordinates(template: HTMLTemplateElement): LngLatLike {
  return [Number(template.dataset.longitude), Number(template.dataset.latitude)];
}

function waitForMap(map: Map) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: unknown) => {
      window.clearTimeout(timer);
      map.off("load", loaded);
      map.off("error", failed);
      if (error) reject(error);
      else resolve();
    };
    const loaded = () => finish();
    const failed = ({ error }: { error: unknown }) => finish(error);
    const timer = window.setTimeout(() => finish(new Error("Map loading timed out")), 15_000);
    map.on("load", loaded);
    map.on("error", failed);
  });
}

function fitPopup(map: Map, popup: Popup) {
  const bounds = map.getContainer().getBoundingClientRect();
  const panel = popup.getElement().getBoundingClientRect();
  const padding = 10;
  const horizontal = Math.min(0, panel.left - bounds.left - padding)
    + Math.max(0, panel.right - bounds.right + padding);
  const vertical = Math.min(0, panel.top - bounds.top - padding)
    + Math.max(0, panel.bottom - bounds.bottom + padding);
  if (horizontal || vertical) map.panBy([horizontal, vertical], { duration: 0 });
}

function addLocations(map: Map, locations: HTMLTemplateElement[]) {
  let open: Popup | undefined;
  for (const location of locations) {
    const elements = location.content.cloneNode(true) as DocumentFragment;
    const marker = elements.querySelector<HTMLButtonElement>("[data-map-marker]");
    const panel = elements.querySelector<HTMLElement>("[data-map-popup]");
    const close = panel?.querySelector<HTMLButtonElement>("[data-map-close]");
    if (!marker || !panel || !close) continue;

    const position = coordinates(location);
    const popup = new Popup({
      anchor: "bottom", closeButton: false, focusAfterOpen: false,
      offset: 29, maxWidth: "min(18rem, calc(100% - 20px))",
    })
      .setLngLat(position)
      .setDOMContent(panel);

    new Marker({ element: marker, anchor: "center" }).setLngLat(position).addTo(map);
    marker.addEventListener("click", (event) => {
      event.stopPropagation();
      if (popup.isOpen()) {
        popup.remove();
        return;
      }
      open?.remove();
      open = popup;
      popup.addTo(map);
      marker.setAttribute("aria-expanded", "true");
      fitPopup(map, popup);
      close.focus({ preventScroll: true });
    });
    const dismiss = () => {
      popup.remove();
      marker.focus({ preventScroll: true });
    };
    close.addEventListener("click", dismiss);
    panel.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    });
    popup.on("close", () => {
      if (open === popup) open = undefined;
      marker.setAttribute("aria-expanded", "false");
    });
  }
}

export async function startContactMap(root: HTMLElement) {
  const container = root.querySelector<HTMLElement>("[data-map-canvas]");
  const controls = root.querySelector<HTMLElement>("[data-map-controls]");
  const zoomIn = root.querySelector<HTMLButtonElement>("[data-zoom-in]");
  const zoomOut = root.querySelector<HTMLButtonElement>("[data-zoom-out]");
  const status = root.querySelector<HTMLElement>("[data-map-status]");
  const message = root.querySelector<HTMLElement>("[data-map-message]");
  const attribution = root.querySelector<HTMLElement>("[data-map-attribution]");
  const locations = [...root.querySelectorAll<HTMLTemplateElement>("[data-map-location]")];
  const main = locations[0];
  if (!container || !controls || !zoomIn || !zoomOut || !status || !message || !attribution || !main) {
    throw new Error("Map location or controls are missing");
  }
  await loadStylesheet();

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const label = root.dataset.title ?? "";
  let map: Map | undefined;
  const showFallback = () => {
    // Removing the map also releases its worker connection and event handlers.
    map?.remove();
    map = undefined;
    container.hidden = controls.hidden = attribution.hidden = true;
    status.hidden = false;
    message.textContent = root.dataset.unavailable ?? "";
    root.dataset.state = "fallback";
  };

  container.hidden = false;
  try {
    const view = new Map({
      container,
      style: contactMapStyle(root.dataset.locale as Locale),
      center: coordinates(main),
      zoom: root.clientWidth < 600 ? 12 : 12.08,
      minZoom: 9,
      maxZoom: 18,
      maxPitch: 0,
      cooperativeGestures: true,
      scrollZoom: false,
      dragRotate: false,
      touchPitch: false,
      attributionControl: false,
      fadeDuration: prefersReducedMotion.matches ? 0 : 150,
      locale: { "Map.Title": label, "CooperativeGesturesHandler.MobileHelpText": root.dataset.touch ?? "" },
    });
    map = view;
    await waitForMap(view);
    view.keyboard.disableRotation();
    view.touchZoomRotate.disableRotation();
    view.getCanvas().setAttribute("aria-describedby", "contact-map-keyboard");
    addLocations(view, locations);

    const updateControls = () => {
      zoomIn.disabled = view.getZoom() >= view.getMaxZoom() - .01;
      zoomOut.disabled = view.getZoom() <= view.getMinZoom() + .01;
    };
    const zoom = (step: number) => view.zoomTo(view.getZoom() + step, {
      duration: prefersReducedMotion.matches ? 0 : 180,
    });
    zoomIn.addEventListener("click", () => zoom(1));
    zoomOut.addEventListener("click", () => zoom(-1));
    view.on("zoom", updateControls);
    updateControls();
    view.on("webglcontextlost", showFallback);
    view.on("error", ({ error }) => {
      // An individual absent tile can be normal at the coverage edge.
      const code = "status" in error ? Number(error.status) : undefined;
      if (error instanceof TypeError || (code !== undefined && (code >= 500 || code === 429))) showFallback();
    });
    root.dataset.state = "ready";
    status.hidden = true;
    controls.hidden = attribution.hidden = false;
  } catch {
    showFallback();
  }
}

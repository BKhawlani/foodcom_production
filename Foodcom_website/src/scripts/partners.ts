const speed = 22;
const manualPauseMs = 1400;

const wrap = (position: number, length: number) => ((position % length) + length) % length;

export function enhancePartners(section: HTMLElement) {
  const viewport = section.querySelector<HTMLElement>("[data-partners-viewport]");
  const list = section.querySelector<HTMLUListElement>("[data-partners-list]");
  const button = section.querySelector<HTMLButtonElement>("[data-partners-motion]");
  const pauseLabel = button?.querySelector<HTMLElement>("[data-partners-pause]");
  const resumeLabel = button?.querySelector<HTMLElement>("[data-partners-resume]");
  if (!viewport || !list || !button || !pauseLabel || !resumeLabel) return;

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const direction = getComputedStyle(viewport).direction === "rtl" ? -1 : 1;
  const copies: HTMLUListElement[] = [];
  let cycle = 0;
  let offset = 0;
  let lastFrame = 0;
  let frame = 0;
  let manualTimer = 0;
  let visible = false;
  let pointerInside = matchMedia("(hover: hover)").matches && viewport.matches(":hover");
  let focusInside = section.matches(":focus-within");
  let touching = false;
  let paused = false;
  let drag: { pointer: number; x: number } | undefined;

  const readPosition = () => Math.max(0, viewport.scrollLeft * direction);
  const setPosition = (position: number) => {
    // Keep playback in the second repeat, with room to drag in either direction.
    viewport.scrollLeft = direction * (cycle ? cycle + wrap(position, cycle) : position);
  };

  const advance = (now: number) => {
    if (lastFrame) {
      offset = wrap(offset + speed * Math.min(now - lastFrame, 48) / 1000, cycle);
      setPosition(offset);
    }
    lastFrame = now;
    frame = requestAnimationFrame(advance);
  };

  const syncPlayback = () => {
    const shouldPlay = cycle > 0 && visible && !document.hidden &&
      !pointerInside && !focusInside && !touching && !drag && !manualTimer && !paused;
    if (shouldPlay && !frame) {
      offset = wrap(readPosition(), cycle);
      lastFrame = 0;
      frame = requestAnimationFrame(advance);
    } else if (!shouldPlay && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };

  const measure = () => {
    const overflows = list.scrollWidth > viewport.clientWidth;
    const canAnimate = !reducedMotion.matches;
    const previousCycle = cycle;
    const position = readPosition();
    viewport.tabIndex = canAnimate || overflows ? 0 : -1;
    button.hidden = !canAnimate;
    viewport.toggleAttribute("data-partners-marquee", canAnimate);
    viewport.toggleAttribute("data-partners-draggable", canAnimate || overflows);

    if (canAnimate && copies.length === 0) {
      // Buffer native swipes on both sides of the playback range.
      for (let index = 0; index < 3; index++) {
        const copy = list.cloneNode(true) as HTMLUListElement;
        delete copy.dataset.partnersList;
        copy.inert = true;
        copy.setAttribute("aria-hidden", "true");
        for (const image of copy.querySelectorAll("img")) image.alt = "";
        copies.push(copy);
        viewport.append(copy);
      }
    } else if (!canAnimate) {
      for (const copy of copies.splice(0)) copy.remove();
    }

    cycle = canAnimate
      ? list.getBoundingClientRect().width + parseFloat(getComputedStyle(viewport).columnGap)
      : 0;
    if (cycle !== previousCycle) {
      const phase = previousCycle ? wrap(position, previousCycle) / previousCycle : 0;
      offset = phase * cycle;
      setPosition(cycle ? offset : phase * list.getBoundingClientRect().width);
    }
    syncPlayback();
  };

  function continueManualPause() {
    clearTimeout(manualTimer);
    manualTimer = window.setTimeout(() => {
      manualTimer = 0;
      syncPlayback();
    }, manualPauseMs);
    syncPlayback();
  }

  button.addEventListener("click", () => {
    paused = !paused;
    pauseLabel.hidden = paused;
    resumeLabel.hidden = !paused;
    syncPlayback();
  });

  viewport.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "touch") return;
    pointerInside = true;
    syncPlayback();
  });
  viewport.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "touch") return;
    pointerInside = false;
    syncPlayback();
  });
  viewport.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" || event.button !== 0 || drag ||
      viewport.scrollWidth <= viewport.clientWidth) return;
    event.preventDefault();
    drag = { pointer: event.pointerId, x: event.clientX };
    viewport.setPointerCapture(event.pointerId);
    viewport.setAttribute("data-partners-dragging", "");
    syncPlayback();
  });
  viewport.addEventListener("pointermove", (event) => {
    if (drag?.pointer !== event.pointerId) return;
    setPosition(readPosition() + (drag.x - event.clientX) * direction);
    drag.x = event.clientX;
  });
  viewport.addEventListener("lostpointercapture", (event) => {
    if (drag?.pointer !== event.pointerId) return;
    drag = undefined;
    viewport.removeAttribute("data-partners-dragging");
    pointerInside = viewport.matches(":hover");
    continueManualPause();
  });
  section.addEventListener("focusin", () => {
    focusInside = true;
    syncPlayback();
  });
  section.addEventListener("focusout", (event) => {
    focusInside = event.relatedTarget instanceof Node && section.contains(event.relatedTarget);
    syncPlayback();
  });

  viewport.addEventListener("wheel", continueManualPause, { passive: true });
  viewport.addEventListener("touchstart", () => {
    touching = true;
    syncPlayback();
  }, { passive: true });
  for (const event of ["touchend", "touchcancel"] as const) {
    viewport.addEventListener(event, (touch) => {
      touching = touch.touches.length > 0;
      continueManualPause();
    }, { passive: true });
  }
  viewport.addEventListener("scroll", () => {
    if (manualTimer) continueManualPause();
  }, { passive: true });

  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    syncPlayback();
  }).observe(viewport);
  const resize = new ResizeObserver(measure);
  resize.observe(viewport);
  resize.observe(list);
  reducedMotion.addEventListener("change", measure);
  document.addEventListener("visibilitychange", syncPlayback);
  measure();
}

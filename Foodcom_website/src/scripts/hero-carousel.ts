const slideDuration = 6000;
const prepareDelay = 4500;

function initializeCarousel(carousel: HTMLElement) {
  const slides = [...carousel.querySelectorAll<HTMLElement>("[data-slide]")];
  const frames = [...carousel.querySelectorAll<HTMLElement>("[data-frame]")];
  const selectors = [...carousel.querySelectorAll<HTMLButtonElement>("[data-select]")];
  const controls = carousel.querySelector<HTMLElement>(".hero-controls");
  const rotation = carousel.querySelector<HTMLButtonElement>("[data-rotate]");
  const status = carousel.querySelector<HTMLElement>("[data-hero-status]");
  const deck = carousel.querySelector<HTMLElement>(".hero-deck");
  if (slides.length < 2 || !controls || !rotation || !status || !deck) return;

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const rtl = getComputedStyle(carousel).direction === "rtl";
  let current = 0;
  let userPaused = false;
  let pointerOver = false;
  let inView = false;
  let advanceTimer: number | undefined;
  let prepareTimer: number | undefined;
  let pendingSlide: number | undefined;
  let selection = 0;
  let swipe: { id: number; x: number; y: number } | undefined;

  function prepareImage(index: number) {
    const frame = frames[index];
    const template = frame?.querySelector("template");
    if (template) template.replaceWith(template.content.cloneNode(true));
    return frame?.querySelector("img");
  }

  function updatePlayback() {
    window.clearTimeout(advanceTimer);
    window.clearTimeout(prepareTimer);
    const playing = !userPaused && !motion.matches;
    const running = playing && inView && !document.hidden && !pointerOver && pendingSlide === undefined;
    rotation!.hidden = motion.matches;
    rotation!.setAttribute("aria-label", playing ? rotation!.dataset.pause! : rotation!.dataset.play!);
    carousel.toggleAttribute("data-paused", !playing);
    carousel.toggleAttribute("data-rotating", running);
    if (running) {
      const next = (current + 1) % slides.length;
      prepareTimer = window.setTimeout(() => prepareImage(next), prepareDelay);
      advanceTimer = window.setTimeout(() => selectSlide(next), slideDuration);
    }
  }

  async function selectSlide(index: number, manual = false) {
    const next = (index + slides.length) % slides.length;
    const request = ++selection;
    if (manual) userPaused = true;
    if (next !== current) {
      const image = prepareImage(next);
      if (image && !image.complete) {
        pendingSlide = next;
        updatePlayback();
        await image.decode().catch(() => {});
        if (request !== selection) return;
      }
      slides.forEach((slide, position) => {
        const selected = position === next;
        slide.toggleAttribute("data-current", selected);
        slide.inert = !selected;
        if (selected) slide.removeAttribute("aria-hidden");
        else slide.setAttribute("aria-hidden", "true");
        frames[position]?.toggleAttribute("data-current", selected);
        if (selected) selectors[position]?.setAttribute("aria-current", "true");
        else selectors[position]?.removeAttribute("aria-current");
      });
      current = next;
      if (manual) {
        const slide = slides[current]!;
        status!.lang = slide.lang;
        status!.dir = slide.dir;
        status!.textContent = slide.querySelector("h1")?.textContent ?? "";
      }
    }
    pendingSlide = undefined;
    updatePlayback();
  }

  controls.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button");
    if (!button) return;
    if (button === rotation) {
      userPaused = !userPaused;
      updatePlayback();
    } else if (button.dataset.step) {
      selectSlide((pendingSlide ?? current) + Number(button.dataset.step), true);
    } else if (button.dataset.select) {
      selectSlide(selectors.indexOf(button), true);
    }
  });

  controls.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const forward = event.key === (rtl ? "ArrowLeft" : "ArrowRight");
    selectSlide((pendingSlide ?? current) + (forward ? 1 : -1), true);
  });

  carousel.addEventListener("focusin", (event) => {
    if (event.target instanceof Element && event.target.matches(":focus-visible") &&
        !(event.relatedTarget instanceof Node && carousel.contains(event.relatedTarget))) {
      userPaused = true;
      updatePlayback();
    }
  });

  for (const eventName of ["pointerenter", "pointerleave"] as const) {
    carousel.addEventListener(eventName, (event) => {
      if (event.pointerType !== "mouse") return;
      pointerOver = eventName === "pointerenter";
      updatePlayback();
    });
  }

  deck.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch" && event.isPrimary) {
      swipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  });
  deck.addEventListener("pointercancel", () => { swipe = undefined; });
  deck.addEventListener("pointerup", (event) => {
    if (!swipe || event.pointerId !== swipe.id) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    swipe = undefined;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
    selectSlide((pendingSlide ?? current) + ((rtl ? dx > 0 : dx < 0) ? 1 : -1), true);
  });

  new IntersectionObserver(([entry]) => {
    const visible = entry?.isIntersecting ?? false;
    if (visible !== inView) {
      inView = visible;
      updatePlayback();
    }
  }).observe(carousel);
  document.addEventListener("visibilitychange", updatePlayback);
  motion.addEventListener("change", updatePlayback);
  controls.inert = false;
  carousel.setAttribute("data-ready", "");
  updatePlayback();
}

document.querySelectorAll<HTMLElement>("[data-home-hero]").forEach(initializeCarousel);

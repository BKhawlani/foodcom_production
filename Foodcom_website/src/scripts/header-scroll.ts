const topTolerance = 2;
const directionThreshold = 12;
const openOrFocused = ":has(details[open], :focus-visible)";

type HeaderSurface = "top" | "floating";
type HeaderState = HeaderSurface | `${HeaderSurface}-hidden`;

export function trackHeaderScroll(header: HTMLElement) {
  const viewport = window.visualViewport;
  let state: HeaderState = "top";
  let lastY = 0;
  let lastViewport: number[] = [];
  let direction = 0;
  let directionStart = 0;
  let frame = 0;
  let rebase = true;
  let followingFragment = false;

  function setState(next: HeaderState) {
    if (state !== next || header.dataset.headerState !== next) {
      state = next;
      header.dataset.headerState = next;
    }
  }

  function resetDirection(y: number) {
    direction = 0;
    directionStart = y;
  }

  function update() {
    frame = 0;
    const scrollY = window.scrollY;
    const y = Math.max(0, scrollY);
    const previousY = lastY;
    const viewportTop = viewport?.offsetTop ?? 0;
    const metrics = [window.innerWidth, window.innerHeight, window.devicePixelRatio,
      viewport?.width ?? 0, viewport?.height ?? 0, viewport?.scale ?? 1, viewportTop];
    // Scroll anchoring can adjust scrollY before the resize event is delivered.
    const layoutChanged = rebase || metrics.some((value, index) => value !== lastViewport[index]);

    lastY = y;
    lastViewport = metrics;
    rebase = false;

    if (y <= topTolerance) {
      setState("top");
      resetDirection(y);
      return;
    }

    if (followingFragment || header.matches(openOrFocused)) {
      setState("floating");
      resetDirection(y);
      return;
    }

    if (layoutChanged) {
      if (state === "top") setState("floating");
      resetDirection(y);
      return;
    }

    const movement = Math.sign(y - previousY);
    if (!movement) return;

    if (movement !== direction) {
      direction = movement;
      directionStart = previousY;
    }

    if (Math.abs(y - directionStart) < directionThreshold) return;
    if (direction < 0) setState("floating");
    else if (state === "top" || state === "floating") setState(`${state}-hidden`);
  }

  function scheduleUpdate() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  function syncLayout() {
    rebase = true;
    scheduleUpdate();
  }

  function followFragment() {
    followingFragment = Boolean(window.location.hash);
    syncLayout();
  }

  function finishFragment() {
    if (!followingFragment) return;
    followingFragment = false;
    syncLayout();
  }

  function interruptFragment() {
    if (!followingFragment) return;
    followingFragment = false;
    lastY = Math.max(0, window.scrollY);
    resetDirection(lastY);
  }

  window.addEventListener("scroll", scheduleUpdate, { passive: true });
  window.addEventListener("resize", syncLayout);
  window.addEventListener("pageshow", followFragment);
  window.addEventListener("hashchange", followFragment);
  document.addEventListener("scrollend", finishFragment);
  window.addEventListener("wheel", interruptFragment, { passive: true });
  window.addEventListener("touchmove", interruptFragment, { passive: true });
  window.addEventListener("pointerdown", interruptFragment, { passive: true });
  window.addEventListener("keydown", (event) => {
    if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "].includes(event.key)) interruptFragment();
  });
  viewport?.addEventListener("resize", syncLayout);
  viewport?.addEventListener("scroll", scheduleUpdate, { passive: true });

  header.addEventListener("focusin", scheduleUpdate);
  header.addEventListener("toggle", scheduleUpdate, true);
  header.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (link?.hash && link.origin === window.location.origin && link.pathname === window.location.pathname) {
      followingFragment = true;
      syncLayout();
    }
  });

  followingFragment = Boolean(window.location.hash);
  update();
}


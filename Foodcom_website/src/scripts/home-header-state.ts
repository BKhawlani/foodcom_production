const topTolerance = 2;
const directionThreshold = 12;
const scrollKeys = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);
const zoomKeys = new Set(["+", "=", "-", "0"]);

export function trackHomeHeader(original: HTMLElement, floating: HTMLElement, hero: HTMLElement, desktop: MediaQueryList) {
  const viewport = window.visualViewport;

  function measure() {
    const scrollY = window.scrollY;
    const { top, height } = hero.getBoundingClientRect();
    const start = top + scrollY;
    return {
      y: Math.max(0, scrollY),
      midpoint: start + height / 2,
      end: start + height,
      scale: viewport?.scale ?? 1,
      zoomGeometry: [window.innerWidth, window.devicePixelRatio, viewport?.width, viewport?.scale, viewport?.offsetLeft],
      layoutGeometry: [window.innerHeight, viewport?.height, viewport?.offsetTop,
        Math.round(start * 2), Math.round(height * 2), document.documentElement.scrollHeight],
    };
  }

  let previous = measure();
  let hasExitedHero = previous.y >= previous.end;
  let direction = 0;
  let directionStart = previous.y;
  let frame = 0;
  let geometryDirty = false;
  let stableFrames = 2;
  let scrollIntent = false;
  let mobileTouchScroll = false;
  let pinching = false;
  let exitAnimation: Animation | undefined;

  function setVisible(visible: boolean) {
    const next = visible ? "floating" : "floating-hidden";
    if (floating.dataset.headerState === next) return;

    if (visible) {
      exitAnimation = undefined;
      floating.removeAttribute("data-sliding-out");
      floating.dataset.headerState = next;
      floating.inert = false;
      return;
    }

    const active = document.activeElement;
    const control = active?.closest("details")?.querySelector("summary") ?? active;
    const controls = [...floating.querySelectorAll("a, summary")];
    const index = control ? controls.indexOf(control) : -1;
    const focusTarget = original.querySelectorAll<HTMLElement>("a, summary")[index];

    for (const disclosure of floating.querySelectorAll("details[open]")) disclosure.removeAttribute("open");

    floating.inert = true;
    floating.setAttribute("data-sliding-out", "");
    floating.dataset.headerState = next;

    const completeExit = () => {
      if (floating.dataset.headerState !== "floating-hidden") return;
      floating.removeAttribute("data-sliding-out");
      const activeAfterExit = document.activeElement;
      if (original.getBoundingClientRect().bottom > 0 &&
        (activeAfterExit === document.body || floating.contains(activeAfterExit))) {
        focusTarget?.focus({ preventScroll: true });
      }
    };
    const animation = floating.getAnimations().find((candidate) =>
      "transitionProperty" in candidate && candidate.transitionProperty === "transform");
    exitAnimation = animation;
    if (animation) {
      const finish = () => {
        if (exitAnimation === animation) completeExit();
      };
      void animation.finished.then(finish, finish);
    } else {
      completeExit();
    }
  }

  function scheduleUpdate() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  function resetDirection(y: number) {
    direction = 0;
    directionStart = y;
  }

  function update() {
    frame = 0;
    const current = measure();
    const before = previous;
    previous = current;
    const zoomChanged = current.zoomGeometry.some((value, index) => value !== before.zoomGeometry[index]);
    const layoutChanged = current.layoutGeometry.some((value, index) => value !== before.layoutGeometry[index]);
    // Browser controls resize the viewport vertically during a mobile swipe. Keep
    // the gesture armed through those changes, including its inertial scrolling.
    const touchToolbar = mobileTouchScroll && !desktop.matches && current.scale === 1;
    const changed = geometryDirty || zoomChanged || (layoutChanged && !touchToolbar);
    geometryDirty = false;
    if (changed) {
      stableFrames = 0;
      scrollIntent = false;
      mobileTouchScroll = false;
    }

    if (pinching) {
      resetDirection(current.y);
      return;
    }

    // A resize can move the document's scroll anchor. Rebase through the layout
    // change and require a fresh gesture before any movement can affect visibility.
    if (stableFrames < 2) {
      if (!changed) stableFrames = current.y === before.y ? stableFrames + 1 : 0;
      resetDirection(current.y);
      if (stableFrames < 2) scheduleUpdate();
      return;
    }

    const movement = Math.sign(current.y - before.y);
    if (!scrollIntent || !movement) return;
    if (movement !== direction) {
      direction = movement;
      directionStart = before.y;
    }

    if (current.y <= topTolerance) {
      hasExitedHero = false;
      setVisible(false);
      return;
    }

    if (Math.max(before.y, current.y) >= current.end) hasExitedHero = true;

    if (direction > 0 || current.y <= current.midpoint) {
      setVisible(false);
    } else if (hasExitedHero && directionStart - current.y >= directionThreshold) {
      setVisible(true);
    }
  }

  function geometryChanged() {
    geometryDirty = true;
    scrollIntent = false;
    scheduleUpdate();
  }

  function viewportResized() {
    if (mobileTouchScroll && !desktop.matches) scheduleUpdate();
    else geometryChanged();
  }

  function beginScroll() {
    if (pinching) return;
    if (!scrollIntent) resetDirection(previous.y);
    scrollIntent = true;
  }

  window.addEventListener("scroll", scheduleUpdate, { passive: true });
  window.addEventListener("resize", viewportResized);
  viewport?.addEventListener("resize", viewportResized);
  viewport?.addEventListener("scroll", scheduleUpdate, { passive: true });
  if ("ResizeObserver" in window) new ResizeObserver(scheduleUpdate).observe(hero);

  window.addEventListener("pageshow", () => {
    previous = measure();
    hasExitedHero = previous.y >= previous.end;
    if (previous.y <= topTolerance) setVisible(false);
    geometryChanged();
  });
  function returnToStart() {
    // Keyboard focus can return to the original navigation or the main content.
    hasExitedHero = false;
    setVisible(false);
  }

  original.addEventListener("focusin", returnToStart);
  original.closest("main")?.addEventListener("focus", returnToStart);
  document.addEventListener("scrollend", () => {
    // The last scroll event may still be waiting for its animation frame.
    if (frame) {
      cancelAnimationFrame(frame);
      update();
    }
    scrollIntent = false;
    mobileTouchScroll = false;
  });
  window.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.metaKey) geometryChanged();
    else if (event.deltaY) beginScroll();
  }, { passive: true });
  function trackTouch(event: TouchEvent) {
    if (event.type === "touchstart") mobileTouchScroll = false;
    if (event.touches.length > 1 && !pinching) {
      pinching = true;
      geometryChanged();
    } else if (event.touches.length === 0 && pinching) {
      // Lifting one finger can leave a pinch in progress. Wait for all contacts.
      pinching = false;
      geometryChanged();
    } else if (event.type === "touchmove" && event.touches.length === 1 && !pinching) {
      mobileTouchScroll = !desktop.matches && (viewport?.scale ?? 1) === 1;
      beginScroll();
    }
  }

  for (const event of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
    window.addEventListener(event, trackTouch, { passive: true });
  }
  window.addEventListener("pointerdown", (event) => {
    // Scrollbar clicks and mouse autoscroll can initiate scrolling without a wheel event.
    if (event.target === document.documentElement || event.button === 1) beginScroll();
  }, { passive: true });
  window.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey) {
      if (zoomKeys.has(event.key)) geometryChanged();
      else if (scrollKeys.has(event.key) && !event.defaultPrevented) beginScroll();
    } else if (!event.altKey && !event.defaultPrevented && scrollKeys.has(event.key)) {
      beginScroll();
    }
  });
}

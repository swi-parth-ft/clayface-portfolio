import * as T from "./runtime/Web/vendor/three.js";
import { createPullCord } from "./pull-cord.js";

// The transparent, focusable hit area follows the grip on the actual 3D chain.
export function createPullSwitch(host, stage, requestDraw) {
  const cord = createPullCord();
  stage.setPullCord(cord.object);
  const button = document.createElement("button");
  button.type = "button";
  button.id = "pull-switch";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", "Spotlight");
  button.setAttribute("aria-description", "Pull down and release, or press Space or Enter.");
  button.title = "Pull down and release to switch the spotlight";
  button.hidden = true;
  host.append(button);

  const local = new T.Vector3();
  const screen = new T.Vector2();
  const events = new AbortController();
  const listen = (element, type, fn) => element.addEventListener(type, fn, {signal: events.signal});
  const deviceTheme = matchMedia("(prefers-color-scheme: dark)");
  let pointer = null, keyHeld = null, spotlightOn;
  function applyTheme(dark) {
    spotlightOn = dark;
    stage.setSpotlightMode(dark);
    document.documentElement.dataset.stageTheme = dark ? "dark" : "light";
    button.setAttribute("aria-checked", String(dark));
    document.dispatchEvent(new Event("stagethemechange"));
  }
  applyTheme(deviceTheme.matches);
  listen(deviceTheme, "change", event => {
    applyTheme(event.matches);
    requestDraw();
  });

  function placeButton() {
    cord.getHandle(local);
    stage.projectCordPoint(local, screen);
    button.style.transform = `translate3d(${screen.x.toFixed(2)}px, ${screen.y.toFixed(2)}px, 0) translate(-50%, -50%)`;
  }
  function pull(dx, dy, peakDy = dy) {
    const wasArmed = cord.armed;
    cord.drag(dx, dy, peakDy);
    if (!wasArmed && cord.armed && pointer?.touch) navigator.vibrate?.(8);
    requestDraw();
  }
  function movePointer(event) {
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    // A fast flick can reach the latch and move back between rendered frames.
    let peakDy = dy;
    for (const sample of event.getCoalescedEvents?.() ?? []) {
      peakDy = Math.max(peakDy, sample.clientY - pointer.y);
    }
    if (dx === pointer.dx && dy === pointer.dy && peakDy === dy) return;
    pointer.dx = dx;
    pointer.dy = dy;
    pull(dx, dy, peakDy);
  }
  function release(cancelled = false) {
    const captured = pointer?.id;
    pointer = null;
    keyHeld = null;
    delete button.dataset.pulling;
    if (captured != null && button.hasPointerCapture(captured)) button.releasePointerCapture(captured);
    if (cord.release(cancelled)) applyTheme(!spotlightOn);
    requestDraw();
  }
  function cancel() {
    if (pointer || keyHeld) release(true);
  }
  listen(button, "pointerdown", event => {
    event.stopPropagation();
    if (pointer || keyHeld || !event.isPrimary || event.button !== 0) return;
    pointer = {id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, dy: 0, touch: event.pointerType === "touch"};
    button.setPointerCapture(event.pointerId);
    button.dataset.pulling = "";
    cord.grab();
    requestDraw();
  });
  listen(button, "pointermove", event => {
    if (pointer?.id !== event.pointerId) return;
    event.stopPropagation();
    movePointer(event);
  });
  listen(button, "pointerup", event => {
    event.stopPropagation();
    if (pointer?.id !== event.pointerId) return;
    movePointer(event);
    release();
  });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    listen(button, type, event => {
      if (pointer?.id === event.pointerId) release(true);
    });
  }
  function pullByKey() {
    cord.grab();
    // Complete the stroke even when the grip is still rebounding from the previous pull.
    const start = cord.getHandle(local);
    pull(0, Math.max(58, start.y + 163));
  }
  listen(button, "keydown", event => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (pointer || keyHeld || event.repeat) return;
    keyHeld = event.key;
    pullByKey();
  });
  listen(button, "keyup", event => {
    if (event.key !== keyHeld) return;
    event.preventDefault();
    event.stopPropagation();
    release();
  });
  // Assistive technology can activate a button without a pointer or a key event.
  listen(button, "click", event => {
    event.stopPropagation();
    if (event.detail === 0 && !pointer && !keyHeld) {
      pullByKey();
      release();
    }
  });
  listen(button, "blur", cancel);
  listen(window, "blur", cancel);

  return {
    get active() { return cord.active; },
    update(dt, reducedMotion) {
      cord.update(dt, reducedMotion);
      placeButton();
    },
    layout(visible) {
      button.hidden = !visible;
      if (visible) placeButton();
      else cancel();
    },
    cancel,
    dispose() {
      events.abort();
      delete document.documentElement.dataset.stageTheme;
      button.remove();
      cord.object.removeFromParent();
      cord.dispose();
    },
  };
}

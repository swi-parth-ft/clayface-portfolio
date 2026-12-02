import { writingDuration } from "./writing-time.js";
import { inkFilms } from "./media/preview/ink-films.js";

const panel = document.getElementById("opening-writing");
const source = document.getElementById("writing-source");
const showOpening = panel && source && !document.documentElement.hasAttribute("data-custom-face") &&
  new URLSearchParams(location.search).get("edit") !== "1";
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const deviceTheme = matchMedia("(prefers-color-scheme: dark)");
const frameCount = 210, framesPerStrip = 10, duration = writingDuration * 1000;
let resolveDone;
export const openingWritingDone = new Promise(resolve => { resolveDone = resolve; });

const listeners = new AbortController();
let clock, animations = [], film, activeSource, taken = false, elapsed = 0;

function currentTime() {
  return Math.min(duration, clock?.currentTime ?? elapsed);
}

function cancelAnimations() {
  elapsed = currentTime();
  for (const animation of animations) animation.cancel();
  if (clock) clock.cancel();
  animations = [];
  clock = null;
}

function layout() {
  if (!film) return;
  const {width, height} = panel.parentElement.getBoundingClientRect();
  // The photographic poster uses object-fit: cover with a centered crop.
  const scale = Math.max(width / film.width, height / film.height);
  panel.style.transform = `translate(-50%, -50%) scale(${scale})`;
}

function setPlayback() {
  if (!clock) return;
  if (motion.matches) {
    for (const animation of [...animations, clock]) animation.finish();
  } else {
    for (const animation of [...animations, clock]) {
      if (document.hidden) animation.pause();
      else if (animation.playState === "paused") animation.play();
    }
  }
}

async function loadFilm() {
  const url = source.currentSrc;
  const variant = /ink-film-(light|dark)-(\w+)\.webp/.exec(url);
  if (!variant || !source.naturalWidth) return;
  try { await source.decode(); } catch {
    if (source.currentSrc === url) resolveDone();
    return;
  }
  if (taken || source.currentSrc !== url || activeSource === url || !panel.isConnected) return;
  cancelAnimations();
  activeSource = url;
  film = inkFilms[variant[1]][variant[2]];
  panel.style.width = film.width + "px";
  panel.style.height = film.height + "px";
  layout();
  const nodes = document.createDocumentFragment();
  const tracks = [];
  for (const [start, x, y, width, height, row] of film.strips) {
    const clip = document.createElement("div");
    Object.assign(clip.style, {
      position: "absolute", overflow: "hidden", left: x + "px", top: y + "px",
      width: width + "px", height: height + "px",
    });
    const strip = document.createElement("div");
    Object.assign(strip.style, {
      width: width * (framesPerStrip + 1) + "px", height: "100%", willChange: "transform",
      backgroundImage: `url("${url}")`, backgroundPosition: `0 -${row}px`, backgroundRepeat: "no-repeat",
    });
    clip.append(strip);
    nodes.append(clip);
    tracks.push({strip, width, start});
  }
  panel.replaceChildren(nodes);
  const origin = document.timeline.currentTime - elapsed;
  for (const {strip, width, start} of tracks) {
    // Only transforms change during playback. Every strip is rasterized once.
    const animation = strip.animate(
      [{transform: "translate3d(0,0,0)"}, {transform: `translate3d(-${width * framesPerStrip}px,0,0)`}],
      {delay: duration * start / frameCount, duration: duration * framesPerStrip / frameCount,
       fill: "both", easing: `steps(${framesPerStrip}, end)`}
    );
    animation.startTime = origin;
    animations.push(animation);
  }
  clock = panel.animate([{}, {}], {duration, fill: "both"});
  clock.startTime = origin;
  clock.finished.then(resolveDone, () => {}); // Resizing can replace the current clock.
  setPlayback();
}

function useSwitch(event) {
  if (event.target.closest?.("#pull-switch")) resolveDone();
}

export async function waitForOpeningWriting() {
  // A live player is ready. Finish an already downloaded film, or let the
  // live lettering begin immediately if the film is still in transit.
  if (!clock && showOpening && !motion.matches && source.complete && source.naturalWidth) await loadFilm();
  if (!clock) resolveDone();
  return openingWritingDone;
}

export function takeOpeningTime() {
  taken = true;
  listeners.abort();
  cancelAnimations();
  return elapsed / 1000;
}

if (!showOpening) {
  resolveDone();
} else {
  const options = {signal: listeners.signal};
  source.addEventListener("load", loadFilm, options);
  source.addEventListener("error", () => resolveDone(), options);
  window.addEventListener("resize", layout, options);
  document.addEventListener("visibilitychange", setPlayback, options);
  motion.addEventListener("change", () => {
    if (motion.matches) { elapsed = duration; resolveDone(); }
    setPlayback();
  }, options);
  for (const event of ["pointerdown", "keydown", "click"]) {
    document.addEventListener(event, useSwitch, {...options, capture: true});
  }
  document.addEventListener("stagethemechange", () => {
    if ((document.documentElement.dataset.stageTheme === "dark") !== deviceTheme.matches) resolveDone();
  }, options);
  if (motion.matches) { elapsed = duration; resolveDone(); }
  if (source.complete && source.naturalWidth) loadFilm();
  else if (source.complete && source.currentSrc) resolveDone();
}

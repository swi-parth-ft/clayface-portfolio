import { writingDuration } from "./writing-time.js";
import { titleFilms } from "./media/preview/title-films.js";
import { layoutOpeningStage } from "./opening-layout.js";

const video = document.querySelector("#opening-writing");
const showOpening = video && !document.documentElement.hasAttribute("data-custom-face") &&
  new URLSearchParams(location.search).get("edit") !== "1";
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const deviceTheme = matchMedia("(prefers-color-scheme: dark)");
const listeners = new AbortController();
const options = {signal: listeners.signal};
let resolveDone;
export const openingWritingDone = new Promise(resolve => { resolveDone = resolve; });
let film, selected = "", resumeAt = 0, readyScene = false, taken = false;
let seekPending = false, seekRequest, blobURL;
let themeChangedDuringOpening = false;

function elapsed() {
  if (!showOpening) return 0;
  if (motion.matches || video.ended) return writingDuration;
  return Math.min(writingDuration, Math.max(resumeAt, video.currentTime || 0));
}

function play() {
  if (taken || document.hidden || motion.matches || video.ended || seekPending) return;
  const source = video.src;
  video.play().catch(error => {
    if (!taken && video.src === source && error.name !== "AbortError") resolveDone();
  });
}

function releaseSeekSource() {
  seekRequest?.abort();
  if (blobURL) URL.revokeObjectURL(blobURL);
  blobURL = undefined;
}

async function selectFilm(forceSeek = false) {
  const {width,height} = video.parentElement.getBoundingClientRect();
  if (!height || !width) return;
  const ratio = width/height;
  const size = ratio >= 1.8 ? "wide" : ratio >= 1.3 ? "desktop" :
    ratio >= .86 ? "square" : ratio >= .57 ? "portrait" : "phone";
  const theme = document.documentElement.dataset.stageTheme || (deviceTheme.matches ? "dark" : "light");
  const key = theme + "-" + size;
  film = titleFilms[theme][size];
  layoutOpeningStage(video, film, size);
  if (key === selected && forceSeek !== true) return;
  resumeAt = elapsed();
  selected = key;
  releaseSeekSource();
  video.muted = true;
  video.playsInline = true;
  video.style.visibility = "hidden";
  video.style.maskImage = "none";
  const matte = new Image();
  matte.onload = () => {
    if (selected === key && !taken) video.style.maskImage = `url("${matte.src}")`;
  };
  matte.src = new URL("./media/preview/title-" + key + ".png?v=level-1", import.meta.url).href;
  const url = new URL("./media/preview/title-" + key + ".mp4?v=level-1", import.meta.url);
  seekPending = resumeAt > 0;
  if (seekPending) {
    // A blob supports seeking even on development servers without byte ranges.
    // The first playback still streams immediately from the normal HTTP URL.
    video.pause();
    const request = seekRequest = new AbortController();
    try {
      const response = await fetch(url, {signal: request.signal});
      if (!response.ok) throw Error("Unavailable opening film");
      const data = await response.blob();
      if (request.signal.aborted || taken) return;
      blobURL = URL.createObjectURL(data);
      video.src = blobURL;
    } catch (error) {
      if (!request.signal.aborted) resolveDone();
    }
  } else {
    video.src = url.href;
    play();
  }
}

function useSwitch(event) {
  if (event.target.closest?.("#pull-switch")) resolveDone();
}

export function waitForOpeningWriting() {
  readyScene = true;
  // If the movie is still in transit, start the warmed live lettering.
  if (!showOpening || video.readyState < video.HAVE_FUTURE_DATA || video.error) resolveDone();
  return openingWritingDone;
}

export function takeOpeningTime() {
  const time = elapsed();
  taken = true;
  listeners.abort();
  if (video) video.pause();
  return time;
}

let revealing = false;
export function revealLiveStage() {
  const plate = document.getElementById("opening-scene");
  if (!plate || revealing) return;
  revealing = true;
  function finish() {
    document.removeEventListener("stagethemechange", finish);
    plate.remove();
    releaseSeekSource();
  }
  if (motion.matches || !showOpening || document.hidden || themeChangedDuringOpening ||
      document.documentElement.dataset.stageTheme !== (deviceTheme.matches ? "dark" : "light")) {
    finish();
    return;
  }
  document.addEventListener("stagethemechange", finish, {once: true});
  // Give the newly visible canvas a paint under the final film frame before
  // blending the photographed stage into the moving scene.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!plate.isConnected) return;
    const fade = plate.animate([{opacity: 1}, {opacity: 0}], {duration: 180, fill: "forwards"});
    fade.finished.then(finish, finish);
  }));
}

if (!showOpening || !video.canPlayType("video/mp4")) {
  resolveDone();
} else {
  video.addEventListener("loadedmetadata", () => {
    if (seekPending && video.currentSrc === blobURL) {
      video.currentTime = Math.min(resumeAt, video.duration - 1 / 120);
    }
  }, options);
  function reveal() {
    if (seekPending) return;
    video.style.visibility = "visible";
    play();
  }
  video.addEventListener("loadeddata", reveal, options);
  video.addEventListener("seeked", () => {
    if (!seekPending || video.currentSrc !== blobURL) return;
    seekPending = false;
    reveal();
  }, options);
  video.addEventListener("ended", () => resolveDone(), options);
  video.addEventListener("error", () => resolveDone(), options);
  video.addEventListener("waiting", () => { if (readyScene) resolveDone(); }, options);
  window.addEventListener("resize", selectFilm, options);
  deviceTheme.addEventListener("change", () => {
    themeChangedDuringOpening = true;
    selectFilm();
    resolveDone();
  }, options);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) video.pause(); else play();
  }, options);
  motion.addEventListener("change", () => {
    if (motion.matches) {
      selectFilm(true);
      resolveDone();
    } else play();
  }, options);
  for (const event of ["pointerdown", "keydown", "click"]) {
    document.addEventListener(event, useSwitch, {...options, capture: true});
  }
  document.addEventListener("stagethemechange", () => {
    if ((document.documentElement.dataset.stageTheme === "dark") !== deviceTheme.matches) resolveDone();
    else selectFilm();
  }, options);
  selectFilm();
  if (motion.matches) resolveDone();
}

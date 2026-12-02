import { writingDuration, writingProgress } from "./writing-time.js";
import { writingLayout } from "./media/preview/writing-layout.js";

const canvas = document.getElementById("opening-writing");
const source = document.getElementById("writing-source");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const posterAspect = {wide: 2, desktop: 1.6, square: 960 / 900, portrait: .7, phone: 390 / 844};
let ink, arrivals, crop, aspect, context, frame = 0, lastLevel = -2;
let elapsed = 0, startedAt = null;

function seconds() {
  return Math.min(writingDuration, elapsed + (startedAt === null ? 0 : (performance.now() - startedAt) / 1000));
}

function draw() {
  cancelAnimationFrame(frame);
  if (!ink || document.hidden) return;
  if (motion.matches) elapsed = writingDuration;
  const progress = writingProgress(seconds());
  const level = progress === 0 ? -1 : Math.floor(254 * progress);
  if (level !== lastLevel) {
    // The atlas contains the final shaded letters and the pen's arrival at each pixel.
    for (let i = 0; i < arrivals.length; i += 4) {
      ink.data[i + 3] = arrivals[i] <= level ? 255 : 0;
    }
    context.putImageData(ink, 0, 0);
    lastLevel = level;
  }
  if (progress < 1) frame = requestAnimationFrame(draw);
}

function layout() {
  if (!crop) return;
  const {width, height} = canvas.parentElement.getBoundingClientRect();
  const photoWidth = Math.max(width, height * aspect), photoHeight = photoWidth / aspect;
  const [x, y, w, h] = crop;
  Object.assign(canvas.style, {
    left: ((width - photoWidth) / 2 + x * photoWidth) + "px",
    top: ((height - photoHeight) / 2 + y * photoHeight) + "px",
    width: w * photoWidth + "px", height: h * photoHeight + "px",
  });
}

function loadInk() {
  const variant = /writing-(light|dark)-(\w+)\.webp/.exec(source.currentSrc);
  if (!variant || !source.naturalWidth || !canvas.isConnected) return;
  const [, theme, size] = variant;
  const w = source.naturalWidth, h = source.naturalHeight / 2;
  const buffer = document.createElement("canvas");
  buffer.width = w; buffer.height = h * 2;
  const reader = buffer.getContext("2d", {willReadFrequently: true});
  if (!reader) return;
  reader.drawImage(source, 0, 0);
  ink = reader.getImageData(0, 0, w, h);
  arrivals = reader.getImageData(0, h, w, h).data;
  canvas.width = w; canvas.height = h;
  crop = writingLayout[theme][size];
  aspect = posterAspect[size];
  lastLevel = -2;
  layout();
  if (!document.hidden) startedAt ??= performance.now();
  draw();
}

function visibilityChanged() {
  elapsed = seconds();
  startedAt = !document.hidden && ink ? performance.now() : null;
  draw();
}

export function takeOpeningTime() {
  cancelAnimationFrame(frame);
  source?.removeEventListener("load", loadInk);
  window.removeEventListener("resize", layout);
  document.removeEventListener("visibilitychange", visibilityChanged);
  motion.removeEventListener("change", draw);
  ink = arrivals = null;
  return seconds();
}

if (canvas && source && !document.documentElement.hasAttribute("data-custom-face")) {
  context = canvas.getContext("2d");
  if (context) {
    source.addEventListener("load", loadInk);
    window.addEventListener("resize", layout);
    document.addEventListener("visibilitychange", visibilityChanged);
    motion.addEventListener("change", draw);
    if (source.complete) loadInk();
  }
}

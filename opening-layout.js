import { stageViewHeight } from "./stage-framing.js";

export function layoutOpeningStage(video, film) {
  // Express the original camera crop in scene units. CSS converts those to
  // screen pixels as the viewport resizes, even while the video is playing.
  const units = stageViewHeight(film.width / film.height) / film.height;
  const length = pixels => `var(--stage-unit) * ${pixels * units}`;
  Object.assign(video.style, {
    left: `calc(50% + ${length(film.x - film.width / 2)})`,
    top: `calc(50% + ${length(film.y - film.height / 2)})`,
    width: `calc(${length(film.w)})`,
    height: `calc(${length(film.h)})`,
  });
}

const opening = document.getElementById("opening-scene");
if (opening) {
  const images = [...opening.querySelectorAll("picture img")];
  function updateEdges() {
    const ready = images.filter(image => image.complete && image.naturalWidth);
    const url = ready.at(-1)?.currentSrc;
    if (url) opening.style.setProperty("--opening-edge", `url("${url}")`);
  }
  for (const image of images) image.addEventListener("load", updateEdges);
  updateEdges();
}

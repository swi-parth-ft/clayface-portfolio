import { stageViewHeight, cornerLayout } from "./stage-framing.js";

export function layoutOpeningStage(video, film, size) {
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
  updateCorners?.(size);
}

// The head uses scene units. The pull cord and engraved sign are anchored to
// the viewport in CSS pixels, so they need their own placement on the plate.
const referenceViewports = {
  wide: [1536, 768], desktop: [1440, 900], square: [960, 900],
  portrait: [784, 1120], phone: [390, 844],
};

function position(node, x, y, width, height) {
  Object.assign(node.style, {left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`});
}

function createOpeningCorners(opening) {
  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {position: 'absolute', inset: '0', pointerEvents: 'none'});
  const covers = [document.createElement('span'), document.createElement('span')];
  const details = [document.createElement('canvas'), document.createElement('canvas')];
  for (const node of [...covers, ...details]) node.style.position = 'absolute';
  layer.append(...covers, ...details);
  opening.insertBefore(layer, opening.querySelector('video'));
  const images = [...opening.querySelectorAll('picture img')];
  let size, lastImage, lastSize, crops;

  function sample(image, canvas, area, refWidth) {
    const density = image.naturalWidth / refWidth;
    const x = Math.floor(area.x * density), y = Math.floor(area.y * density);
    const w = Math.ceil((area.x + area.w) * density) - x;
    const h = Math.ceil((area.y + area.h) * density) - y;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h);
    const rgba = pixels.data;
    // Both photographed corners have a uniform plaster color. Remove that
    // color so an unusually short viewport can put the cord over the portrait.
    const wall = Array.from(rgba.slice(0, 3));
    for (let i = 0; i < rgba.length; i += 4) {
      const distance = Math.max(Math.abs(rgba[i] - wall[0]), Math.abs(rgba[i + 1] - wall[1]),
        Math.abs(rgba[i + 2] - wall[2]));
      const alpha = Math.min(1, distance / 12);
      if (alpha > 0 && alpha < 1) {
        for (let c = 0; c < 3; c++) rgba[i + c] = wall[c] + (rgba[i + c] - wall[c]) / alpha;
      }
      rgba[i + 3] = Math.round(255 * alpha);
    }
    ctx.putImageData(pixels, 0, 0);
    return {x: x/density, y: y/density, w: w/density, h: h/density, wall: `rgb(${wall.join(' ')})`};
  }

  function refresh() {
    const ready = images.filter(image => image.complete && image.naturalWidth);
    const image = ready.at(-1);
    if (!image) return;
    opening.style.setProperty('--opening-edge', `url("${image.currentSrc}")`);
    if (!size) return;
    const [refW, refH] = referenceViewports[size];
    // A changed <source> can still display its preceding bitmap until decoded.
    if (Math.abs(image.naturalWidth - refW/refH * image.naturalHeight) > 2) {
      layer.hidden = true;
      return;
    }
    const ref = cornerLayout(refW, refH);
    if (image.currentSrc !== lastImage || size !== lastSize) {
      crops = [
        sample(image, details[0], {x: ref.cordX - 19, y: 0, w: 38, h: 133}, refW),
        sample(image, details[1], {x: ref.signRight - ref.signWidth * 1.05, y: ref.signY - ref.signWidth * .18,
          w: ref.signWidth * 1.1, h: ref.signWidth * .36}, refW),
      ];
      for (const [i, crop] of crops.entries()) covers[i].style.background = crop.wall;
      lastImage = image.currentSrc;
      lastSize = size;
    }
    const {width, height} = opening.getBoundingClientRect();
    const scale = height / stageViewHeight(width / height) * stageViewHeight(refW / refH) / refH;
    const left = (width - refW * scale) / 2, top = (height - refH * scale) / 2;
    const [cord, sign] = crops;
    // On taller screens the top-edge extension also contains the old cord.
    const cordTop = Math.min(0, top);
    position(covers[0], left + cord.x * scale, cordTop, cord.w * scale, top + cord.h * scale - cordTop);
    position(covers[1], left + sign.x * scale, top + sign.y * scale, sign.w * scale, sign.h * scale);
    const live = cornerLayout(width, height);
    const signScale = live.signWidth / ref.signWidth;
    position(details[0], live.cordX + cord.x - ref.cordX, 0, cord.w, cord.h);
    position(details[1], live.signRight + (sign.x - ref.signRight) * signScale,
      live.signY + (sign.y - ref.signY) * signScale, sign.w * signScale, sign.h * signScale);
    layer.hidden = false;
  }

  for (const image of images) image.addEventListener('load', refresh);
  return (nextSize) => { size = nextSize; refresh(); };
}

const opening = document.getElementById('opening-scene');
const updateCorners = opening && createOpeningCorners(opening);

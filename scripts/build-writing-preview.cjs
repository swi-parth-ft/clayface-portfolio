/*
 * Rebuild the opening handwriting from the site's WebGL stage.
 * Requires Node.js 18+, playwright with Chromium, cwebp, and a running site (npm run dev).
 * node scripts/build-writing-preview.cjs [site-url] [output-directory]
 * PLAYWRIGHT_CHANNEL=chrome uses installed Chrome. NODE_PATH can point to an external Playwright install.
 */
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const site = new URL(process.argv[2] || "http://127.0.0.1:5187/");
if (!site.pathname.endsWith("/")) site.pathname += "/";
const output = path.resolve(process.argv[3] || path.join(__dirname, "../media/preview"));
const sizes = {wide: [1536, 768], desktop: [1440, 900], square: [960, 900], portrait: [784, 1120], phone: [390, 844]};

// Wrap the scene factory for this browser session. All meshes, materials, lighting,
// shadow maps, and layout still come from the unmodified application modules.
function captureScene(renderer, letters, makeStage, three) {
  let camera, pen;
  const compile = letters.material.onBeforeCompile;
  letters.material.onBeforeCompile = function(shader, renderer) {
    compile.call(this, shader, renderer);
    pen = shader.uniforms.penProgress;
  };
  const matte = new three.Scene();
  matte.background = new three.Color(0);
  const shader = new three.ShaderMaterial({
    vertexShader: `attribute float strokeTime;
      varying float pen;
      void main() { pen = strokeTime; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `varying float pen;
      void main() { gl_FragColor = vec4(pen * 254. / 255., 1., 0., 1.); }`,
  });
  const silhouette = new three.Mesh(letters.geometry, shader);
  silhouette.matrixAutoUpdate = false;
  matte.add(silhouette);

  const render = renderer.render.bind(renderer);
  renderer.render = (scene, view) => {
    if (!renderer.getRenderTarget() && view.isPerspectiveCamera) camera = view;
    return render(scene, view);
  };
  const stage = makeStage();
  window.settleInkReflections = () => {
    pen.value = -1;
    while (stage.needsReflectionFrame) stage.render(0);
  };
  window.renderInk = progress => {
    if (progress === null) {
      silhouette.matrix.copy(letters.matrixWorld);
      render(matte, camera);
    } else {
      pen.value = progress;
      stage.render(0);
    }
  };
  return stage;
}

// Runs in Chromium. RGB in the top row of the atlas is the finished image.
// The bottom row stores a progress threshold, with 255 reserved for transparent pixels.
function bakeAtlas({width, height}) {
  const live = document.querySelector("#live-stage canvas");
  const scale = Math.min(1.5, 1728 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  const w = canvas.width = Math.round(width * scale);
  const h = canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  function pixels(progress, x = 0, y = 0, cropW = w, cropH = h) {
    window.renderInk(progress);
    ctx.drawImage(live, 0, 0, w, h);
    return ctx.getImageData(x, y, cropW, cropH).data;
  }

  // Each viewport change invalidates the dark stage’s six reflection faces.
  window.settleInkReflections();
  const before = pixels(-1), after = pixels(1);
  let left = w, top = h, right = -1, bottom = -1;
  for (let i = 0; i < before.length; i += 4) {
    if (Math.max(...[0, 1, 2].map(k => Math.abs(before[i+k] - after[i+k]))) < 2) continue;
    const x = i/4 % w, y = Math.floor(i/4 / w);
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  if (right < left || bottom < top) throw Error("The finished lettering did not render");
  const x = Math.max(0, left-1), y = Math.max(0, top-1);
  const dw = Math.min(w, right+2) - x, dh = Math.min(h, bottom+2) - y;
  const n = dw * dh;
  const crop = progress => pixels(progress, x, y, dw, dh);
  const blank = crop(-1), final = crop(1), matte = crop(null);
  const times = new Uint8Array(n).fill(255);
  const delta = new Int16Array(n*3), half = new Float32Array(n), shadow = [];
  for (let j = 0; j < n; j++) {
    const i = 4*j;
    let change = 0;
    for (let k = 0; k < 3; k++) {
      const d = final[i+k] - blank[i+k];
      delta[3*j+k] = d;
      change += d*d;
    }
    if (change === 0) continue;
    if (matte[i+1] > 30) {
      // Divide by antialiased coverage (green) to recover the original pen coordinate.
      times[j] = Math.min(254, Math.round(255 * matte[i] / matte[i+1]));
    } else {
      half[j] = change / 2;
      shadow.push(j);
    }
  }
  // Soft shadows change gradually. Interpolate the pen time at their half-strength.
  const steps = 36, previous = new Float32Array(n);
  for (let step = 1; step <= steps; step++) {
    const frame = crop(step/steps);
    for (const j of shadow) {
      if (times[j] !== 255) continue;
      let strength = 0;
      for (let k = 0; k < 3; k++) strength += (frame[4*j+k] - blank[4*j+k]) * delta[3*j+k];
      if (strength >= half[j]) {
        const fraction = Math.max(0, Math.min(1, (half[j]-previous[j]) / Math.max(1, strength-previous[j])));
        times[j] = Math.min(254, Math.round(254 * (step-1+fraction) / steps));
      }
      previous[j] = strength;
    }
  }
  // Each row contains eleven cells: a blank followed by ten consecutive 60 Hz
  // frames of the ink added in this interval. Its small bounding box keeps the
  // sheet compact and allows the browser to move the strip on the compositor.
  const frameCount = 210, perStrip = 10;
  const arrival = new Uint16Array(n).fill(frameCount + 1);
  for (let j = 0; j < n; j++) {
    if (times[j] === 255) continue;
    const time = Math.acos(1 - 2 * times[j] / 254) / Math.PI;
    arrival[j] = Math.max(1, Math.ceil(time * frameCount));
  }
  const strips = [];
  let sheetW = 0, sheetH = 0;
  for (let start = 0; start < frameCount; start += perStrip) {
    let x0 = dw, y0 = dh, x1 = -1, y1 = -1;
    for (let j = 0; j < n; j++) {
      if (arrival[j] <= start || arrival[j] > start + perStrip) continue;
      const px = j % dw, py = Math.floor(j / dw);
      x0 = Math.min(x0, px); y0 = Math.min(y0, py);
      x1 = Math.max(x1, px); y1 = Math.max(y1, py);
    }
    if (x1 < x0) continue;
    x0--; y0--; x1++; y1++;
    const cellW = x1 - x0 + 1, cellH = y1 - y0 + 1;
    strips.push([start, x + x0, y + y0, cellW, cellH, sheetH]);
    sheetH += cellH;
    sheetW = Math.max(sheetW, cellW * (perStrip + 1));
  }
  canvas.width = sheetW; canvas.height = sheetH;
  const image = ctx.createImageData(sheetW, sheetH);
  for (const [start, left, top, cellW, cellH, row] of strips) {
    for (let cy = 0; cy < cellH; cy++) {
      for (let cx = 0; cx < cellW; cx++) {
        const px = left - x + cx, py = top - y + cy;
        if (px < 0 || py < 0 || px >= dw || py >= dh) continue;
        const j = py * dw + px;
        const first = arrival[j] - start;
        if (first < 1 || first > perStrip) continue;
        for (let step = first; step <= perStrip; step++) {
          const i = 4 * ((row + cy) * sheetW + step * cellW + cx);
          image.data.set(final.subarray(4*j, 4*j + 4), i);
        }
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return {layout: {width: w, height: h, strips}, png: canvas.toDataURL().split(",")[1]};
}

async function capture(browser, theme, scratch) {
  const page = await browser.newPage({colorScheme: theme, viewport: {width: 1280, height: 800}});
  try {
    // Virtual modules stay on the site's origin so fetches and relative imports behave normally.
    await page.route(new URL("physical-stage.js", site).href, route => route.fulfill({
      contentType: "text/javascript",
      body: `export * from "./physical-stage.js?original";
        import {createPhysicalStage as original} from "./physical-stage.js?original";
        import * as T from "./runtime/Web/vendor/three.js";
        export function createPhysicalStage(renderer, letters, ...args) {
          return (${captureScene.toString()})(renderer, letters, () => original(renderer, letters, ...args), T);
        }`,
    }));
    const entry = new URL("writing-capture.html", site).href;
    await page.route(entry, route => route.fulfill({contentType: "text/html", body: `<!doctype html>
      <style>body{margin:0} #live-stage{position:fixed;inset:0}</style><div id="live-stage"></div>
      <script type="module">
        import {createStudioPlayer} from "./studio-player.js";
        performance.now = () => 0;
        const face = await fetch("./default-face.json").then(r => r.json());
        await createStudioPlayer(document.querySelector("#live-stage"), face);
        document.body.dataset.ready = "true";
      </script>`}));
    await page.goto(entry);
    await page.waitForSelector("body[data-ready]", {timeout: 60000, state: "attached"});
    const layouts = {};
    for (const [aspect, [width, height]] of Object.entries(sizes)) {
      await page.setViewportSize({width, height});
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const {layout, png} = await page.evaluate(bakeAtlas, {width, height});
      const name = `ink-film-${theme}-${aspect}`;
      const input = path.join(scratch, name + ".png");
      await fs.writeFile(input, Buffer.from(png, "base64"));
      execFileSync("cwebp", ["-quiet", "-lossless", "-m", "6", input, "-o", path.join(scratch, name + ".webp")]);
      layouts[aspect] = layout;
      console.log(name);
    }
    return layouts;
  } finally {
    await page.close();
  }
}

async function main() {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "writing-preview-"));
  try {
    const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL || undefined});
    const layout = {};
    try {
      for (const theme of ["light", "dark"]) layout[theme] = await capture(browser, theme, scratch);
    } finally {
      await browser.close();
    }
    const source = "// Each strip is [start frame, poster x, poster y, cell width, cell height, sheet row].\n" +
      "export const inkFilms = " + JSON.stringify(layout) + ";\n";
    await fs.writeFile(path.join(scratch, "ink-films.js"), source);
    await fs.mkdir(output, {recursive: true});
    for (const file of await fs.readdir(scratch)) {
      if (!file.endsWith(".png")) await fs.copyFile(path.join(scratch, file), path.join(output, file));
    }
  } finally {
    await fs.rm(scratch, {recursive: true, force: true});
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

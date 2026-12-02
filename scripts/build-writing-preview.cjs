/*
 * Render the opening title from the actual lit scene at 60 fps.
 * Requires Node, Playwright/Chromium, ffmpeg with libx264, and a running site.
 * NODE_PATH may point to an external Playwright installation.
 * node scripts/build-writing-preview.cjs [site-url] [output-directory]
 */
const {chromium} = require("playwright");
const {spawn} = require("node:child_process");
const {once} = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const site = new URL(process.argv[2] || "http://127.0.0.1:5187/");
const output = path.resolve(process.argv[3] || path.join(__dirname, "../media/preview"));
const sizes = {wide: [1536,768], desktop: [1440,900], square: [960,900], portrait: [784,1120], phone: [390,844]};
const fps = 60;

function captureStage(renderer, letters, makeStage) {
  let pen, camera;
  const compile = letters.material.onBeforeCompile;
  letters.material.onBeforeCompile = function(shader, webgl) {
    compile.call(this, shader, webgl);
    pen = shader.uniforms.penProgress;
  };
  const render = renderer.render.bind(renderer);
  renderer.render = (scene, view) => {
    if (!renderer.getRenderTarget() && view.isPerspectiveCamera) camera = view;
    return render(scene, view);
  };
  const stage = makeStage();
  const buffer = document.createElement("canvas");
  const ctx = buffer.getContext("2d", {willReadFrequently: true});
  const live = renderer.domElement;

  window.startTake = () => {
    const width = live.width, height = live.height;
    buffer.width = width; buffer.height = height;
    function snapshot(progress) {
      pen.value = progress;
      stage.render(0);
      ctx.drawImage(live, 0, 0);
      return ctx.getImageData(0, 0, width, height).data;
    }
    const blank = snapshot(-1), written = snapshot(1);
    let left = width, right = -1, top = height, bottom = -1;
    for (let i = 0; i < written.length; i += 4) {
      if (Math.abs(blank[i]-written[i]) < 2 && Math.abs(blank[i+1]-written[i+1]) < 2 &&
          Math.abs(blank[i+2]-written[i+2]) < 2) continue;
      const x = i/4 % width, y = Math.floor(i/4 / width);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    if (right <= left) throw Error("Could not find the rendered greeting.");
    const x = Math.max(0, 2*Math.floor((left-10)/2)), y = Math.max(0, 2*Math.floor((top-10)/2));
    const w = 2*Math.ceil((Math.min(width,right+11)-x)/2), h = 2*Math.ceil((Math.min(height,bottom+11)-y)/2);
    // Let the actual wall show through wherever the letters and shadows have
    // no effect. Video and image decoders can round dark colors differently.
    const coverage = new ImageData(w, h);
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        const i = 4 * ((row + y) * width + col + x);
        const delta = Math.max(Math.abs(blank[i] - written[i]), Math.abs(blank[i + 1] - written[i + 1]),
          Math.abs(blank[i + 2] - written[i + 2]));
        coverage.data[4 * (row * w + col) + 3] = Math.min(255, delta * 128);
      }
    }
    const mask = document.createElement("canvas");
    mask.width = w;
    mask.height = h;
    mask.getContext("2d").putImageData(coverage, 0, 0);
    buffer.width = w;
    buffer.height = h;
    // Allow for subpixel rounding around the antialiased edges in the camera crop.
    for (const dx of [-2, 0, 2]) {
      for (const dy of [-2, 0, 2]) ctx.drawImage(mask, dx, dy);
    }
    window.takeMatte = buffer.toDataURL("image/png").split(",")[1];
    // An off-axis crop of the original camera preserves the projection, shadow map
    // and shading exactly, without encoding the unused space around the letters.
    camera.setViewOffset(width, height, x, y, w, h);
    renderer.setDrawingBufferSize(w, h, 1);
    buffer.width = w; buffer.height = h;
    return {width, height, x, y, w, h};
  };
  window.framePng = progress => {
    pen.value = progress === 0 ? -1 : progress;
    stage.render(0);
    ctx.drawImage(live, 0, 0);
    return buffer.toDataURL("image/png").split(",")[1];
  };
  window.endTake = () => camera.clearViewOffset();
  return stage;
}

async function encode(page, outputFile) {
  const frames = Math.round(fps * await page.evaluate(() => window.writingDuration));
  const ffmpeg = spawn("ffmpeg", ["-loglevel","error","-y","-f","image2pipe","-framerate",String(fps),
    "-vcodec","png","-i","pipe:0","-an","-vf",
    "scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709",
    "-c:v","libx264","-preset","fast","-crf","7","-g","30","-colorspace","bt709","-color_primaries","bt709",
    "-color_trc","iec61966-2-1","-color_range","tv",
    // Keep sRGB explicit in both the AVC bitstream and the MP4 colour atom.
    "-bsf:v","h264_metadata=colour_primaries=1:transfer_characteristics=13:matrix_coefficients=1",
    "-movflags","+faststart+write_colr",outputFile], {stdio:["pipe","ignore","inherit"]});
  const exit = once(ffmpeg, "close");
  try {
    for (let start = 0; start < frames; start += 10) {
      const images = await page.evaluate(({start, frames}) => Array.from({length:Math.min(10, frames-start)}, (_, i) => {
        const seconds = window.writingDuration * (start + i) / (frames - 1);
        return window.renderWritingAt(seconds);
      }), {start, frames});
      for (const image of images) {
        if (!ffmpeg.stdin.write(Buffer.from(image, "base64"))) await once(ffmpeg.stdin, "drain");
      }
    }
    ffmpeg.stdin.end();
    const [code] = await exit;
    if (code !== 0) throw Error("ffmpeg exited with status " + code);
  } finally { if (ffmpeg.exitCode === null) ffmpeg.kill(); }
}

async function capture(browser, theme, scratch) {
  const page = await browser.newPage({colorScheme:theme, deviceScaleFactor:2.5, viewport:{width:1280,height:800}});
  try {
    await page.route(new URL("physical-stage.js", site).href, route => route.fulfill({contentType:"text/javascript",
      body: `export * from "./physical-stage.js?original";
        import {createPhysicalStage} from "./physical-stage.js?original";
        function captured(renderer, letters, ...args) { return (${captureStage.toString()})(renderer, letters, () => createPhysicalStage(renderer, letters, ...args)); }
        export {captured as createPhysicalStage};`}));
    const entry = new URL("writing-capture.html", site).href;
    await page.route(entry, route => route.fulfill({contentType:"text/html",body:`<!doctype html>
      <style>body{margin:0}#live-stage{position:fixed;inset:0}</style><div id="live-stage"></div>
      <script type="module">
        import {createStudioPlayer} from "./studio-player.js";
        import {writingDuration, writingProgress} from "./writing-time.js";
        window.writingDuration = writingDuration;
        window.renderWritingAt = seconds => window.framePng(writingProgress(seconds));
        const face = await fetch("./default-face.json").then(r=>r.json());
        await createStudioPlayer(document.querySelector("#live-stage"), face, {active:false});
        document.body.dataset.ready = "true";
      </script>`}));
    page.on("pageerror", e => console.error(e));
    await page.goto(entry);
    await page.waitForSelector("body[data-ready]", {state:"attached",timeout:60000});
    const layout = {};
    for (const [name, [width,height]] of Object.entries(sizes)) {
      await page.setViewportSize({width,height});
      await page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      layout[name] = await page.evaluate(()=>window.startTake());
      const basename = "title-" + theme + "-" + name;
      const matte = await page.evaluate(() => window.takeMatte);
      await fs.writeFile(path.join(scratch, basename + ".png"), Buffer.from(matte, "base64"));
      await encode(page, path.join(scratch, basename + ".mp4"));
      await page.evaluate(()=>window.endTake());
      console.log(basename, layout[name]);
    }
    return layout;
  } finally { await page.close(); }
}

(async () => {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "whole-title-"));
  try {
    const browser = await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL || "chrome"});
    const layouts = {};
    try {
      for (const theme of ["light","dark"]) layouts[theme] = await capture(browser, theme, scratch);
    } finally { await browser.close(); }
    await fs.writeFile(path.join(scratch,"title-films.js"),"// Full-camera dimensions and its cropped video rectangle, in pixels.\nexport const titleFilms = " + JSON.stringify(layouts,null,2) + ";\n");
    await fs.mkdir(output,{recursive:true});
    for (const name of await fs.readdir(scratch)) await fs.copyFile(path.join(scratch,name),path.join(output,name));
  } finally { await fs.rm(scratch,{recursive:true,force:true}); }
})().catch(e=>{console.error(e); process.exitCode=1});

// The studio shares the kit's meshes, materials, rig and performance tracks.
import { createPhysicalStage, loadStageReflections } from "./physical-stage.js";
import { createPullSwitch } from "./pull-switch.js";
import { createEntranceHand } from "./entrance-hand.js";
import { createStickerEntrance } from "./sticker-entrance.js";
import { createStickerLinks } from "./sticker-links.js";
import { createGreeting } from "./greeting.js";
import { writingDuration } from "./writing-time.js";
import * as T from "./runtime/Web/vendor/three.js";
import { assemble, validate } from "./runtime/Web/appearance.js";
import { loadTextures, makeMesh, poseMesh, setSurface } from "./runtime/Web/geometry.js";
import { json, PacketStore } from "./runtime/Web/packets.js";
import { loadTrack, stageActors } from "./runtime/Web/stage.js";

const root = new URL("./runtime/WebAssets/", import.meta.url);
const toViewer = new T.Matrix4().makeRotationX(-Math.PI / 2);
const toNative = toViewer.clone().invert();
const basis = new T.Quaternion().setFromRotationMatrix(toViewer);
const inverseBasis = basis.clone().invert();
const neck = new T.Vector3(0, -.2, 0);
const neutral = {rotation: [0, 0, 0, 1], weights: {}};

// Measure the neutral look once. Animated expressions can move freely within the layout.
function measurePortrait(parts, projection) {
  const bounds = new T.Box3(), skullBounds = new T.Box3(), nativeSkull = new T.Box3();
  const point = new T.Vector3(), viewerPoint = new T.Vector3(), worldBounds = new T.Box3();
  for (const part of parts) {
    const isSkull = part === parts[0];
    for (const index of part.indices) {
      point.fromArray(part.points, index * (part.stride ?? 4));
      if (isSkull) nativeSkull.expandByPoint(point);
      worldBounds.expandByPoint(viewerPoint.copy(point).applyMatrix4(toViewer));
      point.applyMatrix4(projection);
      bounds.expandByPoint(point);
      if (isSkull) skullBounds.expandByPoint(point);
    }
  }
  return {
    bounds, worldBounds,
    skullCenter: skullBounds.getCenter(new T.Vector3()),
    skullHeight: skullBounds.max.y - skullBounds.min.y,
    skullWidth: nativeSkull.max.x - nativeSkull.min.x,
    nativeCenter: nativeSkull.getCenter(new T.Vector3()),
  };
}

export async function createStudioPlayer(host, initialRecipe, {active = true, stageSettings = {}, catalog, tapToEdit = false, takeOpeningTime} = {}) {
  const [manifest, fields, palette, actions, idle] = await Promise.all([
    json(new URL("manifest.json", root)),
    catalog?.fields ?? json(new URL("LumaControls.json", root)),
    catalog?.palette ?? json(new URL("LumaPalette.json", root)),
    json(new URL("Actions.json", root)),
    loadTrack(new URL("stages/headAndHands-idle.json.gz", root)),
  ]);
  const lib = manifest.libraries;
  lib.palette = palette;
  const store = new PacketStore(root);
  const controls = new Map(fields.map(f => [f.id, f]));
  const check = value => validate(value, controls, palette.skin.length);
  let look = check(initialRecipe);
  // Fetch the first mesh and its textures concurrently, before creating a GPU context.
  const [initialParts, textures, greeting, entrance, reflections] = await Promise.all([
    assemble(store, lib, controls, look), loadTextures(root, store, lib), createGreeting(),
    createStickerEntrance(createEntranceHand(store, lib, root, look)),
    loadStageReflections(),
  ]);
  const renderer = new T.WebGLRenderer({antialias: true, alpha: true, powerPreference: "high-performance", precision: "highp"});
  renderer.setClearColor(0, 0);
  const gl = renderer.getContext();
  const maxSide = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  for (const map of [textures.eyeMap, textures.faceMap, textures.fair]) {
    map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    map.needsUpdate = true;
  }
  const canvas = renderer.domElement;
  canvas.style.cssText = "display:block;width:100%;height:100%";
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");
  host.append(canvas);

  const scene = new T.Scene(), orbit = new T.Group(), head = new T.Group(), attachments = new T.Group();
  const key = new T.DirectionalLight(0xffffff, 1.2);
  key.position.set(-1.2, 2.1, 3);
  scene.add(key, new T.AmbientLight(0xffffff, 1), orbit);
  orbit.add(head, attachments);
  const actors = stageActors(attachments, store, lib, root);
  const camera = new T.Camera(), raster = new T.Vector2();
  const fit = new T.Matrix4(), framing = new T.Matrix4();
  const reference = new T.Matrix4().fromArray(idle.frames[0].projection);
  const trackMatrix = new T.Matrix4();
  renderer.shadowMap.type = T.PCFShadowMap;
  const stage = createPhysicalStage(renderer,greeting.letters,orbit,reference,toViewer,entrance,reflections);
  stage.setStageSettings(stageSettings);
  const stickerLinks = createStickerLinks(host, entrance.stickers, stage, canvas);
  let inEditor = false;
  let stageDirty = false, reflectionTimer = 0;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let entranceDone = false;
  let entranceWave = null;
  let entrancePose = entrance.update(0);
  let portrait, zoom, shiftX, shiftY;
  let headCenterY = 0;
  let performanceTrack = null, actionRevision = 0, pending = null, applying = null;
  let dead = false, running = false, raf = 0, lastFrame, dirty = true;
  let elapsed = 0, startedAt = performance.now();
  let openingPoseStart = -Infinity;
  let yaw = 0, pitch = 0, drag = null;
  // Coordinates are screen-relative: positive x looks right, positive y looks up.
  const gazeTarget = new T.Vector2(), gaze = new T.Vector2();
  let lastGazeTime = 0;
  const clock = () => elapsed + (running ? (performance.now() - startedAt) / 1000 : 0);
  let switchDirty = false;
  const pullSwitch = createPullSwitch(host, stage, () => {
    switchDirty = true;
    schedule();
  });

  function clearHead() {
    for (const mesh of [...head.children]) {
      head.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }

  function prepareEntranceWave() {
    entranceWave ??= actors.prepare("person_waving", look).catch(() => null);
    return entranceWave;
  }

  function finishEntrance(waveToViewer = false) {
    if (!waveToViewer && entranceWave) {
      entranceWave = null;
      performanceTrack = null;
      actors.reset();
      dirty = true;
    }
    if (entranceDone) return;
    entrance.finish();
    stage.refreshReflections();
    entranceDone = true;
    entrancePose = {yaw: 0, pitch: 0};
    dirty = true;
    if (waveToViewer) {
      const request = prepareEntranceWave();
      request.then(stage => {
        if (dead || request !== entranceWave) return;
        if (!stage) { entranceWave = null; return; }
        performanceTrack = {id: "person_waving", stage, start: clock()};
        schedule();
      });
    }
  }

  function install(parts, recipe) {
    if (portrait || motion.matches) finishEntrance();
    const pick = key => recipe.values[key] ?? controls.get(key).initial;
    const eye = side => {
      const tone = pick("Eyes/" + side + " iris"), shade = pick("Eyes/" + side + " shade");
      return [tone === 3 && !shade ? -1 : tone - 2, (shade + 1) * 2];
    };
    const right = eye("Primary");
    const left = pick("Eyes/Color mode") === 3 ? eye("Secondary") : right;
    const fair = recipe.skin >= 6 && recipe.skin <= 8;
    const materials = {...textures, faceMap: fair ? textures.fair : textures.faceMap};
    const eyes = new T.Vector4(...left, ...right);
    const meshes = parts.map(part => makeMesh(part, materials, eyes, recipe.skin === 12 || fair));
    clearHead();
    head.add(...meshes);
    portrait = measurePortrait(parts, reference);
    layout();
    look = recipe;
    actionRevision++;
    performanceTrack = null;
    actors.reset();
    dirty = true;
    renderNeutral();
    schedule();
  }

  function applyFrame(frame) {
    trackMatrix.fromArray(frame.projection ?? idle.frames[0].projection);
    stage.pose(trackMatrix);
    camera.projectionMatrix.copy(fit).multiply(framing).multiply(trackMatrix).multiply(toNative);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    head.quaternion.fromArray(frame.rotation).premultiply(basis).multiply(inverseBasis);
    head.position.copy(neck).applyQuaternion(head.quaternion).negate().add(neck);
    head.position.y += .0055 * (frame.breath ?? 0);
    head.position.z += .0025 * (frame.breath ?? 0);
    let surface = frame.surface;
    if (surface) {
      // The kit's screen-space effects sample the original square stage.
      const [x, y, w, h] = surface.viewport;
      surface = {...surface, viewport: [x - w * (1 - zoom + shiftX) / (2 * zoom),
        y - h * (1 - zoom - shiftY) / (2 * zoom), w / zoom, h / zoom]};
    }
    let expression = frame.weights;
    if (!performanceTrack && (inEditor || entranceDone) && (gaze.x || gaze.y)) {
      expression = {...frame.weights};
      const horizontal = Math.abs(gaze.x) * .72, vertical = Math.abs(gaze.y) * .60;
      const horizontalChannels = gaze.x > 0 ? ["eyeLookOutLeft", "eyeLookInRight"] : ["eyeLookInLeft", "eyeLookOutRight"];
      const verticalChannels = gaze.y > 0 ? ["eyeLookUpLeft", "eyeLookUpRight"] : ["eyeLookDownLeft", "eyeLookDownRight"];
      for (const name of horizontalChannels) expression[name] = Math.max(expression[name] ?? 0, horizontal);
      for (const name of verticalChannels) expression[name] = Math.max(expression[name] ?? 0, vertical);
    }
    const names = Object.keys(expression), weights = Object.values(expression);
    for (const mesh of head.children) {
      setSurface(mesh, surface, raster);
      poseMesh(mesh, names, weights);
    }
    if (performanceTrack?.id === "person_waving") {
      // Bring the palm a little closer to the temple while retaining the recorded wrist and fingers.
      for (const hand of frame.hands ?? []) {
        const palm = performanceTrack.stage.hands.get(hand.side)?.mesh;
        if (palm) palm.position.x = -Math.sign(hand.model[12]) * portrait.skullWidth * .20;
      }
    }
    lastFrame = frame;
    dirty = false;
  }

  function render(frame) {
    if (dead || !portrait) return;
    stickerLinks.sync();
    attachments.visible = frame !== neutral && performanceTrack !== null;
    if (frame !== lastFrame || dirty) applyFrame(frame);
    const tracking = !performanceTrack && (inEditor || entranceDone);
    const turnX = inEditor ? 0 : entrancePose.pitch;
    const turnY = inEditor ? 0 : entrancePose.yaw;
    orbit.rotation.set(pitch + turnX - (tracking ? gaze.y * .25 : 0),
      yaw + turnY + (tracking ? gaze.x * .42 : 0), 0, "YXZ");
    if (inEditor) {
      stage.editor(scene,camera);
      renderer.render(scene,camera);
    } else {
      const time = clock();
      greeting.updateWriting(time, motion.matches);
      stage.render(motion.matches ? 0 : time, !entranceDone && time >= writingDuration);
    }
  }

  function renderNeutral() {
    render(neutral);
    return canvas;
  }

  function openingIdle(frame, time) {
    const blend = T.MathUtils.smoothstep(time - openingPoseStart, 0, .32);
    if (blend === 1) return frame;
    // The photographed face is neutral. Ease into the recorded camera, facial
    // expression and breathing pose together as the first live frames appear.
    const rotation = new T.Quaternion().slerp(new T.Quaternion().fromArray(frame.rotation), blend);
    const firstProjection = idle.frames[0].projection;
    return {
      rotation: rotation.toArray(),
      projection: (frame.projection ?? firstProjection).map((value, i) => T.MathUtils.lerp(firstProjection[i], value, blend)),
      weights: Object.fromEntries(Object.entries(frame.weights).map(([key, value]) => [key, value * blend])),
      breath: (frame.breath ?? 0) * blend,
    };
  }

  function tick() {
    raf = 0;
    if (!running || dead) return;
    const t = clock();
    const animateEntrance = !inEditor && !entranceDone;
    if (animateEntrance) {
      const age = t - writingDuration;
      if (age >= entrance.duration || motion.matches) finishEntrance(!motion.matches);
      else if (age > 0) {
        prepareEntranceWave();
        entrancePose = entrance.update(age);
      }
    }
    const dt = Math.min(.1, Math.max(0, t - lastGazeTime));
    const drawSettings = stageDirty || (!inEditor && stage.needsReflectionFrame);
    stageDirty = false;
    const drawSwitch = !inEditor && (switchDirty || pullSwitch.active);
    if (drawSwitch) pullSwitch.update(dt, motion.matches);
    switchDirty = false;
    let frame;
    if (performanceTrack) {
      const age = t - performanceTrack.start;
      if (age < performanceTrack.stage.duration) {
        frame = actors.update(performanceTrack.stage, Math.max(0, age));
      } else {
        actors.reset();
        entranceWave = null;
        performanceTrack = null;
      }
    }
    if ((entranceDone || inEditor) && !gaze.equals(gazeTarget)) {
      gaze.lerp(gazeTarget, motion.matches ? 1 : 1 - Math.exp(-12 * dt));
      if (gaze.distanceToSquared(gazeTarget) < .000004) gaze.copy(gazeTarget);
      dirty = true;
    }
    lastGazeTime = t;
    frame ??= motion.matches ? neutral : openingIdle(idle.frames[Math.floor((t % idle.duration) * idle.fps)], t);
    if (frame !== lastFrame || dirty || drawSettings || drawSwitch || animateEntrance) render(frame);
    schedule();
  }

  function schedule() {
    const animateStage = !inEditor && (stageDirty || switchDirty || pullSwitch.active || stage.needsReflectionFrame);
    if (!raf && running && !dead && (!motion.matches || performanceTrack || animateStage || !gaze.equals(gazeTarget))) raf = requestAnimationFrame(tick);
  }

  function layout() {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    inEditor = !!host.closest("dialog");
    canvas.style.cursor = inEditor ? "" : "default";
    canvas.style.touchAction = inEditor ? "none" : "auto";
    canvas.setAttribute("aria-label", inEditor ? "Clayface preview. Drag or use arrow keys to rotate." : tapToEdit ? "Tap the Clayface head or press Enter to customize it." : "Parth’s Clayface portrait.");
    if (inEditor) finishEntrance();
    fit.makeScale(Math.min(1, h / w), Math.min(1, w / h), 1);
    if (!portrait) return;
    const unit = Math.min(w, h) / 2;
    zoom = .90 / portrait.skullHeight;
    shiftX = -portrait.skullCenter.x * zoom;
    shiftY = -.10 - portrait.skullCenter.y * zoom;
    headCenterY = inEditor ? -.10*unit : stage.layout(w,h,portrait.worldBounds);
    pullSwitch.layout(!inEditor);
    stickerLinks.layout(inEditor);
    if (!inEditor) {
      // The stage's neutral camera frames the same head/track used by the
      // screen-space expression masks. Map its reference pixels accordingly.
      const center = portrait.nativeCenter;
      const cheek = center.clone();
      cheek.x += portrait.skullWidth / 2;
      const refCenter = center.clone().applyMatrix4(reference);
      const refCheek = cheek.clone().applyMatrix4(reference);
      const screenCenter = stage.projectNeutral(center);
      const screenCheek = stage.projectNeutral(cheek);
      // Convert from camera NDC into the square coordinate system used by the kit.
      const horizontal = w / (2 * unit);
      zoom = horizontal * (screenCheek.x - screenCenter.x) / (refCheek.x - refCenter.x);
      shiftX = horizontal * screenCenter.x - refCenter.x * zoom;
      shiftY = h / (2 * unit) * screenCenter.y - refCenter.y * zoom;
    }
    framing.makeScale(zoom, zoom, 1).setPosition(shiftX, shiftY, 0);
  }

  function size() {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
    // Match the display's pixel grid and retain multisample antialiasing.
    const ratio = Math.min(window.devicePixelRatio || 1,
      maxSide / Math.max(w, h), maxViewport[0] / w, maxViewport[1] / h,
      Math.sqrt((3840 * 2160) / (w * h)));
    if (canvas.width === Math.floor(w * ratio) && canvas.height === Math.floor(h * ratio)
        && inEditor === !!host.closest("dialog") && portrait) return;
    renderer.setDrawingBufferSize(w, h, ratio);
    renderer.getDrawingBufferSize(raster);
    layout();
    dirty = true;
    render(lastFrame ?? neutral);
  }

  function setActive(value) {
    if (dead || running === value) return;
    elapsed = clock();
    if (value && takeOpeningTime) {
      // Render the matching ink before main.js uncovers the live canvas.
      elapsed = takeOpeningTime();
      openingPoseStart = elapsed;
      takeOpeningTime = null;
      render(lastFrame ?? neutral);
    }
    startedAt = performance.now();
    running = value;
    if (running) schedule();
    else { cancelAnimationFrame(raf); raf = 0; pullSwitch.cancel(); }
  }

  function setAppearance(value) {
    if (dead) return Promise.reject(Error("The studio was closed."));
    pending = check(value);
    applying ??= Promise.resolve().then(async () => {
      try {
        while (pending && !dead) {
          const desired = pending;
          pending = null;
          let parts;
          try { parts = await assemble(store, lib, controls, desired); }
          catch (error) { if (pending || dead) continue; throw error; }
          if (!pending && !dead) install(parts, desired);
        }
        return structuredClone(look);
      } finally { applying = null; }
    });
    return applying;
  }

  async function play(id) {
    if (dead) throw Error("The studio was closed.");
    if (!actions.some(action => action.id === id)) throw RangeError("Unknown performance " + id);
    finishEntrance();
    const revision = ++actionRevision;
    performanceTrack = null;
    actors.reset();
    renderNeutral();
    const stage = await actors.prepare(id, look);
    if (!dead && revision === actionRevision && stage) {
      performanceTrack = {id, stage, start: clock()};
      schedule();
    }
  }

  function editStage(values) {
    if (values) stage.setStageSettings(values);
    else stage.resetStageSettings();
    if (!values || Object.hasOwn(values, "headDistance")) {
      // The SDK’s expression masks and cursor gaze use the projected head position.
      layout();
      dirty = true;
    } else stickerLinks.layout(inEditor);
    stageDirty = true;
    schedule();
    // The lettering is excluded from the reflection capture, so recoloring it only needs a redraw.
    if (!values || Object.keys(values).some(key => key !== "darkTextColor" && key !== "lightTextColor")) {
      clearTimeout(reflectionTimer);
      reflectionTimer = setTimeout(() => {
        stage.refreshReflections();
        stageDirty = true;
        schedule();
      }, 100);
    }
    return stage.getStageSettings();
  }

  function resetCamera() {
    pitch = yaw = 0;
    render(lastFrame ?? neutral);
  }
  canvas.onpointerdown = e => {
    if (!inEditor || drag || !e.isPrimary || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (!hitsHead(e.clientX, e.clientY)) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  };
  function followPointer(e) {
    if (drag || !e.isPrimary || e.pointerType === "touch") return;
    const rect = canvas.getBoundingClientRect();
    const radius = Math.max(1, Math.min(rect.width, rect.height) / 2);
    gazeTarget.set(
      T.MathUtils.clamp((e.clientX - rect.left - rect.width / 2) / radius, -1, 1),
      T.MathUtils.clamp((rect.top + rect.height / 2 - headCenterY - e.clientY) / radius, -1, 1));
    schedule();
  }
  host.addEventListener("pointermove", followPointer, {capture: true});
  canvas.onpointermove = e => {
    if (!drag) return;
    if (e.pointerId !== drag.id) return;
    yaw += (e.clientX - drag.x) * .01;
    pitch = Math.max(-.8, Math.min(.8, pitch + (e.clientY - drag.y) * .008));
    drag.x = e.clientX;
    drag.y = e.clientY;
    render(lastFrame ?? neutral);
  };
  canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
  };
  function restGaze() { gazeTarget.set(0, 0); schedule(); }
  host.addEventListener("pointerleave", restGaze);
  window.addEventListener("blur", restGaze);
  canvas.ondblclick = e => {
    if (inEditor && hitsHead(e.clientX, e.clientY)) resetCamera();
  };
  canvas.onkeydown = e => {
    if (!inEditor || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    finishEntrance();
    yaw += e.key === "ArrowLeft" ? -.14 : .14;
    render(lastFrame ?? neutral);
  };
  function motionChanged() {
    if (motion.matches) {
      finishEntrance();
      if (!performanceTrack) renderNeutral();
    }
    schedule();
  }
  const observer = new ResizeObserver(size);
  observer.observe(host);
  motion.addEventListener("change", motionChanged);
  function dispose() {
    if (dead) return;
    setActive(false);
    dead = true;
    actionRevision++;
    pending = null;
    clearTimeout(reflectionTimer);
    observer.disconnect();
    host.removeEventListener("pointermove", followPointer, true);
    host.removeEventListener("pointerleave", restGaze);
    window.removeEventListener("blur", restGaze);
    motion.removeEventListener("change", motionChanged);
    clearHead();
    pullSwitch.dispose();
    stickerLinks.dispose();
    stage.dispose();
    actors.dispose();
    for (const texture of Object.values(textures)) texture.dispose();
    renderer.dispose();
    canvas.remove();
  }
  try {
    size();
    install(initialParts, look);
    await stage.prepareThemes();
    setActive(active);
  } catch (error) {
    dispose();
    throw error;
  }
  // Sample the visible head for portfolio taps and editor drags.
  function hitsHead(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((clientX - rect.left) / rect.width * canvas.width);
    const y = canvas.height - 1 - Math.floor((clientY - rect.top) / rect.height * canvas.height);
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false;
    if (!inEditor) return stage.hits(x, y);
    renderer.render(scene, camera);
    const gl = renderer.getContext(), pixel = new Uint8Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return pixel[3] > 16;
  }
  return {hitsHead, stickerLinkAt: stickerLinks.at, actions, fields, palette, setAppearance, play, resetCamera, renderNeutral, setActive, dispose,
    getStageSettings: stage.getStageSettings, setStageSettings: editStage, resetStageSettings: () => editStage(),
    getAppearance: () => structuredClone(look)};
}

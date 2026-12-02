import * as T from "./runtime/Web/vendor/three.js";
import { loadSceneGeometry } from "./scene-geometry.js";
import { createWallEngraving } from "./wall-engraving.js";

const wallZ = -1.12;
const paperClearance = .005;
const paperSize = .55;
const firstPickup = .55, strokeDuration = 1.8, contactTime = 1.05;
const placement = [
  {key: "sticker", name: "App Store", file: "app-store-sticker.svg", x: 1.52, y: .61, tilt: -.11,
    href: "https://apps.apple.com/ca/developer/parth-antala/id1648952099"},
  {key: "threads", name: "Threads", file: "threads-sticker.webp", x: 1.36, y: -.45, tilt: .10,
    href: "https://www.threads.com/@parth.ant"},
  {key: "mail", name: "Mail", file: "mail-sticker.webp", x: -1.48, y: -.27, tilt: -.08,
    href: "mailto:me@parthant.com"},
  {key: "github", name: "GitHub", file: "github-sticker.webp", x: -.88, y: 1.30, tilt: .13,
    href: "https://github.com/swi-parth-ft"},
  {key: "xSocial", name: "X", file: "x-sticker.webp", x: -1.46, y: .52, tilt: -.10,
    href: "https://x.com/parth_ant"},
];
const lastRelease = firstPickup + placement.length * strokeDuration;
const duration = lastRelease + .78;
const defaultSettings = {};
for (const {key, x, y} of placement) {
  defaultSettings[key + "X"] = x;
  defaultSettings[key + "Y"] = y;
  defaultSettings[key + "Depth"] = 0;
}

export async function createStickerEntrance(handReady) {
  const loader = new T.TextureLoader();
  let hand, maps, engravedSurface, engravingSpill;
  try {
    [hand, maps, engravedSurface, engravingSpill] = await Promise.all([
      handReady,
      Promise.all(placement.map(({file}) => loader.loadAsync(new URL("./media/" + file, import.meta.url).href))),
      loadSceneGeometry("wall-engraving.json.gz"),
      loader.loadAsync(new URL("./media/engraving-spill.png", import.meta.url).href),
    ]);
  } catch (error) {
    Promise.resolve(handReady).then(hand => hand.dispose(), () => {});
    throw error;
  }

  const object = new T.Group();
  object.name = "Sticker entrance";
  const coveSegments = 16, floorSegments = 8;
  const backdrop = new T.PlaneGeometry(48, 1, 1, coveSegments + floorSegments + 1);
  const wallPositions = backdrop.getAttribute("position");
  const wallNormals = backdrop.getAttribute("normal");
  const wallColors = new T.Float32BufferAttribute(new Float32Array(3 * wallPositions.count), 3);
  backdrop.setAttribute("color", wallColors);
  const wall = new T.Mesh(backdrop, new T.MeshStandardMaterial({roughness: .96, vertexColors: true}));
  wall.name = "Studio wall";
  wall.position.z = wallZ;
  wall.receiveShadow = true;
  const engraving = createWallEngraving(wall, engravedSurface, engravingSpill);

  const stickers = placement.map(({key, name, tilt, href}, index) => {
    const map = maps[index];
    map.colorSpace = T.SRGBColorSpace;
    const paper = new T.PlaneGeometry(paperSize, paperSize, 2, 18);
    const mesh = new T.Mesh(paper, new T.MeshStandardMaterial({
      map, alphaTest: .35, side: T.DoubleSide, roughness: .77,
      emissive: 0xffffff, emissiveMap: map, emissiveIntensity: .22,
    }));
    mesh.name = name + " sticker";
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.rotation.z = tilt;
    object.add(mesh);
    const vertex = paper.getAttribute("position");
    return {
      key, name, href, mesh, linkReady: false, target: new T.Vector3(), twist: mesh.quaternion.clone(), curl: -1,
      restY: Array.from({length: vertex.count}, (_, i) => vertex.getY(i)),
    };
  });
  const carrier = new T.Group();
  carrier.name = "Hand carrying sticker";
  carrier.rotation.order = "YXZ";
  carrier.add(hand.object);
  object.add(wall, carrier);

  const localPaper = new T.Vector3(.115, .125, -.014);
  const handHome = new T.Vector3(0, -.12, -.63);
  const raised = new T.Vector3(), contact = new T.Vector3();
  const pose = {yaw: 0, pitch: 0};
  const settings = {...defaultSettings};
  let time = 0, floorY = -1.42, dark = false;
  const floorColor = new T.Color(0x9fa9b0), white = new T.Color(0xffffff);
  function updateWall() {
    // A short studio cove rolls the vertical wall into the actual floor.
    const wallColor = new T.Color(dark ? 0x191d23 : 0xceced1);
    const paint = new T.Color();
    const radius = .66;
    for (let row = 0; row <= coveSegments + floorSegments + 1; row++) {
      const curve = T.MathUtils.clamp((row - 1) / coveSegments, 0, 1);
      const apron = Math.max(0, (row - coveSegments - 1) / floorSegments);
      const theta = curve * Math.PI / 2;
      const sine = Math.sin(theta), cosine = Math.cos(theta);
      const y = row === 0 ? 18 : floorY + .002 + radius * (1 - sine);
      const floorPaint = .58 * (1 - cosine) / (1 + 7 * cosine);
      const blend = T.MathUtils.smootherstep(apron, 0, 1);
      paint.copy(wallColor).lerp(dark ? floorColor : white, dark ? floorPaint + (1 - floorPaint) * blend : blend);
      for (let i = row * 2; i <= row * 2 + 1; i++) {
        wallPositions.setY(i, y);
        wallPositions.setZ(i, radius * (1 - cosine) + apron * 1.3);
        wallNormals.setXYZ(i, 0, sine, cosine);
        wallColors.setXYZ(i, paint.r, paint.g, paint.b);
      }
    }
    wallPositions.needsUpdate = wallNormals.needsUpdate = wallColors.needsUpdate = true;
    backdrop.computeBoundingSphere();
  }

  function setCurl(sticker, amount) {
    if (amount === sticker.curl) return;
    sticker.curl = amount;
    const {restY, mesh} = sticker;
    const paper = mesh.geometry;
    const vertex = paper.getAttribute("position");
    for (let i = 0; i < vertex.count; i++) {
      const edge = Math.max(0, restY[i] / paperSize * 1.6 + .22);
      vertex.setY(i, restY[i] - amount * .023 * edge * edge);
      vertex.setZ(i, amount * .10 * edge * edge);
    }
    vertex.needsUpdate = true;
    paper.computeVertexNormals();
  }

  function update(seconds) {
    time = T.MathUtils.clamp(seconds, 0, duration);
    const index = T.MathUtils.clamp(Math.floor((time - firstPickup) / strokeDuration), 0, stickers.length - 1);
    const elapsed = time - (firstPickup + index * strokeDuration);
    const {target} = stickers[index];
    const ease = T.MathUtils.smootherstep;
    const lift = ease(elapsed, 0, .59);
    const reach = ease(elapsed, .53, contactTime);
    const press = ease(elapsed, contactTime, 1.28);
    const withdraw = ease(elapsed, 1.32, strokeDuration);
    const side = target.x < 0 ? -1 : 1;

    // Each reach starts and ends behind the head, where the hand picks up the next sticker.
    raised.set(target.x * .69, .21 + target.y * .46, .32 + (target.z - wallZ) * .34);
    contact.copy(target).sub(localPaper);
    carrier.position.copy(handHome).lerp(raised, lift).lerp(contact, reach);
    carrier.position.x += side * .03 * press;
    carrier.position.y += .05 * press;
    carrier.position.lerp(handHome, withdraw);
    carrier.position.z += .43 * Math.sin(Math.PI * withdraw);
    const wrist = lift * (1 - reach) + .6 * Math.sin(Math.PI * withdraw);
    carrier.rotation.set(.26 * wrist, side * -.60 * wrist, side * -.38 * wrist);
    carrier.visible = elapsed >= 0 && time < lastRelease;
    for (const [i, sticker] of stickers.entries()) {
      const {mesh, twist} = sticker;
      mesh.visible = i < index || (i === index && elapsed >= 0);
      sticker.linkReady = i < index || (i === index && press === 1);
      if (!mesh.visible) continue;
      if (i === index && elapsed < contactTime) {
        mesh.position.copy(localPaper).applyQuaternion(carrier.quaternion).add(carrier.position);
        mesh.quaternion.copy(carrier.quaternion).multiply(twist);
      } else {
        mesh.position.copy(sticker.target);
        mesh.quaternion.copy(twist);
      }
      setCurl(sticker, i === index ? 1 - press : 0);
    }

    // Interpolate angles around the back of the head when crossing the wall's center.
    const previous = stickers[Math.max(0, index - 1)].target;
    const follow = ease(elapsed, 0, .86);
    const turn = ease(time, 0, firstPickup + .56);
    const returnToFront = ease(time, lastRelease, duration);
    const x = T.MathUtils.lerp(previous.x, target.x, follow);
    const y = T.MathUtils.lerp(previous.y, target.y, follow);
    const yaw = Math.PI - Math.atan2(x, -wallZ);
    const angle = T.MathUtils.lerp(yaw * turn, x < 0 ? 2 * Math.PI : 0, returnToFront);
    pose.yaw = angle > Math.PI ? angle - 2 * Math.PI : angle;
    const pitch = -Math.atan2(y - .43, Math.hypot(x, wallZ));
    pose.pitch = T.MathUtils.clamp(pitch, -.8, .8) * turn * (1 - returnToFront);
    return pose;
  }

  function setTheme(useDark, ignite = false) {
    dark = useDark;
    if (dark) wall.material.emissive.setHex(0x020405);
    else wall.material.emissive.setRGB(.665, .681, .694);
    updateWall();
    engraving.setPaint(dark, ignite);
  }
  function getStickerSettings() {
    return {...settings};
  }
  function setStickerSettings(values) {
    for (const key of Object.keys(defaultSettings)) {
      const value = values[key];
      if (Number.isFinite(value)) settings[key] = key.endsWith("Depth") ? T.MathUtils.clamp(value, 0, 1.5) : value;
    }
    for (const {key, target} of stickers) {
      target.set(settings[key + "X"], settings[key + "Y"], wallZ + paperClearance + settings[key + "Depth"]);
    }
    update(time);
    return getStickerSettings();
  }
  setTheme(false);
  setStickerSettings(defaultSettings);
  return {
    object, wall, stickers, hand: hand.object, duration, setTheme, update, getStickerSettings, setStickerSettings,
    updateSignLight: engraving.updateLight,
    get signIgniting() { return engraving.igniting; },
    resetStickerSettings() { return setStickerSettings(defaultSettings); },
    layout(stageFloorY, floorMaterial, camera, width, height) {
      if (Number.isFinite(stageFloorY)) floorY = stageFloorY;
      if (floorMaterial) floorColor.copy(floorMaterial.color);
      updateWall();
      engraving.layout(camera, width, height);
      update(time);
    },
    finish() { return update(duration); },
    dispose() {
      object.removeFromParent();
      hand.dispose();
      wall.geometry.dispose();
      wall.material.dispose();
      engraving.dispose();
      for (const {mesh} of stickers) {
        mesh.geometry.dispose();
        mesh.material.map.dispose();
        mesh.material.dispose();
      }
    },
  };
}

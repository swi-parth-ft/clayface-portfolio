import * as T from "./runtime/Web/vendor/three.js";
import { createStageSet } from "./stage-set.js";
import { createStageVolume } from "./stage-volume.js";
import { createStageMaterials } from "./stage-materials.js";

// Capture broad studio reflectors once. Their highlights reveal the small links
// and the curved handle even along the unlit edge of the dark stage.
function makeStudioReflection(renderer) {
  const studio = new T.Scene();
  studio.background = new T.Color(.11, .12, .14);
  const panel = new T.PlaneGeometry(1, 1);
  const diffuser = new T.MeshBasicMaterial({color: new T.Color(2.8, 2.7, 2.55)});
  for (const [x, y, z, width, height] of [[-2, 2, 2, 2.2, 3], [2, .4, 1, .75, 3.6], [0, 1, -2, 3.1, 1.2]]) {
    const card = new T.Mesh(panel, diffuser);
    card.scale.set(width, height, 1);
    card.position.set(x, y, z);
    card.lookAt(0, 0, 0);
    studio.add(card);
  }
  const generator = new T.PMREMGenerator(renderer);
  const reflection = generator.fromScene(studio, 0, .1, 10, {size: 64});
  generator.dispose();
  panel.dispose();
  diffuser.dispose();
  return reflection;
}

export function createPhysicalStage(renderer, letters, orbit, reference, toViewer, entrance) {
  const scene = new T.Scene();
  const darkBackground = new T.Color(0x080a0d), whiteBackground = new T.Color(0xffffff);
  scene.background = darkBackground;
  const camera = new T.PerspectiveCamera(42, 1, .08, 35);
  // A longer portrait lens keeps the forward, cross-aimed fixture in frame.
  camera.position.set(0, .48, 8.5);
  camera.lookAt(0,0,0);
  camera.updateMatrixWorld();
  const set = createStageSet(scene);
  const studioLights = new T.Group();
  const studioKey = new T.DirectionalLight(0xffffff, 1.3);
  studioKey.position.set(-1.2, 2.1, 3);
  studioKey.castShadow = true;
  studioKey.shadow.mapSize.set(1024, 1024);
  Object.assign(studioKey.shadow.camera, {left: -3, right: 3, top: 3, bottom: -3, near: .1, far: 9});
  studioKey.shadow.camera.updateProjectionMatrix();
  studioKey.shadow.normalBias = .006;
  studioKey.shadow.bias = -.0003;
  studioKey.shadow.intensity = .55;
  const studioSky = new T.HemisphereLight(0xffffff, 0xdecec0, .8);
  studioLights.add(studioKey, studioSky);
  studioLights.visible = false;
  const studioReflection = makeStudioReflection(renderer);
  const cordRig = new T.Group();
  scene.add(studioLights, cordRig);
  scene.add(letters, entrance.object);
  const anchor = new T.Group(), performance = new T.Group();
  performance.matrixAutoUpdate = false;
  anchor.add(performance);
  scene.add(anchor);

  const type = renderer.extensions.has("EXT_color_buffer_float") ? T.HalfFloatType : T.UnsignedByteType;
  function surface(size) {
    return new T.WebGLRenderTarget(size,size,{
      type, colorSpace:T.LinearSRGBColorSpace,
      depthTexture:new T.DepthTexture(size,size,T.UnsignedIntType),
    });
  }
  const target = surface(1);
  const reflectionSize = 64;
  const cube = new T.WebGLCubeRenderTarget(reflectionSize, {type, colorSpace:T.LinearSRGBColorSpace});
  const cubeCamera = new T.CubeCamera(.08, 35, cube);
  cubeCamera.coordinateSystem = renderer.coordinateSystem;
  cubeCamera.updateCoordinateSystem();
  const probeSurface = surface(reflectionSize);
  const lighting = createStageMaterials(set.spotlight, cube.texture);
  const fog = createStageVolume(renderer, camera, set.spotlight, {wallZ: entrance.wall.position.z});
  const atmosphere = {...set.defaults};
  fog.setSmokeSettings(atmosphere);
  fog.setLighting(set.bounce, set.sky);
  letters.material.envMap = cube.texture;
  letters.material.envMapIntensity = 1.25;
  const pickTarget = new T.WebGLRenderTarget(1,1);
  const pickCamera = new T.PerspectiveCamera();
  const pixel = new Uint8Array(4);
  const stickerIds = entrance.stickers.map(({mesh}, i) => {
    const {map, alphaTest, side} = mesh.material;
    const material = new T.MeshBasicMaterial({map, alphaTest, side, toneMapped: false, fog: false});
    material.color.setRGB((i + 1) / (entrance.stickers.length + 1), 0, 0);
    // Sample the real artwork and apply its cutoff before writing a solid ID.
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
        "gl_FragColor = vec4(diffuse, 1.0);");
    };
    return material;
  });
  const occluderBlending = {
    blending: T.CustomBlending, blendEquation: T.AddEquation, blendEquationAlpha: T.AddEquation,
    blendSrc: T.ZeroFactor, blendDst: T.OneMinusSrcAlphaFactor,
    blendSrcAlpha: T.ZeroFactor, blendDstAlpha: T.OneMinusSrcAlphaFactor,
  };
  const letterBounds = new T.Box3().setFromObject(letters,true);
  const letterCenter = letterBounds.getCenter(new T.Vector3());
  const inverseReference = new T.Matrix4().multiplyMatrices(toViewer,reference.clone().invert());
  const toNative = toViewer.clone().invert();
  const size = new T.Vector2();
  let lastProbe = -Infinity, nextFace = 0;
  let currentWidth = 0, currentHeight = 0;
  let lastBounds = null;
  let spotlightMode = true;
  entrance.setTheme(spotlightMode);
  const cordPoint = new T.Vector3();
  const textRestZ = .16;
  const defaultTextColors = {lightTextColor: "#000000", darkTextColor: "#ffffff"};
  const textColors = {...defaultTextColors};
  let headRestGap = 0, textRestGap = 0;
  let requestedHeadGap, requestedTextGap;
  const stickerKeys = new Set(Object.keys(entrance.getStickerSettings()));

  function placeDepths() {
    // Gaps are measured from the backs of the neutral meshes to the wall plane.
    anchor.position.z = (requestedHeadGap ?? headRestGap) - headRestGap;
    letters.position.z = textRestZ + (requestedTextGap ?? textRestGap) - textRestGap;
  }

  function getStageSettings() {
    return {...atmosphere, headDistance: requestedHeadGap ?? headRestGap,
      textDistance: requestedTextGap ?? textRestGap, ...textColors, ...entrance.getStickerSettings()};
  }

  function applyTextColor() {
    letters.material.color.set(spotlightMode ? textColors.darkTextColor : textColors.lightTextColor);
  }

  function setStageSettings(values) {
    let atmosphereChanged = false;
    for (const [key, value] of Object.entries(values)) {
      if (Object.hasOwn(atmosphere, key) && Number.isFinite(value)) {
        atmosphere[key] = value;
        atmosphereChanged = true;
      }
    }
    if (atmosphereChanged) {
      set.applyLightSettings(atmosphere);
      fog.setSmokeSettings(atmosphere);
      fog.setLighting(set.bounce, set.sky);
    }
    if (Number.isFinite(values.headDistance)) requestedHeadGap = values.headDistance;
    if (Number.isFinite(values.textDistance)) requestedTextGap = values.textDistance;
    for (const key of Object.keys(textColors)) {
      if (typeof values[key] === "string") textColors[key] = values[key];
    }
    applyTextColor();
    placeDepths();
    if (Object.keys(values).some(key => stickerKeys.has(key))) entrance.setStickerSettings(values);
    return getStageSettings();
  }

  function positionCord() {
    if (!currentWidth || !currentHeight) return;
    const left = T.MathUtils.clamp(currentWidth * .062, 46, 64);
    // Intersect the top-left screen ray with a plane in front of the character.
    // The rig is world-vertical, and physics units project to roughly one CSS pixel.
    cordPoint.set(2 * left / currentWidth - 1, 1, 0).unproject(camera).sub(camera.position);
    const rayScale = (2 - camera.position.z) / cordPoint.z;
    cordRig.position.copy(camera.position).addScaledVector(cordPoint, rayScale);
    const viewDepth = -cordPoint.copy(cordRig.position).applyMatrix4(camera.matrixWorldInverse).z;
    cordRig.scale.setScalar(2 * viewDepth / (camera.projectionMatrix.elements[5] * currentHeight));
    cordRig.updateMatrixWorld(true);
  }

  // Capture radiance from the illuminated floor, aperture and smoke into an HDR
  // cubemap at the lettering. Keep reflecting objects out of their own capture.
  function captureFace(face, seconds) {
    letters.visible = anchor.visible = cordRig.visible = false;
    cubeCamera.position.copy(letters.position);
    cubeCamera.updateMatrixWorld(true);
    const view = cubeCamera.children[face];
    renderer.setRenderTarget(probeSurface);
    renderer.render(scene, view);
    fog.render(probeSurface.texture,probeSurface.depthTexture,seconds,set.floor.position.y,
      {camera:view,target:cube,face,linearOutput:true});
    letters.visible = anchor.visible = cordRig.visible = true;
  }
  function updateProbe(seconds) {
    // Reuse the shadow map of the complete stage for the volumetric capture.
    renderer.shadowMap.autoUpdate = false;
    if (!Number.isFinite(lastProbe)) {
      for (let face=0; face<6; face++) captureFace(face,seconds);
      cube.texture.needsPMREMUpdate = true;
      lastProbe = seconds;
    } else if (seconds-lastProbe >= 2 || nextFace > 0) {
      captureFace(nextFace, seconds);
      nextFace = (nextFace+1)%6;
      if (nextFace === 0) {
        cube.texture.needsPMREMUpdate = true;
        lastProbe = seconds;
      }
    }
    renderer.shadowMap.autoUpdate = true;
  }

  function stickerAtPixel(x, y) {
    const {stickers} = entrance;
    if (!stickers.some(sticker => sticker.linkReady) || x < 0 || y < 0 || x >= size.x || y >= size.y) return -1;
    pickCamera.copy(camera);
    pickCamera.setViewOffset(size.x, size.y, x, size.y - 1 - y, 1, 1);
    const background = scene.background, clearColor = renderer.getClearColor(new T.Color());
    const clearAlpha = renderer.getClearAlpha(), shadows = renderer.shadowMap.autoUpdate;
    const destination = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    const originals = stickers.map(({mesh}) => mesh.material);
    const changed = new Map();
    try {
      // Keep all geometry, deformation, fragment discards and native draw order.
      // Solid foreground clears the ID. Translucent fragments attenuate its red
      // and alpha equally, so their ratio still identifies the visible sticker.
      scene.traverseVisible(object => {
        if (!object.material) return;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
          if (changed.has(material) || originals.includes(material)) continue;
          const saved = {};
          for (const key of Object.keys(occluderBlending)) saved[key] = material[key];
          changed.set(material, saved);
          Object.assign(material, occluderBlending);
        }
      });
      stickers.forEach(({mesh}, i) => { mesh.material = stickerIds[i]; });
      scene.background = null;
      renderer.setClearColor(0, 0);
      renderer.shadowMap.autoUpdate = false;
      renderer.setRenderTarget(pickTarget);
      renderer.clear();
      renderer.render(scene, pickCamera);
      renderer.readRenderTargetPixels(pickTarget, 0, 0, 1, 1, pixel);
      if (pixel[3] <= 16) return -1;
      const index = Math.round(pixel[0] / pixel[3] * (stickers.length + 1)) - 1;
      return stickers[index]?.linkReady ? index : -1;
    } finally {
      stickers.forEach(({mesh}, i) => { mesh.material = originals[i]; });
      for (const [material, saved] of changed) Object.assign(material, saved);
      scene.background = background;
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.shadowMap.autoUpdate = shadows;
      renderer.setRenderTarget(destination, face, mip);
    }
  }

  return {
    stickerAtPixel,
    getStageSettings,
    setStageSettings,
    projectWallPoint(point) {
      point.project(camera);
      return point.set((1 + point.x) * currentWidth / 2, (1 - point.y) * currentHeight / 2, point.z);
    },
    resetStageSettings() {
      requestedHeadGap = requestedTextGap = undefined;
      Object.assign(textColors, defaultTextColors);
      entrance.resetStickerSettings();
      return setStageSettings(set.defaults);
    },
    refreshReflections() {
      lastProbe = -Infinity;
      nextFace = 0;
    },
    setPullCord(object) {
      cordRig.clear();
      if (!object) return;
      object.traverse(part => {
        if (part.material?.isMeshStandardMaterial) part.material.envMap = studioReflection.texture;
      });
      cordRig.add(object);
      positionCord();
    },
    projectCordPoint(localPoint, target) {
      const cord = cordRig.children[0];
      if (!cord) return target.set(0, 0);
      cord.localToWorld(cordPoint.copy(localPoint)).project(camera);
      return target.set((1 + cordPoint.x) * currentWidth / 2, (1 - cordPoint.y) * currentHeight / 2);
    },
    setSpotlightMode(enabled) {
      if (spotlightMode === enabled) return;
      spotlightMode = enabled;
      applyTextColor();
      entrance.setTheme(enabled);
      set.group.visible = enabled;
      studioLights.visible = !enabled;
      scene.background = enabled ? darkBackground : whiteBackground;
      letters.material.envMap = enabled ? cube.texture : studioReflection.texture;
      letters.material.needsUpdate = true;
      lastProbe = -Infinity;
      nextFace = 0;
    },
    layout(w,h,bounds) {
      if (bounds !== lastBounds || w !== currentWidth || h !== currentHeight) {
        lastProbe = -Infinity;
        nextFace = 0;
      }
      lastBounds = bounds; currentWidth = w; currentHeight = h;
      // Leave room for the full sticker and its border in portrait.
      const aspect = w/h, viewHeight = Math.max(4.35, 3.4/aspect);
      camera.aspect = aspect;
      camera.fov = T.MathUtils.radToDeg(2*Math.atan(viewHeight/(2*camera.position.length())));
      camera.updateProjectionMatrix();
      positionCord();
      const textScale = Math.min(2.33,.84*aspect*viewHeight)/(letterBounds.max.x-letterBounds.min.x);
      letters.scale.setScalar(textScale);
      const textHeight = (letterBounds.max.y-letterBounds.min.y)*textScale;
      const headSize = bounds.getSize(new T.Vector3()), center = bounds.getCenter(new T.Vector3());
      const headScale = Math.min(1.76/headSize.y,1.98/headSize.x);
      const gap = .26, headHeight = headSize.y*headScale, halfStack = (headHeight+gap+textHeight)/2;
      const headY = (textHeight+gap)/2;
      anchor.scale.setScalar(headScale);
      anchor.position.set(-center.x*headScale,headY-center.y*headScale,0);
      letters.position.set(-letterCenter.x*textScale,-halfStack-letterBounds.min.y*textScale,textRestZ);
      headRestGap = bounds.min.z * headScale - entrance.wall.position.z;
      textRestGap = textRestZ + letterBounds.min.z * textScale - entrance.wall.position.z;
      placeDepths();
      set.setFloorBelow(-halfStack);
      entrance.layout(set.floor.position.y, set.floor.material, camera, w, h);
      renderer.getDrawingBufferSize(size);
      target.setSize(size.x,size.y);
      fog.resize(size.x,size.y);
      return new T.Vector3(0,headY,anchor.position.z).project(camera).y*h/2;
    },
    projectNeutral(nativePoint) {
      anchor.updateWorldMatrix(true, false);
      return nativePoint.clone().applyMatrix4(toViewer).applyMatrix4(anchor.matrixWorld).project(camera);
    },
    pose(track) {
      // Express the clip's camera motion relative to the neutral kit camera so
      // the performance retains its framing while the lamp and floor stay put.
      performance.matrix.copy(inverseReference).multiply(track).multiply(toNative);
      const m = performance.matrix.elements, divisor=m[15];
      performance.matrix.multiplyScalar(1/divisor);
      m[3]=m[7]=m[11]=0;
      performance.matrixWorldNeedsUpdate=true;
    },
    render(seconds) {
      if (orbit.parent !== performance) performance.add(orbit);
      renderer.shadowMap.enabled = true;
      lighting.update(orbit, camera, spotlightMode);
      lighting.update(entrance.hand, camera, spotlightMode);
      if (!spotlightMode) {
        // The white studio renders directly. Neither its camera nor its reflections use the smoke pass.
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);
        return;
      }
      renderer.setRenderTarget(target);
      renderer.render(scene,camera);
      const initialCapture = !Number.isFinite(lastProbe);
      updateProbe(seconds);
      if (initialCapture) {
        // The very first visible frame also uses the freshly captured reflections.
        renderer.shadowMap.autoUpdate = false;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        renderer.shadowMap.autoUpdate = true;
      }
      fog.render(target.texture,target.depthTexture,seconds,set.floor.position.y);
    },
    editor(studioScene,studioCamera) {
      if (orbit.parent !== studioScene) studioScene.add(orbit);
      lighting.update(orbit,studioCamera,false);
      renderer.shadowMap.enabled=false;
      renderer.setRenderTarget(null);
    },
    hits(x,y) {
      // Retain the materials' alpha masks. Sample just the clicked pixel with
      // the same perspective, excluding the lamp, floor, smoke and lettering.
      pickCamera.copy(camera);
      pickCamera.setViewOffset(size.x,size.y,x,size.y-1-y,1,1);
      const background=scene.background;
      scene.background=null;
      set.floor.visible=set.fixture.visible=letters.visible=cordRig.visible=entrance.object.visible=false;
      renderer.shadowMap.autoUpdate=false;
      renderer.setRenderTarget(pickTarget);
      renderer.render(scene,pickCamera);
      renderer.readRenderTargetPixels(pickTarget,0,0,1,1,pixel);
      renderer.setRenderTarget(null);
      scene.background=background;
      set.floor.visible=set.fixture.visible=letters.visible=cordRig.visible=entrance.object.visible=true;
      renderer.shadowMap.autoUpdate=true;
      return pixel[3] > 16;
    },
    dispose() {
      for (const material of stickerIds) material.dispose();
      entrance.dispose();
      studioKey.shadow.dispose();
      cordRig.clear(); studioReflection.dispose();
      set.dispose(); fog.dispose(); target.dispose(); cube.dispose(); probeSurface.dispose(); pickTarget.dispose();
      letters.geometry.dispose(); letters.material.dispose();
    },
  };
}

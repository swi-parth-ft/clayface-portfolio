import * as T from "./runtime/Web/vendor/three.js";
import { cornerLayout } from "./stage-framing.js";

// Milliseconds and relative output of a starting fluorescent tube.
const starterCurve = [
  // Weak initial sputter, followed by a failed strike.
  [0, 0], [80, .015], [100, .16], [135, .03], [188, .01],
  [210, .45], [245, .19], [270, .31], [310, .025], [510, .01],
  // A stronger burst nearly holds. The residual glow fades during the pause.
  [545, .78], [595, .64], [625, .12], [688, .10], [712, .86],
  [760, .61], [795, .72], [842, .37], [890, .52], [955, .08],
  [1030, .015], [1290, .005],
  // The arc catches, flutters and runs bright before one last dropout.
  [1330, .22], [1380, .11], [1410, .92], [1500, .82], [1540, .31],
  [1580, .69], [1610, .42], [1650, .85], [1720, .75], [1790, .94],
  [1940, .9], [2040, .95], [2080, .14], [2160, .055],
  // Final strike and settling afterglow.
  [2200, .98], [2270, .89], [2310, .55], [2360, .82], [2410, .75], [2500, 1],
];

function starterStrikes() {
  return starterCurve.map(([ms, power], i) => {
    if (i === 0 || i === starterCurve.length - 1) return [ms, power];
    // Jitter each strike inside its neighbors so every pull keeps the exact duration.
    const gap = Math.min(ms - starterCurve[i - 1][0], starterCurve[i + 1][0] - ms);
    const time = ms + (Math.random() - .5) * .5 * gap;
    const variation = .36 * (Math.random() - .5) * power * (1 - power);
    return [time, power + variation];
  });
}

export function createWallEngraving(wall, geometry, spill) {
  // Replace the backdrop's upper quad with four faces surrounding the carved surface.
  // Removing the original face leaves the recessed strokes open to the scene.
  wall.geometry.setDrawRange(6, wall.geometry.index.count - 6);
  const border = new T.BufferGeometry();
  const corners = new T.Float32BufferAttribute(new Float32Array(8 * 3), 3);
  border.setAttribute("position", corners);
  border.setAttribute("cavity", new T.Float32BufferAttribute(new Float32Array(8), 1));
  const indices = [];
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    indices.push(i, next, 4 + next, i, 4 + next, 4 + i);
  }
  border.setIndex(indices);
  const paint = new T.MeshStandardMaterial({roughness: wall.material.roughness});
  const surround = new T.Mesh(border, paint);
  surround.receiveShadow = true;
  wall.add(surround);

  // Cavity depth attenuates the wall's indirect light and studio fill. Direct
  // light still strikes the actual sloped cuts and casts shadows across them.
  const cavity = geometry.getAttribute("cavity");
  const uv = new T.Float32BufferAttribute(new Float32Array(2 * cavity.count), 2);
  for (let i = 0; i < cavity.count; i++) uv.setXY(i, .25 + .5 * cavity.getX(i), .5);
  geometry.setAttribute("uv", uv);
  geometry.computeBoundingBox();
  const bounds = geometry.boundingBox;
  const occlusion = new T.DataTexture(new Uint8Array([255, 255, 255, 255, 78, 78, 78, 255]), 2, 1);
  occlusion.minFilter = occlusion.magFilter = T.LinearFilter;
  occlusion.needsUpdate = true;
  const finish = new T.MeshStandardMaterial({
    roughness: paint.roughness, aoMap: occlusion, emissiveMap: occlusion,
    shadowSide: T.FrontSide,
  });
  const carving = new T.Mesh(geometry, finish);
  carving.name = "iOS Developer";
  carving.castShadow = carving.receiveShadow = true;
  wall.add(carving);

  // The liner sits at the bottom of each groove. Its measured outline also
  // drives the short-range light scattered onto the adjoining plaster.
  const lampColor = new T.Color(0xffffff);
  const lamp = {
    engravingOn: {value: 0}, engravingPower: {value: 0}, engravingOrigin: {value: new T.Vector3(0, 0, 1)},
    engravingSpill: {value: spill}, engravingTint: {value: lampColor},
    engravingPlaster: {value: new T.Color(0x73777b)},
  };
  function lightGrooves(shader) {
    Object.assign(shader.uniforms, lamp);
    shader.vertexShader = `
      attribute float cavity;
      uniform vec3 engravingOrigin;
      varying float grooveDepth;
      varying vec2 glowUV;
    ` + shader.vertexShader.replace("#include <begin_vertex>", `
      #include <begin_vertex>
      grooveDepth = cavity;
      vec2 wallPoint = (modelMatrix * vec4(transformed, 1.)).xy;
      vec2 p = (wallPoint - engravingOrigin.xy) / engravingOrigin.z;
      glowUV = (p + vec2(.60, .19375)) / vec2(1.20, .3875);
    `);
    shader.fragmentShader = `
      uniform float engravingOn;
      uniform float engravingPower;
      uniform sampler2D engravingSpill;
      uniform vec3 engravingTint;
      uniform vec3 engravingPlaster;
      varying float grooveDepth;
      varying vec2 glowUV;
    ` + shader.fragmentShader.replace("#include <color_fragment>", `
      #include <color_fragment>
      diffuseColor.rgb = mix(diffuseColor.rgb, engravingPlaster, engravingOn * grooveDepth);
    `).replace("#include <emissivemap_fragment>", `
      #include <emissivemap_fragment>
      if (engravingOn > 0.) {
        float liner = smoothstep(.22, .80, grooveDepth);
        float spillLight = texture2D(engravingSpill, glowUV).r;
        totalEmissiveRadiance += engravingTint * (engravingPower * (2.5 * liner + .18 * spillLight));
      }
    `);
  }
  paint.onBeforeCompile = finish.onBeforeCompile = lightGrooves;

  // Two recessed sources approximate the sign's illumination of nearby 3D objects.
  // The soft spill on the wall is baked from the individual letter shapes.
  const lamps = [-.25, .25].map(x => {
    const light = new T.PointLight(lampColor, 0);
    light.position.set(x, 0, -.065);
    carving.add(light);
    return light;
  });
  const wallPoint = new T.Vector3();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let ignition = null, ignitionStart = 0, nextStrike = 1;
  function setPower(power) {
    lamp.engravingPower.value = power;
    for (const light of lamps) light.intensity = power * .018 * lamp.engravingOrigin.value.z ** 2;
  }
  function updateLight() {
    if (!ignition) return;
    const age = performance.now() - ignitionStart;
    if (reducedMotion.matches || age >= ignition.at(-1)[0]) {
      ignition = null;
      setPower(1);
      return;
    }
    while (age > ignition[nextStrike][0]) nextStrike++;
    const [start, from] = ignition[nextStrike - 1], [end, to] = ignition[nextStrike];
    setPower(T.MathUtils.lerp(from, to, T.MathUtils.smoothstep(age, start, end)));
  }
  return {
    updateLight,
    get igniting() { return ignition !== null; },
    setPaint(dark, switching) {
      lamp.engravingOn.value = Number(dark);
      // Previewing the alternate material during shader warmup leaves an
      // in-flight switch on its original clock.
      if (switching) {
        ignition = dark && !reducedMotion.matches ? starterStrikes() : null;
        ignitionStart = performance.now();
        nextStrike = 1;
      }
      if (dark && ignition) updateLight();
      else setPower(Number(dark));
      paint.color.fromBufferAttribute(wall.geometry.getAttribute("color"), 0);
      paint.emissive.copy(wall.material.emissive);
      finish.color.copy(paint.color);
      finish.emissive.copy(paint.emissive);
    },
    layout(camera, width, height) {
      const { signWidth: pixels, signRight: right, signY: y } = cornerLayout(width, height);
      function pointAt(x) {
        wallPoint.set(2 * x / width - 1, 1 - 2 * y / height, 0).unproject(camera).sub(camera.position);
        return wallPoint.multiplyScalar((wall.position.z - camera.position.z) / wallPoint.z).add(camera.position);
      }
      const left = pointAt(right - pixels).x;
      const edge = pointAt(right);
      const scale = (edge.x - left) / (bounds.max.x - bounds.min.x);
      carving.scale.setScalar(scale);
      carving.position.set(left - bounds.min.x * scale, edge.y, 0);
      lamp.engravingOrigin.value.set(carving.position.x, carving.position.y, scale);
      for (const light of lamps) {
        light.intensity = lamp.engravingPower.value * .018 * scale * scale;
        light.distance = 1.4 * scale;
      }
      const bottom = edge.y + scale * bounds.min.y, top = edge.y + scale * bounds.max.y;
      const face = wall.geometry.getAttribute("position");
      const outerLeft = face.getX(0), outerRight = face.getX(1);
      const outerTop = face.getY(0), outerBottom = face.getY(2);
      corners.setXYZ(0, outerLeft, outerBottom, 0);
      corners.setXYZ(1, outerRight, outerBottom, 0);
      corners.setXYZ(2, outerRight, outerTop, 0);
      corners.setXYZ(3, outerLeft, outerTop, 0);
      corners.setXYZ(4, left, bottom, 0);
      corners.setXYZ(5, edge.x, bottom, 0);
      corners.setXYZ(6, edge.x, top, 0);
      corners.setXYZ(7, left, top, 0);
      corners.needsUpdate = true;
      border.computeVertexNormals();
      border.computeBoundingSphere();
    },
    dispose() {
      border.dispose();
      paint.dispose();
      geometry.dispose();
      finish.dispose();
      occlusion.dispose();
      spill.dispose();
      for (const light of lamps) light.dispose();
    },
  };
}

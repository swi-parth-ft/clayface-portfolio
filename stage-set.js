import * as T from "./runtime/Web/vendor/three.js";

const defaults = {
  x: .05, y: 1.6, z: 7,
  yaw: 0, tilt: 15,
  intensity: 120, angle: 16.5, penumbra: .57, distance: 20,
  red: 224, green: 241, blue: 255,
  shadow: .54, fill: .7,
};

export function createStageSet(scene) {
  const stage = new T.Group();
  stage.name = "Spotlight stage";
  scene.add(stage);

  const floor = new T.Mesh(
    new T.PlaneGeometry(100, 100),
    new T.MeshStandardMaterial({
      color: 0x9fa9b0, roughness: .58, metalness: 0, envMapIntensity: .16,
    }),
  );
  floor.name = "Studio floor";
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  stage.add(floor);

  const spotlight = new T.SpotLight();
  spotlight.name = "Overhead spotlight";
  spotlight.userData.apertureRadius = .19;
  spotlight.castShadow = true;
  spotlight.shadow.mapSize.set(1024, 1024);
  spotlight.shadow.camera.near = .10;
  spotlight.shadow.bias = -.00015;
  spotlight.shadow.normalBias = .002;
  scene.add(spotlight, spotlight.target);

  // A dim bounce from the front lights vertical surfaces and leaves the unlit floor dark.
  const bounce = new T.DirectionalLight(0xf1f6ff, defaults.fill);
  bounce.castShadow = true;
  bounce.shadow.mapSize.set(1024, 1024);
  Object.assign(bounce.shadow.camera, {left: -3, right: 3, top: 3, bottom: -3, near: .1, far: 9});
  bounce.shadow.camera.updateProjectionMatrix();
  bounce.shadow.normalBias = .006;
  bounce.shadow.bias = -.0003;
  const sky = new T.HemisphereLight(0x9caec7, 0x343842, .055);
  scene.add(bounce, sky);
  let dark = true;

  const fixture = new T.Group();
  fixture.name = "Overhead lamp";
  // An open retaining bezel lets the frosted diffuser remain visible when the
  // crossed beam aims away from the viewer. The rim and diffuser share its axis.
  const rimProfile = [
    [.187, -.004], [.199, -.004], [.203, .008], [.202, .032],
    [.195, .042], [.186, .039], [.184, .023], [.187, -.004],
  ].map(([radius, height]) => new T.Vector2(radius, height));
  const baffle = new T.Mesh(
    new T.LatheGeometry(rimProfile, 64),
    new T.MeshStandardMaterial({color: 0x11151a, metalness: .58, roughness: .43}),
  );
  fixture.add(baffle);

  // The lens is scene geometry. Its radiance can be captured by an environment probe.
  const lens = new T.Mesh(
    new T.SphereGeometry(.19, 64, 24),
    new T.MeshBasicMaterial({color: new T.Color(5.8, 6.8, 8), toneMapped: false}),
  );
  lens.name = "Spotlight aperture";
  lens.scale.y = .15;
  fixture.add(lens);
  stage.add(fixture);

  // The diffuser radiance above was calibrated with a 39 cd, pale-blue lamp.
  const referenceIntensity = 39;
  const referenceColor = new T.Color(0xe0efff);
  const diffuserGain = lens.material.color.clone();
  diffuserGain.r /= referenceColor.r;
  diffuserGain.g /= referenceColor.g;
  diffuserGain.b /= referenceColor.b;
  const axis = new T.Vector3();
  const downward = new T.Vector3(0, -1, 0);

  function applyLightSettings(values) {
    const yaw = T.MathUtils.degToRad(values.yaw), tilt = T.MathUtils.degToRad(values.tilt);
    axis.set(Math.sin(yaw) * Math.cos(tilt), -Math.sin(tilt), -Math.cos(yaw) * Math.cos(tilt));
    spotlight.position.set(values.x, values.y, values.z);
    spotlight.target.position.copy(spotlight.position).add(axis);
    spotlight.color.setRGB(values.red / 255, values.green / 255, values.blue / 255, T.SRGBColorSpace);
    spotlight.intensity = dark ? values.intensity : 0;
    spotlight.angle = T.MathUtils.degToRad(values.angle);
    spotlight.penumbra = values.penumbra;
    spotlight.distance = values.distance;
    spotlight.shadow.intensity = values.shadow;
    spotlight.shadow.camera.far = values.distance || 35;
    spotlight.shadow.camera.updateProjectionMatrix();
    spotlight.shadow.needsUpdate = dark;

    bounce.intensity = dark ? values.fill : 1.3;

    lens.material.color.copy(spotlight.color).multiply(diffuserGain).multiplyScalar(values.intensity / referenceIntensity);
    // Place the diffuser just behind the optical origin and point it along the beam.
    fixture.position.copy(spotlight.position).addScaledVector(axis, -.025);
    fixture.quaternion.setFromUnitVectors(downward, axis);
    stage.updateMatrixWorld(true);
  }

  function setFloorBelow(bottomY) {
    floor.position.y = bottomY - .25;
  }

  // Keep a single light rig in both themes so switching only updates uniforms.
  // Only the lit key needs to draw a shadow map in each theme.
  function setTheme(useDark, values) {
    dark = useDark;
    stage.visible = dark;
    spotlight.shadow.autoUpdate = dark;
    bounce.shadow.autoUpdate = bounce.shadow.needsUpdate = !dark;
    bounce.shadow.intensity = dark ? 0 : .55;
    if (dark) bounce.position.set(1.1, .06, 3);
    else bounce.position.set(-1.2, 2.1, 3);
    bounce.color.setHex(dark ? 0xf1f6ff : 0xffffff);
    sky.color.setHex(dark ? 0x9caec7 : 0xffffff);
    sky.groundColor.setHex(dark ? 0x343842 : 0xdecec0);
    sky.intensity = dark ? .055 : .8;
    applyLightSettings(values);
  }

  setTheme(true, defaults);
  setFloorBelow(-1.2);

  function dispose() {
    stage.removeFromParent();
    scene.remove(spotlight, spotlight.target, bounce, sky);
    spotlight.shadow.dispose();
    bounce.shadow.dispose();
    for (const mesh of [floor, baffle, lens]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
  return {spotlight, floor, fixture, setFloorBelow, setTheme, defaults, applyLightSettings, dispose};
}

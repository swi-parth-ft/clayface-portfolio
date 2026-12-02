import * as T from "./runtime/Web/vendor/three.js";
import { handSkinColor, loadTrack, makeHand } from "./runtime/Web/stage.js";

// The kit holds this open-palm pose halfway through its talk-to-the-hand clip.
export async function createEntranceHand(store, lib, root, look) {
  const clip = await loadTrack(new URL("stages/headAndHands-talk_to_the_hand.json.gz", root));
  const pose = clip.frames[Math.floor(clip.frames.length / 2)].hands[0];
  const descriptor = lib["Luma-Bzls-hands-continuous.lumahands"][pose.side];
  const surfaces = lib.LumaContinuousHandSurfaces[clip.handID][pose.side === 0 ? "R" : "L"];
  const hand = await makeHand(store, descriptor, surfaces, [pose.surface.track],
    handSkinColor(lib, look), pose.weights.some(weight => weight > 0));
  hand.update(pose);

  // Rotate the measured palm plane onto the wall, leaving the original fingers,
  // nails and fitted surface intact. Put the pivot at the middle of the palm.
  const mesh = hand.mesh;
  const geometry = mesh.geometry;
  geometry.rotateX(-.21);
  geometry.rotateY(.047);
  geometry.computeBoundingBox();
  const {min, max} = geometry.boundingBox;
  const scale = .55 / (max.y - min.y);
  geometry.translate(-T.MathUtils.lerp(min.x, max.x, .58), -T.MathUtils.lerp(min.y, max.y, .34), -min.z);
  geometry.scale(scale, scale, scale);
  geometry.computeVertexNormals();
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.name = "Clayfaces open hand";
  const object = new T.Group();
  object.add(mesh);
  return {
    object,
    dispose() {
      object.removeFromParent();
      geometry.dispose();
      mesh.material.dispose();
    },
  };
}

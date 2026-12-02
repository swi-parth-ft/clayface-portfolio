import * as T from "./runtime/Web/vendor/three.js";
import { loadSceneGeometry } from "./scene-geometry.js";

export async function createGreeting() {
  const geometry = await loadSceneGeometry("greeting-geometry.json.gz");
  geometry.center();
  geometry.computeVertexNormals();
  const material = new T.MeshPhysicalMaterial({
    roughness: .28, metalness: 0, clearcoat: .45, clearcoatRoughness: .19,
  });
  const letters = new T.Mesh(geometry, material);
  letters.name = "hello, I'm Parth";
  letters.rotation.set(.24, -.19, .024);
  letters.castShadow = letters.receiveShadow = true;
  return letters;
}

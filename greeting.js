import * as T from "./runtime/Web/vendor/three.js";
import { loadSceneGeometry } from "./scene-geometry.js";
import { writingProgress } from "./writing-time.js";

export async function createGreeting() {
  const geometry = await loadSceneGeometry("macintosh-greeting.json.gz");
  geometry.center();
  geometry.computeVertexNormals();
  const material = new T.MeshPhysicalMaterial({
    roughness: .28, metalness: 0, clearcoat: .45, clearcoatRoughness: .19,
  });
  const pen = {value: -1};
  // Both the lit surface and its shadow follow the same baked pen trajectory.
  const depth = new T.MeshDepthMaterial({depthPacking: T.RGBADepthPacking});
  for (const pass of [material, depth]) {
    pass.onBeforeCompile = shader => {
      shader.uniforms.penProgress = pen;
      shader.vertexShader = "attribute float strokeTime;\nvarying float vStrokeTime;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvStrokeTime = strokeTime;");
      shader.fragmentShader = "uniform float penProgress;\nvarying float vStrokeTime;\n" +
        shader.fragmentShader.replace("#include <alphatest_fragment>",
          "#include <alphatest_fragment>\nif (vStrokeTime > penProgress) discard;");
    };
  }
  const letters = new T.Mesh(geometry, material);
  letters.customDepthMaterial = depth;
  letters.name = "hello, I'm Parth";
  letters.rotation.set(.24, -.19, .024);
  letters.castShadow = letters.receiveShadow = true;
  return {
    letters,
    updateWriting(seconds, reduceMotion) {
      if (pen.value === 1) return;
      const progress = reduceMotion ? 1 : writingProgress(seconds);
      pen.value = progress === 0 ? -1 : progress;
    },
  };
}

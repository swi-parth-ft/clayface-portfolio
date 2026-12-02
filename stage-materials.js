// Preserve the kit's measured pigments, eye textures and animation shaders while
// lighting their final linear albedo with the same spotlight as the stage.
import * as T from "./runtime/Web/vendor/three.js";

const lightVertex = `
#include <common>
#include <shadowmap_pars_vertex>
varying vec3 stageViewPosition;
varying vec3 stageViewNormal;
`;

const lightFragment = `
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
uniform bool stageLighting;
varying vec3 stageViewPosition;
varying vec3 stageViewNormal;
#ifdef STAGE_REFLECTIONS
uniform samplerCube stageEnvironment;
#endif

vec3 shadeClay(vec3 pigment, float polish) {
  if (!stageLighting) return pigment;
  vec3 N = normalize(stageViewNormal);
  if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(-stageViewPosition);
  vec3 irradiance = ambientLightColor;
  #if NUM_HEMI_LIGHTS > 0
    #pragma unroll_loop_start
    for (int i = 0; i < NUM_HEMI_LIGHTS; i++) {
      irradiance += getHemisphereLightIrradiance(hemisphereLights[i], N);
    }
    #pragma unroll_loop_end
  #endif
  #if NUM_DIR_LIGHTS > 0
    #pragma unroll_loop_start
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
      irradiance += directionalLights[i].color * saturate(dot(N, directionalLights[i].direction));
    }
    #pragma unroll_loop_end
  #endif
  #if NUM_POINT_LIGHTS > 0
    IncidentLight localLight;
    #pragma unroll_loop_start
    for (int i = 0; i < NUM_POINT_LIGHTS; i++) {
      getPointLightInfo(pointLights[i], stageViewPosition, localLight);
      irradiance += localLight.color * saturate(dot(N, localLight.direction));
    }
    #pragma unroll_loop_end
  #endif
  vec3 radiance = pigment * irradiance * RECIPROCAL_PI;
  #if NUM_SPOT_LIGHTS > 0
    IncidentLight beam;
    getSpotLightInfo(spotLights[0], stageViewPosition, beam);
    float visibility = 1.0;
    #if defined(USE_SHADOWMAP) && NUM_SPOT_LIGHT_SHADOWS > 0
      SpotLightShadow shadow = spotLightShadows[0];
      visibility = getShadow(spotShadowMap[0], shadow.shadowMapSize, shadow.shadowIntensity,
        shadow.shadowBias, shadow.shadowRadius, vSpotLightCoord[0]);
    #endif
    float NoL = saturate(dot(N, beam.direction));
    vec3 H = normalize(V + beam.direction);
    float exponent = mix(24.0, 115.0, polish);
    float highlight = (exponent + 2.0) / (8.0 * PI) * pow(saturate(dot(N, H)), exponent);
    vec3 diffuse = pigment * RECIPROCAL_PI;
    vec3 specular = vec3(mix(.018, .05, polish) * highlight);
    radiance += (diffuse + specular) * (visibility * NoL) * beam.color;
  #endif
  #ifdef STAGE_REFLECTIONS
    vec3 worldReflection = inverseTransformDirection(reflect(-V, N), viewMatrix);
    float fresnel = .035 + .965 * pow(1.0 - saturate(dot(N, V)), 5.0);
    radiance += textureCube(stageEnvironment, worldReflection).rgb * fresnel * mix(.12, .78, polish);
  #endif
  return radiance;
}
`;

function addSurfaceLighting(material, point, polish, uniforms, useEnvironment) {
  material.lights = true;
  Object.assign(material.uniforms, T.UniformsUtils.clone(T.UniformsLib.lights), uniforms);
  if (useEnvironment) material.defines.STAGE_REFLECTIONS = 1;
  const projection = "gl_Position=projectionMatrix*modelViewMatrix*vec4(" + point + ",1.);";
  const lightingPosition = `
    vec4 worldPosition = modelMatrix * vec4(${point}, 1.0);
    vec4 mvPosition = modelViewMatrix * vec4(${point}, 1.0);
    vec3 transformedNormal = normalMatrix * normal;
    stageViewPosition = mvPosition.xyz;
    stageViewNormal = transformedNormal;
    #include <shadowmap_vertex>
    gl_Position = projectionMatrix * mvPosition;
  `;
  material.vertexShader = lightVertex + material.vertexShader.replace(projection, lightingPosition);
  material.fragmentShader = lightFragment + material.fragmentShader.replace(
    "#include <colorspace_fragment>",
    "gl_FragColor.rgb = shadeClay(gl_FragColor.rgb, " + polish + ");\n#include <colorspace_fragment>"
  );
  material.needsUpdate = true;
}

// Hands carry animated per-vertex color, including the SDK's contact shading.
function handSurface() {
  return new T.ShaderMaterial({
    side: T.DoubleSide, vertexColors: true,
    vertexShader: `varying vec3 pigment;
      void main(){pigment=color;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec3 pigment;
      void main(){gl_FragColor=vec4(pigment,1.);
      #include <colorspace_fragment>
      }`,
  });
}

function depthForClay(mesh) {
  const source = mesh.material;
  const depth = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, side: T.DoubleSide });
  depth.onBeforeCompile = shader => {
    shader.uniforms.fracture = source.uniforms.fracture;
    shader.uniforms.skull = source.uniforms.skull;
    // Match the kit's animated lid fade, nearly transparent eyewear and
    // fracture vertex offsets when drawing into the lamp's depth texture.
    const deform = source.vertexShader.match(/if\(fracture>0\.\)\{float unit=.*?\}\s*frontDepth=/s);
    shader.vertexShader = "uniform float fracture;uniform vec2 skull; attribute vec4 pigment; attribute vec3 lidCoord; varying float castOpacity;\n" +
      shader.vertexShader.replace("#include <begin_vertex>", `
        #include <begin_vertex>
        vec3 point = transformed;
        ${deform ? deform[0].replace(/\s*frontDepth=$/,"") : ""}
        transformed = point;
        castOpacity = pigment.a * (1.0 + min(0.0, lidCoord.z));
      `);
    shader.fragmentShader = "varying float castOpacity;\n" +
      shader.fragmentShader.replace("#include <alphatest_fragment>",
        "#include <alphatest_fragment>\nif (castOpacity < 0.5) discard;");
  };
  source.addEventListener("dispose", () => depth.dispose());
  return depth;
}

// The kit deforms packed XYZ buffers every frame. Accumulate triangle areas
// directly into those buffers to keep smooth, area-weighted lighting responsive.
function updateNormals(geometry) {
  const position = geometry.attributes.position;
  if (!geometry.index || position.itemSize !== 3 || position.isInterleavedBufferAttribute) {
    geometry.computeVertexNormals();
    return;
  }
  const points = position.array, indices = geometry.index.array;
  let normal = geometry.attributes.normal;
  if (!normal) {
    normal = new T.BufferAttribute(new Float32Array(points.length), 3);
    geometry.setAttribute("normal", normal);
  }
  const values = normal.array;
  values.fill(0);
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
    const abX = points[b] - points[a], abY = points[b + 1] - points[a + 1], abZ = points[b + 2] - points[a + 2];
    const acX = points[c] - points[a], acY = points[c + 1] - points[a + 1], acZ = points[c + 2] - points[a + 2];
    const x = abY * acZ - abZ * acY, y = abZ * acX - abX * acZ, z = abX * acY - abY * acX;
    values[a] += x; values[a + 1] += y; values[a + 2] += z;
    values[b] += x; values[b + 1] += y; values[b + 2] += z;
    values[c] += x; values[c + 1] += y; values[c + 2] += z;
  }
  for (let i = 0; i < values.length; i += 3) {
    const x = values[i], y = values[i + 1], z = values[i + 2];
    const length = Math.sqrt(x * x + y * y + z * z) || 1;
    values[i] = x / length; values[i + 1] = y / length; values[i + 2] = z / length;
  }
  normal.needsUpdate = true;
}

export function createStageMaterials(spotlight, reflectionTexture = null) {
  const uniforms = {
    stageLighting: { value: false },
    stageEnvironment: { value: reflectionTexture },
  };
  const prepared = new WeakSet();
  const normalVersion = new WeakMap();

  return {
    setEnvironment(texture) { uniforms.stageEnvironment.value = texture; },
    update(root, camera, enabled = true) {
      // Three supplies the light position, cone, falloff and shadow map in the
      // drawing camera's view space, including during offscreen passes.
      uniforms.stageLighting.value = enabled && spotlight.visible;
      root.traverse(mesh => {
        if (!mesh.isMesh) return;
        if (!prepared.has(mesh)) {
          const material = mesh.material;
          const skin = !!material.uniforms?.eyeMap;
          const artwork = !!material.uniforms?.image;
          if (skin) {
            mesh.customDepthMaterial = depthForClay(mesh);
            addSurfaceLighting(material, "point", "(eye.x >= 0.0 || c.a < .85 ? 1.0 : .12)", uniforms, reflectionTexture);
          } else if (artwork) {
            addSurfaceLighting(material, "p", ".03", uniforms, reflectionTexture);
          } else if (material.isMeshBasicMaterial && material.vertexColors) {
            mesh.material = handSurface();
            material.dispose();
            addSurfaceLighting(mesh.material, "position", ".15", uniforms, reflectionTexture);
          }
          // Sticker artwork uses alpha-painted camera-facing quads; the solid
          // anatomical parts and actual 3D props cast geometry shadows.
          mesh.castShadow = !artwork;
          mesh.receiveShadow = true;
          // Both themes share one shader. Upload its normal attribute alongside
          // the rest of the mesh, including when starting in the unlit theme.
          if (!mesh.geometry.attributes.normal) updateNormals(mesh.geometry);
          normalVersion.set(mesh.geometry, mesh.geometry.attributes.position.version);
          prepared.add(mesh);
        }
        if (!enabled || !mesh.visible) return;
        const geometry = mesh.geometry;
        const position = geometry.attributes.position;
        if (normalVersion.get(geometry) !== position.version) {
          updateNormals(geometry);
          normalVersion.set(geometry, position.version);
        }
      });
    },
  };
}

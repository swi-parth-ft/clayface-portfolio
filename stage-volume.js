// Single-scattering integration in the stage's world coordinates. Every camera ray
// stops at the depth written by the head, lettering, emitter, or floor.
import * as T from "./runtime/Web/vendor/three.js";

const vertex = `
  varying vec2 pointUV;
  void main() {
    pointUV = position.xy * .5 + .5;
    gl_Position = vec4(position.xy, 0., 1.);
  }
`;

const scatter = `
  varying vec2 pointUV;
  uniform sampler2D sceneDepth;
  uniform highp sampler3D densityField;
  uniform mat4 worldFromClip, shadowFromWorld;
  uniform vec3 eye, source, axis, radiance;
  uniform vec3 fillDirection, fillRadiance, skyRadiance;
  uniform float wallZ;
  uniform vec2 cone;
  uniform float span, floorHeight, clockTime, lightReach, lightDecay, apertureRadius;
  uniform float mediumDensity, shadowStrength;
  uniform vec3 smokeCenter;
  uniform float smokeWidth;
  #ifdef SHADOW_COMPARE
    uniform highp sampler2DShadow lightDepth;
  #elif defined(SHADOW_RAW)
    uniform sampler2D lightDepth;
  #endif

  vec3 worldAt(vec2 uv, float depth) {
    vec4 p = worldFromClip * vec4(uv * 2. - 1., depth * 2. - 1., 1.);
    return p.xyz / p.w;
  }

  float visibility(vec3 p) {
    #if defined(SHADOW_COMPARE) || defined(SHADOW_RAW)
      vec4 sc = shadowFromWorld * vec4(p, 1.);
      vec3 coord = sc.xyz / sc.w;
      if (sc.w <= 0. || any(lessThan(coord, vec3(0.))) || any(greaterThan(coord, vec3(1.)))) return 1.;
      coord.z -= .00045;
      #ifdef SHADOW_COMPARE
        return texture(lightDepth, coord);
      #else
        return step(coord.z, texture2D(lightDepth, coord.xy).r);
      #endif
    #else
      return 1.;
    #endif
  }

  float turbulence(vec3 q) {
    // Broad billows and drifting folds sampled continuously through the volume.
    vec3 drift = vec3(.57, .12, -.23) * clockTime;
    vec3 warp = texture(densityField, (q * 2.7 - drift * .28) / 32.).rgb - .5;
    float billow = texture(densityField, (q * 8.2 + 2.5 * warp - drift) / 32.).r;
    float detail = texture(densityField, (q * 17. + 2. * warp - drift * .65) / 32.).g;
    return smoothstep(.18, .79, billow * .72 + detail * .28);
  }

  // Intersect the finite ray with the forward half of the spotlight cone.
  // Concentrate samples there even where the beam is only a few pixels wide.
  vec2 throughCone(vec3 ray, float first, float last) {
    float tanOuter = sqrt(max(0.,1.-cone.y*cone.y)) / max(cone.y,.001);
    // The cone tangent to the outer edge of the circular emitting lens.
    vec3 apex = source - axis * apertureRadius / max(tanOuter,.001);
    vec3 delta = eye - apex;
    float m = dot(ray,axis), k = dot(delta,axis), c2 = cone.y * cone.y;
    float a = m*m-c2, b = m*k-c2*dot(ray,delta), c = k*k-c2*dot(delta,delta);
    float lower = first, upper = last;
    if (abs(m) > .00001) {
      if (m > 0.) lower = max(lower,-k/m);
      else upper = min(upper,-k/m);
    } else if (k < 0.) return vec2(last);
    if (abs(a) < .00001) {
      if (abs(b) < .00001) { if (c < 0.) return vec2(last); }
      else if (b > 0.) lower = max(lower,-c/(2.*b));
      else upper = min(upper,-c/(2.*b));
    } else {
      float disc = b*b-a*c;
      if (disc < 0.) { if (a<0.) return vec2(last); }
      else {
        float root = sqrt(disc);
        float t0 = (-b-root)/a, t1 = (-b+root)/a;
        if (a < 0.) {
          lower = max(lower,min(t0,t1)); upper = min(upper,max(t0,t1));
        } else if (m>0.) lower = max(lower,max(t0,t1));
        else upper = min(upper,min(t0,t1));
      }
    }
    return upper > lower ? vec2(lower,upper) : vec2(last);
  }

  float scatteringPhase(float cosine) {
    const float g = .25;
    return .07957747 * (1.-g*g) / pow(1.+g*g-2.*g*cosine,1.5);
  }

  vec4 integrate(vec2 uv) {
    if (mediumDensity <= 0.) return vec4(0.,0.,0.,1.);
    vec3 hit = worldAt(uv, texture2D(sceneDepth, uv).r);
    vec3 ray = normalize(hit - eye);
    float limit = length(hit - eye);
    // A horizontal or upturned lamp has a finite beam and no floor bounce.
    float groundDistance = axis.y < -.0001 ? (floorHeight-source.y)/axis.y : -1.;
    bool reachesFloor = groundDistance > 0. && groundDistance < lightReach;
    vec3 end = source + axis * (reachesFloor ? groundDistance : lightReach);
    float tangent = sqrt(1.-cone.y*cone.y) / max(.01,cone.y);
    float radius = max(1.06*span, tangent*distance(source,end)) + apertureRadius;
    float wallDistance = axis.z < -.0001 ? (wallZ-source.z)/axis.z : -1.;
    bool reachesWall = wallDistance > 0. && wallDistance < lightReach &&
      (!reachesFloor || wallDistance < groundDistance);
    vec3 bouncePoint = reachesWall ? source + axis * wallDistance : end;
    float incidence = reachesWall ? -axis.z : max(0.,-axis.y);
    float bounce = (reachesWall || reachesFloor)
      ? .24 * incidence / pow(max(.25, distance(source,bouncePoint)), lightDecay) : 0.;
    vec3 minimum = min(end,source) - vec3(radius);
    vec3 maximum = max(end,source) + vec3(radius);
    minimum.y = max(floorHeight, minimum.y);
    // For a downward cone every ray travels below the aperture.
    if (axis.y < -sqrt(1.-cone.y*cone.y)) maximum.y = source.y+apertureRadius;
    // Room fill still lights the bank when it is moved outside the spotlight.
    vec3 center = smokeCenter + vec3(0.,floorHeight,0.);
    vec3 extent = span * vec3(1.45*smokeWidth, .65, 1.1);
    minimum = min(minimum, vec3(center.x-extent.x, floorHeight, center.z-extent.z));
    maximum = max(maximum, center + extent);
    vec3 invRay = 1. / (sign(ray + vec3(1.e-10)) * max(abs(ray), vec3(1.e-7)));
    vec3 t0 = (minimum - eye) * invRay, t1 = (maximum - eye) * invRay;
    vec3 nearT = min(t0,t1), farT = max(t0,t1);
    float first = max(0., max(nearT.x, max(nearT.y, nearT.z)));
    float last = min(limit, min(farT.x, min(farT.y, farT.z)));
    if (last <= first) return vec4(0.,0.,0.,1.);

    const int steps = 44;
    vec2 beamRange = throughCone(ray,first,last);
    float beamLength = beamRange.y-beamRange.x;
    float reserved = beamLength>0. ? 11. : 0.;
    float freeSteps = float(steps)-reserved;
    float before = floor(freeSteps * (beamRange.x-first)/(last-first));
    float within = floor(freeSteps * beamLength/(last-first)) + reserved;
    float after = float(steps)-before-within;
    // A static substep offset breaks coherent bands without temporal flicker.
    float fraction = .18 + .64 * fract(52.9829189 * fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
    float transmission = 1.;
    vec3 light = vec3(0.);
    vec3 fillScatter = fillRadiance * scatteringPhase(dot(fillDirection,-ray));
    for (int i=0; i<steps; ++i) {
      float start, stride, index;
      float sampleIndex = float(i);
      if (sampleIndex<before) { start=first; stride=(beamRange.x-first)/max(1.,before); index=sampleIndex; }
      else if (sampleIndex<before+within) { start=beamRange.x; stride=beamLength/max(1.,within); index=sampleIndex-before; }
      else { start=beamRange.y; stride=(last-beamRange.y)/max(1.,after); index=sampleIndex-before-within; }
      if (stride <= 0.) continue;
      float midpoint = mix(.5,fraction,.35);
      vec3 p = eye + ray * (start + (index+midpoint)*stride);
      // The wall curves into the floor at z=-.46. The bank rolls out from
      // that toe, between the wall and the camera, on either side of the text.
      vec3 q = (p - vec3(smokeCenter.x, floorHeight + smokeCenter.y, smokeCenter.z)) / span;
      q.x /= smokeWidth;
      float low = exp(-max(q.y,0.) * 7.);
      float lateral = 1. - smoothstep(.65,1.22,length(q.xz * vec2(.88,1.34)));
      float billows = turbulence(q * vec3(1.27,1.65,1.08));
      float haze = (.25 + .31*billows)*(1.-smoothstep(1.,2.6,length(q)));
      float sides = smoothstep(.08,.53,abs(q.x));
      float spine = mix(-.22,.17,sides) + .065*sin(5.7*q.x-.33*clockTime);
      float across = (q.z-spine)/.32;
      float foreground = smoothstep(-.18,.02,q.z) * (1.-smoothstep(.34,.65,abs(q.x)));
      float bank = exp(-across*across) * mix(.55,1.,sides) * (1.-.95*foreground);
      vec3 wind = vec3(.43,.07,-.21) * clockTime;
      float eddy = texture(densityField,(q * vec3(5.8,2.,5.2)-wind)/32.).b;
      float crest = .045 + .22*eddy + .065*billows;
      float curl = (q.y-crest) / (.026+.043*billows);
      float lowerCurl = (q.y-.50*crest) / (.029+.025*eddy);
      float layer = exp(-curl*curl) + .55*exp(-lowerCurl*lowerCurl);
      float smoke = lateral * bank * smoothstep(-.10,0.,q.y)
          * (low*.18 + (low*.6 + layer*2.2)*9.5*billows*billows);
      float extinction = mediumDensity * (haze + smoke) / span;
      float stepTransmission = exp(-extinction * stride);

      float shadow = mix(1., visibility(p), shadowStrength);
      // Broad haze catches little fill; denser floor wisps scatter it visibly.
      float bankFraction = smoke / max(.0001, smoke + haze);
      vec3 incident = (skyRadiance + fillScatter) * mix(.12, 1., bankFraction);
      vec3 fromLamp = p-source;
      float r = max(length(fromLamp), .0001);
      vec3 incoming = fromLamp / r;
      float axial = dot(fromLamp,axis);
      float rho = length(fromLamp-axis*axial);
      float outer = max(0.,axial) * sqrt(1.-cone.y*cone.y) / max(cone.y,.001);
      float inner = max(0.,axial) * sqrt(1.-cone.x*cone.x) / max(cone.x,.001);
      // Convolve the angular footprint with the emitter disk: broad near-field
      // illumination under the lens converges to the point spotlight at distance.
      float full = max(0.,max(apertureRadius-outer,inner-apertureRadius));
      float beam = axial > 0. ? 1.-smoothstep(full,outer+apertureRadius+.00001,rho) : 0.;
      // The finite emitter radius limits irradiance close to the aperture.
      float virtualDistance = apertureRadius * cone.y / max(sqrt(1.-cone.y*cone.y),.001);
      float attenuation = 1. / pow(max(sqrt(r*r + virtualDistance*virtualDistance), .035 * span), lightDecay);
      if (lightReach > 0.) {
        float cutoff = clamp(1.-pow(r/lightReach,4.),0.,1.);
        attenuation *= cutoff*cutoff;
      }
      float direct = beam * shadow * attenuation * scatteringPhase(dot(incoming,-ray));
      // Diffuse light returns from the first surface the beam strikes.
      float spill = bounce * low * (1.-smoothstep(.2,1.5,distance(p,bouncePoint)/span));
      incident += radiance * (direct + spill);
      light += transmission * (1.-stepTransmission) * incident;
      transmission *= stepTransmission;
    }
    return vec4(light,transmission);
  }
`;

const composite = `
  varying vec2 pointUV;
  uniform sampler2D sceneColor, sceneDepth, fogImage;
  uniform mat4 worldFromClip;
  uniform vec2 lowSize;
  uniform float span;
  float eyeDistance(vec2 uv) {
    vec4 p = worldFromClip * vec4(uv * 2. - 1.,texture2D(sceneDepth,uv).r * 2. - 1.,1.);
    return p.w;
  }
  void main() {
    // Joint bilateral upsampling keeps fine silhouettes and the lettering sharp.
    vec2 coarse = pointUV * lowSize - .5, cell = floor(coarse), f = fract(coarse);
    float z = 1. / eyeDistance(pointUV);
    vec4 sum = vec4(0.); float weights = 0.;
    for(int j=0; j<2; ++j) for(int i=0; i<2; ++i) {
      vec2 offset = vec2(float(i),float(j));
      vec2 uv = (cell + offset + .5) / lowSize;
      float delta = abs(1./eyeDistance(uv) - z) / span;
      vec2 bilinear = mix(1.-f, f, offset);
      float w = bilinear.x * bilinear.y / (1.+1400.*delta*delta);
      sum += texture2D(fogImage,uv) * w;
      weights += w;
    }
    vec4 fog = sum / max(weights,1.e-9);
    gl_FragColor = vec4(texture2D(sceneColor,pointUV).rgb * fog.a + fog.rgb,1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Repeatable 3D noise shared by the camera view and environment captures.
function noiseTexture() {
  const size = 32, data = new Uint8Array(size ** 3 * 4);
  let seed = 6499;
  for (let i=0; i<data.length; ++i) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  const texture = new T.Data3DTexture(data,size,size,size);
  texture.format = T.RGBAFormat;
  texture.minFilter = texture.magFilter = T.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = T.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export function createStageVolume(renderer, camera, spot, {floorY = 0, wallZ = -35} = {}) {
  const field = noiseTexture();
  let smokeSpeed = 1, previousTime = 0;
  const uniforms = {
    worldFromClip: {value:new T.Matrix4()}, shadowFromWorld: {value:new T.Matrix4()},
    eye:{value:new T.Vector3()}, source:{value:new T.Vector3()}, axis:{value:new T.Vector3()},
    cone:{value:new T.Vector2()}, radiance:{value:new T.Color()},
    span:{value:2.9}, floorHeight:{value:floorY}, clockTime:{value:0},
    smokeCenter:{value:new T.Vector3(0,0,.42)}, smokeWidth:{value:1},
    mediumDensity:{value:1}, shadowStrength:{value:1}, wallZ:{value:wallZ},
    fillDirection:{value:new T.Vector3()}, fillRadiance:{value:new T.Color(0)},
    skyRadiance:{value:new T.Color(0)},
    lightReach:{value:0}, lightDecay:{value:2}, apertureRadius:{value:0}, densityField:{value:field},
    sceneDepth:{value:null}, sceneColor:{value:null}, lightDepth:{value:null},
    fogImage:{value:null}, lowSize:{value:new T.Vector2(1,1)},
  };
  const options = { vertexShader:vertex, uniforms, depthTest:false, depthWrite:false, blending:T.NoBlending };
  const fog = new T.ShaderMaterial({...options,fragmentShader:scatter + '\nvoid main() { gl_FragColor = integrate(pointUV); }'});
  const capture = new T.ShaderMaterial({...options,fragmentShader:scatter + `
    uniform sampler2D sceneColor;
    void main() {
      vec4 fog = integrate(pointUV);
      gl_FragColor = vec4(texture2D(sceneColor,pointUV).rgb * fog.a + fog.rgb,1.);
    }`});
  const compose = new T.ShaderMaterial({...options,fragmentShader:composite});
  const low = new T.WebGLRenderTarget(1,1,{
    type:renderer.extensions.has('EXT_color_buffer_float') ? T.HalfFloatType : T.UnsignedByteType,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthBuffer:false,
  });
  uniforms.fogImage.value = low.texture;
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const screen = new T.Scene(), tri = new T.Mesh(geometry,fog);
  tri.frustumCulled = false;
  screen.add(tri);
  const screenCamera = new T.Camera();
  let shadowKind;
  return {
    setLighting(fill, sky) {
      uniforms.fillDirection.value.subVectors(fill.target.position, fill.position).normalize();
      uniforms.fillRadiance.value.copy(fill.color).multiplyScalar(fill.intensity);
      // Mean incoming hemispheric radiance, including absorption by the smoke.
      uniforms.skyRadiance.value.copy(sky.color).lerp(sky.groundColor, .5).multiplyScalar(.65 * sky.intensity);
    },
    setSmokeSettings(settings) {
      const center = uniforms.smokeCenter.value;
      if (Number.isFinite(settings.smoke)) uniforms.mediumDensity.value = Math.max(0, settings.smoke);
      if (Number.isFinite(settings.smokeX)) center.x = settings.smokeX;
      if (Number.isFinite(settings.smokeY)) center.y = settings.smokeY;
      if (Number.isFinite(settings.smokeZ)) center.z = settings.smokeZ;
      if (Number.isFinite(settings.smokeWidth)) uniforms.smokeWidth.value = Math.max(.05, settings.smokeWidth);
      if (Number.isFinite(settings.smokeSpeed)) smokeSpeed = Math.max(0, settings.smokeSpeed);
    },
    resize(width,height) {
      // The medium is low-frequency; keep ray marching independent of scene supersampling.
      const scale = Math.min(.5, Math.sqrt(185000 / Math.max(1,width*height)));
      const w = Math.max(1,Math.round(width*scale)), h = Math.max(1,Math.round(height*scale));
      low.setSize(w,h);
      uniforms.lowSize.value.set(w,h);
    },
    render(colorTexture, depthTexture, seconds, floor = floorY, output = {}) {
      const eyeCamera = output.camera ?? camera;
      eyeCamera.updateWorldMatrix(true,false);
      uniforms.worldFromClip.value.multiplyMatrices(eyeCamera.matrixWorld,eyeCamera.projectionMatrixInverse);
      uniforms.eye.value.setFromMatrixPosition(eyeCamera.matrixWorld);
      spot.getWorldPosition(uniforms.source.value);
      spot.target.getWorldPosition(uniforms.axis.value).sub(uniforms.source.value).normalize();
      uniforms.cone.value.set(Math.cos(spot.angle*(1.-Math.max(.015,spot.penumbra))),Math.cos(spot.angle));
      uniforms.radiance.value.copy(spot.color).multiplyScalar(spot.visible ? spot.intensity : 0);
      uniforms.shadowStrength.value = spot.shadow.intensity;
      uniforms.lightReach.value = spot.distance;
      uniforms.apertureRadius.value = spot.userData.apertureRadius ?? 0;
      uniforms.lightDecay.value = spot.decay;
      uniforms.floorHeight.value = floor;
      // Advance the same wind field for the viewer and every cubemap face.
      uniforms.clockTime.value = (uniforms.clockTime.value + Math.max(0, seconds - previousTime) * smokeSpeed) % 10000;
      previousTime = seconds;
      uniforms.sceneColor.value = colorTexture;
      uniforms.sceneDepth.value = depthTexture;
      const map = spot.castShadow && spot.shadow.map?.depthTexture;
      const mode = !map ? '' : map.compareFunction != null ? 'SHADOW_COMPARE' : 'SHADOW_RAW';
      if (mode !== shadowKind) {
        for (const pass of [fog,capture]) {
          pass.defines = mode ? {[mode]:1} : {};
          pass.needsUpdate = true;
        }
        shadowKind = mode;
      }
      uniforms.lightDepth.value = map || null;
      uniforms.shadowFromWorld.value.copy(spot.shadow.matrix);
      if (output.target) {
        const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace();
        const level = renderer.getActiveMipmapLevel();
        renderer.setRenderTarget(output.target,output.face ?? 0);
        tri.material = capture;
        renderer.render(screen,screenCamera);
        renderer.setRenderTarget(previous,face,level);
        return;
      }
      renderer.setRenderTarget(low);
      tri.material = fog;
      renderer.render(screen,screenCamera);
      renderer.setRenderTarget(null);
      tri.material = compose;
      renderer.render(screen,screenCamera);
    },
    dispose() {
      low.dispose(); field.dispose(); geometry.dispose(); fog.dispose(); compose.dispose(); capture.dispose();
    },
  };
}

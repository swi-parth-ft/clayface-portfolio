// The cord feeds through a spring-loaded ceiling switch. Distances are local CSS
// pixels so the same mechanical stroke is reachable on a phone and a desktop.
import * as T from "./runtime/Web/vendor/three.js";

const segments = 14;
const cordLength = 84, gripLength = 16, guideY = -5;
const tip = segments + 1;
const step = 1 / 120;
const gravity = 1150;
const beadSpacing = 5.6;
const latchTravel = 10; // Downward pointer travel in CSS pixels from the grab.
const up = new T.Vector3(0, 1, 0);

function turned(profile, thickness = 40) {
  return new T.LatheGeometry(profile.map(([radius, height]) => new T.Vector2(radius, height)), thickness);
}

export function createPullCord() {
  const object = new T.Group();
  object.name = "Pull-chain light switch";
  const brass = new T.MeshStandardMaterial({color: 0xbd9759, metalness: .64, roughness: .29});
  const ceramic = new T.MeshPhysicalMaterial({
    color: 0xede6d7, metalness: 0, roughness: .3, clearcoat: .45, clearcoatRoughness: .22,
  });
  const mount = new T.Mesh(turned([
    [.5, -6], [2.3, -6], [3.2, -5], [3.7, -3.3], [7.6, -2.7], [8.6, -1.9],
    [8.8, .5], [8.3, 2.2], [3.8, 3.0], [.3, 3.0],
  ]), brass);
  object.add(mount);

  const handle = new T.Group();
  const body = new T.Mesh(turned([
    [0, -16.2], [3.2, -16], [5.4, -14.7], [7.2, -12.5], [8.15, -9.3],
    [8.3, -6], [7.85, -2.9], [6.55, 1.2], [4.85, 5.2], [3.72, 8.7],
    [3.65, 11.5], [3.1, 12.1], [0, 12.1],
  ]), ceramic);
  const ferrule = new T.Mesh(turned([
    [0, 10.7], [3.9, 10.7], [4.2, 11.3], [4.2, 12], [3.65, 12.4],
    [3.45, 14.4], [2.85, 15.6], [1.55, 16.4], [.4, 16.5],
  ]), brass);
  handle.add(body, ferrule);
  object.add(handle);

  const wire = new T.InstancedMesh(new T.CylinderGeometry(.52, .52, 1, 8), brass, segments);
  const beads = new T.InstancedMesh(new T.SphereGeometry(1.55, 14, 10), brass, 24);
  for (const instanced of [wire, beads]) {
    instanced.frustumCulled = false;
    instanced.instanceMatrix.setUsage(T.DynamicDrawUsage);
    object.add(instanced);
  }
  const current = Array.from({length: tip + 1}, () => new T.Vector3());
  const previous = current.map(() => new T.Vector3());
  const delta = new T.Vector3(), velocity = new T.Vector3();
  const grabOrigin = new T.Vector3(), grip = new T.Vector3(), handVelocity = new T.Vector3();
  const beforeDrag = current.map(() => new T.Vector3());
  const transform = new T.Object3D();
  const lineLengths = new Float64Array(segments);
  let held = false, armed = false, moving = false;
  let payout = 0, payoutSpeed = 0, accumulator = 0, quietTime = 0, lastInput = 0;

  function rest() {
    for (let i = 0; i <= tip; i++) {
      current[i].set(0, guideY - Math.min(i, segments) * cordLength / segments - (i === tip ? gripLength : 0), 0);
      previous[i].copy(current[i]);
    }
    payout = payoutSpeed = accumulator = quietTime = 0;
    moving = false;
  }

  function draw() {
    let endDistance = 0;
    for (let i = 0; i < segments; i++) {
      delta.subVectors(current[i + 1], current[i]);
      const length = delta.length();
      lineLengths[i] = length;
      endDistance += length;
      transform.position.copy(current[i]).lerp(current[i + 1], .5);
      transform.quaternion.setFromUnitVectors(up, delta.divideScalar(length || 1));
      transform.scale.set(1, length, 1);
      transform.updateMatrix();
      wire.setMatrixAt(i, transform.matrix);
    }
    wire.instanceMatrix.needsUpdate = true;

    // Beads are spaced from the handle upward. More beads emerge from the
    // socket on a pull while the brass ball chain keeps its fixed bead spacing.
    let i = segments - 1, bead = 0;
    transform.quaternion.identity();
    transform.scale.set(1, 1, 1);
    let fromTip = endDistance;
    for (let d = endDistance - 2.1; d > 0 && bead < beads.instanceMatrix.count; d -= beadSpacing) {
      while (i > 0 && d < fromTip - lineLengths[i]) fromTip -= lineLengths[i--];
      transform.position.copy(current[i + 1]).lerp(current[i], (fromTip - d) / (lineLengths[i] || 1));
      transform.updateMatrix();
      beads.setMatrixAt(bead++, transform.matrix);
    }
    beads.count = bead;
    beads.instanceMatrix.needsUpdate = true;

    handle.position.copy(current[tip]);
    handle.quaternion.setFromUnitVectors(up, delta.subVectors(current[segments], current[tip]).normalize());
  }

  // Project adjacent particles back onto fixed-length links. The terminal
  // particle represents a substantially heavier grip; the guide stays pinned.
  function constrain() {
    const linkLength = (cordLength + payout) / segments;
    for (let pass = 0; pass < 12; pass++) {
      for (let j = 1; j <= tip; j++) {
        const i = pass % 2 ? tip + 1 - j : j;
        const a = current[i - 1], b = current[i];
        const inverseA = i === 1 ? 0 : 1;
        const inverseB = i === tip ? (held ? 0 : .12) : 1;
        const length = delta.subVectors(b, a).length();
        if (!length) continue;
        const required = i === tip ? gripLength : linkLength;
        delta.multiplyScalar((length - required) / (length * (inverseA + inverseB)));
        a.addScaledVector(delta, inverseA);
        b.addScaledVector(delta, -inverseB);
      }
    }
    // Long-range tension constraints prevent numerical creep under the heavier
    // grip without restricting folds or sideways pendulum motion.
    for (let i = 1; i <= tip; i++) {
      if (held && i === tip) continue;
      const reach = linkLength * Math.min(i, segments) + (i === tip ? gripLength : 0);
      delta.subVectors(current[i], current[0]).clampLength(0, reach);
      current[i].copy(current[0]).add(delta);
    }
  }

  function integrate(reducedMotion) {
    if (!held) {
      const spring = reducedMotion ? 550 : 450;
      payoutSpeed += (-spring * payout - (reducedMotion ? 38 : 16) * payoutSpeed) * step;
      payout = Math.max(-2.2, payout + payoutSpeed * step);
    }
    const damping = Math.exp(-(reducedMotion ? 10 : 1.55) * step);
    for (let i = 1; i <= tip; i++) {
      if (held && i === tip) continue;
      const point = current[i];
      velocity.subVectors(point, previous[i]).multiplyScalar(damping);
      previous[i].copy(point);
      point.add(velocity);
      point.y -= gravity * step * step;
    }
    constrain();
    if (held) return;
    const p = current[tip], motion = previous[tip].distanceTo(p);
    const nearRest = Math.abs(payout) < .06 && Math.hypot(p.x, p.z) < .55 &&
      Math.abs(p.y - (guideY - cordLength - gripLength)) < .55;
    quietTime = nearRest && motion < .035 ? quietTime + step : 0;
    if (quietTime >= .15) rest();
  }

  rest();
  draw();
  return {
    object,
    get active() { return moving; },
    get armed() { return armed; },
    getHandle(target) { return target.copy(current[tip]); },
    grab() {
      if (held) return;
      held = moving = true;
      armed = false;
      quietTime = 0;
      grabOrigin.copy(current[tip]);
      grip.copy(grabOrigin);
      handVelocity.set(0, 0, 0);
      lastInput = performance.now();
    },
    drag(dx, dy, peakDy = dy) {
      if (!held) return;
      const now = performance.now();
      const seconds = T.MathUtils.clamp((now - lastInput) / 1000, step, .08);
      for (let i = 1; i <= tip; i++) beforeDrag[i].copy(current[i]);
      velocity.copy(grip);
      grip.set(grabOrigin.x + dx, Math.min(guideY - 20, grabOrigin.y - dy), grabOrigin.z);
      delta.subVectors(grip, current[0]);
      const extension = Math.max(0, delta.length() - cordLength - gripLength);
      // Rising force against the return spring, then short overtravel as the
      // switch cam drops into its detent. Only a deliberate downstroke latches.
      const stroke = 29 * (1 - Math.exp(-extension / 34));
      // Measure from this grab so a quick tug also works during the rebound.
      if (peakDy >= latchTravel) armed = true;
      payout = stroke + (armed ? 3.2 : 0);
      payoutSpeed = 0;
      const reach = cordLength + gripLength + payout;
      const taut = delta.length() >= reach;
      if (taut) {
        delta.setLength(1);
        for (let i = 1; i <= segments; i++) {
          current[i].copy(current[0]).addScaledVector(delta, i * (cordLength + payout) / segments);
        }
        grip.copy(current[0]).addScaledVector(delta, reach);
      }
      current[tip].copy(grip);
      if (!taut) constrain();
      for (let i = 1; i <= tip; i++) previous[i].add(delta.subVectors(current[i], beforeDrag[i]));
      handVelocity.subVectors(grip, velocity).divideScalar(seconds).clampLength(0, 390);
      lastInput = now;
      draw();
    },
    release(cancelled = false) {
      if (!held) return false;
      const toggled = armed && !cancelled;
      held = armed = false;
      // Only a moving hand imparts release velocity. A grip held still before
      // release starts its pendulum swing from rest.
      const freshness = Math.max(0, 1 - (performance.now() - lastInput) / 95);
      for (let i = 1; i <= tip; i++) {
        previous[i].addScaledVector(handVelocity, -(cancelled ? 0 : freshness) * step * i / tip);
      }
      return toggled;
    },
    update(dtSeconds, reducedMotion = false) {
      if (!moving) return false;
      accumulator += T.MathUtils.clamp(dtSeconds, 0, .1);
      while (accumulator >= step && moving) {
        accumulator -= step;
        integrate(reducedMotion);
      }
      draw();
      return true;
    },
    dispose() {
      object.removeFromParent();
      for (const mesh of [mount, body, ferrule, wire, beads]) mesh.geometry.dispose();
      wire.dispose();
      beads.dispose();
      brass.dispose();
      ceramic.dispose();
    },
  };
}

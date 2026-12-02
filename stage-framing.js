// The opening plate and the perspective camera share this framing at every aspect ratio.
export function stageViewHeight(aspect) {
  return Math.max(4.35, 3.4 / aspect);
}

// Screen-space anchors shared by the photographed and interactive stages.
export function cornerLayout(width, height) {
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  return {
    cordX: clamp(width * .062, 46, 64),
    signRight: width - clamp(width * .06, 16, 88),
    signY: clamp(height * .13, 26, 100),
    signWidth: Math.min(width * .45, clamp(width * .22, 140, 280)),
  };
}

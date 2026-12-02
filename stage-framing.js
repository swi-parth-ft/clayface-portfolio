// The opening plate and the perspective camera share this framing at every aspect ratio.
export function stageViewHeight(aspect) {
  return Math.max(4.35, 3.4 / aspect);
}

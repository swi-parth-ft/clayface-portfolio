export const writingDuration = 3.5;

export function writingProgress(seconds) {
  const t = Math.min(1, Math.max(0, seconds / writingDuration));
  return (1 - Math.cos(Math.PI * t)) / 2;
}

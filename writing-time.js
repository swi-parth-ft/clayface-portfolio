export const writingDuration = 3.5;

export function writingProgress(seconds) {
  return Math.min(1, Math.max(0, seconds / writingDuration));
}

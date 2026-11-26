const sizeThresholds = {
  image: [100_000, 300_000],
  script: [100_000, 300_000],
  style: [50_000, 150_000],
  ajax: [50_000, 200_000],
} as const;

export type SizeKind = keyof typeof sizeThresholds;

export function sizeLevel(bytes: number, kind: SizeKind) {
  const [medium, large] = sizeThresholds[kind];
  if (bytes >= large) return 'large';
  if (bytes >= medium) return 'medium';
  return 'normal';
}

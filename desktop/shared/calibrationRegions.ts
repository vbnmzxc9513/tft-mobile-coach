export interface CalibrationBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type CalibrationRegions = Record<string, CalibrationBox>;
export const CALIBRATION_REGION_ID = /^(?:round|level|gold|hp|shop:[0-4]|augment:[0-2]|item:[0-9]|bench:[0-8]|trait(?:Count)?:[0-9])$/;

export function normalizeCalibrationBox(box: CalibrationBox): CalibrationBox {
  const w = Math.min(1, Math.max(0.003, box.w));
  const h = Math.min(1, Math.max(0.003, box.h));
  return { x: Math.min(1 - w, Math.max(0, box.x)), y: Math.min(1 - h, Math.max(0, box.y)), w, h };
}

export function readCalibrationRegions(value: unknown): CalibrationRegions {
  const result: CalibrationRegions = {};
  if (!value || typeof value !== 'object') return result;
  for (const [id, box] of Object.entries(value)) {
    if (!CALIBRATION_REGION_ID.test(id) || !box || typeof box !== 'object') continue;
    const { x, y, w, h } = box;
    if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) {
      result[id] = normalizeCalibrationBox({ x, y, w, h });
    }
  }
  return result;
}

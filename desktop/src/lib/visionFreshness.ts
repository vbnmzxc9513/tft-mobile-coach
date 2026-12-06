import type { LiveDetectionFrame } from '../types';

export const VISION_EVIDENCE_FRESH_MS = 8_000;

export function isVisionEvidenceFresh(observedAt: number | null | undefined, now = Date.now()) {
  return observedAt != null && Number.isFinite(observedAt) && Number.isFinite(now)
    && now >= observedAt && now - observedAt <= VISION_EVIDENCE_FRESH_MS;
}

// Schedule one timeout for the earliest still-live observation; no polling is needed.
export function getNextVisionEvidenceDeadline(observedAts: Array<number | null | undefined>, now = Date.now()): number | null {
  const deadlines = observedAts.filter((at): at is number => isVisionEvidenceFresh(at, now))
    .map((at) => at + VISION_EVIDENCE_FRESH_MS + 1);
  return deadlines.length ? Math.min(...deadlines) : null;
}

// Use a wall-clock tick as `now` so pausing capture also expires decision evidence.
// The original frame remains available to display the last observation.
export function getFreshDecisionFrame(frame: LiveDetectionFrame | null, now = Date.now()): LiveDetectionFrame | null {
  if (!frame?.tftWindowFound || !isVisionEvidenceFresh(frame.timestamp, now)) return null;
  return frame.traitPanelVisible === false ? { ...frame, activeTraits: [] } : frame;
}

import type { DetectedTelemetry, MatchReadings, SourcedReading } from '../types';

export const emptyMatchReadings: MatchReadings = {
  round: { value: null, source: 'unverified' },
  level: { value: null, source: 'unverified' },
  gold: { value: null, source: 'unverified' },
};

export const validRound = (round: string) => /^(?:1-[1-4]|[2-7]-[1-7])$/.test(round);

export function applyDetectedTelemetry(
  readings: MatchReadings,
  telemetry: DetectedTelemetry | undefined,
  manualHold: Partial<Record<keyof MatchReadings, number>>,
  now: number,
): MatchReadings {
  function read<T>(previous: SourcedReading<T>, value: T | null, field: keyof MatchReadings): SourcedReading<T> {
    if (previous.source === 'manual' && (value == null || now < (manualHold[field] ?? 0))) return previous;
    return { value, source: value == null ? 'unverified' : 'auto' };
  }
  const round = telemetry?.round && validRound(telemetry.round) ? telemetry.round : null;
  const level = telemetry?.level;
  const gold = telemetry?.gold;
  return {
    round: read(readings.round, round, 'round'),
    level: read(readings.level, level != null && Number.isInteger(level) && level >= 2 && level <= 10 ? level : null, 'level'),
    gold: read(readings.gold, gold != null && Number.isInteger(gold) && gold >= 0 && gold <= 199 ? gold : null, 'gold'),
  };
}

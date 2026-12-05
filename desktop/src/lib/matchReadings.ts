import type { DetectedTelemetry, MatchReadings, SourcedReading } from '../types';

export const READING_FRESH_MS = 5_000;

export const emptyMatchReadings: MatchReadings = {
  round: { value: null, source: 'unverified' },
  level: { value: null, source: 'unverified' },
  gold: { value: null, source: 'unverified' },
  hp: { value: null, source: 'unverified' },
};

export const validRound = (round: string) => /^(?:1-[1-4]|[2-7]-[1-7])$/.test(round);

export function ageMatchReadings(readings: MatchReadings, now: number): MatchReadings {
  const age = <T,>(reading: SourcedReading<T>): SourcedReading<T> =>
    reading.source === 'auto' && reading.observedAt != null && now - reading.observedAt >= READING_FRESH_MS
      ? { ...reading, source: 'auto_recent' } : reading;
  const round = age(readings.round);
  const level = age(readings.level);
  const gold = age(readings.gold);
  const hp = age(readings.hp);
  return round === readings.round && level === readings.level && gold === readings.gold && hp === readings.hp
    ? readings : { round, level, gold, hp };
}

export function applyDetectedTelemetry(
  readings: MatchReadings,
  telemetry: DetectedTelemetry | undefined,
  manualHold: Partial<Record<keyof MatchReadings, number>>,
  now: number,
  frameAt: number = now,
): MatchReadings {
  const observedAt = Math.min(now, frameAt);
  const round = telemetry?.round && validRound(telemetry.round) ? telemetry.round : null;
  const numberIn = (value: number | null | undefined, min: number, max: number) =>
    value != null && Number.isInteger(value) && value >= min && value <= max ? value : null;
  const level = numberIn(telemetry?.level, 2, 10);
  const previousStage = Number(readings.round.value?.[0] ?? 0);
  const newMatch = /^1-[1-3]$/.test(round ?? '') &&
    (previousStage >= 3 || (readings.level.value ?? 0) >= 5 && level != null && level <= 3);
  const prior = newMatch ? emptyMatchReadings : readings;

  function read<T>(previous: SourcedReading<T>, value: T | null, field: keyof MatchReadings): SourcedReading<T> {
    if (previous.source === 'manual' && (value == null || observedAt < (manualHold[field] ?? 0))) return previous;
    if (previous.observedAt != null && observedAt <= previous.observedAt) return previous;
    if (value != null) return { value, observedAt, source: now - observedAt < READING_FRESH_MS ? 'auto' : 'auto_recent' };
    return previous.source === 'auto' ? { ...previous, source: 'auto_recent' } : previous;
  }

  return {
    round: read(prior.round, round, 'round'),
    level: read(prior.level, level, 'level'),
    gold: read(prior.gold, numberIn(telemetry?.gold, 0, 199), 'gold'),
    hp: read(prior.hp, numberIn(telemetry?.hp, 0, 100), 'hp'),
  };
}

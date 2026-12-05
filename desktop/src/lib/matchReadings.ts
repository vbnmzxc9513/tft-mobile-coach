import type { DetectedTelemetry, MatchReadings, SourcedReading } from '../types';

export const GOLD_READING_TTL_MS = 8_000;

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
  frameAt: number = now,
): MatchReadings {
  function read<T>(previous: SourcedReading<T>, value: T | null, field: keyof MatchReadings): SourcedReading<T> {
    if (previous.source === 'manual' && (value == null || now < (manualHold[field] ?? 0))) return previous;
    return { value, source: value == null ? 'unverified' : 'auto' };
  }
  const round = telemetry?.round && validRound(telemetry.round) ? telemetry.round : null;
  const level = telemetry?.level;
  const gold = telemetry?.gold;
  const nextRound = read(readings.round, round, 'round');
  const roundChanged = round != null && readings.round.value != null && nextRound.value !== readings.round.value;
  const seenAt = Math.min(now, frameAt);
  const goldIsValid = gold != null && Number.isInteger(gold) && gold >= 0 && gold <= 199;
  let nextGold: SourcedReading<number> = emptyMatchReadings.gold;
  if (readings.gold.source === 'manual' && (!goldIsValid || seenAt < (manualHold.gold ?? 0))) {
    nextGold = readings.gold;
  } else if (goldIsValid && now - seenAt < GOLD_READING_TTL_MS &&
      seenAt >= (readings.gold.observedAt ?? -Infinity) &&
      (readings.gold.source !== 'auto_recent' || seenAt !== readings.gold.observedAt)) {
    nextGold = { value: gold, source: 'auto', observedAt: seenAt };
  } else if (!roundChanged && readings.gold.value != null && readings.gold.observedAt != null &&
      now - readings.gold.observedAt < GOLD_READING_TTL_MS) {
    nextGold = { ...readings.gold, source: 'auto_recent' };
  }
  return {
    round: nextRound,
    level: read(readings.level, level != null && Number.isInteger(level) && level >= 2 && level <= 10 ? level : null, 'level'),
    gold: nextGold,
  };
}

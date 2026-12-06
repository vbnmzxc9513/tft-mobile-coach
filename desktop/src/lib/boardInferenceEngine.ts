import type { DetectedTraitSlot, LiveStatsBundle, S19DataBundle } from '../types';

export interface BoardInferenceResult {
  inferredUnitIds: string[];
  lockedCertainIds: string[];
  candidateCount: number;
  confidence: 'high' | 'medium' | 'low';
  source: 'inferred';
  emblemSuspected: boolean;
  explanation: string;
}

interface InferenceInput {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  activeTraits: DetectedTraitSlot[];
  hiddenTraitCount?: number;
  currentLevel: number | null;
  knownOwnedIds: string[];
  previousBoardIds: string[];
  pinnedCompUnitIds?: string[];
  stageNum: number | null;
}

interface UnitTraits {
  id: string;
  cost: number;
  traits: string[];
}

const cachedUnits = new WeakMap<LiveStatsBundle, { catalog: S19DataBundle['catalog']; units: UnitTraits[]; allTraits: Map<string, bigint> }>();
function getTraitIndex(s19: S19DataBundle, stats: LiveStatsBundle) {
  const existing = cachedUnits.get(stats);
  if (existing?.catalog === s19.catalog) return existing;
  const allTraits = new Map(s19.catalog.traits.map((trait, index) => [trait.name, 1n << BigInt(index)]));
  const units = s19.catalog.champions.map((unit) => ({
    id: unit.id, cost: unit.cost, traits: [...new Set(stats.champions[unit.id]?.traits ?? [])],
  }));
  const index = { catalog: s19.catalog, units, allTraits };
  cachedUnits.set(stats, index);
  return index;
}

export function inferBoard(input: InferenceInput): BoardInferenceResult {
  const observations = new Map<string, number>();
  let incomplete = false;
  let conflicting = false;
  for (const trait of input.activeTraits) {
    if (trait.confidence != null && (!Number.isFinite(trait.confidence) || trait.confidence < 0.68)) {
      incomplete = true;
      continue;
    }
    if (trait.name && Number.isInteger(trait.count) && trait.count! > 0 && trait.count! <= 12) {
      if (observations.has(trait.name) && observations.get(trait.name) !== trait.count) conflicting = true;
      observations.set(trait.name, trait.count!);
    } else incomplete = true;
  }
  const empty: BoardInferenceResult = {
    inferredUnitIds: [], lockedCertainIds: [], candidateCount: 0, source: 'inferred',
    confidence: 'low', emblemSuspected: false, explanation: '羈絆資訊不足，暫無可確認的上場棋子',
  };
  if (!observations.size || conflicting) return empty;
  const names = [...observations.keys()];
  const counts = [...observations.values()];
  const traits = new Map(names.map((name, index) => [name, index]));
  const { units, allTraits } = getTraitIndex(input.s19, input.liveStats);
  const owned = new Set(input.knownOwnedIds);
  const previous = new Set(input.previousBoardIds);
  const pinned = new Set(input.pinnedCompUnitIds);
  const limit = Math.max(1, Math.min(12, input.currentLevel ?? 9));
  const candidates = units.flatMap((unit) => {
    const hits: number[] = [];
    let hidden = 0n;
    for (const name of unit.traits) {
      const index = traits.get(name);
      if (index == null) hidden |= allTraits.get(name) ?? 0n;
      else hits.push(index);
    }
    if (!hits.length) return [];
    const costPenalty = input.stageNum != null && input.stageNum <= 2 ? Math.max(0, unit.cost - 2) * 3 : 0;
    const score = (owned.has(unit.id) ? 30 : 0) + (previous.has(unit.id) ? 15 : 0) + (pinned.has(unit.id) ? 4 : 0) - costPenalty;
    return [{ id: unit.id, hits, hidden, score }];
  }).sort((a, b) => b.score - a.score || Number(a.id > b.id) - Number(a.id < b.id));
  const byTrait = names.map((_, index) => candidates.filter((unit) => unit.hits.includes(index)));
  const selected: typeof candidates = [];
  let visits = 0;
  let truncated = false;
  let bestScore = -Infinity;
  let best: string[] = [];
  let certain: string[] = [];
  let ties = 0;
  let residual = 0;
  let emblem = false;
  const hiddenLimit = input.hiddenTraitCount == null ? Infinity : Math.max(0, input.hiddenTraitCount);

  function search(remaining: number[], score: number, hidden: bigint, allowedHidden: number) {
    if (++visits > 1500) { truncated = true; return; }
    const space = limit - selected.length;
    let options: typeof candidates | undefined;
    let required = 0;
    let mostConstrained = Infinity;
    for (let index = 0; index < remaining.length; index++) {
      const need = remaining[index];
      if (!need) continue;
      if (need > space) return;
      const viable = byTrait[index].filter((unit) => !selected.includes(unit) &&
        unit.hits.every((hit) => remaining[hit] > 0));
      if (viable.length < need) return;
      const flexibility = viable.length - need;
      if (flexibility < mostConstrained) {
        options = viable;
        required = need;
        mostConstrained = flexibility;
      }
    }
    if (!options) {
      if (!selected.length) return;
      const ids = selected.map((unit) => unit.id).sort();
      // Ownership and a pinned plan rank hypotheses; they cannot prove placement.
      // Certainty is the intersection of every feasible board, including lower-scoring ones.
      certain = ties ? certain.filter((id) => ids.includes(id)) : ids;
      ties++;
      if (score > bestScore) {
        bestScore = score;
        best = ids;
      }
      return;
    }

    // Resolve all copies of the tightest trait together, so each board is visited once.
    const choices = options;
    function choose(start: number, left: number, value: number, mask: bigint) {
      if (truncated) return;
      if (!left) { search(remaining, value, mask, allowedHidden); return; }
      for (let i = start; i <= choices.length - left; i++) {
        if (++visits > 1500) { truncated = true; return; }
        const unit = choices[i];
        if (!unit.hits.every((hit) => remaining[hit] > 0)) continue;
        const nextMask = mask | unit.hidden;
        if (Number.isFinite(allowedHidden)) {
          let extra = nextMask;
          let count = 0;
          while (extra && count <= allowedHidden) { extra &= extra - 1n; count++; }
          if (count > allowedHidden) continue;
        }
        selected.push(unit);
        unit.hits.forEach((hit) => remaining[hit]--);
        choose(i + 1, left - 1, value + unit.score, nextMask);
        unit.hits.forEach((hit) => remaining[hit]++);
        selected.pop();
      }
    }
    choose(0, required, score, hidden);
  }

  search([...counts], 0, 0n, hiddenLimit);
  if (!ties && !truncated) {
    residual = 1;
    for (let i = 0; i < counts.length && !truncated; i++) {
      const reduced = [...counts];
      reduced[i]--;
      search(reduced, 0, 0n, hiddenLimit);
    }
    emblem = ties > 0;
  }
  let relaxedHidden = false;
  if (!ties && !truncated && Number.isFinite(hiddenLimit)) {
    relaxedHidden = true;
    search([...counts], 0, 0n, hiddenLimit + 1);
  }
  if (!ties) return empty;
  const uncertain = truncated || residual > 0 || relaxedHidden || incomplete;
  const lockedCertainIds = uncertain ? [] : certain;
  return {
    inferredUnitIds: best, lockedCertainIds, candidateCount: ties, source: 'inferred', emblemSuspected: emblem && !truncated,
    confidence: !uncertain && ties === 1 ? 'high'
      : !uncertain && lockedCertainIds.length * 2 >= best.length ? 'medium' : 'low',
    explanation: `依 ${names.length} 項羈絆推論，${lockedCertainIds.length} 位在所有可行解中一致${emblem && !truncated ? '，可能有紋章' : ''}${uncertain ? '；證據不足，推測不列為確定盤面' : ''}`,
  };
}

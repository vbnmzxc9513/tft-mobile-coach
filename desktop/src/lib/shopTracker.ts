import type { DetectedTraitSlot, LiveDetectionFrame, LiveStatsBundle, S19DataBundle } from '../types';
import { inferBoard, type BoardInferenceResult } from './boardInferenceEngine';
import { isVisionEvidenceFresh } from './visionFreshness';

type Stars = 1 | 2 | 3;
type Unit = { championId: string; starLevel: Stars | null; source: 'auto' | 'inferred' };
type BenchUnit = Omit<Unit, 'championId'> & { championId: string | null; slot: number };

export interface RosterState {
  frame: LiveDetectionFrame | null;
  round: string | null;
  level: number | null;
  match: number;
  trackedBench: BenchUnit[];
  trackedBoard: Unit[];
  pending: Record<string, number>;
  lastTraits: DetectedTraitSlot[];
  lastTraitsAt: number | null;
  inferredBoard: BoardInferenceResult | null;
  inferenceKey: string;
  benchBarVisible: boolean;
  unknownSince: number | null;
  knownOwnedIds: string[];
}

export const emptyRoster: RosterState = {
  frame: null, round: null, level: null, match: 0, trackedBench: [], trackedBoard: [],
  pending: {}, lastTraits: [], lastTraitsAt: null, inferredBoard: null, inferenceKey: '', benchBarVisible: false,
  unknownSince: null, knownOwnedIds: [],
};

export const copiesAtStar = (star: Stars | null) => star === 3 ? 9 : star === 2 ? 3 : 1;
const lower = (round: string | null) => /^1-[123]$/.test(round ?? '');
const stageOf = (round: string | null) => Number(round?.split('-')[0]) || null;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

export function updateRosterFromFrame(
  prev: RosterState, frame: LiveDetectionFrame, s19: S19DataBundle, liveStats: LiveStatsBundle,
  now = frame.timestamp, pinnedCompUnitIds: string[] = [],
): RosterState {
  if (!frame.tftWindowFound || (prev.frame && frame.timestamp <= prev.frame.timestamp)) return prev;
  const tele = frame.telemetry;
  if ((lower(tele?.round ?? null) && (stageOf(prev.round) ?? 0) >= 3) ||
      (prev.level != null && prev.level >= 5 && tele?.level != null && tele.level <= 3 &&
        (lower(tele.round) || !tele.round) && (stageOf(prev.round) ?? 0) >= 2)) {
    prev = { ...emptyRoster, match: prev.match + 1 };
  }
  const round = tele?.round ?? prev.round;
  const level = tele?.level ?? prev.level;
  const readTraits = frame.activeTraits ?? [];
  const traits = frame.traitPanelVisible === false ? [] : readTraits;
  const visible = Boolean(traits.length);
  const priorGold = prev.frame?.telemetry?.gold;
  const nextGold = tele?.gold;
  const sameRound = !tele?.round || !prev.round || tele.round === prev.round;
  const consecutive = prev.frame && frame.timestamp - prev.frame.timestamp <= 8_000 && !prev.frame.augmentModalActive &&
    !frame.augmentModalActive && sameRound;
  const goldDelta = consecutive && priorGold != null && nextGold != null ? nextGold - priorGold : null;
  const costById = new Map(s19.catalog.champions.map((unit) => [unit.id, unit.cost]));
  const sellValue = (unit: BenchUnit) => {
    const cost = costById.get(unit.championId ?? '') ?? 0;
    return Math.max(cost, cost * copiesAtStar(unit.starLevel) - (unit.starLevel && unit.starLevel > 1 && cost > 1 ? 1 : 0));
  };
  let board = prev.trackedBoard.slice();
  const pending = { ...prev.pending };
  const observedBench = frame.augmentModalActive || frame.benchSlots?.length !== 9
    ? undefined : frame.benchSlots.filter((slot) => slot.occupied);
  const benchVisible = Boolean(observedBench && (observedBench.length ||
    (prev.trackedBench.length
      ? goldDelta != null && goldDelta > 0 &&
        prev.trackedBench.every((unit) => unit.championId) && goldDelta === sum(prev.trackedBench.map(sellValue))
      : frame.benchBarVisible)));
  const previousBySlot = new Map(prev.trackedBench.map((unit) => [unit.slot, unit]));
  const disappeared = benchVisible ? prev.trackedBench.filter((unit) => !observedBench!.some((slot) => slot.slot === unit.slot)) : [];
  const added = benchVisible ? observedBench!.filter((slot) => !previousBySlot.has(slot.slot)) : [];
  let bench: BenchUnit[] = benchVisible ? observedBench!.map((slot) => {
    const before = previousBySlot.get(slot.slot);
    return {
      slot: slot.slot, championId: before?.championId ?? null,
      starLevel: slot.starLevel ?? before?.starLevel ?? null, source: before?.source ?? 'auto',
    };
  }) : prev.trackedBench.map((unit) => ({ ...unit }));

  const buys: string[] = [];
  if (consecutive) {
    const before = new Map(prev.frame!.shop.map((slot) => [slot.slot, slot]));
    const remained = frame.shop.filter((slot) => !slot.empty);
    const unchanged = remained.filter((slot) => slot.championId && before.get(slot.slot)?.championId === slot.championId).length;
    const soldSlots = frame.shop.filter((slot) => slot.empty && before.get(slot.slot)?.championId);
    const missing = soldSlots.map((slot) => before.get(slot.slot)!);
    const total = sum(missing.map((slot) => slot.cost ?? costById.get(slot.championId!) ?? 0));
    if (missing.length && (unchanged >= 2 || (unchanged >= 1 && unchanged / remained.length >= 0.75)) &&
        (goldDelta === -total && total > 0 || added.length > 0 ||
         (Boolean(tele?.round && tele.round === prev.round && goldDelta == null) && unchanged === remained.length))) {
      for (const slot of missing) if (costById.has(slot.championId!)) buys.push(slot.championId!);
    }
  }
  for (const id of buys) pending[id] = (pending[id] ?? 0) + 1;

  const handled = new Set<number>();
  const usedAdditions = new Set<number>();
  if (benchVisible) {
    // A single move with the same badge can follow its identity. Multiple simultaneous moves stay unknown.
    if (!buys.length && goldDelta === 0 && disappeared.length === 1 && added.length === 1) {
      const [from] = disappeared;
      const [to] = added;
      if (from.starLevel == null || to.starLevel == null || from.starLevel === to.starLevel) {
        bench = bench.map((unit) => unit.slot === to.slot ? { ...from, slot: to.slot } : unit);
        handled.add(from.slot);
        usedAdditions.add(to.slot);
      }
    }
    for (const unit of bench) {
      const before = previousBySlot.get(unit.slot);
      const id = unit.championId;
      if (!id || !before) continue;
      const consumed = disappeared.filter((item) => item.championId === id && !handled.has(item.slot));
      const removed = sum(consumed.map((item) => copiesAtStar(item.starLevel)));
      const beforeCopies = copiesAtStar(before.starLevel);
      const stock = beforeCopies + removed + (pending[id] ?? 0);
      const inferredUpgrade = buys.includes(id) && consumed.length > 0 && stock === 3 && beforeCopies === 1 ? 2
        : buys.includes(id) && consumed.length > 0 && stock === 9 && beforeCopies === 3 ? 3 : null;
      const nextStar = copiesAtStar(unit.starLevel) > beforeCopies ? unit.starLevel : inferredUpgrade;
      if (!nextStar) continue;
      const needed = copiesAtStar(nextStar) - beforeCopies;
      if (removed <= needed && removed + (pending[id] ?? 0) >= needed) {
        for (const item of consumed) handled.add(item.slot);
        pending[id] = (pending[id] ?? 0) - (needed - removed);
        if (unit.starLevel !== nextStar) { unit.starLevel = nextStar; unit.source = 'inferred'; }
      }
    }
    const unbound = added.filter((slot) => !usedAdditions.has(slot.slot));
    const distinctBuys = [...new Set(buys)];
    if (distinctBuys.length === 1 && unbound.length === buys.length &&
      unbound.every((slot) => copiesAtStar(slot.starLevel) === 1)) {
      const [id] = distinctBuys;
      const slots = new Set(unbound.map((slot) => slot.slot));
      bench = bench.map((unit) => slots.has(unit.slot) ? { ...unit, championId: id } : unit);
      pending[id] -= unbound.length;
    }
  }

  const owned = () => [...new Set([
    ...bench.flatMap((unit) => unit.championId ?? []),
    ...board.map((unit) => unit.championId),
    ...Object.keys(pending).filter((id) => pending[id] > 0),
  ])];
  let inferenceKey = prev.inferenceKey;
  let inference = prev.inferredBoard;
  if (visible) {
    const ids = owned().sort();
    const key = JSON.stringify([stageOf(round), level, frame.hiddenTraitCount, traits.map((t) => [t.name, t.count, t.confidence]), ids, pinnedCompUnitIds]);
    if (key !== inferenceKey) {
      inference = inferBoard({ s19, liveStats, activeTraits: traits, hiddenTraitCount: frame.hiddenTraitCount,
        currentLevel: level, stageNum: stageOf(round), knownOwnedIds: ids, pinnedCompUnitIds,
        previousBoardIds: prev.inferredBoard?.lockedCertainIds ?? [] });
      inferenceKey = key;
    }
  }

  const proven = new Set(visible ? inference?.lockedCertainIds ?? [] : []);
  const oldCertain = new Set(prev.inferredBoard?.lockedCertainIds ?? []);
  const traitIncreased = (id: string) => {
    const names = liveStats.champions[id]?.traits ?? [];
    return traits.some((trait) => names.includes(trait.name) && (trait.count ?? 0) >
      (prev.lastTraits.find((old) => old.name === trait.name)?.count ?? 0));
  };
  const removed = disappeared.filter((unit) => !handled.has(unit.slot));
  const sale = goldDelta != null && goldDelta > 0 && (removed.length === 1
    ? goldDelta >= sellValue(removed[0]) && (Boolean(removed[0].championId) || !visible)
    : removed.every((unit) => unit.championId) && goldDelta >= sum(removed.map(sellValue)));
  if (!sale) {
    for (const unit of removed) {
      const novel = [...proven].filter((id) => !oldCertain.has(id) && traitIncreased(id));
      const id = unit.championId ?? (removed.length === 1 && novel.length === 1 ? novel[0] : null);
      if (id && proven.has(id) && (goldDelta ?? 0) <= 0 && sameRound &&
          (traitIncreased(id) || (proven.has(id) && !oldCertain.has(id)))) {
        board = [...board.filter((candidate) => candidate.championId !== id),
          // A purchase proves identity, but placement still comes from trait inference.
          { championId: id, starLevel: unit.starLevel, source: 'inferred' }];
      } else if (unit.championId) {
        const previousBoardUnit = board.find((item) => item.championId === id);
        const ownedCopies = copiesAtStar(unit.starLevel);
        pending[unit.championId] = (pending[unit.championId] ?? 0) + ownedCopies;
        if (!previousBoardUnit && proven.has(unit.championId) && pending[unit.championId] === ownedCopies) {
          // The known copy is likely the same one independently inferred on the board.
          pending[unit.championId] = 0;
          board.push({ championId: unit.championId, starLevel: unit.starLevel, source: 'inferred' });
        }
      }
    }
  }
  if (visible && inference?.confidence === 'high') {
    const departed = board.filter((unit) => !proven.has(unit.championId));
    const free = bench.filter((unit) => !unit.championId && added.some((slot) => slot.slot === unit.slot));
    if (!buys.length && (goldDelta ?? 0) === 0 && departed.length === 1 && free.length === 1) {
      const [unit] = departed;
      bench = bench.map((item) => item === free[0] && (!item.starLevel || !unit.starLevel || item.starLevel === unit.starLevel)
        ? { ...unit, slot: item.slot, starLevel: item.starLevel ?? unit.starLevel, source: 'inferred' } : item);
    }
    board = board.filter((unit) => proven.has(unit.championId));
  }
  for (const unit of board) {
    if (pending[unit.championId] > 0 && !bench.some((item) => item.championId === unit.championId) &&
        buys.includes(unit.championId) && removed.some((item) => item.championId === unit.championId)) {
      const total = copiesAtStar(unit.starLevel) + pending[unit.championId];
      const upgraded = total === 9 ? 3 : total === 3 ? 2 : null;
      if (upgraded && copiesAtStar(upgraded) > copiesAtStar(unit.starLevel)) {
        pending[unit.championId] -= copiesAtStar(upgraded) - copiesAtStar(unit.starLevel);
        board = board.map((item) => item === unit ? { ...item, starLevel: upgraded, source: 'inferred' } : item);
      }
    }
  }

  const highlights = new Map<string, number>();
  for (const slot of frame.augmentModalActive ? [] : frame.shop) {
    if (slot.championId && costById.has(slot.championId) && !slot.empty && slot.upgradeHighlight) {
      const min = slot.upgradeHighlight === 'upgrade' ? 2 : 1;
      highlights.set(slot.championId, Math.max(highlights.get(slot.championId) ?? 0, min));
    }
  }
  for (const [id, min] of highlights) {
    const allocated = sum([...board, ...bench].filter((unit) => unit.championId === id).map((unit) => copiesAtStar(unit.starLevel)));
    const unfilled = bench.filter((unit) => !unit.championId);
    if (!allocated && !pending[id] && highlights.size === 1 && unfilled.length === 1 &&
        benchVisible && copiesAtStar(unfilled[0].starLevel) === 1 && !proven.has(id)) {
      bench = bench.map((unit) => unit === unfilled[0] ? { ...unit, championId: id, source: 'inferred' } : unit);
      if (min > 1) pending[id] = min - 1;
    } else if (allocated + (pending[id] ?? 0) < min) {
      pending[id] = min - allocated;
    }
  }

  return {
    frame, round: tele?.round ?? prev.round, level: tele?.level ?? prev.level, match: prev.match,
    trackedBench: bench, trackedBoard: board, pending, inferredBoard: inference, inferenceKey,
    lastTraits: visible ? traits : prev.lastTraits, lastTraitsAt: visible ? now : prev.lastTraitsAt, benchBarVisible: benchVisible,
    knownOwnedIds: owned(), unknownSince: bench.some((unit) => !unit.championId) ? prev.unknownSince ?? now : null,
  };
}

export function getRosterUnits(state: RosterState, now = Date.now()) {
  const recent = isVisionEvidenceFresh(state.lastTraitsAt, now);
  const certain = new Set(recent ? state.inferredBoard?.lockedCertainIds ?? [] : []);
  const board = new Map(state.trackedBoard.filter((unit) => unit.source !== 'inferred' || certain.has(unit.championId)).map((unit) => [unit.championId, unit]));
  for (const id of recent ? state.inferredBoard?.lockedCertainIds ?? [] : []) {
    if (!board.has(id)) board.set(id, { championId: id, starLevel: null, source: 'inferred' });
  }
  // Keep historical inference for display, but expire it as evidence for live scoring.
  return { board: [...board.values()], bench: state.trackedBench };
}

export function parseRosterSync(raw: unknown, s19: S19DataBundle) {
  let value: unknown;
  try { value = typeof raw === 'string' && raw.length <= 12_000 ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) : raw; }
  catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { board, bench } = value as { board?: unknown; bench?: unknown };
  if (!Array.isArray(board) || !Array.isArray(bench) || board.length > 12 || bench.length > 9) return null;
  const ids = new Map(s19.catalog.champions.flatMap((unit) => [[unit.id, unit.id], [unit.name, unit.id]]));
  const clean = (list: unknown[]): Unit[] => list.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const { id, stars } = entry as { id?: unknown; stars?: unknown };
    if (typeof id !== 'string' || (stars !== 1 && stars !== 2 && stars !== 3)) return [];
    const championId = ids.get(id.trim());
    return championId ? [{ championId, starLevel: stars, source: 'auto' }] : [];
  });
  const cleanBoard = clean(board);
  const cleanBench = clean(bench);
  // Invalid/obscured results must not clear any tracked units or shift subsequent bench identities.
  if (cleanBoard.length !== board.length || cleanBench.length !== bench.length || !(cleanBoard.length + cleanBench.length) ||
      new Set(cleanBoard.map((unit) => unit.championId)).size !== cleanBoard.length) return null;
  return { board: cleanBoard, bench: cleanBench };
}

export function applyRosterSync(state: RosterState, raw: unknown, s19: S19DataBundle): RosterState {
  const sync = parseRosterSync(raw, s19);
  if (!sync) return state;
  const occupied = state.trackedBench.slice().sort((a, b) => a.slot - b.slot);
  const bench = state.benchBarVisible && occupied.length === sync.bench.length && occupied.every((slot, index) =>
    (!slot.starLevel || slot.starLevel === sync.bench[index].starLevel) && (!slot.championId || slot.championId === sync.bench[index].championId))
    ? occupied.map((slot, index) => ({ ...sync.bench[index], slot: slot.slot })) : state.trackedBench;
  const board = sync.board.length ? sync.board : state.trackedBoard;
  const applied = [...board, ...bench].flatMap((unit) => unit.championId ?? []);
  const pending = { ...state.pending };
  for (const id of applied) delete pending[id];
  return { ...state, trackedBoard: board, trackedBench: bench,
    inferredBoard: sync.board.length ? null : state.inferredBoard, inferenceKey: '',
    knownOwnedIds: [...new Set([...applied, ...Object.keys(pending).filter((id) => pending[id] > 0)])], pending,
    unknownSince: bench.some((unit) => !unit.championId) ? state.unknownSince : null };
}

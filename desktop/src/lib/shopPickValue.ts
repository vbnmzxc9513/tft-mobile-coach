import type { DetectedShopSlot, DetectedTraitSlot, LiveStatsBundle, S19DataBundle } from '../types';
import { getStageHorizonWeights } from './scoringEngine';

interface ShopPickValue {
  score: number | null;
  reason: string;
}

export function evaluateShopPickValues({
  s19,
  liveStats,
  shop,
  detectedTraits,
  boardUnitIds,
  pinnedCompId,
  currentLevel,
  stageNum,
}: {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  shop: DetectedShopSlot[];
  detectedTraits: DetectedTraitSlot[];
  boardUnitIds: string[];
  pinnedCompId: string | null;
  currentLevel: number;
  stageNum: number;
}) {
  const board = [...new Set(boardUnitIds)];
  const names = new Map(s19.catalog.champions.map((champion) => [champion.id, champion.name]));
  const traitsById = new Map(s19.catalog.traits.map((trait) => [trait.id, trait]));
  const uniqueTraits = new Set(s19.catalog.traits.filter((trait) => trait.unique).map((trait) => trait.name));
  const goal = liveStats.liveComps.find((comp) => comp.id === pinnedCompId);
  const curated = s19.comps.comps.find((comp) => comp.id === pinnedCompId);
  const goalIds = new Set(goal?.units ?? curated?.core_units ?? []);
  const coreIds = new Set(
    goal?.builds.map((unit) => unit.championId) ??
      curated?.carries.concat(curated.tanks).map((unit) => unit.champion_id) ?? []
  );
  const goalName = goal?.name ?? curated?.name;
  const { wNow, wEnd } = goalName ? getStageHorizonWeights(stageNum) : { wNow: 1, wEnd: 0 };

  const counts = new Map<string, number>();
  const getTraits = (id: string) => new Set(liveStats.champions[id]?.traits.filter((trait) => !uniqueTraits.has(trait)));
  for (const id of board) {
    for (const trait of getTraits(id)) counts.set(trait, (counts.get(trait) ?? 0) + 1);
  }
  if (!board.length) {
    for (const detected of detectedTraits) {
      const trait = traitsById.get(detected.traitId);
      const count = detected.count ?? 1;
      if (!trait || trait.unique || count <= 0) continue;
      counts.set(trait.name, Math.max(counts.get(trait.name) ?? 0, count));
    }
  }

  const source = board.length ? '已登記盤面' : counts.size ? '辨識羈絆' : '無盤面資料';
  const fullBoard = currentLevel > 0 && board.length >= currentLevel;
  const hasBoard = board.length > 0 || counts.size > 0;
  const missingBoardStats = board.some((id) => !liveStats.champions[id]);
  const values = new Map<number, ShopPickValue>();

  // Diminishing points for shared traits. The data pack has trait names, without activation thresholds.
  const traitValue = (count: number) => count < 2 ? 0 : 24 + 12 * Math.min(count - 2, 3);
  const goalValue = (id: string | null) => !id ? 0 : coreIds.has(id) ? 36 : goalIds.has(id) ? 24 : 0;

  for (const slot of shop) {
    const id = slot.championId;
    if (!id) continue;
    if (board.includes(id)) {
      values.set(slot.slot, { score: null, reason: '已上場，缺少星級與備戰區張數' });
      continue;
    }
    if (!hasBoard || !liveStats.champions[id] || missingBoardStats) {
      values.set(slot.slot, { score: null, reason: hasBoard ? '缺少棋子羈絆資料' : '請先登記目前上場棋子' });
      continue;
    }

    const added = getTraits(id);
    let best: { score: number; details: string[] } | undefined;
    for (const outgoing of fullBoard ? board : [null]) {
      const removed = outgoing ? getTraits(outgoing) : new Set<string>();
      const details: string[] = [];
      let traitDelta = 0;
      for (const trait of new Set([...added, ...removed])) {
        const oldCount = counts.get(trait) ?? 0;
        const newCount = oldCount + Number(added.has(trait)) - Number(removed.has(trait));
        const delta = traitValue(newCount) - traitValue(oldCount);
        traitDelta += delta;
        if (delta !== 0) details.push(`${trait} ${oldCount}→${newCount}`);
      }

      const goalDelta = goalValue(id) - goalValue(outgoing);
      if (goalDelta > 0) details.push(coreIds.has(id) ? '補目標核心' : '補目標陣容');
      if (goalDelta < 0) details.push('減少目標陣容成員價值');
      if (outgoing) details.unshift(`替換 ${names.get(outgoing) ?? outgoing}`);
      const score = wNow * traitDelta + wEnd * goalDelta;
      if (!best || score > best.score) best = { score, details };
    }
    if (best) {
      values.set(slot.slot, {
        score: Math.round(best.score),
        reason: best.details.join(' · ') || '羈絆與目標陣容無加成',
      });
    }
  }

  return { values, source, goalName };
}

import type { LiveCompStat, LiveDetectionFrame, LiveStatsBundle, S19DataBundle } from '../types';
import {
  computeNextPickRecommendations,
  computeRecommendedItems,
  DynamicTransitionBoard,
  evaluateDualCompScore,
  FlexRouteBranch,
  FlexRouteTreeSummary,
  getStageHorizonWeights,
  RoadmapStageNode,
} from './scoringEngine';

import { collectExplorationEvidence, evaluateRouteReadiness } from './explorationEngine';

export type ActivationWindowStatus = 'spike_now' | 'prepare' | 'late_cap' | 'too_late';

export interface CompRecommendation {
  comp: LiveCompStat;
  score: number; // Dual-horizon 0..100 total score
  transitionScore: number; // 0..100
  endgameScore: number; // 0..100
  econFitScore: number; // 0..100
  windowStatus: ActivationWindowStatus;
  windowBadge: string;
  actionNow: string;
  matchedUnitNames: string[];
  matchedTraitLabels: string[];
  inShopUnitNames: string[];
  matchedComponentCount: number;
  isPinned: boolean;
  transitionBoard: DynamicTransitionBoard;
  roadmap: RoadmapStageNode[];
  readiness: ReturnType<typeof evaluateRouteReadiness>;
}

export interface PivotSuggestion {
  reason: string;
  severity: 'urgent' | 'optional';
  currentComp: CompRecommendation;
  alternatives: CompRecommendation[];
}

export interface StageRecommendationResult {
  recommendations: CompRecommendation[];
  viableRecommendations: CompRecommendation[];
  topPick: CompRecommendation | null;
  pivotSuggestion: PivotSuggestion | null;
  routeTree: FlexRouteTreeSummary | null;
}

export function evaluateWindowStatus(
  comp: LiveCompStat,
  currentLevel: number,
  currentStageNum: number,
  isPinned: boolean
): { status: ActivationWindowStatus; badge: string; actionNow: string } {
  const actLv = comp.activationLevel;

  // Reroll comps (Lv5 / Lv6 / Lv7): penalize if player already passed activation level!
  if (actLv <= 7) {
    if (currentLevel > comp.maxViableLevel) {
      if (isPinned && currentLevel <= comp.maxViableLevel + 2) {
        return {
          status: 'late_cap',
          badge: `已過 ${actLv} 等啟動（成型補上限）`,
          actionNow: comp.howToPlay.late,
        };
      }
      return {
        status: 'too_late',
        badge: `⛔ 已過 ${actLv} 等啟動點（太晚了）`,
        actionNow: comp.howToPlay.missed,
      };
    }
    if (currentLevel === actLv || (actLv === 5 && currentLevel === 4 && currentStageNum <= 2)) {
      return {
        status: 'spike_now',
        badge: `🟢 正值 ${actLv} 等啟動點`,
        actionNow: comp.howToPlay.spike,
      };
    }
    return {
      status: 'prepare',
      badge: `🟡 準備中（${actLv} 等啟動）`,
      actionNow: comp.howToPlay.early,
    };
  }

  // Fast 8 / Standard 4-cost comps
  if (actLv === 8) {
    if (currentLevel === 8 || (currentLevel === 7 && currentStageNum >= 4)) {
      return {
        status: 'spike_now',
        badge: '🟢 正值 8 等啟動點',
        actionNow: comp.howToPlay.spike,
      };
    }
    if (currentLevel >= 9) {
      return {
        status: 'late_cap',
        badge: '🔵 成型補 9 等上限',
        actionNow: comp.howToPlay.late,
      };
    }
    return {
      status: 'prepare',
      badge: '🟡 過渡存錢（4-2 拉 8 啟動）',
      actionNow: comp.howToPlay.early,
    };
  }

  // Fast 9 comps
  if (currentLevel >= 9) {
    return {
      status: 'spike_now',
      badge: '🟢 正值 9 等上限啟動',
      actionNow: comp.howToPlay.spike,
    };
  }
  if (currentLevel >= 7 && currentStageNum >= 4) {
    return {
      status: 'prepare',
      badge: '🟡 準備速 9（需高血／經濟）',
      actionNow: comp.howToPlay.early,
    };
  }
  return {
    status: 'prepare',
    badge: '🟡 連勝高血再考慮速 9',
    actionNow: comp.howToPlay.early,
  };
}

export function computeStageCompRecommendations(params: {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  currentStageNum: number; // 2, 3, 4, 5
  currentLevel: number; // 4..9
  selectedComponentIds: string[];
  boardUnitIds: string[];
  boardCopyIds?: string[];
  benchUnitIds?: string[];
  currentHp?: number | null;
  gold?: number | null;
  detection: LiveDetectionFrame | null;
  pinnedCompId: string | null;
  searchText?: string;
  goldPr?: number;
}): StageRecommendationResult {
  const {
    s19,
    liveStats,
    currentStageNum,
    currentLevel,
    selectedComponentIds,
    boardUnitIds,
    boardCopyIds,
    benchUnitIds = [],
    currentHp = null,
    gold = null,
    detection,
    pinnedCompId,
    searchText = '',
    goldPr,
  } = params;

  const liveComps = liveStats.liveComps;
  const evidence = collectExplorationEvidence(s19.catalog, boardUnitIds, benchUnitIds, selectedComponentIds, detection, gold, boardCopyIds);
  const effectiveComponentCounts = evidence.components;
  const effectiveComponents = new Set(effectiveComponentCounts.keys());
  const shopAndBenchIds = new Set([...evidence.affordableShop, ...benchUnitIds]);

  const keyword = searchText.trim().toLowerCase();
  const tokens = keyword ? keyword.split(/[\s,，、/]+/).filter(Boolean) : [];

  const traitNames = new Map(s19.catalog.traits.map((trait) => [trait.id, trait.name]));
  const detectedTraitCounts = new Map<string, number>();
  for (const trait of detection?.activeTraits ?? []) {
    const name = trait.name || traitNames.get(trait.traitId);
    if (name) detectedTraitCounts.set(name, Math.max(detectedTraitCounts.get(name) ?? 0, trait.count ?? 1));
  }

  const scored: CompRecommendation[] = liveComps.map((comp) => {
    const isPinned = pinnedCompId === comp.id;
    const timing = evaluateWindowStatus(comp, currentLevel, currentStageNum, isPinned);
    const readiness = evaluateRouteReadiness(comp, evidence, currentLevel, currentHp, currentStageNum);
    const dual = evaluateDualCompScore({
      comp,
      stageNum: currentStageNum,
      currentLevel,
      boardUnitIds,
      benchUnitIds,
      seenPoolIds: shopAndBenchIds,
      unitFit: readiness.unitFit,
      itemFit: readiness.itemFit,
      goldPr,
      windowStatus: timing.status,
      s19,
      liveStats,
    });

    // Traits corroborate the route when its core or retained units actually carry them.
    const relevantIds = new Set([
      ...comp.builds.map((build) => build.championId),
      ...dual.transitionBoard.units.filter((unit) => evidence.owned.has(unit.championId)).map((unit) => unit.championId),
    ]);
    let traitFit = 0;
    const matchedTraitLabels: string[] = [];
    for (const [name, count] of detectedTraitCounts) {
      if (count <= 0) continue;
      const carriers = [...relevantIds].filter((id) => liveStats.champions[id]?.traits.includes(name)).length;
      if (!carriers) continue;
      traitFit += Math.min(count, carriers, 3) * 2;
      matchedTraitLabels.push(name);
    }
    traitFit = Math.min(8, traitFit);

    const inShopUnitNames: string[] = [];
    const matchedUnitNames: string[] = [];
    comp.units.forEach((id, index) => {
      const name = comp.unitNames[index] || id;
      if (evidence.owned.has(id)) matchedUnitNames.push(name);
      if (evidence.shopCosts.has(id)) inShopUnitNames.push(name);
    });
    const matchedComponentCount = comp.keyComponents.filter((cid) => effectiveComponents.has(cid)).length;

    let keywordBonus = 0;
    if (tokens.length > 0) {
      const hay = `${comp.name} ${comp.unitNames.join(' ')} ${comp.activationLabel} ${comp.builds.map((b) => b.items.join(' ')).join(' ')}`.toLowerCase();
      keywordBonus = tokens.filter((t) => hay.includes(t)).length * 6;
    }

    let actionNow = timing.actionNow;
    if (typeof goldPr === 'number' && timing.status !== 'too_late') {
      if (comp.activationLevel >= 9) {
        if (goldPr < 35) {
          actionNow = `⚠️ 目前經濟偏少（PR ${goldPr}），不建議強衝 9 等，優先 8 等穩血！${actionNow}`;
        } else if (goldPr >= 75) {
          actionNow = `💰 經濟大領先（PR ${goldPr}），非常適合衝 9 等上限！${actionNow}`;
        }
      } else if (comp.activationLevel === 8) {
        if (goldPr < 25 && currentStageNum >= 4) {
          actionNow = `⚠️ 目前經濟吃緊（PR ${goldPr}），4 階段升 8 預算有限，先鎖定二星前排止血再補副角。${actionNow}`;
        }
      } else if (comp.activationLevel <= 6 && timing.status === 'spike_now' && goldPr >= 70) {
        actionNow = `💰 經濟健康（PR ${goldPr}），可穩卡 50 金利息慢刷追三星。${actionNow}`;
      }
    }

    return {
      comp,
      score: Math.max(10, Math.min(99, Math.round(dual.totalScore + (traitFit + keywordBonus - readiness.riskPenalty) * dual.timingGate))),
      transitionScore: Math.max(10, Math.min(99, Math.round(dual.transitionScore + traitFit))),
      endgameScore: dual.endgameScore,
      econFitScore: dual.econFitScore,
      windowStatus: timing.status,
      windowBadge: timing.badge,
      actionNow,
      matchedUnitNames,
      matchedTraitLabels,
      inShopUnitNames,
      matchedComponentCount,
      isPinned,
      transitionBoard: dual.transitionBoard,
      roadmap: dual.roadmap,
      readiness,
    };
  });

  scored.sort((a, b) => b.score - a.score);
  const viable = scored.filter((r) => r.windowStatus !== 'too_late');
  const topPick = viable[0] || scored[0] || null;

  // Build Flex Route Tree (Version A Branching + Version C Vertical Roadmap)
  const branchCandidates = (viable.length >= 3 ? viable : scored).slice(0, 4);
  const pinnedRec = pinnedCompId ? scored.find((r) => r.comp.id === pinnedCompId) : null;
  const branchList: CompRecommendation[] = [];
  if (pinnedRec && pinnedRec.windowStatus !== 'too_late') {
    branchList.push(pinnedRec);
  }
  for (const r of branchCandidates) {
    if (!branchList.some((x) => x.comp.id === r.comp.id)) {
      branchList.push(r);
    }
    if (branchList.length >= 3) break;
  }

  const branches: FlexRouteBranch[] = branchList.map((r) => ({
    comp: r.comp,
    totalScore: r.score,
    transitionScore: r.transitionScore,
    endgameScore: r.endgameScore,
    econFitScore: r.econFitScore,
    windowStatus: r.windowStatus,
    windowBadge: r.windowBadge,
    actionNow: r.actionNow,
    transitionBoard: r.transitionBoard,
    roadmap: r.roadmap,
    isPinned: r.isPinned,
  }));

  const primaryBranch = branches[0] || null;
  const { nextPicks, transitionHighlightIds } = computeNextPickRecommendations({
    s19,
    liveStats,
    stageNum: currentStageNum,
    currentLevel,
    boardUnitIds,
    effectiveComponentIds: effectiveComponents,
    detection,
    topBranches: branches,
    pinnedCompId,
  });

  const recommendedItems = computeRecommendedItems({
    s19,
    liveStats,
    effectiveComponentCounts,
    topViableComps: viable.map((v) => v.comp),
    transitionBoard: primaryBranch?.transitionBoard || null,
  });

  const routeTree: FlexRouteTreeSummary | null = primaryBranch
    ? {
        stageWeights: getStageHorizonWeights(currentStageNum),
        activeTransitionBoard: primaryBranch.transitionBoard,
        branches,
        nextPicks,
        recommendedItems,
        transitionHighlightIds,
      }
    : null;

  // Pivot Advisor Logic
  let pivotSuggestion: PivotSuggestion | null = null;
  if (pinnedRec) {
    const alternatives = viable.filter((r) => r.comp.id !== pinnedCompId).slice(0, 2);
    if (alternatives.length > 0) {
      if (pinnedRec.windowStatus === 'too_late') {
        pivotSuggestion = {
          reason: `你原本釘選的「${pinnedRec.comp.name}」是 ${pinnedRec.comp.activationLevel} 等啟動陣容，現在已 Lv${currentLevel} 錯過最佳啟動點！建議立刻轉陣保分：`,
          severity: 'urgent',
          currentComp: pinnedRec,
          alternatives,
        };
      } else if (alternatives[0].score >= pinnedRec.score + 8) {
        pivotSuggestion = {
          reason: `依雙視角評分（過渡＋終陣＋經濟 PR），有明顯更高分且更順手的轉陣路線，要維持原陣還是轉陣？`,
          severity: 'optional',
          currentComp: pinnedRec,
          alternatives,
        };
      }
    }
  }

  return {
    recommendations: scored,
    viableRecommendations: viable,
    topPick,
    pivotSuggestion,
    routeTree,
  };
}

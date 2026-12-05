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
  benchUnitIds?: string[];
  currentHp?: number | null;
  poolChampionIds: string[]; // Accumulated auto-detected shop units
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
    benchUnitIds = [],
    currentHp = null,
    poolChampionIds,
    detection,
    pinnedCompId,
    searchText = '',
    goldPr,
  } = params;

  const liveComps = liveStats.liveComps;
  const craftableCompMap = new Map(s19.catalog.craftable_items.map((i) => [i.id, i.components]));

  // Combine user-selected components + auto-detected items (preserving component multiplicity)
  const effectiveComponentCounts = new Map<string, number>();
  const addComp = (id: string) => {
    effectiveComponentCounts.set(id, (effectiveComponentCounts.get(id) || 0) + 1);
  };
  for (const id of selectedComponentIds) addComp(id);
  if (detection?.items) {
    for (const detItem of detection.items) {
      if (detItem.itemId.startsWith('DA_Component_')) {
        addComp(detItem.itemId);
      } else {
        for (const baseComp of craftableCompMap.get(detItem.itemId) || []) {
          addComp(baseComp);
        }
      }
    }
  }
  const effectiveComponents = new Set<string>(effectiveComponentCounts.keys());

  // Combine board units + accumulated pool units + currently visible shop units
  const seenUnits = new Set<string>([...boardUnitIds, ...benchUnitIds, ...poolChampionIds]);
  if (detection?.shop) {
    for (const slot of detection.shop) {
      if (slot.championId) seenUnits.add(slot.championId);
    }
  }

  const keyword = searchText.trim().toLowerCase();
  const tokens = keyword ? keyword.split(/[\s,，、/]+/).filter(Boolean) : [];

  // Map live-detected left-side board traits to Chinese trait names (with count weights)
  const detectedTraitWeight = new Map<string, number>();
  if (detection?.activeTraits?.length) {
    const traitIdToName = new Map(s19.catalog.traits.map((t) => [t.id, t.name]));
    for (const tr of detection.activeTraits) {
      const name = tr.name || traitIdToName.get(tr.traitId);
      if (!name) continue;
      const weight = Math.max(1, Math.min(4, tr.count ?? 2));
      detectedTraitWeight.set(name, Math.max(detectedTraitWeight.get(name) || 0, weight));
    }
  }

  const scored: CompRecommendation[] = liveComps.map((comp) => {
    const isPinned = pinnedCompId === comp.id;
    const timing = evaluateWindowStatus(comp, currentLevel, currentStageNum, isPinned);

    const dual = evaluateDualCompScore({
      comp,
      stageNum: currentStageNum,
      currentLevel,
      boardUnitIds,
      seenPoolIds: seenUnits,
      effectiveComponentIds: effectiveComponents,
      goldPr,
      windowStatus: timing.status,
      s19,
      liveStats,
    });

    // Strong live-detected trait synergy boost: comps matching active board traits jump to the top
    let liveTraitBonus = 0;
    const matchedTraitLabels: string[] = [];
    if (detectedTraitWeight.size > 0 && timing.status !== 'too_late') {
      const compTraits = new Set<string>();
      for (const uid of comp.units) {
        const ch = liveStats.champions[uid];
        if (ch?.traits) {
          for (const tName of ch.traits) compTraits.add(tName);
        }
      }
      let matchedWeight = 0;
      for (const [tName, w] of detectedTraitWeight.entries()) {
        if (compTraits.has(tName)) {
          matchedWeight += w;
          matchedTraitLabels.push(w > 1 ? `${tName}(${w})` : tName);
        }
      }
      if (matchedWeight > 0) {
        liveTraitBonus = Math.min(34, Math.round(matchedWeight * 7.5));
      } else {
        // Gentle penalty for comps completely unrelated to your active board traits
        liveTraitBonus = -8;
      }
    }

    const currentShopIds = new Set(
      (detection?.shop || []).map((s) => s.championId).filter((id): id is string => Boolean(id))
    );
    const inShopUnitNames: string[] = [];
    const matchedUnitNames: string[] = [];
    comp.units.forEach((uid, idx) => {
      const uName = comp.unitNames[idx] || uid;
      if (seenUnits.has(uid)) {
        matchedUnitNames.push(uName);
      }
      if (currentShopIds.has(uid)) {
        inShopUnitNames.push(uName);
      }
    });
    const benchFit = Math.min(12, [...new Set(benchUnitIds)].filter((id) => comp.units.includes(id)).length * 3);
    const survivalFit = currentHp != null && currentHp <= 35 && comp.activationLevel > currentLevel
      ? -Math.min(15, (comp.activationLevel - currentLevel) * 5) : 0;
    const liveShopBonus = timing.status !== 'too_late' ? Math.min(15, inShopUnitNames.length * 5) : 0;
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
      score: Math.max(10, Math.min(99, Math.round(dual.totalScore + liveTraitBonus + liveShopBonus + keywordBonus + benchFit + survivalFit))),
      transitionScore: Math.max(10, Math.min(99, Math.round(dual.transitionScore + liveTraitBonus * 0.85 + liveShopBonus))),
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

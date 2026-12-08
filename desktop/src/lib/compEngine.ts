import { withCompRuleText } from './ruleText';
import type { LiveCompStat, LiveDetectionFrame, LiveStatsBundle, S19DataBundle } from '../types';
import { withCompStrategy } from '../../shared/compStrategy';
import {
  applyBuildOverrides,
  evaluateCompVariants,
  type CompVariantEvaluation,
  type MatchSpecialContext,
} from '../../shared/compVariants';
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
import { buildFirstUnlockRefreshAdvice, buildRerollAdvice } from './shopFeasibility';
import { evaluateUnlockRequirements, getCompCoreIds, getDecisionShopOffers, resolveDecisionUnlockTasks, type ConfirmedUnlocks, type UnlockTaskResolution } from './unlockState';
import { getFreshDecisionFrame } from './visionFreshness';
import {
  buildCatalogItemNameMap,
  buildCompVariantSummary,
  buildMatchSpecialContext,
  evaluateCompEligibility,
  type AugmentChoices,
  type CompVariantSummary,
} from './strategy';
import { emptyMatchSpecialState, mergeDetectedSpecials, type MatchSpecialState } from './matchSpecials';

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
  variantEvaluation?: CompVariantEvaluation;
  variantSummary?: CompVariantSummary | null;
  fitReasons?: string[];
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
  augmentChoices?: AugmentChoices;
  confirmedUnlocks?: ConfirmedUnlocks;
  confirmedOwnedIds?: readonly string[];
  now?: number;
  unlockTasks?: UnlockTaskResolution;
  specialState?: MatchSpecialState | null;
  matchSpecialContext?: MatchSpecialContext | null;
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
    pinnedCompId,
    augmentChoices,
    specialState,
    matchSpecialContext,
    searchText = '',
    goldPr,
  } = params;

  const champions = new Map(s19.catalog.champions.map((champion) => [champion.id, champion]));
  const itemNames = buildCatalogItemNameMap(s19.catalog);
  const frame = getFreshDecisionFrame(params.detection, params.now);
  const shop = getDecisionShopOffers(frame, s19.catalog, params.now);
  const detection = frame && { ...frame, shop };
  const evidence = collectExplorationEvidence(s19.catalog, boardUnitIds, benchUnitIds, selectedComponentIds, detection, gold, boardCopyIds);
  const effectiveComponentCounts = evidence.components;
  const effectiveComponents = new Set(effectiveComponentCounts.keys());
  const shopAndBenchIds = new Set([...evidence.affordableShop, ...benchUnitIds]);
  const effectiveUnlockTasks = resolveDecisionUnlockTasks(s19.catalog, params.unlockTasks,
    params.confirmedOwnedIds ?? evidence.owned.keys(), shop, params.confirmedUnlocks, null, s19.rules);
  const visibleUnlocks = new Map(Object.entries(effectiveUnlockTasks.statuses));
  const fusedSpecials = mergeDetectedSpecials(
    specialState ?? emptyMatchSpecialState,
    detection?.items,
    s19.catalog,
  );
  const specialContext = buildMatchSpecialContext({
    specialState: fusedSpecials,
    equippedItemIds: (detection?.items ?? []).map((item) => item.itemId),
    augmentChoices,
    unlockTasks: effectiveUnlockTasks,
    extraContext: matchSpecialContext,
  });

  const keyword = searchText.trim().toLowerCase();
  const tokens = keyword ? keyword.split(/[\s,，、/]+/).filter(Boolean) : [];

  const traitNames = new Map(s19.catalog.traits.map((trait) => [trait.id, trait.name]));
  const detectedTraitCounts = new Map<string, number>();
  for (const trait of detection?.traitPanelVisible === false ? [] : detection?.activeTraits ?? []) {
    if (!Number.isFinite(trait.confidence) || trait.confidence < 0.8
      || !Number.isInteger(trait.count) || trait.count == null || trait.count < 1 || trait.count > 10) continue;
    const name = trait.name || traitNames.get(trait.traitId);
    if (name) detectedTraitCounts.set(name, Math.max(detectedTraitCounts.get(name) ?? 0, trait.count));
  }

  const setNumber = s19.current?.set ?? s19.catalog?.set ?? s19.rules?.set;
  const scored = liveStats.liveComps.flatMap<CompRecommendation>((rawComp) => {
    if (evaluateCompEligibility(setNumber, rawComp, augmentChoices, s19.rules, specialContext).status !== 'eligible') return [];
    const compWithStrategy = withCompRuleText(withCompStrategy(rawComp, champions, setNumber, s19.rules), s19.rules);
    const variantEvaluation = evaluateCompVariants(setNumber, compWithStrategy, specialContext, s19.rules);
    if (variantEvaluation.blocked) return [];
    const comp = variantEvaluation.buildOverrides.length > 0
      ? {
          ...compWithStrategy,
          builds: applyBuildOverrides(compWithStrategy.builds, variantEvaluation.buildOverrides, itemNames),
        }
      : compWithStrategy;
    const variantSummary = buildCompVariantSummary(s19, variantEvaluation);
    const variantEvaluatedItemIds = new Set(
      variantEvaluation.matchedConditions
        .filter((cond) => cond.clause.kind === 'emblem' || cond.clause.kind === 'artifact')
        .map((cond) => cond.clause.id),
    );
    const unlockRequirement = evaluateUnlockRequirements(getCompCoreIds(comp), effectiveUnlockTasks);
    if (unlockRequirement.blocked) return [];
    const isPinned = pinnedCompId === comp.id;
    const timing = evaluateWindowStatus(comp, currentLevel, currentStageNum, isPinned);
    const readiness = evaluateRouteReadiness(
      comp,
      evidence,
      currentLevel,
      currentHp,
      currentStageNum,
      effectiveUnlockTasks,
      variantEvaluatedItemIds,
    );
    const dual = evaluateDualCompScore({
      comp,
      stageNum: currentStageNum,
      currentLevel,
      boardUnitIds,
      benchUnitIds,
      seenPoolIds: shopAndBenchIds,
      unlockTasks: effectiveUnlockTasks,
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
    if (comp.activationLevel <= 7 && timing.status === 'spike_now') {
      actionNow = currentLevel === comp.activationLevel ? buildRerollAdvice({
        targetIds: comp.strategy.rerollTargetIds, s19, level: currentLevel,
        gold, hp: currentHp, owned: evidence.owned, unlocks: visibleUnlocks,
      }) : comp.howToPlay.early;
    }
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
      }
    }
    if (timing.status !== 'too_late') {
      const firstRefresh = buildFirstUnlockRefreshAdvice(unlockRequirement.pendingIds, s19, currentLevel, gold, visibleUnlocks);
      if (firstRefresh) actionNow = firstRefresh;
    }
    if (unlockRequirement.reasons.length) actionNow = `${unlockRequirement.reasons.join('；')}。${actionNow}`;

    return [{
      comp,
      score: Math.max(
        10,
        Math.min(
          99,
          Math.round(
            dual.totalScore
            + (traitFit + keywordBonus + variantEvaluation.scoreDelta - readiness.riskPenalty) * dual.timingGate
            - unlockRequirement.penalty,
          ),
        ),
      ),
      transitionScore: Math.max(10, Math.min(99, Math.round(dual.transitionScore + traitFit))),
      endgameScore: Math.max(15, Math.min(99, Math.round(dual.endgameScore + variantEvaluation.scoreDelta * 0.7))),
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
      variantEvaluation,
      variantSummary,
      fitReasons: variantSummary?.fitReasons ?? [],
    }];
  });

  scored.sort((a, b) => b.score - a.score);
  const viable = scored.filter((r) => r.windowStatus !== 'too_late');
  const topPick = viable[0] || null;

  // Build Flex Route Tree (Version A Branching + Version C Vertical Roadmap)
  const branchCandidates = viable.slice(0, 4);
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
    shop,
    unlockTasks: effectiveUnlockTasks,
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

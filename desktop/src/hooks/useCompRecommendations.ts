import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type {
  BugReportUiSnapshot,
  CompGuide,
  LiveCompStat,
  LiveStatsBundle,
  MatchReadings,
  OverlayConfig,
  ReadingSource,
  S19DataBundle,
  TftOverlayApi,
} from '../types';
import { getFreshDecisionFrame } from '../lib/visionFreshness';
import { getDecisionShopOffers } from '../lib/unlockState';
import { computeLockedPlan, countUnits, targetFromGuide } from '../lib/lockedPlanEngine';
import { computeStageCompRecommendations } from '../lib/compEngine';
import { evaluateShopPickValues } from '../lib/shopPickValue';
import { buildMatchSpecialContext, describeRouteBlock } from '../lib/strategy';
import { withCompStrategy } from '../../shared/compStrategy';
import { evaluateGoldPr } from '../lib/economyEngine';
import { formatMatchSpecialsSummary, hasAnyMatchSpecials } from '../lib/matchSpecials';
import { RagRetrievalResult, retrieveLocalRagContext } from '../lib/ragRetriever';
import type { MatchStateValue } from './useMatchState';

const noConfirmedOwnedIds: readonly string[] = [];

const sourceName = (source: ReadingSource) =>
  ({ auto: '自動', auto_recent: '上次自動', manual: '手動', inferred: '推論', unverified: '未偵測' })[source];

interface UseCompRecommendationsParams {
  api: TftOverlayApi;
  s19: S19DataBundle | null;
  liveStats: LiveStatsBundle | null;
  config: OverlayConfig | null;
  s19Ref: MutableRefObject<S19DataBundle | null>;
  liveStatsRef: MutableRefObject<LiveStatsBundle | null>;
  configRef: MutableRefObject<OverlayConfig | null>;
  match: MatchStateValue;
}

export function useCompRecommendations({
  api,
  s19,
  liveStats,
  config,
  s19Ref,
  liveStatsRef,
  configRef,
  match,
}: UseCompRecommendationsParams) {
  const {
    detection,
    readings,
    currentHp,
    decisionGold,
    stageNum,
    currentLevel,
    currentRound,
    currentGold,
    hasEconomy,
    selectedComponentIds,
    augmentChoices,
    augmentChoicesRef,
    manualBoard,
    roster,
    boardUnitIds,
    benchUnitIds,
    boardCopyIds,
    boardSource,
    benchSource,
    unknownBenchCount,
    decisionDetection,
    decisionShop,
    unlockTasks,
    fusedSpecialState,
    poolUnitIds,
  } = match;

  const goldEvaluation = useMemo(
    () =>
      evaluateGoldPr({
        round: currentRound,
        stageNum,
        currentLevel,
        gold: currentGold,
        config: s19?.rules.economy_benchmarks,
        rules: s19?.rules,
      }),
    [currentRound, stageNum, currentLevel, currentGold, s19?.rules]
  );

  const stageLabel = `${currentRound || '回合未偵測'} · ${currentLevel ? `Lv${currentLevel}` : '等級未偵測'}`;
  const stageContextFull = `${stageLabel} · ${
    readings.gold.value == null
      ? '金錢未偵測'
      : `${currentGold}金${readings.gold.source === 'auto_recent' ? '（上次自動）' : ''}`
  }${hasEconomy ? `（PR ${goldEvaluation.pr}）` : ''}`;

  const selectedComponentNames = useMemo(() => {
    if (!s19) return [];
    const nameMap = new Map(s19.catalog.components.map((c) => [c.id, c.short_name]));
    return selectedComponentIds.map((id) => nameMap.get(id) || id);
  }, [s19, selectedComponentIds]);

  const configuredPinnedId = config?.pinnedCompId ?? null;
  const configuredPin =
    liveStats?.liveComps.find((comp) => comp.id === configuredPinnedId) ??
    s19?.comps.comps.find((guide) => guide.id === configuredPinnedId);
  const specialContext = useMemo(
    () =>
      buildMatchSpecialContext({
        specialState: fusedSpecialState,
        equippedItemIds: (decisionDetection?.items ?? []).map((item) => item.itemId),
        augmentChoices,
        unlockTasks,
      }),
    [fusedSpecialState, decisionDetection?.items, augmentChoices, unlockTasks],
  );
  const pinnedBlock = s19 && describeRouteBlock(s19, configuredPin, augmentChoices, unlockTasks, specialContext);
  const pinnedCompId = pinnedBlock ? null : configuredPinnedId;

  const recommendationResult = useMemo(() => {
    if (!s19 || !liveStats || !stageNum || !currentLevel) {
      return {
        recommendations: [],
        viableRecommendations: [],
        topPick: null,
        pivotSuggestion: null,
        routeTree: null,
      };
    }
    return computeStageCompRecommendations({
      s19,
      liveStats,
      currentStageNum: stageNum,
      currentLevel,
      selectedComponentIds,
      boardUnitIds,
      boardCopyIds,
      benchUnitIds,
      currentHp,
      gold: decisionGold,
      detection: decisionDetection,
      pinnedCompId,
      augmentChoices,
      confirmedOwnedIds: noConfirmedOwnedIds,
      unlockTasks,
      specialState: fusedSpecialState,
      goldPr: hasEconomy && readings.gold.source !== 'auto_recent' ? goldEvaluation.pr : undefined,
    });
  }, [
    s19,
    liveStats,
    stageNum,
    currentLevel,
    selectedComponentIds,
    boardUnitIds,
    boardCopyIds,
    benchUnitIds,
    currentHp,
    hasEconomy,
    decisionGold,
    readings.gold.source,
    decisionDetection,
    pinnedCompId,
    augmentChoices,
    unlockTasks,
    fusedSpecialState,
    currentRound,
    goldEvaluation.pr,
  ]);

  const shopEvaluation = useMemo(
    () =>
      s19 && liveStats
        ? evaluateShopPickValues({
            s19,
            liveStats,
            shop: decisionShop,
            unlockTasks,
            augmentChoices,
            detectedTraits: decisionDetection?.activeTraits ?? [],
            boardReliable:
              manualBoard !== null ||
              (Boolean(decisionDetection?.tftWindowFound) &&
                !decisionDetection?.augmentModalActive &&
                ((boardSource === 'auto' && currentLevel > 0 && boardUnitIds.length >= currentLevel) ||
                  (boardSource === 'inferred' &&
                    roster.inferredBoard?.confidence === 'high' &&
                    boardUnitIds.length >= currentLevel))),
            boardUnitIds,
            boardCopyIds,
            benchUnitIds,
            pinnedCompId,
            currentLevel,
            stageNum,
          })
        : null,
    [
      s19,
      liveStats,
      decisionDetection,
      decisionShop,
      unlockTasks,
      augmentChoices,
      boardUnitIds,
      boardCopyIds,
      benchUnitIds,
      pinnedCompId,
      currentLevel,
      stageNum,
      manualBoard,
      boardSource,
      roster.inferredBoard?.confidence,
    ]
  );

  useEffect(() => {
    if (!detection || !shopEvaluation || !config?.showOnScreenHud || !api.setHudShopScores) return;
    const slots = detection.shop.flatMap(({ slot, championId }) => {
      const score = shopEvaluation.values.get(slot)?.score;
      return championId && score != null ? [{ slot, championId, score }] : [];
    });
    void api.setHudShopScores({ timestamp: detection.timestamp, slots }).catch(() => {});
  }, [api, detection, shopEvaluation, config?.showOnScreenHud]);

  const pinnedRoute = recommendationResult.recommendations.find((route) => route.comp.id === pinnedCompId);
  const pinnedComp = useMemo(() => {
    if (!pinnedCompId) return undefined;
    const live = pinnedRoute?.comp ?? liveStats?.liveComps.find((comp) => comp.id === pinnedCompId);
    if (live) {
      return !s19
        ? live
        : withCompStrategy(
            live,
            new Map(s19.catalog.champions.map((unit) => [unit.id, unit])),
            s19.current.set,
            s19.rules
          );
    }
    const guide = s19?.comps.comps.find((comp) => comp.id === pinnedCompId);
    return s19 && guide ? targetFromGuide(guide, s19) : undefined;
  }, [pinnedRoute?.comp, liveStats, pinnedCompId, s19]);

  const detectedItems = decisionDetection?.items;
  const lockedPlan = useMemo(() => {
    if (!s19 || !pinnedComp) return null;
    const componentIds = new Set(s19.catalog.components.map((item) => item.id));
    const autoComponents = (detectedItems ?? [])
      .filter((item) => componentIds.has(item.itemId))
      .map((item) => item.itemId);
    const chosen = countUnits(selectedComponentIds);
    for (const [id, count] of countUnits(autoComponents)) {
      chosen.set(id, Math.max(count, chosen.get(id) ?? 0));
    }
    return computeLockedPlan({
      comp: pinnedComp,
      round: readings.round.value,
      level: readings.level.value,
      gold: decisionGold,
      hp: currentHp,
      boardUnitIds,
      boardCopyIds,
      benchUnitIds,
      shop: decisionShop,
      confirmedOwnedIds: noConfirmedOwnedIds,
      unlockTasks,
      transitionUnitIds: pinnedRoute?.transitionBoard.units.map((unit) => unit.championId) ?? [],
      roadmap: pinnedRoute?.roadmap,
      componentIds: [...chosen].flatMap(([id, count]) => Array<string>(count).fill(id)),
      equippedItemIds: (detectedItems ?? []).map((item) => item.itemId),
      specialState: fusedSpecialState,
      augmentChoices,
      s19,
    });
  }, [
    s19,
    pinnedComp,
    pinnedRoute,
    readings,
    decisionGold,
    currentHp,
    boardUnitIds,
    boardCopyIds,
    benchUnitIds,
    decisionShop,
    detectedItems,
    selectedComponentIds,
    unlockTasks,
    fusedSpecialState,
    augmentChoices,
  ]);

  const transitionKey = [...(lockedPlan?.transitionUnitIds ?? [])].sort().join('|');
  const configReady = config != null;
  const allowPinnedHighlights = Boolean(pinnedComp);
  useEffect(() => {
    if (!configReady) return;
    void api.setTransitionUnits(transitionKey ? transitionKey.split('|') : [], allowPinnedHighlights, configuredPinnedId);
  }, [api, configReady, configuredPinnedId, transitionKey, allowPinnedHighlights]);

  const liveRagResult = useMemo<RagRetrievalResult | null>(() => {
    if (!s19 || !liveStats || !hasEconomy) return null;
    return retrieveLocalRagContext({
      query: `${stageLabel} 過渡 進牌 路線 裝備`,
      s19,
      liveStats,
      stageNum,
      currentLevel,
      goldEvaluation,
      boardUnitIds,
      selectedComponentNames,
      routeTree: recommendationResult.routeTree,
      topK: 5,
    });
  }, [
    s19,
    liveStats,
    stageLabel,
    hasEconomy,
    stageNum,
    currentLevel,
    goldEvaluation,
    boardUnitIds,
    selectedComponentNames,
    recommendationResult.routeTree,
  ]);

  const latest = {
    readings,
    hasEconomy,
    currentHp,
    stageNum,
    currentLevel,
    stageContextFull,
    goldEvaluation,
    selectedComponentIds,
    boardUnitIds,
    benchUnitIds,
    poolUnitIds,
    detection,
    decisionDetection,
    unlockTasks,
    fusedSpecialState,
    specialContext,
    routeTree: recommendationResult.routeTree,
    rosterDebug: {
      boardSource,
      benchSource,
      inferredBoard: roster.inferredBoard,
      unknownBenchCount,
    },
  };
  const latestRef = useRef(latest);
  latestRef.current = latest;

  const isRouteBlocked = useCallback(
    (route: LiveCompStat | CompGuide | undefined) => {
      const bundle = s19Ref.current;
      return Boolean(
        bundle && describeRouteBlock(
          bundle,
          route,
          augmentChoicesRef.current,
          latestRef.current.unlockTasks,
          latestRef.current.specialContext,
        ),
      );
    },
    [s19Ref, augmentChoicesRef]
  );

  const buildDetectedSummary = useCallback((): string | undefined => {
    const cur = latestRef.current;
    const catalog = s19Ref.current?.catalog;
    const nameById = new Map(catalog?.champions.map((unit) => [unit.id, unit.name]));
    const list = (ids: string[]) =>
      [...countUnits(ids)].map(([id, count]) => `${nameById.get(id) ?? id}×${count}`).join('、');
    const value = (reading: MatchReadings[keyof MatchReadings]) =>
      reading.value == null
        ? '未偵測'
        : `${reading.value}（${reading.source === 'auto' ? '自動' : reading.source === 'auto_recent' ? '上次自動' : '手動'}）`;
    const parts = [
      `回合 ${value(cur.readings.round)}／等級 ${value(cur.readings.level)}／金錢 ${value(cur.readings.gold)}`,
      `血量 ${value(cur.readings.hp)}`,
      `上場（${sourceName(cur.rosterDebug.boardSource)}）${list(cur.boardUnitIds) || '未偵測'}`,
      `備戰區（${sourceName(cur.rosterDebug.benchSource)}）${list(cur.benchUnitIds) || '未偵測'}${
        cur.rosterDebug.unknownBenchCount ? ` ＋${cur.rosterDebug.unknownBenchCount} 未知` : ''
      }`,
    ];
    const specialsSummary = formatMatchSpecialsSummary(cur.fusedSpecialState, catalog);
    if (specialsSummary) parts.push(specialsSummary);
    const det = getFreshDecisionFrame(cur.decisionDetection);
    if (!det || !catalog) return parts.join('｜');
    if (det.activeTraits?.length) {
      parts.push(`場上羈絆（自動）${det.activeTraits.map((t) => `${t.count ?? '?'} ${t.name}`).join('、')}`);
    }
    const shopChamps = getDecisionShopOffers(det, catalog)
      .filter((s) => s.name && !cur.unlockTasks?.tasks[s.championId]?.blocked)
      .map((s) => `${s.name}(${s.tier || '?'}級,#${s.avgPlace ?? '?'})`);
    if (shopChamps.length) parts.push(`目前商店：${shopChamps.join('、')}`);
    if (det.augmentModalActive) {
      const augs = det.augments.filter((a) => a.name).map((a) => `${a.name}(${a.rarityLabel || ''})`);
      if (augs.length) parts.push(`增幅選項：${augs.join('、')}`);
    }
    if (det.items.length) {
      parts.push(`偵測裝備：${det.items.map((i) => `${i.name}(${i.tier || '?'}級)`).join('、')}`);
    }
    return parts.length ? parts.join('｜') : undefined;
  }, [s19Ref]);

  const buildPinnedCompSummary = useCallback((): string | undefined => {
    const pinnedId = configRef.current?.pinnedCompId;
    const bundle = s19Ref.current;
    if (!pinnedId || !bundle) return undefined;
    const liveComp = liveStatsRef.current?.liveComps.find((c) => c.id === pinnedId);
    const curated = bundle.comps.comps.find((c) => c.id === pinnedId);
    if (describeRouteBlock(bundle, liveComp ?? curated, augmentChoicesRef.current, latestRef.current.unlockTasks, latestRef.current.specialContext)) {
      return undefined;
    }
    if (liveComp) {
      return `[${liveComp.tier}] ${liveComp.name}（${liveComp.activationLabel}，勝 ${liveComp.winRate}%，均 #${liveComp.avgPlace}）`;
    }
    return curated ? `${curated.name}（${curated.traits_summary}）` : undefined;
  }, [configRef, s19Ref, liveStatsRef, augmentChoicesRef]);

  const buildBugReportSnapshot = useCallback(
    (activeTab: string): BugReportUiSnapshot => {
      const cur = latestRef.current;
      const tree = cur.routeTree;
      return {
        activeTab,
        stageNum: cur.readings.round.value ? Number(cur.readings.round.value[0]) : null,
        currentRound: cur.readings.round.value,
        currentLevel: cur.readings.level.value,
        currentGold: cur.readings.gold.value,
        currentHp: cur.currentHp,
        readings: cur.readings,
        goldPr: cur.hasEconomy ? cur.goldEvaluation.pr : undefined,
        goldVerdict: cur.hasEconomy ? cur.goldEvaluation.verdictLabel : undefined,
        selectedComponentIds: [...cur.selectedComponentIds],
        boardUnitIds: [...cur.boardUnitIds],
        ...cur.rosterDebug,
        benchSlots: cur.detection?.benchSlots,
        benchUnitIds: [...cur.benchUnitIds],
        poolUnitIds: [...cur.poolUnitIds],
        specialState: hasAnyMatchSpecials(cur.fusedSpecialState)
          ? {
              emblems: cur.fusedSpecialState.emblems.map((entry) => ({
                ...entry,
                holderIds: [...entry.holderIds],
              })),
              artifacts: cur.fusedSpecialState.artifacts.map((entry) => ({
                ...entry,
                holderIds: [...entry.holderIds],
              })),
              openingEncounterId: cur.fusedSpecialState.openingEncounterId,
              openingNote: cur.fusedSpecialState.openingNote,
            }
          : undefined,
        pinnedCompId: configRef.current?.pinnedCompId || null,
        topBranchesSummary: tree?.branches.slice(0, 3).map((b) => ({
          id: b.comp.id,
          name: b.comp.name,
          tier: b.comp.tier,
          activationLevel: b.comp.activationLevel,
          totalScore: b.totalScore,
          transitionScore: b.transitionScore,
          endgameScore: b.endgameScore,
          transitionUnits: b.transitionBoard.units.map((u) => u.name),
        })),
        nextPicksSummary: tree?.nextPicks.slice(0, 6).map((p) => ({
          championId: p.championId,
          name: p.name,
          score: p.score,
          pickTag: p.pickTag,
          rollHitPct: p.rollHitPct,
          inShopNow: p.inShopNow,
        })),
      };
    },
    [configRef]
  );

  const getChatCoachContext = useCallback(
    (query: string) => {
      const cur = latestRef.current;
      const bundle = s19Ref.current;
      const stats = liveStatsRef.current;
      const compNameMap = new Map((bundle?.catalog.components || []).map((c) => [c.id, c.short_name]));
      const compNames = cur.selectedComponentIds.map((id) => compNameMap.get(id) || id);
      let retrieved: RagRetrievalResult | null = null;
      if (bundle && stats && cur.hasEconomy) {
        retrieved = retrieveLocalRagContext({
          query,
          s19: bundle,
          liveStats: stats,
          stageNum: cur.stageNum,
          currentLevel: cur.currentLevel,
          goldEvaluation: cur.goldEvaluation,
          boardUnitIds: cur.boardUnitIds,
          selectedComponentNames: compNames,
          routeTree: cur.routeTree,
          topK: 6,
        });
      }
      return {
        stageContext: cur.stageContextFull,
        selectedComponents: compNames,
        retrieved,
      };
    },
    [s19Ref, liveStatsRef]
  );

  return {
    goldEvaluation,
    stageContextFull,
    selectedComponentNames,
    pinnedBlock,
    pinnedComp,
    lockedPlan,
    recommendationResult,
    shopEvaluation,
    liveRagResult,
    isRouteBlocked,
    buildDetectedSummary,
    buildPinnedCompSummary,
    buildBugReportSnapshot,
    getChatCoachContext,
  };
}

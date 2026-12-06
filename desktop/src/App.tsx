import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Bug,
  Compass,
  EyeOff,
  FolderOpen,
  Maximize2,
  MessageSquare,
  Minimize2,
  MousePointerClick,
  Radar,
  Settings,
  X,
} from 'lucide-react';
import type {
  AppBuildInfo,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
  BugReportResult,
  BugReportUiSnapshot,
  MatchReadings,
  ReadingSource,
  ChatMessage,
  DataPackStatus,
  HudCalibration,
  LiveCompStat,
  LiveDetectionFrame,
  LiveStatsBundle,
  OverlayConfig,
  S19DataBundle,
} from './types';
import { getOverlayApi, isAndroidRuntime, isElectronRuntime } from './lib/bridge';
import { ageMatchReadings, applyDetectedTelemetry, emptyMatchReadings, READING_FRESH_MS, validRound } from './lib/matchReadings';
import { applyRosterSync, copiesAtStar, emptyRoster, getRosterUnits, updateRosterFromFrame } from './lib/shopTracker';
import { getFreshDecisionFrame, getNextVisionEvidenceDeadline } from './lib/visionFreshness';
import {
  emptyMatchUnlocks, getDecisionShopOffers, observeMatchUnlocks, recordManualUnlock, recordManualUnlockProgress,
  resolveDecisionUnlockTasks, resolveUnlockTasks, type MatchUnlockState,
} from './lib/unlockState';
import { computeLockedPlan, countUnits, targetFromGuide } from './lib/lockedPlanEngine';
import { computeStageCompRecommendations } from './lib/compEngine';
import { evaluateShopPickValues } from './lib/shopPickValue';
import { describeRouteBlock, type AugmentChoice, type AugmentChoices } from './lib/strategy';
import type { ShopUnlockStatus } from './lib/shopFeasibility';
import { withCompStrategy } from '../electron/compStrategy';
import { evaluateGoldPr, getDefaultRoundForStage } from './lib/economyEngine';
import { RagRetrievalResult, retrieveLocalRagContext } from './lib/ragRetriever';
import { LiveHudTab } from './components/LiveHudTab';
import { StatsTab } from './components/StatsTab';
import { CompAdvisorTab } from './components/CompAdvisorTab';
import { ReferenceTab } from './components/ReferenceTab';
import { ChatTab } from './components/ChatTab';
import { SettingsTab } from './components/SettingsTab';

type TabKey = 'live' | 'stats' | 'advisor' | 'reference' | 'chat' | 'settings';

const emptyAugmentChoices: AugmentChoices = {};
const noConfirmedOwnedIds: readonly string[] = [];

const sourceName = (source: ReadingSource) =>
  ({ auto: '自動', auto_recent: '上次自動', manual: '手動', inferred: '推論', unverified: '未偵測' })[source];

const BUG_QUICK_TAGS = ['辨識錯角色', '座標偏移', '陣容建議怪', '卡頓異常'] as const;

function formatTime(): string {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}


export const App: React.FC = () => {
  const api = useMemo(() => getOverlayApi(), []);

  const [s19, setS19] = useState<S19DataBundle | null>(null);
  const [liveStats, setLiveStats] = useState<LiveStatsBundle | null>(null);
  const [dataPackStatus, setDataPackStatus] = useState<DataPackStatus | null>(null);
  const [appBuildInfo, setAppBuildInfo] = useState<AppBuildInfo | null>(null);
  const [appUpdateCheck, setAppUpdateCheck] = useState<AppUpdateCheckResult | null>(null);
  const [appUpdateProgress, setAppUpdateProgress] = useState<AppUpdateDownloadProgress | null>(null);
  const [config, setConfig] = useState<OverlayConfig | null>(null);
  const [detection, setDetection] = useState<LiveDetectionFrame | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>('live');
  const [clickThrough, setClickThrough] = useState(false);
  const [compact, setCompact] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [pendingImage, setPendingImage] = useState<{ dataUrl: string; label: string } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [readings, setReadings] = useState<MatchReadings>(emptyMatchReadings);
  const hpReading = readings.hp;
  const currentHp = hpReading.source === 'auto_recent' ? null : hpReading.value;
  const decisionGold = readings.gold.source === 'auto_recent' ? null : readings.gold.value;
  const stageNum = readings.round.value ? Number(readings.round.value[0]) : 0;
  const currentLevel = readings.level.value ?? 0;
  const currentRound = readings.round.value ?? '';
  const currentGold = readings.gold.value ?? 0;
  const hasEconomy = stageNum >= 2 && readings.level.value != null && decisionGold != null;
  const [selectedComponentIds, setSelectedComponentIds] = useState<string[]>([]);
  const [augmentChoices, setAugmentChoices] = useState<AugmentChoices>(emptyAugmentChoices);
  const augmentChoicesRef = useRef(augmentChoices);
  const updateAugmentChoices = useCallback((choices: AugmentChoices) => {
    augmentChoicesRef.current = choices;
    setAugmentChoices(choices);
  }, []);
  const changeAugmentChoice = (id: string, choice: AugmentChoice) => {
    const choices = { ...augmentChoicesRef.current };
    if (choice === 'unknown') delete choices[id];
    else choices[id] = choice;
    updateAugmentChoices(choices);
  };
  const [manualBoard, setManualBoard] = useState<string[] | null>(null);
  const [manualBench, setManualBench] = useState<string[] | null>(null);
  const [roster, setRoster] = useState(emptyRoster);
  const rosterRef = useRef(emptyRoster);
  const [matchUnlocks, setMatchUnlocks] = useState(emptyMatchUnlocks);
  const matchUnlocksRef = useRef(emptyMatchUnlocks);
  const manualMatchResetAt = useRef(0);
  const updateMatchUnlocks = useCallback((state: MatchUnlockState) => {
    matchUnlocksRef.current = state;
    setMatchUnlocks(state);
  }, []);
  const changeUnlock = (id: string, status: ShopUnlockStatus, progress?: number) => {
    const reading = ageMatchReadings(readings, Date.now()).round;
    const round = reading.source === 'manual' || reading.source === 'auto' ? reading.value : null;
    updateMatchUnlocks(recordManualUnlock(matchUnlocksRef.current, rosterRef.current.match, id, status, progress, round));
  };
  const changeUnlockProgress = (id: string, progress?: number) => {
    updateMatchUnlocks(recordManualUnlockProgress(matchUnlocksRef.current, rosterRef.current.match, id, progress));
  };
  const rosterSyncBudget = useRef({ match: 0, last: 0, count: 0, round: '', busy: false });
  const lastRosterSyncAt = useRef(0);
  const [evidenceTick, setEvidenceTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const deadline = getNextVisionEvidenceDeadline([detection?.timestamp, roster.lastTraitsAt], now);
    if (deadline == null) return;
    const timer = window.setTimeout(() => setEvidenceTick((tick) => tick + 1), Math.max(1, deadline - now));
    return () => window.clearTimeout(timer);
  }, [detection?.timestamp, roster.lastTraitsAt, evidenceTick]);
  const rosterUnits = useMemo(() => getRosterUnits(roster, Date.now()), [roster, evidenceTick]);
  const automaticBoardIds = useMemo(() => rosterUnits.board.map((unit) => unit.championId), [rosterUnits]);
  const automaticBenchIds = useMemo(() => rosterUnits.bench.flatMap((unit) => unit.championId
    ? Array<string>(copiesAtStar(unit.starLevel)).fill(unit.championId) : []), [rosterUnits]);
  const boardUnitIds = manualBoard ?? automaticBoardIds;
  const benchUnitIds = manualBench ?? automaticBenchIds;
  const boardCopyIds = useMemo(() => manualBoard ?? rosterUnits.board.flatMap((unit) =>
    Array<string>(copiesAtStar(unit.starLevel)).fill(unit.championId)), [manualBoard, rosterUnits]);
  const boardSource: ReadingSource = manualBoard ? 'manual' : !automaticBoardIds.length ? 'unverified'
    : rosterUnits.board.some((unit) => unit.source === 'inferred') ? 'inferred' : 'auto';
  const benchSource: ReadingSource = manualBench ? 'manual' : rosterUnits.bench.some((unit) => unit.source === 'inferred')
    ? 'inferred' : roster.benchBarVisible ? 'auto' : rosterUnits.bench.length ? 'auto_recent' : 'unverified';
  const unknownBenchCount = manualBench ? 0 : rosterUnits.bench.filter((unit) => !unit.championId).length;
  const latestTraits = getFreshDecisionFrame(detection, Date.now())?.activeTraits ?? [];
  const displayTraits = latestTraits.length ? latestTraits
    : roster.lastTraits.length ? roster.lastTraits : detection?.activeTraits ?? [];
  const decisionDetection = useMemo(() => detection && detection.timestamp > manualMatchResetAt.current
    && detection.timestamp >= (roster.frame?.timestamp ?? 0)
    ? getFreshDecisionFrame(detection) : null, [detection, evidenceTick, roster.frame?.timestamp]);
  const decisionDetectionRef = useRef(decisionDetection);
  decisionDetectionRef.current = decisionDetection;
  const decisionShop = useMemo(() => s19 ? getDecisionShopOffers(decisionDetection, s19.catalog) : [], [decisionDetection, s19]);
  const unlockTasks = useMemo(() => s19 ? resolveDecisionUnlockTasks(s19.catalog,
    resolveUnlockTasks(matchUnlocks, s19.catalog, currentRound), noConfirmedOwnedIds, decisionShop) : undefined,
  [matchUnlocks, s19, currentRound, decisionShop]);
  const unlockTasksRef = useRef(unlockTasks);
  unlockTasksRef.current = unlockTasks;
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const lockNoticeTimer = useRef<number | null>(null);
  const [poolUnitIds, setPoolUnitIds] = useState<string[]>([]);
  const [lastQueryRag, setLastQueryRag] = useState<RagRetrievalResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingBug, setSavingBug] = useState(false);
  const [bugToast, setBugToast] = useState<{ result: BugReportResult; taggedCategory?: string } | null>(null);
  const [bugError, setBugError] = useState<string | null>(null);
  const bugToastTimerRef = useRef<number | null>(null);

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

  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const stageLabel = `${currentRound || '回合未偵測'} · ${currentLevel ? `Lv${currentLevel}` : '等級未偵測'}`;
  const stageContextFull = `${stageLabel} · ${readings.gold.value == null ? '金錢未偵測' : `${currentGold}金${readings.gold.source === 'auto_recent' ? '（上次自動）' : ''}`}${hasEconomy ? `（PR ${goldEvaluation.pr}）` : ''}`;
  const matchRef = useRef({ readings, hasEconomy, currentHp, benchUnitIds });
  matchRef.current = { readings, hasEconomy, currentHp, benchUnitIds };
  const stageRef = useRef(stageContextFull);
  stageRef.current = stageContextFull;
  const compIdsRef = useRef(selectedComponentIds);
  compIdsRef.current = selectedComponentIds;
  const boardUnitIdsRef = useRef(boardUnitIds);
  boardUnitIdsRef.current = boardUnitIds;
  const poolUnitIdsRef = useRef(poolUnitIds);
  poolUnitIdsRef.current = poolUnitIds;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const goldEvalRef = useRef(goldEvaluation);
  goldEvalRef.current = goldEvaluation;
  const stageNumRef = useRef(stageNum);
  stageNumRef.current = stageNum;
  const levelRef = useRef(currentLevel);
  levelRef.current = currentLevel;
  const s19Ref = useRef<S19DataBundle | null>(s19);
  s19Ref.current = s19;
  const liveStatsRef = useRef<LiveStatsBundle | null>(liveStats);
  liveStatsRef.current = liveStats;
  const detectionRef = useRef<LiveDetectionFrame | null>(detection);
  detectionRef.current = detection;
  const configRef = useRef<OverlayConfig | null>(config);
  configRef.current = config;
  const rosterDebugRef = useRef({ boardSource, benchSource, inferredBoard: roster.inferredBoard, unknownBenchCount });
  rosterDebugRef.current = { boardSource, benchSource, inferredBoard: roster.inferredBoard, unknownBenchCount };
  const savingBugRef = useRef(false);
  const [autoSyncTelemetry, setAutoSyncTelemetry] = useState(true);
  const autoSyncTelemetryRef = useRef(true);
  autoSyncTelemetryRef.current = autoSyncTelemetry;
  const lastTelemetryFrameAt = useRef(0);
  const manualHold = useRef<Partial<Record<keyof MatchReadings, number>>>({});

  const accumulatePoolFromFrame = useCallback((frame: LiveDetectionFrame | null, forceTelemetry = false) => {
    if (!frame) return;
    const bundle = s19Ref.current;
    const stats = liveStatsRef.current;
    if (bundle && stats) {
      const prior = rosterRef.current;
      const pin = configRef.current?.pinnedCompId;
      const route = stats.liveComps.find((comp) => comp.id === pin) ?? bundle.comps.comps.find((comp) => comp.id === pin);
      const routeUnits = route ? 'core_units' in route ? route.core_units : route.units : [];
      const noPinnedUnits: string[] = [];
      const unitsFor = (state: MatchUnlockState, round: string | null) => {
        if (!route) return noPinnedUnits;
        const tasks = resolveUnlockTasks(state, bundle.catalog, round);
        return describeRouteBlock(bundle, route, augmentChoicesRef.current, tasks) ? noPinnedUnits : routeUnits;
      };
      let next = prior;
      const now = Date.now();
      const { rosterHistory, ...latest } = frame;
      for (const observation of [...(rosterHistory ?? []), latest]) {
        const before = next;
        const previousTime = before.frame?.timestamp ?? 0;
        if (observation.timestamp <= manualMatchResetAt.current) continue;
        if (observation.tftWindowFound && observation.timestamp > previousTime) {
          const previousUnlocks = matchUnlocksRef.current;
          const observed = observeMatchUnlocks(previousUnlocks, before.match, observation, bundle.catalog, [], now);
          const pinned = unitsFor(observed, observation.telemetry?.round ?? before.round);
          next = updateRosterFromFrame(before, observation, bundle, stats, observation.timestamp, pinned);
          if (next.match !== before.match) {
            updateAugmentChoices(emptyAugmentChoices);
            matchUnlocksRef.current = observeMatchUnlocks(previousUnlocks, next.match, observation, bundle.catalog, [], now);
            const resetPinned = unitsFor(matchUnlocksRef.current, next.round);
            if (resetPinned !== pinned) next = updateRosterFromFrame(before, observation, bundle, stats, observation.timestamp, resetPinned);
          } else matchUnlocksRef.current = observed;
        }
        if (observation.rosterSync && observation.timestamp >= previousTime && observation.timestamp > lastRosterSyncAt.current) {
          lastRosterSyncAt.current = observation.timestamp;
          next = applyRosterSync(next, observation.rosterSync, bundle);
        }
      }
      updateMatchUnlocks(matchUnlocksRef.current);
      if (prior !== next) {
        rosterRef.current = next;
        setRoster(next);
        if (next.match !== prior.match) {
          setManualBoard(null);
          setManualBench(null);
          manualHold.current = {};
          setReadings(emptyMatchReadings);
          setPoolUnitIds([]);
        }
      }
    }
    if (bundle && frame.timestamp > manualMatchResetAt.current && frame.timestamp >= (rosterRef.current.frame?.timestamp ?? 0)) {
      const found = getDecisionShopOffers(frame, bundle.catalog).map((slot) => slot.championId);
      if (found.length > 0) {
        setPoolUnitIds((prev) => {
          const merged = new Set(prev);
          let changed = false;
          for (const id of found) {
            if (!merged.has(id)) {
              merged.add(id);
              changed = true;
            }
          }
          return changed ? [...merged].slice(-28) : prev;
        });
      }
    }

    if (autoSyncTelemetryRef.current || forceTelemetry) {
      const frames = [...(frame.rosterHistory ?? []), frame].filter((observation) => observation.timestamp > Math.max(lastTelemetryFrameAt.current, manualMatchResetAt.current));
      if (frames.length) {
        lastTelemetryFrameAt.current = Math.max(...frames.map((observation) => observation.timestamp));
        const now = Date.now();
        const hold = forceTelemetry ? {} : { ...manualHold.current };
        setReadings((prev) => frames.reduce((current, observation) =>
          applyDetectedTelemetry(current, observation.telemetry, hold, now, observation.timestamp), prev));
      }
    }
  }, [updateAugmentChoices, updateMatchUnlocks]);

  useEffect(() => {
    Promise.all([
      api.getS19Data(),
      api.getLiveStats(),
      api.getConfig(),
      api.getLastDetection(),
      api.getDataPackStatus(),
      api.getAppBuildInfo(),
    ])
      .then(([bundle, stats, cfg, lastDet, packStatus, buildInfo]) => {
        s19Ref.current = bundle;
        liveStatsRef.current = stats;
        configRef.current = cfg;
        setS19(bundle);
        setLiveStats(stats);
        setConfig(cfg);
        setDetection(lastDet);
        setDataPackStatus(packStatus);
        setAppBuildInfo(buildInfo);
        accumulatePoolFromFrame(lastDet);
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : '無法載入資料包');
      });
  }, [api, accumulatePoolFromFrame]);

  useEffect(() => {
    if (!isElectronRuntime() || !config?.autoVlmRosterSync || isLoading || !s19 || !roster.frame ||
        roster.frame.augmentModalActive) return;
    const key = config.provider === 'openai' ? config.openaiApiKey : config.geminiApiKey;
    if (!key.trim()) return;
    const gate = rosterSyncBudget.current;
    if (gate.match !== roster.match) Object.assign(gate, { match: roster.match, count: 0, round: '' });
    const now = Date.now();
    const round = roster.frame.telemetry?.round;
    const stageStart = round != null && /^(2|3|4|5)-1$/.test(round) && gate.round !== round;
    const unknownReady = roster.benchBarVisible && roster.unknownSince != null && now - roster.unknownSince > 4_000;
    if (gate.busy || gate.count >= 3 || now - gate.last <= 45_000 || (!stageStart && !unknownReady)) return;
    const signature = (state: typeof roster) => JSON.stringify([
      state.match, state.round, state.trackedBench, state.trackedBoard, state.inferredBoard?.lockedCertainIds,
    ]);
    const expected = signature(roster);
    Object.assign(gate, { last: now, count: gate.count + 1, round: round ?? gate.round, busy: true });
    void api.askCoach({ mode: 'roster_sync', messages: [] }).then((result) => {
      const latest = rosterRef.current;
      if (!configRef.current?.autoVlmRosterSync || signature(latest) !== expected) return;
      const updated = applyRosterSync(latest, result, s19);
      rosterRef.current = updated;
      setRoster(updated);
    }).catch(() => {
      // Keep the locally tracked roster when the optional provider cannot reconcile.
    }).finally(() => { gate.busy = false; });
  }, [api, config, isLoading, roster, s19]);

  useEffect(() => {
    const deadlines = Object.values(readings).flatMap((reading) =>
      reading.source === 'auto' && reading.observedAt != null ? [reading.observedAt + READING_FRESH_MS] : []);
    if (!deadlines.length) return;
    const timer = window.setTimeout(() => setReadings((prev) => ageMatchReadings(prev, Date.now())),
      Math.max(1, Math.min(...deadlines) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [readings]);

  const handleManualHpChange = useCallback((hp: number | null) => {
    if (hp != null && (!Number.isInteger(hp) || hp < 0 || hp > 100)) return;
    manualHold.current.hp = hp == null ? 0 : Date.now() + 20_000;
    setReadings((prev) => ({ ...prev, hp: hp == null ? emptyMatchReadings.hp : { value: hp, source: 'manual' } }));
  }, []);

  const handleManualRoundChange = useCallback((round: string) => {
    if (!validRound(round)) return;
    if (/^1-[1-3]$/.test(round) && Number(matchRef.current.readings.round.value?.[0] ?? 0) >= 3) {
      updateAugmentChoices(emptyAugmentChoices);
      const match = rosterRef.current.match + 1;
      manualMatchResetAt.current = Date.now();
      updateMatchUnlocks({ ...emptyMatchUnlocks, match, observedAt: manualMatchResetAt.current });
      rosterRef.current = { ...emptyRoster, match };
      setRoster(rosterRef.current);
      setManualBoard(null);
      setManualBench(null);
      setDetection(null);
      setPoolUnitIds([]);
      manualHold.current = {};
      setReadings(emptyMatchReadings);
    }
    manualHold.current.round = Date.now() + 20_000;
    setReadings((prev) => ({ ...prev, round: { value: round, source: 'manual' } }));
  }, [updateAugmentChoices, updateMatchUnlocks]);

  const handleStageChange = useCallback((stage: number) => {
    handleManualRoundChange(stage === 1 ? '1-1' : getDefaultRoundForStage(stage, s19Ref.current?.rules.economy_benchmarks));
  }, [handleManualRoundChange]);

  const handleManualLevelChange = useCallback((level: number) => {
    if (!Number.isInteger(level) || level < 2 || level > 10) return;
    manualHold.current.level = Date.now() + 20_000;
    setReadings((prev) => ({ ...prev, level: { value: level, source: 'manual' } }));
  }, []);

  const handleManualGoldChange = useCallback((gold: number) => {
    if (!Number.isInteger(gold) || gold < 0 || gold > 199) return;
    manualHold.current.gold = Date.now() + 20_000;
    setReadings((prev) => ({ ...prev, gold: { value: gold, source: 'manual' } }));
  }, []);

  const confirmManualOwnership = useCallback((id: string) => {
    const bundle = s19Ref.current;
    if (!bundle) return;
    updateMatchUnlocks(observeMatchUnlocks(matchUnlocksRef.current, rosterRef.current.match, null, bundle.catalog, [id]));
  }, [updateMatchUnlocks]);

  const handleAddBoardUnit = useCallback((id: string) => {
    confirmManualOwnership(id);
    setManualBoard((prev) => {
      const units = prev ?? automaticBoardIds;
      return units.includes(id) ? units : [...units, id].slice(-12);
    });
  }, [automaticBoardIds, confirmManualOwnership]);

  const handleAddBenchUnit = useCallback((id: string) => {
    confirmManualOwnership(id);
    setManualBench((prev) => [...(prev ?? automaticBenchIds), id]);
  }, [automaticBenchIds, confirmManualOwnership]);

  const handleRemoveBoardUnit = useCallback((id: string) => {
    setManualBoard((prev) => (prev ?? automaticBoardIds).filter((x) => x !== id));
  }, [automaticBoardIds]);

  const selectedComponentNames = useMemo(() => {
    if (!s19) return [];
    const nameMap = new Map(s19.catalog.components.map((c) => [c.id, c.short_name]));
    return selectedComponentIds.map((id) => nameMap.get(id) || id);
  }, [s19, selectedComponentIds]);

  const configuredPinnedId = config?.pinnedCompId ?? null;
  const configuredPin = liveStats?.liveComps.find((comp) => comp.id === configuredPinnedId)
    ?? s19?.comps.comps.find((guide) => guide.id === configuredPinnedId);
  const pinnedBlock = s19 && describeRouteBlock(s19, configuredPin, augmentChoices, unlockTasks);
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
    currentRound,
    goldEvaluation.pr,
  ]);

  const routeTreeRef = useRef(recommendationResult.routeTree);
  routeTreeRef.current = recommendationResult.routeTree;

  const shopEvaluation = useMemo(() => s19 && liveStats ? evaluateShopPickValues({
    s19, liveStats, shop: decisionShop, unlockTasks, augmentChoices,
    detectedTraits: decisionDetection?.activeTraits ?? [],
    boardReliable: manualBoard !== null || (Boolean(decisionDetection?.tftWindowFound) && !decisionDetection?.augmentModalActive
      && ((boardSource === 'auto' && currentLevel > 0 && boardUnitIds.length >= currentLevel)
        || (boardSource === 'inferred' && roster.inferredBoard?.confidence === 'high' && boardUnitIds.length >= currentLevel))),
    boardUnitIds, boardCopyIds, benchUnitIds, pinnedCompId, currentLevel, stageNum,
  }) : null, [s19, liveStats, decisionDetection, decisionShop, unlockTasks, augmentChoices, boardUnitIds, boardCopyIds, benchUnitIds, pinnedCompId, currentLevel, stageNum, manualBoard, boardSource, roster.inferredBoard?.confidence]);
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
    if (live) return !s19 ? live : withCompStrategy(live,
      new Map(s19.catalog.champions.map((unit) => [unit.id, unit])), s19.current.set);
    const guide = s19?.comps.comps.find((comp) => comp.id === pinnedCompId);
    return s19 && guide ? targetFromGuide(guide, s19) : undefined;
  }, [pinnedRoute?.comp, liveStats, pinnedCompId, s19]);
  const detectedItems = decisionDetection?.items;
  const lockedPlan = useMemo(() => {
    if (!s19 || !pinnedComp) return null;
    const componentIds = new Set(s19.catalog.components.map((item) => item.id));
    const autoComponents = (detectedItems ?? []).filter((item) => componentIds.has(item.itemId)).map((item) => item.itemId);
    const chosen = countUnits(selectedComponentIds);
    for (const [id, count] of countUnits(autoComponents)) chosen.set(id, Math.max(count, chosen.get(id) ?? 0));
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
      s19,
    });
  }, [s19, pinnedComp, pinnedRoute, readings, decisionGold, currentHp, boardUnitIds, boardCopyIds, benchUnitIds, decisionShop, detectedItems, selectedComponentIds, unlockTasks]);

  const transitionKey = [...(lockedPlan?.transitionUnitIds ?? [])].sort().join('|');
  const configReady = config != null;
  const allowPinnedHighlights = Boolean(pinnedComp);
  useEffect(() => {
    if (!configReady) return;
    void api.setTransitionUnits(transitionKey ? transitionKey.split('|') : [], allowPinnedHighlights, configuredPinnedId);
  }, [api, configReady, configuredPinnedId, transitionKey, allowPinnedHighlights]);

  // Live local structured RAG snapshot (used in CompAdvisorTab & ChatTab preview)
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

  const buildDetectedSummary = useCallback((): string | undefined => {
    const { readings, benchUnitIds } = matchRef.current;
    const catalog = s19Ref.current?.catalog;
    const nameById = new Map(catalog?.champions.map((unit) => [unit.id, unit.name]));
    const list = (ids: string[]) => [...countUnits(ids)].map(([id, count]) => `${nameById.get(id) ?? id}×${count}`).join('、');
    const value = (reading: MatchReadings[keyof MatchReadings]) =>
      reading.value == null ? '未偵測' : `${reading.value}（${reading.source === 'auto' ? '自動' : reading.source === 'auto_recent' ? '上次自動' : '手動'}）`;
    const parts = [
      `回合 ${value(readings.round)}／等級 ${value(readings.level)}／金錢 ${value(readings.gold)}`,
      `血量 ${value(readings.hp)}`,
      `上場（${sourceName(rosterDebugRef.current.boardSource)}）${list(boardUnitIdsRef.current) || '未偵測'}`,
      `備戰區（${sourceName(rosterDebugRef.current.benchSource)}）${list(benchUnitIds) || '未偵測'}${rosterDebugRef.current.unknownBenchCount ? ` ＋${rosterDebugRef.current.unknownBenchCount} 未知` : ''}`,
    ];
    const det = getFreshDecisionFrame(decisionDetectionRef.current);
    if (!det || !catalog) return parts.join('｜');
    if (det.activeTraits?.length) {
      parts.push(`場上羈絆（自動）${det.activeTraits.map((t) => `${t.count ?? '?'} ${t.name}`).join('、')}`);
    }
    const shopChamps = getDecisionShopOffers(det, catalog)
      .filter((s) => s.name && !unlockTasksRef.current?.tasks[s.championId]?.blocked)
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
  }, []);

  const buildPinnedCompSummary = useCallback((): string | undefined => {
    const pinnedId = configRef.current?.pinnedCompId;
    const bundle = s19Ref.current;
    if (!pinnedId || !bundle) return undefined;
    const liveComp = liveStatsRef.current?.liveComps.find((c) => c.id === pinnedId);
    const curated = bundle.comps.comps.find((c) => c.id === pinnedId);
    if (describeRouteBlock(bundle, liveComp ?? curated, augmentChoicesRef.current, unlockTasksRef.current)) return undefined;
    if (liveComp) {
      return `[${liveComp.tier}] ${liveComp.name}（${liveComp.activationLabel}，勝 ${liveComp.winRate}%，均 #${liveComp.avgPlace}）`;
    }
    return curated ? `${curated.name}（${curated.traits_summary}）` : undefined;
  }, []);

  const sendToCoach = useCallback(
    async (
      text: string,
      mode: 'chat' | 'comp_direction' = 'chat',
      overrideImage?: { dataUrl: string; label: string } | null
    ) => {
      const imageToUse = overrideImage !== undefined ? overrideImage : pendingImage;
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text,
        imageDataUrl: imageToUse?.dataUrl,
        timestamp: formatTime(),
        meta: imageToUse ? `附圖：${imageToUse.label}` : undefined,
      };

      const nextHistory = [...messagesRef.current, userMsg];
      setMessages(nextHistory);
      if (overrideImage === undefined) setPendingImage(null);
      setIsLoading(true);
      setActiveTab('chat');

      try {
        const compNameMap = new Map(
          (s19Ref.current?.catalog.components || []).map((c) => [c.id, c.short_name])
        );
        const compNames = compIdsRef.current.map((id) => compNameMap.get(id) || id);

        let ragContext: string | undefined;
        if (s19Ref.current && liveStatsRef.current && matchRef.current.hasEconomy) {
          const retrieved = retrieveLocalRagContext({
            query: text,
            s19: s19Ref.current,
            liveStats: liveStatsRef.current,
            stageNum: stageNumRef.current,
            currentLevel: levelRef.current,
            goldEvaluation: goldEvalRef.current,
            boardUnitIds: boardUnitIdsRef.current,
            selectedComponentNames: compNames,
            routeTree: routeTreeRef.current,
            topK: 6,
          });
          setLastQueryRag(retrieved);
          ragContext = retrieved.promptBlock;
        }

        const reply = await api.askCoach({
          messages: nextHistory.slice(-8).map((m) => ({
            role: m.role,
            text: m.text,
            imageDataUrl: m.imageDataUrl,
          })),
          stageContext: stageRef.current,
          selectedComponents: compNames,
          detectedSummary: buildDetectedSummary(),
          pinnedCompSummary: buildPinnedCompSummary(),
          ragContext,
          mode,
        });

        setMessages((prev) => [
          ...prev,
          { id: `a-${Date.now()}`, role: 'assistant', text: reply, timestamp: formatTime() },
        ]);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: `⚠️ ${err instanceof Error ? err.message : '呼叫 AI 失敗'}`,
            timestamp: formatTime(),
          },
        ]);
      } finally {
        setIsLoading(false);
      }
    },
    [api, pendingImage, buildDetectedSummary, buildPinnedCompSummary]
  );

  const scheduleBugToastDismiss = useCallback((ms = 14000) => {
    if (bugToastTimerRef.current !== null) {
      window.clearTimeout(bugToastTimerRef.current);
    }
    bugToastTimerRef.current = window.setTimeout(() => {
      setBugToast(null);
      setBugError(null);
      bugToastTimerRef.current = null;
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (bugToastTimerRef.current !== null) {
        window.clearTimeout(bugToastTimerRef.current);
      }
    };
  }, []);

  const handleCreateBugReport = useCallback(async () => {
    if (savingBugRef.current) return;
    savingBugRef.current = true;
    setSavingBug(true);
    setBugError(null);
    try {
      const tree = routeTreeRef.current;
      const match = matchRef.current;
      const uiState: BugReportUiSnapshot = {
        activeTab: activeTabRef.current,
        stageNum: match.readings.round.value ? Number(match.readings.round.value[0]) : null,
        currentRound: match.readings.round.value,
        currentLevel: match.readings.level.value,
        currentGold: match.readings.gold.value,
        currentHp: match.currentHp,
        readings: match.readings,
        goldPr: match.hasEconomy ? goldEvalRef.current.pr : undefined,
        goldVerdict: match.hasEconomy ? goldEvalRef.current.verdictLabel : undefined,
        selectedComponentIds: [...compIdsRef.current],
        boardUnitIds: [...boardUnitIdsRef.current],
        ...rosterDebugRef.current,
        benchSlots: detectionRef.current?.benchSlots,
        benchUnitIds: [...match.benchUnitIds],
        poolUnitIds: [...poolUnitIdsRef.current],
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
      const result = await api.createBugReport(uiState);
      setBugToast({ result });
      scheduleBugToastDismiss(isAndroid ? 2600 : 15000);
    } catch (err) {
      setBugError(err instanceof Error ? err.message : '記錄 Bug 快照失敗');
      scheduleBugToastDismiss(8000);
    } finally {
      savingBugRef.current = false;
      setSavingBug(false);
    }
  }, [api, scheduleBugToastDismiss]);

  const handleTagBugReport = useCallback(
    async (category: string) => {
      if (!bugToast) return;
      try {
        await api.tagBugReport(bugToast.result.reportDir, category);
        setBugToast((prev) => (prev ? { ...prev, taggedCategory: category } : null));
        scheduleBugToastDismiss(10000);
      } catch {
        // Ignore tagging failure in preview mode
      }
    },
    [api, bugToast, scheduleBugToastDismiss]
  );

  useEffect(() => {
    const unsubPass = api.onClickThroughChanged((enabled) => setClickThrough(enabled));
    const unsubDet = api.onLiveDetection((frame) => {
      setDetection(frame);
      accumulatePoolFromFrame(frame);
    });
    const unsubStats = api.onLiveStatsUpdated((stats) => setLiveStats(stats));
    const unsubCfg = api.onConfigChanged((cfg) => setConfig(cfg));
    const unsubPack = api.onDataPackUpdated((ev) => {
      setS19(ev.s19);
      setLiveStats(ev.liveStats);
      setDataPackStatus(ev.packStatus);
    });
    const unsubAppCheck = api.onAppUpdateChecked((res) => {
      setAppUpdateCheck(res);
    });
    const unsubAppProg = api.onAppUpdateProgress((prog) => {
      setAppUpdateProgress(prog);
    });
    const unsubBug = api.onHotkeyBugReport(() => {
      void handleCreateBugReport();
    });
    const unsubCompact = api.onCompactModeChanged?.((value) => setCompact(value));
    const unsubShot = api.onHotkeyCapture((ev) => {
      setCompact(false);
      setActiveTab('chat');
      const img = { dataUrl: ev.imageDataUrl, label: ev.sourceName };
      if (ev.autoSend) {
        const prompt =
          ev.mode === 'comp_direction'
            ? '請讀取這張 S19 盤面截圖的階段、血量、裝備散件與場上棋子，結合即時排位數據與各陣容啟動等級（5/6/7/8/9等），給我 2～3 套還來得及啟動的定陣或轉陣方案。'
            : '請判讀這張 TFT S19 畫面，告訴我這回合最優先動作、定陣取捨與下回合觀察點。';
        void sendToCoach(prompt, ev.mode, img);
      } else {
        setPendingImage(img);
      }
    });
    return () => {
      unsubPass();
      unsubDet();
      unsubStats();
      unsubCfg();
      unsubPack();
      unsubAppCheck();
      unsubAppProg();
      unsubBug();
      unsubCompact?.();
      unsubShot();
    };
  }, [api, sendToCoach, accumulatePoolFromFrame, handleCreateBugReport]);

  const handleManualCapture = async (mode: 'chat' | 'comp_direction') => {
    try {
      const shot = await api.captureScreen();
      const img = { dataUrl: shot.imageDataUrl, label: shot.sourceName };
      if (config?.autoSendOnHotkey) {
        const prompt =
          mode === 'comp_direction'
            ? '請讀取這張 S19 盤面截圖的階段、血量、裝備散件與場上棋子，結合即時排位數據與各陣容啟動等級（5/6/7/8/9等），給我 2～3 套還來得及啟動的定陣或轉陣方案。'
            : '請判讀這張 TFT S19 畫面，告訴我這回合最優先動作、定陣取捨與下回合觀察點。';
        await sendToCoach(prompt, mode, img);
      } else {
        setPendingImage(img);
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `cap-err-${Date.now()}`,
          role: 'assistant',
          text: `⚠️ ${err instanceof Error ? err.message : '擷取畫面失敗'}`,
          timestamp: formatTime(),
        },
      ]);
    }
  };

  const handleAskAiDirection = async (extraNote: string, withScreenshot: boolean) => {
    const notePart = extraNote.trim() ? `\n補充盤面與來牌：${extraNote.trim()}` : '';
    const prompt = `我目前在 ${stageContextFull}，手上散件：${
      selectedComponentNames.length ? selectedComponentNames.join('、') : '未指定'
    }。請考量各陣容的啟動等級（5/6/7/8/9等）與我目前的經濟健康度，告訴我現在最推薦的陣容或是否需要轉陣、核心主C與副角分配及現在該怎麼操作。${notePart}`;

    if (withScreenshot) {
      try {
        const shot = await api.captureScreen();
        await sendToCoach(prompt, 'comp_direction', {
          dataUrl: shot.imageDataUrl,
          label: shot.sourceName,
        });
      } catch (err) {
        setActiveTab('chat');
        setMessages((prev) => [
          ...prev,
          {
            id: `dir-err-${Date.now()}`,
            role: 'assistant',
            text: `⚠️ ${err instanceof Error ? err.message : '擷取畫面失敗'}`,
            timestamp: formatTime(),
          },
        ]);
      }
    } else {
      await sendToCoach(prompt, 'comp_direction', null);
    }
  };

  const handleSelectComp = useCallback(
    async (comp: LiveCompStat) => {
      const bundle = s19Ref.current;
      if (bundle && describeRouteBlock(bundle, comp, augmentChoicesRef.current, unlockTasksRef.current)) return;
      try {
        const updated = await api.setPinnedComp(comp.id);
        setConfig(updated);
        setActiveTab('live');
        const copied = Boolean(comp.teamCode) && await api.copyText(comp.teamCode).catch(() => false);
        setLockNotice(copied
          ? `已鎖定《${comp.name}》並複製隊伍代碼，可貼入遊戲隊伍規劃器`
          : `已鎖定《${comp.name}》，請使用「複製代碼」重試`);
      } catch {
        setLockNotice(`無法鎖定《${comp.name}》，請重試`);
      }
      if (lockNoticeTimer.current != null) window.clearTimeout(lockNoticeTimer.current);
      lockNoticeTimer.current = window.setTimeout(() => setLockNotice(null), 3600);
    },
    [api]
  );

  const handleSetPinnedComp = async (compId: string | null) => {
    if (compId) {
      const live = liveStatsRef.current?.liveComps.find((comp) => comp.id === compId);
      if (live) return handleSelectComp(live);
      const bundle = s19Ref.current;
      const guide = bundle?.comps.comps.find((comp) => comp.id === compId);
      if (!bundle || !guide || describeRouteBlock(bundle, guide, augmentChoicesRef.current, unlockTasksRef.current)) return;
    }
    setConfig(await api.setPinnedComp(compId));
  };

  if (loadError) {
    return (
      <div className="hud-shell" style={{ padding: 16, justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ color: '#fb7185', fontWeight: 700 }}>載入失敗：{loadError}</div>
      </div>
    );
  }

  if (!s19 || !liveStats || !config) {
    return (
      <div className="hud-shell" style={{ padding: 16, justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ color: '#f5c451' }}>載入 S19 即時數據與自動辨識引擎中…</div>
      </div>
    );
  }

  if (compact) {
    return (
      <div className="hud-pill">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <span className="brand-dot" />
          <span style={{ fontWeight: 700, fontSize: 12 }}>TFT S{s19.current.set}</span>
          <span className="patch-badge">{config.autoScanEnabled ? '自動中' : '待機'}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            className="icon-btn"
            disabled={savingBug}
            onClick={() => void handleCreateBugReport()}
            title="一鍵記錄 Bug 快照（雙截圖＋Log，Alt+B）"
          >
            <Bug size={12} color="#fb923c" />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              setCompact(false);
              void api.setCompactMode(false);
            }}
            title="展開掛件"
          >
            <Maximize2 size={12} />
          </button>
        </div>
      </div>
    );
  }

  const isAndroid = isAndroidRuntime();

  return (
    <div
      className={`hud-shell ${clickThrough ? 'click-through' : ''} ${config.lowSpecMode ? 'low-spec' : ''} ${
        isAndroid ? 'android-mode' : ''
      }`}
    >
      <header className="titlebar">
        <div className="titlebar-left">
          <span className="brand-dot" />
          <span className="brand-title">TFT S{s19.current.set} 掛件</span>
          <span className="patch-badge">{liveStats.patch}</span>
        </div>

        <div className="titlebar-actions">
          <button
            className="icon-btn"
            disabled={savingBug}
            onClick={() => void handleCreateBugReport()}
            title={isAndroid ? '一鍵記錄 Bug 快照（截圖＋去敏 Log）' : '一鍵記錄 Bug 快照（即時雙截圖＋去敏診斷 Log，快捷鍵 Alt+B）'}
            style={{
              borderColor: savingBug ? 'rgba(251, 146, 60, 0.8)' : 'rgba(251, 146, 60, 0.45)',
              color: '#fdba74',
            }}
          >
            <Bug size={12} color="#fb923c" />
            <span>{savingBug ? '存檔中' : 'Bug'}</span>
          </button>
          <button
            className={`icon-btn ${activeTab === 'settings' ? 'active' : ''}`}
            onClick={() => setActiveTab(activeTab === 'settings' ? 'live' : 'settings')}
            title="設定"
          >
            <Settings size={12} />
          </button>
          <button
            className={`icon-btn ${clickThrough ? 'active' : ''}`}
            onClick={() => void api.setClickThrough(!clickThrough).then(setClickThrough)}
            title={isAndroid ? '半透明覆蓋盤面＋手指穿透直接操作遊戲' : '切換滑鼠點擊穿透 (Alt+T)'}
          >
            <MousePointerClick size={12} />
            <span>穿透</span>
          </button>
          {isAndroid ? (
            <button
              className="icon-btn"
              onClick={() => void api.hideWindow()}
              title="縮回懸浮小圓球（遊戲畫面不被遮擋）"
            >
              <Minimize2 size={12} />
              <span>浮球</span>
            </button>
          ) : (
            <>
              <button
                className="icon-btn"
                onClick={() => {
                  setCompact(true);
                  void api.setCompactMode(true);
                }}
                title="收合為小浮條"
              >
                <Minimize2 size={12} />
              </button>
              <button className="icon-btn" onClick={() => void api.hideWindow()} title="隱藏到系統匣 (Alt+H)">
                <EyeOff size={12} />
              </button>
            </>
          )}
          <button className="icon-btn danger" onClick={() => void api.quitApp()} title="結束掛件">
            <X size={12} />
          </button>
        </div>
      </header>

      {clickThrough && (
        <div className="passthrough-banner">
          {isAndroid
            ? '半透明手指穿透中（可直接操作底下棋盤）· 點左上亮藍「🔓 解除穿透」或下拉通知列恢復'
            : '面板滑鼠穿透中（點擊直接作用於遊戲）· 按 Alt+T 恢復互動'}
        </div>
      )}

      {(bugToast || bugError) && (
        <div
          style={{
            background: bugError ? 'rgba(244, 63, 94, 0.16)' : 'rgba(251, 146, 60, 0.16)',
            borderBottom: `1px solid ${bugError ? 'rgba(244, 63, 94, 0.45)' : 'rgba(251, 146, 60, 0.45)'}`,
            padding: isAndroid ? '5px 10px' : '7px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ color: bugError ? '#fda4af' : '#fed7aa', fontWeight: 700, lineHeight: 1.35 }}>
              {bugError
                ? `⚠️ ${bugError}`
                : isAndroid
                  ? `📸 已靜默存檔 Bug 快照（賽後再去主畫面分享即可）`
                  : `📸 已保存 Bug 快照（${bugToast?.result.screenshotPaths.length ?? 0} 張截圖＋診斷 Log）`}
            </span>
            <button
              className="icon-btn"
              style={{ padding: '2px 5px' }}
              onClick={() => {
                setBugToast(null);
                setBugError(null);
              }}
              title="關閉提示"
            >
              <X size={11} />
            </button>
          </div>

          {bugToast && !isAndroid && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 10, color: '#cbd5e1' }}>快速標記：</span>
                {BUG_QUICK_TAGS.map((tag) => {
                  const selected = bugToast.taggedCategory === tag;
                  return (
                    <button
                      key={tag}
                      className={`chip ${selected ? 'selected' : ''}`}
                      style={{
                        fontSize: 10,
                        padding: '2px 7px',
                        borderColor: selected ? '#fb923c' : 'rgba(251, 146, 60, 0.35)',
                        background: selected ? 'rgba(251, 146, 60, 0.28)' : 'rgba(15, 23, 42, 0.65)',
                        color: selected ? '#fff7ed' : '#fed7aa',
                      }}
                      onClick={() => void handleTagBugReport(tag)}
                    >
                      {selected ? `✓ ${tag}` : tag}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 10, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {bugToast.result.id}
                </span>
                <button
                  className="icon-btn"
                  style={{ fontSize: 10.5, borderColor: 'rgba(251, 146, 60, 0.5)', color: '#fde68a' }}
                  onClick={() => void api.openBugReportsFolder(bugToast.result.reportDir)}
                >
                  <FolderOpen size={11} /> 開啟資料夾
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {appUpdateCheck?.status === 'update_available' && activeTab !== 'settings' && (
        <button
          onClick={() => setActiveTab('settings')}
          style={{
            background: 'rgba(245, 196, 81, 0.16)',
            border: 'none',
            borderBottom: '1px solid rgba(245, 196, 81, 0.35)',
            color: '#fde68a',
            fontSize: 11,
            fontWeight: 700,
            padding: '5px 10px',
            cursor: 'pointer',
            textAlign: 'center',
            width: '100%',
          }}
        >
          ⬆️ 發現 GitHub 新版（{appUpdateCheck.remote?.gitSha}）· 點此更新 →
        </button>
      )}

      <nav className={`nav-tabs ${isAndroid ? 'four-cols' : 'five-cols'} ${config.pinnedCompId ? 'locked' : ''}`}>
        <button className={`nav-tab ${activeTab === 'live' ? 'active' : ''}`} onClick={() => setActiveTab('live')}>
          <Radar size={12} /> {isAndroid ? '實戰' : '自動'}
        </button>
        {!config.pinnedCompId && <button className={`nav-tab ${activeTab === 'advisor' ? 'active' : ''}`} onClick={() => setActiveTab('advisor')}>
          <Compass size={12} /> {isAndroid ? '全部路線' : '定陣'}
        </button>}
        <button className={`nav-tab ${activeTab === 'stats' ? 'active' : ''}`} onClick={() => setActiveTab('stats')}>
          <BarChart3 size={12} /> 數據
        </button>
        {!isAndroid && (
          <button className={`nav-tab ${activeTab === 'reference' ? 'active' : ''}`} onClick={() => setActiveTab('reference')}>
            <BookOpen size={12} /> 速查
          </button>
        )}
        <button className={`nav-tab ${activeTab === 'chat' ? 'active' : ''}`} onClick={() => setActiveTab('chat')}>
          <MessageSquare size={12} /> 問AI
        </button>
      </nav>

      {lockNotice && <div className="card card-gold" role="status">{lockNotice}</div>}

      {(activeTab === 'live' || (activeTab === 'advisor' && config.pinnedCompId)) && (
        <LiveHudTab
          s19={s19}
          liveStats={liveStats}
          config={config}
          detection={detection}
          shopEvaluation={shopEvaluation}
          readings={readings}
          goldEvaluation={hasEconomy ? goldEvaluation : null}
          boardUnitIds={boardUnitIds}
          benchUnitIds={benchUnitIds}
          boardCopyIds={boardCopyIds}
          boardSource={boardSource}
          benchSource={benchSource}
          boardStars={manualBoard ? undefined : rosterUnits.board}
          benchStars={manualBench ? undefined : rosterUnits.bench}
          displayTraits={displayTraits}
          traitSource={latestTraits.length ? 'auto' : roster.lastTraits.length ? 'auto_recent' : displayTraits.length ? 'inferred' : 'unverified'}
          inferredBoardNote={boardSource === 'inferred' ? roster.inferredBoard?.explanation : undefined}
          unknownBenchCount={unknownBenchCount}
          onRestoreRoster={() => { setManualBoard(null); setManualBench(null); }}
          selectedComponentIds={selectedComponentIds}
          lockedPlan={lockedPlan}
          pinnedComp={pinnedComp}
          pinnedBlock={pinnedBlock}
          augmentChoices={augmentChoices}
          onChangeAugmentChoice={changeAugmentChoice}
          unlockState={matchUnlocks}
          unlockTasks={unlockTasks}
          rosterEditorShop={decisionShop}
          onChangeUnlock={changeUnlock}
          onChangeUnlockProgress={changeUnlockProgress}
          autoSyncTelemetry={autoSyncTelemetry}
          recommendationResult={recommendationResult}
          onToggleAutoSyncTelemetry={setAutoSyncTelemetry}
          onChangeLevel={handleManualLevelChange}
          onChangeRound={handleManualRoundChange}
          onChangeGold={handleManualGoldChange}
          onChangeHp={handleManualHpChange}
          onAddBoardUnit={handleAddBoardUnit}
          onRemoveBoardUnit={handleRemoveBoardUnit}
          onAddBenchUnit={handleAddBenchUnit}
          onRemoveBenchUnit={(id) => setManualBench((prev) => {
            const units = prev ?? automaticBenchIds;
            const index = units.lastIndexOf(id);
            return units.filter((_, current) => current !== index);
          })}
          onChangeComponentCount={(id, delta) => setSelectedComponentIds((prev) => {
            if (delta > 0) return [...prev, id];
            const index = prev.lastIndexOf(id);
            return prev.filter((_, current) => current !== index);
          })}
          onToggleAutoScan={async (enabled) => {
            const updated = await api.setAutoScan(enabled);
            setConfig(updated);
          }}
          onToggleShowHud={async (visible) => {
            const updated = await api.setShowHud(visible);
            setConfig(updated);
          }}
          onScanOnce={async () => {
            const frame = await api.runScanOnce();
            if (!frame) throw new Error('未取得新畫面，已保留上次讀值。');
            setDetection(frame);
            accumulatePoolFromFrame(frame, true);
            return Boolean(frame.telemetry && [frame.telemetry.round, frame.telemetry.level, frame.telemetry.gold, frame.telemetry.hp]
              .some((value) => value != null));
          }}
          onSelectComp={handleSelectComp}
          onSetPinnedComp={handleSetPinnedComp}
          onUpdateCalibration={async (cal: Partial<HudCalibration>) => {
            const updated = await api.updateCalibration(cal);
            setConfig(updated);
          }}
          onOpenAdvisorTab={() => setActiveTab('advisor')}
          onAskAiWithContext={() => setActiveTab('chat')}
        />
      )}

      {activeTab === 'advisor' && !config.pinnedCompId && (
        <CompAdvisorTab
          s19={s19}
          championStats={liveStats.champions}
          stageNum={stageNum}
          currentLevel={currentLevel}
          goldEvaluation={hasEconomy ? goldEvaluation : null}
          selectedComponentIds={selectedComponentIds}
          boardUnitIds={boardUnitIds}
          poolUnitIds={poolUnitIds}
          detection={decisionDetection && { ...decisionDetection, shop: decisionShop }}
          recommendationResult={recommendationResult}
          ragResult={liveRagResult}
          onChangeStage={handleStageChange}
          onChangeLevel={handleManualLevelChange}
          onChangeRound={handleManualRoundChange}
          onChangeGold={handleManualGoldChange}
          onToggleComponent={(id) =>
            setSelectedComponentIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
            )
          }
          onClearComponents={() => setSelectedComponentIds([])}
          onAddBoardUnit={handleAddBoardUnit}
          onRemoveBoardUnit={handleRemoveBoardUnit}
          onClearBoardUnits={() => setManualBoard([])}
          onResetPool={() => setPoolUnitIds([])}
          onSelectComp={handleSelectComp}
          onAskAiDirection={handleAskAiDirection}
        />
      )}

      {activeTab === 'stats' && (
        <StatsTab
          s19={s19}
          liveStats={liveStats}
          pinnedCompId={config.pinnedCompId}
          augmentChoices={augmentChoices}
          unlockTasks={unlockTasks}
          onRefreshStats={async () => {
            const fresh = await api.refreshLiveStats();
            setLiveStats(fresh);
          }}
          onSetPinnedComp={handleSetPinnedComp}
        />
      )}

      {activeTab === 'reference' && <ReferenceTab s19={s19} />}

      {activeTab === 'chat' && (
        <ChatTab
          messages={messages}
          pendingImage={pendingImage}
          isLoading={isLoading}
          config={config}
          selectedStage={stageContextFull}
          selectedComponentNames={selectedComponentNames}
          ragResult={lastQueryRag || liveRagResult}
          onSetPendingImage={setPendingImage}
          onCaptureScreen={handleManualCapture}
          onSendMessage={(text, mode) => sendToCoach(text, mode)}
          onClearChat={() => setMessages([])}
          onOpenSettings={() => setActiveTab('settings')}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsTab
          config={config}
          dataPackStatus={dataPackStatus}
          appBuildInfo={appBuildInfo}
          appUpdateCheck={appUpdateCheck}
          appUpdateProgress={appUpdateProgress}
          riotPolicyNote={s19.rules.riot_policy_note}
          onSaveConfig={async (partial) => {
            const updated = await api.saveConfig(partial);
            setConfig(updated);
          }}
          onCheckDataPackUpdate={async (force = false) => {
            const res = await api.checkDataPackUpdate(force);
            setDataPackStatus(res.pack);
            if (res.status === 'updated') {
              const [freshS19, freshStats] = await Promise.all([api.getS19Data(), api.getLiveStats()]);
              setS19(freshS19);
              setLiveStats(freshStats);
            }
            return res;
          }}
          onCheckAppUpdate={async () => {
            const res = await api.checkAppUpdate();
            setAppUpdateCheck(res);
            return res;
          }}
          onDownloadAndApplyAppUpdate={async () => {
            setAppUpdateProgress({ percent: 0, downloadedMB: 0, totalMB: 0 });
            try {
              return await api.downloadAndApplyAppUpdate();
            } finally {
              setAppUpdateProgress(null);
            }
          }}
          onOpenReleasePage={() => api.openReleasePage()}
        />
      )}

      <footer className="status-bar">
        <span>
          {isElectronRuntime() ? (config.autoScanEnabled ? '🟢 自動掃描' : '⚪ 暫停') : '預覽'} · {stageContextFull}
        </span>
        {isAndroid ? (
          <span>📱 點「穿透」可隔板操作棋盤 · 點「浮球」收合</span>
        ) : (
          <span>
            <span className="hotkey-kbd">Alt+A</span> 偵測 · <span className="hotkey-kbd">Alt+T</span> 穿透 ·{' '}
            <span className="hotkey-kbd">Alt+S</span> 問AI
          </span>
        )}
      </footer>
    </div>
  );
};

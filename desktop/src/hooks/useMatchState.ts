import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type {
  LiveDetectionFrame, LiveStatsBundle, MatchReadings, OverlayConfig, ReadingSource, S19DataBundle, TftOverlayApi,
} from '../types';
import { ageMatchReadings, applyDetectedTelemetry, emptyMatchReadings, READING_FRESH_MS, validRound } from '../lib/matchReadings';
import { applyRosterSync, copiesAtStar, emptyRoster, getRosterUnits, updateRosterFromFrame } from '../lib/shopTracker';
import { getFreshDecisionFrame, getNextVisionEvidenceDeadline } from '../lib/visionFreshness';
import {
  emptyMatchUnlocks, getDecisionShopOffers, observeMatchUnlocks, recordManualUnlock,
  recordManualUnlockProgress, resolveDecisionUnlockTasks, resolveUnlockTasks, type MatchUnlockState,
} from '../lib/unlockState';
import { describeRouteBlock, type AugmentChoice, type AugmentChoices } from '../lib/strategy';
import type { ShopUnlockStatus } from '../lib/shopFeasibility';
import { getDefaultRoundForStage } from '../lib/economyEngine';
import {
  addOrUpdateSpecialItem as reduceAddOrUpdateSpecialItem,
  clearMatchSpecials as reduceClearMatchSpecials,
  emptyMatchSpecialState,
  mergeDetectedSpecials,
  removeSpecialItem as reduceRemoveSpecialItem,
  setOpeningEncounter as reduceSetOpeningEncounter,
  setOpeningNote as reduceSetOpeningNote,
  setSpecialItemHolder as reduceSetSpecialItemHolder,
  type MatchSpecialState,
  type SpecialEquipmentCategory,
} from '../lib/matchSpecials';
import { useAutoRosterSync } from './useAutoRosterSync';

const emptyAugmentChoices: AugmentChoices = {};
const noConfirmedOwnedIds: readonly string[] = [];

interface UseMatchStateParams {
  api: TftOverlayApi;
  s19: S19DataBundle | null;
  config: OverlayConfig | null;
  s19Ref: MutableRefObject<S19DataBundle | null>;
  liveStatsRef: MutableRefObject<LiveStatsBundle | null>;
  configRef: MutableRefObject<OverlayConfig | null>;
  isLoading: boolean;
}

export function useMatchState({
  api, s19, config, s19Ref, liveStatsRef, configRef, isLoading,
}: UseMatchStateParams) {
  const [detection, setDetection] = useState<LiveDetectionFrame | null>(null);
  const [readings, setReadings] = useState<MatchReadings>(emptyMatchReadings);
  const readingsRef = useRef(readings);
  readingsRef.current = readings;
  const [selectedComponentIds, setSelectedComponentIds] = useState<string[]>([]);
  const [augmentChoices, setAugmentChoices] = useState<AugmentChoices>(emptyAugmentChoices);
  const augmentChoicesRef = useRef(augmentChoices);
  const [manualBoard, setManualBoard] = useState<string[] | null>(null);
  const [manualBench, setManualBench] = useState<string[] | null>(null);
  const [roster, setRoster] = useState(emptyRoster);
  const rosterRef = useRef(emptyRoster);
  const [matchUnlocks, setMatchUnlocks] = useState(emptyMatchUnlocks);
  const matchUnlocksRef = useRef(emptyMatchUnlocks);
  const [specialState, setSpecialState] = useState<MatchSpecialState>(emptyMatchSpecialState);
  const specialStateRef = useRef<MatchSpecialState>(emptyMatchSpecialState);
  const manualMatchResetAt = useRef(0);
  const lastRosterSyncAt = useRef(0);
  const [evidenceTick, setEvidenceTick] = useState(0);
  const [poolUnitIds, setPoolUnitIds] = useState<string[]>([]);
  const [autoSyncTelemetry, setAutoSyncTelemetry] = useState(true);
  const autoSyncTelemetryRef = useRef(true);
  autoSyncTelemetryRef.current = autoSyncTelemetry;
  const lastTelemetryFrameAt = useRef(0);
  const manualHold = useRef<Partial<Record<keyof MatchReadings, number>>>({});

  const updateAugmentChoices = useCallback((choices: AugmentChoices) => {
    augmentChoicesRef.current = choices;
    setAugmentChoices(choices);
  }, []);

  const changeAugmentChoice = useCallback((id: string, choice: AugmentChoice) => {
    const choices = { ...augmentChoicesRef.current };
    if (choice === 'unknown') delete choices[id];
    else choices[id] = choice;
    updateAugmentChoices(choices);
  }, [updateAugmentChoices]);

  const updateMatchUnlocks = useCallback((state: MatchUnlockState) => {
    matchUnlocksRef.current = state;
    setMatchUnlocks(state);
  }, []);

  const updateSpecialState = useCallback((next: MatchSpecialState) => {
    specialStateRef.current = next;
    setSpecialState(next);
  }, []);

  const addOrUpdateSpecialItem = useCallback(
    (category: SpecialEquipmentCategory, itemId: string, count?: number, holderIds?: readonly string[]) => {
      updateSpecialState(reduceAddOrUpdateSpecialItem(specialStateRef.current, category, itemId, count, holderIds));
    },
    [updateSpecialState],
  );

  const removeSpecialItem = useCallback(
    (category: SpecialEquipmentCategory, itemId: string) => {
      updateSpecialState(reduceRemoveSpecialItem(specialStateRef.current, category, itemId));
    },
    [updateSpecialState],
  );

  const setSpecialItemHolder = useCallback(
    (category: SpecialEquipmentCategory, itemId: string, holderId: string | null, slotIndex = 0) => {
      updateSpecialState(reduceSetSpecialItemHolder(specialStateRef.current, category, itemId, holderId, slotIndex));
    },
    [updateSpecialState],
  );

  const setOpeningEncounter = useCallback(
    (encounterId: string | null) => {
      updateSpecialState(reduceSetOpeningEncounter(specialStateRef.current, encounterId));
    },
    [updateSpecialState],
  );

  const setOpeningNote = useCallback(
    (note: string) => {
      updateSpecialState(reduceSetOpeningNote(specialStateRef.current, note));
    },
    [updateSpecialState],
  );

  const clearMatchSpecials = useCallback(() => {
    updateSpecialState(reduceClearMatchSpecials());
  }, [updateSpecialState]);

  const currentHp = readings.hp.source === 'auto_recent' ? null : readings.hp.value;
  const decisionGold = readings.gold.source === 'auto_recent' ? null : readings.gold.value;
  const stageNum = readings.round.value ? Number(readings.round.value[0]) : 0;
  const currentLevel = readings.level.value ?? 0;
  const currentRound = readings.round.value ?? '';
  const currentGold = readings.gold.value ?? 0;
  const hasEconomy = stageNum >= 2 && readings.level.value != null && decisionGold != null;

  useEffect(() => {
    const now = Date.now();
    const deadline = getNextVisionEvidenceDeadline([detection?.timestamp, roster.lastTraitsAt], now);
    if (deadline == null) return;
    const timer = window.setTimeout(() => setEvidenceTick((tick) => tick + 1), Math.max(1, deadline - now));
    return () => window.clearTimeout(timer);
  }, [detection?.timestamp, roster.lastTraitsAt, evidenceTick]);

  const rosterUnits = useMemo(() => getRosterUnits(roster, Date.now()), [roster, evidenceTick]);
  const automaticBoardIds = useMemo(() => rosterUnits.board.map((unit) => unit.championId), [rosterUnits]);
  const automaticBenchIds = useMemo(() => rosterUnits.bench.flatMap((unit) =>
    unit.championId ? Array<string>(copiesAtStar(unit.starLevel)).fill(unit.championId) : []), [rosterUnits]);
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
  const traitSource: ReadingSource = latestTraits.length ? 'auto'
    : roster.lastTraits.length ? 'auto_recent' : displayTraits.length ? 'inferred' : 'unverified';

  const decisionDetection = useMemo(() => (
    detection && detection.timestamp > manualMatchResetAt.current && detection.timestamp >= (roster.frame?.timestamp ?? 0)
      ? getFreshDecisionFrame(detection) : null
  ), [detection, evidenceTick, roster.frame?.timestamp]);
  const decisionShop = useMemo(() => (s19 ? getDecisionShopOffers(decisionDetection, s19.catalog) : []), [decisionDetection, s19]);
  const fusedSpecialState = useMemo(
    () => mergeDetectedSpecials(specialState, decisionDetection?.items, s19?.catalog),
    [specialState, decisionDetection?.items, s19?.catalog],
  );
  const unlockTasks = useMemo(() => (
    s19 ? resolveDecisionUnlockTasks(
      s19.catalog, resolveUnlockTasks(matchUnlocks, s19.catalog, currentRound, s19.rules),
      noConfirmedOwnedIds, decisionShop, {}, currentRound, s19.rules
    ) : undefined
  ), [matchUnlocks, s19, currentRound, decisionShop]);

  const accumulatePoolFromFrame = useCallback((frame: LiveDetectionFrame | null, forceTelemetry = false) => {
    if (!frame) return;
    const bundle = s19Ref.current;
    const stats = liveStatsRef.current;
    if (bundle && stats) {
      const prior = rosterRef.current;
      const pin = configRef.current?.pinnedCompId;
      const route = stats.liveComps.find((comp) => comp.id === pin) ?? bundle.comps.comps.find((comp) => comp.id === pin);
      const routeUnits = route ? ('core_units' in route ? route.core_units : route.units) : [];
      const noPinnedUnits: string[] = [];
      const unitsFor = (state: MatchUnlockState, round: string | null) => {
        if (!route) return noPinnedUnits;
        const tasks = resolveUnlockTasks(state, bundle.catalog, round, bundle.rules);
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
            updateSpecialState(reduceClearMatchSpecials());
            matchUnlocksRef.current = observeMatchUnlocks(previousUnlocks, next.match, observation, bundle.catalog, [], now);
            const resetPinned = unitsFor(matchUnlocksRef.current, next.round);
            if (resetPinned !== pinned) next = updateRosterFromFrame(before, observation, bundle, stats, observation.timestamp, resetPinned);
          } else {
            matchUnlocksRef.current = observed;
          }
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
            if (!merged.has(id)) { merged.add(id); changed = true; }
          }
          return changed ? [...merged].slice(-28) : prev;
        });
      }
    }
    if (autoSyncTelemetryRef.current || forceTelemetry) {
      const frames = [...(frame.rosterHistory ?? []), frame].filter(
        (observation) => observation.timestamp > Math.max(lastTelemetryFrameAt.current, manualMatchResetAt.current)
      );
      if (frames.length) {
        lastTelemetryFrameAt.current = Math.max(...frames.map((observation) => observation.timestamp));
        const now = Date.now();
        const hold = forceTelemetry ? {} : { ...manualHold.current };
        setReadings((prev) => frames.reduce((current, observation) =>
          applyDetectedTelemetry(current, observation.telemetry, hold, now, observation.timestamp), prev));
      }
    }
  }, [s19Ref, liveStatsRef, configRef, updateAugmentChoices, updateMatchUnlocks, updateSpecialState]);

  const applyDetectionFrame = useCallback((frame: LiveDetectionFrame | null, forceTelemetry = false) => {
    setDetection(frame);
    accumulatePoolFromFrame(frame, forceTelemetry);
  }, [accumulatePoolFromFrame]);

  useEffect(() => api.onLiveDetection((frame) => applyDetectionFrame(frame)), [api, applyDetectionFrame]);
  useAutoRosterSync({ api, config, configRef, isLoading, s19, roster, rosterRef, setRoster });

  useEffect(() => {
    const deadlines = Object.values(readings).flatMap((reading) =>
      reading.source === 'auto' && reading.observedAt != null ? [reading.observedAt + READING_FRESH_MS] : []);
    if (!deadlines.length) return;
    const timer = window.setTimeout(() => setReadings((prev) => ageMatchReadings(prev, Date.now())),
      Math.max(1, Math.min(...deadlines) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [readings]);

  const changeUnlock = useCallback((id: string, status: ShopUnlockStatus, progress?: number) => {
    const reading = ageMatchReadings(readingsRef.current, Date.now()).round;
    const round = reading.source === 'manual' || reading.source === 'auto' ? reading.value : null;
    updateMatchUnlocks(recordManualUnlock(matchUnlocksRef.current, rosterRef.current.match, id, status, progress, round));
  }, [updateMatchUnlocks]);

  const changeUnlockProgress = useCallback((id: string, progress?: number) => {
    updateMatchUnlocks(recordManualUnlockProgress(matchUnlocksRef.current, rosterRef.current.match, id, progress));
  }, [updateMatchUnlocks]);

  const handleManualHpChange = useCallback((hp: number | null) => {
    if (hp != null && (!Number.isInteger(hp) || hp < 0 || hp > 100)) return;
    manualHold.current.hp = hp == null ? 0 : Date.now() + 20_000;
    setReadings((prev) => ({ ...prev, hp: hp == null ? emptyMatchReadings.hp : { value: hp, source: 'manual' } }));
  }, []);

  const handleManualRoundChange = useCallback((round: string) => {
    if (!validRound(round)) return;
    if (/^1-[1-3]$/.test(round) && Number(readingsRef.current.round.value?.[0] ?? 0) >= 3) {
      updateAugmentChoices(emptyAugmentChoices);
      updateSpecialState(reduceClearMatchSpecials());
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
  }, [updateAugmentChoices, updateMatchUnlocks, updateSpecialState]);

  const handleStageChange = useCallback((stage: number) => {
    handleManualRoundChange(stage === 1 ? '1-1' : getDefaultRoundForStage(stage, s19Ref.current?.rules.economy_benchmarks));
  }, [handleManualRoundChange, s19Ref]);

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
  }, [s19Ref, updateMatchUnlocks]);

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

  const handleRemoveBenchUnit = useCallback((id: string) => {
    setManualBench((prev) => {
      const units = prev ?? automaticBenchIds;
      const index = units.lastIndexOf(id);
      return units.filter((_, current) => current !== index);
    });
  }, [automaticBenchIds]);

  const handleRestoreRoster = useCallback(() => { setManualBoard(null); setManualBench(null); }, []);
  const handleClearBoardUnits = useCallback(() => setManualBoard([]), []);
  const handleChangeComponentCount = useCallback((id: string, delta: number) => {
    setSelectedComponentIds((prev) => {
      if (delta > 0) return [...prev, id];
      const index = prev.lastIndexOf(id);
      return prev.filter((_, current) => current !== index);
    });
  }, []);
  const handleToggleComponent = useCallback((id: string) => {
    setSelectedComponentIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }, []);
  const handleClearComponents = useCallback(() => setSelectedComponentIds([]), []);
  const handleResetPool = useCallback(() => setPoolUnitIds([]), []);

  const handleScanOnce = useCallback(async () => {
    const frame = await api.runScanOnce();
    if (!frame) throw new Error('未取得新畫面，已保留上次讀值。');
    applyDetectionFrame(frame, true);
    return Boolean(frame.telemetry && [frame.telemetry.round, frame.telemetry.level, frame.telemetry.gold, frame.telemetry.hp]
      .some((value) => value != null));
  }, [api, applyDetectionFrame]);

  return {
    detection, readings, currentHp, decisionGold, stageNum, currentLevel, currentRound, currentGold, hasEconomy,
    selectedComponentIds, augmentChoices, augmentChoicesRef, changeAugmentChoice, manualBoard, manualBench,
    roster, rosterUnits, boardUnitIds, benchUnitIds, boardCopyIds, boardSource, benchSource, unknownBenchCount,
    displayTraits, traitSource, decisionDetection, decisionShop, matchUnlocks, unlockTasks, changeUnlock,
    changeUnlockProgress, specialState, fusedSpecialState, addOrUpdateSpecialItem, removeSpecialItem,
    setSpecialItemHolder, setOpeningEncounter, setOpeningNote, clearMatchSpecials,
    poolUnitIds, autoSyncTelemetry, setAutoSyncTelemetry, applyDetectionFrame,
    handleManualHpChange, handleManualRoundChange, handleStageChange, handleManualLevelChange, handleManualGoldChange,
    handleAddBoardUnit, handleAddBenchUnit, handleRemoveBoardUnit, handleRemoveBenchUnit, handleRestoreRoster,
    handleClearBoardUnits, handleChangeComponentCount, handleToggleComponent, handleClearComponents, handleResetPool,
    handleScanOnce,
  };
}

export type MatchStateValue = ReturnType<typeof useMatchState>;

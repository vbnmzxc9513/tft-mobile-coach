import React, { useMemo, useState } from 'react';
import { Compass, Copy, Crosshair, Sparkles } from 'lucide-react';
import type { DetectedShopSlot, DetectedTraitSlot, ReadingSource, HudCalibration, LiveCompStat, LiveDetectionFrame, LiveStatsBundle, MatchReadings, OverlayConfig, S19DataBundle } from '../types';
import type { CompRecommendation, StageRecommendationResult } from '../lib/compEngine';
import { rankExplorationRoutes } from '../lib/explorationEngine';
import type { GoldPrEvaluation } from '../lib/economyEngine';
import { getOverlayApi, isAndroidRuntime } from '../lib/bridge';
import { countUnits, rankPivotRoutes, type computeLockedPlan, type LockedCompTarget } from '../lib/lockedPlanEngine';
import type { evaluateShopPickValues } from '../lib/shopPickValue';
import { BoardUnitEditor } from './BoardUnitEditor';
import { MatchStatusCard } from './MatchStatusCard';
import { CalibrationEditor } from './CalibrationEditor';
import { getUnlockUnitName, type MatchUnlockState, type resolveUnlockTasks } from '../lib/unlockState';
import type { ShopUnlockStatus } from '../lib/shopFeasibility';
import { describeRouteBlock, getStrategyAugmentIds, type AugmentChoice, type AugmentChoices } from '../lib/strategy';
import { evaluateAugmentFit } from '../lib/augmentFit';
import {
  countMatchSpecials,
  emptyMatchSpecialState,
  getCatalogArtifacts,
  getCatalogEmblems,
  getCatalogEncounters,
  hasAnyMatchSpecials,
  type MatchSpecialState,
  type SpecialEquipmentCategory,
  type SpecialEquipmentEntry,
} from '../lib/matchSpecials';

interface LiveHudTabProps {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  config: OverlayConfig;
  detection: LiveDetectionFrame | null;
  rosterEditorShop?: DetectedShopSlot[];
  shopEvaluation: ReturnType<typeof evaluateShopPickValues> | null;
  readings: MatchReadings;
  goldEvaluation: GoldPrEvaluation | null;
  boardUnitIds: string[];
  benchUnitIds: string[];
  boardCopyIds?: string[];
  boardSource?: ReadingSource;
  benchSource?: ReadingSource;
  traitSource?: ReadingSource;
  displayTraits?: DetectedTraitSlot[];
  boardStars?: Array<{ championId: string; starLevel: number | null }>;
  benchStars?: Array<{ championId: string | null; starLevel: number | null }>;
  inferredBoardNote?: string;
  unknownBenchCount?: number;
  onRestoreRoster?: () => void;
  selectedComponentIds: string[];
  lockedPlan: ReturnType<typeof computeLockedPlan> | null;
  pinnedComp?: LockedCompTarget;
  pinnedBlock?: string | null;
  unlockState?: MatchUnlockState;
  unlockTasks?: ReturnType<typeof resolveUnlockTasks>;
  onChangeUnlock?: (id: string, status: ShopUnlockStatus, progress?: number) => void;
  onChangeUnlockProgress?: (id: string, progress?: number) => void;
  augmentChoices?: AugmentChoices;
  onChangeAugmentChoice?: (id: string, choice: AugmentChoice) => void;
  specialState?: MatchSpecialState;
  fusedSpecialState?: MatchSpecialState;
  onAddOrUpdateSpecialItem?: (category: SpecialEquipmentCategory, itemId: string, count?: number, holderIds?: readonly string[]) => void;
  onRemoveSpecialItem?: (category: SpecialEquipmentCategory, itemId: string) => void;
  onSetSpecialItemHolder?: (category: SpecialEquipmentCategory, itemId: string, holderId: string | null, slotIndex?: number) => void;
  onSetOpeningEncounter?: (encounterId: string | null) => void;
  onSetOpeningNote?: (note: string) => void;
  onClearMatchSpecials?: () => void;
  autoSyncTelemetry: boolean;
  recommendationResult: StageRecommendationResult;
  onToggleAutoSyncTelemetry: (enabled: boolean) => void;
  onChangeLevel: (level: number) => void;
  onChangeRound: (round: string) => void;
  onChangeGold: (gold: number) => void;
  onChangeHp: (hp: number | null) => void;
  onAddBoardUnit: (id: string) => void;
  onRemoveBoardUnit: (id: string) => void;
  onAddBenchUnit: (id: string) => void;
  onRemoveBenchUnit: (id: string) => void;
  onChangeComponentCount: (id: string, delta: number) => void;
  onToggleAutoScan: (enabled: boolean) => Promise<void>;
  onToggleShowHud: (visible: boolean) => Promise<void>;
  onScanOnce: () => Promise<boolean>;
  onSelectComp: (comp: LiveCompStat) => Promise<void>;
  onSetPinnedComp: (compId: string | null) => Promise<void>;
  onUpdateCalibration: (cal: Partial<HudCalibration>) => Promise<void>;
  onOpenAdvisorTab: () => void;
  onAskAiWithContext: () => void;
}

export function LiveHudTab({
  s19, liveStats, config, detection, rosterEditorShop, shopEvaluation, readings, goldEvaluation, boardUnitIds, benchUnitIds,
  boardCopyIds, boardSource, benchSource, traitSource, displayTraits, boardStars, benchStars,
  inferredBoardNote, unknownBenchCount = 0, onRestoreRoster,
  selectedComponentIds, lockedPlan, pinnedComp, pinnedBlock, augmentChoices, onChangeAugmentChoice, unlockState, unlockTasks, onChangeUnlock, onChangeUnlockProgress,
  specialState, fusedSpecialState, onAddOrUpdateSpecialItem, onRemoveSpecialItem, onSetSpecialItemHolder,
  onSetOpeningEncounter, onSetOpeningNote, onClearMatchSpecials,
  autoSyncTelemetry, recommendationResult,
  onToggleAutoSyncTelemetry, onChangeLevel, onChangeRound, onChangeGold, onChangeHp, onAddBoardUnit,
  onRemoveBoardUnit, onAddBenchUnit, onRemoveBenchUnit, onChangeComponentCount, onToggleAutoScan, onToggleShowHud,
  onScanOnce, onSelectComp, onSetPinnedComp, onUpdateCalibration, onOpenAdvisorTab, onAskAiWithContext,
}: LiveHudTabProps) {
  const [unlockUnitId, setUnlockUnitId] = useState('');
  const [selectedEmblemId, setSelectedEmblemId] = useState('');
  const [selectedEmblemCount, setSelectedEmblemCount] = useState(1);
  const [selectedArtifactId, setSelectedArtifactId] = useState('');
  const unlockUnit = s19.catalog.champions.find((unit) => unit.id === unlockUnitId && unit.unlockable);
  const unlockRecord = unlockUnit ? unlockState?.manual?.[unlockUnit.id] : undefined;
  const unlockTask = unlockUnit ? unlockTasks?.tasks[unlockUnit.id] : undefined;
  const [showCalibration, setShowCalibration] = useState(false);
  const [editingRegions, setEditingRegions] = useState(false);
  const [scanningNow, setScanningNow] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState('');
  const [pivotFor, setPivotFor] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const isAndroid = isAndroidRuntime();
  const stageNum = Number(readings.round.value?.[0] ?? 0);
  const currentLevel = readings.level.value ?? 0;
  const pinnedId = config.pinnedCompId;
  const exploration = useMemo(() => pinnedId ? [] : rankExplorationRoutes(recommendationResult.viableRecommendations),
    [pinnedId, recommendationResult.viableRecommendations]);
  const showingPivots = Boolean(pinnedId && pivotFor === pinnedId);
  const pivots = rankPivotRoutes(showingPivots, pinnedId ?? '', recommendationResult.recommendations, boardUnitIds, benchUnitIds);
  const names = new Map(s19.catalog.champions.map((unit) => [unit.id, unit.name]));
  const nameOf = (id: string) => names.get(id) ?? id;
  const shop = detection?.shop ?? [];
  const rosterEditorDetection = detection && rosterEditorShop ? { ...detection, shop: rosterEditorShop } : detection;
  const componentCounts = countUnits(selectedComponentIds);
  const strategyAugmentIds = getStrategyAugmentIds(s19.rules, s19.current?.set);
  const strategyAugments = s19.catalog.augments?.filter((augment) => strategyAugmentIds.includes(augment.id)) ?? [];
  const catalogEmblems = useMemo(() => getCatalogEmblems(s19.catalog), [s19.catalog]);
  const catalogArtifacts = useMemo(() => getCatalogArtifacts(s19.catalog), [s19.catalog]);
  const catalogEncounters = useMemo(() => getCatalogEncounters(s19.catalog), [s19.catalog]);
  const itemNames = useMemo(
    () => new Map((s19.catalog.items ?? []).map((item) => [item.id, item.name])),
    [s19.catalog.items],
  );
  const activeSpecials = fusedSpecialState ?? specialState ?? emptyMatchSpecialState;
  const specialCounts = countMatchSpecials(activeSpecials);
  const specialSummaryParts = [
    specialCounts.emblemCount ? `徽章 ${specialCounts.emblemCount}` : '',
    specialCounts.artifactCount ? `神器 ${specialCounts.artifactCount}` : '',
    specialCounts.hasOpening ? '開局' : '',
  ].filter(Boolean);
  const holderCandidates = useMemo(() => {
    const priorityIds = new Set<string>([
      ...boardUnitIds,
      ...benchUnitIds,
      ...(pinnedComp?.units ?? []),
    ]);
    const prioritized = s19.catalog.champions.filter((unit) => priorityIds.has(unit.id));
    const others = s19.catalog.champions
      .filter((unit) => !priorityIds.has(unit.id))
      .slice()
      .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name, 'zh-Hant'));
    return { prioritized, others };
  }, [s19.catalog.champions, boardUnitIds, benchUnitIds, pinnedComp?.units]);

  const handleHolderChange = (entry: SpecialEquipmentEntry, holderId: string) => {
    const manualList = entry.category === 'emblem' ? specialState?.emblems : specialState?.artifacts;
    const existsManually = Boolean(manualList?.some((item) => item.itemId === entry.itemId));
    if (!existsManually && onAddOrUpdateSpecialItem) {
      onAddOrUpdateSpecialItem(entry.category, entry.itemId, entry.count, holderId ? [holderId] : []);
      return;
    }
    onSetSpecialItemHolder?.(entry.category, entry.itemId, holderId || null, 0);
  };

  const scan = async () => {
    setScanningNow(true);
    setRefreshMessage('');
    try {
      const changed = await onScanOnce();
      setRefreshMessage(changed ? '已掃描新畫面' : '本次未讀到數值，仍顯示上次讀值');
    } catch {
      setRefreshMessage('未取得新畫面，請確認畫面擷取權限');
    }
    finally { setScanningNow(false); }
  };
  const lock = async (comp: LiveCompStat) => {
    await onSelectComp(comp);
    setPivotFor(null);
  };
  const copy = async () => {
    const copied = pinnedComp?.teamCode && await getOverlayApi().copyText(pinnedComp.teamCode).catch(() => false);
    setNotice(copied ? '隊伍代碼已複製' : '無法複製隊伍代碼');
  };

  const routeCard = (route: CompRecommendation, detail?: string) => (
    <div className="match-route" key={route.comp.id}>
      <div className="match-heading">
        <strong>
          <span className={`tier-pill tier-${route.comp.tier}`}>{route.comp.tier}</span> {route.comp.name}
          {route.variantSummary && route.variantSummary.variantType !== 'standard' && (
            <span className="patch-badge variant-badge" style={{ marginLeft: 5 }}>{route.variantSummary.label}</span>
          )}
        </strong>
        <span>{route.score} 分</span>
      </div>
      <small>{route.windowBadge}{detail && ` · ${detail}`}</small>
      {route.variantSummary && route.variantSummary.variantType !== 'standard' && route.variantSummary.fitReasons.length > 0 && (
        <small className="variant-note">{route.variantSummary.fitReasons[0]}</small>
      )}
      <button className="btn-secondary" onClick={() => void lock(route.comp)}>🎯 鎖定並複製代碼</button>
    </div>
  );

  const explorationCard = ({ route, goal }: (typeof exploration)[number]) => {
    const { comp, readiness } = route;
    const upgrade = readiness.upgrades[0];
    const onBoard = route.transitionBoard.units.filter((unit) => unit.owned).length;
    const upgradeText = upgrade ? `商店可補 ${upgrade.name} 第 ${upgrade.copies} 張`
      : readiness.pairs.length ? `${readiness.pairs[0]} 已有登記對子` : '';
    const coreText = readiness.registeredCore.length ? `已登記 ${readiness.registeredCore.length} 位核心` : '';
    const shopText = readiness.affordableCore.length ? `商店可買 ${readiness.affordableCore[0]}`
      : readiness.visibleCore.length ? `商店有 ${readiness.visibleCore[0]}，需確認金錢` : '';
    const gearText = readiness.craftableItem ? `可合 ${readiness.craftableItem}`
      : readiness.equippedItem ? `已讀到 ${readiness.equippedItem}` : '';
    const boardText = onBoard ? `可沿用 ${onBoard} 位上場棋子`
      : route.matchedTraitLabels.length ? `可沿用 ${route.matchedTraitLabels[0]}` : '';
    const signals = goal === '穩血' ? [upgradeText, boardText, gearText, coreText, shopText]
      : [coreText, upgradeText, gearText, shopText, boardText];
    const reasons = signals.filter(Boolean).slice(0, goal === '上限' ? 1 : 2);
    if (goal === '上限') reasons.unshift(`版本吃雞率 ${comp.winRate}%`);
    if (goal === '穩血' && !reasons.length) reasons.push(`版本前四率 ${comp.top4Rate}%`, '先觀察來牌');
    if (!reasons.length) reasons.push('依版本數據，先觀察來牌');
    const gaps = [
      readiness.levelsAway > 0 ? `Lv${comp.activationLevel} 啟動` : '',
      readiness.missingCore.length ? `確認核心 ${readiness.missingCore.slice(0, 2).join('、')}${readiness.missingCore.length > 2 ? '等' : ''}` : '',
      readiness.hasUnlockCore && !readiness.levelsAway ? '核對解鎖條件' : '',
    ].filter(Boolean).slice(0, 2);
    const variant = route.variantSummary;
    const activeNonStandardVariant = variant && variant.variantType !== 'standard' ? variant : null;
    return (
      <article className="match-route match-exploration-route" key={comp.id}>
        <div className="match-heading">
          <strong>
            <span className="match-goal">{goal}</span>{comp.name}
            {activeNonStandardVariant && (
              <span className="patch-badge variant-badge" style={{ marginLeft: 5 }}>
                {activeNonStandardVariant.label}
              </span>
            )}
          </strong>
          <span className={`tier-pill tier-${comp.tier}`}>{comp.tier}</span>
        </div>
        <small>{reasons.join(' · ')}</small>
        {activeNonStandardVariant && (activeNonStandardVariant.fitReasons.length > 0 || activeNonStandardVariant.holderGuidance.length > 0) && (
          <small className="variant-note">
            {[...activeNonStandardVariant.holderGuidance, ...activeNonStandardVariant.fitReasons].slice(0, 2).join(' · ')}
          </small>
        )}
        <small><b>下一步</b> {gaps.join(' · ') || (upgrade ? '先確認升星進度' : '已達啟動等級，確認站位與裝備')}</small>
        <button className="btn-secondary" onClick={() => void lock(comp)}>🎯 鎖定並複製代碼</button>
      </article>
    );
  };

  const labeledUnit = (id: string, star: number | null) => `${nameOf(id)}${star ? `★${star}` : ''}`;
  const benchText = benchStars
    ? [...countUnits(benchStars.flatMap((unit) => unit.championId ? labeledUnit(unit.championId, unit.starLevel) : []))]
      .map(([label, count]) => count > 1 ? `${label}×${count}` : label).join('、')
    : [...countUnits(benchUnitIds)].map(([id, count]) => `${nameOf(id)}×${count}`).join('、');

  return (
    <div className="tab-body">
      <div className={`scroll-pane match-pane ${isAndroid ? 'match-mobile' : ''}`}>
        {!isAndroid && (
          <div className="card" role="status">
            {!config.autoScanEnabled ? '畫面辨識已暫停，按 Alt+A 恢復'
              : !detection ? '正在取得遊戲畫面…'
                : !detection.tftWindowFound ? '未辨識到 TFT 對局。請確認遊戲在前景，或從座標校準擷取主螢幕。'
                  : detection.captureMode === 'screen' ? '已從主螢幕辨識 TFT 對局'
                    : detection.hudViewport === null ? '已擷取 TFT 視窗，浮標正在等待座標對齊'
                      : `已連接遊戲視窗：${detection.sourceName}`}
          </div>
        )}
        <MatchStatusCard
          readings={readings} onRefresh={() => void scan()} refreshing={scanningNow} refreshMessage={refreshMessage} goldPr={goldEvaluation?.pr ?? null}
          traits={displayTraits ?? detection?.activeTraits ?? []}
          itemsVisible={detection?.traitPanelVisible === false || Boolean(detection?.items.length)}
          traitSource={traitSource} boardSource={boardSource} benchSource={benchSource}
          board={boardStars ? boardStars.map((unit) => labeledUnit(unit.championId, unit.starLevel)).join('、') : boardUnitIds.map(nameOf).join('、')}
          bench={[benchText, unknownBenchCount ? `＋${unknownBenchCount} 未知` : ''].filter(Boolean).join(' ')}
          onChangeRound={onChangeRound} onChangeLevel={onChangeLevel} onChangeGold={onChangeGold} onChangeHp={onChangeHp}
        >
          {inferredBoardNote && <small>{inferredBoardNote}</small>}
          <details>
            <summary>登記備戰區與上場棋子</summary>
            {(boardSource === 'manual' || benchSource === 'manual') && onRestoreRoster &&
              <button className="chip" onClick={onRestoreRoster}>恢復自動辨識</button>}
            <BoardUnitEditor s19={s19} championStats={liveStats.champions} detection={rosterEditorDetection}
              boardUnitIds={boardUnitIds} benchUnitIds={benchUnitIds}
              onAddBoardUnit={onAddBoardUnit} onRemoveBoardUnit={onRemoveBoardUnit}
              onAddBenchUnit={onAddBenchUnit} onRemoveBenchUnit={onRemoveBenchUnit} />
          </details>
          {onChangeUnlock && <details>
            <summary>登記本局解鎖任務</summary>
            <div className="match-editor">
              <label>解鎖英雄 <select value={unlockUnitId} onChange={(event) => setUnlockUnitId(event.currentTarget.value)}>
                <option value="">選擇英雄</option>
                {s19.catalog.champions.filter((unit) => unit.unlockable).map((unit) =>
                  <option key={unit.id} value={unit.id}>{getUnlockUnitName(unit, s19.rules)}</option>)}
              </select></label>
              {unlockUnit && <>
                <small>{unlockUnit.unlock?.conditions.map((condition) => condition.description).join('；')}</small>
                <label>任務狀態 <select value={unlockRecord?.status ?? 'unknown'}
                  onChange={(event) => onChangeUnlock(unlockUnit.id, event.currentTarget.value as ShopUnlockStatus, unlockRecord?.progress)}>
                  <option value="unknown">未確認</option>
                  <option value="not_unlocked">尚未完成</option>
                  <option value="pending_first_refresh">任務已完成，待首次刷新</option>
                  <option value="unlocked">已確認解鎖</option>
                </select></label>
                <label>已完成次數（選填） <input type="number" min="0" max="999" step="1"
                  value={unlockRecord?.progress ?? ''} onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (value === '' || (Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 999))
                      onChangeUnlockProgress?.(unlockUnit.id, value === '' ? undefined : Number(value));
                  }} /></label>
                {unlockTask && <small>{unlockTask.reason}</small>}
                <small>次數只作紀錄；完成任務後請確認狀態。新對局會清空。</small>
              </>}
            </div>
          </details>}
          {strategyAugments.length > 0 && onChangeAugmentChoice && <details>
            <summary>登記已選增幅</summary>
            <div className="match-editor">
              {strategyAugments.map((augment) => <label key={augment.id}>
                {augment.name}{' '}
                <select value={augmentChoices?.[augment.id] ?? 'unknown'}
                  onChange={(event) => onChangeAugmentChoice(augment.id, event.currentTarget.value as AugmentChoice)}>
                  <option value="unknown">未確認</option>
                  <option value="selected">已選</option>
                  <option value="missing">未選</option>
                </select>
              </label>)}
            </div>
          </details>}
          <details>
            <summary>登記手上散件{selectedComponentIds.length ? `（${selectedComponentIds.length}）` : ''}</summary>
            <div className="chip-row" style={{ marginTop: 4 }}>
              {s19.catalog.components.map((item) => {
                const count = componentCounts.get(item.id) ?? 0;
                return <span key={item.id} className="chip-row">
                  <button className={`chip ${count ? 'selected' : ''}`} onClick={() => onChangeComponentCount(item.id, 1)}>
                    + {item.short_name}{count > 0 && `×${count}`}
                  </button>
                  {count > 0 && <button className="chip" aria-label={`移除一個${item.short_name}`}
                    onClick={() => onChangeComponentCount(item.id, -1)}>−</button>}
                </span>;
              })}
            </div>
          </details>
          {(catalogEmblems.length > 0 || catalogArtifacts.length > 0 || catalogEncounters.length > 0) && (
            <details>
              <summary>
                登記徽章、神器與開局{specialSummaryParts.length ? `（${specialSummaryParts.join(' · ')}）` : ''}
              </summary>
              <div className="match-editor">
                {catalogEmblems.length > 0 && (
                  <div className="match-special-group">
                    <div className="chip-row">
                      <label>
                        徽章{' '}
                        <select
                          aria-label="選擇徽章"
                          value={selectedEmblemId}
                          onChange={(event) => setSelectedEmblemId(event.currentTarget.value)}
                        >
                          <option value="">選擇徽章</option>
                          {catalogEmblems.map((item) => (
                            <option key={item.id} value={item.id}>{item.name}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        數量{' '}
                        <input
                          aria-label="徽章數量"
                          type="number"
                          min={1}
                          max={9}
                          step={1}
                          value={selectedEmblemCount}
                          onChange={(event) => {
                            const n = Number(event.currentTarget.value);
                            if (Number.isInteger(n) && n >= 1 && n <= 9) setSelectedEmblemCount(n);
                          }}
                        />
                      </label>
                      <button
                        className="chip"
                        disabled={!selectedEmblemId}
                        onClick={() => {
                          if (!selectedEmblemId) return;
                          onAddOrUpdateSpecialItem?.('emblem', selectedEmblemId, selectedEmblemCount);
                          setSelectedEmblemId('');
                          setSelectedEmblemCount(1);
                        }}
                      >
                        + 登記徽章
                      </button>
                    </div>
                    {activeSpecials.emblems.map((entry) => {
                      const label = itemNames.get(entry.itemId) ?? entry.itemId;
                      return (
                        <div className="match-special-row" key={`emblem-${entry.itemId}`}>
                          <strong>{label}×{entry.count}</strong>
                          <div className="chip-row">
                            <button
                              className="chip"
                              aria-label={`減少${label}`}
                              onClick={() => onAddOrUpdateSpecialItem?.('emblem', entry.itemId, entry.count - 1)}
                            >
                              −
                            </button>
                            <button
                              className="chip"
                              aria-label={`增加${label}`}
                              onClick={() => onAddOrUpdateSpecialItem?.('emblem', entry.itemId, entry.count + 1)}
                            >
                              +
                            </button>
                            <select
                              aria-label={`${label}持有者`}
                              value={entry.holderIds[0] ?? ''}
                              onChange={(event) => handleHolderChange(entry, event.currentTarget.value)}
                            >
                              <option value="">持有者（未指定）</option>
                              {holderCandidates.prioritized.length > 0 && (
                                <optgroup label="目前棋盤／目標陣容">
                                  {holderCandidates.prioritized.map((unit) => (
                                    <option key={unit.id} value={unit.id}>{unit.name}</option>
                                  ))}
                                </optgroup>
                              )}
                              <optgroup label="全部英雄">
                                {holderCandidates.others.map((unit) => (
                                  <option key={unit.id} value={unit.id}>{unit.cost}費 {unit.name}</option>
                                ))}
                              </optgroup>
                            </select>
                            <button
                              className="chip"
                              aria-label={`移除${label}`}
                              onClick={() => onRemoveSpecialItem?.('emblem', entry.itemId)}
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {catalogArtifacts.length > 0 && (
                  <div className="match-special-group">
                    <div className="chip-row">
                      <label>
                        神器{' '}
                        <select
                          aria-label="選擇神器"
                          value={selectedArtifactId}
                          onChange={(event) => setSelectedArtifactId(event.currentTarget.value)}
                        >
                          <option value="">選擇神器</option>
                          {catalogArtifacts.map((item) => (
                            <option key={item.id} value={item.id}>{item.name}</option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="chip"
                        disabled={!selectedArtifactId}
                        onClick={() => {
                          if (!selectedArtifactId) return;
                          onAddOrUpdateSpecialItem?.('artifact', selectedArtifactId, 1);
                          setSelectedArtifactId('');
                        }}
                      >
                        + 登記神器
                      </button>
                    </div>
                    {activeSpecials.artifacts.map((entry) => {
                      const label = itemNames.get(entry.itemId) ?? entry.itemId;
                      return (
                        <div className="match-special-row" key={`artifact-${entry.itemId}`}>
                          <strong>{label}{entry.count > 1 ? `×${entry.count}` : ''}</strong>
                          <div className="chip-row">
                            <button
                              className="chip"
                              aria-label={`減少${label}`}
                              onClick={() => onAddOrUpdateSpecialItem?.('artifact', entry.itemId, entry.count - 1)}
                            >
                              −
                            </button>
                            <button
                              className="chip"
                              aria-label={`增加${label}`}
                              onClick={() => onAddOrUpdateSpecialItem?.('artifact', entry.itemId, entry.count + 1)}
                            >
                              +
                            </button>
                            <select
                              aria-label={`${label}持有者`}
                              value={entry.holderIds[0] ?? ''}
                              onChange={(event) => handleHolderChange(entry, event.currentTarget.value)}
                            >
                              <option value="">持有者（未指定）</option>
                              {holderCandidates.prioritized.length > 0 && (
                                <optgroup label="目前棋盤／目標陣容">
                                  {holderCandidates.prioritized.map((unit) => (
                                    <option key={unit.id} value={unit.id}>{unit.name}</option>
                                  ))}
                                </optgroup>
                              )}
                              <optgroup label="全部英雄">
                                {holderCandidates.others.map((unit) => (
                                  <option key={unit.id} value={unit.id}>{unit.cost}費 {unit.name}</option>
                                ))}
                              </optgroup>
                            </select>
                            <button
                              className="chip"
                              aria-label={`移除${label}`}
                              onClick={() => onRemoveSpecialItem?.('artifact', entry.itemId)}
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {catalogEncounters.length > 0 && (
                  <label>
                    開局奇遇{' '}
                    <select
                      aria-label="開局奇遇"
                      value={activeSpecials.openingEncounterId ?? ''}
                      onChange={(event) => onSetOpeningEncounter?.(event.currentTarget.value || null)}
                    >
                      <option value="">未指定</option>
                      {catalogEncounters.map((enc) => (
                        <option key={enc.id} value={enc.id}>{enc.name}</option>
                      ))}
                    </select>
                  </label>
                )}

                <label>
                  開局備註{' '}
                  <input
                    aria-label="開局備註"
                    type="text"
                    value={activeSpecials.openingNote}
                    placeholder="選填（如：三金開局、雙散件）"
                    onChange={(event) => onSetOpeningNote?.(event.currentTarget.value)}
                  />
                </label>

                {hasAnyMatchSpecials(specialState) && onClearMatchSpecials && (
                  <button className="chip" onClick={onClearMatchSpecials}>清除本局徽章與開局</button>
                )}
                <small>自動辨識到的徽章／神器會合併顯示，開新對局會自動清空。</small>
              </div>
            </details>
          )}
        </MatchStatusCard>

        {pinnedId ? (
          <section className="card card-gold match-status">
            <strong>{pinnedBlock ? '已暫停鎖定陣容' : `已鎖定陣容 · ${pinnedComp?.name ?? '資料包中找不到陣容'}`}</strong>
            {pinnedBlock && <small>{pinnedBlock}</small>}
            {pinnedComp && <small>
              {pinnedComp.tier && <span className={`tier-pill tier-${pinnedComp.tier}`}>{pinnedComp.tier}</span>}
              {pinnedComp.activationLevel != null ? ` ${pinnedComp.activationLevel} 等啟動` : '沿用攻略陣容'}
              {lockedPlan?.variantSummary && (
                <span
                  className={`patch-badge ${lockedPlan.variantSummary.variantType !== 'standard' ? 'variant-badge' : ''}`}
                  style={{ marginLeft: 6 }}
                >
                  {lockedPlan.variantSummary.label}
                </span>
              )}
            </small>}
            {lockedPlan?.variantSummary && (
              lockedPlan.variantSummary.fitReasons.length > 0
              || lockedPlan.variantSummary.holderGuidance.length > 0
              || lockedPlan.variantSummary.alternativeNotes.length > 0
            ) && (
              <div className="match-editor">
                {lockedPlan.variantSummary.holderGuidance.length > 0 && (
                  <small className="variant-note">
                    <strong>攜帶者建議</strong> · {lockedPlan.variantSummary.holderGuidance.join('；')}
                  </small>
                )}
                {lockedPlan.variantSummary.fitReasons.length > 0 && (
                  <small className="variant-note">
                    <strong>變體條件</strong> · {lockedPlan.variantSummary.fitReasons.join('；')}
                  </small>
                )}
                {lockedPlan.variantSummary.variantType === 'standard' && lockedPlan.variantSummary.alternativeNotes.length > 0 && (
                  <small>{lockedPlan.variantSummary.alternativeNotes[0]}</small>
                )}
              </div>
            )}
            <div className="chip-row">
              {pinnedComp && <button className="chip" onClick={() => void copy()}><Copy size={11} /> 複製代碼</button>}
              <button className="chip" aria-expanded={showingPivots}
                onClick={() => setPivotFor(showingPivots ? null : pinnedId)}>
                {showingPivots ? '收起轉陣選項' : '🔄 我要轉陣'}
              </button>
              <button className="chip" onClick={() => { setPivotFor(null); void onSetPinnedComp(null); }}>✕ 解除鎖定</button>
            </div>
            {lockedPlan && <ol className="match-plan">
              {lockedPlan.action && <li><strong>本回合操作</strong> · {lockedPlan.action}</li>}
              <li><strong>商店取捨</strong> · {lockedPlan.shopPicks.length
                ? lockedPlan.shopPicks.map((pick) => [pick.tag, pick.name, pick.upgrade, pick.purchaseNote].filter(Boolean).join(' ')).join('、')
                : '目前沒有辨識到可補位的牌'}
                {lockedPlan.skip.length > 0 && <small>可跳過 {lockedPlan.skip.join('、')}</small>}
              </li>
              <li><strong>核心與下件合裝</strong> · {lockedPlan.coreProgress}
                <small>{lockedPlan.itemPlan}</small>
                {lockedPlan.upgradeProgress && <small>按登記張數估算 · {lockedPlan.upgradeProgress}</small>}
              </li>
            </ol>}
            {lockedPlan?.guide && <div className="match-editor">
              {lockedPlan.guide.conditions && <small><strong>開局條件</strong> · {lockedPlan.guide.conditions}</small>}
              {lockedPlan.guide.recommendedAugments.length > 0 && <small>
                <strong>攻略推薦增幅</strong> · {lockedPlan.guide.recommendedAugments.join('、')}
              </small>}
              {lockedPlan.guide.unlocks.length > 0 && <details>
                <summary>解鎖目標</summary>
                <div className="match-editor">
                  {lockedPlan.guide.unlocks.map((unlock) => <small key={unlock.id}>
                    <strong>{unlock.name}</strong>{unlock.conditions && ` · ${unlock.conditions}`}
                  </small>)}
                </div>
              </details>}
            </div>}
            {lockedPlan && (
              <section className="match-milestones" aria-label={lockedPlan.guide ? '階段攻略' : '等級里程碑'}>
                <strong>{lockedPlan.guide ? '階段攻略' : '等級里程碑'}</strong>
                {lockedPlan.milestones.map((step) => (
                  <details key={`${step.stage}-${step.state}`} open={step.state === 'current'}
                    className={`match-milestone match-milestone-${step.state}`}>
                    <summary aria-current={step.state === 'current' ? 'step' : undefined}>
                      <strong>階段 {step.stage}{step.stage === 5 ? '+' : ''}</strong>{step.target && ` · ${step.target}`}
                      {step.state === 'current' && <span className="match-source match-source-auto">目前</span>}
                      <span className="match-milestone-goal">{step.goal}</span>
                    </summary>
                    <div className="match-milestone-extra">
                      {step.detail && <small>{step.detail}</small>}
                      <small>裝備 · {step.gear}</small>
                      {step.units && <small>優先留 · {step.units}</small>}
                      {step.unlocks.map((unlock) => <small key={unlock}>{unlock}</small>)}
                    </div>
                  </details>
                ))}
              </section>
            )}
            {lockedPlan && lockedPlan.equipment.length > 0 && (
              <section className="match-loadouts" aria-label="陣容裝備配置">
                <strong>陣容裝備配置</strong>
                {lockedPlan.equipment.map((build) => (
                  <details key={build.championId} className="match-loadout">
                    <summary>
                      <strong>{build.role} · {build.name}</strong>
                      <span className="match-loadout-items">
                        {build.items.map((item, index) => (
                          <span key={`${item.id}-${index}`} className={item.canCraft ? 'match-craftable' : undefined}>
                            {item.name}{item.canCraft ? ' ✓' : ''}
                          </span>
                        ))}
                      </span>
                    </summary>
                    <div className="match-loadout-recipes">
                      {build.items.map((item, index) => (
                        <small key={`${item.id}-${index}`}>
                          {item.name} · {item.observed ? '已辨識到成裝'
                            : item.recipe.length ? `${item.recipe.join('＋')}（${item.canCraft ? '散件足，可合' : `缺 ${item.missing.join('、')}`}）`
                            : '配置推薦'}
                        </small>
                      ))}
                    </div>
                  </details>
                ))}
                <small>✓ 表示按計畫分配散件後可以合成。成裝辨識僅代表有看到該裝備。</small>
              </section>
            )}
            {showingPivots && <div className="match-editor" aria-label="轉陣候選">
              <strong>轉陣候選</strong>
              {pivots.length ? pivots.map(({ route, kept, retention }) => routeCard(route, [
                retention == null ? '尚未登記棋子' : `可保留 ${kept} 種棋子（${retention}%）`,
                route.matchedTraitLabels.length ? `沿用 ${route.matchedTraitLabels.join('、')}` : '',
                route.matchedComponentCount > 0 ? `符合 ${route.matchedComponentCount} 種散件` : '',
              ].filter(Boolean).join(' · '))) : <small>目前沒有可比較的路線，請先確認回合與等級。</small>}
            </div>}
          </section>
        ) : (
          <section className="card match-status">
            <div className="match-heading">
              <strong>開局探索 · 自適應候選</strong>
              <button className="chip" onClick={onOpenAdvisorTab}><Compass size={11} /> 全部路線</button>
            </div>
            {exploration.length ? exploration.map(explorationCard) : (
              <small>{stageNum && currentLevel ? '目前沒有在啟動時機內的候選，可查看全部路線。'
                : '讀到回合與等級後會顯示候選，也可在上方手動修正。'}</small>
            )}
            {s19.comps.comps.length > 0 && <details>
              <summary>選擇人工攻略</summary>
              <div className="match-editor">
                {s19.comps.comps.map((guide) => {
                  const blocked = describeRouteBlock(s19, guide, augmentChoices, unlockTasks);
                  return <div className="match-route" key={guide.id}>
                    <strong>{guide.name}</strong>
                    <small>{guide.conditions}</small>
                    {blocked && <small>{blocked}</small>}
                    <button className="btn-secondary" disabled={Boolean(blocked)} onClick={() => void onSetPinnedComp(guide.id)}>鎖定攻略</button>
                  </div>;
                })}
              </div>
            </details>}
          </section>
        )}

        {notice && <small role="status">{notice}</small>}
        <details className="card">
          <summary><Crosshair size={11} /> 掃描與座標校準</summary>
          <div className="match-editor">
            <div className="chip-row">
              <button className={`chip ${config.autoScanEnabled ? 'selected' : ''}`} onClick={() => void onToggleAutoScan(!config.autoScanEnabled)}>自動掃描</button>
              <button className={`chip ${config.showOnScreenHud ? 'selected' : ''}`} aria-pressed={config.showOnScreenHud}
                onClick={() => void onToggleShowHud(!config.showOnScreenHud)}>螢幕浮標 {config.showOnScreenHud ? '開' : '關'}</button>
              <button className={`chip ${autoSyncTelemetry ? 'selected' : ''}`} onClick={() => onToggleAutoSyncTelemetry(!autoSyncTelemetry)}>自動同步數值</button>
              {typeof window !== 'undefined' && window.tftOverlay?.captureCalibration
                ? <button className="chip" onClick={() => setEditingRegions(true)}>拖曳校準辨識框</button>
                : <button className="chip" onClick={() => setShowCalibration((value) => !value)}>微調座標</button>}
            </div>
            {detection && <small>{detection.sourceName} · {detection.scanDurationMs}ms</small>}
            {showCalibration && <>
              <label><input type="checkbox" checked={config.calibration.showBoxes}
                onChange={(event) => void onUpdateCalibration({ showBoxes: event.target.checked })} /> 顯示校準框</label>
              {(['shopYOffset', 'augmentYOffset'] as const).map((key) => <label key={key}>
                {key === 'shopYOffset' ? '商店' : '增幅'}垂直偏移
                <input type="range" min={-0.06} max={0.06} step={0.005} value={config.calibration[key]}
                  onChange={(event) => void onUpdateCalibration({ [key]: Number(event.target.value) })} />
                {(config.calibration[key] * 100).toFixed(1)}%
              </label>)}
            </>}
          </div>
        </details>
        {editingRegions && <CalibrationEditor calibration={config.calibration}
          onSave={onUpdateCalibration} onClose={() => setEditingRegions(false)} />}

        <section className="card match-status">
          <strong>商店選牌期望值</strong>
          <small>{shopEvaluation?.source}{shopEvaluation?.source === '辨識羈絆' && '估分（未計換位）'}</small>
          {shop.length ? shop.map((slot) => {
            const pick = shopEvaluation?.values.get(slot.slot);
            return <div className="match-route" key={slot.slot}>
              <div className="match-heading">
                <span>{slot.slot + 1} · {slot.name ?? (slot.empty ? '空位' : '未辨識')}</span>
                {slot.championId && <strong>{pick?.score != null ? `${pick.score > 0 ? '+' : ''}${pick.score} 分` : '—'}</strong>}
              </div>
              {pick?.reason && <small>{pick.reason}</small>}
            </div>;
          }) : <small>尚未辨識到商店棋子</small>}
        </section>
        {/* Detected Augments */}
        {detection?.augmentModalActive && (
          <div className="card" style={{ borderColor: 'rgba(167, 139, 250, 0.5)' }}>
            <div className="section-label">
              <span style={{ color: '#ddd6fe' }}>✨ 偵測到增幅選擇畫面（3 選 1）</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {detection.augments.map((aug) => {
                const fit = evaluateAugmentFit(aug.augmentId, s19, {
                  pinnedComp,
                  topViableRoutes: recommendationResult.viableRecommendations.slice(0, 5),
                  stageNum,
                  currentLevel,
                  goldPr: goldEvaluation?.pr ?? null,
                  augmentChoices,
                });
                return (
                  <div key={aug.slot} style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(15,23,42,0.72)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {fit.badge && <span className={`patch-badge augment-fit-${fit.fitLevel}`}>{fit.badge}</span>}
                      {aug.rarityLabel && <span className="patch-badge">{aug.rarityLabel}</span>}
                      <strong style={{ fontSize: 12 }}>{aug.name || `槽位 ${aug.slot + 1} 未辨識`}</strong>
                    </div>
                    {fit.reasons.length > 0 && (
                      <div className="augment-fit-reasons">{fit.reasons.join(' · ')}</div>
                    )}
                    {aug.desc && <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3 }}>{aug.desc}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Detected Items */}
        {detection && detection.items.length > 0 && (
          <div className="card">
            <div className="section-label">偵測到裝備欄道具</div>
            <div className="chip-row">
              {detection.items.map((item) => (
                <span key={`${item.slot}-${item.itemId}`} className="chip" style={{ cursor: 'default' }}>
                  {item.tier && <span className={`tier-pill tier-${item.tier}`}>{item.tier}</span>}
                  {item.name}
                  {item.avgPlace !== null && <span style={{ color: '#94a3b8' }}>#{item.avgPlace}</span>}
                </span>
              ))}
            </div>
          </div>
        )}

        <button className="btn-secondary" onClick={onAskAiWithContext} style={{ width: '100%' }}>
          <Sparkles size={13} color="#f5c451" /> 有疑問嗎？帶入目前偵測狀態去問 AI 教練（按需啟用）
        </button>
      </div>
    </div>
  );
}

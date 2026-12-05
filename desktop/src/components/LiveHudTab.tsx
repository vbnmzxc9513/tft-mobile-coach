import React, { useMemo, useState } from 'react';
import { Compass, Copy, Crosshair, Sparkles } from 'lucide-react';
import type { DetectedTraitSlot, ReadingSource, HudCalibration, LiveCompStat, LiveDetectionFrame, LiveStatsBundle, MatchReadings, OverlayConfig, S19DataBundle } from '../types';
import type { CompRecommendation, StageRecommendationResult } from '../lib/compEngine';
import { rankExplorationRoutes } from '../lib/explorationEngine';
import type { GoldPrEvaluation } from '../lib/economyEngine';
import { getOverlayApi, isAndroidRuntime } from '../lib/bridge';
import { countUnits, rankPivotRoutes, type computeLockedPlan, type LockedCompTarget } from '../lib/lockedPlanEngine';
import { evaluateShopPickValues } from '../lib/shopPickValue';
import { BoardUnitEditor } from './BoardUnitEditor';
import { MatchStatusCard } from './MatchStatusCard';

interface LiveHudTabProps {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  config: OverlayConfig;
  detection: LiveDetectionFrame | null;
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
  s19, liveStats, config, detection, readings, goldEvaluation, boardUnitIds, benchUnitIds,
  boardCopyIds, boardSource, benchSource, traitSource, displayTraits, boardStars, benchStars,
  inferredBoardNote, unknownBenchCount = 0, onRestoreRoster,
  selectedComponentIds, lockedPlan, pinnedComp, autoSyncTelemetry, recommendationResult,
  onToggleAutoSyncTelemetry, onChangeLevel, onChangeRound, onChangeGold, onChangeHp, onAddBoardUnit,
  onRemoveBoardUnit, onAddBenchUnit, onRemoveBenchUnit, onChangeComponentCount, onToggleAutoScan, onToggleShowHud,
  onScanOnce, onSelectComp, onSetPinnedComp, onUpdateCalibration, onOpenAdvisorTab, onAskAiWithContext,
}: LiveHudTabProps) {
  const [showCalibration, setShowCalibration] = useState(false);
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
  const componentCounts = countUnits(selectedComponentIds);
  const shopEvaluation = useMemo(() => evaluateShopPickValues({
    s19, liveStats, shop: detection?.shop ?? [], detectedTraits: detection?.traitPanelVisible === false && detection.items.length ? [] : detection?.activeTraits ?? [],
    boardUnitIds, boardCopyIds, benchUnitIds, pinnedCompId: pinnedId, currentLevel, stageNum,
  }), [s19, liveStats, detection, boardUnitIds, boardCopyIds, benchUnitIds, pinnedId, currentLevel, stageNum]);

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
        <strong><span className={`tier-pill tier-${route.comp.tier}`}>{route.comp.tier}</span> {route.comp.name}</strong>
        <span>{route.score} 分</span>
      </div>
      <small>{route.windowBadge}{detail && ` · ${detail}`}</small>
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
    return (
      <article className="match-route match-exploration-route" key={comp.id}>
        <div className="match-heading">
          <strong><span className="match-goal">{goal}</span>{comp.name}</strong>
          <span className={`tier-pill tier-${comp.tier}`}>{comp.tier}</span>
        </div>
        <small>{reasons.join(' · ')}</small>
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
            <summary>手動微調棋子</summary>
            {(boardSource === 'manual' || benchSource === 'manual') && onRestoreRoster &&
              <button className="chip" onClick={onRestoreRoster}>恢復自動辨識</button>}
            <BoardUnitEditor s19={s19} detection={detection} boardUnitIds={boardUnitIds} benchUnitIds={benchUnitIds}
              onAddBoardUnit={onAddBoardUnit} onRemoveBoardUnit={onRemoveBoardUnit}
              onAddBenchUnit={onAddBenchUnit} onRemoveBenchUnit={onRemoveBenchUnit} />
          </details>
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
        </MatchStatusCard>

        {pinnedId ? (
          <section className="card card-gold match-status">
            <strong>已鎖定陣容 · {pinnedComp?.name ?? '資料包中找不到陣容'}</strong>
            {pinnedComp && <small>
              {pinnedComp.tier && <span className={`tier-pill tier-${pinnedComp.tier}`}>{pinnedComp.tier}</span>}
              {pinnedComp.activationLevel != null ? ` ${pinnedComp.activationLevel} 等啟動` : '沿用攻略陣容'}
            </small>}
            <div className="chip-row">
              {pinnedComp && <button className="chip" onClick={() => void copy()}><Copy size={11} /> 複製代碼</button>}
              <button className="chip" aria-expanded={showingPivots}
                onClick={() => setPivotFor(showingPivots ? null : pinnedId)}>
                {showingPivots ? '收起轉陣選項' : '🔄 我要轉陣'}
              </button>
              <button className="chip" onClick={() => { setPivotFor(null); void onSetPinnedComp(null); }}>✕ 解除鎖定</button>
            </div>
            {lockedPlan && <ol className="match-plan">
              <li><strong>本回合操作</strong> · {lockedPlan.action}</li>
              <li><strong>商店取捨</strong> · {lockedPlan.shopPicks.length
                ? lockedPlan.shopPicks.map((pick) => [pick.tag, pick.name, pick.upgrade].filter(Boolean).join(' ')).join('、')
                : '目前沒有辨識到可補位的牌'}
                {lockedPlan.skip.length > 0 && <small>可跳過 {lockedPlan.skip.join('、')}</small>}
              </li>
              <li><strong>核心與下件合裝</strong> · {lockedPlan.coreProgress}
                <small>{lockedPlan.itemPlan}</small>
                {lockedPlan.upgradeProgress && <small>按登記張數估算 · {lockedPlan.upgradeProgress}</small>}
              </li>
            </ol>}
            {lockedPlan && (
              <section className="match-milestones" aria-label="等級里程碑">
                <strong>等級里程碑</strong>
                {lockedPlan.milestones.map((step) => (
                  <details key={`${step.stage}-${step.state}`} open={step.state === 'current'}
                    className={`match-milestone match-milestone-${step.state}`}>
                    <summary aria-current={step.state === 'current' ? 'step' : undefined}>
                      <strong>階段 {step.stage}{step.stage === 5 ? '+' : ''}</strong> · {step.target}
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
                <small>✓ 表示以目前散件可單獨合成。成裝辨識僅代表有看到該裝備。</small>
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
          </section>
        )}

        {notice && <small role="status">{notice}</small>}
        <details className="card">
          <summary><Crosshair size={11} /> 掃描與座標校準</summary>
          <div className="match-editor">
            <div className="chip-row">
              <button className={`chip ${config.autoScanEnabled ? 'selected' : ''}`} onClick={() => void onToggleAutoScan(!config.autoScanEnabled)}>自動掃描</button>
              <button className={`chip ${config.showOnScreenHud ? 'selected' : ''}`} onClick={() => void onToggleShowHud(!config.showOnScreenHud)}>螢幕浮標</button>
              <button className={`chip ${autoSyncTelemetry ? 'selected' : ''}`} onClick={() => onToggleAutoSyncTelemetry(!autoSyncTelemetry)}>自動同步數值</button>
              <button className="chip" onClick={() => setShowCalibration((value) => !value)}>微調座標</button>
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

        <section className="card match-status">
          <strong>商店選牌期望值</strong>
          <small>{shopEvaluation.source}{shopEvaluation.source === '辨識羈絆' && '估分（未計換位）'}</small>
          {shop.length ? shop.map((slot) => {
            const pick = shopEvaluation.values.get(slot.slot);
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
              {detection.augments.map((aug) => (
                <div key={aug.slot} style={{ padding: '6px 8px', borderRadius: 8, background: 'rgba(15,23,42,0.72)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {aug.editorialTier && <span className={`tier-pill tier-${aug.editorialTier}`}>{aug.editorialTier}</span>}
                    {aug.rarityLabel && <span className="patch-badge">{aug.rarityLabel}</span>}
                    <strong style={{ fontSize: 12 }}>{aug.name || `槽位 ${aug.slot + 1} 未辨識`}</strong>
                  </div>
                  {aug.desc && <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3 }}>{aug.desc}</div>}
                </div>
              ))}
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

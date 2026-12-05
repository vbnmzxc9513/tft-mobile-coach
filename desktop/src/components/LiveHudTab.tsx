import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  Compass,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  Pin,
  PinOff,
  Plus,
  Radar,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { HudCalibration, LiveCompStat, LiveDetectionFrame, LiveStatsBundle, OverlayConfig, S19DataBundle } from '../types';
import type { StageRecommendationResult } from '../lib/compEngine';
import type { GoldPrEvaluation } from '../lib/economyEngine';
import { getOverlayApi, isAndroidRuntime } from '../lib/bridge';
import { GoldPrCard } from './GoldPrCard';
import { NextPickPanel } from './NextPickPanel';
import { BoardUnitEditor } from './BoardUnitEditor';
import { evaluateShopPickValues } from '../lib/shopPickValue';

interface LiveHudTabProps {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  config: OverlayConfig;
  detection: LiveDetectionFrame | null;
  stageNum: number;
  currentLevel: number;
  goldEvaluation: GoldPrEvaluation;
  boardUnitIds: string[];
  autoSyncTelemetry: boolean;
  recommendationResult: StageRecommendationResult;
  onToggleAutoSyncTelemetry: (enabled: boolean) => void;
  onChangeStage: (stageNum: number) => void;
  onChangeLevel: (level: number) => void;
  onChangeRound: (round: string) => void;
  onChangeGold: (gold: number) => void;
  onAddBoardUnit: (id: string) => void;
  onRemoveBoardUnit: (id: string) => void;
  onClearBoardUnits: () => void;
  onToggleAutoScan: (enabled: boolean) => Promise<void>;
  onToggleShowHud: (visible: boolean) => Promise<void>;
  onScanOnce: () => Promise<void>;
  onSelectComp: (comp: LiveCompStat) => Promise<void>;
  onSetPinnedComp: (compId: string | null) => Promise<void>;
  onUpdateCalibration: (cal: Partial<HudCalibration>) => Promise<void>;
  onOpenAdvisorTab: () => void;
  onOpenStatsTab: () => void;
  onAskAiWithContext: () => void;
}

function ShopScore({ score }: { score: number | null | undefined }) {
  if (score == null) return <span style={{ color: '#94a3b8' }}>—</span>;
  return (
    <strong style={{ color: score > 0 ? '#6ee7b7' : score < 0 ? '#fca5a5' : '#cbd5e1' }}>
      {score > 0 ? '+' : ''}{score} 分
    </strong>
  );
}

export const LiveHudTab: React.FC<LiveHudTabProps> = ({
  s19,
  liveStats,
  config,
  detection,
  stageNum,
  currentLevel,
  goldEvaluation,
  boardUnitIds,
  autoSyncTelemetry,
  recommendationResult,
  onToggleAutoSyncTelemetry,
  onChangeStage,
  onChangeLevel,
  onChangeRound,
  onChangeGold,
  onAddBoardUnit,
  onRemoveBoardUnit,
  onClearBoardUnits,
  onToggleAutoScan,
  onToggleShowHud,
  onScanOnce,
  onSelectComp,
  onSetPinnedComp,
  onUpdateCalibration,
  onOpenAdvisorTab,
  onOpenStatsTab,
  onAskAiWithContext,
}) => {
  const isAndroid = isAndroidRuntime();
  const [showCalibration, setShowCalibration] = useState(false);
  const [showMobileControls, setShowMobileControls] = useState(false);
  const [showFullActionTip, setShowFullActionTip] = useState(false);
  const [scanningNow, setScanningNow] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const pinnedLiveComp = liveStats.liveComps.find((c) => c.id === config.pinnedCompId) || null;
  const pinnedCurated = s19.comps.comps.find((c) => c.id === config.pinnedCompId) || null;
  const topPick = recommendationResult.topPick;
  const pivot = recommendationResult.pivotSuggestion;

  const shopEvaluation = useMemo(() => evaluateShopPickValues({
    s19,
    liveStats,
    shop: detection?.shop ?? [],
    detectedTraits: detection?.activeTraits ?? [],
    boardUnitIds,
    pinnedCompId: config.pinnedCompId,
    currentLevel,
    stageNum,
  }), [s19, liveStats, detection, boardUnitIds, config.pinnedCompId, currentLevel, stageNum]);

  const boardEditor = (
    <details>
      <summary style={{ cursor: 'pointer', color: '#67e8f9' }}>編輯上場棋子（{boardUnitIds.length}）</summary>
      <BoardUnitEditor
        s19={s19}
        boardUnitIds={boardUnitIds}
        detection={detection}
        onAddBoardUnit={onAddBoardUnit}
        onRemoveBoardUnit={onRemoveBoardUnit}
      />
    </details>
  );

  const shopScoreContext = (
    <div style={{ fontSize: 10.5, color: '#94a3b8', margin: '3px 0 6px' }}>
      {shopEvaluation.source}
      {shopEvaluation.source === '辨識羈絆' && '估分（未計換位）'}
      {shopEvaluation.goalName && ` · 目標 ${shopEvaluation.goalName}`}
      {' · 分數為加入棋子後的陣容價值變化'}
    </div>
  );

  const handleManualScan = async () => {
    setScanningNow(true);
    try {
      await onScanOnce();
    } finally {
      setScanningNow(false);
    }
  };

  const handleSelectAndCopy = async (comp: LiveCompStat) => {
    await getOverlayApi().copyText(comp.teamCode);
    await onSelectComp(comp);
    setCopiedId(comp.id);
    setTimeout(() => setCopiedId((prev) => (prev === comp.id ? null : prev)), 2400);
  };

  if (isAndroid) {
    const adaptiveRoutes = (
      recommendationResult.viableRecommendations.length > 0
        ? recommendationResult.viableRecommendations
        : recommendationResult.recommendations
    ).slice(0, 3);
    const activeRoute = recommendationResult.recommendations.find((route) => route.isPinned) ?? adaptiveRoutes[0];
    const actionTip = activeRoute?.actionNow || goldEvaluation.actionTip;
    const detectedShop = (detection?.shop || []).filter((s) => s.championId && s.name);
    const detectedShopIds = new Set(detectedShop.map((s) => s.championId!));
    const activeTraits = detection?.activeTraits || [];
    const detTel = detection?.telemetry;

    return (
      <div className="tab-body">
        <div className="scroll-pane" style={{ gap: 8, padding: '8px 8px 14px' }}>
          {/* 1. Compact 1-Line Live State Strip */}
          <div className="card card-gold" style={{ padding: '7px 9px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}>
                <span style={{ color: config.autoScanEnabled ? '#34d399' : '#94a3b8', fontWeight: 800 }}>
                  {config.autoScanEnabled ? '●' : '○'} {detTel?.round || goldEvaluation.round}
                </span>
                <span style={{ color: '#e2e8f0', fontWeight: 700 }}>
                  Lv{detTel?.level ?? currentLevel}
                </span>
                <span style={{ color: '#f5c451', fontWeight: 800 }}>
                  {detTel?.gold ?? goldEvaluation.gold}金
                </span>
                <span style={{ fontSize: 10.5, color: '#67e8f9' }}>PR{goldEvaluation.pr}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  className="icon-btn"
                  style={{ padding: '3px 6px', fontSize: 10.5 }}
                  onClick={() => void handleManualScan()}
                  disabled={scanningNow}
                  title="立即掃描盤面"
                >
                  <RefreshCw size={11} />
                </button>
                <button
                  className={`icon-btn ${showMobileControls ? 'active' : ''}`}
                  style={{ padding: '3px 7px', fontSize: 10.5 }}
                  onClick={() => setShowMobileControls((v) => !v)}
                >
                  <SlidersHorizontal size={11} /> {showMobileControls ? '收起' : '微調'}
                </button>
              </div>
            </div>

            <button
              type="button"
              aria-expanded={showFullActionTip}
              onClick={() => setShowFullActionTip((shown) => !shown)}
              style={{
                display: 'block', width: '100%', marginTop: 4, padding: '3px 0',
                background: 'none', border: 0, textAlign: 'left', cursor: 'pointer',
                fontSize: 11, color: '#fde68a', overflow: 'hidden', textOverflow: 'ellipsis',
                whiteSpace: showFullActionTip ? 'normal' : 'nowrap',
              }}
            >
              {showFullActionTip ? '▾' : '▸'} 回合提示 · {actionTip}
            </button>

            {activeTraits.length > 0 && (
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                {activeTraits.map((tr) => (
                  <span
                    key={`${tr.slot}-${tr.traitId}`}
                    className="patch-badge"
                    style={{
                      fontSize: 10.5,
                      padding: '1px 6px',
                      background: 'rgba(167, 139, 250, 0.22)',
                      color: '#ede9fe',
                      borderColor: 'rgba(167, 139, 250, 0.5)',
                    }}
                  >
                    {tr.count != null ? `${tr.count} ` : ''}
                    {tr.name}
                  </span>
                ))}
              </div>
            )}

            {/* Collapsible Controls & Calibration (Hidden during normal combat) */}
            {showMobileControls && (
              <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(148,163,184,0.2)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="chip-row">
                  <button
                    className={`chip ${config.autoScanEnabled ? 'selected' : ''}`}
                    onClick={() => void onToggleAutoScan(!config.autoScanEnabled)}
                  >
                    {config.autoScanEnabled ? '自動掃描：開' : '自動掃描：關'}
                  </button>
                  <button
                    className={`chip ${config.showOnScreenHud ? 'cyan' : ''}`}
                    onClick={() => void onToggleShowHud(!config.showOnScreenHud)}
                  >
                    {config.showOnScreenHud ? '商店浮標：開' : '商店浮標：關'}
                  </button>
                  <button
                    className={`chip ${autoSyncTelemetry ? 'selected' : ''}`}
                    onClick={() => onToggleAutoSyncTelemetry(!autoSyncTelemetry)}
                  >
                    {autoSyncTelemetry ? '自動同步：開' : '自動同步：關'}
                  </button>
                  <button
                    className={`chip ${config.calibration.showBoxes ? 'selected' : ''}`}
                    onClick={() => void onUpdateCalibration({ showBoxes: !config.calibration.showBoxes })}
                  >
                    {config.calibration.showBoxes ? '紅框校準：開' : '紅框校準：關'}
                  </button>
                </div>
                <div className="chip-row" style={{ alignItems: 'center', fontSize: 11 }}>
                  <span style={{ color: '#94a3b8' }}>階段</span>
                  {[2, 3, 4, 5].map((st) => (
                    <button
                      key={st}
                      className={`chip ${stageNum === st ? 'selected' : ''}`}
                      onClick={() => onChangeStage(st)}
                    >
                      {st}
                    </button>
                  ))}
                  <span style={{ color: '#94a3b8', marginLeft: 4 }}>等</span>
                  {[4, 5, 6, 7, 8, 9].map((lv) => (
                    <button
                      key={lv}
                      className={`chip ${currentLevel === lv ? 'cyan' : ''}`}
                      onClick={() => onChangeLevel(lv)}
                    >
                      {lv}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
                  <span style={{ color: '#94a3b8' }}>金錢</span>
                  <button className="chip" onClick={() => onChangeGold(Math.max(0, goldEvaluation.gold - 10))}>-10</button>
                  <strong style={{ color: '#f5c451', minWidth: 34, textAlign: 'center' }}>{goldEvaluation.gold}</strong>
                  <button className="chip" onClick={() => onChangeGold(Math.min(199, goldEvaluation.gold + 10))}>+10</button>
                  <span style={{ color: '#94a3b8', marginLeft: 'auto', fontSize: 10 }}>
                    {detection ? `${detection.scanDurationMs}ms` : '尚未掃描'}
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="card" style={{ padding: '7px 9px' }}>
            <strong>商店選牌期望值</strong>
            {shopScoreContext}
            {detectedShop.length ? detectedShop.map((slot) => {
              const pick = shopEvaluation.values.get(slot.slot);
              return (
                <div key={slot.slot} style={{ padding: '4px 0', borderBottom: '1px solid #334155' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                    <span>{slot.name}</span>
                    <ShopScore score={pick?.score} />
                  </div>
                  {pick?.reason && <small style={{ color: '#94a3b8' }}>{pick.reason}</small>}
                </div>
              );
            }) : <div style={{ fontSize: 11, color: '#94a3b8' }}>尚未辨識到商店棋子</div>}
            <div style={{ marginTop: 6 }}>{boardEditor}</div>
          </div>

          {/* 3. Adaptive Route Choices (Top 3 switchable routes ranked by LIVE board) */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 2px' }}>
            <span style={{ fontSize: 11.5, fontWeight: 800, color: '#fde68a' }}>
              🎯 自適應路線選項（依目前盤面即時排序）
            </span>
            <button
              className="icon-btn"
              style={{ fontSize: 10.5, padding: '2px 6px' }}
              onClick={onOpenAdvisorTab}
            >
              全部 →
            </button>
          </div>

          {adaptiveRoutes.map((rec, idx) => {
            const isPinned = config.pinnedCompId === rec.comp.id;
            const carryBuild = rec.comp.builds[0];
            return (
              <div
                key={rec.comp.id}
                className={`card ${isPinned ? 'card-gold' : ''}`}
                style={{
                  padding: '8px 9px',
                  borderColor: isPinned
                    ? 'rgba(245, 196, 81, 0.85)'
                    : idx === 0
                      ? 'rgba(34, 211, 238, 0.45)'
                      : 'rgba(148, 163, 184, 0.22)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    <span className={`tier-pill tier-${rec.comp.tier}`}>{rec.comp.tier}</span>
                    <span
                      style={{
                        fontWeight: 800,
                        fontSize: 12.5,
                        color: isPinned ? '#fde68a' : '#f8fafc',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {rec.comp.name}
                    </span>
                    <span style={{ fontSize: 10.5, color: '#94a3b8', whiteSpace: 'nowrap' }}>
                      #{rec.comp.avgPlace.toFixed(2)}
                    </span>
                  </div>
                  <button
                    className={isPinned ? 'btn-primary' : 'btn-secondary'}
                    style={{ padding: '3px 8px', fontSize: 10.5, whiteSpace: 'nowrap' }}
                    onClick={() => void (isPinned ? onSetPinnedComp(null) : handleSelectAndCopy(rec.comp))}
                  >
                    {isPinned ? '★ 已鎖定' : '鎖定路線'}
                  </button>
                </div>

                {/* Why this route fits your current board */}
                {(rec.matchedTraitLabels.length > 0 || rec.inShopUnitNames.length > 0 || carryBuild) && (
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 5, fontSize: 10.5 }}>
                    {rec.matchedTraitLabels.slice(0, 2).map((lbl) => (
                      <span
                        key={lbl}
                        style={{
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: 'rgba(167, 139, 250, 0.22)',
                          color: '#ddd6fe',
                        }}
                      >
                        ✓ {lbl}
                      </span>
                    ))}
                    {rec.inShopUnitNames.slice(0, 2).map((u) => (
                      <span
                        key={u}
                        style={{
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: 'rgba(245, 196, 81, 0.22)',
                          color: '#fde68a',
                          fontWeight: 700,
                        }}
                      >
                        商店:{u}
                      </span>
                    ))}
                    {carryBuild && (
                      <span style={{ color: '#94a3b8' }}>
                        主C {carryBuild.championName}：{carryBuild.items.slice(0, 2).join('+')}
                      </span>
                    )}
                  </div>
                )}

                {/* Key units strip (units currently in shop glow gold) */}
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 5 }}>
                  {rec.comp.units.slice(0, 6).map((uid, uIdx) => {
                    const uName = rec.comp.unitNames[uIdx] || uid;
                    const inShop = detectedShopIds.has(uid);
                    return (
                      <span
                        key={uid}
                        style={{
                          fontSize: 10.5,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: inShop ? 'rgba(245, 196, 81, 0.28)' : 'rgba(30, 41, 59, 0.8)',
                          border: inShop ? '1px solid #f5c451' : '1px solid rgba(148,163,184,0.2)',
                          color: inShop ? '#fef08a' : '#cbd5e1',
                          fontWeight: inShop ? 800 : 500,
                        }}
                      >
                        {inShop ? `★${uName}` : uName}
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}


        </div>
      </div>
    );
  }

  return (
    <div className="tab-body">
      <div className="scroll-pane">
        {/* Automation Master Control */}
        <div className="card card-gold">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Radar size={14} color={config.autoScanEnabled ? '#34d399' : '#94a3b8'} />
                <span>本機自動辨識引擎（0 LLM 消耗）</span>
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
                {config.autoScanEnabled
                  ? `運行中 · 每 ${(config.scanIntervalMs / 1000).toFixed(1)} 秒掃描商店／增幅／裝備／回合等級金錢／左側羈絆`
                  : '已暫停（按 Alt+A 或點擊右側立即開啟）'}
              </div>
            </div>
            <button
              className={config.autoScanEnabled ? 'btn-primary' : 'btn-secondary'}
              onClick={() => void onToggleAutoScan(!config.autoScanEnabled)}
              style={{ whiteSpace: 'nowrap', padding: '6px 10px' }}
            >
              {config.autoScanEnabled ? '自動中 ON' : '已暫停 OFF'}
            </button>
          </div>

          <div className="chip-row" style={{ marginTop: 8 }}>
            <button
              className={`chip ${config.showOnScreenHud ? 'cyan' : ''}`}
              onClick={() => void onToggleShowHud(!config.showOnScreenHud)}
            >
              {config.showOnScreenHud ? <Eye size={12} /> : <EyeOff size={12} />}
              {config.showOnScreenHud ? '螢幕浮動標籤：開' : '螢幕浮動標籤：關'}
            </button>
            <button
              className={`chip ${autoSyncTelemetry ? 'selected' : ''}`}
              onClick={() => onToggleAutoSyncTelemetry(!autoSyncTelemetry)}
              title="連續兩幀確認新回合／等級／金錢時自動同步至推薦引擎"
            >
              <Activity size={11} />
              {autoSyncTelemetry ? '自動同步數值：開' : '自動同步數值：關'}
            </button>
            <button className="chip" onClick={() => void handleManualScan()} disabled={scanningNow}>
              <RefreshCw size={11} /> {scanningNow ? '掃描中…' : '立即掃描'}
            </button>
            <button
              className={`chip ${showCalibration ? 'selected' : ''}`}
              onClick={() => setShowCalibration((v) => !v)}
            >
              <SlidersHorizontal size={11} /> 座標校準
            </button>
          </div>

          {detection && (detection.telemetry || (detection.activeTraits && detection.activeTraits.length > 0)) && (
            <div
              style={{
                marginTop: 8,
                padding: '6px 8px',
                borderRadius: 8,
                background: 'rgba(15, 23, 42, 0.72)',
                border: '1px solid rgba(34, 211, 238, 0.28)',
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                fontSize: 11,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ color: '#67e8f9', fontWeight: 700 }}>⚡ 即時盤面讀取</span>
                <span style={{ color: '#e2e8f0' }}>
                  回合 <strong>{detection.telemetry?.round ?? '—'}</strong> · 等級{' '}
                  <strong>{detection.telemetry?.level != null ? `Lv${detection.telemetry.level}` : '—'}</strong> · 金錢{' '}
                  <strong style={{ color: '#f5c451' }}>
                    {detection.telemetry?.gold != null ? `${detection.telemetry.gold}金` : '—'}
                  </strong>
                </span>
              </div>
              {detection.activeTraits && detection.activeTraits.length > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 10, color: '#94a3b8' }}>左側已開羈絆：</span>
                  {detection.activeTraits.map((tr) => (
                    <span
                      key={`${tr.slot}-${tr.traitId}`}
                      className="patch-badge"
                      style={{
                        fontSize: 10,
                        background: 'rgba(167, 139, 250, 0.18)',
                        color: '#ddd6fe',
                        borderColor: 'rgba(167, 139, 250, 0.42)',
                      }}
                    >
                      {tr.count != null ? `${tr.count} ` : ''}
                      {tr.name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {detection && (
            <div style={{ marginTop: 6, fontSize: 10.5, color: '#94a3b8', display: 'flex', justifyContent: 'space-between' }}>
              <span>
                目標：{detection.tftWindowFound ? '✅ 已鎖定 TFT 視窗' : `🖥️ ${detection.sourceName}`}
              </span>
              <span>耗時 {detection.scanDurationMs}ms</span>
            </div>
          )}
        </div>

        {/* Instant Stage/Level Comp Recommendation & Pivot Card */}
        {topPick && (
          <div
            className="card"
            style={{
              borderColor: pivot?.severity === 'urgent' ? '#fb7185' : 'rgba(245,196,81,0.45)',
              background:
                pivot?.severity === 'urgent'
                  ? 'linear-gradient(180deg, rgba(251,113,133,0.14), rgba(21,28,46,0.9))'
                  : undefined,
            }}
          >
            <div className="section-label">
              <span style={{ display: 'flex', alignItems: 'center', gap: 5, color: pivot?.severity === 'urgent' ? '#fda4af' : '#fde68a' }}>
                {pivot?.severity === 'urgent' ? <AlertTriangle size={12} /> : <Compass size={12} />}
                {pivot?.severity === 'urgent'
                  ? '⚠️ 原陣已過啟動點！建議轉陣'
                  : `本階段最推薦（階段 ${stageNum} · Lv${currentLevel}）`}
              </span>
              <button
                onClick={onOpenAdvisorTab}
                style={{ background: 'none', border: 'none', color: '#22d3ee', cursor: 'pointer', fontSize: 11 }}
              >
                看全部轉陣選項 →
              </button>
            </div>

            <div className="chip-row" style={{ marginBottom: 7 }}>
              {[2, 3, 4, 5].map((st) => (
                <button
                  key={st}
                  className={`chip ${stageNum === st ? 'selected' : ''}`}
                  style={{ padding: '2px 7px', fontSize: 10.5 }}
                  onClick={() => onChangeStage(st)}
                >
                  階段{st}
                </button>
              ))}
              {[4, 5, 6, 7, 8, 9].map((lv) => (
                <button
                  key={lv}
                  className={`chip ${currentLevel === lv ? 'cyan' : ''}`}
                  style={{ padding: '2px 6px', fontSize: 10.5 }}
                  onClick={() => onChangeLevel(lv)}
                >
                  Lv{lv}
                </button>
              ))}
            </div>

            {(() => {
              const featured = pivot?.severity === 'urgent' && pivot.alternatives[0] ? pivot.alternatives[0] : topPick;
              const c = featured.comp;
              const mainCarry = c.builds[0];
              return (
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className={`tier-pill tier-${c.tier}`}>{c.tier}</span>
                    <strong style={{ fontSize: 13 }}>{c.name}</strong>
                    <span style={{ fontSize: 10.5, color: '#34d399', fontWeight: 700 }}>{featured.windowBadge}</span>
                  </div>
                  <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3 }}>
                    吃雞 <strong style={{ color: '#22d3ee' }}>{c.winRate}%</strong> · 前四{' '}
                    <strong style={{ color: '#34d399' }}>{c.top4Rate}%</strong> · 均{' '}
                    <strong style={{ color: '#fde68a' }}>#{c.avgPlace}</strong>
                    {mainCarry && ` · 主核：${mainCarry.championName}（${mainCarry.items.slice(0, 2).join('+')}）`}
                  </div>
                  <div style={{ fontSize: 11, color: '#fde68a', marginTop: 4 }}>
                    操作：{featured.actionNow}
                  </div>
                  <button
                    className="btn-primary"
                    style={{ width: '100%', marginTop: 7, padding: '6px 10px' }}
                    onClick={() => void handleSelectAndCopy(c)}
                  >
                    {copiedId === c.id ? (
                      <>
                        <Check size={13} /> 已複製組建代碼並釘選（回遊戲 Ctrl+V 貼上！）
                      </>
                    ) : (
                      <>
                        <Copy size={13} /> 選定「{c.name}」（複製組建代碼＋商店高亮）
                      </>
                    )}
                  </button>
                </div>
              );
            })()}
          </div>
        )}

        {/* Stage Gold PR Card */}
        <GoldPrCard
          evaluation={goldEvaluation}
          stageNum={stageNum}
          economyConfig={s19.rules.economy_benchmarks}
          compact
          onChangeRound={onChangeRound}
          onChangeGold={onChangeGold}
        />

        {/* Compact Next-Pick Data Card */}
        {recommendationResult.routeTree && (
          <NextPickPanel
            s19={s19}
            currentLevel={currentLevel}
            boardUnitIds={boardUnitIds}
            detection={detection}
            nextPicks={recommendationResult.routeTree.nextPicks}
            recommendedItems={recommendationResult.routeTree.recommendedItems}
            compact
            onAddBoardUnit={onAddBoardUnit}
            onRemoveBoardUnit={onRemoveBoardUnit}
            onClearBoardUnits={onClearBoardUnits}
          />
        )}

        {/* Calibration Drawer */}
        {showCalibration && (
          <div className="card" style={{ borderColor: 'rgba(34,211,238,0.4)' }}>
            <div className="section-label">
              <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <Crosshair size={12} color="#22d3ee" /> 螢幕座標微調（16:9 預設已對齊）
              </span>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 11.5, marginBottom: 8, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={config.calibration.showBoxes}
                onChange={(e) => void onUpdateCalibration({ showBoxes: e.target.checked })}
              />
              <span>在遊戲畫面上顯示商店／增幅對齊框（校準完成後關閉）</span>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>商店卡片垂直偏移</span>
                <span style={{ color: '#22d3ee' }}>{(config.calibration.shopYOffset * 100).toFixed(1)}%</span>
              </div>
              <input
                type="range"
                min={-0.06}
                max={0.06}
                step={0.005}
                value={config.calibration.shopYOffset}
                onChange={(e) => void onUpdateCalibration({ shopYOffset: Number(e.target.value) })}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5, marginTop: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>增幅卡片垂直偏移</span>
                <span style={{ color: '#a78bfa' }}>{(config.calibration.augmentYOffset * 100).toFixed(1)}%</span>
              </div>
              <input
                type="range"
                min={-0.06}
                max={0.06}
                step={0.005}
                value={config.calibration.augmentYOffset}
                onChange={(e) => void onUpdateCalibration({ augmentYOffset: Number(e.target.value) })}
              />
            </label>
          </div>
        )}

        {/* Pinned Target Comp Bar */}
        <div className="card">
          <div className="section-label">
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Pin size={12} color="#f5c451" /> 目前鎖定陣容（商店出現自動亮金框）
            </span>
            {config.pinnedCompId ? (
              <button
                onClick={() => void onSetPinnedComp(null)}
                style={{ background: 'none', border: 'none', color: '#fb7185', cursor: 'pointer', fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 3 }}
              >
                <PinOff size={11} /> 取消
              </button>
            ) : (
              <button
                onClick={onOpenStatsTab}
                style={{ background: 'none', border: 'none', color: '#22d3ee', cursor: 'pointer', fontSize: 11 }}
              >
                去數據榜挑選 →
              </button>
            )}
          </div>

          {pinnedLiveComp ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span className={`tier-pill tier-${pinnedLiveComp.tier}`}>{pinnedLiveComp.tier}</span>
                  <strong style={{ fontSize: 12.5 }}>{pinnedLiveComp.name}</strong>
                  <span className="patch-badge">{pinnedLiveComp.activationLevel}等啟動</span>
                </div>
                <button
                  className="icon-btn"
                  onClick={() => void handleSelectAndCopy(pinnedLiveComp)}
                  title="複製組建陣容代碼"
                >
                  <Copy size={11} /> 代碼
                </button>
              </div>
              <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3 }}>
                核心：{pinnedLiveComp.builds.map((b) => `${b.championName}(${b.roleLabel})`).join('、')}
              </div>
              <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 2 }}>
                副角：{pinnedLiveComp.supportUnits.map((u) => u.name).join('、')}
              </div>
            </div>
          ) : pinnedCurated ? (
            <div>
              <strong style={{ fontSize: 12.5, color: '#fde68a' }}>{pinnedCurated.name}</strong>
              <div style={{ fontSize: 11.5, color: '#cbd5e1', marginTop: 2 }}>{pinnedCurated.traits_summary}</div>
            </div>
          ) : (
            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
              尚未鎖定陣容。點上方推薦陣容的「選定」，就會自動複製隊伍代碼並在商店高亮其角色！
            </div>
          )}
        </div>

        {/* Live Detected Shop */}
        <div className="card">
          <div className="section-label">
            <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <Activity size={12} color="#34d399" /> 商店選牌期望值
            </span>
          </div>

          {shopScoreContext}
          <div style={{ marginBottom: 6 }}>{boardEditor}</div>
          {!detection || detection.shop.every((s) => !s.championId) ? (
            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>
              尚未偵測到進行中的 TFT 商店畫面。進入對局（16:9 無邊框視窗）後會依已登記的盤面或辨識羈絆試算。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {detection.shop.map((slot) => {
                if (!slot.championId) {
                  return (
                    <div
                      key={slot.slot}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11,
                        color: '#64748b',
                        padding: '4px 6px',
                        borderRadius: 6,
                        background: 'rgba(15, 23, 42, 0.45)',
                      }}
                    >
                      <span>商店格 #{slot.slot + 1}</span>
                      <span>{slot.empty ? '已買／空位' : '未辨識'}</span>
                    </div>
                  );
                }
                const stat = liveStats.champions[slot.championId];
                const pick = shopEvaluation.values.get(slot.slot);
                return (
                  <div
                    key={slot.slot}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 8,
                      background: slot.inPinnedComp ? 'rgba(245, 196, 81, 0.14)' : 'rgba(15, 23, 42, 0.65)',
                      border: slot.inPinnedComp ? '1px solid rgba(245, 196, 81, 0.55)' : '1px solid rgba(148,163,184,0.16)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                        {slot.tier && <span className={`tier-pill tier-${slot.tier}`}>{slot.tier}</span>}
                        <span className={`cost-${slot.cost || 1}`} style={{ fontWeight: 700, fontSize: 12.5 }}>
                          {slot.cost}費 {slot.name}
                        </span>
                        {slot.inPinnedComp && <span className="patch-badge">★ 目標</span>}
                        {!slot.inPinnedComp && slot.inTransitionPick && (
                          <span className="patch-badge" style={{ background: 'rgba(34,211,238,0.18)', color: '#67e8f9' }}>
                            ⚡ 過渡
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                        <ShopScore score={pick?.score} />
                        {slot.championId && !boardUnitIds.includes(slot.championId) && (
                          <button
                            className="icon-btn"
                            style={{ fontSize: 9.5, padding: '1px 5px' }}
                            onClick={() => slot.championId && onAddBoardUnit(slot.championId)}
                            title="加入我的盤面（即時重算過渡與進牌分數）"
                          >
                            <Plus size={9} /> 盤面
                          </button>
                        )}
                      </div>
                    </div>
                    {pick?.reason && <small style={{ color: '#94a3b8' }}>{pick.reason}</small>}
                    {stat && (
                      <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 3 }}>
                        {stat.traits.length > 0 && <span>羈絆：{stat.traits.join(' / ')}</span>}
                        {stat.recommendItems.length > 0 && (
                          <span> · 推裝：{stat.recommendItems.slice(0, 3).join('、')}</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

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
};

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
import type { LiveCompStat, LiveDetectionFrame } from './types';
import { getOverlayApi, isAndroidRuntime, isElectronRuntime } from './lib/bridge';
import { useDataPackAndUpdates } from './hooks/useDataPackAndUpdates';
import { useMatchState } from './hooks/useMatchState';
import { useCompRecommendations } from './hooks/useCompRecommendations';
import { useCoachChat } from './hooks/useCoachChat';
import { BUG_QUICK_TAGS, useBugReport } from './hooks/useBugReport';
import { LiveHudTab } from './components/LiveHudTab';
import { StatsTab } from './components/StatsTab';
import { CompAdvisorTab } from './components/CompAdvisorTab';
import { ReferenceTab } from './components/ReferenceTab';
import { ChatTab } from './components/ChatTab';
import { SettingsTab } from './components/SettingsTab';

type TabKey = 'live' | 'stats' | 'advisor' | 'reference' | 'chat' | 'settings';

export const App: React.FC = () => {
  const api = useMemo(() => getOverlayApi(), []);
  const isAndroid = isAndroidRuntime();

  const [activeTab, setActiveTab] = useState<TabKey>('live');
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const [clickThrough, setClickThrough] = useState(false);
  const [compact, setCompact] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const lockNoticeTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (lockNoticeTimer.current != null) window.clearTimeout(lockNoticeTimer.current);
    };
  }, []);

  const onInitialDetectionRef = useRef<((frame: LiveDetectionFrame | null) => void) | null>(null);
  const data = useDataPackAndUpdates(api, onInitialDetectionRef);
  const match = useMatchState({
    api,
    s19: data.s19,
    config: data.config,
    s19Ref: data.s19Ref,
    liveStatsRef: data.liveStatsRef,
    configRef: data.configRef,
    isLoading,
  });
  onInitialDetectionRef.current = match.applyDetectionFrame;

  const recs = useCompRecommendations({
    api,
    s19: data.s19,
    liveStats: data.liveStats,
    config: data.config,
    s19Ref: data.s19Ref,
    liveStatsRef: data.liveStatsRef,
    configRef: data.configRef,
    match,
  });

  const openChatTab = useCallback(() => setActiveTab('chat'), []);
  const expandForCapture = useCallback(() => {
    setCompact(false);
    setActiveTab('chat');
  }, []);

  const chat = useCoachChat({
    api,
    configRef: data.configRef,
    isLoading,
    setIsLoading,
    stageContextFull: recs.stageContextFull,
    selectedComponentNames: recs.selectedComponentNames,
    getChatCoachContext: recs.getChatCoachContext,
    buildDetectedSummary: recs.buildDetectedSummary,
    buildPinnedCompSummary: recs.buildPinnedCompSummary,
    onOpenChat: openChatTab,
    onExpandForCapture: expandForCapture,
  });

  const bug = useBugReport({
    api,
    isAndroid,
    buildUiSnapshot: () => recs.buildBugReportSnapshot(activeTabRef.current),
  });

  useEffect(() => {
    const unsubPass = api.onClickThroughChanged((enabled) => setClickThrough(enabled));
    const unsubCompact = api.onCompactModeChanged?.((value) => setCompact(value));
    return () => {
      unsubPass();
      unsubCompact?.();
    };
  }, [api]);

  const { setConfig, s19Ref, liveStatsRef } = data;
  const { isRouteBlocked } = recs;

  const handleSelectComp = useCallback(
    async (comp: LiveCompStat) => {
      if (isRouteBlocked(comp)) return;
      try {
        const updated = await api.setPinnedComp(comp.id);
        setConfig(updated);
        setActiveTab('live');
        const copied = Boolean(comp.teamCode) && (await api.copyText(comp.teamCode).catch(() => false));
        setLockNotice(
          copied
            ? `已鎖定《${comp.name}》並複製隊伍代碼，可貼入遊戲隊伍規劃器`
            : `已鎖定《${comp.name}》，請使用「複製代碼」重試`
        );
      } catch {
        setLockNotice(`無法鎖定《${comp.name}》，請重試`);
      }
      if (lockNoticeTimer.current != null) window.clearTimeout(lockNoticeTimer.current);
      lockNoticeTimer.current = window.setTimeout(() => setLockNotice(null), 3600);
    },
    [api, isRouteBlocked, setConfig]
  );

  const handleSetPinnedComp = async (compId: string | null) => {
    if (compId) {
      const live = liveStatsRef.current?.liveComps.find((comp) => comp.id === compId);
      if (live) return handleSelectComp(live);
      const bundle = s19Ref.current;
      const guide = bundle?.comps.comps.find((comp) => comp.id === compId);
      if (!bundle || !guide || isRouteBlocked(guide)) return;
    }
    setConfig(await api.setPinnedComp(compId));
  };

  const { s19, liveStats, config, loadError } = data;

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
            disabled={bug.savingBug}
            onClick={() => void bug.handleCreateBugReport()}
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
            disabled={bug.savingBug}
            onClick={() => void bug.handleCreateBugReport()}
            title={
              isAndroid
                ? '一鍵記錄 Bug 快照（截圖＋去敏 Log）'
                : '一鍵記錄 Bug 快照（即時雙截圖＋去敏診斷 Log，快捷鍵 Alt+B）'
            }
            style={{
              borderColor: bug.savingBug ? 'rgba(251, 146, 60, 0.8)' : 'rgba(251, 146, 60, 0.45)',
              color: '#fdba74',
            }}
          >
            <Bug size={12} color="#fb923c" />
            <span>{bug.savingBug ? '存檔中' : 'Bug'}</span>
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

      {(bug.bugToast || bug.bugError) && (
        <div
          style={{
            background: bug.bugError ? 'rgba(244, 63, 94, 0.16)' : 'rgba(251, 146, 60, 0.16)',
            borderBottom: `1px solid ${bug.bugError ? 'rgba(244, 63, 94, 0.45)' : 'rgba(251, 146, 60, 0.45)'}`,
            padding: isAndroid ? '5px 10px' : '7px 10px',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            fontSize: 11,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
            <span style={{ color: bug.bugError ? '#fda4af' : '#fed7aa', fontWeight: 700, lineHeight: 1.35 }}>
              {bug.bugError
                ? `⚠️ ${bug.bugError}`
                : isAndroid
                  ? '📸 已靜默存檔 Bug 快照（賽後再去主畫面分享即可）'
                  : `📸 已保存 Bug 快照（${bug.bugToast?.result.screenshotPaths.length ?? 0} 張截圖＋診斷 Log）`}
            </span>
            <button className="icon-btn" style={{ padding: '2px 5px' }} onClick={bug.dismissBugToast} title="關閉提示">
              <X size={11} />
            </button>
          </div>

          {bug.bugToast && !isAndroid && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 10, color: '#cbd5e1' }}>快速標記：</span>
                {BUG_QUICK_TAGS.map((tag) => {
                  const selected = bug.bugToast?.taggedCategory === tag;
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
                      onClick={() => void bug.handleTagBugReport(tag)}
                    >
                      {selected ? `✓ ${tag}` : tag}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 10, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {bug.bugToast.result.id}
                </span>
                <button
                  className="icon-btn"
                  style={{ fontSize: 10.5, borderColor: 'rgba(251, 146, 60, 0.5)', color: '#fde68a' }}
                  onClick={() => void api.openBugReportsFolder(bug.bugToast!.result.reportDir)}
                >
                  <FolderOpen size={11} /> 開啟資料夾
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {data.appUpdateCheck?.status === 'update_available' && activeTab !== 'settings' && (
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
          ⬆️ 發現 GitHub 新版（{data.appUpdateCheck.remote?.gitSha}）· 點此更新 →
        </button>
      )}

      <nav className={`nav-tabs ${isAndroid ? 'four-cols' : 'five-cols'} ${config.pinnedCompId ? 'locked' : ''}`}>
        <button className={`nav-tab ${activeTab === 'live' ? 'active' : ''}`} onClick={() => setActiveTab('live')}>
          <Radar size={12} /> {isAndroid ? '實戰' : '自動'}
        </button>
        {!config.pinnedCompId && (
          <button className={`nav-tab ${activeTab === 'advisor' ? 'active' : ''}`} onClick={() => setActiveTab('advisor')}>
            <Compass size={12} /> {isAndroid ? '全部路線' : '定陣'}
          </button>
        )}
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

      {lockNotice && (
        <div className="card card-gold" role="status">
          {lockNotice}
        </div>
      )}

      {(activeTab === 'live' || (activeTab === 'advisor' && config.pinnedCompId)) && (
        <LiveHudTab
          s19={s19}
          liveStats={liveStats}
          config={config}
          detection={match.detection}
          shopEvaluation={recs.shopEvaluation}
          readings={match.readings}
          goldEvaluation={match.hasEconomy ? recs.goldEvaluation : null}
          boardUnitIds={match.boardUnitIds}
          benchUnitIds={match.benchUnitIds}
          boardCopyIds={match.boardCopyIds}
          boardSource={match.boardSource}
          benchSource={match.benchSource}
          boardStars={match.manualBoard ? undefined : match.rosterUnits.board}
          benchStars={match.manualBench ? undefined : match.rosterUnits.bench}
          displayTraits={match.displayTraits}
          traitSource={match.traitSource}
          inferredBoardNote={match.boardSource === 'inferred' ? match.roster.inferredBoard?.explanation : undefined}
          unknownBenchCount={match.unknownBenchCount}
          onRestoreRoster={match.handleRestoreRoster}
          selectedComponentIds={match.selectedComponentIds}
          lockedPlan={recs.lockedPlan}
          pinnedComp={recs.pinnedComp}
          pinnedBlock={recs.pinnedBlock}
          augmentChoices={match.augmentChoices}
          onChangeAugmentChoice={match.changeAugmentChoice}
          specialState={match.specialState}
          fusedSpecialState={match.fusedSpecialState}
          onAddOrUpdateSpecialItem={match.addOrUpdateSpecialItem}
          onRemoveSpecialItem={match.removeSpecialItem}
          onSetSpecialItemHolder={match.setSpecialItemHolder}
          onSetOpeningEncounter={match.setOpeningEncounter}
          onSetOpeningNote={match.setOpeningNote}
          onClearMatchSpecials={match.clearMatchSpecials}
          unlockState={match.matchUnlocks}
          unlockTasks={match.unlockTasks}
          rosterEditorShop={match.decisionShop}
          onChangeUnlock={match.changeUnlock}
          onChangeUnlockProgress={match.changeUnlockProgress}
          autoSyncTelemetry={match.autoSyncTelemetry}
          recommendationResult={recs.recommendationResult}
          onToggleAutoSyncTelemetry={match.setAutoSyncTelemetry}
          onChangeLevel={match.handleManualLevelChange}
          onChangeRound={match.handleManualRoundChange}
          onChangeGold={match.handleManualGoldChange}
          onChangeHp={match.handleManualHpChange}
          onAddBoardUnit={match.handleAddBoardUnit}
          onRemoveBoardUnit={match.handleRemoveBoardUnit}
          onAddBenchUnit={match.handleAddBenchUnit}
          onRemoveBenchUnit={match.handleRemoveBenchUnit}
          onChangeComponentCount={match.handleChangeComponentCount}
          onToggleAutoScan={data.setAutoScan}
          onToggleShowHud={data.setShowHud}
          onScanOnce={match.handleScanOnce}
          onSelectComp={handleSelectComp}
          onSetPinnedComp={handleSetPinnedComp}
          onUpdateCalibration={data.updateCalibration}
          onOpenAdvisorTab={() => setActiveTab('advisor')}
          onAskAiWithContext={() => setActiveTab('chat')}
        />
      )}

      {activeTab === 'advisor' && !config.pinnedCompId && (
        <CompAdvisorTab
          s19={s19}
          championStats={liveStats.champions}
          stageNum={match.stageNum}
          currentLevel={match.currentLevel}
          goldEvaluation={match.hasEconomy ? recs.goldEvaluation : null}
          selectedComponentIds={match.selectedComponentIds}
          boardUnitIds={match.boardUnitIds}
          poolUnitIds={match.poolUnitIds}
          detection={match.decisionDetection && { ...match.decisionDetection, shop: match.decisionShop }}
          recommendationResult={recs.recommendationResult}
          ragResult={recs.liveRagResult}
          onChangeStage={match.handleStageChange}
          onChangeLevel={match.handleManualLevelChange}
          onChangeRound={match.handleManualRoundChange}
          onChangeGold={match.handleManualGoldChange}
          onToggleComponent={match.handleToggleComponent}
          onClearComponents={match.handleClearComponents}
          onAddBoardUnit={match.handleAddBoardUnit}
          onRemoveBoardUnit={match.handleRemoveBoardUnit}
          onClearBoardUnits={match.handleClearBoardUnits}
          onResetPool={match.handleResetPool}
          onSelectComp={handleSelectComp}
          onAskAiDirection={chat.handleAskAiDirection}
        />
      )}

      {activeTab === 'stats' && (
        <StatsTab
          s19={s19}
          liveStats={liveStats}
          pinnedCompId={config.pinnedCompId}
          pinnedComp={recs.pinnedComp}
          topViableRoutes={recs.recommendationResult.viableRecommendations}
          stageNum={match.stageNum}
          currentLevel={match.currentLevel}
          goldPr={match.hasEconomy ? recs.goldEvaluation.pr : null}
          augmentChoices={match.augmentChoices}
          unlockTasks={match.unlockTasks}
          onRefreshStats={data.refreshLiveStats}
          onSetPinnedComp={handleSetPinnedComp}
        />
      )}

      {activeTab === 'reference' && <ReferenceTab s19={s19} />}

      {activeTab === 'chat' && (
        <ChatTab
          messages={chat.messages}
          pendingImage={chat.pendingImage}
          isLoading={chat.isLoading}
          config={config}
          selectedStage={recs.stageContextFull}
          selectedComponentNames={recs.selectedComponentNames}
          ragResult={chat.lastQueryRag || recs.liveRagResult}
          onSetPendingImage={chat.setPendingImage}
          onCaptureScreen={chat.handleManualCapture}
          onSendMessage={(text, mode) => chat.sendToCoach(text, mode)}
          onClearChat={chat.clearChat}
          onOpenSettings={() => setActiveTab('settings')}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsTab
          config={config}
          dataPackStatus={data.dataPackStatus}
          appBuildInfo={data.appBuildInfo}
          appUpdateCheck={data.appUpdateCheck}
          appUpdateProgress={data.appUpdateProgress}
          riotPolicyNote={s19.rules.riot_policy_note}
          onSaveConfig={data.saveConfig}
          onCheckDataPackUpdate={data.checkDataPackUpdate}
          onCheckAppUpdate={data.checkAppUpdate}
          onDownloadAndApplyAppUpdate={data.downloadAndApplyAppUpdate}
          onOpenReleasePage={data.openReleasePage}
        />
      )}

      <footer className="status-bar">
        <span>
          {isElectronRuntime() ? (config.autoScanEnabled ? '🟢 自動掃描' : '⚪ 暫停') : '預覽'} · {recs.stageContextFull}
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

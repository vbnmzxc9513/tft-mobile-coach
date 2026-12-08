import type {
  AppBuildInfo,
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
  AskCoachPayload,
  DataPackStatus,
  DataPackUpdatedEvent,
  HudCalibration,
  LiveDetectionFrame,
  LiveStatsBundle,
  OverlayConfig,
  OverlayHotkeyCaptureEvent,
  S19DataBundle,
  TftOverlayApi,
} from '../types';
import { bundle as bundledData, liveStats as bundledLiveStats } from 'virtual:tft-data-pack';
import { withCompRuleText } from './ruleText';

const STORAGE_KEY = 'tft-s19-overlay-web-config';

const DEFAULT_WEB_CONFIG: OverlayConfig = {
  provider: 'gemini',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  openaiApiKey: '',
  openaiBaseUrl: 'https://api.openai.com/v1',
  openaiModel: 'gpt-4o-mini',
  opacity: 0.88,
  autoSendOnHotkey: true,
  alwaysOnTop: true,
  autoScanEnabled: true,
  autoVlmRosterSync: false,
  playerName: '',
  scanIntervalMs: 1600,
  showOnScreenHud: true,
  lowSpecMode: true,
  pinnedCompId: null,
  calibration: {
    shopYOffset: 0,
    augmentYOffset: 0,
    showBoxes: false,
  },
  autoUpdateDataPack: true,
  dataPackBaseUrl: 'https://raw.githubusercontent.com/vbnmzxc9513/tft-mobile-coach/main/S19',
  autoCheckAppUpdate: true,
};

function loadWebConfig(): OverlayConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WEB_CONFIG, calibration: { ...DEFAULT_WEB_CONFIG.calibration } };
    const parsed = JSON.parse(raw) as Partial<OverlayConfig>;
    return {
      ...DEFAULT_WEB_CONFIG,
      ...parsed,
      calibration: { ...DEFAULT_WEB_CONFIG.calibration, ...(parsed.calibration || {}) },
    };
  } catch {
    return { ...DEFAULT_WEB_CONFIG, calibration: { ...DEFAULT_WEB_CONFIG.calibration } };
  }
}

function createWebFallbackApi(): TftOverlayApi {
  const bundle = bundledData;
  const liveStats = {
    ...bundledLiveStats,
    liveComps: bundledLiveStats.liveComps.map((comp) => withCompRuleText(comp, bundle.rules)),
  };

  const saveWeb = (partial: Partial<OverlayConfig>): OverlayConfig => {
    const prev = loadWebConfig();
    const merged: OverlayConfig = {
      ...prev,
      ...partial,
      calibration: { ...prev.calibration, ...(partial.calibration || {}) },
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    return merged;
  };

  const isDemo = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('demo') === '1';

  const demoFrame: LiveDetectionFrame | null = isDemo
    ? {
        timestamp: Date.now(),
        sourceName: '模擬 1920x1080 TFT 視窗 (Demo)',
        tftWindowFound: true,
        scanDurationMs: 6,
        shop: [
          {
            slot: 0,
            box: { x: 0.252, y: 0.861, w: 0.095, h: 0.088 },
            empty: false,
            championId: 'DA_19_Ahri',
            name: liveStats.champions['DA_19_Ahri']?.name || '阿璃',
            cost: 4,
            confidence: 0.96,
            tier: liveStats.champions['DA_19_Ahri']?.tier || 'S',
            avgPlace: liveStats.champions['DA_19_Ahri']?.avgPlace ?? 4.15,
            winRate: liveStats.champions['DA_19_Ahri']?.winRate ?? 15.0,
            top4Rate: liveStats.champions['DA_19_Ahri']?.top4Rate ?? 55.7,
            inPinnedComp: true,
            unlockable: false,
          },
          {
            slot: 1,
            box: { x: 0.357, y: 0.861, w: 0.095, h: 0.088 },
            empty: false,
            championId: 'DA_Jhin19',
            name: liveStats.champions['DA_Jhin19']?.name || '燼',
            cost: 4,
            confidence: 0.94,
            tier: liveStats.champions['DA_Jhin19']?.tier || 'A',
            avgPlace: liveStats.champions['DA_Jhin19']?.avgPlace ?? 4.2,
            winRate: liveStats.champions['DA_Jhin19']?.winRate ?? 14.5,
            top4Rate: liveStats.champions['DA_Jhin19']?.top4Rate ?? 53.8,
            inPinnedComp: false,
            unlockable: false,
          },
          {
            slot: 2,
            box: { x: 0.462, y: 0.861, w: 0.095, h: 0.088 },
            empty: true,
            championId: null,
            name: null,
            cost: null,
            confidence: 0,
            tier: null,
            avgPlace: null,
            winRate: null,
            top4Rate: null,
            inPinnedComp: false,
            unlockable: false,
          },
          {
            slot: 3,
            box: { x: 0.567, y: 0.861, w: 0.095, h: 0.088 },
            empty: false,
            championId: 'DA_Mel19',
            name: liveStats.champions['DA_Mel19']?.name || '梅爾',
            cost: 4,
            confidence: 0.93,
            tier: liveStats.champions['DA_Mel19']?.tier || 'S',
            avgPlace: liveStats.champions['DA_Mel19']?.avgPlace ?? 4.01,
            winRate: liveStats.champions['DA_Mel19']?.winRate ?? 16.2,
            top4Rate: liveStats.champions['DA_Mel19']?.top4Rate ?? 58.1,
            inPinnedComp: true,
            unlockable: false,
          },
          {
            slot: 4,
            box: { x: 0.672, y: 0.861, w: 0.095, h: 0.088 },
            empty: false,
            championId: 'DA_Smeech19',
            name: liveStats.champions['DA_Smeech19']?.name || '斯米奇',
            cost: 7,
            confidence: 0.95,
            tier: liveStats.champions['DA_Smeech19']?.tier || 'S',
            avgPlace: liveStats.champions['DA_Smeech19']?.avgPlace ?? 2.69,
            winRate: liveStats.champions['DA_Smeech19']?.winRate ?? 33.8,
            top4Rate: liveStats.champions['DA_Smeech19']?.top4Rate ?? 83.5,
            inPinnedComp: true,
            unlockable: true,
          },
        ],
        augmentModalActive: true,
        augments: [
          {
            slot: 0,
            box: { x: 0.241, y: 0.278, w: 0.056, h: 0.098 },
            augmentId: 'DA_ThreeFourTime',
            name: '3/4拍',
            rarityLabel: '銀級',
            editorialTier: null,
            desc: '獲得3金錢、3玩家生命和3次重抽，並在4回合後隨機獲得1名3費英雄。',
            confidence: 0.91,
          },
          {
            slot: 1,
            box: { x: 0.472, y: 0.278, w: 0.056, h: 0.098 },
            augmentId: 'DA_HoldTheLine',
            name: '堅守前線',
            rarityLabel: '金級',
            editorialTier: null,
            desc: '前兩排英雄獲得額外雙防與續戰力，讓後排主C有更長輸出時間。',
            confidence: 0.95,
          },
          {
            slot: 2,
            box: { x: 0.703, y: 0.278, w: 0.056, h: 0.098 },
            augmentId: 'DA_PrismaticTicket',
            name: '稜鏡票券',
            rarityLabel: '稜鏡',
            editorialTier: null,
            desc: '每次刷新商店都有高機率獲得免費刷新，低費重抽神級增幅。',
            confidence: 0.94,
          },
        ],
        items: [
          {
            slot: 0,
            itemId: 'DA_SpearOfShojin',
            name: liveStats.items['DA_SpearOfShojin']?.name || '精進之矛',
            confidence: 0.94,
            tier: liveStats.items['DA_SpearOfShojin']?.tier || 'A',
            avgPlace: liveStats.items['DA_SpearOfShojin']?.avgPlace ?? 4.35,
            winRate: liveStats.items['DA_SpearOfShojin']?.winRate ?? 13.1,
            top4Rate: liveStats.items['DA_SpearOfShojin']?.top4Rate ?? 52.0,
          },
          {
            slot: 1,
            itemId: 'DA_GargoyleStoneplate',
            name: liveStats.items['DA_GargoyleStoneplate']?.name || '石像鬼磐核',
            confidence: 0.92,
            tier: liveStats.items['DA_GargoyleStoneplate']?.tier || 'A',
            avgPlace: liveStats.items['DA_GargoyleStoneplate']?.avgPlace ?? 4.41,
            winRate: liveStats.items['DA_GargoyleStoneplate']?.winRate ?? 12.6,
            top4Rate: liveStats.items['DA_GargoyleStoneplate']?.top4Rate ?? 51.4,
          },
        ],
        telemetry: {
          round: '3-2',
          stageNum: 3,
          level: 6,
          gold: 34,
          roundConfidence: 0.94,
          levelConfidence: 0.91,
          goldConfidence: 0.93,
        },
        activeTraits: [
          {
            slot: 0,
            box: { x: 0.011, y: 0.185, w: 0.021, h: 0.037 },
            traitId: bundledData.catalog.traits[3]?.id || 'DA_Trait_1',
            name: bundledData.catalog.traits[3]?.name || '秘術',
            count: 3,
            confidence: 0.89,
          },
          {
            slot: 1,
            box: { x: 0.011, y: 0.241, w: 0.021, h: 0.037 },
            traitId: bundledData.catalog.traits[5]?.id || 'DA_Trait_2',
            name: bundledData.catalog.traits[5]?.name || '護衛',
            count: 2,
            confidence: 0.86,
          },
        ],
      }
    : null;

  const webPackStatus: DataPackStatus = {
    source: 'bundled',
    set: bundledData.current.set,
    setCode: bundledData.current.set_code || `TFTSet${bundledData.current.set}`,
    titleZhTw: bundledData.current.title_zh_tw,
    patch: bundledData.current.patch,
    livePatch: bundledData.current.live_patch || bundledData.current.patch,
    dataDragonBuild: bundledData.current.data_dragon_build || bundledData.catalog.data_dragon_build,
    packVersion: bundledData.current.pack_version || `${bundledData.current.patch}-${bundledData.current.checked_on}`,
    updatedAt: bundledData.current.updated_at || bundledData.current.checked_on,
    activeDir: 'S19 (內建快照)',
  };

  const webBuildInfo: AppBuildInfo = {
    appVersion: '0.1.0',
    gitSha: 'web-preview',
    builtAt: bundledData.current.updated_at || '',
    repo: 'vbnmzxc9513/tft-mobile-coach',
    releaseTag: 'latest-portable',
    exeName: 'TFT-S19-Coach-Portable.exe',
    isPortableExe: false,
    portableExePath: null,
  };

  return {
    getS19Data: async () => bundle,
    getLiveStats: async () => liveStats,
    refreshLiveStats: async () => liveStats,
    getDataPackStatus: async () => webPackStatus,
    checkDataPackUpdate: async () => ({
      status: 'up_to_date',
      message: `網頁預覽模式使用目前資料包（${webPackStatus.packVersion}）；於 Windows Electron 啟動時將自動從遠端檢查並熱更新最新資料包。`,
      pack: webPackStatus,
      remotePackVersion: webPackStatus.packVersion,
    }),
    getAppBuildInfo: async () => webBuildInfo,
    checkAppUpdate: async () => ({
      status: 'up_to_date',
      message: '網頁預覽模式；於 Windows .exe 執行時會自動檢查 GitHub Releases 最新版本並支援一鍵下載更新。',
      local: webBuildInfo,
      remote: {
        appVersion: '0.1.0',
        gitSha: 'latest',
        builtAt: bundledData.current.updated_at || '',
        exeName: 'TFT-S19-Coach-Portable.exe',
        sizeBytes: 75855382,
        releaseUrl: 'https://github.com/vbnmzxc9513/tft-mobile-coach/releases/tag/latest-portable',
        downloadUrl:
          'https://github.com/vbnmzxc9513/tft-mobile-coach/releases/download/latest-portable/TFT-S19-Coach-Portable.exe',
      },
    }),
    downloadAndApplyAppUpdate: async () => ({
      status: 'downloaded',
      message: '請直接開啟 GitHub Release 頁面下載 Windows 免安裝 .exe。',
    }),
    openReleasePage: async () => {
      window.open('https://github.com/vbnmzxc9513/tft-mobile-coach/releases/tag/latest-portable', '_blank');
      return true;
    },
    createBugReport: async (uiState) => {
      const id = `bug-web-${Date.now()}`;
      return {
        id,
        timestamp: new Date().toISOString(),
        reportDir: `userData/bug-reports/${id}`,
        screenshotPaths: ['screen-with-hud.jpg', 'game-clean.jpg'],
        reportJsonPath: `userData/bug-reports/${id}/report.json`,
        summaryPath: `userData/bug-reports/${id}/summary.txt`,
        message: `已模擬記錄 Bug 快照（${uiState.currentRound} Lv${uiState.currentLevel}，2 張截圖＋診斷 Log）；於 Windows .exe 執行時會實際儲存至本機 bug-reports 資料夾。`,
      };
    },
    tagBugReport: async () => true,
    openBugReportsFolder: async () => '網頁預覽模式（Windows .exe 會直接開啟 bug-reports 資料夾）',
    getConfig: async () => loadWebConfig(),
    saveConfig: async (partial) => saveWeb(partial),
    getLastDetection: async () => demoFrame,
    runScanOnce: async () => demoFrame,
    setAutoScan: async (enabled) => saveWeb({ autoScanEnabled: enabled }),
    setShowHud: async (visible) => saveWeb({ showOnScreenHud: visible }),
    setPinnedComp: async (compId) => saveWeb({ pinnedCompId: compId }),
    setTransitionUnits: async () => true,
    updateCalibration: async (cal: Partial<HudCalibration>) => {
      const prev = loadWebConfig();
      return saveWeb({ calibration: { ...prev.calibration, ...cal } });
    },
    testConnection: async () => '目前為瀏覽器預覽模式；請在 Windows 使用 Electron 啟動以啟用即時自動偵測與 AI 連線。',
    askCoach: async (payload: AskCoachPayload) => {
      const last = payload.messages[payload.messages.length - 1];
      return `**（瀏覽器預覽模式）**\n已收到提問：「${last?.text || '截圖分析'}」\n請以 Electron 啟動桌面掛件使用完整功能。`;
    },
    transcribeAudio: async () => {
      throw new Error('語音轉錄備援需在 Electron 環境下執行。');
    },
    captureScreen: async () => {
      throw new Error('螢幕擷取需在 Electron 桌面掛件環境執行。');
    },
    setClickThrough: async (enabled) => enabled,
    setOpacity: async (opacity) => opacity,
    setCompactMode: async (compact) => compact,
    hideWindow: async () => {},
    quitApp: async () => {},
    copyText: async (text) => {
      await navigator.clipboard.writeText(text);
      return true;
    },
    onClickThroughChanged: (_cb: (enabled: boolean) => void) => () => {},
    onHotkeyCapture: (_cb: (payload: OverlayHotkeyCaptureEvent) => void) => () => {},
    onHotkeyBugReport: (_cb: () => void) => () => {},
    onLiveDetection: (_cb: (frame: LiveDetectionFrame | null) => void) => () => {},
    onLiveStatsUpdated: (_cb: (stats: LiveStatsBundle) => void) => () => {},
    onConfigChanged: (_cb: (cfg: OverlayConfig) => void) => () => {},
    onDataPackUpdated: (_cb: (payload: DataPackUpdatedEvent) => void) => () => {},
    onAppUpdateChecked: (_cb: (result: AppUpdateCheckResult) => void) => () => {},
    onAppUpdateProgress: (_cb: (progress: AppUpdateDownloadProgress) => void) => () => {},
  };
}

type EventListener = (payload: unknown) => void;

function createAndroidNativeApi(): TftOverlayApi {
  const pending = new Map<string, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();
  const listeners = new Map<string, Set<EventListener>>();
  let seq = 0;

  // Only allow overlay window focus when typing in text inputs/textareas so TFT Mobile stays smooth & focused
  const isTextEditable = (el: EventTarget | null): boolean => {
    if (!(el instanceof HTMLElement)) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') {
      const t = ((el as HTMLInputElement).type || 'text').toLowerCase();
      return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset'].includes(t);
    }
    return el.isContentEditable;
  };
  if (typeof document !== 'undefined' && typeof window.tftAndroid?.setFocusable === 'function') {
    document.addEventListener(
      'pointerdown',
      (e) => {
        window.tftAndroid?.setFocusable?.(isTextEditable(e.target));
      },
      true
    );
    document.addEventListener('focusin', (e) => {
      if (isTextEditable(e.target)) {
        window.tftAndroid?.setFocusable?.(true);
      }
    });
    document.addEventListener('focusout', (e) => {
      const next = (e as FocusEvent).relatedTarget;
      if (!isTextEditable(next)) {
        window.tftAndroid?.setFocusable?.(false);
      }
    });
  }

  window.__tftAndroidResolve = (reqId: string, ok: boolean, payloadJson: string) => {
    const entry = pending.get(reqId);
    if (!entry) return;
    pending.delete(reqId);
    try {
      const parsed = payloadJson ? JSON.parse(payloadJson) : null;
      if (ok) {
        entry.resolve(parsed);
      } else {
        entry.reject(new Error(typeof parsed === 'string' ? parsed : parsed?.message || 'Android 呼叫失敗'));
      }
    } catch {
      if (ok) entry.resolve(payloadJson);
      else entry.reject(new Error(payloadJson || 'Android 回傳解析失敗'));
    }
  };

  window.__tftAndroidEvent = (channel: string, payloadJson: string) => {
    const set = listeners.get(channel);
    if (!set || set.size === 0) return;
    let parsed: unknown = null;
    try {
      parsed = payloadJson ? JSON.parse(payloadJson) : null;
    } catch {
      parsed = payloadJson;
    }
    for (const cb of set) {
      try {
        cb(parsed);
      } catch {
        // Ignore subscriber error
      }
    }
  };

  const rpc = <T>(method: string, args: unknown = {}): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const reqId = `a_${++seq}_${Date.now()}`;
      pending.set(reqId, {
        resolve: (v) => resolve(v as T),
        reject,
      });
      try {
        window.tftAndroid!.invoke(reqId, method, JSON.stringify(args));
      } catch (err) {
        pending.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

  const subscribe = <T>(channel: string, cb: (payload: T) => void): (() => void) => {
    let set = listeners.get(channel);
    if (!set) {
      set = new Set<EventListener>();
      listeners.set(channel, set);
    }
    const wrapped: EventListener = (payload) => cb(payload as T);
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  };

  return {
    getS19Data: () => rpc('s19:getData'),
    getLiveStats: () => rpc('stats:get'),
    refreshLiveStats: () => rpc('stats:refresh'),
    getDataPackStatus: () => rpc('datapack:getStatus'),
    checkDataPackUpdate: (force = false) => rpc('datapack:checkUpdate', { force }),
    getAppBuildInfo: () => rpc('appUpdate:getBuildInfo'),
    checkAppUpdate: () => rpc('appUpdate:check'),
    downloadAndApplyAppUpdate: () => rpc('appUpdate:downloadAndApply'),
    openReleasePage: () => rpc('appUpdate:openReleasePage'),
    createBugReport: (uiState) => rpc('bugReport:create', { uiState }),
    tagBugReport: (reportDir, category, note) => rpc('bugReport:tag', { reportDir, category, note }),
    openBugReportsFolder: (specificDir) => rpc('bugReport:openFolder', { specificDir }),
    getConfig: () => rpc('config:get'),
    saveConfig: (partial) => rpc('config:save', { partial }),
    getLastDetection: () => rpc('vision:getLast'),
    runScanOnce: () => rpc('vision:scanOnce'),
    setAutoScan: (enabled) => rpc('vision:setAutoScan', { enabled }),
    setShowHud: (visible) => rpc('hud:setVisible', { visible }),
    setPinnedComp: (compId) => rpc('hud:setPinnedComp', { compId }),
    setTransitionUnits: (unitIds, allowHighlights, pinnedCompId) => rpc('hud:setTransitionUnits', { unitIds, allowHighlights, pinnedCompId }),
    updateCalibration: (cal: Partial<HudCalibration>) => rpc('hud:updateCalibration', { cal }),
    testConnection: () => rpc('ai:test'),
    askCoach: (payload: AskCoachPayload) => rpc('ai:ask', { payload }),
    transcribeAudio: async () => {
      throw new Error('Android 版請直接使用輸入法語音輸入或文字提問。');
    },
    captureScreen: () => rpc('screen:capture'),
    setClickThrough: (enabled) => rpc('window:setClickThrough', { enabled }),
    setOpacity: (opacity) => rpc('window:setOpacity', { opacity }),
    setCompactMode: (compact) => rpc('window:setCompactMode', { compact }),
    hideWindow: () => rpc('window:hide'),
    quitApp: () => rpc('app:quit'),
    copyText: (text) => rpc('clipboard:writeText', { text }),
    onClickThroughChanged: (cb) => subscribe<boolean>('overlay:clickThroughChanged', cb),
    onHotkeyCapture: (cb) => subscribe<OverlayHotkeyCaptureEvent>('overlay:hotkeyCapture', cb),
    onHotkeyBugReport: (cb) => subscribe<void>('overlay:hotkeyBugReport', () => cb()),
    onLiveDetection: (cb) => subscribe<LiveDetectionFrame | null>('vision:detection', cb),
    onLiveStatsUpdated: (cb) => subscribe<LiveStatsBundle>('stats:updated', cb),
    onConfigChanged: (cb) => subscribe<OverlayConfig>('config:changed', cb),
    onDataPackUpdated: (cb) => subscribe<DataPackUpdatedEvent>('datapack:updated', cb),
    onAppUpdateChecked: (cb) => subscribe<AppUpdateCheckResult>('appUpdate:checked', cb),
    onAppUpdateProgress: (cb) => subscribe<AppUpdateDownloadProgress>('appUpdate:progress', cb),
  };
}

let cachedFallback: TftOverlayApi | null = null;
let cachedAndroid: TftOverlayApi | null = null;

export function isAndroidRuntime(): boolean {
  return Boolean(window.tftAndroid);
}

export function isElectronRuntime(): boolean {
  return Boolean(window.tftOverlay || window.tftAndroid);
}

export function getOverlayApi(): TftOverlayApi {
  if (window.tftOverlay) return window.tftOverlay;
  if (window.tftAndroid) {
    if (!cachedAndroid) cachedAndroid = createAndroidNativeApi();
    return cachedAndroid;
  }
  if (!cachedFallback) cachedFallback = createWebFallbackApi();
  return cachedFallback;
}

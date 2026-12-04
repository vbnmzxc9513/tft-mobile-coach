import type {
  AskCoachPayload,
  HudCalibration,
  LiveDetectionFrame,
  LiveStatsBundle,
  OverlayConfig,
  OverlayHotkeyCaptureEvent,
  S19DataBundle,
  TftOverlayApi,
} from '../types';
import s19Current from '../../../S19/current.json';
import s19Catalog from '../../../S19/19.1-catalog.json';
import s19Rules from '../../../S19/19.1-rules.json';
import s19Comps from '../../../S19/19.1-comps.json';
import s19LiveStats from '../../../S19/19.1-live-stats.json';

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
  scanIntervalMs: 1200,
  showOnScreenHud: true,
  pinnedCompId: null,
  calibration: {
    shopYOffset: 0,
    augmentYOffset: 0,
    showBoxes: false,
  },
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
  const bundle: S19DataBundle = {
    current: s19Current,
    catalog: s19Catalog as S19DataBundle['catalog'],
    rules: s19Rules as S19DataBundle['rules'],
    comps: s19Comps as S19DataBundle['comps'],
  };
  const liveStats = s19LiveStats as LiveStatsBundle;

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

  return {
    getS19Data: async () => bundle,
    getLiveStats: async () => liveStats,
    refreshLiveStats: async () => liveStats,
    getConfig: async () => loadWebConfig(),
    saveConfig: async (partial) => saveWeb(partial),
    getLastDetection: async () => null,
    runScanOnce: async () => null,
    setAutoScan: async (enabled) => saveWeb({ autoScanEnabled: enabled }),
    setShowHud: async (visible) => saveWeb({ showOnScreenHud: visible }),
    setPinnedComp: async (compId) => saveWeb({ pinnedCompId: compId }),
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
    onLiveDetection: (_cb: (frame: LiveDetectionFrame) => void) => () => {},
    onLiveStatsUpdated: (_cb: (stats: LiveStatsBundle) => void) => () => {},
    onConfigChanged: (_cb: (cfg: OverlayConfig) => void) => () => {},
  };
}

let cachedFallback: TftOverlayApi | null = null;

export function isElectronRuntime(): boolean {
  return Boolean(window.tftOverlay);
}

export function getOverlayApi(): TftOverlayApi {
  if (window.tftOverlay) return window.tftOverlay;
  if (!cachedFallback) cachedFallback = createWebFallbackApi();
  return cachedFallback;
}

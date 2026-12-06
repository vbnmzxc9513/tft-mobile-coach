import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  Tray,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { askCoach, AskCoachPayload, testAiConnection, transcribeAudioWithGemini, TranscribeAudioPayload } from './aiClient';
import {
  checkAppUpdate,
  downloadAndApplyAppUpdate,
  getAppBuildInfo,
  openReleaseDownloadPage,
} from './appUpdateService';
import {
  appendDiagnosticLog,
  BugReportUiSnapshot,
  createBugReportSnapshot,
  openBugReportsFolder,
  tagExistingBugReport,
} from './bugReportService';
import { HudCalibration, loadConfig, OverlayConfig, readLowSpecModeEarly, saveConfig } from './configStore';
import { checkAndUpdateDataPack } from './dataPackService';
import { loadLiveStats, refreshLiveStats } from './liveStatsService';
import { getActiveDataPackStatus, loadS19Bundle } from './s19Data';
import { LiveDetectionFrame, localVisionMatcher, pickBestTftCaptureSource, pickPrimaryScreen, runLiveScreenDetection, unavailableDetection } from './visionEngine';
import type { HudShopScores } from './visionEngine';

// Zero-VRAM optimization for older 2GB GPUs (e.g. GTX 950): disable Electron GPU process
// so the overlay uses software rendering and leaves 100% of GPU/VRAM for TFT.
if (readLowSpecModeEarly()) {
  app.disableHardwareAcceleration();
}

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isClickThrough = false;
let isCompact = false;
let expandedBounds: { width: number; height: number } = { width: 420, height: 700 };
let scanTimer: NodeJS.Timeout | null = null;
let scanInFlight: Promise<LiveDetectionFrame | null> | null = null;
let lastDetection: LiveDetectionFrame | null = null;
let transitionUnitIds: Set<string> = new Set();
// Wait for the strategy check before decorating a restored or newly pinned route.
let allowPinnedHighlights = false;

const IS_DEV =
  !app.isPackaged &&
  Boolean(
    process.env.VITE_DEV_SERVER_URL ||
      process.argv.includes('--dev') ||
      !fs.existsSync(path.join(__dirname, '..', 'dist', 'index.html'))
  );

function getRendererUrl(hash = ''): string {
  const base = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  return hash ? `${base}#${hash}` : base;
}

function createTrayIcon(): Electron.NativeImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="8" fill="#0f172a"/>
    <polygon points="16,4 28,16 16,28 4,16" fill="#f59e0b"/>
    <polygon points="16,9 23,16 16,23 9,16" fill="#fde68a"/>
  </svg>`;
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
}

function broadcast(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.webContents.send(channel, payload);
  }
}

function getPinnedUnitIds(cfg: OverlayConfig): Set<string> {
  if (!allowPinnedHighlights || !cfg.pinnedCompId) return new Set();
  const stats = loadLiveStats();
  const liveMatch = stats.liveComps.find((c) => c.id === cfg.pinnedCompId);
  if (liveMatch) return new Set(liveMatch.builds.length ? liveMatch.builds.map((build) => build.championId) : liveMatch.units);
  const s19 = loadS19Bundle();
  const curated = s19.comps.comps.find((c) => c.id === cfg.pinnedCompId) as { core_units?: string[] } | undefined;
  return new Set(curated?.core_units || []);
}

function publishDetection(frame: LiveDetectionFrame, cfg: OverlayConfig): LiveDetectionFrame {
  const pinned = getPinnedUnitIds(cfg);
  const updated = {
    ...frame,
    shop: frame.shop.map((slot) => ({
      ...slot,
      inPinnedComp: Boolean(cfg.pinnedCompId && slot.championId && pinned.has(slot.championId)),
      inTransitionPick: Boolean(allowPinnedHighlights && cfg.pinnedCompId && slot.championId &&
        !pinned.has(slot.championId) && transitionUnitIds.has(slot.championId)),
    })),
  };
  lastDetection = updated;
  broadcast('vision:detection', updated);
  return updated;
}

function performAutoScan(): Promise<LiveDetectionFrame | null> {
  if (scanInFlight) return scanInFlight;
  scanInFlight = Promise.resolve().then(async () => {
    const cfg = loadConfig();
    const stats = loadLiveStats();
    const frame = await runLiveScreenDetection(stats, new Set(), cfg.calibration, cfg.lowSpecMode);
    return publishDetection(frame, loadConfig());
  }).catch((err: unknown) => {
    console.error('Auto-scan error:', err);
    appendDiagnosticLog('error', `Auto-scan error: ${err instanceof Error ? err.message : String(err)}`);
    lastDetection = unavailableDetection();
    broadcast('vision:detection', lastDetection);
    return null;
  }).finally(() => { scanInFlight = null; });
  return scanInFlight;
}

function restartAutoScanLoop(): void {
  if (scanTimer) {
    clearInterval(scanTimer);
    scanTimer = null;
  }
  const cfg = loadConfig();
  if (!cfg.autoScanEnabled) return;
  // Keep the extra pixels needed for desktop HUD digits without increasing
  // the capture pixel rate in low-spec mode.
  const interval = cfg.lowSpecMode ? Math.max(2800, cfg.scanIntervalMs) : cfg.scanIntervalMs;
  void performAutoScan();
  scanTimer = setInterval(() => {
    void performAutoScan();
  }, interval);
}

function setClickThroughState(enabled: boolean): void {
  isClickThrough = enabled;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (enabled) {
    mainWindow.setIgnoreMouseEvents(true, { forward: true });
    mainWindow.setFocusable(false);
  } else {
    mainWindow.setIgnoreMouseEvents(false);
    mainWindow.setFocusable(true);
    mainWindow.show();
    mainWindow.focus();
  }
  mainWindow.webContents.send('overlay:clickThroughChanged', enabled);
  rebuildTrayMenu();
}

function toggleVisibility(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized() && !isCompact) {
    mainWindow.hide();
  } else {
    revealControlPanel();
  }
}

function revealControlPanel(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (isCompact) setCompactModeState(false);
  if (mainWindow.isMinimized()) mainWindow.restore();
  setClickThroughState(false);
  const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
  const bounds = mainWindow.getBounds();
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  mainWindow.setBounds({
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width, height,
  });
  mainWindow.show();
  mainWindow.focus();
}

function updateHudVisibility(visible: boolean): void {
  if (!hudWindow || hudWindow.isDestroyed()) return;
  if (visible) {
    hudWindow.showInactive();
  } else {
    hudWindow.hide();
  }
}

async function captureTftImage(onlyTft = false, maxWidth = 1600, maxHeight = 900, forceScreen = false) {
  const display = screen.getPrimaryDisplay();
  const targetWidth = Math.min(maxWidth, display.size.width);
  const targetHeight = Math.min(maxHeight, display.size.height);

  const panel = mainWindow?.isVisible() ? mainWindow : null;
  const overlay = forceScreen && hudWindow?.isVisible() ? hudWindow : null;
  const hudOpacity = overlay?.getOpacity();
  panel?.setOpacity(0);
  overlay?.setOpacity(0);

  try {
    if (panel || overlay) await new Promise((r) => setTimeout(r, 80));
    const sources = await desktopCapturer.getSources({
      types: forceScreen ? ['screen'] : ['window', 'screen'],
      thumbnailSize: { width: targetWidth, height: targetHeight },
      fetchWindowIcons: false,
    });

    const { chosen: detected, tftWindowFound } = pickBestTftCaptureSource(sources);
    const chosen = forceScreen ? pickPrimaryScreen(sources, String(display.id)) : detected;
    if (!chosen || (onlyTft && !tftWindowFound)) {
      throw new Error(forceScreen ? '目前無法擷取主螢幕。' : '找不到可擷取的 TFT 對局視窗。請將對局移到前景，再按「擷取遊戲視窗」，或選擇「擷取主螢幕」。');
    }

    if (chosen.thumbnail.isEmpty()) throw new Error('沒有可用的遊戲畫面。請讓 TFT 視窗保持開啟。');
    return { image: chosen.thumbnail, sourceName: chosen.name };
  } finally {
    if (panel && !panel.isDestroyed()) panel.setOpacity(loadConfig().opacity);
    if (overlay && !overlay.isDestroyed()) overlay.setOpacity(hudOpacity ?? 1);
  }
}

async function captureTftScreen(onlyTft = false): Promise<{ imageDataUrl: string; sourceName: string }> {
  const { image, sourceName } = await captureTftImage(onlyTft);
  return { imageDataUrl: `data:image/jpeg;base64,${image.toJPEG(82).toString('base64')}`, sourceName };
}

async function triggerHotkeyCapture(mode: 'chat' | 'comp_direction'): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const shot = await captureTftScreen();
    const cfg = loadConfig();
    if (isCompact) setCompactModeState(false);
    if (isClickThrough) setClickThroughState(false);
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('overlay:hotkeyCapture', {
      imageDataUrl: shot.imageDataUrl,
      sourceName: shot.sourceName,
      mode,
      autoSend: cfg.autoSendOnHotkey,
    });
  } catch (err) {
    console.error('Hotkey capture failed:', err);
  }
}

function setCompactModeState(compact: boolean): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (compact === isCompact) return;
  const bounds = mainWindow.getBounds();
  if (compact) {
    expandedBounds = { width: bounds.width, height: bounds.height };
    isCompact = true;
    mainWindow.setMinimumSize(190, 44);
    mainWindow.setResizable(false);
    mainWindow.setBounds({
      x: bounds.x + Math.max(0, bounds.width - 190),
      y: bounds.y,
      width: 190,
      height: 44,
    });
  } else {
    isCompact = false;
    mainWindow.setResizable(true);
    const displayArea = screen.getPrimaryDisplay().workArea;
    const nextX = Math.max(
      displayArea.x + 8,
      Math.min(
        bounds.x - Math.max(0, expandedBounds.width - 190),
        displayArea.x + displayArea.width - expandedBounds.width - 8
      )
    );
    mainWindow.setBounds({
      x: nextX,
      y: bounds.y,
      width: expandedBounds.width,
      height: expandedBounds.height,
    });
    mainWindow.setMinimumSize(350, 480);
  }
  mainWindow.webContents.send('overlay:compactChanged', isCompact);
}

function rebuildTrayMenu(): void {
  if (!tray) return;
  const cfg = loadConfig();
  const menu = Menu.buildFromTemplate([
    {
      label: cfg.autoScanEnabled ? '暫停自動螢幕偵測 (Alt+A)' : '開啟自動螢幕偵測 (Alt+A)',
      click: () => {
        const updated = saveConfig({ autoScanEnabled: !cfg.autoScanEnabled });
        restartAutoScanLoop();
        broadcast('config:changed', updated);
        rebuildTrayMenu();
      },
    },
    {
      label: cfg.showOnScreenHud ? '隱藏螢幕浮動 Tier 標籤' : '顯示螢幕浮動 Tier 標籤',
      click: () => {
        const updated = saveConfig({ showOnScreenHud: !cfg.showOnScreenHud });
        updateHudVisibility(updated.showOnScreenHud);
        broadcast('config:changed', updated);
        rebuildTrayMenu();
      },
    },
    { type: 'separator' },
    { label: '顯示 / 隱藏控制面板 (Alt+H)', click: () => toggleVisibility() },
    {
      label: isClickThrough ? '關閉面板穿透（恢復互動）(Alt+T)' : '開啟面板穿透（不擋遊戲）(Alt+T)',
      click: () => setClickThroughState(!isClickThrough),
    },
    { type: 'separator' },
    { label: '按需截圖問 AI (Alt+S)', click: () => void triggerHotkeyCapture('chat') },
    {
      label: '一鍵記錄 Bug 快照 (Alt+B)',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('overlay:hotkeyBugReport');
        }
      },
    },
    { label: '開啟 Bug 記錄資料夾', click: () => void openBugReportsFolder() },
    { label: '立即同步最新排位數據', click: () => void syncLiveStatsInBackground() },
    { label: '檢查資料包版本熱更新', click: () => void syncDataPackInBackground(true) },
    { label: '檢查主程式 .exe 更新', click: () => void checkAppUpdateInBackground(true) },
    { type: 'separator' },
    { label: '結束掛件', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function createHudWindow(): void {
  const cfg = loadConfig();
  const display = screen.getPrimaryDisplay();

  hudWindow = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: cfg.showOnScreenHud,
    backgroundColor: '#00000000',
    title: 'TFT S19 螢幕浮動數據層',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Permanently click-through so mouse clicks always pass straight to TFT.
  hudWindow.setIgnoreMouseEvents(true, { forward: true });
  hudWindow.setAlwaysOnTop(true, 'screen-saver');
  hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  if (IS_DEV) {
    void hudWindow.loadURL(getRendererUrl('hud'));
  } else {
    void hudWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), { hash: 'hud' });
  }

  hudWindow.on('closed', () => {
    hudWindow = null;
  });
}

function createControlPanelWindow(): void {
  const cfg = loadConfig();
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 420;
  const height = Math.min(740, Math.max(600, workArea.height - 72));

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 350,
    minHeight: 480,
    x: workArea.x + workArea.width - width - 16,
    y: workArea.y + 32,
    // The control panel must remain visible with software rendering on Windows.
    // Native window opacity still provides translucency; only the HUD needs per-pixel alpha.
    transparent: false,
    frame: false,
    hasShadow: false,
    resizable: true,
    alwaysOnTop: cfg.alwaysOnTop,
    skipTaskbar: false,
    backgroundColor: '#0b0f1b',
    title: 'TFT S19 透明教練掛件',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (cfg.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.setOpacity(cfg.opacity);

  if (IS_DEV) {
    void mainWindow.loadURL(getRendererUrl());
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (hudWindow && !hudWindow.isDestroyed()) hudWindow.close();
  });
}

async function syncLiveStatsInBackground(): Promise<void> {
  try {
    const fresh = await refreshLiveStats();
    broadcast('stats:updated', fresh);
  } catch (err) {
    console.warn('Background live stats refresh skipped:', err);
  }
}

async function syncDataPackInBackground(force = false): Promise<void> {
  try {
    const cfg = loadConfig();
    if (!force && !cfg.autoUpdateDataPack) return;
    const result = await checkAndUpdateDataPack({ force });
    if (result.status === 'updated') {
      broadcast('datapack:updated', {
        s19: loadS19Bundle(),
        liveStats: loadLiveStats(),
        packStatus: result.pack,
      });
      void performAutoScan();
    }
  } catch (err) {
    console.warn('Background data pack check skipped:', err);
  }
}

async function checkAppUpdateInBackground(force = false): Promise<void> {
  try {
    const cfg = loadConfig();
    if (!force && !cfg.autoCheckAppUpdate) return;
    const result = await checkAppUpdate();
    if (result.status === 'update_available' || force) {
      broadcast('appUpdate:checked', result);
    }
  } catch (err) {
    console.warn('Background app update check skipped:', err);
  }
}

function registerShortcuts(): void {
  const shortcuts: Array<[string, () => void]> = [
    [
      'Alt+A',
      () => {
        const cfg = loadConfig();
        const updated = saveConfig({ autoScanEnabled: !cfg.autoScanEnabled });
        restartAutoScanLoop();
        broadcast('config:changed', updated);
        rebuildTrayMenu();
      },
    ],
    ['Alt+T', () => setClickThroughState(!isClickThrough)],
    ['Alt+H', () => toggleVisibility()],
    ['Alt+S', () => void triggerHotkeyCapture('chat')],
    ['Alt+D', () => void triggerHotkeyCapture('comp_direction')],
    [
      'Alt+B',
      () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('overlay:hotkeyBugReport');
        }
      },
    ],
  ];
  for (const [accel, handler] of shortcuts) {
    const ok = globalShortcut.register(accel, handler);
    if (!ok) {
      appendDiagnosticLog('warn', `Failed to register global shortcut ${accel}`);
    }
  }
}

function registerIpc(): void {
  ipcMain.handle('s19:getData', () => loadS19Bundle());
  ipcMain.handle('stats:get', () => loadLiveStats());
  ipcMain.handle('stats:refresh', async () => {
    const fresh = await refreshLiveStats();
    broadcast('stats:updated', fresh);
    return fresh;
  });
  ipcMain.handle('datapack:getStatus', () => getActiveDataPackStatus());
  ipcMain.handle('datapack:checkUpdate', async (_event, force = false) => {
    const result = await checkAndUpdateDataPack({ force: Boolean(force) });
    if (result.status === 'updated') {
      broadcast('datapack:updated', {
        s19: loadS19Bundle(),
        liveStats: loadLiveStats(),
        packStatus: result.pack,
      });
      void performAutoScan();
    }
    return result;
  });
  ipcMain.handle('appUpdate:getBuildInfo', () => getAppBuildInfo());
  ipcMain.handle('appUpdate:check', async () => {
    const result = await checkAppUpdate();
    broadcast('appUpdate:checked', result);
    return result;
  });
  ipcMain.handle('appUpdate:downloadAndApply', async () => {
    return downloadAndApplyAppUpdate({
      onProgress: (progress) => broadcast('appUpdate:progress', progress),
    });
  });
  ipcMain.handle('appUpdate:openReleasePage', () => openReleaseDownloadPage());
  ipcMain.handle('bugReport:create', async (_event, uiState: BugReportUiSnapshot) => {
    return createBugReportSnapshot({
      mainWindow,
      lastDetection,
      uiState,
    });
  });
  ipcMain.handle('bugReport:tag', (_event, reportDir: string, category: string, note?: string) => {
    return tagExistingBugReport(reportDir, category, note);
  });
  ipcMain.handle('bugReport:openFolder', (_event, specificDir?: string) => {
    return openBugReportsFolder(specificDir);
  });
  ipcMain.handle('config:get', () => loadConfig());
  ipcMain.handle('config:save', (_event, partial: Partial<OverlayConfig>) => {
    const updated = saveConfig(partial);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setOpacity(updated.opacity);
      mainWindow.setAlwaysOnTop(updated.alwaysOnTop, updated.alwaysOnTop ? 'screen-saver' : 'normal');
    }
    updateHudVisibility(updated.showOnScreenHud);
    restartAutoScanLoop();
    broadcast('config:changed', updated);
    rebuildTrayMenu();
    return updated;
  });

  // Zero-LLM auto-vision & HUD controls
  ipcMain.handle('vision:getLast', () => lastDetection);
  ipcMain.handle('vision:scanOnce', () => performAutoScan());
  ipcMain.handle('vision:setAutoScan', (_event, enabled: boolean) => {
    const updated = saveConfig({ autoScanEnabled: enabled });
    restartAutoScanLoop();
    broadcast('config:changed', updated);
    rebuildTrayMenu();
    return updated;
  });
  ipcMain.handle('hud:setVisible', (_event, visible: boolean) => {
    const updated = saveConfig({ showOnScreenHud: visible });
    updateHudVisibility(visible);
    broadcast('config:changed', updated);
    rebuildTrayMenu();
    if (visible) void performAutoScan();
    return updated;
  });
  ipcMain.handle('hud:setPinnedComp', (_event, compId: string | null) => {
    allowPinnedHighlights = false;
    transitionUnitIds = new Set();
    const updated = saveConfig({ pinnedCompId: compId });
    broadcast('config:changed', updated);
    if (lastDetection) publishDetection(lastDetection, updated);
    return updated;
  });
  ipcMain.handle('hud:setTransitionUnits', (_event, unitIds: string[], allowHighlights?: boolean) => {
    allowPinnedHighlights = allowHighlights === true;
    transitionUnitIds = new Set(Array.isArray(unitIds) ? unitIds : []);
    if (lastDetection) publishDetection(lastDetection, loadConfig());
    return true;
  });
  ipcMain.handle('hud:setShopScores', (event, scores: HudShopScores) => {
    if (event.sender === mainWindow?.webContents && scores.timestamp === lastDetection?.timestamp &&
        hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('hud:shopScores', scores);
    }
  });
  ipcMain.handle('hud:updateCalibration', (_event, cal: Partial<HudCalibration>) => {
    const prev = loadConfig();
    const updated = saveConfig({ calibration: { ...prev.calibration, ...cal } });
    broadcast('config:changed', updated);
    // If a scan started before saving, let it finish before reading new boxes.
    void Promise.resolve(scanInFlight).then(() => performAutoScan());
    return updated;
  });
  ipcMain.handle('hud:captureCalibration', async (_event, requestedMode?: 'window' | 'screen') => {
    const { calibration, lowSpecMode } = loadConfig();
    const captureMode = requestedMode === 'screen' ? 'screen' : 'window';
    const { image, sourceName } = await captureTftImage(captureMode === 'window', lowSpecMode ? 1280 : 1600,
      lowSpecMode ? 720 : 900, captureMode === 'screen');
    const frame = localVisionMatcher.analyzeImage(image, sourceName, captureMode === 'window', loadLiveStats(),
      new Set(), calibration, new Set(), true, captureMode);
    return { imageDataUrl: image.toDataURL(), ...image.getSize(), boxes: frame.calibrationBoxes ?? {}, captureMode };
  });

  // Optional on-demand LLM handlers
  ipcMain.handle('ai:ask', async (_event, payload: AskCoachPayload) => {
    const config = loadConfig();
    if (payload.mode === 'roster_sync') {
      const key = config.provider === 'openai' ? config.openaiApiKey : config.geminiApiKey;
      if (!config.autoVlmRosterSync || !key.trim()) throw new Error('尚未啟用自動 AI 對帳。');
      const { imageDataUrl } = await captureTftScreen(true);
      payload = { mode: 'roster_sync', messages: [{ role: 'user', text: '辨識自己的上場棋子與備戰區。', imageDataUrl }] };
    }
    return askCoach(config, loadS19Bundle(), loadLiveStats(), payload);
  });
  ipcMain.handle('ai:transcribe', async (_event, payload: TranscribeAudioPayload) => {
    return transcribeAudioWithGemini(loadConfig(), payload);
  });
  ipcMain.handle('ai:test', async () => {
    return testAiConnection(loadConfig(), loadS19Bundle(), loadLiveStats());
  });
  ipcMain.handle('screen:capture', async () => captureTftScreen());

  // Window controls
  ipcMain.handle('window:setClickThrough', (_event, enabled: boolean) => {
    setClickThroughState(enabled);
    return isClickThrough;
  });
  ipcMain.handle('window:setOpacity', (_event, opacity: number) => {
    const updated = saveConfig({ opacity });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setOpacity(updated.opacity);
    }
    return updated.opacity;
  });
  ipcMain.handle('window:setCompactMode', (_event, compact: boolean) => {
    setCompactModeState(compact);
    return isCompact;
  });
  ipcMain.handle('window:hide', () => mainWindow?.hide());
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('clipboard:writeText', (_event, text: string) => {
    clipboard.writeText(text);
    return true;
  });
}

const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) {
  app.quit();
} else {
app.on('second-instance', () => revealControlPanel());
app.whenReady().then(() => {
  registerIpc();
  createHudWindow();
  createControlPanelWindow();

  tray = new Tray(createTrayIcon());
  tray.setToolTip('TFT S19 透明掛件 (Alt+A 自動偵測 / Alt+T 穿透 / Alt+S 問 AI)');
  tray.on('click', () => revealControlPanel());
  rebuildTrayMenu();
  registerShortcuts();

  restartAutoScanLoop();
  // Silently check hot-update data pack, then refresh live ranked stats & check .exe release
  void syncDataPackInBackground(false).finally(() => {
    void syncLiveStatsInBackground();
  });
  void checkAppUpdateInBackground(false);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createHudWindow();
      createControlPanelWindow();
    }
  });
});

app.on('will-quit', () => {
  if (scanTimer) clearInterval(scanTimer);
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
}

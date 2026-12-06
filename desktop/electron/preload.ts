import { contextBridge, ipcRenderer } from 'electron';
import type { HudCalibration, OverlayConfig } from './configStore';
import type { AskCoachPayload, TranscribeAudioPayload } from './aiClient';
import type { AppUpdateCheckResult, AppUpdateDownloadProgress } from './appUpdateService';
import type { BugReportUiSnapshot } from './bugReportService';
import type { LiveStatsBundle } from './liveStatsService';
import type { DataPackStatus, S19Bundle } from './s19Data';
import type { HudShopScores, LiveDetectionFrame } from './visionEngine';

export interface OverlayHotkeyCaptureEvent {
  imageDataUrl: string;
  sourceName: string;
  mode: 'chat' | 'comp_direction';
  autoSend: boolean;
}

export interface DataPackUpdatedEvent {
  s19: S19Bundle;
  liveStats: LiveStatsBundle;
  packStatus: DataPackStatus;
}

const api = {
  getS19Data: () => ipcRenderer.invoke('s19:getData'),
  getLiveStats: () => ipcRenderer.invoke('stats:get'),
  refreshLiveStats: () => ipcRenderer.invoke('stats:refresh'),
  getDataPackStatus: () => ipcRenderer.invoke('datapack:getStatus'),
  checkDataPackUpdate: (force = false) => ipcRenderer.invoke('datapack:checkUpdate', force),
  getAppBuildInfo: () => ipcRenderer.invoke('appUpdate:getBuildInfo'),
  checkAppUpdate: () => ipcRenderer.invoke('appUpdate:check'),
  downloadAndApplyAppUpdate: () => ipcRenderer.invoke('appUpdate:downloadAndApply'),
  openReleasePage: () => ipcRenderer.invoke('appUpdate:openReleasePage'),
  createBugReport: (uiState: BugReportUiSnapshot) => ipcRenderer.invoke('bugReport:create', uiState),
  tagBugReport: (reportDir: string, category: string, note?: string) =>
    ipcRenderer.invoke('bugReport:tag', reportDir, category, note),
  openBugReportsFolder: (specificDir?: string) => ipcRenderer.invoke('bugReport:openFolder', specificDir),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (partial: Partial<OverlayConfig>) => ipcRenderer.invoke('config:save', partial),
  // Non-LLM automated detection & HUD controls
  getLastDetection: () => ipcRenderer.invoke('vision:getLast'),
  runScanOnce: () => ipcRenderer.invoke('vision:scanOnce'),
  setAutoScan: (enabled: boolean) => ipcRenderer.invoke('vision:setAutoScan', enabled),
  setShowHud: (visible: boolean) => ipcRenderer.invoke('hud:setVisible', visible),
  setPinnedComp: (compId: string | null) => ipcRenderer.invoke('hud:setPinnedComp', compId),
  setTransitionUnits: (unitIds: string[], allowHighlights?: boolean) =>
    ipcRenderer.invoke('hud:setTransitionUnits', unitIds, allowHighlights),
  updateCalibration: (cal: Partial<HudCalibration>) => ipcRenderer.invoke('hud:updateCalibration', cal),
  captureCalibration: (mode?: 'window' | 'screen') => ipcRenderer.invoke('hud:captureCalibration', mode),
  setHudShopScores: (scores: HudShopScores) => ipcRenderer.invoke('hud:setShopScores', scores),
  onHudShopScores: (callback: (scores: HudShopScores) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, scores: HudShopScores) => callback(scores);
    ipcRenderer.on('hud:shopScores', listener);
    return () => ipcRenderer.removeListener('hud:shopScores', listener);
  },
  // Optional on-demand LLM Q&A
  testConnection: () => ipcRenderer.invoke('ai:test'),
  askCoach: (payload: AskCoachPayload) => ipcRenderer.invoke('ai:ask', payload),
  transcribeAudio: (payload: TranscribeAudioPayload) => ipcRenderer.invoke('ai:transcribe', payload),
  captureScreen: () => ipcRenderer.invoke('screen:capture'),
  // Window controls
  setClickThrough: (enabled: boolean) => ipcRenderer.invoke('window:setClickThrough', enabled),
  setOpacity: (opacity: number) => ipcRenderer.invoke('window:setOpacity', opacity),
  setCompactMode: (compact: boolean) => ipcRenderer.invoke('window:setCompactMode', compact),
  hideWindow: () => ipcRenderer.invoke('window:hide'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
  // Push events
  onCompactModeChanged: (cb: (compact: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, compact: boolean) => cb(compact);
    ipcRenderer.on('overlay:compactChanged', listener);
    return () => ipcRenderer.removeListener('overlay:compactChanged', listener);
  },
  onClickThroughChanged: (cb: (enabled: boolean) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, enabled: boolean) => cb(enabled);
    ipcRenderer.on('overlay:clickThroughChanged', listener);
    return () => ipcRenderer.removeListener('overlay:clickThroughChanged', listener);
  },
  onHotkeyCapture: (cb: (payload: OverlayHotkeyCaptureEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: OverlayHotkeyCaptureEvent) => cb(payload);
    ipcRenderer.on('overlay:hotkeyCapture', listener);
    return () => ipcRenderer.removeListener('overlay:hotkeyCapture', listener);
  },
  onHotkeyBugReport: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('overlay:hotkeyBugReport', listener);
    return () => ipcRenderer.removeListener('overlay:hotkeyBugReport', listener);
  },
  onLiveDetection: (cb: (frame: LiveDetectionFrame) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, frame: LiveDetectionFrame) => cb(frame);
    ipcRenderer.on('vision:detection', listener);
    return () => ipcRenderer.removeListener('vision:detection', listener);
  },
  onLiveStatsUpdated: (cb: (stats: LiveStatsBundle) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, stats: LiveStatsBundle) => cb(stats);
    ipcRenderer.on('stats:updated', listener);
    return () => ipcRenderer.removeListener('stats:updated', listener);
  },
  onConfigChanged: (cb: (cfg: OverlayConfig) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, cfg: OverlayConfig) => cb(cfg);
    ipcRenderer.on('config:changed', listener);
    return () => ipcRenderer.removeListener('config:changed', listener);
  },
  onDataPackUpdated: (cb: (payload: DataPackUpdatedEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: DataPackUpdatedEvent) => cb(payload);
    ipcRenderer.on('datapack:updated', listener);
    return () => ipcRenderer.removeListener('datapack:updated', listener);
  },
  onAppUpdateChecked: (cb: (result: AppUpdateCheckResult) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, result: AppUpdateCheckResult) => cb(result);
    ipcRenderer.on('appUpdate:checked', listener);
    return () => ipcRenderer.removeListener('appUpdate:checked', listener);
  },
  onAppUpdateProgress: (cb: (progress: AppUpdateDownloadProgress) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: AppUpdateDownloadProgress) => cb(progress);
    ipcRenderer.on('appUpdate:progress', listener);
    return () => ipcRenderer.removeListener('appUpdate:progress', listener);
  },
};

contextBridge.exposeInMainWorld('tftOverlay', api);

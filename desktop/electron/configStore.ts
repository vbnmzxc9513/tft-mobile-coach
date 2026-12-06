import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { readCalibrationRegions, type CalibrationRegions } from './calibrationRegions';

export type AiProvider = 'gemini' | 'openai';

export interface HudCalibration {
  shopYOffset: number;     // -0.05 to +0.05 normalized screen height tweak
  augmentYOffset: number;  // -0.05 to +0.05 normalized screen height tweak
  showBoxes: boolean;      // Draw alignment boxes on HUD for easy calibration
  regions?: CalibrationRegions;
  captureMode?: 'window' | 'screen';
  screenRegions?: CalibrationRegions;
}

export interface OverlayConfig {
  provider: AiProvider;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  opacity: number;
  autoSendOnHotkey: boolean;
  alwaysOnTop: boolean;
  // Non-LLM automation settings
  autoScanEnabled: boolean;
  autoVlmRosterSync: boolean;
  playerName: string;
  scanIntervalMs: number;
  showOnScreenHud: boolean;
  lowSpecMode: boolean;
  pinnedCompId: string | null;
  calibration: HudCalibration;
  // Patch-adaptive hot-update data pack settings
  autoUpdateDataPack: boolean;
  dataPackBaseUrl: string;
  autoCheckAppUpdate: boolean;
}

export const DEFAULT_DATA_PACK_BASE_URL =
  'https://raw.githubusercontent.com/vbnmzxc9513/tft-mobile-coach/main/S19';

export const DEFAULT_CONFIG: OverlayConfig = {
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
  dataPackBaseUrl: DEFAULT_DATA_PACK_BASE_URL,
  autoCheckAppUpdate: true,
};

interface StoredPayload extends Omit<OverlayConfig, 'geminiApiKey' | 'openaiApiKey'> {
  geminiApiKeyEnc?: string;
  geminiApiKeyPlain?: string;
  openaiApiKeyEnc?: string;
  openaiApiKeyPlain?: string;
}

function getConfigPath(): string {
  return path.join(app.getPath('userData'), 'tft-overlay-config.json');
}

export function readLowSpecModeEarly(): boolean {
  try {
    const filePath = getConfigPath();
    if (!fs.existsSync(filePath)) return DEFAULT_CONFIG.lowSpecMode;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as { lowSpecMode?: boolean };
    return typeof raw.lowSpecMode === 'boolean' ? raw.lowSpecMode : DEFAULT_CONFIG.lowSpecMode;
  } catch {
    return DEFAULT_CONFIG.lowSpecMode;
  }
}

function encryptSecret(secret: string): { enc?: string; plain?: string } {
  if (!secret) return {};
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return { enc: safeStorage.encryptString(secret).toString('base64') };
    }
  } catch {
    // Fallback to local file storage if OS keychain is unavailable.
  }
  return { plain: secret };
}

function decryptSecret(enc?: string, plain?: string): string {
  if (enc) {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(enc, 'base64'));
      }
    } catch {
      return '';
    }
  }
  return plain ?? '';
}

export function loadConfig(): OverlayConfig {
  const filePath = getConfigPath();
  if (!fs.existsSync(filePath)) {
    return { ...DEFAULT_CONFIG, calibration: { ...DEFAULT_CONFIG.calibration } };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<StoredPayload>;
    return {
      provider: raw.provider === 'openai' ? 'openai' : 'gemini',
      geminiApiKey: decryptSecret(raw.geminiApiKeyEnc, raw.geminiApiKeyPlain),
      geminiModel: raw.geminiModel || DEFAULT_CONFIG.geminiModel,
      openaiApiKey: decryptSecret(raw.openaiApiKeyEnc, raw.openaiApiKeyPlain),
      openaiBaseUrl: raw.openaiBaseUrl || DEFAULT_CONFIG.openaiBaseUrl,
      openaiModel: raw.openaiModel || DEFAULT_CONFIG.openaiModel,
      opacity: typeof raw.opacity === 'number' ? Math.min(1.0, Math.max(0.25, raw.opacity)) : DEFAULT_CONFIG.opacity,
      autoSendOnHotkey: typeof raw.autoSendOnHotkey === 'boolean' ? raw.autoSendOnHotkey : DEFAULT_CONFIG.autoSendOnHotkey,
      alwaysOnTop: typeof raw.alwaysOnTop === 'boolean' ? raw.alwaysOnTop : DEFAULT_CONFIG.alwaysOnTop,
      autoVlmRosterSync: raw.autoVlmRosterSync === true,
      playerName: typeof raw.playerName === 'string' ? raw.playerName.trim().slice(0, 32) : '',
      autoScanEnabled: typeof raw.autoScanEnabled === 'boolean' ? raw.autoScanEnabled : DEFAULT_CONFIG.autoScanEnabled,
      scanIntervalMs:
        typeof raw.scanIntervalMs === 'number'
          ? Math.min(5000, Math.max(600, raw.scanIntervalMs))
          : DEFAULT_CONFIG.scanIntervalMs,
      showOnScreenHud: typeof raw.showOnScreenHud === 'boolean' ? raw.showOnScreenHud : DEFAULT_CONFIG.showOnScreenHud,
      lowSpecMode: typeof raw.lowSpecMode === 'boolean' ? raw.lowSpecMode : DEFAULT_CONFIG.lowSpecMode,
      pinnedCompId: typeof raw.pinnedCompId === 'string' ? raw.pinnedCompId : null,
      calibration: {
        shopYOffset:
          typeof raw.calibration?.shopYOffset === 'number'
            ? Math.min(0.08, Math.max(-0.08, raw.calibration.shopYOffset))
            : 0,
        augmentYOffset:
          typeof raw.calibration?.augmentYOffset === 'number'
            ? Math.min(0.08, Math.max(-0.08, raw.calibration.augmentYOffset))
            : 0,
        showBoxes: Boolean(raw.calibration?.showBoxes),
        regions: readCalibrationRegions(raw.calibration?.regions),
        screenRegions: readCalibrationRegions(raw.calibration?.screenRegions),
        captureMode: raw.calibration?.captureMode === 'screen' ? 'screen' : 'window',
      },
      autoUpdateDataPack:
        typeof raw.autoUpdateDataPack === 'boolean' ? raw.autoUpdateDataPack : DEFAULT_CONFIG.autoUpdateDataPack,
      dataPackBaseUrl:
        typeof raw.dataPackBaseUrl === 'string' && raw.dataPackBaseUrl.trim()
          ? raw.dataPackBaseUrl.trim().replace(/\/+$/, '')
          : DEFAULT_DATA_PACK_BASE_URL,
      autoCheckAppUpdate:
        typeof raw.autoCheckAppUpdate === 'boolean' ? raw.autoCheckAppUpdate : DEFAULT_CONFIG.autoCheckAppUpdate,
    };
  } catch {
    return { ...DEFAULT_CONFIG, calibration: { ...DEFAULT_CONFIG.calibration } };
  }
}

export function saveConfig(next: Partial<OverlayConfig>): OverlayConfig {
  const prev = loadConfig();
  const merged: OverlayConfig = {
    ...prev,
    ...next,
    calibration: {
      ...prev.calibration,
      ...(next.calibration || {}),
    },
  };
  merged.opacity = Math.min(1.0, Math.max(0.25, merged.opacity));
  merged.calibration.regions = readCalibrationRegions(merged.calibration.regions);
  merged.calibration.screenRegions = readCalibrationRegions(merged.calibration.screenRegions);
  merged.calibration.captureMode = merged.calibration.captureMode === 'screen' ? 'screen' : 'window';
  merged.scanIntervalMs = Math.min(5000, Math.max(600, merged.scanIntervalMs));
  merged.dataPackBaseUrl = (merged.dataPackBaseUrl || DEFAULT_DATA_PACK_BASE_URL).trim().replace(/\/+$/, '');

  const geminiSecret = encryptSecret(merged.geminiApiKey);
  const openaiSecret = encryptSecret(merged.openaiApiKey);
  const payload: StoredPayload = {
    provider: merged.provider,
    geminiApiKeyEnc: geminiSecret.enc,
    geminiApiKeyPlain: geminiSecret.plain,
    geminiModel: merged.geminiModel,
    openaiApiKeyEnc: openaiSecret.enc,
    openaiApiKeyPlain: openaiSecret.plain,
    openaiBaseUrl: merged.openaiBaseUrl,
    openaiModel: merged.openaiModel,
    opacity: merged.opacity,
    autoSendOnHotkey: merged.autoSendOnHotkey,
    alwaysOnTop: merged.alwaysOnTop,
    autoScanEnabled: merged.autoScanEnabled,
    autoVlmRosterSync: merged.autoVlmRosterSync === true,
    playerName: merged.playerName.trim().slice(0, 32),
    scanIntervalMs: merged.scanIntervalMs,
    showOnScreenHud: merged.showOnScreenHud,
    lowSpecMode: merged.lowSpecMode,
    pinnedCompId: merged.pinnedCompId,
    calibration: merged.calibration,
    autoUpdateDataPack: merged.autoUpdateDataPack,
    dataPackBaseUrl: merged.dataPackBaseUrl,
    autoCheckAppUpdate: merged.autoCheckAppUpdate,
  };

  const filePath = getConfigPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf-8');
  return merged;
}

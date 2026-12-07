import { app, BrowserWindow, desktopCapturer, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { getAppBuildInfo } from './appUpdateService';
import { loadConfig } from './configStore';
import { getActiveDataPackStatus } from './s19Data';
import { LiveDetectionFrame, pickBestTftCaptureSource } from './visionEngine';

export interface DiagnosticLogEntry {
  at: string;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export type ReadingSource = 'auto' | 'auto_recent' | 'manual' | 'unverified';

export interface SourcedReading<T> {
  value: T | null;
  source: ReadingSource;
  observedAt?: number;
}

export interface MatchReadings {
  round: SourcedReading<string>;
  level: SourcedReading<number>;
  gold: SourcedReading<number>;
}

export interface BugReportUiSnapshot {
  activeTab: string;
  stageNum: number | null;
  currentRound: string | null;
  currentLevel: number | null;
  currentGold: number | null;
  currentHp: number | null;
  benchUnitIds: string[];
  readings: MatchReadings;
  goldPr?: number;
  goldVerdict?: string;
  selectedComponentIds: string[];
  boardUnitIds: string[];
  poolUnitIds: string[];
  pinnedCompId: string | null;
  topBranchesSummary?: Array<{
    id: string;
    name: string;
    tier: string;
    activationLevel: number;
    totalScore: number;
    transitionScore: number;
    endgameScore: number;
    transitionUnits: string[];
  }>;
  nextPicksSummary?: Array<{
    championId: string;
    name: string;
    score: number;
    pickTag: string;
    rollHitPct: number;
    inShopNow: boolean;
  }>;
  note?: string;
  category?: string;
}

export interface BugReportResult {
  id: string;
  timestamp: string;
  reportDir: string;
  screenshotPaths: string[];
  reportJsonPath: string;
  summaryPath: string;
  message: string;
}

const MAX_LOG_ENTRIES = 80;
const recentLogs: DiagnosticLogEntry[] = [];

export function appendDiagnosticLog(level: 'info' | 'warn' | 'error', message: string): void {
  recentLogs.push({
    at: new Date().toISOString(),
    level,
    message: String(message).slice(0, 600),
  });
  if (recentLogs.length > MAX_LOG_ENTRIES) {
    recentLogs.splice(0, recentLogs.length - MAX_LOG_ENTRIES);
  }
}

export function getBugReportsRootDir(): string {
  return path.join(app.getPath('userData'), 'bug-reports');
}

function formatFolderTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function buildReadableSummary(payload: Record<string, unknown>): string {
  const ui = (payload.uiState || {}) as BugReportUiSnapshot;
  const det = payload.lastDetection as LiveDetectionFrame | null;
  const sys = payload.system as {
    platform: string;
    arch: string;
    primaryDisplay: { size: { width: number; height: number }; scaleFactor: number };
  };
  const pack = payload.dataPackStatus as { patch: string; livePatch: string; packVersion: string; dataDragonBuild: string };
  const build = payload.appBuildInfo as { appVersion: string; gitSha: string; isPortableExe: boolean };

  const lines: string[] = [
    `=== TFT S19 透明教練掛件 Bug 快照記錄 ===`,
    `時間：${payload.timestamp}`,
    `分類：${ui.category || '未分類'}`,
    `備註：${ui.note || '（無）'}`,
    `主程式：v${build.appVersion} (${build.gitSha}) · ${build.isPortableExe ? 'Portable EXE' : 'Dev/Standard'}`,
    `資料包：${pack.packVersion} (${pack.livePatch} / DDragon ${pack.dataDragonBuild})`,
    `系統與解析度：${sys.platform}/${sys.arch} · ${sys.primaryDisplay.size.width}x${sys.primaryDisplay.size.height} @ ${Math.round(sys.primaryDisplay.scaleFactor * 100)}% DPI`,
    ``,
    `--- 玩家盤面狀態 ---`,
    `階段／回合：階段 ${ui.stageNum ?? '?'} · ${ui.currentRound ?? '?'} · Lv${ui.currentLevel ?? '?'}`,
    `金錢／經濟：${ui.currentGold ?? '?'} 金 (PR ${ui.goldPr ?? '?'} · ${ui.goldVerdict ?? '?'})`,
    `血量：${ui.currentHp ?? '未偵測'}`,
    `備戰區：${ui.benchUnitIds?.join(', ') || '尚未登記'}`,
    `釘選陣容：${ui.pinnedCompId || '無'}`,
    `散件 (${(ui.selectedComponentIds || []).length})：${(ui.selectedComponentIds || []).join(', ') || '無'}`,
    `盤面棋子 (${(ui.boardUnitIds || []).length})：${(ui.boardUnitIds || []).join(', ') || '無'}`,
    ``,
    `--- 最近一次視覺辨識 ---`,
  ];

  if (!det) {
    lines.push('尚未有視覺辨識影格');
  } else {
    const capture = det.captureMode === 'screen' ? '主螢幕' : det.captureMode === 'window' ? '遊戲視窗' : '未知';
    lines.push(`來源：${det.sourceName} (${capture}, tftWindowFound=${det.tftWindowFound}, ${det.scanDurationMs}ms)`);
    det.shop.forEach((s) => {
      lines.push(
        `  商店 #${s.slot + 1}: ${s.championId ? `${s.name}(${s.championId}) conf=${s.confidence} tier=${s.tier} pin=${s.inPinnedComp} trans=${Boolean(s.inTransitionPick)}` : s.empty ? '空位/已買' : `未辨識 (conf=${s.confidence})`}`
      );
    });
    lines.push(`增幅彈窗偵測：${det.augmentModalActive ? '是' : '否'}`);
    if (det.augments.length) {
      det.augments.forEach((a) => {
        lines.push(`  增幅 #${a.slot + 1}: ${a.name || '未辨識'} (${a.augmentId || '-'}) conf=${a.confidence}`);
      });
    }
    if (det.items.length) {
      lines.push(`裝備欄：${det.items.map((i) => `${i.name}${i.category ? `[${i.category}]` : ''}(conf=${i.confidence})`).join(', ')}`);
    }
    if (det.lowConfidenceItems?.length) {
      lines.push(
        `低信心裝備回退：${det.lowConfidenceItems
          .map((i) => `slot#${i.slot + 1}[${i.category}/${i.reason}](cand=${i.candidateName || i.candidateItemId || '-'}, conf=${i.confidence}, margin=${i.margin})`)
          .join(', ')}`
      );
    }
  }

  if (ui.topBranchesSummary?.length) {
    lines.push(``, `--- Top 3 推薦終陣分支 ---`);
    ui.topBranchesSummary.forEach((b, idx) => {
      lines.push(
        `  ${idx + 1}. [${b.tier}] ${b.name} (${b.activationLevel}等啟動) 總分=${b.totalScore} (過渡=${b.transitionScore} / 終陣=${b.endgameScore}) | 過渡=${b.transitionUnits.join('、')}`
      );
    });
  }

  if (ui.nextPicksSummary?.length) {
    lines.push(``, `--- Top 5 進牌推薦 ---`);
    ui.nextPicksSummary.forEach((p) => {
      lines.push(`  - ${p.name} [${p.pickTag}] ${p.score}分 (單刷 ${p.rollHitPct}%${p.inShopNow ? ', 商店中' : ''})`);
    });
  }

  return lines.join('\n') + '\n';
}

export async function createBugReportSnapshot(params: {
  mainWindow: BrowserWindow | null;
  lastDetection: LiveDetectionFrame | null;
  uiState: BugReportUiSnapshot;
}): Promise<BugReportResult> {
  const { mainWindow, lastDetection, uiState } = params;
  const now = new Date();
  const id = `bug-${formatFolderTimestamp(now)}`;
  const reportDir = path.join(getBugReportsRootDir(), id);
  fs.mkdirSync(reportDir, { recursive: true });

  const display = screen.getPrimaryDisplay();
  const captureW = Math.min(1920, display.size.width);
  const captureH = Math.min(1080, display.size.height);
  const screenshotPaths: string[] = [];

  // 1. Capture screen WITH our overlay HUD visible (shows exact badge placement & alignment bugs!)
  try {
    const withHudSources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: captureW, height: captureH },
      fetchWindowIcons: false,
    });
    const screenSrc = withHudSources[0];
    if (screenSrc) {
      const p = path.join(reportDir, 'screen-with-hud.jpg');
      fs.writeFileSync(p, screenSrc.thumbnail.toJPEG(85));
      screenshotPaths.push(p);
    }
  } catch (err) {
    appendDiagnosticLog('warn', `Bug report screen-with-hud capture failed: ${String(err)}`);
  }

  // 2. Capture clean TFT game window (temporarily hiding control sidebar so nothing blocks the game)
  const wasVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  const cfg = loadConfig();
  if (wasVisible && mainWindow) {
    mainWindow.setOpacity(0);
    await new Promise((r) => setTimeout(r, 70));
  }
  try {
    const cleanSources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: { width: captureW, height: captureH },
      fetchWindowIcons: false,
    });
    const { chosen } = pickBestTftCaptureSource(cleanSources);
    if (chosen) {
      const p = path.join(reportDir, 'game-clean.jpg');
      fs.writeFileSync(p, chosen.thumbnail.toJPEG(85));
      screenshotPaths.push(p);
    }
  } catch (err) {
    appendDiagnosticLog('warn', `Bug report game-clean capture failed: ${String(err)}`);
  } finally {
    if (wasVisible && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setOpacity(cfg.opacity);
    }
  }

  // 3. Build strictly sanitized diagnostic JSON (NEVER include API keys!)
  const { geminiApiKey, openaiApiKey, ...safeConfig } = cfg;
  const payload = {
    id,
    timestamp: now.toISOString(),
    appBuildInfo: getAppBuildInfo(),
    dataPackStatus: getActiveDataPackStatus(),
    system: {
      platform: process.platform,
      arch: process.arch,
      electronVersion: process.versions.electron,
      nodeVersion: process.versions.node,
      primaryDisplay: {
        size: display.size,
        workArea: display.workArea,
        scaleFactor: display.scaleFactor,
      },
    },
    configSanitized: {
      ...safeConfig,
      hasGeminiKey: Boolean(geminiApiKey.trim()),
      hasOpenaiKey: Boolean(openaiApiKey.trim()),
    },
    lastDetection,
    uiState,
    recentLogs: [...recentLogs],
  };

  const reportJsonPath = path.join(reportDir, 'report.json');
  const summaryPath = path.join(reportDir, 'summary.txt');
  fs.writeFileSync(reportJsonPath, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  fs.writeFileSync(summaryPath, buildReadableSummary(payload), 'utf-8');

  appendDiagnosticLog('info', `Saved bug report snapshot ${id} (${screenshotPaths.length} screenshots)`);

  return {
    id,
    timestamp: payload.timestamp,
    reportDir,
    screenshotPaths,
    reportJsonPath,
    summaryPath,
    message: `已記錄 Bug 快照（${id}），包含 ${screenshotPaths.length} 張截圖與完整辨識／陣容診斷 Log。`,
  };
}

export function tagExistingBugReport(
  reportDir: string,
  category: string,
  note?: string
): boolean {
  try {
    const root = path.resolve(getBugReportsRootDir());
    const resolved = path.resolve(reportDir);
    if (!resolved.startsWith(root)) return false;
    const jsonPath = path.join(resolved, 'report.json');
    if (!fs.existsSync(jsonPath)) return false;
    const data = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as Record<string, unknown>;
    const uiState = (data.uiState || {}) as BugReportUiSnapshot;
    uiState.category = category;
    if (note !== undefined) uiState.note = note;
    data.uiState = uiState;
    fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
    fs.writeFileSync(path.join(resolved, 'summary.txt'), buildReadableSummary(data), 'utf-8');
    return true;
  } catch {
    return false;
  }
}

export async function openBugReportsFolder(specificDir?: string): Promise<string> {
  const root = getBugReportsRootDir();
  fs.mkdirSync(root, { recursive: true });
  const target = specificDir && fs.existsSync(specificDir) ? specificDir : root;
  await shell.openPath(target);
  return target;
}

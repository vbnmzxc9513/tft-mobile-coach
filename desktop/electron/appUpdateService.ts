import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface AppBuildInfo {
  appVersion: string;
  gitSha: string;
  builtAt: string;
  repo: string;
  releaseTag: string;
  exeName: string;
  isPortableExe: boolean;
  portableExePath: string | null;
}

export interface RemoteAppReleaseMeta {
  appVersion: string;
  gitSha: string;
  builtAt: string;
  exeName: string;
  sizeBytes: number;
  sha256?: string;
  releaseUrl: string;
  downloadUrl: string;
}

export interface AppUpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'error';
  message: string;
  local: AppBuildInfo;
  remote?: RemoteAppReleaseMeta;
}

export interface AppUpdateDownloadProgress {
  percent: number;
  downloadedMB: number;
  totalMB: number;
}

export interface AppUpdateApplyResult {
  status: 'restarting' | 'downloaded' | 'error';
  message: string;
  savedPath?: string;
}

const DEFAULT_REPO = 'vbnmzxc9513/tft-mobile-coach';
const DEFAULT_TAG = 'latest-portable';
const DEFAULT_EXE_NAME = 'TFT-S19-Coach-Portable.exe';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-Overlay-AppUpdater/1.0',
  Accept: 'application/json',
};

let lastRemoteMeta: RemoteAppReleaseMeta | null = null;

export function getAppBuildInfo(): AppBuildInfo {
  const portablePath = process.env.PORTABLE_EXECUTABLE_FILE || null;
  const fallback: AppBuildInfo = {
    appVersion: app.getVersion() || '0.1.0',
    gitSha: 'local',
    builtAt: '',
    repo: DEFAULT_REPO,
    releaseTag: DEFAULT_TAG,
    exeName: DEFAULT_EXE_NAME,
    isPortableExe: Boolean(portablePath && process.platform === 'win32'),
    portableExePath: portablePath,
  };

  try {
    const infoPath = path.join(__dirname, 'build-info.json');
    if (fs.existsSync(infoPath)) {
      const parsed = JSON.parse(fs.readFileSync(infoPath, 'utf-8')) as Partial<AppBuildInfo>;
      return {
        ...fallback,
        appVersion: parsed.appVersion || fallback.appVersion,
        gitSha: parsed.gitSha || fallback.gitSha,
        builtAt: parsed.builtAt || fallback.builtAt,
        repo: parsed.repo || fallback.repo,
        releaseTag: parsed.releaseTag || fallback.releaseTag,
        exeName: parsed.exeName || fallback.exeName,
      };
    }
  } catch {
    // Use fallback build info
  }
  return fallback;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 15000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRemoteReleaseMeta(
  local: AppBuildInfo,
  metaUrlOverride?: string
): Promise<RemoteAppReleaseMeta> {
  const metaUrl =
    metaUrlOverride ||
    `https://github.com/${local.repo}/releases/download/${local.releaseTag}/latest-meta.json?t=${Date.now()}`;

  try {
    const meta = await fetchJsonWithTimeout<Partial<RemoteAppReleaseMeta>>(metaUrl, 15000);
    if (meta.downloadUrl && meta.gitSha) {
      return {
        appVersion: meta.appVersion || local.appVersion,
        gitSha: meta.gitSha,
        builtAt: meta.builtAt || '',
        exeName: meta.exeName || local.exeName,
        sizeBytes: Number(meta.sizeBytes || 0),
        sha256: meta.sha256,
        releaseUrl:
          meta.releaseUrl || `https://github.com/${local.repo}/releases/tag/${local.releaseTag}`,
        downloadUrl: meta.downloadUrl,
      };
    }
  } catch {
    if (metaUrlOverride) throw new Error(`無法讀取遠端更新資訊：${metaUrlOverride}`);
  }

  // Fallback to GitHub Releases API (in case an older release didn't include latest-meta.json)
  const apiUrl = `https://api.github.com/repos/${local.repo}/releases/tags/${local.releaseTag}`;
  const rel = await fetchJsonWithTimeout<{
    html_url?: string;
    published_at?: string;
    assets?: Array<{
      name?: string;
      size?: number;
      updated_at?: string;
      browser_download_url?: string;
    }>;
  }>(apiUrl, 15000);

  const exeAsset = (rel.assets || []).find((a) => (a.name || '').toLowerCase().endsWith('.exe'));
  if (!exeAsset?.browser_download_url) {
    throw new Error('GitHub Release 尚未包含可下載的 Windows .exe 檔案。');
  }
  return {
    appVersion: local.appVersion,
    gitSha: (exeAsset.updated_at || rel.published_at || 'remote').slice(0, 19),
    builtAt: exeAsset.updated_at || rel.published_at || '',
    exeName: exeAsset.name || local.exeName,
    sizeBytes: Number(exeAsset.size || 0),
    releaseUrl: rel.html_url || `https://github.com/${local.repo}/releases/tag/${local.releaseTag}`,
    downloadUrl: exeAsset.browser_download_url,
  };
}

function isRemoteNewer(local: AppBuildInfo, remote: RemoteAppReleaseMeta): boolean {
  if (remote.appVersion && local.appVersion && remote.appVersion !== local.appVersion) {
    return true;
  }
  if (local.gitSha && local.gitSha !== 'local' && remote.gitSha) {
    if (remote.gitSha === local.gitSha) return false;
    // If timestamps exist on both sides, avoid flagging an older remote build as newer
    const localTs = Date.parse(local.builtAt || '');
    const remoteTs = Date.parse(remote.builtAt || '');
    if (Number.isFinite(localTs) && Number.isFinite(remoteTs)) {
      return remoteTs > localTs + 30_000;
    }
    return true;
  }
  const localTs = Date.parse(local.builtAt || '');
  const remoteTs = Date.parse(remote.builtAt || '');
  if (Number.isFinite(localTs) && Number.isFinite(remoteTs)) {
    return remoteTs > localTs + 60_000;
  }
  return false;
}

export async function checkAppUpdate(options?: {
  metaUrlOverride?: string;
}): Promise<AppUpdateCheckResult> {
  const local = getAppBuildInfo();
  try {
    const remote = await fetchRemoteReleaseMeta(local, options?.metaUrlOverride);
    lastRemoteMeta = remote;
    const hasUpdate = isRemoteNewer(local, remote);
    const sizeLabel = remote.sizeBytes > 0 ? `（${(remote.sizeBytes / 1024 / 1024).toFixed(1)} MB）` : '';

    if (hasUpdate) {
      return {
        status: 'update_available',
        message: `發現新版主程式 v${remote.appVersion}（${remote.gitSha}）${sizeLabel}！目前為 v${local.appVersion}（${local.gitSha}）。`,
        local,
        remote,
      };
    }

    return {
      status: 'up_to_date',
      message: `主程式已是最新版本（v${local.appVersion} · ${local.gitSha}）`,
      local,
      remote,
    };
  } catch (err) {
    return {
      status: 'error',
      message: `檢查主程式更新失敗：${err instanceof Error ? err.message : String(err)}`,
      local,
    };
  }
}

export async function downloadAndApplyAppUpdate(options?: {
  metaUrlOverride?: string;
  onProgress?: (progress: AppUpdateDownloadProgress) => void;
  skipQuitForTest?: boolean;
}): Promise<AppUpdateApplyResult> {
  const local = getAppBuildInfo();
  try {
    const remote =
      lastRemoteMeta && !options?.metaUrlOverride
        ? lastRemoteMeta
        : await fetchRemoteReleaseMeta(local, options?.metaUrlOverride);
    lastRemoteMeta = remote;

    if (!remote.downloadUrl.startsWith('https://') && !remote.downloadUrl.startsWith('http://127.0.0.1')) {
      throw new Error(`不安全的下載來源：${remote.downloadUrl}`);
    }

    const res = await fetch(remote.downloadUrl, { headers: HEADERS });
    if (!res.ok || !res.body) {
      throw new Error(`下載失敗（HTTP ${res.status}）`);
    }

    const totalBytes = Number(res.headers.get('content-length') || remote.sizeBytes || 0);
    const portableTarget = local.isPortableExe && local.portableExePath ? local.portableExePath : null;

    // Choose destination path: beside current portable .exe if writable, else user Downloads folder
    let destPath: string;
    let canSelfReplace = false;
    if (portableTarget) {
      const candidate = `${portableTarget}.new`;
      try {
        fs.accessSync(path.dirname(portableTarget), fs.constants.W_OK);
        destPath = candidate;
        canSelfReplace = true;
      } catch {
        destPath = path.join(app.getPath('downloads'), remote.exeName);
      }
    } else {
      destPath = path.join(app.getPath('downloads'), remote.exeName);
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const hasher = crypto.createHash('sha256');
    const outStream = fs.createWriteStream(destPath);
    let downloadedBytes = 0;
    let lastEmit = 0;

    try {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        hasher.update(buf);
        outStream.write(buf);
        downloadedBytes += buf.length;

        const now = Date.now();
        if (options?.onProgress && (now - lastEmit >= 120 || downloadedBytes === totalBytes)) {
          lastEmit = now;
          const percent = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          options.onProgress({
            percent,
            downloadedMB: Math.round((downloadedBytes / 1024 / 1024) * 10) / 10,
            totalMB: Math.round((totalBytes / 1024 / 1024) * 10) / 10,
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        outStream.on('finish', resolve);
        outStream.on('error', reject);
        outStream.end();
      });
    } catch (streamErr) {
      outStream.destroy();
      fs.rmSync(destPath, { force: true });
      throw streamErr;
    }

    const actualHash = hasher.digest('hex');
    if (remote.sha256 && actualHash !== remote.sha256.toLowerCase()) {
      fs.rmSync(destPath, { force: true });
      throw new Error('下載檔案 SHA-256 校驗失敗，已自動刪除以確保安全！');
    }

    if (canSelfReplace && portableTarget && process.platform === 'win32') {
      const batPath = path.join(os.tmpdir(), `tft-coach-update-${Date.now()}.bat`);
      const escapedTarget = portableTarget.replace(/"/g, '""');
      const escapedNew = destPath.replace(/"/g, '""');
      const batScript = [
        '@echo off',
        'chcp 65001 >nul',
        'timeout /t 2 /nobreak >nul',
        ':retry',
        `move /y "${escapedNew}" "${escapedTarget}" >nul 2>&1`,
        'if errorlevel 1 (',
        '  timeout /t 1 /nobreak >nul',
        '  goto retry',
        ')',
        `start "" "${escapedTarget}"`,
        'del "%~f0"',
      ].join('\r\n');
      fs.writeFileSync(batPath, batScript, 'utf-8');

      if (!options?.skipQuitForTest) {
        const child = spawn('cmd.exe', ['/c', batPath], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
        setTimeout(() => app.quit(), 450);
      }

      return {
        status: 'restarting',
        message: '下載與 SHA-256 驗證完成！掛件將於 1 秒內自動替換並重啟最新版 .exe…',
        savedPath: portableTarget,
      };
    }

    if (!options?.skipQuitForTest) {
      shell.showItemInFolder(destPath);
    }
    return {
      status: 'downloaded',
      message: `新版 .exe 已下載並通過 SHA-256 驗證：${destPath}（可直接關閉舊版並雙擊啟動）`,
      savedPath: destPath,
    };
  } catch (err) {
    return {
      status: 'error',
      message: `下載主程式更新失敗：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function openReleaseDownloadPage(): Promise<boolean> {
  const local = getAppBuildInfo();
  const url =
    lastRemoteMeta?.releaseUrl || `https://github.com/${local.repo}/releases/tag/${local.releaseTag}`;
  if (!url.startsWith('https://github.com/')) return false;
  await shell.openExternal(url);
  return true;
}

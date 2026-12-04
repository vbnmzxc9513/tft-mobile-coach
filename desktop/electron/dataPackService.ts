import { app } from 'electron';
import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_DATA_PACK_BASE_URL, loadConfig } from './configStore';
import { clearLiveStatsCache } from './liveStatsService';
import {
  clearS19Cache,
  DataPackManifest,
  DataPackStatus,
  getActiveDataPackStatus,
  getHotDataPackDir,
  loadS19Bundle,
} from './s19Data';
import { localVisionMatcher } from './visionEngine';

export interface DataPackUpdateResult {
  status: 'updated' | 'up_to_date' | 'error';
  message: string;
  pack: DataPackStatus;
  remotePackVersion?: string;
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-Overlay-Updater/1.0',
  Accept: 'application/json',
};

async function fetchBufferWithTimeout(url: string, timeoutMs = 20000): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${url})`);
    const arrayBuf = await res.arrayBuffer();
    return Buffer.from(arrayBuf);
  } finally {
    clearTimeout(timer);
  }
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export async function checkAndUpdateDataPack(options?: {
  force?: boolean;
  baseUrlOverride?: string;
}): Promise<DataPackUpdateResult> {
  const cfg = loadConfig();
  const baseUrl = (options?.baseUrlOverride || cfg.dataPackBaseUrl || DEFAULT_DATA_PACK_BASE_URL).replace(/\/+$/, '');
  const currentStatus = getActiveDataPackStatus();

  try {
    const manifestUrl = `${baseUrl}/current.json?t=${Date.now()}`;
    const manifestBuf = await fetchBufferWithTimeout(manifestUrl, 15000);
    const remoteManifest = JSON.parse(manifestBuf.toString('utf-8')) as DataPackManifest;

    if (!remoteManifest.rules || !remoteManifest.catalog || !remoteManifest.comps) {
      throw new Error('遠端 current.json 缺少必要欄位（rules/catalog/comps）。');
    }

    const remotePackVersion =
      remoteManifest.pack_version || `${remoteManifest.patch}-${remoteManifest.checked_on}`;

    const current = loadS19Bundle().current;
    if ((remoteManifest.updated_at || remoteManifest.checked_on) < (current.updated_at || current.checked_on) ||
        (!options?.force && isDeepStrictEqual(remoteManifest, current))) {
      return {
        status: 'up_to_date',
        message: `已是最新資料包（${currentStatus.packVersion} · DDragon ${remoteManifest.data_dragon_build || currentStatus.dataDragonBuild}）`,
        pack: currentStatus,
        remotePackVersion,
      };
    }

    // Files to download atomically into staging folder
    const requiredFiles = [
      remoteManifest.rules,
      remoteManifest.catalog,
      remoteManifest.comps,
      remoteManifest.live_stats || `${remoteManifest.patch}-live-stats.json`,
      remoteManifest.fingerprints || `${remoteManifest.patch}-fingerprints.json`,
      remoteManifest.vision_config || '',
    ];
    const uniqueFiles = [...new Set(requiredFiles.filter(Boolean))];

    const stagingDir = path.join(app.getPath('userData'), `data-pack-staging-${Date.now()}`);
    fs.mkdirSync(stagingDir, { recursive: true });

    try {
      // Download, validate JSON syntax & SHA-256 checksums before touching active pack
      for (const relFile of uniqueFiles) {
        if (relFile.includes('..') || path.isAbsolute(relFile)) {
          throw new Error(`不安全的資料包路徑：${relFile}`);
        }
        const fileBuf = await fetchBufferWithTimeout(`${baseUrl}/${relFile}?t=${Date.now()}`, 25000);
        const expectedHash = remoteManifest.sha256?.[relFile];
        if (expectedHash && sha256Hex(fileBuf) !== expectedHash) {
          throw new Error(`SHA-256 校驗失敗：${relFile}`);
        }
        // Verify valid JSON
        JSON.parse(fileBuf.toString('utf-8'));

        const outFile = path.join(stagingDir, relFile);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, fileBuf);
      }

      // Write remote current.json into staging
      fs.writeFileSync(path.join(stagingDir, 'current.json'), manifestBuf);

      // Swap staging directory into live hot data-pack directory
      const targetDir = getHotDataPackDir();
      const backupDir = `${targetDir}-prev-${Date.now()}`;
      if (fs.existsSync(targetDir)) {
        fs.renameSync(targetDir, backupDir);
      }
      try {
        fs.renameSync(stagingDir, targetDir);
      } catch (swapErr) {
        if (fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
          fs.renameSync(backupDir, targetDir);
        }
        throw swapErr;
      }
      if (fs.existsSync(backupDir)) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
    } finally {
      if (fs.existsSync(stagingDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }

    // Flush caches and hot-reload visual fingerprints without restarting Electron
    clearS19Cache();
    clearLiveStatsCache();
    localVisionMatcher.reloadFingerprints();

    const updatedPack = getActiveDataPackStatus();
    return {
      status: 'updated',
      message: `已熱更新至資料包 ${updatedPack.packVersion}（Set ${updatedPack.set} · ${updatedPack.livePatch} · DDragon ${updatedPack.dataDragonBuild}），免重啟立即生效！`,
      pack: updatedPack,
      remotePackVersion,
    };
  } catch (err) {
    return {
      status: 'error',
      message: `檢查資料包更新失敗：${err instanceof Error ? err.message : String(err)}`,
      pack: currentStatus,
    };
  }
}

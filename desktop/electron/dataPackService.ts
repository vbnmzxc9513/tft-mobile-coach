import { app } from 'electron';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_DATA_PACK_BASE_URL, loadConfig } from './configStore';
import { clearLiveStatsCache } from './liveStatsService';
import {
  listValidatedPackFiles,
  parseManifestTimestamp,
  parsePackManifest,
  validatePackDir,
  verifyPackFileBytes,
} from './packManifest';
import {
  clearS19Cache,
  DataPackStatus,
  getActiveDataPackStatus,
  getHotDataPackDir,
  getPreviousDataPackDir,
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

function getLocalUpdatedMs(updatedAt: string): number | null {
  try {
    return parseManifestTimestamp(updatedAt);
  } catch {
    return null;
  }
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
    const remote = parsePackManifest(manifestBuf);
    const remotePackVersion = remote.version;

    const current = loadS19Bundle().current;
    const currentSet = Number(current.set) || currentStatus.set;
    if (remote.set !== null && currentSet > 0 && remote.set < currentSet) {
      return {
        status: 'error',
        message: `拒絕降級資料包：遠端為 Set ${remote.set}，低於目前 Set ${currentSet}`,
        pack: currentStatus,
        remotePackVersion,
      };
    }

    const localUpdatedMs = getLocalUpdatedMs(currentStatus.updatedAt);
    const isCrossSetUpgrade = remote.set !== null && currentSet > 0 && remote.set > currentSet;
    const isOlderThanLocal = !isCrossSetUpgrade && localUpdatedMs !== null && remote.updatedMs < localUpdatedMs;
    const isSameAndHealthy =
      !options?.force &&
      !currentStatus.hotPackError &&
      isDeepStrictEqual(remote.manifest, current);

    if (isOlderThanLocal || isSameAndHealthy) {
      return {
        status: 'up_to_date',
        message: `已是最新資料包（${currentStatus.packVersion} · DDragon ${remote.manifest.data_dragon_build || currentStatus.dataDragonBuild}）`,
        pack: currentStatus,
        remotePackVersion,
      };
    }

    const uniqueFiles = listValidatedPackFiles(remote);
    const stagingDir = path.join(app.getPath('userData'), `data-pack-staging-${Date.now()}`);
    fs.mkdirSync(stagingDir, { recursive: true });

    let updatedPack: DataPackStatus;
    try {
      // Download, strictly verify SHA-256 checksum & JSON syntax before touching active pack
      for (const relFile of uniqueFiles) {
        const fileBuf = await fetchBufferWithTimeout(`${baseUrl}/${relFile}?t=${Date.now()}`, 25000);
        verifyPackFileBytes(remote, relFile, fileBuf);
        JSON.parse(fileBuf.toString('utf-8'));

        const outFile = path.join(stagingDir, relFile);
        fs.writeFileSync(outFile, fileBuf);
      }

      // Write remote current.json into staging and validate full cross-file set/reference consistency
      fs.writeFileSync(path.join(stagingDir, 'current.json'), manifestBuf);
      validatePackDir(stagingDir);

      // Swap staging directory into live hot data-pack directory with crash-recoverable backup
      const targetDir = getHotDataPackDir();
      const previousDir = getPreviousDataPackDir();
      if (fs.existsSync(previousDir)) {
        fs.rmSync(previousDir, { recursive: true, force: true });
      }
      if (fs.existsSync(targetDir)) {
        fs.renameSync(targetDir, previousDir);
      }
      try {
        fs.renameSync(stagingDir, targetDir);
        // Flush caches and verify the newly activated pack before discarding backup
        clearS19Cache();
        clearLiveStatsCache();
        loadS19Bundle();
        updatedPack = getActiveDataPackStatus();
        if (updatedPack.hotPackError) {
          throw new Error(updatedPack.hotPackError);
        }
        localVisionMatcher.reloadFingerprints();
      } catch (swapErr) {
        if (fs.existsSync(targetDir)) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
        if (fs.existsSync(previousDir)) {
          fs.renameSync(previousDir, targetDir);
        }
        clearS19Cache();
        clearLiveStatsCache();
        localVisionMatcher.reloadFingerprints();
        throw swapErr;
      }
      if (fs.existsSync(previousDir)) {
        fs.rmSync(previousDir, { recursive: true, force: true });
      }
    } finally {
      if (fs.existsSync(stagingDir)) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      }
    }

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

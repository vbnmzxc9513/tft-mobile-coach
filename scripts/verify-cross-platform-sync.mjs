#!/usr/bin/env node
/**
 * Cross-platform maintainability & contract verifier.
 * Runs in BOTH Windows EXE and Android APK GitHub Actions workflows to catch:
 * 1. RPC channel drift between desktop/src/lib/bridge.ts, desktop/electron/main.ts,
 *    desktop/electron/preload.ts, and android/.../CoachOverlayService.kt
 * 2. Single-source version sync between desktop/package.json and android/app/build.gradle.kts
 * 3. Shared S19/current.json & S19/vision-config.json integrity and SHA-256 checksums
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const errors = [];
const ok = (msg) => console.log(`  ✓ ${msg}`);
const fail = (msg) => {
  errors.push(msg);
  console.error(`  ✗ ${msg}`);
};

function readText(rel) {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf-8');
}

function sha256File(rel) {
  return crypto.createHash('sha256').update(fs.readFileSync(path.join(repoRoot, rel))).digest('hex');
}

console.log('=== Cross-Platform Sync & Contract Verification ===');

// 1. RPC Contract Parity (bridge.ts <-> main.ts <-> preload.ts <-> CoachOverlayService.kt)
const bridgeSrc = readText('desktop/src/lib/bridge.ts');
const mainSrc = readText('desktop/electron/main.ts');
const preloadSrc = readText('desktop/electron/preload.ts');
const androidSvcSrc = readText('android/app/src/main/java/com/tfts19/coach/CoachOverlayService.kt');

const androidRpcChannels = new Set([...bridgeSrc.matchAll(/rpc(?:<[^>]+>)?\(\s*'([^']+)'/g)].map((m) => m[1]));
const preloadChannels = new Set([...preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((m) => m[1]));
const electronHandlers = new Set([...mainSrc.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)].map((m) => m[1]));

// Extract string cases inside CoachOverlayService.kt handleRpc(...)
const handleRpcBlockMatch = androidSvcSrc.match(/private suspend fun handleRpc[\s\S]*?\n    \}/);
const handleRpcBlock = handleRpcBlockMatch ? handleRpcBlockMatch[0] : '';
const androidHandlers = new Set();
for (const line of handleRpcBlock.split('\n')) {
  if (line.includes('->')) {
    const lhs = line.split('->')[0];
    for (const m of lhs.matchAll(/"([a-zA-Z0-9]+:[a-zA-Z0-9]+)"/g)) {
      androidHandlers.add(m[1]);
    }
  }
}

if (androidRpcChannels.size < 20) {
  fail(`Expected >= 20 Android RPC channels in bridge.ts, found ${androidRpcChannels.size}`);
} else {
  ok(`Found ${androidRpcChannels.size} Android RPC channels in bridge.ts`);
}

for (const ch of androidRpcChannels) {
  if (!androidHandlers.has(ch)) {
    fail(`Missing Android handleRpc case in CoachOverlayService.kt for channel: "${ch}"`);
  }
  if (!electronHandlers.has(ch)) {
    fail(`Missing Electron ipcMain.handle in main.ts for channel: "${ch}"`);
  }
}

for (const ch of preloadChannels) {
  if (!electronHandlers.has(ch)) {
    fail(`Missing Electron ipcMain.handle in main.ts for preload channel: "${ch}"`);
  }
}

if (errors.length === 0) {
  ok(`All ${androidRpcChannels.size} cross-platform RPC channels verified across bridge.ts, main.ts, and CoachOverlayService.kt`);
}

// 2. Single-Source Version Check (desktop/package.json -> android/app/build.gradle.kts)
const pkg = JSON.parse(readText('desktop/package.json'));
if (!/^\d+\.\d+\.\d+/.test(pkg.version || '')) {
  fail(`Invalid semver in desktop/package.json: "${pkg.version}"`);
} else {
  ok(`Single-source app version in desktop/package.json: v${pkg.version}`);
}

const gradleSrc = readText('android/app/build.gradle.kts');
if (!gradleSrc.includes('desktop/package.json')) {
  fail('android/app/build.gradle.kts does not read versionName from desktop/package.json');
} else {
  ok('android/app/build.gradle.kts reads versionName dynamically from desktop/package.json');
}

// 3. Shared S19 Data Pack & vision-config.json Check
const manifest = JSON.parse(readText('S19/current.json'));
const visionFile = manifest.vision_config;
if (!visionFile) {
  fail('S19/current.json is missing "vision_config" entry');
} else {
  const visionRel = `S19/${visionFile}`;
  if (!fs.existsSync(path.join(repoRoot, visionRel))) {
    fail(`Missing shared vision config file: ${visionRel}`);
  } else {
    const vcfg = JSON.parse(readText(visionRel));
    if (vcfg.desktop_16x9?.shopSlots?.length !== 5 || vcfg.android_landscape?.shopSlots?.length !== 5) {
      fail(`${visionRel} must define 5 shopSlots for both desktop_16x9 and android_landscape`);
    } else {
      ok(`${visionRel} defines thresholds + 5 desktop_16x9 & 5 android_landscape shopSlots`);
    }
    const benchBoxesValid = [vcfg.desktop_16x9, vcfg.android_landscape].every((layout) =>
      layout?.benchSlots?.length === 9 && layout.benchSlots.every((box) =>
        box.x >= 0 && box.y >= 0 && box.w > 0 && box.h > 0 && box.x + box.w <= 1 && box.y + box.h <= 1));
    if (!benchBoxesValid || vcfg.android_landscape?.traitTextBox?.anchor !== 'left') {
      fail(`${visionRel} must define 9 valid benchSlots per layout and a left-anchored mobile traitTextBox`);
    } else {
      ok(`${visionRel} defines shared bench slots and the mobile trait OCR crop`);
    }
    const expectedHash = manifest.sha256?.[visionFile];
    const actualHash = sha256File(visionRel);
    if (!expectedHash || expectedHash !== actualHash) {
      fail(`SHA-256 mismatch for ${visionRel} in S19/current.json (expected ${expectedHash}, got ${actualHash})`);
    } else {
      ok(`${visionRel} SHA-256 verified against S19/current.json`);
    }
  }
}

if (errors.length > 0) {
  console.error(`\nFAILED with ${errors.length} cross-platform sync error(s).`);
  process.exit(1);
}

console.log('\nALL CROSS-PLATFORM SYNC CHECKS PASSED.');

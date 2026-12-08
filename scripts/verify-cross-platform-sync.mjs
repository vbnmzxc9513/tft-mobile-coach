#!/usr/bin/env node
/**
 * Cross-platform maintainability & contract verifier.
 * Runs in CI, Windows EXE, and Android APK GitHub Actions workflows to catch:
 * 1. RPC channel drift between desktop/src/lib/bridge.ts, desktop/electron/main.ts,
 *    desktop/electron/preload.ts, and android/.../CoachOverlayService.kt
 * 2. Single-source version sync between desktop/package.json and android/app/build.gradle.kts
 * 3. Shared S19/current.json & S19/vision-config.json integrity and SHA-256 checksums
 * 4. Architectural boundary: desktop/src/ must not directly import from desktop/electron/
 * 5. Set-agnostic guard: zero hardcoded DA_*19 IDs in strategy/unlock/stats logic
 * 6. Python (S19/sync_live_stats.py) vs TS (desktop/shared/ruleText.ts & liveStatsService.ts)
 *    activation-profile parity on S19 rules JSON
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// 4. Renderer -> Electron Architectural Boundary Check
// Files under desktop/src/ must import shared pure modules from desktop/shared/, never from desktop/electron/.
const desktopSrcRoot = path.join(repoRoot, 'desktop', 'src');
const desktopElectronRoot = path.join(repoRoot, 'desktop', 'electron');
const sourceExts = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);

function walkSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (entry.isFile() && sourceExts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

function pointsIntoDesktopElectron(filePath, specifier) {
  if (specifier.startsWith('.')) {
    const resolved = path.resolve(path.dirname(filePath), specifier);
    const rel = path.relative(desktopElectronRoot.toLowerCase(), resolved.toLowerCase());
    const isParent = rel === '..' || rel.startsWith(`..${path.sep}`);
    return rel === '' || (!isParent && !path.isAbsolute(rel));
  }
  return (
    specifier === 'electron' ||
    specifier.startsWith('electron/') ||
    /(^|\/)desktop\/electron(\/|$)/i.test(specifier)
  );
}

const importPatterns = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

const rendererFiles = walkSourceFiles(desktopSrcRoot);
const boundaryViolations = [];

for (const filePath of rendererFiles) {
  const code = stripComments(fs.readFileSync(filePath, 'utf-8'));
  const relFile = path.relative(repoRoot, filePath).replaceAll('\\', '/');
  const seen = new Set();
  for (const pattern of importPatterns) {
    for (const match of code.matchAll(pattern)) {
      const specifier = match[1];
      if (pointsIntoDesktopElectron(filePath, specifier) && !seen.has(specifier)) {
        seen.add(specifier);
        boundaryViolations.push(`${relFile} imports "${specifier}"`);
      }
    }
  }
}

if (boundaryViolations.length > 0) {
  for (const violation of boundaryViolations) {
    fail(`Renderer->Electron boundary violation: ${violation} (use desktop/shared/ instead)`);
  }
} else {
  ok(`Renderer->Electron boundary verified across ${rendererFiles.length} desktop/src/ files (0 desktop/electron/ imports)`);
}

// 5. Set-Agnostic Domain Rules Guard (zero hardcoded DA_*19 IDs in strategy/unlock/stats code)
const setAgnosticTargets = [
  'desktop/shared/compStrategy.ts',
  'desktop/shared/compVariants.ts',
  'desktop/src/lib/unlockState.ts',
  'desktop/src/lib/strategy.ts',
  'desktop/electron/liveStatsService.ts',
  'S19/sync_live_stats.py',
];

function stripCodeComments(src, ext) {
  if (ext === '.py') {
    return src.replace(/(^|\s)#[^\n]*/g, '$1');
  }
  return stripComments(src);
}

const hardcodedSet19IdPattern = /\bDA_[A-Za-z0-9_]*19[A-Za-z0-9_]*\b/g;
const setAgnosticViolations = [];
for (const rel of setAgnosticTargets) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    fail(`Missing set-agnostic guard target: ${rel}`);
    continue;
  }
  const code = stripCodeComments(fs.readFileSync(full, 'utf-8'), path.extname(rel));
  const found = [...new Set([...code.matchAll(hardcodedSet19IdPattern)].map((m) => m[0]))];
  if (found.length > 0) {
    setAgnosticViolations.push(`${rel} contains hardcoded Set 19 ID(s): ${found.join(', ')}`);
  }
}

if (setAgnosticViolations.length > 0) {
  for (const v of setAgnosticViolations) {
    fail(`Set-agnostic guard violation: ${v} (move set-specific IDs into S19/*-rules.json)`);
  }
} else {
  ok(`Set-agnostic guard verified across ${setAgnosticTargets.length} strategy/unlock/stats files (0 hardcoded DA_*19 IDs)`);
}

// 6. Python (S19/sync_live_stats.py) vs TS (desktop/electron/liveStatsService.ts -> desktop/shared/ruleText.ts) Activation-Profile Parity
const rulesFile = manifest.rules || `${manifest.patch}-rules.json`;
const rulesRel = `S19/${rulesFile}`;
if (!fs.existsSync(path.join(repoRoot, rulesRel))) {
  fail(`Missing rules file referenced by S19/current.json: ${rulesRel}`);
} else {
  const expectedRulesHash = manifest.sha256?.[rulesFile];
  const actualRulesHash = sha256File(rulesRel);
  if (!expectedRulesHash || expectedRulesHash !== actualRulesHash) {
    fail(`SHA-256 mismatch for ${rulesRel} in S19/current.json (expected ${expectedRulesHash}, got ${actualRulesHash})`);
  } else {
    ok(`${rulesRel} SHA-256 verified against S19/current.json`);
  }

  const liveStatsSvcSrc = stripComments(readText('desktop/electron/liveStatsService.ts'));
  if (!/\binferActivationProfile\b/.test(liveStatsSvcSrc) || /\bfunction\s+inferActivationProfile\b/.test(liveStatsSvcSrc)) {
    fail('desktop/electron/liveStatsService.ts must import inferActivationProfile from ./ruleText instead of duplicating it');
  } else {
    ok('desktop/electron/liveStatsService.ts delegates activation profiles to shared ruleText.ts');
  }

  const rulesData = JSON.parse(readText(rulesRel));
  const activeRules = { ...rulesData, patch: rulesData.patch || manifest.patch };
  const requiredProfileKeys = ['5', '6', '7', '8', '9'];
  const missingProfileKeys = requiredProfileKeys.filter((k) => {
    const p = activeRules.activation_profiles?.[k];
    return !p || !p.label || !p.stage || !p.how_to_play?.early || !p.how_to_play?.spike || !p.how_to_play?.late || !p.how_to_play?.missed;
  });
  if (missingProfileKeys.length > 0) {
    fail(`${rulesRel} activation_profiles missing required keys/fields: ${missingProfileKeys.join(', ')}`);
  } else {
    const altRules = structuredClone(activeRules);
    altRules.patch = '20.2';
    altRules.experience = { ...(altRules.experience || {}), xp_to_next_level: { ...(altRules.experience?.xp_to_next_level || {}), '7': 72 } };
    altRules.shop = {
      ...(altRules.shop || {}),
      cost_order: [1, 2, 3, 4, 5],
      slot_odds_percent_by_level: { ...(altRules.shop?.slot_odds_percent_by_level || {}), '7': [18, 25, 42, 14, 1] },
    };

    const levellings = ['Lvl 5', 'Lvl 6', 'Lvl 7', 'Fast 8', 'Fast 9', 'Standard', ''];
    const ruleVariants = [
      { name: rulesRel, rules: activeRules },
      { name: 'synthetic-20.2-override', rules: altRules },
    ];

    // Load TS inferActivationProfile from desktop/shared/ruleText.ts (zero-dependency Node stripTypeScriptTypes with fallbacks)
    const ruleTextAbs = path.join(repoRoot, 'desktop', 'shared', 'ruleText.ts');
    async function computeTsProfiles() {
      try {
        const { stripTypeScriptTypes } = await import('node:module');
        if (typeof stripTypeScriptTypes === 'function') {
          const jsCode = stripTypeScriptTypes(fs.readFileSync(ruleTextAbs, 'utf-8'));
          const dataUrl = `data:text/javascript;base64,${Buffer.from(jsCode, 'utf-8').toString('base64')}`;
          const mod = await import(dataUrl);
          return ruleVariants.map(({ rules }) => levellings.map((lv) => mod.inferActivationProfile(lv, rules)));
        }
      } catch {
        // Fall through to direct TS import or child process
      }
      try {
        const mod = await import(pathToFileURL(ruleTextAbs).href);
        return ruleVariants.map(({ rules }) => levellings.map((lv) => mod.inferActivationProfile(lv, rules)));
      } catch {
        const runner = `
          import { inferActivationProfile } from ${JSON.stringify(pathToFileURL(ruleTextAbs).href)};
          const payload = JSON.parse(await new Response(process.stdin).text());
          const out = payload.ruleVariants.map(({ rules }) =>
            payload.levellings.map((lv) => inferActivationProfile(lv, rules))
          );
          process.stdout.write(JSON.stringify(out));
        `;
        const stdout = execFileSync(
          process.execPath,
          ['--experimental-strip-types', '--input-type=module', '-e', runner],
          { input: JSON.stringify({ ruleVariants, levellings }), encoding: 'utf-8' },
        );
        return JSON.parse(stdout);
      }
    }

    function computePyProfiles() {
      const pyScript = [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(path.join(repoRoot, 'S19'))})`,
        'import sync_live_stats',
        'payload = json.loads(sys.stdin.read())',
        'out = [[sync_live_stats.infer_activation_profile(lv, v["rules"]) for lv in payload["levellings"]] for v in payload["ruleVariants"]]',
        'sys.stdout.write(json.dumps(out, ensure_ascii=False))',
      ].join('\n');
      const pyEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
      const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
      let lastErr = null;
      for (const cmd of candidates) {
        try {
          const stdout = execFileSync(cmd, ['-c', pyScript], {
            input: JSON.stringify({ ruleVariants, levellings }),
            encoding: 'utf-8',
            env: pyEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          return JSON.parse(stdout);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('No working python/python3 interpreter found');
    }

    try {
      const tsResults = await computeTsProfiles();
      const pyResults = computePyProfiles();
      let parityMismatches = 0;
      for (let vIdx = 0; vIdx < ruleVariants.length; vIdx += 1) {
        const vName = ruleVariants[vIdx].name;
        for (let lIdx = 0; lIdx < levellings.length; lIdx += 1) {
          const lv = levellings[lIdx];
          const tsJson = JSON.stringify(tsResults[vIdx][lIdx]);
          const pyJson = JSON.stringify(pyResults[vIdx][lIdx]);
          if (tsJson !== pyJson) {
            parityMismatches += 1;
            fail(`Activation-profile parity mismatch (${vName}, levelling="${lv}"):\n    TS: ${tsJson}\n    PY: ${pyJson}`);
          }
        }
      }
      // Verify dynamic placeholders actually expanded in the synthetic override
      const altLv7 = tsResults[1][2];
      const altLv8 = tsResults[1][3];
      if (!altLv7.howToPlay.spike.includes('42%') || !altLv7.howToPlay.late.includes('72 XP') || !altLv8.howToPlay.early.includes('20.2') || !altLv8.howToPlay.early.includes('72 XP')) {
        fail('Activation-profile dynamic placeholder expansion ({xp_to_8}, {reroll_odds}, {patch_prefix}) failed on synthetic 20.2 rules');
      } else if (parityMismatches === 0) {
        ok(`Python (S19/sync_live_stats.py) vs TS (desktop/shared/ruleText.ts) activation-profile parity verified across ${ruleVariants.length * levellings.length} cases (${rulesRel} + dynamic 20.2 override)`);
      }
    } catch (err) {
      fail(`Failed to run Python/TS activation-profile parity check: ${err?.message || err}`);
    }
  }
}

if (errors.length > 0) {
  console.error(`\nFAILED with ${errors.length} cross-platform sync error(s).`);
  process.exit(1);
}

console.log('\nALL CROSS-PLATFORM SYNC CHECKS PASSED.');

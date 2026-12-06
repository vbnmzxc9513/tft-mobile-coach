#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const packFields = {
  catalog: 'catalog',
  rules: 'rules',
  comps: 'comps',
  live_stats: 'live-stats',
  fingerprints: 'fingerprints',
};

function readDataPackAssets(sourceDir) {
  const current = fs.readFileSync(path.join(sourceDir, 'current.json'));
  const manifest = JSON.parse(current);
  if (typeof manifest.patch !== 'string' || !manifest.patch.trim()) {
    throw new Error('Missing data pack patch');
  }

  const files = new Map([['current.json', current]]);
  const names = new Set(['current.json']);
  const hashes = manifest.sha256;
  const fields = Object.entries(packFields).map(([field, suffix]) => [field, `${manifest.patch}-${suffix}.json`]);
  if (Object.hasOwn(manifest, 'vision_config') || (hashes && Object.hasOwn(hashes, 'vision-config.json'))) {
    fields.push(['vision_config', 'vision-config.json']);
  }
  for (const [field, fallback] of fields) {
    const name = Object.hasOwn(manifest, field) ? manifest[field] : fallback;
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(name) ||
        /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(name.split('.')[0]) || names.has(name.toLowerCase())) {
      throw new Error(`Invalid or duplicate data pack filename for ${field}`);
    }
    names.add(name.toLowerCase());
    const expected = hashes && Object.hasOwn(hashes, name) && hashes[name];
    if (typeof expected !== 'string' || !/^[A-Fa-f0-9]{64}$/.test(expected)) {
      throw new Error(`Missing valid data pack SHA-256 for ${name}`);
    }
    const content = fs.readFileSync(path.join(sourceDir, name));
    if (createHash('sha256').update(content).digest('hex') !== expected.toLowerCase()) {
      throw new Error(`Data pack SHA-256 mismatch for ${name}`);
    }
    const payload = JSON.parse(content);
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error(`Data pack file must contain a JSON object: ${name}`);
    }
    files.set(name, content);
  }
  return files;
}

export function syncAssets(repoRoot) {
  const desktopDist = path.join(repoRoot, 'desktop/dist');
  const assetsRoot = path.join(repoRoot, 'android/app/src/main/assets');
  const webTarget = path.join(assetsRoot, 'web');
  const s19Target = path.join(assetsRoot, 'S19');
  if (!fs.existsSync(path.join(desktopDist, 'index.html'))) {
    throw new Error('Missing desktop/dist/index.html. Run `cd desktop && npm run build:renderer` first.');
  }

  const files = readDataPackAssets(path.join(repoRoot, 'S19'));
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop/package.json'), 'utf-8'));
  fs.rmSync(webTarget, { recursive: true, force: true });
  fs.rmSync(s19Target, { recursive: true, force: true });
  fs.mkdirSync(webTarget, { recursive: true });
  fs.mkdirSync(s19Target, { recursive: true });
  fs.cpSync(desktopDist, webTarget, { recursive: true });
  for (const [name, content] of files) {
    fs.writeFileSync(path.join(s19Target, name), content);
  }

  let gitSha = 'dev';
  try {
    gitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString().trim();
  } catch {
    // A checkout is optional for local builds.
  }
  const buildInfo = {
    appVersion: pkg.version || '0.1.0',
    gitSha,
    builtAt: new Date().toISOString(),
    repo: 'vbnmzxc9513/tft-mobile-coach',
    releaseTag: 'latest-android',
    exeName: 'TFT-S19-Coach-Android.apk',
    isPortableExe: false,
    portableExePath: null,
  };
  fs.writeFileSync(path.join(assetsRoot, 'build-info.json'), JSON.stringify(buildInfo, null, 2));
  console.log(`Synced Android assets: web/ + ${files.size} S19 JSON files (v${buildInfo.appVersion} @ ${gitSha})`);
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    syncAssets(path.resolve(path.dirname(scriptPath), '../..'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

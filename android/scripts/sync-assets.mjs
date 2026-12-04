#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const desktopDist = path.join(repoRoot, 'desktop/dist');
const s19Dir = path.join(repoRoot, 'S19');
const assetsRoot = path.join(repoRoot, 'android/app/src/main/assets');
const webTarget = path.join(assetsRoot, 'web');
const s19Target = path.join(assetsRoot, 'S19');

if (!fs.existsSync(path.join(desktopDist, 'index.html'))) {
  console.error('Missing desktop/dist/index.html. Run `cd desktop && npm run build:renderer` first.');
  process.exit(1);
}

fs.rmSync(webTarget, { recursive: true, force: true });
fs.rmSync(s19Target, { recursive: true, force: true });
fs.mkdirSync(webTarget, { recursive: true });
fs.mkdirSync(s19Target, { recursive: true });

fs.cpSync(desktopDist, webTarget, { recursive: true });

const currentJson = JSON.parse(fs.readFileSync(path.join(s19Dir, 'current.json'), 'utf-8'));
const filesToCopy = new Set([
  'current.json',
  currentJson?.catalog || '19.1-catalog.json',
  currentJson?.rules || '19.1-rules.json',
  currentJson?.comps || '19.1-comps.json',
  currentJson?.live_stats || '19.1-live-stats.json',
  currentJson?.fingerprints || '19.1-fingerprints.json',
  currentJson?.vision_config || 'vision-config.json',
]);

for (const name of filesToCopy) {
  const src = path.join(s19Dir, name);
  if (!fs.existsSync(src)) {
    console.error(`Missing required S19 asset file: ${src}`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(s19Target, name));
}

let gitSha = 'dev';
try {
  gitSha = execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim();
} catch {
  // ignore
}

const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'desktop/package.json'), 'utf-8'));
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
console.log(`Synced Android assets: web/ + ${filesToCopy.size} S19 JSON files (v${buildInfo.appVersion} @ ${gitSha})`);

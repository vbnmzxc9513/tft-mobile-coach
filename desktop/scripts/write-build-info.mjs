import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf-8'));

function resolveGitSha() {
  if (process.env.GITHUB_SHA) {
    return process.env.GITHUB_SHA.slice(0, 7);
  }
  try {
    return execSync('git rev-parse --short HEAD', { cwd: desktopDir, encoding: 'utf-8' }).trim();
  } catch {
    return 'local';
  }
}

const buildInfo = {
  appVersion: pkg.version || '0.1.0',
  gitSha: resolveGitSha(),
  builtAt: new Date().toISOString(),
  repo: 'vbnmzxc9513/tft-mobile-coach',
  releaseTag: 'latest-portable',
  exeName: 'TFT-S19-Coach-Portable.exe',
};

const outDir = path.join(desktopDir, 'dist-electron');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'build-info.json'), JSON.stringify(buildInfo, null, 2) + '\n', 'utf-8');
console.log(`Wrote dist-electron/build-info.json (v${buildInfo.appVersion} @ ${buildInfo.gitSha})`);

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { RuleTextRules } from './ruleText';

export interface DataPackManifest {
  set: number;
  set_code?: string;
  lolchess_season?: string;
  metatft_lookup?: string;
  title_zh_tw: string;
  title_en?: string;
  patch: string;
  live_patch?: string;
  data_dragon_build?: string;
  pack_version?: string;
  checked_on: string;
  updated_at?: string;
  rules: string;
  catalog: string;
  comps: string;
  live_stats?: string;
  fingerprints?: string;
  vision_config?: string;
  source_manifest?: string;
  sha256?: Record<string, string>;
}

export interface DataPackStatus {
  source: 'hot_update' | 'bundled';
  set: number;
  setCode: string;
  titleZhTw: string;
  patch: string;
  livePatch: string;
  dataDragonBuild: string;
  packVersion: string;
  updatedAt: string;
  activeDir: string;
}

export interface S19Bundle {
  current: DataPackManifest;
  catalog: {
    set: number;
    patch: string;
    title_zh_tw: string;
    data_dragon_build: string;
    counts: Record<string, unknown>;
    champions: Array<{
      id: string;
      name: string;
      cost: number;
      tier: number;
      icon: string;
      splash: string;
      unlockable: boolean;
      unlock?: {
        required_level: number;
        requires_post_combat: boolean;
        field_in_combat: boolean;
        conditions: Array<{ name: string; description: string; required_value: number }>;
      };
    }>;
    traits: Array<{ id: string; name: string; unique: boolean; image: string }>;
    components: Array<{ id: string; name: string; short_name: string; image: string }>;
    craftable_items: Array<{
      id: string;
      name: string;
      components: string[];
      component_names: string[];
      image: string;
    }>;
    items: Array<{ id: string; name: string; image: string }>;
    augments: Array<{ id: string; name: string; description: string; image: string }>;
    encounters: Array<{ id: string; name: string }>;
  };
  rules: Record<string, unknown> & RuleTextRules;
  comps: {
    set: number;
    patch: string;
    note: string;
    comps: Array<Record<string, unknown>>;
  };
}

export interface VisualFingerprints {
  set: number;
  patch: string;
  data_dragon_build?: string;
  dims: {
    champions: [number, number];
    augments: [number, number];
    items: [number, number];
    traits?: [number, number];
  };
  champions: Record<string, number[]>;
  augments: Record<string, number[]>;
  items: Record<string, number[]>;
  traits?: Record<string, number[]>;
}

export function getHotDataPackDir(): string {
  return path.join(app.getPath('userData'), 'data-pack');
}

export function resolveBundledS19Dir(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'S19'),
    path.resolve(app.getAppPath(), '..', 'S19'),
    path.resolve(__dirname, '..', '..', 'S19'),
    path.resolve(process.cwd(), '..', 'S19'),
    path.resolve(process.cwd(), 'S19'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'current.json'))) {
      return dir;
    }
  }
  throw new Error(`Unable to locate S19/current.json. Checked: ${candidates.join(', ')}`);
}

function isValidDataPackDir(dir: string): boolean {
  try {
    const manifestPath = path.join(dir, 'current.json');
    if (!fs.existsSync(manifestPath)) return false;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Partial<DataPackManifest>;
    if (!manifest.rules || !manifest.catalog || !manifest.comps) return false;
    return (
      fs.existsSync(path.join(dir, manifest.rules)) &&
      fs.existsSync(path.join(dir, manifest.catalog)) &&
      fs.existsSync(path.join(dir, manifest.comps))
    );
  } catch {
    return false;
  }
}

export function resolveS19Dir(): string {
  const hotDir = getHotDataPackDir();
  const bundledDir = resolveBundledS19Dir();
  if (isValidDataPackDir(hotDir)) {
    const bundled = JSON.parse(fs.readFileSync(path.join(bundledDir, 'current.json'), 'utf-8')) as DataPackManifest;
    const hot = JSON.parse(fs.readFileSync(path.join(hotDir, 'current.json'), 'utf-8')) as DataPackManifest;
    if ((hot.updated_at || hot.checked_on) >= (bundled.updated_at || bundled.checked_on)) return hotDir;
  }
  return bundledDir;
}

export interface SharedVisionBox {
  x: number;
  y: number;
  w: number;
  h: number;
  anchor?: "stretch" | "left" | "right" | "center";
}

export interface SharedVisionThresholds {
  shopMinStd?: number;
  shopConfidence?: number;
  augmentMinStd?: number;
  augmentConfidence?: number;
  augmentMinHits?: number;
  itemMinStd?: number;
  itemConfidence?: number;
  traitMinStd?: number;
  traitConfidence?: number;
  digitConfidence?: number;
}

export interface SharedVisionTelemetryBoxes {
  roundBox?: SharedVisionBox;
  roundBoxes?: SharedVisionBox[];
  levelBox?: SharedVisionBox;
  goldBox?: SharedVisionBox;
}

export interface SharedVisionTraitSlot {
  iconBox: SharedVisionBox;
  countBox: SharedVisionBox;
}

export interface SharedVisionLayout {
  targetAspect?: number;
  thresholds?: SharedVisionThresholds;
  shopSlots?: SharedVisionBox[];
  augmentSlots?: SharedVisionBox[];
  itemSlots?: SharedVisionBox[];
  telemetry?: SharedVisionTelemetryBoxes;
  traitSlots?: SharedVisionTraitSlot[];
  traitTextBox?: SharedVisionBox;
  benchSlots?: SharedVisionBox[];
}

export interface SharedVisionConfig {
  schema_version?: number;
  thresholds?: SharedVisionThresholds;
  digitTemplates?: {
    dims: [number, number];
    glyphs: Record<string, number[]>;
  };
  desktop_16x9?: SharedVisionLayout;
  android_landscape?: SharedVisionLayout;
}

let cachedBundle: S19Bundle | null = null;
let cachedFingerprints: VisualFingerprints | null = null;
let cachedVisionConfig: SharedVisionConfig | null = null;
let cachedDir: string | null = null;

export function clearS19Cache(): void {
  cachedBundle = null;
  cachedFingerprints = null;
  cachedVisionConfig = null;
  cachedDir = null;
}

export function loadS19Bundle(): S19Bundle {
  if (cachedBundle) return cachedBundle;
  const s19Dir = resolveS19Dir();
  const current = JSON.parse(fs.readFileSync(path.join(s19Dir, 'current.json'), 'utf-8')) as DataPackManifest;
  const catalog = JSON.parse(fs.readFileSync(path.join(s19Dir, current.catalog), 'utf-8'));
  const rules = JSON.parse(fs.readFileSync(path.join(s19Dir, current.rules), 'utf-8'));
  const comps = JSON.parse(fs.readFileSync(path.join(s19Dir, current.comps), 'utf-8'));
  cachedBundle = { current, catalog, rules, comps };
  cachedDir = s19Dir;
  return cachedBundle;
}

export function getActiveDataPackStatus(): DataPackStatus {
  const bundle = loadS19Bundle();
  const activeDir = cachedDir || resolveS19Dir();
  const hotDir = getHotDataPackDir();
  const c = bundle.current;
  const setNum = Number(c.set) || bundle.catalog.set;
  const patch = c.patch || bundle.catalog.patch;
  return {
    source: path.resolve(activeDir) === path.resolve(hotDir) ? 'hot_update' : 'bundled',
    set: setNum,
    setCode: c.set_code || `TFTSet${setNum}`,
    titleZhTw: c.title_zh_tw || bundle.catalog.title_zh_tw || `Set ${setNum}`,
    patch,
    livePatch: c.live_patch || patch,
    dataDragonBuild: c.data_dragon_build || bundle.catalog.data_dragon_build || 'unknown',
    packVersion: c.pack_version || `${patch}-${c.checked_on}`,
    updatedAt: c.updated_at || c.checked_on || '',
    activeDir,
  };
}

export function loadFingerprints(): VisualFingerprints | null {
  if (cachedFingerprints) return cachedFingerprints;
  const bundle = loadS19Bundle();
  const s19Dir = cachedDir || resolveS19Dir();
  const fpFile = bundle.current.fingerprints || `${bundle.current.patch}-fingerprints.json`;
  const primaryPath = path.join(s19Dir, fpFile);
  const fallbackPath = path.join(resolveBundledS19Dir(), fpFile);
  const targetPath = fs.existsSync(primaryPath) ? primaryPath : fs.existsSync(fallbackPath) ? fallbackPath : null;
  if (!targetPath) return null;
  cachedFingerprints = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as VisualFingerprints;
  return cachedFingerprints;
}

export function loadVisionConfig(): SharedVisionConfig | null {
  if (cachedVisionConfig) return cachedVisionConfig;
  try {
    const bundle = loadS19Bundle();
    const s19Dir = cachedDir || resolveS19Dir();
    const cfgFile = bundle.current.vision_config || 'vision-config.json';
    const primaryPath = path.join(s19Dir, cfgFile);
    const fallbackPath = path.join(resolveBundledS19Dir(), cfgFile);
    const targetPath = fs.existsSync(primaryPath) ? primaryPath : fs.existsSync(fallbackPath) ? fallbackPath : null;
    if (!targetPath) return null;
    cachedVisionConfig = JSON.parse(fs.readFileSync(targetPath, 'utf-8')) as SharedVisionConfig;
    return cachedVisionConfig;
  } catch {
    return null;
  }
}

import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { HeroCarryStrategyRule } from './compStrategy';
import type { ItemCategory } from './itemRecognition';
import type { CompVariantRule } from '../shared/compVariants';
import type { RuleTextRules } from './ruleText';
import {
  isSafePackFilename,
  parsePackManifest,
  validatePackDir,
  verifyPackFileBytes,
  type ValidatedPackManifest,
} from './packManifest';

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
  hotPackError?: string;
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
  rules: Record<string, unknown> & RuleTextRules & {
    set?: number;
    hero_carry_strategies?: HeroCarryStrategyRule[];
    comp_variants?: CompVariantRule[];
    unlock_rules?: {
      deadlines?: Array<{
        champion_id: string;
        condition_name: string;
        before_round: string;
        label_zh_tw: string;
        reminder_zh_tw: string;
      }>;
      exclusive_pairs?: Array<{
        champion_ids: [string, string];
        display_prefixes?: Record<string, string>;
      }>;
    };
  };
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
  item_categories?: Record<string, ItemCategory>;
  traits?: Record<string, number[]>;
}

export function getHotDataPackDir(): string {
  return path.join(app.getPath('userData'), 'data-pack');
}

export function getPreviousDataPackDir(): string {
  return path.join(app.getPath('userData'), 'data-pack-prev');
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

interface ResolvedActivePack {
  dir: string;
  source: 'hot_update' | 'bundled';
  manifest: DataPackManifest;
  validated: ValidatedPackManifest | null;
  fileBuffers: Record<string, Buffer> | null;
  hotPackError?: string;
}

function readBundledPack(bundledDir: string): ResolvedActivePack {
  const raw = fs.readFileSync(path.join(bundledDir, 'current.json'), 'utf-8');
  try {
    const validated = parsePackManifest(raw);
    return {
      dir: bundledDir,
      source: 'bundled',
      manifest: validated.manifest,
      validated,
      fileBuffers: null,
    };
  } catch {
    const manifest = JSON.parse(raw) as DataPackManifest;
    return {
      dir: bundledDir,
      source: 'bundled',
      manifest,
      validated: null,
      fileBuffers: null,
    };
  }
}

function resolveActivePack(): ResolvedActivePack {
  const bundledDir = resolveBundledS19Dir();
  const bundled = readBundledPack(bundledDir);
  const hotDir = getHotDataPackDir();
  const previousDir = getPreviousDataPackDir();

  try {
    if (!fs.existsSync(hotDir) && fs.existsSync(previousDir)) {
      fs.renameSync(previousDir, hotDir);
    }
    if (!fs.existsSync(hotDir)) {
      return bundled;
    }

    const { validated, fileBuffers } = validatePackDir(hotDir);
    if (bundled.validated) {
      if (
        validated.set !== null &&
        bundled.validated.set !== null &&
        validated.set < bundled.validated.set
      ) {
        return bundled;
      }
      const sameOrUnknownSet =
        validated.set === null ||
        bundled.validated.set === null ||
        validated.set === bundled.validated.set;
      if (sameOrUnknownSet && validated.updatedMs < bundled.validated.updatedMs) {
        return bundled;
      }
    }

    return {
      dir: hotDir,
      source: 'hot_update',
      manifest: validated.manifest,
      validated,
      fileBuffers,
    };
  } catch (err) {
    const hotPackError = err instanceof Error ? err.message : String(err);
    return { ...bundled, hotPackError };
  }
}

export function resolveS19Dir(): string {
  return resolveActivePack().dir;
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
  emblemItemConfidence?: number;
  artifactItemConfidence?: number;
  specialItemMinMargin?: number;
  specialItemLowConfidenceFloor?: number;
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
let cachedPack: ResolvedActivePack | null = null;
let cachedFingerprints: VisualFingerprints | null | undefined = undefined;
let cachedVisionConfig: SharedVisionConfig | null | undefined = undefined;

export function clearS19Cache(): void {
  cachedBundle = null;
  cachedPack = null;
  cachedFingerprints = undefined;
  cachedVisionConfig = undefined;
}

function getCachedActivePack(): ResolvedActivePack {
  if (!cachedPack) {
    cachedPack = resolveActivePack();
  }
  return cachedPack;
}

function readPackJson<T>(pack: ResolvedActivePack, filename: string): T {
  if (!isSafePackFilename(filename)) {
    throw new Error(`無效的資料包檔名：${filename}`);
  }
  const buffered = pack.fileBuffers?.[filename];
  if (buffered) {
    return JSON.parse(buffered.toString('utf-8')) as T;
  }
  const buf = fs.readFileSync(path.join(pack.dir, filename));
  if (pack.validated) {
    verifyPackFileBytes(pack.validated, filename, buf);
  }
  return JSON.parse(buf.toString('utf-8')) as T;
}

export function loadS19Bundle(): S19Bundle {
  if (cachedBundle) return cachedBundle;
  const pack = getCachedActivePack();
  const current = pack.manifest;
  const catalogFile = pack.validated?.files.catalog ?? current.catalog;
  const rulesFile = pack.validated?.files.rules ?? current.rules;
  const compsFile = pack.validated?.files.comps ?? current.comps;
  const catalog = readPackJson<S19Bundle['catalog']>(pack, catalogFile);
  const rules = readPackJson<S19Bundle['rules']>(pack, rulesFile);
  const comps = readPackJson<S19Bundle['comps']>(pack, compsFile);
  cachedBundle = { current, catalog, rules, comps };
  return cachedBundle;
}

export function getActiveDataPackStatus(): DataPackStatus {
  const bundle = loadS19Bundle();
  const pack = getCachedActivePack();
  const c = bundle.current;
  const setNum = Number(c.set) || bundle.catalog.set;
  const patch = c.patch || bundle.catalog.patch;
  const status: DataPackStatus = {
    source: pack.source,
    set: setNum,
    setCode: c.set_code || `TFTSet${setNum}`,
    titleZhTw: c.title_zh_tw || bundle.catalog.title_zh_tw || `Set ${setNum}`,
    patch,
    livePatch: c.live_patch || patch,
    dataDragonBuild: c.data_dragon_build || bundle.catalog.data_dragon_build || 'unknown',
    packVersion: c.pack_version || `${patch}-${c.checked_on}`,
    updatedAt: c.updated_at || c.checked_on || '',
    activeDir: pack.dir,
  };
  if (pack.hotPackError) {
    status.hotPackError = pack.hotPackError;
  }
  return status;
}

export function loadFingerprints(): VisualFingerprints | null {
  if (cachedFingerprints !== undefined) return cachedFingerprints;
  try {
    loadS19Bundle();
    const pack = getCachedActivePack();
    const fpFile = pack.validated?.files.fingerprints
      ?? pack.manifest.fingerprints
      ?? (pack.manifest.patch ? `${pack.manifest.patch}-fingerprints.json` : '');
    if (!fpFile) {
      cachedFingerprints = null;
      return null;
    }
    const targetPath = path.join(pack.dir, fpFile);
    if (!pack.fileBuffers?.[fpFile] && !fs.existsSync(targetPath)) {
      cachedFingerprints = null;
      return null;
    }
    const loaded = readPackJson<VisualFingerprints>(pack, fpFile);
    if (
      typeof loaded.set === 'number' &&
      typeof pack.manifest.set === 'number' &&
      loaded.set !== pack.manifest.set
    ) {
      cachedFingerprints = null;
      return null;
    }
    cachedFingerprints = loaded;
    return cachedFingerprints;
  } catch {
    cachedFingerprints = null;
    return null;
  }
}

export function loadVisionConfig(): SharedVisionConfig | null {
  if (cachedVisionConfig !== undefined) return cachedVisionConfig;
  try {
    loadS19Bundle();
    const pack = getCachedActivePack();
    const cfgFile = pack.validated
      ? pack.validated.files.vision_config
      : (pack.manifest.vision_config || 'vision-config.json');
    if (!cfgFile) {
      cachedVisionConfig = null;
      return null;
    }
    const targetPath = path.join(pack.dir, cfgFile);
    if (!pack.fileBuffers?.[cfgFile] && !fs.existsSync(targetPath)) {
      cachedVisionConfig = null;
      return null;
    }
    cachedVisionConfig = readPackJson<SharedVisionConfig>(pack, cfgFile);
    return cachedVisionConfig;
  } catch {
    cachedVisionConfig = null;
    return null;
  }
}

import { desktopCapturer, NativeImage, screen } from 'electron';
import {
  applyManualItemOverrides,
  evaluateItemCandidates,
  inferItemCategory,
  selectPreferredItemDecision,
  type ItemCandidateScore,
  type ItemCategory,
  type ItemFallbackReason,
  type ItemMatchDecision,
  type ItemMatchThresholds,
  type ManualItemOverride,
} from './itemRecognition';
import { scanBenchSlot, shopGlow, classifyShopGlow } from './rosterVision';
import { findShopViewport, maskShopTraitLabels, shopPortraitBox, standaloneShopLayout } from './standaloneShop';
import type { CalibrationRegions } from './calibrationRegions';
import type { HudCalibration } from './configStore';
import type { LiveStatsBundle } from './liveStatsService';
import {
  loadFingerprints,
  loadS19Bundle,
  loadVisionConfig,
  SharedVisionTelemetryBoxes,
  SharedVisionTraitSlot,
  VisualFingerprints,
} from './s19Data';

export interface NormalizedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HudShopScores {
  timestamp: number;
  slots: Array<{ slot: number; championId: string; score: number }>;
}

export interface DetectedShopSlot {
  slot: number;
  box: NormalizedBox;
  empty: boolean;
  championId: string | null;
  name: string | null;
  cost: number | null;
  confidence: number;
  tier: string | null;
  avgPlace: number | null;
  winRate: number | null;
  top4Rate: number | null;
  inPinnedComp: boolean;
  inTransitionPick?: boolean;
  upgradeHighlight?: 'pair' | 'upgrade' | null;
  unlockable: boolean;
}

export interface DetectedAugmentSlot {
  slot: number;
  box: NormalizedBox;
  augmentId: string | null;
  name: string | null;
  rarityLabel: string | null;
  editorialTier: string | null;
  desc: string | null;
  confidence: number;
}

export interface DetectedItemSlot {
  slot: number;
  itemId: string;
  name: string;
  category?: ItemCategory;
  confidence: number;
  tier: string | null;
  avgPlace: number | null;
  winRate: number | null;
  top4Rate: number | null;
  manualOverride?: boolean;
}

export interface DetectedLowConfidenceItemSlot {
  slot: number;
  status: 'unknown';
  category: ItemCategory | 'unknown';
  candidateItemId: string | null;
  candidateName: string | null;
  confidence: number;
  margin: number;
  reason: ItemFallbackReason;
}

export interface DetectedTelemetry {
  round: string | null;
  stageNum: number | null;
  level: number | null;
  gold: number | null;
  hp?: number | null;
  hpConfidence?: number;
  roundConfidence: number;
  levelConfidence: number;
  goldConfidence: number;
}

export interface DetectedTraitSlot {
  slot: number;
  box: NormalizedBox;
  traitId: string;
  name: string;
  count: number | null;
  confidence: number;
}

export interface DetectedBenchSlot {
  slot: number;
  occupied: boolean;
  starLevel: 1 | 2 | 3 | null;
  confidence: number;
}

export interface LiveDetectionFrame {
  captureMode?: 'window' | 'screen';
  calibrationBoxes?: CalibrationRegions;
  hudViewport?: NormalizedBox | null;
  timestamp: number;
  sourceName: string;
  tftWindowFound: boolean;
  scanDurationMs: number;
  shop: DetectedShopSlot[];
  augmentModalActive: boolean;
  augments: DetectedAugmentSlot[];
  items: DetectedItemSlot[];
  lowConfidenceItems?: DetectedLowConfidenceItemSlot[];
  telemetry?: DetectedTelemetry;
  activeTraits?: DetectedTraitSlot[];
  traitPanelVisible?: boolean;
  hiddenTraitCount?: number;
  benchSlots?: DetectedBenchSlot[];
  benchBarVisible?: boolean;
}

// Standard 16:9 TFT normalized ROI coordinates (fallback defaults; overridden by hot-updatable S19/vision-config.json)
const DEFAULT_SHOP_SLOTS: NormalizedBox[] = [
  { x: 0.252, y: 0.861, w: 0.095, h: 0.088 },
  { x: 0.357, y: 0.861, w: 0.095, h: 0.088 },
  { x: 0.462, y: 0.861, w: 0.095, h: 0.088 },
  { x: 0.567, y: 0.861, w: 0.095, h: 0.088 },
  { x: 0.672, y: 0.861, w: 0.095, h: 0.088 },
];

const DEFAULT_AUGMENT_SLOTS: NormalizedBox[] = [
  { x: 0.241, y: 0.278, w: 0.056, h: 0.098 },
  { x: 0.472, y: 0.278, w: 0.056, h: 0.098 },
  { x: 0.703, y: 0.278, w: 0.056, h: 0.098 },
];

const DEFAULT_ITEM_BENCH_SLOTS: NormalizedBox[] = [
  { x: 0.008, y: 0.255, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.305, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.355, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.405, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.455, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.505, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.555, w: 0.024, h: 0.042 },
  { x: 0.008, y: 0.605, w: 0.024, h: 0.042 },
];

const DEFAULT_TELEMETRY_BOXES: SharedVisionTelemetryBoxes = {
  roundBox: { x: 0.415, y: 0.004, w: 0.052, h: 0.028 },
  levelBox: { x: 0.165, y: 0.822, w: 0.036, h: 0.028 },
  goldBox: { x: 0.468, y: 0.818, w: 0.062, h: 0.032 },
};

const DEFAULT_TRAIT_SLOTS: SharedVisionTraitSlot[] = Array.from({ length: 7 }, (_, i) => ({
  iconBox: { x: 0.011, y: Number((0.185 + i * 0.056).toFixed(4)), w: 0.021, h: 0.037 },
  countBox: { x: 0.034, y: Number((0.189 + i * 0.056).toFixed(4)), w: 0.017, h: 0.029 },
}));

interface PrecomputedTemplate {
  id: string;
  zeroMean: Float32Array;
  norm: number;
}

// Match the mobile fallback for a narrow stem with a head extending to the left.
function looksLikeOne(mask: Uint8Array, stride: number, x: number, y: number, w: number, h: number): boolean {
  if (w < 2 || h < 5 || w / h >= 0.52) return false;
  let left = w;
  let right = -1;
  for (let row = Math.floor(h * 0.50); row < Math.floor(h * 0.84); row += 1) {
    let rowLeft = w;
    let rowRight = -1;
    for (let col = 0; col < w; col += 1) {
      if (!mask[(y + row) * stride + x + col]) continue;
      rowLeft = Math.min(rowLeft, col);
      rowRight = col;
    }
    if (rowRight < 0) return false;
    left = Math.min(left, rowLeft);
    right = Math.max(right, rowRight);
  }
  if (left === 0 || right - left + 1 > Math.ceil(w / 2)) return false;
  for (let row = 0; row < Math.floor(h * 0.45); row += 1) {
    for (let col = 0; col < left; col += 1) {
      if (mask[(y + row) * stride + x + col]) return true;
    }
  }
  return false;
}

function upperLeftIsOpen(mask: Uint8Array, stride: number, x: number, y: number, w: number, h: number): boolean {
  const start = Math.floor(h * 0.25);
  const end = Math.floor(h * 0.47);
  const side = Math.max(1, Math.floor(w / 3));
  let left = 0;
  let middleRight = 0;
  for (let row = start; row < end; row += 1) {
    for (let col = 0; col < w; col += 1) {
      const pixel = mask[(y + row) * stride + x + col];
      if (col < side) left += pixel;
      else middleRight += pixel;
    }
  }
  const area = (end - start) * side;
  return area > 0 && left * 10 <= area && middleRight * 3 >= area;
}

class LocalVisionMatcher {
  private champions: PrecomputedTemplate[] = [];
  private standaloneChampions: PrecomputedTemplate[] = [];
  private augments: PrecomputedTemplate[] = [];
  private items: PrecomputedTemplate[] = [];
  private traits: PrecomputedTemplate[] = [];
  private digitTemplates: PrecomputedTemplate[] = [];
  private digitDims: [number, number] = [8, 12];
  private traitNameMap = new Map<string, string>();
  private itemNameMap = new Map<string, string>();
  private itemCategoryMap = new Map<string, ItemCategory>();
  private augmentCatalog = new Map<string, { name: string; description: string }>();
  private dims: VisualFingerprints['dims'] = {
    champions: [12, 7],
    augments: [10, 10],
    items: [10, 10],
    traits: [10, 10],
  };
  private baseShopSlots: NormalizedBox[] = DEFAULT_SHOP_SLOTS;
  private baseAugmentSlots: NormalizedBox[] = DEFAULT_AUGMENT_SLOTS;
  private baseItemSlots: NormalizedBox[] = DEFAULT_ITEM_BENCH_SLOTS;
  private telemetryBoxes: SharedVisionTelemetryBoxes = DEFAULT_TELEMETRY_BOXES;
  private benchSlots: NormalizedBox[] = [];
  private mobileBenchSlots: NormalizedBox[] = [];
  private traitSlots: SharedVisionTraitSlot[] = DEFAULT_TRAIT_SLOTS;
  private thresholds = {
    shopMinStd: 14,
    shopConfidence: 0.62,
    augmentMinStd: 16,
    augmentConfidence: 0.72,
    augmentMinHits: 2,
    itemMinStd: 18,
    itemConfidence: 0.75,
    emblemItemConfidence: 0.8,
    artifactItemConfidence: 0.8,
    specialItemMinMargin: 0.05,
    specialItemLowConfidenceFloor: 0.65,
    traitMinStd: 14,
    traitConfidence: 0.68,
    digitConfidence: 0.62,
  };
  private loaded = false;

  private applySharedVisionConfig(): void {
    const cfg = loadVisionConfig();
    if (!cfg) return;
    const baseThr = cfg.thresholds || {};
    const desk = cfg.desktop_16x9 || {};
    const deskThr = desk.thresholds || {};
    this.thresholds = {
      shopMinStd: deskThr.shopMinStd ?? baseThr.shopMinStd ?? 14,
      shopConfidence: deskThr.shopConfidence ?? baseThr.shopConfidence ?? 0.62,
      augmentMinStd: deskThr.augmentMinStd ?? baseThr.augmentMinStd ?? 16,
      augmentConfidence: deskThr.augmentConfidence ?? baseThr.augmentConfidence ?? 0.72,
      augmentMinHits: deskThr.augmentMinHits ?? baseThr.augmentMinHits ?? 2,
      itemMinStd: deskThr.itemMinStd ?? baseThr.itemMinStd ?? 18,
      itemConfidence: deskThr.itemConfidence ?? baseThr.itemConfidence ?? 0.75,
      emblemItemConfidence: deskThr.emblemItemConfidence ?? baseThr.emblemItemConfidence ?? 0.8,
      artifactItemConfidence: deskThr.artifactItemConfidence ?? baseThr.artifactItemConfidence ?? 0.8,
      specialItemMinMargin: deskThr.specialItemMinMargin ?? baseThr.specialItemMinMargin ?? 0.05,
      specialItemLowConfidenceFloor: deskThr.specialItemLowConfidenceFloor ?? baseThr.specialItemLowConfidenceFloor ?? 0.65,
      traitMinStd: deskThr.traitMinStd ?? baseThr.traitMinStd ?? 14,
      traitConfidence: deskThr.traitConfidence ?? baseThr.traitConfidence ?? 0.68,
      digitConfidence: deskThr.digitConfidence ?? baseThr.digitConfidence ?? 0.62,
    };
    if (desk.shopSlots?.length === 5) this.baseShopSlots = desk.shopSlots;
    if (desk.augmentSlots?.length === 3) this.baseAugmentSlots = desk.augmentSlots;
    if (desk.itemSlots?.length) this.baseItemSlots = desk.itemSlots;
    if (desk.telemetry) this.telemetryBoxes = { ...DEFAULT_TELEMETRY_BOXES, ...desk.telemetry };
    this.benchSlots = desk.benchSlots?.length === 9 ? desk.benchSlots : [];
    this.mobileBenchSlots = cfg.android_landscape?.benchSlots?.length === 9 ? cfg.android_landscape.benchSlots : [];
    if (desk.traitSlots?.length) this.traitSlots = desk.traitSlots;
    if (cfg.digitTemplates?.glyphs) {
      this.digitDims = cfg.digitTemplates.dims || [8, 12];
      this.digitTemplates = this.prepareTemplates(cfg.digitTemplates.glyphs);
    }
  }

  private ensureLoaded(): boolean {
    if (this.loaded) return this.champions.length > 0;
    this.loaded = true;
    this.applySharedVisionConfig();
    try {
      const bundle = loadS19Bundle();
      this.traitNameMap = new Map((bundle.catalog.traits || []).map((t) => [t.id, t.name]));
      this.itemNameMap = new Map((bundle.catalog.items || []).map((item) => [item.id, item.name]));
      this.augmentCatalog = new Map((bundle.catalog.augments || []).map((augment) => [augment.id, augment]));
    } catch {
      this.traitNameMap = new Map();
      this.itemNameMap = new Map();
      this.augmentCatalog.clear();
    }
    const fp = loadFingerprints();
    if (!fp) return false;
    this.dims = fp.dims;
    this.champions = this.prepareTemplates(fp.champions);
    this.standaloneChampions = this.prepareTemplates(Object.fromEntries(Object.entries(fp.champions).map(([id, vec]) =>
      [id, maskShopTraitLabels(vec, this.dims.champions[0], this.dims.champions[1])])));
    this.augments = this.prepareTemplates(fp.augments);
    this.items = this.prepareTemplates(fp.items);
    this.itemCategoryMap = new Map(
      this.items.map((tpl) => [
        tpl.id,
        inferItemCategory(tpl.id, fp.item_categories, this.itemNameMap.get(tpl.id)),
      ]),
    );
    this.traits = fp.traits ? this.prepareTemplates(fp.traits) : [];
    return this.champions.length > 0;
  }

  public reloadFingerprints(): void {
    this.loaded = false;
    this.champions = [];
    this.standaloneChampions = [];
    this.augments = [];
    this.items = [];
    this.itemCategoryMap.clear();
    this.traits = [];
    this.digitTemplates = [];
    this.ensureLoaded();
  }

  private prepareTemplates(map: Record<string, number[]>): PrecomputedTemplate[] {
    const out: PrecomputedTemplate[] = [];
    for (const [id, vec] of Object.entries(map)) {
      const n = vec.length;
      if (n === 0) continue;
      let mean = 0;
      for (let i = 0; i < n; i += 1) mean += vec[i];
      mean /= n;
      const zm = new Float32Array(n);
      let sq = 0;
      for (let i = 0; i < n; i += 1) {
        const v = vec[i] - mean;
        zm[i] = v;
        sq += v * v;
      }
      const norm = Math.sqrt(sq);
      if (norm > 1e-3) {
        out.push({ id, zeroMean: zm, norm });
      }
    }
    return out;
  }

  private extractRgbVector(image: NativeImage, box: NormalizedBox, targetW: number, targetH: number): { vec: Float32Array; stdDev: number } | null {
    const size = image.getSize();
    if (size.width < 320 || size.height < 200) return null;

    const x = Math.max(0, Math.min(size.width - 2, Math.round(box.x * size.width)));
    const y = Math.max(0, Math.min(size.height - 2, Math.round(box.y * size.height)));
    const w = Math.max(2, Math.min(size.width - x, Math.round(box.w * size.width)));
    const h = Math.max(2, Math.min(size.height - y, Math.round(box.h * size.height)));

    const cropped = image.crop({ x, y, width: w, height: h });
    const resized = cropped.resize({ width: targetW, height: targetH, quality: 'good' });
    const bgra = resized.toBitmap(); // Electron returns BGRA 4 bytes/pixel on Windows & Linux
    const pixelCount = targetW * targetH;
    if (bgra.length < pixelCount * 4) return null;

    const rgb = new Float32Array(pixelCount * 3);
    let sum = 0;
    for (let p = 0; p < pixelCount; p += 1) {
      const bIdx = p * 4;
      const rIdx = p * 3;
      const b = bgra[bIdx];
      const g = bgra[bIdx + 1];
      const r = bgra[bIdx + 2];
      rgb[rIdx] = r;
      rgb[rIdx + 1] = g;
      rgb[rIdx + 2] = b;
      sum += r + g + b;
    }
    const mean = sum / rgb.length;
    let varSum = 0;
    for (let i = 0; i < rgb.length; i += 1) {
      const diff = rgb[i] - mean;
      varSum += diff * diff;
    }
    return { vec: rgb, stdDev: Math.sqrt(varSum / rgb.length) };
  }

  private extractGrayVector(image: NativeImage, box: NormalizedBox, targetW: number, targetH: number): { vec: Float32Array; stdDev: number } | null {
    const size = image.getSize();
    if (size.width < 320 || size.height < 200) return null;
    const x = Math.max(0, Math.min(size.width - 2, Math.round(box.x * size.width)));
    const y = Math.max(0, Math.min(size.height - 2, Math.round(box.y * size.height)));
    const w = Math.max(2, Math.min(size.width - x, Math.round(box.w * size.width)));
    const h = Math.max(2, Math.min(size.height - y, Math.round(box.h * size.height)));

    const cropped = image.crop({ x, y, width: w, height: h });
    const resized = cropped.resize({ width: targetW, height: targetH, quality: 'good' });
    const bgra = resized.toBitmap();
    const pixelCount = targetW * targetH;
    if (bgra.length < pixelCount * 4) return null;

    const gray = new Float32Array(pixelCount);
    let sum = 0;
    for (let p = 0; p < pixelCount; p += 1) {
      const bIdx = p * 4;
      const luma = 0.299 * bgra[bIdx + 2] + 0.587 * bgra[bIdx + 1] + 0.114 * bgra[bIdx];
      gray[p] = luma;
      sum += luma;
    }
    const mean = sum / pixelCount;
    let varSum = 0;
    for (let i = 0; i < pixelCount; i += 1) {
      const d = gray[i] - mean;
      varSum += d * d;
    }
    return { vec: gray, stdDev: Math.sqrt(varSum / pixelCount) };
  }

  private matchBest(
    vec: Float32Array,
    templates: PrecomputedTemplate[],
    polarityInvariant = false,
    allowedIds?: Set<string>,
    minimumMargin = 0
  ): { id: string; score: number } | null {
    const n = vec.length;
    let mean = 0;
    for (let i = 0; i < n; i += 1) mean += vec[i];
    mean /= n;

    let sq = 0;
    const zm = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const v = vec[i] - mean;
      zm[i] = v;
      sq += v * v;
    }
    const norm = Math.sqrt(sq);
    if (norm < 1e-3) return null;

    let bestId = '';
    let bestScore = -1;
    let secondScore = -1;
    for (let t = 0; t < templates.length; t += 1) {
      const tpl = templates[t];
      if (tpl.zeroMean.length !== n) continue;
      const logicalId = allowedIds ? tpl.id.split('_')[0] : tpl.id;
      if (allowedIds && !allowedIds.has(logicalId)) continue;
      let dot = 0;
      const tzm = tpl.zeroMean;
      for (let i = 0; i < n; i += 1) {
        dot += zm[i] * tzm[i];
      }
      const rawScore = dot / (norm * tpl.norm);
      const score = polarityInvariant ? Math.abs(rawScore) : rawScore;
      if (score > bestScore) {
        secondScore = bestScore;
        bestScore = score;
        bestId = logicalId;
      } else if (score > secondScore) {
        secondScore = score;
      }
    }
    return bestId && bestScore - secondScore >= minimumMargin ? { id: bestId, score: bestScore } : null;
  }

  public matchItemVector(vec: ArrayLike<number>, standalone = false): ItemMatchDecision {
    if (!this.ensureLoaded() || this.items.length === 0) return { status: 'none' };
    const n = vec.length;
    if (n === 0) return { status: 'none' };
    let mean = 0;
    for (let i = 0; i < n; i += 1) mean += vec[i];
    mean /= n;

    let sq = 0;
    const zm = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const v = vec[i] - mean;
      zm[i] = v;
      sq += v * v;
    }
    const norm = Math.sqrt(sq);
    if (norm < 1e-3) return { status: 'none' };

    const candidates: ItemCandidateScore[] = [];
    for (let t = 0; t < this.items.length; t += 1) {
      const tpl = this.items[t];
      if (tpl.zeroMean.length !== n) continue;
      let dot = 0;
      const tzm = tpl.zeroMean;
      for (let i = 0; i < n; i += 1) {
        dot += zm[i] * tzm[i];
      }
      const score = dot / (norm * tpl.norm);
      const category = this.itemCategoryMap.get(tpl.id) ?? inferItemCategory(tpl.id, undefined, this.itemNameMap.get(tpl.id));
      candidates.push({ id: tpl.id, category, score });
    }

    const thresholds: ItemMatchThresholds = {
      standardConfidence: this.thresholds.itemConfidence,
      emblemConfidence: Math.max(this.thresholds.itemConfidence, this.thresholds.emblemItemConfidence),
      artifactConfidence: Math.max(this.thresholds.itemConfidence, this.thresholds.artifactItemConfidence),
      standardMinMargin: standalone ? 0.035 : 0.02,
      specialMinMargin: this.thresholds.specialItemMinMargin,
      crossCategoryMargin: this.thresholds.specialItemMinMargin,
      lowConfidenceFloor: this.thresholds.specialItemLowConfidenceFloor,
    };
    return evaluateItemCandidates(candidates, thresholds);
  }

  /**
   * Lightweight zero-LLM HUD digit reader (0-9 and '-') using adaptive luminance
   * thresholding + vertical-projection glyph segmentation + 8x12 template NCC.
   */
  public recognizeDigitsFromGrayGrid(
    luma: Float32Array,
    w: number,
    h: number,
    allowedChars: Set<string>,
    ignoreShortNoise = false,
    digitContext?: "round" | "gold",
    thresholdFraction = 0.56,
    minimumConfidence = this.thresholds.digitConfidence
  ): { text: string; confidence: number } | null {
    if (this.digitTemplates.length === 0 || w < 6 || h < 6) return null;
    let minL = 255;
    let maxL = 0;
    for (let i = 0; i < luma.length; i += 1) {
      const v = luma[i];
      if (v < minL) minL = v;
      if (v > maxL) maxL = v;
    }
    const range = maxL - minL;
    if (range < 45) return null;
    const thr = minL + range * thresholdFraction;

    const mask = new Uint8Array(w * h);
    const colCounts = new Uint16Array(w);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (luma[y * w + x] >= thr) {
          mask[y * w + x] = 1;
          colCounts[x] += 1;
        }
      }
    }

    // Segment contiguous horizontal glyph runs
    const runs: Array<{ x0: number; x1: number; y0: number; y1: number }> = [];
    let inRun = false;
    let runStart = 0;
    for (let x = 0; x <= w; x += 1) {
      const active = x < w && colCounts[x] > 0;
      if (active && !inRun) {
        inRun = true;
        runStart = x;
      } else if (!active && inRun) {
        inRun = false;
        const x1 = x - 1;
        const gw = x1 - runStart + 1;
        if (gw >= 1 && gw <= Math.max(4, Math.floor(h * 1.15))) {
          let y0 = h;
          let y1 = -1;
          for (let yy = 0; yy < h; yy += 1) {
            for (let xx = runStart; xx <= x1; xx += 1) {
              if (mask[yy * w + xx]) {
                if (yy < y0) y0 = yy;
                if (yy > y1) y1 = yy;
              }
            }
          }
          const glyphHeight = y1 - y0 + 1;
          if (glyphHeight > 0 && (!ignoreShortNoise || glyphHeight <= h * 0.88)) {
            runs.push({ x0: runStart, x1, y0, y1 });
          }
        }
      }
    }
    if (runs.length === 0) return null;

    const maxGlyphH = Math.max(...runs.map((r) => r.y1 - r.y0 + 1));
    if (maxGlyphH < 4) return null;

    const [tw, th] = this.digitDims;
    const templates = this.digitTemplates.filter((template) => {
      const variant = template.id.split('_')[1];
      return (variant !== 'round' && variant !== 'gold') || variant === digitContext;
    });
    let text = '';
    let confSum = 0;
    for (const r of runs) {
      const gw = r.x1 - r.x0 + 1;
      const gh = r.y1 - r.y0 + 1;
      // Short horizontal dash near vertical middle (e.g. '-' in "3-2")
      if (allowedChars.has('-') && gh * 2.1 < maxGlyphH && gw >= gh) {
        text += '-';
        confSum += 0.9;
        continue;
      }
      if (gh < maxGlyphH * (ignoreShortNoise ? 0.62 : 0.45)) continue;

      const patch = new Float32Array(tw * th);
      const scaledWidth = gw / gh < 0.52 ? Math.max(1, Math.min(tw, Math.round(gw * th / gh))) : tw;
      const offsetX = Math.ceil((tw - scaledWidth) / 2);
      for (let py = 0; py < th; py += 1) {
        const fy = r.y0 + py * (gh - 1) / Math.max(1, th - 1);
        const y0 = Math.floor(fy);
        const y1 = Math.min(r.y1, y0 + 1);
        const wy = fy - y0;
        for (let px = 0; px < scaledWidth; px += 1) {
          const fx = r.x0 + (scaledWidth === 1 ? 0.5 : px / (scaledWidth - 1)) * (gw - 1);
          const x0 = Math.floor(fx);
          const x1 = Math.min(r.x1, x0 + 1);
          const wx = fx - x0;
          const top = luma[y0 * w + x0] * (1 - wx) + luma[y0 * w + x1] * wx;
          const bottom = luma[y1 * w + x0] * (1 - wx) + luma[y1 * w + x1] * wx;
          patch[py * tw + offsetX + px] = (top * (1 - wy) + bottom * wy - minL) * 255 / range;
        }
      }
      let match = this.matchBest(patch, templates, false, allowedChars);
      if (allowedChars.has('1') && (match?.score ?? 0) < 0.82 &&
          (looksLikeOne(mask, w, r.x0, r.y0, gw, gh) ||
            (minimumConfidence < this.thresholds.digitConfidence && digitContext === "round" &&
              gw / gh < 0.46 && gh >= maxGlyphH * 0.8))) {
        match = { id: '1', score: 0.82 };
      }
      if (digitContext === 'gold' && match?.id === '5' && upperLeftIsOpen(mask, w, r.x0, r.y0, gw, gh)) {
        const three = this.matchBest(patch, templates, false, new Set(['3']));
        if (three && three.score >= minimumConfidence && three.score >= match.score - 0.06) match = three;
      }
      if (!match || match.score < minimumConfidence) return null;
      text += match.id;
      confSum += match.score;
    }
    if (!text || text.length > 5) return null;
    return { text, confidence: Math.round((confSum / text.length) * 100) / 100 };
  }

  private recognizeDigitsInBox(
    image: NativeImage,
    box: NormalizedBox | undefined,
    allowedChars: Set<string>,
    ignoreShortNoise = false,
    digitContext?: "round" | "gold",
    desktopHud = false
  ): { text: string; confidence: number } | null {
    if (!box || this.digitTemplates.length === 0) return null;
    const size = image.getSize();
    if (size.width < 320 || size.height < 200) return null;
    const x = Math.max(0, Math.min(size.width - 4, Math.round(box.x * size.width)));
    const y = Math.max(0, Math.min(size.height - 4, Math.round(box.y * size.height)));
    const w = Math.max(4, Math.min(size.width - x, Math.round(box.w * size.width)));
    const h = Math.max(4, Math.min(size.height - y, Math.round(box.h * size.height)));

    const crop = image.crop({ x, y, width: w, height: h });
    const upscale = desktopHud && h < 17 ? 2 : 1;
    const cropped = upscale === 1 ? crop : crop.resize({ width: w * upscale, height: h * upscale, quality: 'good' });
    const bgra = cropped.toBitmap();
    const n = w * h * upscale * upscale;
    if (bgra.length < n * 4) return null;
    const luma = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const bIdx = i * 4;
      luma[i] = 0.299 * bgra[bIdx + 2] + 0.587 * bgra[bIdx + 1] + 0.114 * bgra[bIdx];
    }
    const read = (fraction: number) => this.recognizeDigitsFromGrayGrid(
      luma, w * upscale, h * upscale, allowedChars, ignoreShortNoise, digitContext, fraction,
      desktopHud ? (digitContext === "round" ? 0.50 : 0.55) : this.thresholds.digitConfidence,
    );
    if (!desktopHud) return read(0.56);
    const readings = [0.56, 0.66, 0.73].map(read).filter((result) => result !== null);
    return readings.sort((a, b) => {
      const votes = (text: string) => readings.filter((r) => r.text === text).length;
      return votes(b.text) - votes(a.text) || b.confidence - a.confidence;
    })[0] ?? null;
  }

  public analyzeImage(
    image: NativeImage,
    sourceName: string,
    tftWindowFound: boolean,
    stats: LiveStatsBundle,
    pinnedUnitIds: Set<string>,
    calibration: HudCalibration,
    transitionUnitIds: Set<string> = new Set(),
    includeCalibration = false,
    captureMode: 'window' | 'screen' = 'window',
    manualItemOverrides: readonly ManualItemOverride[] = [],
  ): LiveDetectionFrame {
    const started = Date.now();
    const ready = this.ensureLoaded();
    const imageSize = image.getSize();
    const standalone = ready && (captureMode === 'screen' || isStandaloneTftTitle(sourceName)) && imageSize.width >= 320 && imageSize.height >= 200
      ? standaloneShopLayout({ ...imageSize, data: image.toBitmap() }) : null;
    const calibrationBoxes: CalibrationRegions = {};
    const manual = (captureMode === 'screen' ? calibration.screenRegions : calibration.regions) ?? {};
    const region = (id: string, automatic: NormalizedBox): NormalizedBox => {
      if (includeCalibration) calibrationBoxes[id] = automatic;
      return manual[id] ?? automatic;
    };
    const shopVisible = standalone?.visible ?? true;
    const shopSlots = (standalone?.cards ?? this.baseShopSlots).map((box) => ({
      ...box,
      y: Math.min(0.95, Math.max(0.5, box.y + calibration.shopYOffset)),
    }));
    const shopReadBoxes = shopSlots.map((box, idx) => region(`shop:${idx}`, standalone ? shopPortraitBox(box) : box));
    const autoAugSlots = this.baseAugmentSlots.map((box) => standalone ? standalone.mapViewportBox(box) : box)
      .map((box) => ({
      ...box,
      y: Math.min(0.65, Math.max(0.05, box.y + calibration.augmentYOffset)),
    }));
    const augSlots = autoAugSlots.map((box, idx) => region(`augment:${idx}`, box));
    const autoItemBoxes = standalone?.items ?? this.baseItemSlots;
    const itemBoxes = autoItemBoxes.map((box, idx) => region(`item:${idx}`, box));
    const roundBox = region('round', standalone?.roundLabel ?? this.telemetryBoxes.roundBox ?? DEFAULT_TELEMETRY_BOXES.roundBox!);
    const levelBox = region('level', standalone?.level ?? this.telemetryBoxes.levelBox ?? DEFAULT_TELEMETRY_BOXES.levelBox!);
    const goldBox = region('gold', standalone?.gold ?? this.telemetryBoxes.goldBox ?? DEFAULT_TELEMETRY_BOXES.goldBox!);
    const hpBox = region('hp', standalone?.health[0]?.box ?? { x: 0.935, y: 0.18, w: 0.023, h: 0.024 });
    const traitSlots = (standalone?.traits ?? this.traitSlots.map(({ iconBox, countBox }) => ({
      iconBoxes: [iconBox], countBoxes: [countBox], filled: false,
    }))).map((slot, idx) => {
      const iconId = `trait:${idx}`, countId = `traitCount:${idx}`;
      const iconBox = region(iconId, slot.iconBoxes[slot.iconBoxes.length > 1 ? 1 : 0]);
      const countBox = region(countId, slot.countBoxes[0]);
      const reference = slot.iconBoxes[0];
      const iconInsideRow = slot.iconBoxes.filter((box) =>
        box.x + box.w / 2 >= iconBox.x && box.x + box.w / 2 <= iconBox.x + iconBox.w &&
        box.y + box.h / 2 >= iconBox.y && box.y + box.h / 2 <= iconBox.y + iconBox.h);
      const tightIcon = iconBox.w <= reference.w * 1.8 && iconBox.h <= reference.h * 1.8;
      return { ...slot,
        manualIconBoxes: manual[iconId] ? (tightIcon ? [iconBox] : iconInsideRow) : [],
        manualCountBox: manual[countId] ? countBox : undefined,
      };
    });

    const shop: DetectedShopSlot[] = shopSlots.map((automaticBox, idx) => {
      const box = manual[`shop:${idx}`] ? shopReadBoxes[idx] : automaticBox;
      if (!ready || !shopVisible) {
        return {
          slot: idx,
          box,
          empty: ready && shopVisible,
          championId: null,
          name: null,
          cost: null,
          confidence: 0,
          tier: null,
          avgPlace: null,
          winRate: null,
          top4Rate: null,
          inPinnedComp: false,
          inTransitionPick: false,
          unlockable: false,
        };
      }
      const extracted = this.extractRgbVector(image, shopReadBoxes[idx], this.dims.champions[0], this.dims.champions[1]);
      // Very flat dark rectangle indicates an already-bought/empty shop slot
      if (!extracted || extracted.stdDev < this.thresholds.shopMinStd) {
        return {
          slot: idx,
          box,
          empty: true,
          championId: null,
          name: null,
          cost: null,
          confidence: 0,
          tier: null,
          avgPlace: null,
          winRate: null,
          top4Rate: null,
          inPinnedComp: false,
          inTransitionPick: false,
          unlockable: false,
        };
      }
      const matchPortrait = (vec: Float32Array) => this.matchBest(
        new Float32Array(maskShopTraitLabels(vec, ...this.dims.champions)), this.standaloneChampions, false, undefined, 0.05,
      );
      const threshold = standalone ? Math.max(0.67, this.thresholds.shopConfidence) : this.thresholds.shopConfidence;
      let best = standalone ? matchPortrait(extracted.vec) : this.matchBest(extracted.vec, this.champions);
      if (standalone && (!best || best.score < threshold)) {
        // Hand-drawn boxes can include the card frame or name strip. Refine
        // the portrait inside the selected box without moving into another slot.
        const read = shopReadBoxes[idx];
        const manualBox = manual[`shop:${idx}`];
        const offsets = manualBox
          ? [[0, -0.08, 0.84], [0, 0, 0.84], [0, 0.08, 0.84]]
          : [[0, 0.08, 0.84], [-0.08, 0, 0.84], [0.08, 0, 0.84], [-0.08, 0, 1], [-0.08, 0.08, 1]];
        const candidates = offsets.flatMap(([dx, dy, factor]) => {
          const inset = (1 - factor) / 2;
          const small = this.extractRgbVector(image, {
            x: read.x + read.w * (dx + inset), y: read.y + read.h * (dy + inset),
            w: read.w * factor, h: read.h * factor,
          }, ...this.dims.champions);
          const match = small && small.stdDev >= this.thresholds.shopMinStd ? matchPortrait(small.vec) : null;
          return match && match.score >= Math.max(0.76, threshold) ? [match] : [];
        }).sort((a, b) => b.score - a.score);
        const [refined] = candidates;
        if (refined && !candidates.some((other) => other.id !== refined.id && refined.score - other.score < 0.05)) {
          best = refined;
        }
      }
      if (!best || best.score < threshold) {
        return {
          slot: idx,
          box,
          empty: false,
          championId: null,
          name: null,
          cost: null,
          confidence: best ? Math.round(best.score * 100) / 100 : 0,
          tier: null,
          avgPlace: null,
          winRate: null,
          top4Rate: null,
          inPinnedComp: false,
          inTransitionPick: false,
          unlockable: false,
        };
      }
      const stat = stats.champions[best.id];
      return {
        slot: idx,
        box,
        empty: false,
        championId: best.id,
        name: stat?.name || best.id,
        cost: stat?.cost ?? null,
        confidence: Math.round(best.score * 100) / 100,
        tier: stat?.tier || null,
        avgPlace: stat?.avgPlace ?? null,
        winRate: stat?.winRate ?? null,
        top4Rate: stat?.top4Rate ?? null,
        inPinnedComp: pinnedUnitIds.has(best.id),
        inTransitionPick: transitionUnitIds.has(best.id),
        unlockable: Boolean(stat?.unlockable),
      };
    });

    // Augment modal scan (require >= augmentMinHits high-confidence matches so normal combat never triggers false badges)
    const emptyAugment = (slot: number, box: NormalizedBox, confidence = 0): DetectedAugmentSlot =>
      ({ slot, box, augmentId: null, name: null, rarityLabel: null, editorialTier: null, desc: null, confidence });
    const matchAugment = (box: NormalizedBox, idx: number, searching = false): DetectedAugmentSlot => {
      if (!ready || (standalone && shopVisible)) {
        return emptyAugment(idx, box);
      }
      const extracted = this.extractRgbVector(image, box, this.dims.augments[0], this.dims.augments[1]);
      if (!extracted || extracted.stdDev < this.thresholds.augmentMinStd) {
        return emptyAugment(idx, box);
      }
      const best = this.matchBest(extracted.vec, this.augments, false, undefined, searching ? 0.07 : standalone ? 0.04 : 0);
      const threshold = this.thresholds.augmentConfidence + (searching ? 0.08 : 0);
      const confidence = best ? Math.round(best.score * 100) / 100 : 0;
      if (!best || best.score < threshold) {
        return emptyAugment(idx, box, confidence);
      }
      const augStat = stats.augments[best.id];
      const catalogAugment = this.augmentCatalog.get(best.id);
      // Some catalog IDs and live-stat IDs differ. Use the shared localized
      // name for rarity only if all live entries with that name agree.
      const rarities = !augStat?.rarityLabel && catalogAugment ? new Set(Object.values(stats.augments)
        .filter((augment) => augment.name === catalogAugment.name && augment.rarityLabel)
        .map((augment) => augment.rarityLabel)) : null;
      return {
        slot: idx,
        box,
        augmentId: best.id,
        name: augStat?.name || catalogAugment?.name || best.id,
        rarityLabel: augStat?.rarityLabel || (rarities?.size === 1 ? [...rarities][0] : null),
        editorialTier: augStat?.editorialTier || null,
        desc: augStat?.desc || catalogAugment?.description || null,
        confidence,
      };
    };
    const oversized = augSlots.map((box, idx) => box.w > 1.5 * autoAugSlots[idx].w || box.h > 1.5 * autoAugSlots[idx].h);
    const scanAugments = (boxes: NormalizedBox[]) => boxes.map((box, idx) =>
      oversized[idx] ? emptyAugment(idx, box) : matchAugment(box, idx));
    const matches = (augments: DetectedAugmentSlot[]) => augments.filter((slot) => slot.augmentId !== null);
    let rawAugments = scanAugments(augSlots);
    if (standalone && !shopVisible && matches(rawAugments).length < this.thresholds.augmentMinHits) {
      // The whole row shifts together on the standalone client. Only accept an
      // offset when independent cards agree on it.
      const alternatives = [-0.05, 0.05, 0.10].map((dy) => scanAugments(augSlots.map((box, idx) =>
        manual[`augment:${idx}`] ? box : { ...box, y: box.y + dy })))
        .map((slots) => ({ slots, hits: matches(slots) }))
        .filter(({ hits }) => hits.length >= this.thresholds.augmentMinHits);
      if (alternatives.length === 1) rawAugments = alternatives[0].slots;
    }
    if (ready && (!standalone || !shopVisible) && oversized.some(Boolean) &&
        matches(rawAugments).length < this.thresholds.augmentMinHits) {
      const candidates = augSlots.map((bounds, idx) => {
        if (!oversized[idx]) return matches([rawAugments[idx]]);
        const w = Math.min(bounds.w, autoAugSlots[idx].w), h = Math.min(bounds.h, autoAugSlots[idx].h);
        const anchors = (space: number, step: number, limit: number) => {
          const count = Math.min(limit, Math.ceil(space / step));
          return count ? Array.from({ length: count + 1 }, (_, i) => space * i / count) : [0];
        };
        const xOffsets = anchors(bounds.w - w, w / 2, 4);
        const yOffsets = anchors(bounds.h - h, h / 3, 9);
        return matches(xOffsets.flatMap((x) => yOffsets.map((y) =>
          matchAugment({ x: bounds.x + x, y: bounds.y + y, w, h }, idx, true))))
          .sort((a, b) => b.confidence - a.confidence);
      });
      const rows = candidates.flat().map((anchor) => {
        const ids = new Set([anchor.augmentId]);
        return candidates.map((options, idx) => {
          if (idx === anchor.slot) return anchor;
          const near = options.find(({ box, augmentId }) => !ids.has(augmentId) &&
            Math.abs(box.y + box.h / 2 - anchor.box.y - anchor.box.h / 2) <= anchor.box.h * 0.45);
          if (!near) return emptyAugment(idx, augSlots[idx]);
          ids.add(near.augmentId);
          return near;
        });
      }).filter((slots) => matches(slots).length >= this.thresholds.augmentMinHits);
      rows.sort((a, b) => matches(b).length - matches(a).length ||
        b.reduce((sum, slot) => sum + slot.confidence, 0) - a.reduce((sum, slot) => sum + slot.confidence, 0));
      if (rows.length) rawAugments = rows[0];
    }
    const augmentModalActive = matches(rawAugments).length >= this.thresholds.augmentMinHits;
    if (includeCalibration && augmentModalActive) {
      rawAugments.forEach(({ slot, box }) => {
        if (!manual[`augment:${slot}`]) calibrationBoxes[`augment:${slot}`] = box;
      });
    }

    // Left item bench scan (category-aware thresholds + low-confidence fallback for emblems/artifacts)
    const detectedItems: DetectedItemSlot[] = [];
    const detectedLowConfidenceItems: DetectedLowConfidenceItemSlot[] = [];
    if (ready && !augmentModalActive) {
      itemBoxes.forEach((box, idx) => {
        const matchItem = (crop: NormalizedBox): ItemMatchDecision => {
          const sample = this.extractRgbVector(image, crop, ...this.dims.items);
          if (!sample || sample.stdDev < this.thresholds.itemMinStd) return { status: 'none' };
          return this.matchItemVector(sample.vec, Boolean(standalone));
        };
        const automatic = autoItemBoxes[idx];
        const aligned = Math.abs(box.y + box.h / 2 - automatic.y - automatic.h / 2) < automatic.h / 2;
        const readIcon = (bounds: NormalizedBox): ItemMatchDecision => {
          const margin = 0.14;
          const inner = {
            x: bounds.x + bounds.w * margin, y: bounds.y + bounds.h * margin,
            w: bounds.w * (1 - margin * 2), h: bounds.h * (1 - margin * 2),
          };
          return selectPreferredItemDecision(matchItem(inner), matchItem(bounds));
        };
        const decision = !standalone
          ? matchItem(box)
          : selectPreferredItemDecision(
              manual[`item:${idx}`] && aligned ? readIcon(box) : { status: 'none' },
              readIcon(automatic),
            );
        if (decision.status === 'matched') {
          const itemStat = stats.items[decision.itemId];
          detectedItems.push({
            slot: idx,
            itemId: decision.itemId,
            name: itemStat?.name || this.itemNameMap.get(decision.itemId) || decision.itemId,
            category: decision.category,
            confidence: decision.confidence,
            tier: itemStat?.tier || null,
            avgPlace: itemStat?.avgPlace ?? null,
            winRate: itemStat?.winRate ?? null,
            top4Rate: itemStat?.top4Rate ?? null,
          });
        } else if (decision.status === 'unknown') {
          const candidateId = decision.candidateItemId;
          const candidateStat = candidateId ? stats.items[candidateId] : undefined;
          detectedLowConfidenceItems.push({
            slot: idx,
            status: 'unknown',
            category: decision.category,
            candidateItemId: candidateId,
            candidateName: candidateId ? (candidateStat?.name || this.itemNameMap.get(candidateId) || candidateId) : null,
            confidence: decision.confidence,
            margin: decision.margin,
            reason: decision.reason,
          });
        }
      });
    }
    const { items, lowConfidenceItems } = applyManualItemOverrides(
      detectedItems,
      detectedLowConfidenceItems,
      manualItemOverrides,
      (itemId, override) => {
        const itemStat = stats.items[itemId];
        return {
          name: override.name || itemStat?.name || this.itemNameMap.get(itemId) || itemId,
          category: override.category ?? this.itemCategoryMap.get(itemId) ?? inferItemCategory(itemId, undefined, itemStat?.name),
          tier: itemStat?.tier || null,
          avgPlace: itemStat?.avgPlace ?? null,
          winRate: itemStat?.winRate ?? null,
          top4Rate: itemStat?.top4Rate ?? null,
        };
      },
    );

    // Automatic HUD telemetry scan (Stage/Round like "3-2", Level 2..10, Gold 0..199)
    const DIGITS_ONLY = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    const ROUND_CHARS = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '-']);
    let round: string | null = null;
    let stageNum: number | null = null;
    let roundConfidence = 0;
    let level: number | null = null;
    let levelConfidence = 0;
    let gold: number | null = null;
    let goldConfidence = 0;
    let hp: number | null = null;
    let hpConfidence = 0;

    if (ready && this.digitTemplates.length > 0) {
      const roundBoxes = this.telemetryBoxes.roundBoxes?.length
        ? this.telemetryBoxes.roundBoxes : [this.telemetryBoxes.roundBox];
      const stageDigits = new Set('1234567');
      const readRoundDigit = (box: NormalizedBox) => {
        for (const offset of [0, -1, 1]) {
          const digit = this.recognizeDigitsInBox(image, { ...box, x: box.x + offset / imageSize.width },
            stageDigits, false, "round", true);
          if (digit && /^[1-7]$/.test(digit.text)) return digit;
        }
        return null;
      };
      const stageRead = standalone && readRoundDigit(standalone.stage);
      const stepRead = standalone && (readRoundDigit(standalone.round) ?? readRoundDigit(standalone.roundInset));
      const validRoundText = /^(?:1-[1-4]|[2-7]-[1-7])$/;
      const fullRound = standalone && (standalone.hasBottomInset
        ? [-0.13, 0.13].map((offset) => {
          const box = standalone.roundLabel;
          return this.recognizeDigitsInBox(image, {
            ...box, x: box.x - box.w * 0.26, y: box.y + box.h * offset,
            w: box.w * 1.3, h: box.h * 1.3,
          }, ROUND_CHARS, false, "round", true);
        }).find((read) => read && validRoundText.test(read.text))
        : this.recognizeDigitsInBox(image, standalone.roundLabel, ROUND_CHARS, false, "round", true));
      const standaloneRound = fullRound && validRoundText.test(fullRound.text) ? fullRound
        : !standalone?.hasBottomInset && stageRead && stepRead
        ? { text: `${stageRead.text}-${stepRead.text}`, confidence: Math.min(stageRead.confidence, stepRead.confidence) } : null;
      const roundCrops = manual.round ? [roundBox, ...roundBoxes] : roundBoxes;
      for (const box of standalone ? [roundBox] : roundCrops) {
        const candidate = standaloneRound || (!standalone || manual.round
          ? this.recognizeDigitsInBox(image, box, ROUND_CHARS, false, "round", Boolean(standalone)) : null);
        if (!candidate || !validRoundText.test(candidate.text)) continue;
        round = candidate.text;
        stageNum = Number(candidate.text[0]);
        roundConfidence = candidate.confidence;
        break;
      }
      const readLevel = (box: NormalizedBox | undefined) => {
        const result = this.recognizeDigitsInBox(image, box, DIGITS_ONLY, false, undefined, Boolean(standalone));
        return result && result.confidence >= 0.62 && /^(?:[2-9]|10)$/.test(result.text) ? result : null;
      };
      const automaticLevelBox = standalone?.level ?? this.telemetryBoxes.levelBox;
      let lvRes = !standalone || shopVisible
        ? readLevel(levelBox) ?? (manual.level ? readLevel(automaticLevelBox) : null) : null;
      if (!lvRes && standalone?.hasBottomInset && shopVisible) {
        const box = standalone.level;
        const shifted = readLevel({ ...box, x: box.x - box.w * 0.16 });
        if (shifted && shifted.confidence >= 0.75) lvRes = shifted;
      }
      if (lvRes) {
        level = Number(lvRes.text);
        levelConfidence = lvRes.confidence;
      }
      const readGold = (box: NormalizedBox | undefined) =>
        this.recognizeDigitsInBox(image, box, DIGITS_ONLY, true, "gold", Boolean(standalone));
      let gRes = !standalone || shopVisible ? readGold(goldBox) : null;
      if (!gRes && standalone && shopVisible && !manual.gold) {
        const box = standalone.gold;
        gRes = readGold({ ...box, x: box.x - 1 / imageSize.width, w: box.w + 2 / imageSize.width });
      }
      if (gRes && /^\d{1,3}$/.test(gRes.text)) {
        const parsedG = Number(gRes.text);
        if (parsedG >= 0 && parsedG <= 199) {
          gold = parsedG;
          goldConfidence = gRes.confidence;
        }
      }
      const healthBoxes = standalone?.health.map((entry) => {
        const ownerY = entry.box.y + entry.box.h / 2;
        const aligned = manual.hp && ownerY >= hpBox.y && ownerY <= hpBox.y + hpBox.h;
        return { ...entry, crops: aligned ? [entry.box, hpBox] : [entry.box] };
      }) ?? (manual.hp ? [{ box: hpBox, score: 0, crops: [hpBox] }] : []);
      const healthReads = healthBoxes.slice(0, 5).flatMap(({ box, score, crops }) => {
        const inner = { x: box.x + box.w * 0.10, w: box.w * 0.85,
          y: box.y + box.h * 0.12, h: box.h * 0.76 };
        const read = [...crops, inner, { ...inner, y: inner.y + 1 / imageSize.height },
          { ...inner, y: inner.y - 1 / imageSize.height }].map((crop) =>
          this.recognizeDigitsInBox(image, crop, DIGITS_ONLY, false, "gold", true),
        ).find((value) => value && /^\d{1,3}$/.test(value.text) && Number(value.text) <= 100);
        return read && /^\d{1,3}$/.test(read.text) && Number(read.text) <= 100 ? [{ ...read, score }] : [];
      });
      const hpRes = healthReads[0];
      if (hpRes && !healthReads.some((other) => other.text !== hpRes.text && other.score >= hpRes.score - 2)) {
        hp = Number(hpRes.text);
        hpConfidence = hpRes.confidence;
      }
    }

    const size = image.getSize();
    const pixelData = ready && !augmentModalActive && size.width >= 320 && size.height >= 200 ? image.toBitmap() : null;
    const pixels = pixelData && pixelData.length === size.width * size.height * 4
      ? { data: pixelData, width: size.width, height: size.height } : null;
    // The standalone desktop client's reserve health bars sit above the old
    // 16:9 model boxes. Use their own strip, then account for window chrome.
    const standaloneBench = this.benchSlots.map((_, slot) => ({ x: 0.21 + slot * 0.059, y: 0.62, w: 0.056, h: 0.16 }));
    const autoBenchBoxes = (standalone ? standaloneBench : Math.abs(size.width / size.height - 2.1695) < 0.035 ? this.mobileBenchSlots : this.benchSlots)
      .map((box) => standalone ? standalone.mapViewportBox(box) : box);
    const benchBoxes = autoBenchBoxes.map((box, idx) => region(`bench:${idx}`, box));
    const benchSlots = pixels && benchBoxes.length === 9 ? benchBoxes.map((box, slot) => {
      if (!standalone || !manual[`bench:${slot}`]) return scanBenchSlot(pixels, box, slot);
      const automatic = autoBenchBoxes[slot];
      // The health bar sits above the model. Keep the search within this slot
      // when a saved box is offset towards a neighboring champion.
      const x = Math.max(box.x, automatic.x);
      const w = Math.min(box.x + box.w, automatic.x + automatic.w) - x;
      const y = Math.max(box.y - box.h * 0.35, automatic.y);
      const h = Math.min(box.y + box.h, automatic.y + automatic.h) - y;
      if (w >= automatic.w * 0.75 && h > 0) {
        const nearModel = scanBenchSlot(pixels, { x, y, w, h }, slot);
        if (nearModel.occupied && nearModel.starLevel != null) return nearModel;
      }
      return scanBenchSlot(pixels, automatic, slot);
    }) : undefined;
    if (pixels) {
      const glows = shop.flatMap((slot) => slot.championId ? [{ slot, signal: shopGlow(pixels, slot.box) }] : []);
      for (const { slot, signal } of glows) {
        slot.upgradeHighlight = classifyShopGlow(signal, glows.filter((other) => other.slot !== slot).map((other) => other.signal));
      }
    }

    // Automatic left-side trait bar scan (polarity-invariant 10x10 shape NCC + count digit)
    const activeTraits: DetectedTraitSlot[] = [];
    if (ready && !augmentModalActive && this.traits.length > 0) {
      const traitDims = this.dims.traits || [10, 10];
      const seenTraits = new Set<string>();
      traitSlots.forEach((slotCfg, idx) => {
        const minConfidence = standalone ? (slotCfg.filled ? 0.65 : 0.70) : this.thresholds.traitConfidence;
        const findIcon = (boxes: NormalizedBox[]) => {
          const candidates = boxes.flatMap((box) => {
            const gray = this.extractGrayVector(image, box, traitDims[0], traitDims[1]);
            if (!gray || gray.stdDev < this.thresholds.traitMinStd) return [];
            const match = this.matchBest(gray.vec, this.traits, true, undefined, 0.035);
            return match ? [{ ...match, box }] : [];
          }).sort((a, b) => b.score - a.score);
          const best = candidates[0];
          if (!best || best.score < minConfidence || seenTraits.has(best.id)) return null;
          if (standalone && candidates.some((match) => match.id !== best.id && match.score > best.score - 0.035)) return null;
          return best;
        };
        const best = findIcon(slotCfg.manualIconBoxes) ?? findIcon(slotCfg.iconBoxes);
        if (!best) return;
        if (includeCalibration && !manual[`trait:${idx}`]) calibrationBoxes[`trait:${idx}`] = best.box;
        seenTraits.add(best.id);
        const readTraitCounts = (boxes: NormalizedBox[]) => boxes.flatMap((box) => {
          const result = this.recognizeDigitsInBox(image, box, DIGITS_ONLY, false, undefined, Boolean(standalone));
          return result && /^(?:[1-9]|1[0-2])$/.test(result.text) &&
            (!standalone || slotCfg.filled || result.text.length === 1) ? [result] : [];
        });
        const manualCounts = slotCfg.manualCountBox ? readTraitCounts([slotCfg.manualCountBox]) : [];
        const countReads = manualCounts.length ? manualCounts
          : !standalone || imageSize.width >= 1100 ? readTraitCounts(slotCfg.countBoxes) : [];
        // A crop-dependent count is unknown, rather than whichever crop ran first.
        const cRes = new Set(countReads.map((result) => result.text)).size === 1 ? countReads[0] : null;
        const count = cRes ? Number(cRes.text) : null;
        activeTraits.push({
          slot: idx,
          box: best.box,
          traitId: best.id,
          name: this.traitNameMap.get(best.id) || best.id,
          count,
          confidence: Math.round(Math.min(best.score, cRes?.confidence ?? best.score) * 100) / 100,
        });
      });
    }

    return {
      ...(includeCalibration ? { calibrationBoxes } : {}),
      captureMode,
      timestamp: Date.now(),
      sourceName,
      tftWindowFound,
      scanDurationMs: Date.now() - started,
      shop,
      augmentModalActive,
      augments: augmentModalActive ? rawAugments : [],
      items,
      lowConfidenceItems,
      telemetry: {
        round,
        stageNum,
        level,
        gold,
        roundConfidence,
        levelConfidence,
        goldConfidence,
        hp,
        hpConfidence,
      },
      activeTraits,
      traitPanelVisible: activeTraits.length > 0,
      benchSlots,
      benchBarVisible: benchSlots?.some((slot) => slot.occupied) ?? false,
    };
  }
}

export const localVisionMatcher = new LocalVisionMatcher();
let lastViewport: { source: string; display: string; box: NormalizedBox | null } | undefined;

export function isStandaloneTftTitle(title: string): boolean {
  return /^TFT(?:\s*[-–—|:]\s*(?:Teamfight Tactics|聯盟戰棋|英雄聯盟))?$/i.test(title.trim());
}

export function pickPrimaryScreen(sources: Electron.DesktopCapturerSource[], displayId: string) {
  const monitors = sources.filter((source) => source.id.startsWith('screen:') && !source.thumbnail?.isEmpty());
  return monitors.find((source) => source.display_id === displayId) ??
    (monitors.length === 1 ? monitors[0] : undefined);
}

export function hasGameEvidence(frame: LiveDetectionFrame): boolean {
  const { telemetry, shop, augmentModalActive } = frame;
  const shopHits = shop.filter((slot) => slot.championId && slot.confidence >= 0.70).length;
  return Boolean((telemetry?.round && (shopHits >= 2 || augmentModalActive ||
    (telemetry.level != null && telemetry.gold != null))) ||
    (telemetry?.gold != null && (shopHits >= 3 || (telemetry.level != null && shopHits >= 2))));
}

export function unavailableDetection(sourceName = '', captureMode: 'window' | 'screen' = 'window'): LiveDetectionFrame {
  return {
    timestamp: Date.now(), sourceName, captureMode, tftWindowFound: false, scanDurationMs: 0,
    hudViewport: null, shop: [], augmentModalActive: false, augments: [], items: [], lowConfidenceItems: [],
    activeTraits: [], traitPanelVisible: false, benchBarVisible: false,
  };
}

export function pickBestTftCaptureSource(sources: Electron.DesktopCapturerSource[]): {
  chosen: Electron.DesktopCapturerSource | undefined;
  tftWindowFound: boolean;
} {
  const notOverlay = (name: string) =>
    !/透明教練掛件|螢幕浮動數據層|TFT-S19-Coach| - (?:Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Opera)$/i.test(name.trim());
  const windows = sources.filter((s) => s.id.startsWith('window:') && notOverlay(s.name) && !s.thumbnail?.isEmpty());

  // The standalone TFT client uses the short title "TFT" (often padded with spaces).
  // Match the whole title so the coach, Riot launcher, and browser tabs cannot win.
  const standaloneTft = windows.find((s) => isStandaloneTftTitle(s.name));
  if (standaloneTft) return { chosen: standaloneTft, tftWindowFound: true };

  // Actual Riot in-game match window — do not grab the Lobby client.
  const inGameClient = windows.find((s) => /league of legends\s*\(tm\)\s*client/i.test(s.name));
  if (inGameClient) return { chosen: inGameClient, tftWindowFound: true };

  // 2. Explicit TFT / Chinese title window
  const tftNamed = windows.find((s) => /^(?:teamfight tactics|聯盟戰棋)$/i.test(s.name.trim()));
  if (tftNamed) return { chosen: tftNamed, tftWindowFound: true };

  // 3. Fallback to primary screen capture (more reliable than grabbing the Riot Lobby window!)
  const primaryScreen = sources.find((s) => s.id.startsWith('screen:') && !s.thumbnail?.isEmpty());
  return { chosen: primaryScreen, tftWindowFound: false };
}

export async function runLiveScreenDetection(
  stats: LiveStatsBundle,
  pinnedUnitIds: Set<string>,
  calibration: HudCalibration,
  lowSpecMode = true,
  transitionUnitIds: Set<string> = new Set()
): Promise<LiveDetectionFrame> {
  const display = screen.getPrimaryDisplay();
  const maxW = lowSpecMode ? 1280 : 1600;
  const maxH = lowSpecMode ? 720 : 900;
  const targetW = Math.min(maxW, display.size.width);
  const targetH = Math.min(maxH, display.size.height);

  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: targetW, height: targetH },
    fetchWindowIcons: false,
  });

  const monitor = pickPrimaryScreen(sources, String(display.id));
  const windowSource = pickBestTftCaptureSource(sources);
  const fromScreen = calibration.captureMode === 'screen' || !windowSource.tftWindowFound;
  const chosen = fromScreen ? monitor : windowSource.chosen;
  if (!chosen) {
    // Publish an empty frame so a failed capture cannot leave stale badges up.
    return unavailableDetection('', fromScreen ? 'screen' : 'window');
  }

  const frame = localVisionMatcher.analyzeImage(
    chosen.thumbnail,
    chosen.name,
    !fromScreen,
    stats,
    pinnedUnitIds,
    calibration,
    transitionUnitIds,
    false,
    fromScreen ? 'screen' : 'window',
  );
  if (fromScreen) {
    frame.tftWindowFound = hasGameEvidence(frame);
    if (!frame.tftWindowFound) {
      return unavailableDetection(chosen.name, 'screen');
    }
    // The full-screen source already shares the overlay's coordinate system.
    frame.hudViewport = { x: 0, y: 0, w: 1, h: 1 };
  }
  if (!fromScreen && isStandaloneTftTitle(chosen.name)) {
    frame.hudViewport = null;
    if (monitor && !monitor.thumbnail.isEmpty() && !chosen.thumbnail.isEmpty() &&
        (frame.shop.some((slot) => slot.championId) || frame.augmentModalActive || calibration.showBoxes)) {
      const smallGame = chosen.thumbnail.resize({ width: 96, quality: 'good' });
      const smallScreen = monitor.thumbnail.resize({ width: 96, quality: 'good' });
      frame.hudViewport = findShopViewport(
        { ...smallGame.getSize(), data: smallGame.toBitmap() },
        { ...smallScreen.getSize(), data: smallScreen.toBitmap() },
        lastViewport?.source === chosen.id && lastViewport.display === monitor.id ? lastViewport.box : null,
      );
      lastViewport = { source: chosen.id, display: monitor.id, box: frame.hudViewport };
    }
    if (!frame.hudViewport && monitor) {
      // A padded thumbnail or a changing board can prevent viewport mapping.
      // Analyze the monitor in its own coordinate system using its own boxes.
      const monitorFrame = localVisionMatcher.analyzeImage(monitor.thumbnail, monitor.name, false,
        stats, pinnedUnitIds, calibration, transitionUnitIds, false, 'screen');
      if (hasGameEvidence(monitorFrame)) {
        return { ...monitorFrame, tftWindowFound: true, hudViewport: { x: 0, y: 0, w: 1, h: 1 } };
      }
    }
  }
  return frame;
}

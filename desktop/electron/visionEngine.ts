import { desktopCapturer, NativeImage, screen } from 'electron';
import { scanBenchSlot, shopGlow, classifyShopGlow } from './rosterVision';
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
  confidence: number;
  tier: string | null;
  avgPlace: number | null;
  winRate: number | null;
  top4Rate: number | null;
}

export interface DetectedTelemetry {
  round: string | null;
  stageNum: number | null;
  level: number | null;
  gold: number | null;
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
  timestamp: number;
  sourceName: string;
  tftWindowFound: boolean;
  scanDurationMs: number;
  shop: DetectedShopSlot[];
  augmentModalActive: boolean;
  augments: DetectedAugmentSlot[];
  items: DetectedItemSlot[];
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
  private augments: PrecomputedTemplate[] = [];
  private items: PrecomputedTemplate[] = [];
  private traits: PrecomputedTemplate[] = [];
  private digitTemplates: PrecomputedTemplate[] = [];
  private digitDims: [number, number] = [8, 12];
  private traitNameMap = new Map<string, string>();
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
    } catch {
      this.traitNameMap = new Map();
    }
    const fp = loadFingerprints();
    if (!fp) return false;
    this.dims = fp.dims;
    this.champions = this.prepareTemplates(fp.champions);
    this.augments = this.prepareTemplates(fp.augments);
    this.items = this.prepareTemplates(fp.items);
    this.traits = fp.traits ? this.prepareTemplates(fp.traits) : [];
    return this.champions.length > 0;
  }

  public reloadFingerprints(): void {
    this.loaded = false;
    this.champions = [];
    this.augments = [];
    this.items = [];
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
    allowedIds?: Set<string>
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
        bestScore = score;
        bestId = logicalId;
      }
    }
    return bestId ? { id: bestId, score: bestScore } : null;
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
    digitContext?: "round" | "gold"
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
    const thr = minL + range * 0.56;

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
      if (allowedChars.has('1') && (match?.score ?? 0) < 0.82 && looksLikeOne(mask, w, r.x0, r.y0, gw, gh)) {
        match = { id: '1', score: 0.82 };
      }
      if (digitContext === 'gold' && match?.id === '5' && upperLeftIsOpen(mask, w, r.x0, r.y0, gw, gh)) {
        const three = this.matchBest(patch, templates, false, new Set(['3']));
        if (three && three.score >= this.thresholds.digitConfidence && three.score >= match.score - 0.06) match = three;
      }
      if (!match || match.score < this.thresholds.digitConfidence) return null;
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
    digitContext?: "round" | "gold"
  ): { text: string; confidence: number } | null {
    if (!box || this.digitTemplates.length === 0) return null;
    const size = image.getSize();
    if (size.width < 320 || size.height < 200) return null;
    const x = Math.max(0, Math.min(size.width - 4, Math.round(box.x * size.width)));
    const y = Math.max(0, Math.min(size.height - 4, Math.round(box.y * size.height)));
    const w = Math.max(4, Math.min(size.width - x, Math.round(box.w * size.width)));
    const h = Math.max(4, Math.min(size.height - y, Math.round(box.h * size.height)));

    const cropped = image.crop({ x, y, width: w, height: h });
    const bgra = cropped.toBitmap();
    const n = w * h;
    if (bgra.length < n * 4) return null;
    const luma = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const bIdx = i * 4;
      luma[i] = 0.299 * bgra[bIdx + 2] + 0.587 * bgra[bIdx + 1] + 0.114 * bgra[bIdx];
    }
    return this.recognizeDigitsFromGrayGrid(luma, w, h, allowedChars, ignoreShortNoise, digitContext);
  }

  public analyzeImage(
    image: NativeImage,
    sourceName: string,
    tftWindowFound: boolean,
    stats: LiveStatsBundle,
    pinnedUnitIds: Set<string>,
    calibration: HudCalibration,
    transitionUnitIds: Set<string> = new Set()
  ): LiveDetectionFrame {
    const started = Date.now();
    const ready = this.ensureLoaded();

    const shopSlots = this.baseShopSlots.map((box) => ({
      ...box,
      y: Math.min(0.95, Math.max(0.5, box.y + calibration.shopYOffset)),
    }));
    const augSlots = this.baseAugmentSlots.map((box) => ({
      ...box,
      y: Math.min(0.65, Math.max(0.05, box.y + calibration.augmentYOffset)),
    }));

    const shop: DetectedShopSlot[] = shopSlots.map((box, idx) => {
      if (!ready) {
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
      const extracted = this.extractRgbVector(image, box, this.dims.champions[0], this.dims.champions[1]);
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
      const best = this.matchBest(extracted.vec, this.champions);
      if (!best || best.score < this.thresholds.shopConfidence) {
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
    const rawAugments: DetectedAugmentSlot[] = augSlots.map((box, idx) => {
      if (!ready) {
        return { slot: idx, box, augmentId: null, name: null, rarityLabel: null, editorialTier: null, desc: null, confidence: 0 };
      }
      const extracted = this.extractRgbVector(image, box, this.dims.augments[0], this.dims.augments[1]);
      if (!extracted || extracted.stdDev < this.thresholds.augmentMinStd) {
        return { slot: idx, box, augmentId: null, name: null, rarityLabel: null, editorialTier: null, desc: null, confidence: 0 };
      }
      const best = this.matchBest(extracted.vec, this.augments);
      if (!best || best.score < this.thresholds.augmentConfidence) {
        return {
          slot: idx,
          box,
          augmentId: null,
          name: null,
          rarityLabel: null,
          editorialTier: null,
          desc: null,
          confidence: best ? Math.round(best.score * 100) / 100 : 0,
        };
      }
      const augStat = stats.augments[best.id];
      return {
        slot: idx,
        box,
        augmentId: best.id,
        name: augStat?.name || best.id,
        rarityLabel: augStat?.rarityLabel || null,
        editorialTier: augStat?.editorialTier || null,
        desc: augStat?.desc || null,
        confidence: Math.round(best.score * 100) / 100,
      };
    });
    const matchedAugCount = rawAugments.filter((a) => a.augmentId !== null).length;
    const augmentModalActive = matchedAugCount >= this.thresholds.augmentMinHits;

    // Left item bench scan
    const items: DetectedItemSlot[] = [];
    if (ready) {
      this.baseItemSlots.forEach((box, idx) => {
        const extracted = this.extractRgbVector(image, box, this.dims.items[0], this.dims.items[1]);
        if (!extracted || extracted.stdDev < this.thresholds.itemMinStd) return;
        const best = this.matchBest(extracted.vec, this.items);
        if (!best || best.score < this.thresholds.itemConfidence) return;
        const itemStat = stats.items[best.id];
        items.push({
          slot: idx,
          itemId: best.id,
          name: itemStat?.name || best.id,
          confidence: Math.round(best.score * 100) / 100,
          tier: itemStat?.tier || null,
          avgPlace: itemStat?.avgPlace ?? null,
          winRate: itemStat?.winRate ?? null,
          top4Rate: itemStat?.top4Rate ?? null,
        });
      });
    }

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

    if (ready && this.digitTemplates.length > 0) {
      const roundBoxes = this.telemetryBoxes.roundBoxes?.length
        ? this.telemetryBoxes.roundBoxes : [this.telemetryBoxes.roundBox];
      for (const box of roundBoxes) {
        const candidate = this.recognizeDigitsInBox(image, box, ROUND_CHARS, false, "round");
        if (!candidate || !/^(?:1-[1-4]|[2-7]-[1-7])$/.test(candidate.text)) continue;
        round = candidate.text;
        stageNum = Number(candidate.text[0]);
        roundConfidence = candidate.confidence;
        break;
      }
      const lvRes = this.recognizeDigitsInBox(image, this.telemetryBoxes.levelBox, DIGITS_ONLY);
      if (lvRes && /^\d{1,2}$/.test(lvRes.text)) {
        const parsedLv = Number(lvRes.text);
        if (parsedLv >= 2 && parsedLv <= 10) {
          level = parsedLv;
          levelConfidence = lvRes.confidence;
        }
      }
      const gRes = this.recognizeDigitsInBox(image, this.telemetryBoxes.goldBox, DIGITS_ONLY, true, "gold");
      if (gRes && /^\d{1,3}$/.test(gRes.text)) {
        const parsedG = Number(gRes.text);
        if (parsedG >= 0 && parsedG <= 199) {
          gold = parsedG;
          goldConfidence = gRes.confidence;
        }
      }
    }

    const size = image.getSize();
    const pixelData = ready && !augmentModalActive && size.width >= 320 && size.height >= 200 ? image.toBitmap() : null;
    const pixels = pixelData && pixelData.length === size.width * size.height * 4
      ? { data: pixelData, width: size.width, height: size.height } : null;
    const benchBoxes = Math.abs(size.width / size.height - 2.1695) < 0.035 ? this.mobileBenchSlots : this.benchSlots;
    const benchSlots = pixels && benchBoxes.length === 9 ? benchBoxes.map((box, slot) => scanBenchSlot(pixels, box, slot)) : undefined;
    if (pixels) {
      const glows = shop.flatMap((slot) => slot.championId ? [{ slot, signal: shopGlow(pixels, slot.box) }] : []);
      for (const { slot, signal } of glows) {
        slot.upgradeHighlight = classifyShopGlow(signal, glows.filter((other) => other.slot !== slot).map((other) => other.signal));
      }
    }

    // Automatic left-side trait bar scan (polarity-invariant 10x10 shape NCC + count digit)
    const activeTraits: DetectedTraitSlot[] = [];
    if (ready && !augmentModalActive && !items.length && this.traits.length > 0) {
      const traitDims = this.dims.traits || [10, 10];
      const seenTraits = new Set<string>();
      this.traitSlots.forEach((slotCfg, idx) => {
        const gray = this.extractGrayVector(image, slotCfg.iconBox, traitDims[0], traitDims[1]);
        if (!gray || gray.stdDev < this.thresholds.traitMinStd) return;
        const best = this.matchBest(gray.vec, this.traits, true);
        if (!best || best.score < this.thresholds.traitConfidence || seenTraits.has(best.id)) return;
        seenTraits.add(best.id);
        let count: number | null = null;
        const cRes = this.recognizeDigitsInBox(image, slotCfg.countBox, DIGITS_ONLY);
        if (cRes && /^\d{1,2}$/.test(cRes.text)) {
          const parsedC = Number(cRes.text);
          if (parsedC >= 1 && parsedC <= 12) count = parsedC;
        }
        activeTraits.push({
          slot: idx,
          box: slotCfg.iconBox,
          traitId: best.id,
          name: this.traitNameMap.get(best.id) || best.id,
          count,
          confidence: Math.round(best.score * 100) / 100,
        });
      });
    }

    return {
      timestamp: Date.now(),
      sourceName,
      tftWindowFound,
      scanDurationMs: Date.now() - started,
      shop,
      augmentModalActive,
      augments: augmentModalActive ? rawAugments : [],
      items,
      telemetry: {
        round,
        stageNum,
        level,
        gold,
        roundConfidence,
        levelConfidence,
        goldConfidence,
      },
      activeTraits,
      traitPanelVisible: activeTraits.length > 0,
      benchSlots,
      benchBarVisible: benchSlots && (benchSlots.some((slot) => slot.occupied) || shop.filter((slot) => slot.championId).length >= 2),
    };
  }
}

export const localVisionMatcher = new LocalVisionMatcher();

export function pickBestTftCaptureSource(sources: Electron.DesktopCapturerSource[]): {
  chosen: Electron.DesktopCapturerSource | undefined;
  tftWindowFound: boolean;
} {
  const notOverlay = (name: string) =>
    !name.includes('透明教練掛件') && !name.includes('螢幕浮動數據層') && !name.includes('TFT-S19-Coach');

  // 1. Actual Riot in-game match window ("League of Legends (TM) Client") — highest priority so we don't grab the Lobby client!
  const inGameClient = sources.find(
    (s) => s.id.startsWith('window:') && /league of legends\s*\(tm\)\s*client/i.test(s.name) && notOverlay(s.name)
  );
  if (inGameClient) return { chosen: inGameClient, tftWindowFound: true };

  // 2. Explicit TFT / Chinese title window
  const tftNamed = sources.find(
    (s) => s.id.startsWith('window:') && /teamfight tactics|聯盟戰棋/i.test(s.name) && notOverlay(s.name)
  );
  if (tftNamed) return { chosen: tftNamed, tftWindowFound: true };

  // 3. Fallback to primary screen capture (more reliable than grabbing the Riot Lobby window!)
  const primaryScreen = sources.find((s) => s.id.startsWith('screen:')) || sources[0];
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
  const maxW = lowSpecMode ? 960 : 1280;
  const maxH = lowSpecMode ? 540 : 720;
  const targetW = Math.min(maxW, display.size.width);
  const targetH = Math.min(maxH, display.size.height);

  const sources = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: targetW, height: targetH },
    fetchWindowIcons: false,
  });

  const { chosen, tftWindowFound } = pickBestTftCaptureSource(sources);
  if (!chosen) {
    throw new Error('找不到可供自動偵測的螢幕或遊戲視窗。');
  }

  return localVisionMatcher.analyzeImage(
    chosen.thumbnail,
    chosen.name,
    tftWindowFound,
    stats,
    pinnedUnitIds,
    calibration,
    transitionUnitIds
  );
}

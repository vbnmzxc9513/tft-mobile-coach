import { desktopCapturer, NativeImage, screen } from 'electron';
import type { HudCalibration } from './configStore';
import type { LiveStatsBundle } from './liveStatsService';
import { loadFingerprints, loadVisionConfig, VisualFingerprints } from './s19Data';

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

export interface LiveDetectionFrame {
  timestamp: number;
  sourceName: string;
  tftWindowFound: boolean;
  scanDurationMs: number;
  shop: DetectedShopSlot[];
  augmentModalActive: boolean;
  augments: DetectedAugmentSlot[];
  items: DetectedItemSlot[];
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

interface PrecomputedTemplate {
  id: string;
  zeroMean: Float32Array;
  norm: number;
}

class LocalVisionMatcher {
  private champions: PrecomputedTemplate[] = [];
  private augments: PrecomputedTemplate[] = [];
  private items: PrecomputedTemplate[] = [];
  private dims: VisualFingerprints['dims'] = {
    champions: [12, 7],
    augments: [10, 10],
    items: [10, 10],
  };
  private baseShopSlots: NormalizedBox[] = DEFAULT_SHOP_SLOTS;
  private baseAugmentSlots: NormalizedBox[] = DEFAULT_AUGMENT_SLOTS;
  private baseItemSlots: NormalizedBox[] = DEFAULT_ITEM_BENCH_SLOTS;
  private thresholds = {
    shopMinStd: 14,
    shopConfidence: 0.62,
    augmentMinStd: 16,
    augmentConfidence: 0.72,
    augmentMinHits: 2,
    itemMinStd: 18,
    itemConfidence: 0.75,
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
    };
    if (desk.shopSlots?.length === 5) this.baseShopSlots = desk.shopSlots;
    if (desk.augmentSlots?.length === 3) this.baseAugmentSlots = desk.augmentSlots;
    if (desk.itemSlots?.length) this.baseItemSlots = desk.itemSlots;
  }

  private ensureLoaded(): boolean {
    if (this.loaded) return this.champions.length > 0;
    this.loaded = true;
    this.applySharedVisionConfig();
    const fp = loadFingerprints();
    if (!fp) return false;
    this.dims = fp.dims;
    this.champions = this.prepareTemplates(fp.champions);
    this.augments = this.prepareTemplates(fp.augments);
    this.items = this.prepareTemplates(fp.items);
    return this.champions.length > 0;
  }

  public reloadFingerprints(): void {
    this.loaded = false;
    this.champions = [];
    this.augments = [];
    this.items = [];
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

  private matchBest(vec: Float32Array, templates: PrecomputedTemplate[]): { id: string; score: number } | null {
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
      let dot = 0;
      const tzm = tpl.zeroMean;
      for (let i = 0; i < n; i += 1) {
        dot += zm[i] * tzm[i];
      }
      const score = dot / (norm * tpl.norm);
      if (score > bestScore) {
        bestScore = score;
        bestId = tpl.id;
      }
    }
    return bestId ? { id: bestId, score: bestScore } : null;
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

    return {
      timestamp: Date.now(),
      sourceName,
      tftWindowFound,
      scanDurationMs: Date.now() - started,
      shop,
      augmentModalActive,
      augments: augmentModalActive ? rawAugments : [],
      items,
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

export type ItemCategory = 'component' | 'completed' | 'emblem' | 'artifact';

export type ItemFallbackReason =
  | 'low_confidence'
  | 'ambiguous_margin'
  | 'cross_category_conflict';

export interface ItemMatchThresholds {
  standardConfidence: number;
  emblemConfidence: number;
  artifactConfidence: number;
  standardMinMargin: number;
  specialMinMargin: number;
  crossCategoryMargin: number;
  lowConfidenceFloor: number;
}

export interface ItemCandidateScore {
  id: string;
  category: ItemCategory;
  score: number;
}

export interface MatchedItemDecision {
  status: 'matched';
  itemId: string;
  category: ItemCategory;
  confidence: number;
  margin: number;
}

export interface UnknownItemDecision {
  status: 'unknown';
  category: ItemCategory | 'unknown';
  candidateItemId: string | null;
  confidence: number;
  margin: number;
  reason: ItemFallbackReason;
}

export interface EmptyItemDecision {
  status: 'none';
}

export type ItemMatchDecision =
  | MatchedItemDecision
  | UnknownItemDecision
  | EmptyItemDecision;

export interface ManualItemOverride {
  slot?: number;
  itemId: string;
  name?: string;
  category?: ItemCategory;
}

export interface DetectedItemLike {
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

export interface DetectedLowConfidenceItemLike {
  slot: number;
  status: 'unknown';
  category: ItemCategory | 'unknown';
  candidateItemId: string | null;
  candidateName: string | null;
  confidence: number;
  margin: number;
  reason: ItemFallbackReason;
}

export const ITEM_CATEGORY_LABELS_ZH_TW: Record<ItemCategory, string> = {
  component: '散件',
  completed: '成裝',
  emblem: '徽章',
  artifact: '神器',
};

export const DEFAULT_DESKTOP_ITEM_THRESHOLDS: ItemMatchThresholds = {
  standardConfidence: 0.75,
  emblemConfidence: 0.8,
  artifactConfidence: 0.8,
  standardMinMargin: 0.02,
  specialMinMargin: 0.05,
  crossCategoryMargin: 0.05,
  lowConfidenceFloor: 0.65,
};

export function isValidItemCategory(value: unknown): value is ItemCategory {
  return value === 'component' || value === 'completed' || value === 'emblem' || value === 'artifact';
}

export function isSpecialItemCategory(category: ItemCategory): boolean {
  return category === 'emblem' || category === 'artifact';
}

export function inferItemCategory(
  itemId: string,
  categoryMap?: Readonly<Record<string, string>>,
  itemName?: string,
): ItemCategory {
  const mapped = categoryMap?.[itemId];
  if (isValidItemCategory(mapped)) return mapped;
  const lower = itemId.toLowerCase();
  if (lower.includes('emblem') || Boolean(itemName && itemName.includes('徽章'))) {
    return 'emblem';
  }
  if (lower.includes('artifact')) {
    return 'artifact';
  }
  if (lower.includes('component')) {
    return 'component';
  }
  return 'completed';
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function evaluateItemCandidates(
  candidates: readonly ItemCandidateScore[],
  thresholds: ItemMatchThresholds = DEFAULT_DESKTOP_ITEM_THRESHOLDS,
): ItemMatchDecision {
  let best: ItemCandidateScore | null = null;
  let second: ItemCandidateScore | null = null;
  let bestSpecial: ItemCandidateScore | null = null;

  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.score)) continue;
    if (best === null || candidate.score > best.score) {
      if (best !== null && best.id !== candidate.id) {
        second = best;
      }
      best = candidate;
    } else if (candidate.id !== best.id && (second === null || candidate.score > second.score)) {
      second = candidate;
    }

    if (isSpecialItemCategory(candidate.category)) {
      if (bestSpecial === null || candidate.score > bestSpecial.score) {
        bestSpecial = candidate;
      }
    }
  }

  if (!best) return { status: 'none' };

  const margin = second ? best.score - second.score : best.score;
  const requiredConfidence =
    best.category === 'emblem'
      ? thresholds.emblemConfidence
      : best.category === 'artifact'
        ? thresholds.artifactConfidence
        : thresholds.standardConfidence;

  // Cross-category conflict guard: when a standard item leads only narrowly over
  // a plausible emblem/artifact candidate, fall back to unknown/low-confidence
  // instead of misreporting a standard item.
  if (
    !isSpecialItemCategory(best.category) &&
    bestSpecial !== null &&
    bestSpecial.score >= thresholds.lowConfidenceFloor &&
    best.score - bestSpecial.score < thresholds.crossCategoryMargin
  ) {
    return {
      status: 'unknown',
      category: bestSpecial.category,
      candidateItemId: bestSpecial.id,
      confidence: round2(best.score),
      margin: round3(Math.max(0, best.score - bestSpecial.score)),
      reason: 'cross_category_conflict',
    };
  }

  if (isSpecialItemCategory(best.category)) {
    if (best.score >= requiredConfidence) {
      if (second !== null && margin < thresholds.specialMinMargin) {
        return {
          status: 'unknown',
          category: best.category,
          candidateItemId: best.id,
          confidence: round2(best.score),
          margin: round3(Math.max(0, margin)),
          reason: 'ambiguous_margin',
        };
      }
      return {
        status: 'matched',
        itemId: best.id,
        category: best.category,
        confidence: round2(best.score),
        margin: round3(Math.max(0, margin)),
      };
    }
    if (best.score >= thresholds.lowConfidenceFloor) {
      return {
        status: 'unknown',
        category: best.category,
        candidateItemId: best.id,
        confidence: round2(best.score),
        margin: round3(Math.max(0, margin)),
        reason: 'low_confidence',
      };
    }
    return { status: 'none' };
  }

  if (best.score >= requiredConfidence && (second === null || margin >= thresholds.standardMinMargin)) {
    return {
      status: 'matched',
      itemId: best.id,
      category: best.category,
      confidence: round2(best.score),
      margin: round3(Math.max(0, margin)),
    };
  }

  return { status: 'none' };
}

export function selectPreferredItemDecision(
  primary: ItemMatchDecision,
  secondary: ItemMatchDecision,
): ItemMatchDecision {
  if (primary.status === 'matched') return primary;
  if (secondary.status === 'matched') return secondary;
  if (primary.status === 'unknown' && secondary.status === 'unknown') {
    return primary.confidence >= secondary.confidence ? primary : secondary;
  }
  if (primary.status === 'unknown') return primary;
  if (secondary.status === 'unknown') return secondary;
  return { status: 'none' };
}

export function applyManualItemOverrides<
  TItem extends DetectedItemLike,
  TLow extends DetectedLowConfidenceItemLike = DetectedLowConfidenceItemLike,
>(
  detectedItems: readonly TItem[],
  lowConfidenceItems: readonly TLow[],
  manualOverrides: readonly ManualItemOverride[],
  resolveMeta?: (itemId: string, override: ManualItemOverride) => Partial<TItem>,
): { items: TItem[]; lowConfidenceItems: TLow[] } {
  if (!manualOverrides.length) {
    return {
      items: [...detectedItems],
      lowConfidenceItems: [...lowConfidenceItems],
    };
  }

  const slotOverrides = new Map<number, ManualItemOverride>();
  const unslottedOverrides: ManualItemOverride[] = [];
  for (const override of manualOverrides) {
    if (!override.itemId) continue;
    if (typeof override.slot === 'number' && Number.isInteger(override.slot) && override.slot >= 0) {
      slotOverrides.set(override.slot, override);
    } else {
      unslottedOverrides.push(override);
    }
  }

  const buildManualItem = (slot: number, override: ManualItemOverride): TItem => {
    const resolved: Partial<DetectedItemLike> = resolveMeta?.(override.itemId, override) ?? {};
    const category = override.category ?? resolved.category ?? inferItemCategory(override.itemId, undefined, override.name ?? resolved.name);
    return {
      tier: null,
      avgPlace: null,
      winRate: null,
      top4Rate: null,
      ...resolved,
      slot,
      itemId: override.itemId,
      name: override.name ?? resolved.name ?? override.itemId,
      category,
      confidence: 1,
      manualOverride: true,
    } as TItem;
  };

  const mergedBySlot = new Map<number, TItem>();
  for (const item of detectedItems) {
    if (!slotOverrides.has(item.slot)) {
      mergedBySlot.set(item.slot, item);
    }
  }
  for (const [slot, override] of slotOverrides) {
    mergedBySlot.set(slot, buildManualItem(slot, override));
  }

  const items = [...mergedBySlot.values()].sort((a, b) => a.slot - b.slot);

  // Preserve unslotted manual logged items without duplicating items already present at the same count.
  const autoCounts = new Map<string, number>();
  for (const item of items) {
    autoCounts.set(item.itemId, (autoCounts.get(item.itemId) ?? 0) + 1);
  }
  const manualCounts = new Map<string, number>();
  let nextVirtualSlot = items.reduce((maxSlot, item) => Math.max(maxSlot, item.slot), -1) + 1;
  for (const override of unslottedOverrides) {
    const seenManual = (manualCounts.get(override.itemId) ?? 0) + 1;
    manualCounts.set(override.itemId, seenManual);
    const autoCount = autoCounts.get(override.itemId) ?? 0;
    if (seenManual > autoCount) {
      items.push(buildManualItem(nextVirtualSlot, override));
      nextVirtualSlot += 1;
    }
  }

  const remainingLowConfidence = lowConfidenceItems.filter((entry) => !slotOverrides.has(entry.slot));
  return { items, lowConfidenceItems: remainingLowConfidence };
}

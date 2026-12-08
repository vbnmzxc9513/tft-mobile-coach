import type { CompGuide, LiveCompStat, S19DataBundle } from '../types';
import { getHeroCarryStrategies } from '../../shared/compStrategy';
import type { CompRecommendation } from './compEngine';
import type { LockedCompTarget } from './lockedPlanEngine';
import type { AugmentChoices } from './strategy';

export type AugmentFitLevel = 'unlock' | 'pinned' | 'route' | 'neutral';

export type AugmentFitPinnedTarget = LockedCompTarget | CompGuide | LiveCompStat;

export interface AugmentFitContext {
  pinnedComp?: AugmentFitPinnedTarget | null;
  topViableRoutes?: readonly CompRecommendation[];
  stageNum?: number | null;
  currentLevel?: number | null;
  goldPr?: number | null;
  augmentChoices?: AugmentChoices;
}

export interface AugmentFitResult {
  fitLevel: AugmentFitLevel;
  badge: string | null;
  reasons: string[];
  matchedCompNames: string[];
  suppressed?: boolean;
}

interface OptionalCompVariantCondition {
  kind?: string;
  id?: string;
  reason_zh_tw?: string;
}

interface OptionalCompVariantRule {
  strategy_id?: string;
  label_zh_tw?: string;
  matcher?: {
    guide_ids?: string[];
    main_carry_ids?: string[];
    required_unit_ids?: string[];
    activation_levels?: number[];
  };
  conditions?: {
    required?: OptionalCompVariantCondition[];
    preferred?: OptionalCompVariantCondition[];
  };
}

function isCompGuide(target: AugmentFitPinnedTarget): target is CompGuide {
  return 'carries' in target && 'core_units' in target;
}

function isFast9Style(style: string | undefined, activationLevel?: number | null): boolean {
  if (activationLevel != null && activationLevel >= 9) return true;
  if (!style) return false;
  return style.includes('速9') || style.includes('95');
}

function isLowCostRerollStyle(style: string | undefined, activationLevel?: number | null): boolean {
  if (activationLevel != null && activationLevel <= 6) return true;
  if (!style) return false;
  return style.includes('低費') || style.includes('重抽');
}

function inferGuideActivationBucket(guide: CompGuide): 'reroll' | 'fast8' | 'fast9' | 'other' {
  if (isFast9Style(guide.style)) return 'fast9';
  if (isLowCostRerollStyle(guide.style)) return 'reroll';
  if (guide.style.includes('84') || guide.style.includes('8')) return 'fast8';
  return 'other';
}

function inferCompActivationBucket(activationLevel?: number | null): 'reroll' | 'fast8' | 'fast9' | 'other' {
  if (activationLevel == null) return 'other';
  if (activationLevel >= 9) return 'fast9';
  if (activationLevel <= 6) return 'reroll';
  if (activationLevel === 8) return 'fast8';
  return 'other';
}

function guideMatchesAugment(guide: CompGuide, augmentId: string, augmentName?: string): boolean {
  if (Array.isArray(guide.recommended_augment_ids) && guide.recommended_augment_ids.length > 0) {
    if (guide.recommended_augment_ids.includes(augmentId)) return true;
  }
  if (augmentName && Array.isArray(guide.recommended_augments) && guide.recommended_augments.includes(augmentName)) {
    return true;
  }
  return false;
}

function getGuideNoteForAugment(guide: CompGuide, augmentId: string): string | null {
  const note = guide.recommended_augment_notes?.[augmentId];
  return typeof note === 'string' && note.trim() ? note.trim() : null;
}

function targetMatchesGuide(target: AugmentFitPinnedTarget, guide: CompGuide): boolean {
  if (target.id === guide.id) return true;
  if ('guide' in target && target.guide?.id === guide.id) return true;
  if (isCompGuide(target)) return false;

  const targetBucket = inferCompActivationBucket(target.activationLevel);
  const guideBucket = inferGuideActivationBucket(guide);
  if (targetBucket !== 'other' && guideBucket !== 'other' && targetBucket !== guideBucket) {
    return false;
  }

  const primaryGuideCarry = guide.carries[0]?.champion_id;
  const targetMainCarry = target.strategy?.mainCarryId ?? target.builds[0]?.championId ?? null;
  if (primaryGuideCarry && targetMainCarry && primaryGuideCarry === targetMainCarry) {
    return true;
  }

  const targetUnits = new Set(target.units);
  const sharedCore = guide.core_units.filter((id) => targetUnits.has(id)).length;
  return sharedCore >= 5;
}

function checkSuppression(
  kind: 'fast9' | 'reroll' | 'other',
  context: AugmentFitContext,
): string | null {
  const stageNum = context.stageNum ?? 0;
  const currentLevel = context.currentLevel ?? 0;
  const goldPr = context.goldPr ?? null;

  if (kind === 'fast9' && stageNum >= 4 && (goldPr == null || goldPr < 55)) {
    return goldPr != null
      ? `階段 ${stageNum} 經濟偏低（PR ${goldPr} < 55），暫不推薦速 9 經濟增幅`
      : `階段 ${stageNum} 尚未確認高經濟（需 PR 55+），暫不推薦速 9 經濟增幅`;
  }
  if (kind === 'reroll' && currentLevel >= 7) {
    return `目前 Lv${currentLevel} 已超過 5／6 等低費重抽啟動點，不推薦低費重抽增幅`;
  }
  return null;
}

function getCompVariants(s19: S19DataBundle): OptionalCompVariantRule[] {
  const rules = s19.rules as unknown as { comp_variants?: OptionalCompVariantRule[] };
  return Array.isArray(rules?.comp_variants) ? rules.comp_variants : [];
}

function variantReferencesAugment(variant: OptionalCompVariantRule, augmentId: string): OptionalCompVariantCondition | null {
  const all = [
    ...(variant.conditions?.required ?? []),
    ...(variant.conditions?.preferred ?? []),
  ];
  return all.find((clause) => clause.kind === 'augment' && clause.id === augmentId) ?? null;
}

function targetMatchesVariant(target: AugmentFitPinnedTarget, variant: OptionalCompVariantRule): boolean {
  const matcher = variant.matcher;
  if (!matcher) return false;
  if (matcher.guide_ids?.includes(target.id)) return true;
  if ('guide' in target && target.guide && matcher.guide_ids?.includes(target.guide.id)) return true;
  if (isCompGuide(target)) return false;

  if (matcher.activation_levels?.length && target.activationLevel != null && !matcher.activation_levels.includes(target.activationLevel)) {
    return false;
  }
  if (matcher.required_unit_ids?.length) {
    const unitSet = new Set(target.units);
    if (!matcher.required_unit_ids.every((id) => unitSet.has(id))) return false;
  }
  if (matcher.main_carry_ids?.length) {
    const mainCarry = target.strategy?.mainCarryId ?? target.builds[0]?.championId;
    if (!mainCarry || !matcher.main_carry_ids.includes(mainCarry)) return false;
  }
  return Boolean(matcher.required_unit_ids?.length || matcher.main_carry_ids?.length);
}

const FIT_PRIORITY: Record<AugmentFitLevel, number> = {
  pinned: 3,
  unlock: 2,
  route: 1,
  neutral: 0,
};

export function getAugmentFitPriority(level: AugmentFitLevel): number {
  return FIT_PRIORITY[level];
}

export function evaluateAugmentFit(
  augmentId: string | null | undefined,
  s19: S19DataBundle | null | undefined,
  context: AugmentFitContext = {},
): AugmentFitResult {
  if (!augmentId || !s19) {
    return { fitLevel: 'neutral', badge: null, reasons: [], matchedCompNames: [] };
  }

  const augmentEntry = s19.catalog.augments?.find((entry) => entry.id === augmentId);
  const augmentName = augmentEntry?.name;
  const championNames = new Map(s19.catalog.champions.map((champ) => [champ.id, champ.name]));
  const reasons: string[] = [];
  const matchedCompNames: string[] = [];
  const pushComp = (name: string) => {
    if (name && !matchedCompNames.includes(name)) matchedCompNames.push(name);
  };
  const pushReason = (reason: string) => {
    if (reason && !reasons.includes(reason)) reasons.push(reason);
  };

  // 1. Hero carry strategy augment -> unlocks dedicated hero carry route (requires confirmation)
  const heroStrategies = getHeroCarryStrategies(s19.rules, s19.current?.set);
  const heroRule = heroStrategies.find((rule) => rule.required_augment_id === augmentId);
  if (heroRule) {
    const champName = championNames.get(heroRule.champion_id) ?? heroRule.champion_id;
    const choice = context.augmentChoices?.[augmentId];
    const currentLevel = context.currentLevel ?? 0;
    const suppressed = currentLevel >= 7 && heroRule.activation_level <= 6;
    pushComp(`${champName} 專屬主C`);
    if (suppressed) {
      pushReason(`目前 Lv${currentLevel} 已超過 ${champName} ${heroRule.activation_level} 等英雄增幅啟動點`);
      return {
        fitLevel: 'neutral',
        badge: null,
        reasons,
        matchedCompNames,
        suppressed: true,
      };
    }
    if (choice === 'selected') {
      pushReason(`已確認選取，解鎖「${champName}」${heroRule.activation_level} 等專屬主C玩法`);
    } else if (choice === 'missing') {
      pushReason(`已標記未選（原可解鎖「${champName}」${heroRule.activation_level} 等專屬玩法）`);
    } else {
      pushReason(`解鎖「${champName}」${heroRule.activation_level} 等專屬主C玩法（選取後請於狀態欄確認）`);
    }
    return {
      fitLevel: 'unlock',
      badge: '解鎖專屬玩法',
      reasons,
      matchedCompNames,
    };
  }

  const guides = s19.comps?.comps ?? [];
  const variants = getCompVariants(s19);
  const suppressedReasons: string[] = [];

  // 2. Pinned comp / guide check
  const pinned = context.pinnedComp ?? null;
  if (pinned) {
    let pinnedMatched = false;
    let pinnedBucket: 'fast9' | 'reroll' | 'other' = 'other';
    let pinnedNote: string | null = null;

    if (isCompGuide(pinned)) {
      if (guideMatchesAugment(pinned, augmentId, augmentName)) {
        pinnedMatched = true;
        const b = inferGuideActivationBucket(pinned);
        pinnedBucket = b === 'fast9' || b === 'reroll' ? b : 'other';
        pinnedNote = getGuideNoteForAugment(pinned, augmentId);
      }
    } else {
      if ('guide' in pinned && pinned.guide && guideMatchesAugment(pinned.guide, augmentId, augmentName)) {
        pinnedMatched = true;
        const b = inferGuideActivationBucket(pinned.guide);
        pinnedBucket = b === 'fast9' || b === 'reroll' ? b : 'other';
        pinnedNote = getGuideNoteForAugment(pinned.guide, augmentId);
      } else {
        const matchedGuide = guides.find((guide) => targetMatchesGuide(pinned, guide) && guideMatchesAugment(guide, augmentId, augmentName));
        if (matchedGuide) {
          pinnedMatched = true;
          const b = inferGuideActivationBucket(matchedGuide);
          pinnedBucket = b === 'fast9' || b === 'reroll' ? b : 'other';
          pinnedNote = getGuideNoteForAugment(matchedGuide, augmentId);
        }
      }
      if (!pinnedMatched) {
        const matchedVariant = variants.find((variant) => variantReferencesAugment(variant, augmentId) && targetMatchesVariant(pinned, variant));
        if (matchedVariant) {
          pinnedMatched = true;
          const b = inferCompActivationBucket(pinned.activationLevel);
          pinnedBucket = b === 'fast9' || b === 'reroll' ? b : 'other';
          pinnedNote = variantReferencesAugment(matchedVariant, augmentId)?.reason_zh_tw ?? null;
        }
      }
    }

    if (pinnedMatched) {
      const suppression = checkSuppression(pinnedBucket, context);
      if (suppression) {
        suppressedReasons.push(suppression);
      } else {
        pushComp(pinned.name);
        pushReason(pinnedNote ? `契合目前目標《${pinned.name}》：${pinnedNote}` : `契合目前目標《${pinned.name}》推薦增幅`);
        return {
          fitLevel: 'pinned',
          badge: '契合目前目標',
          reasons,
          matchedCompNames,
        };
      }
    }
  }

  // 3. Viable top routes (or curated guides when browsing outside active routes)
  const hasActiveMatchTiming = Boolean((context.stageNum ?? 0) > 0 && (context.currentLevel ?? 0) > 0);
  const topRoutes = context.topViableRoutes;

  if (topRoutes && (topRoutes.length > 0 || hasActiveMatchTiming)) {
    for (const route of topRoutes) {
      const comp = route.comp;
      const bucket = inferCompActivationBucket(comp.activationLevel);
      const kind = bucket === 'fast9' || bucket === 'reroll' ? bucket : 'other';

      const matchedGuide = guides.find((guide) => targetMatchesGuide(comp, guide) && guideMatchesAugment(guide, augmentId, augmentName));
      const matchedVariant = variants.find((variant) => variantReferencesAugment(variant, augmentId) && targetMatchesVariant(comp, variant));
      if (!matchedGuide && !matchedVariant) continue;

      const effectiveKind = matchedGuide
        ? (inferGuideActivationBucket(matchedGuide) === 'fast9' ? 'fast9'
          : inferGuideActivationBucket(matchedGuide) === 'reroll' ? 'reroll' : kind)
        : kind;
      const suppression = checkSuppression(effectiveKind, context);
      if (suppression) {
        if (!suppressedReasons.includes(suppression)) suppressedReasons.push(suppression);
        continue;
      }

      pushComp(comp.name);
      const note = matchedGuide
        ? getGuideNoteForAugment(matchedGuide, augmentId)
        : variantReferencesAugment(matchedVariant!, augmentId)?.reason_zh_tw ?? null;
      pushReason(note ? `契合候選《${comp.name}》：${note}` : `契合目前候選路線《${comp.name}》`);
    }
  } else {
    // No active viable route list (e.g. StatsTab browsing or pre-telemetry 2-1): match curated guides & variants
    for (const guide of guides) {
      if (!guideMatchesAugment(guide, augmentId, augmentName)) continue;
      const b = inferGuideActivationBucket(guide);
      const kind = b === 'fast9' || b === 'reroll' ? b : 'other';
      const suppression = checkSuppression(kind, context);
      if (suppression) {
        if (!suppressedReasons.includes(suppression)) suppressedReasons.push(suppression);
        continue;
      }
      pushComp(guide.name);
      const note = getGuideNoteForAugment(guide, augmentId);
      pushReason(note ? `《${guide.name}》：${note}` : `適用攻略《${guide.name}》`);
    }

    for (const variant of variants) {
      const clause = variantReferencesAugment(variant, augmentId);
      if (!clause) continue;
      const label = variant.label_zh_tw || variant.strategy_id || '';
      if (label) pushComp(label);
      if (clause.reason_zh_tw) pushReason(clause.reason_zh_tw);
    }
  }

  if (matchedCompNames.length > 0) {
    return {
      fitLevel: 'route',
      badge: topRoutes && (topRoutes.length > 0 || hasActiveMatchTiming) ? '契合候選路線' : '適用攻略',
      reasons,
      matchedCompNames,
    };
  }

  if (suppressedReasons.length > 0) {
    return {
      fitLevel: 'neutral',
      badge: null,
      reasons: suppressedReasons,
      matchedCompNames: [],
      suppressed: true,
    };
  }

  return {
    fitLevel: 'neutral',
    badge: null,
    reasons: [],
    matchedCompNames: [],
  };
}

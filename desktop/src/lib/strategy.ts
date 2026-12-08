import type { CompGuide, LiveCompStat, S19DataBundle } from '../types';
import { evaluateUnlockRequirements, getCompCoreIds, type UnlockTaskResolution } from './unlockState';
import type { MatchSpecialState } from './matchSpecials';
import {
  getHeroCarryStrategies,
  getStableStrategyId,
  withCompStrategy,
  type HeroCarryRulesInput,
  type StrategyComp,
} from '../../shared/compStrategy';
import {
  evaluateCompVariants,
  type CompVariantEvaluation,
  type CompVariantRulesInput,
  type MatchSpecialContext,
  type VariantTargetComp,
  type VariantType,
} from '../../shared/compVariants';

export type AugmentChoice = 'selected' | 'missing' | 'unknown';
export type AugmentChoices = Readonly<Partial<Record<string, Exclude<AugmentChoice, 'unknown'>>>>;

export interface CompVariantSummary {
  familyId: string;
  strategyId: string;
  variantType: VariantType;
  label: string;
  activeLabels: string[];
  scoreDelta: number;
  fitReasons: string[];
  holderGuidance: string[];
  standardFallbackLabel: string | null;
  alternativeNotes: string[];
}

export function getStrategyAugmentIds(rules?: HeroCarryRulesInput, set?: number): string[] {
  return [...new Set(getHeroCarryStrategies(rules, set).map((rule) => rule.required_augment_id))];
}

export function buildCatalogItemNameMap(catalog?: S19DataBundle['catalog'] | null): Map<string, string> {
  const names = new Map<string, string>();
  for (const item of catalog?.components ?? []) names.set(item.id, item.name);
  for (const item of catalog?.craftable_items ?? []) names.set(item.id, item.name);
  for (const item of catalog?.items ?? []) names.set(item.id, item.name);
  return names;
}

export function buildMatchSpecialContext(params: {
  specialState?: MatchSpecialState | null;
  equippedItemIds?: readonly string[];
  augmentChoices?: AugmentChoices;
  unlockTasks?: UnlockTaskResolution;
  extraContext?: MatchSpecialContext | null;
}): MatchSpecialContext {
  const { specialState, equippedItemIds, augmentChoices, unlockTasks, extraContext } = params;
  const unlockedChampionIds = [
    ...(unlockTasks
      ? Object.entries(unlockTasks.statuses)
        .filter(([, status]) => status === 'unlocked')
        .map(([id]) => id)
      : []),
    ...(extraContext?.unlockedChampionIds ?? []),
  ];

  return {
    emblems: extraContext?.emblems ?? specialState?.emblems ?? [],
    artifacts: extraContext?.artifacts ?? specialState?.artifacts ?? [],
    equippedItemIds: extraContext?.equippedItemIds ?? equippedItemIds ?? [],
    selectedAugmentIds: extraContext?.selectedAugmentIds,
    augmentChoices: extraContext?.augmentChoices ?? augmentChoices,
    openingEncounterId: extraContext?.openingEncounterId ?? specialState?.openingEncounterId ?? null,
    unlockedChampionIds: [...new Set(unlockedChampionIds)],
  };
}

export function buildCompVariantSummary(
  s19: S19DataBundle,
  evaluation: CompVariantEvaluation,
): CompVariantSummary | null {
  if (!evaluation.matchedFamilyId || !evaluation.activeVariant) return null;

  const champNames = new Map(s19.catalog.champions.map((unit) => [unit.id, unit.name]));
  const itemNames = buildCatalogItemNameMap(s19.catalog);
  const holderGuidance: string[] = [];

  for (const cond of evaluation.matchedConditions) {
    if (cond.clause.kind !== 'emblem' && cond.clause.kind !== 'artifact') continue;
    const itemName = itemNames.get(cond.clause.id) ?? cond.clause.id;
    const recNames = (cond.clause.recommended_holder_ids ?? []).map((id) => champNames.get(id) ?? id);
    const assignedNames = cond.assignedHolders.map((id) => champNames.get(id) ?? id);

    if (assignedNames.length > 0 && cond.holderMatched) {
      holderGuidance.push(`「${itemName}」已交給建議攜帶者 ${assignedNames.join('、')}`);
    } else if (assignedNames.length > 0 && recNames.length > 0) {
      holderGuidance.push(`「${itemName}」目前由 ${assignedNames.join('、')} 攜帶（建議攜帶者：${recNames.join('／')}）`);
    } else if (recNames.length > 0) {
      holderGuidance.push(
        `「${itemName}」建議攜帶者：${recNames.join('／')}${cond.clause.max_useful_count === 1 ? '（擇一即可）' : ''}`,
      );
    }
  }

  return {
    familyId: evaluation.matchedFamilyId,
    strategyId: evaluation.activeVariant.strategy_id,
    variantType: evaluation.activeVariant.variant_type,
    label: evaluation.activeVariant.label_zh_tw,
    activeLabels: evaluation.activeVariants.map((rule) => rule.label_zh_tw),
    scoreDelta: evaluation.scoreDelta,
    fitReasons: [...evaluation.fitReasons],
    holderGuidance,
    standardFallbackLabel: evaluation.standardFallbackLabel,
    alternativeNotes: evaluation.alternativeNotes.map((note) => note.reason_zh_tw),
  };
}

export function evaluateCompEligibility(
  set: number,
  comp: StrategyComp | null | undefined,
  choices: AugmentChoices = {},
  rules?: HeroCarryRulesInput & CompVariantRulesInput,
  specialContext?: MatchSpecialContext | null,
) {
  const strategies = getHeroCarryStrategies(rules, set);
  const strategyId = comp ? getStableStrategyId(set, comp, strategies) : null;
  const requirement = strategies.find((rule) => rule.strategy_id === strategyId);
  if (requirement && choices[requirement.required_augment_id] !== 'selected') {
    return {
      status: choices[requirement.required_augment_id] === 'missing' ? 'unavailable' : 'pending_confirmation',
      augmentId: requirement.required_augment_id,
    } as const;
  }
  if (comp) {
    const variantEval = evaluateCompVariants(
      set,
      comp as VariantTargetComp,
      specialContext ?? { augmentChoices: choices },
      rules,
    );
    if (variantEval.blocked) {
      return {
        status: 'variant_blocked',
        reasons: variantEval.blockReasons,
      } as const;
    }
  }
  return { status: 'eligible' } as const;
}

export function describeCompBlock(
  eligibility: ReturnType<typeof evaluateCompEligibility>,
  augments: ReadonlyArray<{ id: string; name: string }>,
): string | null {
  if (eligibility.status === 'eligible') return null;
  if (eligibility.status === 'variant_blocked') {
    return eligibility.reasons.join('；') || '未滿足此變體必要條件';
  }
  const name = augments.find((augment) => augment.id === eligibility.augmentId)?.name ?? eligibility.augmentId;
  return eligibility.status === 'unavailable' ? `本局未選「${name}」` : `需確認已選「${name}」`;
}

export function describeRouteBlock(
  s19: S19DataBundle,
  route: LiveCompStat | CompGuide | null | undefined,
  choices?: AugmentChoices,
  unlockTasks?: UnlockTaskResolution,
  specialContext?: MatchSpecialContext | null,
): string | null {
  if (!route) return null;
  const effectiveSpecialContext = specialContext ?? buildMatchSpecialContext({
    augmentChoices: choices,
    unlockTasks,
  });

  const setNumber = s19.current?.set ?? s19.catalog?.set ?? s19.rules?.set;

  if ('carries' in route) {
    const variantEval = evaluateCompVariants(setNumber, route, effectiveSpecialContext, s19.rules);
    if (variantEval.blocked) return variantEval.blockReasons.join('；');
    const builds = [...route.carries, ...route.tanks].map((unit) => ({ championId: unit.champion_id }));
    const unlock = evaluateUnlockRequirements(getCompCoreIds({ units: route.core_units, builds }), unlockTasks);
    return unlock.blocked ? unlock.blockingReasons.join('；') : null;
  }
  const augment = describeCompBlock(
    evaluateCompEligibility(setNumber, route, choices, s19.rules, effectiveSpecialContext),
    s19.catalog.augments,
  );
  if (augment) return augment;
  const champions = new Map(s19.catalog.champions.map((champion) => [champion.id, champion]));
  const unlock = evaluateUnlockRequirements(getCompCoreIds(withCompStrategy(route, champions, setNumber, s19.rules)), unlockTasks);
  return unlock.blocked ? unlock.blockingReasons.join('；') : null;
}

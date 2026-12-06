import type { CompGuide, LiveCompStat, S19DataBundle } from '../types';
import { evaluateUnlockRequirements, getCompCoreIds, type UnlockTaskResolution } from './unlockState';
import { getStableStrategyId, heroCarryRules, withCompStrategy, type StrategyComp } from '../../electron/compStrategy';

export type AugmentChoice = 'selected' | 'missing' | 'unknown';
export type AugmentChoices = Readonly<Partial<Record<string, Exclude<AugmentChoice, 'unknown'>>>>;

const augmentRequirements = heroCarryRules;

export function getStrategyAugmentIds(set: number): string[] {
  return [...new Set(augmentRequirements.filter((rule) => rule.set === set).map((rule) => rule.augmentId))];
}

export function evaluateCompEligibility(set: number, comp: StrategyComp | null | undefined, choices: AugmentChoices = {}) {
  const strategyId = comp ? getStableStrategyId(set, comp) : null;
  const requirement = augmentRequirements.find((rule) => rule.set === set && rule.strategyId === strategyId);
  if (!requirement || choices[requirement.augmentId] === 'selected') return { status: 'eligible' } as const;
  return {
    status: choices[requirement.augmentId] === 'missing' ? 'unavailable' : 'pending_confirmation',
    augmentId: requirement.augmentId,
  } as const;
}

export function describeCompBlock(
  eligibility: ReturnType<typeof evaluateCompEligibility>,
  augments: ReadonlyArray<{ id: string; name: string }>,
): string | null {
  if (eligibility.status === 'eligible') return null;
  const name = augments.find((augment) => augment.id === eligibility.augmentId)?.name ?? eligibility.augmentId;
  return eligibility.status === 'unavailable' ? `本局未選「${name}」` : `需確認已選「${name}」`;
}

export function describeRouteBlock(
  s19: S19DataBundle, route: LiveCompStat | CompGuide | null | undefined,
  choices?: AugmentChoices, unlockTasks?: UnlockTaskResolution,
): string | null {
  if (!route) return null;
  if ('carries' in route) {
    const builds = [...route.carries, ...route.tanks].map((unit) => ({ championId: unit.champion_id }));
    const unlock = evaluateUnlockRequirements(getCompCoreIds({ units: route.core_units, builds }), unlockTasks);
    return unlock.blocked ? unlock.blockingReasons.join('；') : null;
  }
  const augment = describeCompBlock(evaluateCompEligibility(s19.current.set, route, choices), s19.catalog.augments);
  if (augment) return augment;
  const champions = new Map(s19.catalog.champions.map((champion) => [champion.id, champion]));
  const unlock = evaluateUnlockRequirements(getCompCoreIds(withCompStrategy(route, champions, s19.current.set)), unlockTasks);
  return unlock.blocked ? unlock.blockingReasons.join('；') : null;
}

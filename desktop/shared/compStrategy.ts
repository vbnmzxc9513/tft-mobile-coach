interface StrategyChampion {
  id: string;
  cost: number;
  unlock?: { required_level: number };
}

interface StrategyBuild {
  championId: string;
  cost: number;
  roleLabel: string;
  itemIds?: string[];
}

export interface CompStrategy {
  mainCarryId: string | null;
  mainTankId: string | null;
  rerollTargetIds: string[];
  lateAdditionIds: string[];
}

export interface StrategyComp {
  id: string;
  activationLevel: number;
  units: string[];
  builds: StrategyBuild[];
  strategy?: CompStrategy;
}

export interface HeroCarryStrategyRule {
  strategy_id: string;
  champion_id: string;
  activation_level: number;
  activation_levels?: number[];
  required_augment_id: string;
  companion_id?: string;
  offensive_item_ids: string[];
}

export interface StrategyRulesSource {
  set?: number;
  hero_carry_strategies?: readonly HeroCarryStrategyRule[];
}

export type HeroCarryRulesInput =
  | StrategyRulesSource
  | readonly HeroCarryStrategyRule[]
  | null
  | undefined;

export function getHeroCarryStrategies(
  rules?: HeroCarryRulesInput,
  set?: number,
): readonly HeroCarryStrategyRule[] {
  if (!rules) return [];
  if (Array.isArray(rules)) return rules;
  const source = rules as StrategyRulesSource;
  if (typeof set === 'number' && source.set !== set) {
    return [];
  }
  return Array.isArray(source.hero_carry_strategies) ? source.hero_carry_strategies : [];
}

export function matchHeroCarryStrategy(
  comp: Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'>,
  strategies: readonly HeroCarryStrategyRule[],
): HeroCarryStrategyRule | null {
  return strategies.find((rule) => {
    const allowedLevels = Array.isArray(rule.activation_levels) && rule.activation_levels.length > 0
      ? rule.activation_levels
      : [rule.activation_level];
    if (
      !allowedLevels.includes(comp.activationLevel)
      || !comp.units.includes(rule.champion_id)
      || (rule.companion_id && !comp.units.includes(rule.companion_id))
    ) {
      return false;
    }
    const build = comp.builds.find((entry) => entry.championId === rule.champion_id);
    const signatureItems = new Set(
      build?.itemIds?.filter((id) => rule.offensive_item_ids.includes(id)),
    );
    return signatureItems.size >= 2 || comp.strategy?.mainCarryId === rule.champion_id;
  }) ?? null;
}

export function getStableStrategyId(
  comp: Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'>,
  rules?: HeroCarryRulesInput,
): string | null;
export function getStableStrategyId(
  set: number,
  comp: Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'>,
  rules?: HeroCarryRulesInput,
): string | null;
export function getStableStrategyId(
  setOrComp: number | Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'>,
  compOrRules?:
    | Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'>
    | HeroCarryRulesInput,
  maybeRules?: HeroCarryRulesInput,
): string | null {
  const set = typeof setOrComp === 'number' ? setOrComp : undefined;
  const comp = typeof setOrComp === 'number'
    ? (compOrRules as Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'> | undefined)
    : setOrComp;
  const rules = typeof setOrComp === 'number'
    ? maybeRules
    : (compOrRules as HeroCarryRulesInput);
  if (!comp) return null;
  return matchHeroCarryStrategy(comp, getHeroCarryStrategies(rules, set))?.strategy_id ?? null;
}

export function withCompStrategy<T extends StrategyComp>(
  comp: T,
  champions: ReadonlyMap<string, StrategyChampion>,
  rulesOrSet?: HeroCarryRulesInput | number,
  maybeRules?: HeroCarryRulesInput,
): T & { strategy: CompStrategy } {
  const set = typeof rulesOrSet === 'number' ? rulesOrSet : undefined;
  const rules = typeof rulesOrSet === 'number' ? maybeRules : rulesOrSet;
  const matchedRule = matchHeroCarryStrategy(comp, getHeroCarryStrategies(rules, set));
  if (comp.strategy && !matchedRule) return { ...comp, strategy: comp.strategy };

  const rerollCost = comp.activationLevel >= 5 && comp.activationLevel <= 7 ? comp.activationLevel - 4 : null;
  const deferred = (id: string, cost: number) =>
    (rerollCost != null && cost >= 4) || (champions.get(id)?.unlock?.required_level ?? 0) > comp.activationLevel;
  const activeBuilds = comp.builds.filter((build) => !deferred(build.championId, build.cost));
  const isTank = (build: StrategyBuild) => build.roleLabel.includes('坦');
  const heroCarryId = matchedRule?.champion_id;
  const heroCarry = activeBuilds.find((build) => build.championId === heroCarryId);
  const mainCarry = heroCarry ?? activeBuilds.find((build) => build.roleLabel === '核心主C')
    ?? activeBuilds.find((build) => !isTank(build));
  const mainTank = activeBuilds.find((build) => build !== mainCarry && isTank(build));
  const priorityBuilds = [mainCarry, mainTank, ...activeBuilds];
  const rerollTargetIds = [...new Set(priorityBuilds.flatMap((build) =>
    build && build.cost === rerollCost ? [build.championId] : []))];
  const lateAdditionIds = [...new Set([...comp.units, ...comp.builds.map((build) => build.championId)])].filter((id) => {
    const champion = champions.get(id);
    return champion && id !== mainCarry?.championId && id !== mainTank?.championId
      && (champion.cost >= 5 || deferred(id, champion.cost));
  });

  return {
    ...comp,
    strategy: {
      mainCarryId: mainCarry?.championId ?? null,
      mainTankId: mainTank?.championId ?? null,
      rerollTargetIds,
      lateAdditionIds,
    },
    builds: comp.builds.map((build) => ({
      ...build,
      roleLabel: build === mainCarry ? '核心主C' : build === mainTank ? '核心主坦'
        : lateAdditionIds.includes(build.championId) ? '後期補強'
        : isTank(build) ? '副坦／核心' : '副C／核心',
    })),
  };
}

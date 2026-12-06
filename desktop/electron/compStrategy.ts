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

// These carry signatures are verified against the S19 catalog HeroAugment
// descriptions and bundled live-composition builds. Cluster IDs and the original
// tank role label are not stable gameplay identities. Ordinary tank builds must
// remain available without a hero augment.
export const heroCarryRules = [
  { set: 19, strategyId: 'set19.annie.hero-carry', championId: 'DA_Annie19', level: 6,
    augmentId: 'DA_Annie19_HeroAugment', companionId: 'DA_Tibbers19',
    offensiveItems: ['DA_JeweledGauntlet', 'DA_SpearOfShojin', 'DA_StrikersFlail'] },
  { set: 19, strategyId: 'set19.renekton.hero-carry', championId: 'DA_Renekton19', level: 6,
    augmentId: 'DA_Renekton19_HeroAugment',
    offensiveItems: ['DA_HandOfJustice', 'DA_InfinityEdge', 'DA_LastWhisper', 'DA_SteraksGage'] },
  { set: 19, strategyId: 'set19.olaf.hero-carry', championId: 'DA_Olaf19', level: 5,
    augmentId: 'DA_Olaf19_HeroAugment',
    offensiveItems: ['DA_GiantSlayer', 'DA_GuinsoosRageblade', 'DA_KrakensFury'] },
  { set: 19, strategyId: 'set19.lillia.hero-carry', championId: 'DA_Lillia19', level: 5,
    augmentId: 'DA_Lillia19_HeroAugment',
    offensiveItems: ['DA_ArchangelsStaff', 'DA_Bloodthirster', 'DA_TitansResolve'] },
  { set: 19, strategyId: 'set19.elise.hero-carry', championId: 'DA_Elise19', level: 5,
    augmentId: 'DA_Elise19_HeroAugment',
    offensiveItems: ['DA_HandOfJustice', 'DA_JeweledGauntlet', 'DA_StrikersFlail'] },
  { set: 19, strategyId: 'set19.sett.hero-carry', championId: 'DA_Sett19', level: 5,
    augmentId: 'DA_Sett19_HeroAugment',
    offensiveItems: ['DA_HandOfJustice', 'DA_InfinityEdge', 'DA_StrikersFlail'] },
];

export function getStableStrategyId(set: number, comp: Pick<StrategyComp, 'activationLevel' | 'units' | 'builds' | 'strategy'>): string | null {
  return heroCarryRules.find((rule) => {
    if (rule.set !== set || rule.level !== comp.activationLevel || !comp.units.includes(rule.championId)
      || (rule.companionId && !comp.units.includes(rule.companionId))) return false;
    const build = comp.builds.find((entry) => entry.championId === rule.championId);
    const signatureItems = new Set(build?.itemIds?.filter((id) => rule.offensiveItems.includes(id)));
    return signatureItems.size >= 2 || comp.strategy?.mainCarryId === rule.championId;
  })?.strategyId ?? null;
}

export function withCompStrategy<T extends StrategyComp>(
  comp: T,
  champions: ReadonlyMap<string, StrategyChampion>,
  set: number,
): T & { strategy: CompStrategy } {
  const stableId = getStableStrategyId(set, comp);
  if (comp.strategy && !stableId) return { ...comp, strategy: comp.strategy };

  const rerollCost = comp.activationLevel >= 5 && comp.activationLevel <= 7 ? comp.activationLevel - 4 : null;
  const deferred = (id: string, cost: number) =>
    (rerollCost != null && cost >= 4) || (champions.get(id)?.unlock?.required_level ?? 0) > comp.activationLevel;
  const activeBuilds = comp.builds.filter((build) => !deferred(build.championId, build.cost));
  const isTank = (build: StrategyBuild) => build.roleLabel.includes('坦');
  const heroCarryId = heroCarryRules.find((rule) => rule.strategyId === stableId)?.championId;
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

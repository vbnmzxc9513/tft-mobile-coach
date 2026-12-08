import type { LiveCompStat, LiveDetectionFrame, S19DataBundle } from '../types';
import type { CompRecommendation } from './compEngine';
import { countUnits } from './lockedPlanEngine';
import type { UnlockTaskResolution } from './unlockState';

export function collectExplorationEvidence(
  catalog: S19DataBundle['catalog'],
  board: string[],
  bench: string[],
  selected: string[],
  detection: LiveDetectionFrame | null,
  gold: number | null,
  boardCopies: string[] = [...new Set(board)],
) {
  const champions = new Map(catalog.champions.map((unit) => [unit.id, unit]));
  const recipes = new Map(catalog.craftable_items.map((item) => [item.id, item]));
  const componentIds = new Set(catalog.components.map((item) => item.id));
  const components = countUnits(selected.filter((id) => componentIds.has(id)));
  const detectedItems = (detection?.items ?? []).map((item) => item.itemId);
  for (const [id, count] of countUnits(detectedItems.filter((id) => componentIds.has(id)))) {
    components.set(id, Math.max(count, components.get(id) ?? 0));
  }

  const shopCosts = new Map<string, number[]>();
  for (const slot of detection?.shop ?? []) {
    if (!slot.championId || slot.empty) continue;
    const cost = slot.cost ?? champions.get(slot.championId)?.cost;
    const costs = shopCosts.get(slot.championId) ?? [];
    if (cost != null && cost > 0) costs.push(cost);
    shopCosts.set(slot.championId, costs);
  }
  for (const costs of shopCosts.values()) costs.sort((a, b) => a - b);
  const affordableShop = new Set([...shopCosts].filter(([, costs]) =>
    gold != null && costs.length > 0 && costs[0] <= gold).map(([id]) => id));

  return {
    champions, recipes, components, shopCosts, affordableShop, gold,
    board: new Set(board),
    owned: countUnits([...boardCopies, ...bench]),
    finished: new Set(detectedItems.filter((id) => !componentIds.has(id))),
  };
}

export function evaluateRouteReadiness(
  comp: LiveCompStat,
  evidence: ReturnType<typeof collectExplorationEvidence>,
  level: number,
  hp: number | null,
  stage: number,
  unlockTasks?: UnlockTaskResolution,
  variantEvaluatedItemIds?: ReadonlySet<string>,
) {
  const { champions, recipes, components, shopCosts, affordableShop, gold, board, owned, finished } = evidence;
  const core = new Map(comp.builds.filter((build) => !comp.strategy?.lateAdditionIds.includes(build.championId))
    .map((build) => [build.championId, build]));
  const registeredCore: string[] = [];
  const missingCore: string[] = [];
  let hasUnlockCore = false;
  let missingCoreCost = 0;
  let unitFit = 0;
  let upgradeFit = 0;
  let partialGearFit = 0;
  let finishedCount = 0;
  let equippedItem: string | undefined;
  let craftableItem: string | undefined;
  const visibleCore: string[] = [];
  const affordableCore: string[] = [];
  const pairs: string[] = [];
  const upgrades: Array<{ name: string; copies: 3 | 9 }> = [];
  let upgradeBudget = gold ?? 0;
  for (const id of new Set([...core.keys(), ...comp.units])) {
    const build = core.get(id);
    const champion = champions.get(id);
    const name = build?.championName ?? champion?.name ?? id;
    const count = owned.get(id) ?? 0;
    const available = affordableShop.has(id);
    if (build) {
      if (count) registeredCore.push(name);
      else {
        missingCore.push(name);
        hasUnlockCore ||= Boolean(champion?.unlockable && unlockTasks?.statuses[id] !== 'unlocked');
        missingCoreCost += champion?.cost ?? build.cost;
        if (available) affordableCore.push(name);
        else if (shopCosts.has(id)) visibleCore.push(name);
      }
    }

    if (count) unitFit += build ? (board.has(id) ? 16 : 13) : (board.has(id) ? 6 : 4);
    else if (available) unitFit += build ? 7 : 2;
    else if (gold == null && shopCosts.has(id) && build) unitFit += 2;

    if (count === 2 || count === 7 || count === 8) {
      const target = count === 2 ? 3 : 9;
      if (count === 2) pairs.push(name);
      upgradeFit += build ? 6 : 3;
      const needed = target - count;
      const costs = shopCosts.get(id) ?? [];
      const total = costs.slice(0, needed).reduce((sum, cost) => sum + cost, 0);
      if (costs.length >= needed && total <= upgradeBudget) {
        upgrades.push({ name, copies: target });
        upgradeFit += build ? 6 : 4;
        upgradeBudget -= total;
      }
    }
  }

  // Show one affordable recipe. Multiple recipes may compete for the same components.
  const recommendedItems = new Map([...core.values()].flatMap((build) =>
    build.itemIds.map((id, index) => [id, build.items[index]] as const)));
  for (const [id, name] of recommendedItems) {
    const recipe = recipes.get(id);
    if (finished.has(id)) {
      equippedItem ??= recipe?.name ?? name;
      if (!variantEvaluatedItemIds?.has(id)) {
        finishedCount += 1;
      }
    } else if (recipe?.components.length) {
      const needed = [...countUnits(recipe.components)];
      if (needed.every(([part, count]) => (components.get(part) ?? 0) >= count)) {
        craftableItem ??= recipe.name;
      } else if (needed.some(([part]) => components.has(part))) {
        partialGearFit = 2;
      }
    }
  }

  const levelsAway = Math.max(0, comp.activationLevel - level);
  const healthPressure = hp == null ? 0 : Math.max(0, Math.min(1, (60 - hp) / 25));
  // A first-copy cost is a lower bound. XP, unlocks and shop rolls have separate costs.
  const cashGap = gold == null ? 0 : Math.min(10, Math.max(0, missingCoreCost - gold) * (stage >= 4 ? 1 : 0.45));
  const riskPenalty = cashGap + levelsAway * (healthPressure * 7 + (stage >= 4 ? 2 : 0));
  const canChaseCeiling = levelsAway === 0 || (
    (hp == null || hp > 35) &&
    (stage < 4 || gold == null || gold >= missingCoreCost) &&
    (comp.activationLevel < 9 || (hp != null && hp >= 50 && gold != null && gold >= 40))
  );

  return {
    registeredCore, missingCore, upgrades, pairs, affordableCore, visibleCore, equippedItem, craftableItem,
    hasUnlockCore, levelsAway, riskPenalty, canChaseCeiling,
    unitFit: Math.min(44, unitFit + Math.min(14, upgradeFit)),
    upgradeFit: Math.min(16, upgradeFit),
    itemFit: Math.min(24, finishedCount * 10 + (craftableItem ? 9 : partialGearFit)),
  };
}

type ExplorationGoal = '穩血' | '成型' | '上限';

export function rankExplorationRoutes(routes: CompRecommendation[]) {
  const choices: Array<{ goal: ExplorationGoal; route: CompRecommendation }> = [];
  const used = new Set<string>();
  const goals: Array<{ goal: ExplorationGoal; score: (route: CompRecommendation) => number }> = [
    { goal: '穩血', score: (r) => r.transitionScore * 0.65 + r.comp.top4Rate * 0.2 + r.score * 0.15
      + r.readiness.upgradeFit - r.readiness.levelsAway * 3 - r.readiness.riskPenalty },
    { goal: '成型', score: (r) => r.score * 0.55 + r.readiness.unitFit * 0.55 + r.readiness.itemFit * 0.6
      - r.readiness.levelsAway * 3 - r.readiness.riskPenalty },
    { goal: '上限', score: (r) => r.comp.winRate * 2 + r.endgameScore * 0.4 + r.score * 0.15
      - r.readiness.riskPenalty },
  ];
  const name = (route: CompRecommendation) => route.comp.name.normalize('NFKC').trim().replace(/\s+/g, ' ');
  for (const { goal, score } of goals) {
    const route = routes.filter((r) => r.windowStatus !== 'too_late' && !used.has(name(r)) &&
      (goal !== '上限' || r.readiness.canChaseCeiling))
      .sort((a, b) => score(b) - score(a))[0];
    if (!route) continue;
    used.add(name(route));
    choices.push({ goal, route });
  }
  return choices;
}

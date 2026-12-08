import type { CompRecommendation } from './compEngine';
import type { RoadmapStageNode } from './scoringEngine';
import { withActiveRuleText } from './ruleText';
import { buildFirstUnlockRefreshAdvice, buildRerollAdvice } from './shopFeasibility';
import { evaluateUnlockRequirements, filterDecisionShopOffers, getCompCoreIds, resolveDecisionUnlockTasks, type ConfirmedUnlocks, type UnlockTaskResolution } from './unlockState';
import type { CompGuide, DetectedShopSlot, LiveCompStat, S19DataBundle } from '../types';
import { applyBuildOverrides, evaluateCompVariants, type MatchSpecialContext } from '../../shared/compVariants';
import {
  buildCatalogItemNameMap,
  buildCompVariantSummary,
  buildMatchSpecialContext,
  type AugmentChoices,
} from './strategy';
import { emptyMatchSpecialState, mergeDetectedSpecials, type MatchSpecialState } from './matchSpecials';

export function countUnits(unitIds: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of unitIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  return counts;
}

export interface LockedCompTarget {
  id: string;
  name: string;
  teamCode: string;
  activationLevel: number | null;
  tier: LiveCompStat['tier'] | null;
  units: string[];
  guide?: CompGuide;
  strategy?: LiveCompStat['strategy'];
  builds: Array<Pick<LiveCompStat['builds'][number], 'championId' | 'championName' | 'itemIds' | 'items' | 'roleLabel'>>;
}

export function targetFromGuide(guide: CompGuide, s19: S19DataBundle): LockedCompTarget {
  const items = new Map(s19.catalog.craftable_items.map((item) => [item.name, item.id]));
  const units = new Map(s19.catalog.champions.map((unit) => [unit.id, unit.name]));
  const activationLevel = guide.style.startsWith('84') ? 8 : guide.style.startsWith('速9') ? 9 : null;
  return {
    id: guide.id, name: guide.name, tier: null, teamCode: guide.team_code, activationLevel, units: guide.core_units,
    guide: {
      ...guide,
      stage_plan: Object.fromEntries(Object.entries(guide.stage_plan).map(([stage, text]) =>
        [stage, withActiveRuleText(text, s19.rules)])),
    },
    builds: [...guide.carries, ...guide.tanks].map((unit) => ({
      championId: unit.champion_id,
      championName: units.get(unit.champion_id) ?? unit.champion_id,
      roleLabel: unit.role,
      items: unit.bis_items,
      itemIds: unit.bis_items.map((name) => items.get(name) ?? name),
    })),
  };
}

export interface LockedPlanInput {
  comp: LockedCompTarget;
  round: string | null;
  level: number | null;
  gold: number | null;
  hp: number | null;
  boardUnitIds: string[];
  boardCopyIds?: string[];
  benchUnitIds: string[];
  shop: DetectedShopSlot[];
  transitionUnitIds: string[];
  componentIds: string[];
  equippedItemIds: string[];
  s19: S19DataBundle;
  roadmap?: RoadmapStageNode[];
  confirmedUnlocks?: ConfirmedUnlocks;
  confirmedOwnedIds?: readonly string[];
  unlockTasks?: UnlockTaskResolution;
  specialState?: MatchSpecialState | null;
  matchSpecialContext?: MatchSpecialContext | null;
  augmentChoices?: AugmentChoices;
}

export function computeLockedPlan(input: LockedPlanInput) {
  const { comp: rawComp, round, level, gold, hp, boardUnitIds, benchUnitIds, shop, componentIds, equippedItemIds, s19 } = input;
  const owned = countUnits([...(input.boardCopyIds ?? new Set(boardUnitIds)), ...benchUnitIds]);
  const effectiveUnlockTasks = resolveDecisionUnlockTasks(s19.catalog, input.unlockTasks,
    input.confirmedOwnedIds ?? owned.keys(), shop, input.confirmedUnlocks, round, s19.rules);

  const itemNames = buildCatalogItemNameMap(s19.catalog);
  const fusedSpecials = mergeDetectedSpecials(
    input.specialState ?? emptyMatchSpecialState,
    equippedItemIds.map((itemId) => ({ itemId })),
    s19.catalog,
  );
  const specialContext = buildMatchSpecialContext({
    specialState: fusedSpecials,
    equippedItemIds,
    augmentChoices: input.augmentChoices,
    unlockTasks: effectiveUnlockTasks,
    extraContext: input.matchSpecialContext,
  });
  const variantTarget = {
    ...rawComp,
    activationLevel: rawComp.activationLevel ?? undefined,
  };
  const setNumber = s19.current?.set ?? s19.catalog?.set ?? s19.rules?.set;
  const variantEvaluation = evaluateCompVariants(setNumber, variantTarget, specialContext, s19.rules);
  const variantSummary = buildCompVariantSummary(s19, variantEvaluation);
  const comp: LockedCompTarget = variantEvaluation.buildOverrides.length > 0
    ? {
        ...rawComp,
        builds: applyBuildOverrides(rawComp.builds, variantEvaluation.buildOverrides, itemNames),
      }
    : rawComp;

  const lateAdditions = new Set(comp.strategy?.lateAdditionIds);
  const core = new Set(getCompCoreIds(comp));
  const unlockRequirement = evaluateUnlockRequirements([...core], effectiveUnlockTasks);
  const blockedUnit = (id: string) => Boolean(effectiveUnlockTasks.tasks[id]?.blocked);
  const target = new Set(unlockRequirement.blocked ? [] : comp.units.filter((id) => !blockedUnit(id)));
  const transitions = new Set(input.transitionUnitIds.filter((id) => !core.has(id) && !blockedUnit(id)));
  const priorityCore = unlockRequirement.blocked ? new Set<string>() : core;
  const champions = new Map(s19.catalog.champions.map((unit) => [unit.id, unit]));
  const nameOf = (id: string) => champions.get(id)?.name ?? id;
  const missingCore = [...core].filter((id) => !owned.has(id)).map(nameOf);
  const trackedUpgrades = [...owned].filter(([id, count]) =>
    (target.has(id) || transitions.has(id)) && [2, 7, 8].includes(count)
  ).map(([id, count]) => `${nameOf(id)}差 ${count < 3 ? 3 - count : 9 - count} 張${count < 3 ? '二星' : '三星'}`);

  let remainingGold = gold;
  const shopCopies = new Map<string, number>();
  const prioritizedShop = filterDecisionShopOffers(shop, s19.catalog).filter((slot) => !blockedUnit(slot.championId));
  prioritizedShop.sort((left, right) => Number(priorityCore.has(right.championId)) - Number(priorityCore.has(left.championId)));
  const shopPicks = prioritizedShop.flatMap((slot) => {
    const id = slot.championId;
    if (!id || slot.empty) return [];
    const alreadyPlanned = shopCopies.get(id) ?? 0;
    const copies = (owned.get(id) ?? 0) + alreadyPlanned;
    const upgrade = copies === 1 ? '湊對子' : copies === 2 ? '可升二星' : copies === 8 ? '可升三星' : '';
    const role = priorityCore.has(id) ? '★ 核心' : transitions.has(id) ? '⚡ 過渡'
      : !target.has(id) ? '' : lateAdditions.has(id) ? '後期補強' : '陣容補位';
    if (!role && !upgrade) return [];

    const cost = slot.cost ?? champions.get(id)?.cost;
    let purchaseNote = '';
    if (remainingGold == null) purchaseNote = '待確認金錢';
    else if (!cost) purchaseNote = '待確認價格';
    else if (remainingGold < cost) purchaseNote = `預算差 ${cost - remainingGold} 金`;
    else {
      remainingGold -= cost;
      shopCopies.set(id, alreadyPlanned + 1);
    }
    return [{
      slot: slot.slot, name: slot.name ?? nameOf(id),
      tag: priorityCore.has(id) && !purchaseNote ? '★ 必買' : role,
      upgrade: purchaseNote ? '' : upgrade && alreadyPlanned ? `連買後${upgrade}` : upgrade,
      purchaseNote,
    }];
  });
  const skip = [...new Set(prioritizedShop.filter((slot) => !shopPicks.some((pick) => pick.slot === slot.slot))
    .map((slot) => slot.name ?? nameOf(slot.championId!)))];

  const effectiveFinishedCounts = countUnits(equippedItemIds);
  for (const entry of [...fusedSpecials.emblems, ...fusedSpecials.artifacts]) {
    effectiveFinishedCounts.set(
      entry.itemId,
      Math.max(effectiveFinishedCounts.get(entry.itemId) ?? 0, entry.count),
    );
  }
  const effectiveEquippedIds = [...effectiveFinishedCounts].flatMap(([id, count]) =>
    Array<string>(count).fill(id),
  );
  const equipment = planEquipment(comp, s19, componentIds, effectiveEquippedIds, hp);
  const stage = round == null ? null : Math.min(Number(round[0]), 5);
  const milestones = planMilestones({ ...input, comp }, equipment, stage);
  const guide = comp.guide && {
    conditions: comp.guide.conditions,
    recommendedAugments: comp.guide.recommended_augments,
    unlocks: comp.guide.unlock_targets.map((id) => {
      const champion = champions.get(id);
      const unlock = champion?.unlock;
      return {
        id,
        name: champion?.name ?? id,
        conditions: [unlock?.required_level ? `Lv${unlock.required_level}+` : '',
          ...unlock?.conditions.map((condition) => condition.description) ?? []].filter(Boolean).join(' · '),
      };
    }),
  };

  const visibleUnlocks = new Map(Object.entries(effectiveUnlockTasks.statuses));
  let action: string | null;
  if (level != null && comp.activationLevel != null && comp.activationLevel <= 7 && level >= comp.activationLevel && comp.strategy) {
    action = buildRerollAdvice({
      targetIds: comp.strategy.rerollTargetIds.filter((id) => !blockedUnit(id)),
      s19, level, gold, hp, owned, unlocks: visibleUnlocks,
    });
  } else if (hp != null && hp <= 35) {
    action = `血量偏低（HP ${hp}），別硬存 50 金。${level != null && comp.activationLevel != null && level >= comp.activationLevel
      ? '用現有金幣 D 牌補核心或前排二星，優先止血。'
      : '有預算就拉等補前排，或先 D 牌找二星止血。'}`;
  } else if (stage != null && comp.guide?.stage_plan[String(stage)]) {
    action = null;
  } else if (round?.startsWith('1-')) {
    action = '開局先留對子和低費前排，等商店自然刷新。';
  } else if (round == null || level == null || gold == null) {
    action = '確認回合、等級與金錢後，再決定升等或 D 牌。先留下陣容核心與對子。';
  } else if (comp.activationLevel == null) {
    action = '先存利息並留核心牌，按已持有的對子與前排強度決定何時刷牌。';
  } else if (level >= comp.activationLevel && comp.activationLevel <= 7) {
    action = gold >= 50 ? '已到啟動等級，卡 50 金慢刷追核心。' : '已到啟動等級，先存利息，預算足夠再慢刷。';
  } else if (round === '4-2' && comp.activationLevel === 8 && level === 7 && gold >= 40) {
    action = '4-2 檢查升 8 所需經驗，預算足夠就上 8 啟動並留錢 D 核心。';
  } else if (level >= comp.activationLevel) {
    action = gold >= 30 ? '已達啟動等級，D 核心和主坦二星，成型後回存。' : '已達啟動等級，先補能立即上場的二星，保留利息。';
  } else {
    action = gold >= 50 ? `經濟充足，存利息並預留升 ${comp.activationLevel} 等後的 D 牌預算。`
      : `先存錢並用過渡牌穩住，準備升 ${comp.activationLevel} 等啟動。`;
  }

  if (unlockRequirement.blocked) action = `${unlockRequirement.blockingReasons.join('；')}。請選擇可行替代路線，停止為此核心花錢刷新。`;
  else {
    action = buildFirstUnlockRefreshAdvice(unlockRequirement.pendingIds, s19, level, gold, visibleUnlocks) ?? action;
    if (unlockRequirement.reasons.length && (action != null || input.unlockTasks)) action = `${unlockRequirement.reasons.join('；')}。${action ?? ''}`;
  }

  return {
    action,
    shopPicks,
    skip,
    transitionUnitIds: [...transitions],
    coreProgress: `核心已登記 ${core.size - missingCore.length}/${core.size}${missingCore.length ? `，缺 ${missingCore.join('、')}` : ''}`,
    upgradeProgress: trackedUpgrades.join('、'),
    itemPlan: equipment.nextItem,
    equipment: equipment.loadouts,
    milestones,
    guide,
    variantEvaluation,
    variantSummary,
  };
}

function planEquipment(
  comp: LockedCompTarget, s19: S19DataBundle, componentIds: string[], finishedItemIds: string[], hp: number | null,
) {
  const components = countUnits(componentIds);
  const finished = countUnits(finishedItemIds);
  const recipes = new Map(s19.catalog.craftable_items.map((item) => [item.id, item]));
  const componentNames = new Map(s19.catalog.components.map((part) => [part.id, part.short_name]));
  const lowHp = hp != null && hp <= 35;
  const rolePriority = (role: string) => role.includes('主坦') ? Number(!lowHp) : role.includes('主C') ? Number(lowHp) : 2;
  const builds = comp.builds.slice().sort((a, b) => rolePriority(a.roleLabel ?? '') - rolePriority(b.roleLabel ?? ''));

  const itemsByBuild = builds.map((build) => build.itemIds.map((id, index) => {
    const recipe = recipes.get(id);
    const observed = (finished.get(id) ?? 0) > 0;
    if (observed) finished.set(id, finished.get(id)! - 1);
    const parts = recipe?.components ?? [];
    return {
      id, name: build.items?.[index] ?? recipe?.name ?? id,
      recipe: parts.map((part) => componentNames.get(part) ?? part),
      missing: [] as string[],
      observed,
      canCraft: false,
    };
  }));
  // Prefer the first item on each role before filling its second or third slot.
  const itemCount = Math.max(0, ...itemsByBuild.map((items) => items.length));
  const priorities = Array.from({ length: itemCount }, (_, index) =>
    itemsByBuild.flatMap((items, buildIndex) => items[index]
      ? [{ item: items[index], holder: builds[buildIndex].championName }] : [])
  ).flat().filter(({ item }) => item.recipe.length > 0 && !item.observed);
  for (const { item } of priorities) {
    const needed = countUnits(recipes.get(item.id)!.components);
    item.missing = [...needed].flatMap(([part, count]) =>
      Array<string>(Math.max(0, count - (components.get(part) ?? 0))).fill(componentNames.get(part) ?? part));
    item.canCraft = item.missing.length === 0;
    if (item.canCraft) {
      for (const [part, count] of needed) components.set(part, components.get(part)! - count);
    }
  }
  const next = priorities.find(({ item }) => item.canCraft)
    ?? priorities.slice().sort((a, b) => a.item.missing.length - b.item.missing.length)[0];
  return {
    loadouts: builds.map((build, index) => ({
      championId: build.championId,
      name: build.championName,
      role: build.roleLabel || '核心',
      items: itemsByBuild[index],
    })),
    nextItem: next
      ? `${next.holder} · ${next.item.name}${next.item.canCraft ? `可合（${next.item.recipe.join('＋')}）` : `（缺 ${next.item.missing.join('、')}）`}`
      : '沒有待合的核心推薦裝備',
  };
}

function planMilestones(input: LockedPlanInput, equipment: ReturnType<typeof planEquipment>, current: number | null) {
  const level = input.comp.activationLevel;
  const reroll = level != null && level <= 7;
  const carry = equipment.loadouts.find((build) => build.role.includes('主C')) ?? equipment.loadouts[0];
  const tank = equipment.loadouts.find((build) => build.role.includes('主坦'));
  const firstItems = [carry?.items[0]?.name, tank?.items[0]?.name].filter(Boolean).join('／');
  const priorities = [carry?.name, tank?.name].filter(Boolean).join('＋');
  const plan = [
    { stage: 1, target: 'Lv2–3', goal: '留低費對子和上場前排，確認散件方向', gear: firstItems ? `先留 ${firstItems} 的散件` : '先確認輸出與坦裝散件' },
    { stage: 2, target: level === 5 ? 'Lv4–5' : 'Lv4 → Lv5', goal: '用二星低費棋子和羈絆過渡，保住利息', gear: firstItems ? `可合 ${firstItems} 時先給打工棋子` : '第一件成裝先給能穩血的打工棋子' },
    { stage: 3, target: reroll ? `Lv${level} 啟動` : 'Lv6 → Lv7', goal: reroll ? '在啟動人口存息慢刷核心' : '補二星前排，留升等後的刷牌預算', gear: '至少準備一件主 C 裝和一件主坦裝' },
    { stage: 4, target: reroll ? '核心成型 → Lv7–8' : level === 9 ? 'Lv8 過渡' : 'Lv8 成型', goal: reroll ? '核心升星後再補人口與羈絆' : level === 9 ? '先在 Lv8 穩住，再把金錢留給 Lv9' : '補主 C 與主坦二星，成型後回存', gear: priorities ? `把打工裝轉給 ${priorities}` : '把打工裝轉給核心棋子' },
    { stage: 5, target: level === 9 ? 'Lv9 啟動' : 'Lv8–9 補上限', goal: '補核心星級、高費支援與缺少的羈絆', gear: '補完主 C／主坦配置，再分減抗、減療等功能裝' },
  ];
  return plan.map((fallback) => {
    const roadmap = input.roadmap?.find((node) => node.stage === fallback.stage);
    const guideNote = input.comp.guide?.stage_plan[String(fallback.stage)];
    return {
      ...fallback,
      target: guideNote ? null : roadmap?.targetLevelLabel ?? fallback.target,
      goal: guideNote || roadmap?.headline || fallback.goal,
      detail: roadmap?.detail,
      units: roadmap?.keyUnits.map((unit) => unit.name).join('、'),
      unlocks: roadmap?.unlockReminders ?? [],
      state: current == null ? 'unverified' : current === fallback.stage ? 'current'
        : current > fallback.stage ? 'past' : 'upcoming',
    };
  });
}

export function rankPivotRoutes(
  enabled: boolean,
  pinnedId: string,
  routes: CompRecommendation[],
  boardUnitIds: string[],
  benchUnitIds: string[],
) {
  if (!enabled) return [];
  const owned = new Set([...boardUnitIds, ...benchUnitIds]);
  return routes.filter((route) => route.comp.id !== pinnedId && route.windowStatus !== 'too_late').map((route) => {
    const reusable = new Set([...route.comp.units, ...route.transitionBoard.units.map((unit) => unit.championId)]);
    const kept = [...owned].filter((id) => reusable.has(id)).length;
    const retention = owned.size ? Math.round(100 * kept / owned.size) : null;
    return { route, kept, retention };
  }).sort((a, b) => {
    const fit = (entry: typeof a) => entry.route.score + (entry.retention ?? 0) * 0.2;
    return fit(b) - fit(a);
  }).slice(0, 3);
}

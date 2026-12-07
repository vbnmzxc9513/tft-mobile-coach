import { withCompRuleText } from './ruleText';
import type {
  ChampionEntry,
  CraftableItemEntry,
  EconomyBenchmarksConfig,
  LiveChampionStat,
  LiveCompStat,
  DetectedShopSlot,
  LiveStatsBundle,
  S19DataBundle,
} from '../types';
import { withCompStrategy } from '../../shared/compStrategy';
import { getBenchmarkForRound, getDefaultRoundForStage } from './economyEngine';
import { getShopTargetAccess, shopTierOdds } from './shopFeasibility';
import { filterDecisionShopOffers, getCompCoreIds, type UnlockTaskResolution } from './unlockState';

export type UnitArchetype = 'ap' | 'ad' | 'tank' | 'flex';

export interface StageHorizonWeights {
  wNow: number;
  wEnd: number;
  label: string;
}

export interface TransitionUnitSlot {
  championId: string;
  name: string;
  cost: number;
  roleTag: '主C打工' | '主坦打工' | '終陣核心' | '開羈絆';
  avgPlace: number;
  tier: string;
  owned: boolean;
  traits: string[];
  suggestedItems: string[];
}

export interface DynamicTransitionBoard {
  targetLevel: number;
  units: TransitionUnitSlot[];
  activeTraits: Array<{ name: string; count: number }>;
  transitionTeamCode: string;
  smoothnessPct: number; // 0..100
  holderSummary: string;
}

export interface RoadmapStageNode {
  stage: number; // 2, 3, 4, 5
  stageLabel: string;
  targetLevelLabel: string;
  targetGoldLabel: string;
  isCurrent: boolean;
  isSpikeStage: boolean;
  headline: string;
  detail: string;
  keyUnits: Array<{ championId: string; name: string; cost: number; tag?: string }>;
  unlockReminders: string[];
}

export interface ScoredItemRecommendation {
  itemId: string;
  name: string;
  components: string[];
  componentNames: string[];
  score: number; // 0..100
  metaScore: number;
  flexScore: number;
  slamScore: number;
  canCraftNow: boolean;
  matchedCount: number;
  viableCompCount: number;
  avgPlace: number;
  top4Rate: number;
  tier: string;
  recommendedHolder: string;
}

export interface NextPickRecommendation {
  championId: string;
  name: string;
  cost: number;
  score: number; // 0..100
  nowScore: number;
  endScore: number;
  pickTag: '核心必拿' | '帶裝打工' | '補羈絆' | '多陣彈性' | '強勢過渡' | '解鎖首刷';
  reason: string;
  avgPlace: number;
  top4Rate: number;
  winRate: number;
  tier: string;
  slotOddsPct: number;
  rollHitPct: number;
  triggeredTraits: string[];
  inShopNow: boolean;
  guaranteedFirstRefresh: boolean;
  unlockable: boolean;
}

export interface DualCompScoreBreakdown {
  totalScore: number; // 0..100
  transitionScore: number; // 0..100
  endgameScore: number; // 0..100
  econFitScore: number; // 0..100
  timingGate: number;
  transitionBoard: DynamicTransitionBoard;
  roadmap: RoadmapStageNode[];
}

export interface FlexRouteBranch {
  comp: LiveCompStat;
  totalScore: number;
  transitionScore: number;
  endgameScore: number;
  econFitScore: number;
  windowStatus: 'spike_now' | 'prepare' | 'late_cap' | 'too_late';
  windowBadge: string;
  actionNow: string;
  transitionBoard: DynamicTransitionBoard;
  roadmap: RoadmapStageNode[];
  isPinned: boolean;
}

export interface FlexRouteTreeSummary {
  stageWeights: StageHorizonWeights;
  activeTransitionBoard: DynamicTransitionBoard;
  branches: FlexRouteBranch[];
  nextPicks: NextPickRecommendation[];
  recommendedItems: ScoredItemRecommendation[];
  transitionHighlightIds: string[];
}

const AP_ITEM_HINTS = [
  'Rabadon',
  'Archangel',
  'JeweledGauntlet',
  'Morello',
  'BlueBuff',
  'SpearOfShojin',
  'NashorsTooth',
  'VoidStaff',
  'HextechGunblade',
  'AdaptiveHelm',
];
const AD_ITEM_HINTS = [
  'InfinityEdge',
  'Deathblade',
  'LastWhisper',
  'Guinsoo',
  'GiantSlayer',
  'Bloodthirster',
  'EdgeOfNight',
  'Sterak',
  'RedBuff',
  'KrakensFury',
  'Quicksilver',
  'StrikersFlail',
];
const TANK_ITEM_HINTS = [
  'Gargoyle',
  'Warmog',
  'Sunfire',
  'Bramble',
  'DragonsClaw',
  'IonicSpark',
  'Evenshroud',
  'ProtectorsVow',
  'Crownguard',
  'SteadfastHeart',
  'SpiritVisage',
  'TitansResolve',
];

export function getStageHorizonWeights(stageNum: number): StageHorizonWeights {
  if (stageNum <= 2) return { wNow: 0.6, wEnd: 0.4, label: '階段 2（重過渡 60% / 終陣 40%）' };
  if (stageNum === 3) return { wNow: 0.45, wEnd: 0.55, label: '階段 3（過渡 45% / 終陣 55%）' };
  if (stageNum === 4) return { wNow: 0.2, wEnd: 0.8, label: '階段 4（過渡 20% / 終陣 80%）' };
  return { wNow: 0.1, wEnd: 0.9, label: '階段 5+（過渡 10% / 終陣 90%）' };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeAvgPlace(avgPlace: number): number {
  // avgPlace 3.4 -> ~96, 4.1 -> ~72, 4.5 -> ~52, 5.1 -> ~22
  return clamp(Math.round(((5.55 - avgPlace) / 2.15) * 100), 10, 99);
}

export function inferItemArchetype(itemId: string): UnitArchetype {
  if (TANK_ITEM_HINTS.some((h) => itemId.includes(h))) return 'tank';
  if (AP_ITEM_HINTS.some((h) => itemId.includes(h))) return 'ap';
  if (AD_ITEM_HINTS.some((h) => itemId.includes(h))) return 'ad';
  return 'flex';
}

export function inferUnitArchetype(stat: LiveChampionStat | undefined): UnitArchetype {
  if (!stat) return 'flex';
  const role = (stat.role || '').toLowerCase();
  if (role.includes('tank') || role.includes('warden') || role.includes('bruiser')) return 'tank';
  if (role.includes('ap') || role.includes('caster') || role.includes('mage')) return 'ap';
  if (role.includes('ad') || role.includes('marksman') || role.includes('fighter') || role.includes('assassin')) return 'ad';

  const rec = stat.recommendItems.join(' ');
  if (/石像鬼|好戰|日炎|荊棘|龍爪|離子|薄暮|保衛者|皇冠|堅定/.test(rec)) return 'tank';
  if (/死帽|大天使|珠光|黑書|藍Buff|精進|納什|虛空/.test(rec)) return 'ap';
  if (/無盡|死刃|耳語|鬼索|巨殺|嗜血|夜色|史特拉克|紅Buff/.test(rec)) return 'ad';
  return 'flex';
}

function inferCompCarryArchetype(comp: LiveCompStat, champions: Record<string, LiveChampionStat>): UnitArchetype {
  const mainBuild = comp.builds.find((b) => b.roleLabel === '核心主C');
  if (!mainBuild) return 'flex';
  const itemVotes: Record<UnitArchetype, number> = { ap: 0, ad: 0, tank: 0, flex: 0 };
  for (const iid of mainBuild.itemIds) {
    itemVotes[inferItemArchetype(iid)] += 1;
  }
  if (itemVotes.ap > itemVotes.ad && itemVotes.ap > 0) return 'ap';
  if (itemVotes.ad > itemVotes.ap && itemVotes.ad > 0) return 'ad';
  return inferUnitArchetype(champions[mainBuild.championId]);
}

function generateTeamCodeFromIds(
  unitIds: string[],
  codeMap: Record<string, string>,
  setCode: string
): string {
  const codes = unitIds.map((u) => codeMap[u]).filter(Boolean).slice(0, 10);
  while (codes.length < 10) codes.push('000');
  return `02${codes.join('')}${setCode}`;
}

export function computeShopHitOdds(
  cost: number,
  currentLevel: number,
  s19: S19DataBundle
): { slotOddsPct: number; rollHitPct: number } {
  const costProb = shopTierOdds(cost, currentLevel, s19.rules) / 100;
  if (costProb <= 0) return { slotOddsPct: 0, rollHitPct: 0 };

  const sameCostCount = Math.max(
    6,
    s19.catalog.champions.filter((c) => (cost >= 5 ? c.cost >= 5 : c.cost === cost) && !c.unlockable).length
  );
  const pSlot = costProb / sameCostCount;
  const pRoll = 1 - Math.pow(1 - pSlot, 5);
  return {
    slotOddsPct: Math.round(pSlot * 1000) / 10,
    rollHitPct: Math.round(pRoll * 1000) / 10,
  };
}

function countActiveTraits(unitIds: string[], champions: Record<string, LiveChampionStat>): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const uid of unitIds) {
    for (const t of champions[uid]?.traits || []) {
      counts.set(t, (counts.get(t) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, cnt]) => cnt >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count }));
}

export function buildDynamicTransitionBoard(params: {
  comp: LiveCompStat;
  currentLevel: number;
  boardUnitIds: string[];
  seenPoolIds: Set<string>;
  unlockTasks?: UnlockTaskResolution;
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
}): DynamicTransitionBoard {
  const { comp, currentLevel, boardUnitIds, seenPoolIds, s19, liveStats, unlockTasks } = params;
  const targetLv = clamp(currentLevel, 4, 7);
  const maxCost = targetLv <= 4 ? 2 : targetLv === 5 ? 3 : targetLv === 6 ? 3 : 4;
  const carryArch = inferCompCarryArchetype(comp, liveStats.champions);
  const mainCarryBuild = comp.builds.find((b) => b.roleLabel === '核心主C');
  const mainTankBuild = comp.builds.find((b) => b.roleLabel === '核心主坦');

  // Collect all traits present in the target endgame comp so transition stays smooth
  const targetTraits = new Set<string>();
  for (const uid of comp.units) {
    for (const t of liveStats.champions[uid]?.traits || []) targetTraits.add(t);
  }
  const targetUnitSet = new Set(comp.units);
  const ownedSet = new Set(boardUnitIds);

  const candidates = s19.catalog.champions
    .filter((c) => c.cost <= maxCost && !unlockTasks?.tasks[c.id]?.blocked
      && (!c.unlockable || ((!unlockTasks || unlockTasks.statuses[c.id] === 'unlocked')
        && (ownedSet.has(c.id) || seenPoolIds.has(c.id)))))
    .map((c) => {
      const stat = liveStats.champions[c.id];
      const arch = c.id === mainCarryBuild?.championId ? carryArch : inferUnitArchetype(stat);
      const traits = stat?.traits || [];
      const sharedTraits = traits.filter((t) => targetTraits.has(t)).length;
      const inTarget = targetUnitSet.has(c.id);
      const isOwned = ownedSet.has(c.id);
      const inPool = seenPoolIds.has(c.id);
      const metaBase = normalizeAvgPlace(stat?.avgPlace ?? 4.55);

      return {
        champ: c,
        stat,
        arch,
        traits,
        sharedTraits,
        inTarget,
        isOwned,
        inPool,
        metaBase,
      };
    });

  const pickedIds = new Set<string>();
  const slots: TransitionUnitSlot[] = [];

  const pushCandidate = (
    c: (typeof candidates)[number],
    roleTag: TransitionUnitSlot['roleTag'],
    suggestedItems: string[] = []
  ) => {
    if (pickedIds.has(c.champ.id) || slots.length >= targetLv) return;
    pickedIds.add(c.champ.id);
    slots.push({
      championId: c.champ.id,
      name: c.champ.name,
      cost: c.champ.cost,
      roleTag,
      avgPlace: c.stat?.avgPlace ?? 4.5,
      tier: c.stat?.tier || 'B',
      owned: c.isOwned,
      traits: c.traits,
      suggestedItems,
    });
  };

  // 1. Pick best Carry Item Holder (prefer already-owned or target comp low-cost carry matching archetype)
  const carryCandidates = [...candidates].sort((a, b) => {
    const score = (x: typeof a) =>
      (x.arch === carryArch ? 28 : x.arch === 'flex' ? 12 : -12) +
      (x.inTarget ? 22 : 0) +
      (x.isOwned ? 24 : x.inPool ? 10 : 0) +
      x.sharedTraits * 11 +
      x.metaBase * 0.35;
    return score(b) - score(a);
  });
  const bestCarry = carryCandidates[0];
  if (bestCarry) {
    pushCandidate(
      bestCarry,
      bestCarry.inTarget ? '終陣核心' : '主C打工',
      mainCarryBuild?.items.slice(0, 2) || bestCarry.stat?.recommendItems.slice(0, 2) || []
    );
  }

  // 2. Pick best Frontline Tank Holder
  const tankCandidates = candidates
    .filter((c) => !pickedIds.has(c.champ.id))
    .sort((a, b) => {
      const score = (x: typeof a) =>
        (x.arch === 'tank' ? 30 : -15) +
        (x.inTarget ? 20 : 0) +
        (x.isOwned ? 24 : x.inPool ? 10 : 0) +
        x.sharedTraits * 11 +
        x.metaBase * 0.3;
      return score(b) - score(a);
    });
  const bestTank = tankCandidates[0];
  if (bestTank) {
    pushCandidate(
      bestTank,
      bestTank.inTarget ? '終陣核心' : '主坦打工',
      mainTankBuild?.items.slice(0, 2) || bestTank.stat?.recommendItems.slice(0, 2) || []
    );
  }

  // 3. Fill remaining slots prioritizing owned units that bridge traits + target comp low-cost units + trait pairs
  while (slots.length < targetLv) {
    const currentTraitCounts = new Map<string, number>();
    for (const s of slots) {
      for (const t of s.traits) currentTraitCounts.set(t, (currentTraitCounts.get(t) || 0) + 1);
    }

    const remaining = candidates.filter((c) => !pickedIds.has(c.champ.id));
    if (remaining.length === 0) break;

    remaining.sort((a, b) => {
      const score = (x: typeof a) => {
        const completesPair = x.traits.filter((t) => (currentTraitCounts.get(t) || 0) === 1).length;
        const deepensTrait = x.traits.filter((t) => (currentTraitCounts.get(t) || 0) >= 2).length;
        return (
          completesPair * 22 +
          deepensTrait * 8 +
          x.sharedTraits * 9 +
          (x.inTarget ? 18 : 0) +
          (x.isOwned ? 20 : x.inPool ? 8 : 0) +
          x.metaBase * 0.25
        );
      };
      return score(b) - score(a);
    });

    const next = remaining[0];
    pushCandidate(next, next.inTarget ? '終陣核心' : '開羈絆');
  }

  const unitIds = slots.map((s) => s.championId);
  const activeTraits = countActiveTraits(unitIds, liveStats.champions);
  const setCode = s19.current.set_code || `TFTSet${s19.current.set}`;
  const codeMap = liveStats.teamPlannerCodes || {};
  const transitionTeamCode = generateTeamCodeFromIds(unitIds, codeMap, setCode);

  const sharedWithFinalCount = slots.filter((s) => targetUnitSet.has(s.championId)).length;
  const ownedCount = slots.filter((s) => s.owned).length;
  const smoothnessPct = clamp(
    Math.round(52 + sharedWithFinalCount * 10 + activeTraits.length * 8 + ownedCount * 6),
    55,
    98
  );

  const holderParts: string[] = [];
  if (bestCarry) {
    holderParts.push(
      `${bestCarry.champ.name}帶${carryArch === 'ap' ? '法裝' : carryArch === 'ad' ? '物裝' : '輸出裝'}`
    );
  }
  if (bestTank) {
    holderParts.push(`${bestTank.champ.name}主坦`);
  }

  return {
    targetLevel: targetLv,
    units: slots,
    activeTraits,
    transitionTeamCode,
    smoothnessPct,
    holderSummary: holderParts.join(' · ') || '依盤面高星低費打工',
  };
}

export function buildCompRoadmap(params: {
  comp: LiveCompStat;
  currentStageNum: number;
  transitionBoard: DynamicTransitionBoard;
  s19: S19DataBundle;
  economyConfig?: EconomyBenchmarksConfig;
}): RoadmapStageNode[] {
  const { currentStageNum, transitionBoard, s19, economyConfig } = params;
  const champMap = new Map(s19.catalog.champions.map((c) => [c.id, c]));
  const comp = withCompRuleText(withCompStrategy(params.comp, champMap, s19.current.set, s19.rules), s19.rules);
  const { mainCarryId, mainTankId, rerollTargetIds, lateAdditionIds } = comp.strategy;

  const unlockables = comp.units
    .map((id) => champMap.get(id))
    .filter((c): c is ChampionEntry => Boolean(c && c.unlockable && c.unlock));

  const unlocksForStage = (stage: number): string[] => {
    return unlockables
      .filter((u) => {
        const reqLv = u.unlock?.required_level || 0;
        if (stage === 2) return reqLv <= 5 && u.cost <= 2;
        if (stage === 3) return (reqLv >= 5 && reqLv <= 7) || (reqLv === 0 && u.cost === 3);
        if (stage === 4) return (reqLv >= 7 && reqLv <= 8) || (reqLv === 0 && u.cost === 4);
        return reqLv >= 8 || u.cost >= 5;
      })
      .map(
        (u) =>
          `🔓 ${u.name}（${u.cost}費）：${u.unlock?.required_level ? `Lv${u.unlock.required_level}+ · ` : ''}${u.unlock?.conditions.map((c) => c.description).join('；')}。解鎖後下一次刷新可買首張。`
      );
  };

  const goldTarget = (stage: number): string => {
    const r = getDefaultRoundForStage(stage, economyConfig);
    const b = getBenchmarkForRound(r, stage, economyConfig);
    return `${r} 建議 ${b.p50}～${b.p75} 金`;
  };

  const actLv = comp.activationLevel;
  const mainCarry = comp.builds.find((b) => b.championId === mainCarryId);
  const mainTank = comp.builds.find((b) => b.championId === mainTankId);
  const rerollTargets = rerollTargetIds.map((id) => champMap.get(id))
    .filter((c): c is ChampionEntry => Boolean(c && shopTierOdds(c.cost, actLv, s19.rules) > 0));
  const plannedRerolls = new Set(rerollTargets.map((unit) => unit.id));
  const coreUnitsList = comp.builds.filter((b) => !lateAdditionIds.includes(b.championId)).map((b) => ({
    championId: b.championId,
    name: b.championName,
    cost: b.cost,
    tag: [b.roleLabel === '核心主坦' ? '主坦' : b.roleLabel === '核心主C' ? '主C' : '支援',
      plannedRerolls.has(b.championId) ? '追三星' : ''].filter(Boolean).join('／'),
  }));
  const lateUnits = lateAdditionIds
    .map((id) => champMap.get(id))
    .filter((c): c is ChampionEntry => Boolean(c))
    .map((c) => ({ championId: c.id, name: c.name, cost: c.cost, tag: c.unlockable ? '解鎖上限' : '後期補強' }));
  const lateCapUnits = lateUnits.filter((unit) => unit.cost >= 5).slice(0, 3);
  const rerollHeadline = rerollTargets.length
    ? `Lv${actLv} 慢刷追 ${rerollTargets.map((unit) => unit.name).join('、')} 三星`
    : `Lv${actLv} 先用自然商店補二星前排穩血`;
  const xpToEight = s19.rules.experience.xp_to_next_level['7'];

  const stage2Units = transitionBoard.units.slice(0, 4).map((u) => ({
    championId: u.championId,
    name: u.name,
    cost: u.cost,
    tag: u.roleTag === '主C打工' ? '帶裝' : u.roleTag === '主坦打工' ? '前排' : undefined,
  }));

  const stage3Units =
    actLv <= 7
      ? coreUnitsList.slice(0, 3)
      : transitionBoard.units.slice(0, 5).map((u) => ({
          championId: u.championId,
          name: u.name,
          cost: u.cost,
          tag: u.roleTag === '終陣核心' ? '核心' : undefined,
        }));

  return [
    {
      stage: 2,
      stageLabel: '階段 2（過渡打工）',
      targetLevelLabel: actLv === 5 ? '不主動升等（Lv4–5）' : 'Lv4 → Lv5',
      targetGoldLabel: goldTarget(2),
      isCurrent: currentStageNum === 2,
      isSpikeStage: actLv === 5,
      headline: actLv === 5 ? '5 等賭狗啟動準備：留體系 1 費＋存滿 40–50 金' : `用 ${transitionBoard.holderSummary} 保血過渡`,
      detail: comp.howToPlay.early,
      keyUnits: stage2Units,
      unlockReminders: unlocksForStage(2),
    },
    {
      stage: 3,
      stageLabel: '階段 3（穩血／轉折）',
      targetLevelLabel: actLv === 5 ? 'Lv5 整理核心' : actLv === 6 ? '3-2 拉 Lv6 啟動' : '3-2 Lv6 → 3-5 Lv7',
      targetGoldLabel: goldTarget(3),
      isCurrent: currentStageNum === 3,
      isSpikeStage: actLv === 6 || actLv === 7,
      headline: actLv <= 7 ? rerollHeadline
        : `補二星前排穩血，為 4-2 升 8${xpToEight ? `（${xpToEight} XP）` : ''}留刷牌預算`,
      detail: actLv <= 7
        ? '優先用自然商店補對子。慢刷前確認解鎖，並同時預留刷新與買牌費用。'
        : `優先合出主C／主坦泛用裝（${mainCarry?.items.slice(0, 2).join('＋') || '輸出裝'}），非危險血量不亂 D。`,
      keyUnits: stage3Units,
      unlockReminders: unlocksForStage(3),
    },
    {
      stage: 4,
      stageLabel: '階段 4（核心成型）',
      targetLevelLabel: actLv === 8 ? '4-1／4-2 拉 Lv8 啟動' : actLv >= 9 ? 'Lv8 穩血、為 Lv9 存錢' : '成型上 Lv7–8 補羈絆',
      targetGoldLabel: goldTarget(4),
      isCurrent: currentStageNum === 4,
      isSpikeStage: actLv === 8,
      headline:
        actLv === 8
          ? `在 Lv8 找 ${mainCarry?.championName || '主C'}＋${mainTank?.championName || '主坦'} 二星`
          : actLv >= 9 ? '在 Lv8 補前排穩血，保留升 9 後的刷牌預算' : '核心升星成型後，拉人口補齊羈絆與副角',
      detail: actLv === 8 ? comp.howToPlay.spike : actLv >= 9 ? comp.howToPlay.early : comp.howToPlay.late,
      keyUnits: [...coreUnitsList, ...lateUnits.filter((unit) => unit.cost < 5)].slice(0, 6),
      unlockReminders: unlocksForStage(4),
    },
    {
      stage: 5,
      stageLabel: '階段 5+（吃雞上限）',
      targetLevelLabel: actLv >= 9 ? 'Lv9 全面啟動' : '視血量／經濟上 Lv9',
      targetGoldLabel: goldTarget(5),
      isCurrent: currentStageNum >= 5,
      isSpikeStage: actLv >= 9,
      headline: lateCapUnits.length
        ? `上 9 補 ${lateCapUnits.map((u) => u.name).join('、')} 拉高吃雞上限`
        : '補齊二星前排＋減抗／減療功能裝拚決戰對位',
      detail: actLv >= 9 ? comp.howToPlay.spike : comp.howToPlay.late,
      keyUnits: lateCapUnits.length ? lateCapUnits : coreUnitsList,
      unlockReminders: unlocksForStage(5),
    },
  ];
}

export function computeRecommendedItems(params: {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  effectiveComponentCounts: Map<string, number>;
  topViableComps: LiveCompStat[];
  transitionBoard: DynamicTransitionBoard | null;
}): ScoredItemRecommendation[] {
  const { s19, liveStats, effectiveComponentCounts, topViableComps, transitionBoard } = params;
  const top8 = topViableComps.slice(0, 8);
  const compCount = Math.max(1, top8.length);

  const items: ScoredItemRecommendation[] = s19.catalog.craftable_items.map((recipe: CraftableItemEntry) => {
    const stat = liveStats.items[recipe.id];
    const metaScore = normalizeAvgPlace(stat?.avgPlace ?? 4.5);

    const viableCompCount = top8.filter((c) =>
      c.builds.some((b) => b.itemIds.includes(recipe.id))
    ).length;
    const flexScore = clamp(Math.round((viableCompCount / Math.min(5, compCount)) * 100), 15, 100);

    const [c0, c1] = recipe.components;
    const matchedCount =
      c0 === c1
        ? Math.min(2, effectiveComponentCounts.get(c0) || 0)
        : ((effectiveComponentCounts.get(c0) || 0) > 0 ? 1 : 0) +
          ((effectiveComponentCounts.get(c1) || 0) > 0 ? 1 : 0);
    const canCraftNow = matchedCount >= 2;
    const slamScore = canCraftNow ? 96 : matchedCount === 1 ? 56 : 18;

    const score = clamp(Math.round(0.35 * metaScore + 0.35 * flexScore + 0.3 * slamScore), 1, 99);

    const itemArch = inferItemArchetype(recipe.id);
    const holder =
      transitionBoard?.units.find((u) => {
        if (itemArch === 'tank') return u.roleTag === '主坦打工' || inferUnitArchetype(liveStats.champions[u.championId]) === 'tank';
        return u.roleTag === '主C打工' || u.roleTag === '終陣核心';
      })?.name || (itemArch === 'tank' ? '前排主坦' : '主力輸出');

    return {
      itemId: recipe.id,
      name: recipe.name,
      components: recipe.components,
      componentNames: recipe.component_names,
      score,
      metaScore,
      flexScore,
      slamScore,
      canCraftNow,
      matchedCount,
      viableCompCount,
      avgPlace: stat?.avgPlace ?? 4.5,
      top4Rate: stat?.top4Rate ?? 50,
      tier: stat?.tier || 'B',
      recommendedHolder: holder,
    };
  });

  items.sort((a, b) => {
    if (a.canCraftNow !== b.canCraftNow) return a.canCraftNow ? -1 : 1;
    return b.score - a.score;
  });
  return items;
}

export function computeNextPickRecommendations(params: {
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
  stageNum: number;
  currentLevel: number;
  boardUnitIds: string[];
  effectiveComponentIds: Set<string>;
  shop: readonly DetectedShopSlot[];
  unlockTasks: UnlockTaskResolution;
  topBranches: FlexRouteBranch[];
  pinnedCompId: string | null;
}): { nextPicks: NextPickRecommendation[]; transitionHighlightIds: string[] } {
  const {
    s19,
    liveStats,
    stageNum,
    currentLevel,
    boardUnitIds,
    effectiveComponentIds,
    shop,
    unlockTasks,
    topBranches,
    pinnedCompId,
  } = params;

  const { wNow, wEnd } = getStageHorizonWeights(stageNum);
  const ownedSet = new Set(boardUnitIds);
  const shopIds = new Set(filterDecisionShopOffers(shop, s19.catalog).map((slot) => slot.championId));

  // Current trait counts on player's board
  const boardTraitCounts = new Map<string, number>();
  for (const uid of boardUnitIds) {
    for (const t of liveStats.champions[uid]?.traits || []) {
      boardTraitCounts.set(t, (boardTraitCounts.get(t) || 0) + 1);
    }
  }

  // Preferred damage archetype from player's current components
  let apComps = 0;
  let adComps = 0;
  let tankComps = 0;
  for (const cid of effectiveComponentIds) {
    if (cid.includes('Rod') || cid.includes('Tear')) apComps += 1;
    if (cid.includes('Sword') || cid.includes('Bow') || cid.includes('Gloves')) adComps += 1;
    if (cid.includes('Vest') || cid.includes('Cloak') || cid.includes('Belt')) tankComps += 1;
  }

  const primaryBranch = topBranches.find((b) => b.comp.id === pinnedCompId) || topBranches[0];
  const top3Comps = topBranches.slice(0, 3);
  const transitionUnitSet = new Set(
    (primaryBranch?.transitionBoard.units || []).map((u) => u.championId)
  );
  const primaryCoreIds = new Set(primaryBranch ? getCompCoreIds(primaryBranch.comp) : []);
  const primaryAllIds = new Set(primaryBranch?.comp.units || []);

  const scored: NextPickRecommendation[] = [];

  for (const champ of s19.catalog.champions) {
    const stat = liveStats.champions[champ.id];
    if (!stat || unlockTasks.tasks[champ.id]?.blocked) continue;

    const inShopNow = shopIds.has(champ.id);
    const shopAccess = getShopTargetAccess(champ, currentLevel, s19.rules, unlockTasks.statuses[champ.id]);
    const { slotOddsPct, rollHitPct } = shopAccess.normalShop ? computeShopHitOdds(champ.cost, currentLevel, s19)
      : { slotOddsPct: 0, rollHitPct: 0 };

    // Never recommend unbuyable 0%-odds units as "next pick right now" unless already in shop
    if (rollHitPct <= 0 && !inShopNow && !shopAccess.guaranteedFirstRefresh) continue;

    const metaBase = normalizeAvgPlace(stat.avgPlace);
    const arch = inferUnitArchetype(stat);

    // 1. BoardUpgradeNow: trait triggers + item holder fit + individual meta power
    const triggeredTraits: string[] = [];
    for (const t of stat.traits) {
      const prevCnt = boardTraitCounts.get(t) || 0;
      if (prevCnt === 1 || prevCnt === 3 || prevCnt === 5) {
        triggeredTraits.push(`${prevCnt + 1} ${t}`);
      }
    }
    const traitBonus = triggeredTraits.length * 18;
    const itemFitBonus =
      (arch === 'ap' && apComps > 0 ? 14 : 0) +
      (arch === 'ad' && adComps > 0 ? 14 : 0) +
      (arch === 'tank' && tankComps > 0 ? 12 : 0);
    const transitionFitBonus = transitionUnitSet.has(champ.id) ? 18 : 0;
    const alreadyOwnedStarBonus = ownedSet.has(champ.id) ? 10 : 0; // chasing 2-star upgrade!
    const nowScore = clamp(
      Math.round(metaBase * 0.55 + traitBonus + itemFitBonus + transitionFitBonus + alreadyOwnedStarBonus),
      10,
      99
    );

    // 2. CompPathValue: pinned core + top-3 multi-route flexibility
    const multiBranchHits = top3Comps.filter((b) => b.comp.units.includes(champ.id)).length;
    const inPrimaryCore = primaryCoreIds.has(champ.id);
    const inPrimaryAny = primaryAllIds.has(champ.id);
    const endScore = clamp(
      Math.round(
        (inPrimaryCore ? 56 : inPrimaryAny ? 36 : 12) +
          multiBranchHits * 15 +
          (transitionUnitSet.has(champ.id) ? 12 : 0) +
          metaBase * 0.2
      ),
      10,
      99
    );

    // 3. HitOddsBonus + visible-in-shop boost
    const oddsBonus = clamp(Math.round(rollHitPct * 0.55), 0, 14) + (inShopNow ? 6 : 0);
    const total = clamp(Math.round(wNow * nowScore + wEnd * endScore + oddsBonus * 0.45), 1, 99);

    let pickTag: NextPickRecommendation['pickTag'];
    let reason: string;
    if (inPrimaryCore) {
      pickTag = '核心必拿';
      reason = `${primaryBranch?.comp.name || '目標陣容'} 核心卡${ownedSet.has(champ.id) ? '（追二星）' : ''}`;
    } else if (triggeredTraits.length > 0) {
      pickTag = '補羈絆';
      reason = `放上場立刻開出 ${triggeredTraits.slice(0, 2).join('、')}`;
    } else if (multiBranchHits >= 2) {
      pickTag = '多陣彈性';
      reason = `同時通往 Top ${multiBranchHits} 套可行終陣，保彈性不鎖死`;
    } else if (transitionUnitSet.has(champ.id) && (arch === 'ap' || arch === 'ad' || arch === 'tank')) {
      pickTag = '帶裝打工';
      reason = `適合當前期 ${arch === 'ap' ? '法系' : arch === 'ad' ? '物理' : '前排坦裝'} 打工仔穩血`;
    } else {
      pickTag = '強勢過渡';
      reason = `當前版本單卡強度高（${stat.tier}級 · 均#${stat.avgPlace.toFixed(2)}）`;
    }

    if (shopAccess.guaranteedFirstRefresh) pickTag = '解鎖首刷';

    scored.push({
      championId: champ.id,
      name: champ.name,
      cost: champ.cost,
      score: total,
      nowScore,
      endScore,
      pickTag,
      reason,
      avgPlace: stat.avgPlace,
      top4Rate: stat.top4Rate,
      winRate: stat.winRate,
      tier: stat.tier,
      slotOddsPct,
      rollHitPct,
      triggeredTraits,
      inShopNow,
      guaranteedFirstRefresh: shopAccess.guaranteedFirstRefresh,
      unlockable: champ.unlockable,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  const nextPicks = scored.slice(0, 6);

  // Highlight top transition / item-holder units on the floating HUD (exclude pinned final units which already get gold star)
  const transitionHighlightIds = scored
    .filter((p) => !p.guaranteedFirstRefresh && !primaryAllIds.has(p.championId) && (p.pickTag === '帶裝打工' || p.pickTag === '補羈絆' || p.pickTag === '多陣彈性' || p.score >= 76))
    .slice(0, 8)
    .map((p) => p.championId);

  return { nextPicks, transitionHighlightIds };
}

export function evaluateDualCompScore(params: {
  comp: LiveCompStat;
  stageNum: number;
  currentLevel: number;
  boardUnitIds: string[];
  benchUnitIds: string[];
  seenPoolIds: Set<string>;
  unlockTasks?: UnlockTaskResolution;
  unitFit: number;
  itemFit: number;
  goldPr?: number;
  windowStatus: 'spike_now' | 'prepare' | 'late_cap' | 'too_late';
  s19: S19DataBundle;
  liveStats: LiveStatsBundle;
}): DualCompScoreBreakdown {
  const {
    comp,
    stageNum,
    currentLevel,
    boardUnitIds,
    benchUnitIds,
    seenPoolIds,
    unlockTasks,
    unitFit,
    itemFit,
    goldPr,
    windowStatus,
    s19,
    liveStats,
  } = params;

  const { wNow, wEnd } = getStageHorizonWeights(stageNum);

  const transitionBoard = buildDynamicTransitionBoard({
    comp,
    currentLevel,
    boardUnitIds,
    seenPoolIds,
    unlockTasks,
    s19,
    liveStats,
  });

  const roadmap = buildCompRoadmap({
    comp,
    currentStageNum: stageNum,
    transitionBoard,
    s19,
    economyConfig: s19.rules.economy_benchmarks,
  });

  // 1. Endgame Fit Score (0..100)
  const metaStrength = normalizeAvgPlace(comp.avgPlace);
  // Economy PR fit (0..100)
  let econFitScore = 70;
  if (typeof goldPr === 'number') {
    if (comp.activationLevel >= 9) {
      econFitScore = goldPr >= 75 ? 95 : goldPr >= 55 ? 74 : goldPr >= 35 ? 48 : 24;
    } else if (comp.activationLevel === 8) {
      econFitScore = goldPr >= 65 ? 90 : goldPr >= 40 ? 76 : goldPr >= 25 ? 58 : 40;
    } else {
      econFitScore = goldPr >= 60 ? 88 : goldPr >= 35 ? 76 : 64;
    }
  }

  const endgameScore = clamp(
    Math.round(metaStrength * 0.56 + unitFit + itemFit + (econFitScore - 65) * 0.28),
    15,
    99
  );

  // 2. Transition Bridge Score (0..100)
  const transOwnedHits = transitionBoard.units.filter((u) => u.owned).length;
  const bench = new Set(benchUnitIds);
  const transBenchHits = transitionBoard.units.filter((u) => !u.owned && bench.has(u.championId)).length;
  const transShopHits = transitionBoard.units.filter((u) =>
    !u.owned && !bench.has(u.championId) && seenPoolIds.has(u.championId)).length;
  const transAvgMeta =
    transitionBoard.units.length > 0
      ? transitionBoard.units.reduce((acc, u) => acc + normalizeAvgPlace(u.avgPlace), 0) /
        transitionBoard.units.length
      : 55;
  const transitionScore = clamp(
    Math.round(
      transAvgMeta * 0.45 +
        transitionBoard.smoothnessPct * 0.35 +
        Math.min(24, transOwnedHits * 8 + transBenchHits * 5 + transShopHits * 2) +
        Math.min(12, transitionBoard.activeTraits.length * 5)
    ),
    20,
    99
  );

  // 3. Timing Gate
  const timingGate =
    windowStatus === 'too_late'
      ? 0.35
      : windowStatus === 'spike_now'
      ? 1.05
      : windowStatus === 'late_cap'
      ? 0.96
      : 1.0;

  const rawCombined = wNow * transitionScore + wEnd * endgameScore;
  const totalScore = clamp(Math.round(rawCombined * timingGate), 10, 99);

  return {
    totalScore,
    transitionScore,
    endgameScore,
    econFitScore,
    timingGate,
    transitionBoard,
    roadmap,
  };
}

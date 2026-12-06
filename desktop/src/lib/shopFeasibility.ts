import type { ChampionEntry, S19DataBundle } from '../types';
import { readShopSlotOdds } from './ruleText';

export type ShopUnlockStatus = 'pending_first_refresh' | 'unlocked' | 'not_unlocked' | 'unknown';

export function shopTierOdds(cost: number, level: number, rules: S19DataBundle['rules']): number {
  return readShopSlotOdds(rules, level, Math.min(cost, 5)) ?? 0;
}

export function getShopTargetAccess(
  champion: ChampionEntry,
  level: number,
  rules: S19DataBundle['rules'],
  unlockStatus: ShopUnlockStatus = 'unknown',
) {
  const levelAllowsUnlock = level >= (champion.unlock?.required_level ?? 0);
  return {
    normalShop: shopTierOdds(champion.cost, level, rules) > 0
      && (!champion.unlockable || (levelAllowsUnlock && unlockStatus === 'unlocked')),
    guaranteedFirstRefresh: champion.unlockable && levelAllowsUnlock && unlockStatus === 'pending_first_refresh',
  };
}

export function buildRerollAdvice({ targetIds, s19, level, gold, hp, owned, unlocks }: {
  targetIds: readonly string[];
  s19: S19DataBundle;
  level: number;
  gold: number | null;
  hp: number | null;
  owned?: ReadonlyMap<string, number>;
  unlocks?: ReadonlyMap<string, ShopUnlockStatus>;
}): string {
  const championById = new Map(s19.catalog.champions.map((champion) => [champion.id, champion]));
  const targets = targetIds.flatMap((id) => {
    const champion = championById.get(id);
    return champion ? [champion] : [];
  });
  if (!targets.length) return '目前沒有確認的慢刷目標。先留可上場的對子與前排，觀察自然商店。';
  const remaining = targets.filter((champion) => (owned?.get(champion.id) ?? 0) < 9);
  if (!remaining.length) return '三星目標已成型，開始存錢升等補羈絆。';

  const firstRefreshAdvice = buildFirstUnlockRefreshAdvice(remaining.map((champion) => champion.id), s19, level, gold, unlocks);
  if (firstRefreshAdvice) return firstRefreshAdvice;

  const available = remaining.filter((champion) => getShopTargetAccess(champion, level, s19.rules, unlocks?.get(champion.id)).normalShop);
  if (!available.length) return '先確認解鎖任務與目前等級的商店機率，再決定是否花金幣。';

  const names = available.map((champion) => champion.name).join('、');
  if (gold == null) return `先確認金錢，再決定是否慢刷 ${names}。自然商店有對子可優先留。`;

  const minimumSpend = 2 + Math.min(...available.map((champion) => champion.cost));
  if (gold < minimumSpend) return '金幣不足以同時支付一次刷新與買牌，先等自然刷新。';
  if (hp != null && hp <= 35) return `血量偏低（HP ${hp}），優先用可負擔的預算補 ${names} 或前排二星穩血。`;
  const affordable = available.filter((champion) => gold - 50 >= 2 + champion.cost);
  if (!affordable.length) return `先存利息並用自然商店補 ${names}，有多餘金幣再慢刷。`;
  return `維持 50 金，使用多餘金幣慢刷 ${affordable.map((champion) => champion.name).join('、')} 三星，刷新前預留買牌費用。`;
}

export function buildFirstUnlockRefreshAdvice(
  ids: readonly string[], s19: S19DataBundle, level: number | null, gold: number | null,
  unlocks?: ReadonlyMap<string, ShopUnlockStatus>,
): string | null {
  const pending = s19.catalog.champions.filter((champion) =>
    ids.includes(champion.id) && unlocks?.get(champion.id) === 'pending_first_refresh');
  if (!pending.length) return null;

  const available = pending.filter((champion) => level != null
    && getShopTargetAccess(champion, level, s19.rules, 'pending_first_refresh').guaranteedFirstRefresh);
  if (!available.length) return '已確認解鎖任務完成，先核對等級條件，達標後再等解鎖首刷。';

  const names = available.map((champion) => champion.name).join('、');
  const buyCost = Math.min(...available.map((champion) => champion.cost));
  if (gold == null || gold < 2 + buyCost) {
    return `已確認 ${names} 任務完成。先等自然刷新，預留買牌費用後再取得解鎖首張。`;
  }
  return `已確認 ${names} 任務完成。等自然刷新，或預留首張買牌費用後刷新一次；先取得解鎖首張，再評估持續刷新。`;
}

import type { ChampionEntry, DetectedShopSlot, LiveDetectionFrame, S19DataBundle } from '../types';
import { isVisionEvidenceFresh } from './visionFreshness';
import type { ShopUnlockStatus } from './shopFeasibility';

export interface ManualUnlockTask {
  status: ShopUnlockStatus;
  progress?: number;
  round?: string | null;
}

export function isReliableShopOffer(slot: DetectedShopSlot): slot is DetectedShopSlot & { championId: string } {
  return Boolean(slot.championId && !slot.empty && Number.isFinite(slot.confidence) && slot.confidence >= 0.8);
}

export function filterDecisionShopOffers(shop: readonly DetectedShopSlot[], catalog: S19DataBundle['catalog']) {
  const unlockable = new Set(catalog.champions.filter((unit) => unit.unlockable).map((unit) => unit.id));
  return shop.filter((slot): slot is DetectedShopSlot & { championId: string } =>
    Boolean(slot.championId && !slot.empty && (!unlockable.has(slot.championId) || isReliableShopOffer(slot))));
}

export function getDecisionShopOffers(frame: LiveDetectionFrame | null, catalog: S19DataBundle['catalog'], now = Date.now()) {
  return frame?.tftWindowFound && !frame.augmentModalActive && isVisionEvidenceFresh(frame.timestamp, now)
    ? filterDecisionShopOffers(frame.shop, catalog) : [];
}

const exclusiveAkalis = ['DA_AkaliKDA19', 'DA_Akali_TrueDamage19'] as const;

export function getUnlockUnitName(unit: ChampionEntry): string {
  if (unit.id === exclusiveAkalis[0]) return `K/DA ${unit.name}`;
  if (unit.id === exclusiveAkalis[1]) return `True Damage ${unit.name}`;
  return unit.name;
}

/** Positive evidence is retained for this match; missing offers are not negative evidence. */
export type ConfirmedUnlocks = Readonly<Record<string, 'unlocked'>>;
export interface MatchUnlockState {
  match: number;
  observedAt: number;
  confirmed: ConfirmedUnlocks;
  manual?: Readonly<Record<string, ManualUnlockTask>>;
}
export const emptyMatchUnlocks: MatchUnlockState = { match: 0, observedAt: 0, confirmed: {} };

export function observeMatchUnlocks(
  previous: MatchUnlockState,
  match: number,
  frame: LiveDetectionFrame | null,
  catalog: S19DataBundle['catalog'],
  confirmedOwnedIds: readonly string[] = [],
  now = Date.now(),
): MatchUnlockState {
  const state = match === previous.match ? previous : { match, observedAt: 0, confirmed: {} };
  const unlockable = new Set(catalog.champions.filter((unit) => unit.unlockable).map((unit) => unit.id));
  const fresh = frame && frame.tftWindowFound && frame.timestamp > state.observedAt
    && isVisionEvidenceFresh(frame.timestamp, now);
  const offers = fresh ? getDecisionShopOffers(frame, catalog, now).filter(isReliableShopOffer).map((slot) => slot.championId) : [];
  const ids = [...confirmedOwnedIds, ...offers].filter((id) => unlockable.has(id) && !state.confirmed[id]);
  if (!ids.length && !fresh) return state;
  return {
    match,
    observedAt: fresh ? frame.timestamp : state.observedAt,
    confirmed: ids.length ? { ...state.confirmed, ...Object.fromEntries(ids.map((id) => [id, 'unlocked' as const])) } : state.confirmed,
    manual: state.manual,
  };
}

/** Progress is descriptive evidence, never an automatic claim that a task completed. */
export function recordManualUnlock(
  previous: MatchUnlockState, match: number, championId: string, status: ShopUnlockStatus,
  progress?: number, round?: string | null,
): MatchUnlockState {
  const state = previous.match === match ? previous : { match, observedAt: 0, confirmed: {} };
  return { ...state, manual: { ...state.manual, [championId]: {
    status, round,
    progress: Number.isFinite(progress) && progress! >= 0 ? Math.floor(progress!) : undefined,
  } } };
}

export interface UnlockTask {
  status: ShopUnlockStatus;
  progress?: number;
  required?: number;
  reason: string;
  name: string;
  blocked?: boolean;
}

export interface UnlockTaskResolution {
  statuses: Record<string, ShopUnlockStatus>;
  tasks: Record<string, UnlockTask>;
  directTasks: Readonly<Record<string, UnlockTask>>;
  confirmed: ConfirmedUnlocks;
  exclusivePair: readonly [string, string] | null;
}

export function recordManualUnlockProgress(
  previous: MatchUnlockState, match: number, championId: string, progress?: number,
): MatchUnlockState {
  const entry = previous.match === match ? previous.manual?.[championId] : undefined;
  return recordManualUnlock(previous, match, championId, entry?.status ?? 'unknown', progress, entry?.round);
}

function afterStageTwoCarousel(round: string | null | undefined) {
  const match = /^(\d+)-(\d+)$/.exec(round ?? '');
  return Boolean(match && (Number(match[1]) > 2 || (Number(match[1]) === 2 && Number(match[2]) >= 4)));
}

export function resolveUnlockTasks(
  state: MatchUnlockState, catalog: S19DataBundle['catalog'], round: string | null,
): UnlockTaskResolution {
  const directTasks: Record<string, UnlockTask> = {};
  const unlockable = catalog.champions.filter((unit) => unit.unlockable);
  for (const champion of unlockable) {
    const manual = state.manual?.[champion.id];
    let status: ShopUnlockStatus = manual?.status ?? 'unknown';
    const condition = champion.unlock?.conditions[0];
    let blocked = false;
    let reason = status === 'unlocked' ? '本局已確認解鎖'
      : status === 'pending_first_refresh' ? '已確認任務完成，待解鎖後首次刷新'
      : status === 'not_unlocked' ? '人工確認任務尚未完成' : '缺少本局解鎖紀錄';
    // The catalog explicitly describes this deadline. Never infer missed from missing history.
    if (condition?.name === 'DA_Seraphine19_Unlock' && condition.description.includes('階段2聯合徵召前')) {
      if (status === 'not_unlocked' && afterStageTwoCarousel(manual?.round)) {
        reason = '人工確認已錯過階段2選秀前期限';
        blocked = true;
      } else if (status !== 'unlocked' && status !== 'pending_first_refresh') {
        if (afterStageTwoCarousel(round)) {
          status = 'unknown';
          reason = '已過階段2選秀前期限；紀錄不足，請確認當時是否完成';
        } else reason = '階段2選秀前重抽4次；請人工記錄進度';
      }
    }
    directTasks[champion.id] = { status, reason, blocked, name: getUnlockUnitName(champion), progress: manual?.progress, required: condition?.required_value };
  }
  const exclusivePair = exclusiveAkalis.every((id) => unlockable.find((unit) => unit.id === id)
    ?.unlock?.conditions.some((condition) => condition.description.includes('尚未解鎖'))) ? exclusiveAkalis : null;
  return applyUnlockEvidence(directTasks, state.confirmed, exclusivePair);
}

function applyUnlockEvidence(
  directTasks: UnlockTaskResolution['directTasks'],
  confirmed: ConfirmedUnlocks,
  exclusivePair: UnlockTaskResolution['exclusivePair'],
): UnlockTaskResolution {
  const tasks = { ...directTasks };
  for (const id of Object.keys(confirmed)) {
    if (tasks[id]) tasks[id] = { ...tasks[id], status: 'unlocked', blocked: false, reason: '本局已確認解鎖' };
  }

  if (exclusivePair) {
    const [left, right] = exclusivePair;
    const strength = (id: string) => confirmed[id] ? 3 : tasks[id].status === 'unlocked' ? 2
      : tasks[id].status === 'pending_first_refresh' ? 1 : 0;
    const leftStrength = strength(left);
    const rightStrength = strength(right);
    const conflict = '兩種阿卡莉解鎖紀錄互相衝突，請人工核對';
    if (leftStrength && leftStrength === rightStrength) {
      for (const id of exclusivePair) tasks[id] = { ...tasks[id], status: 'unknown', blocked: true, reason: conflict };
    } else if (leftStrength !== rightStrength) {
      const [winner, loser] = leftStrength > rightStrength ? exclusivePair : [right, left];
      const reason = tasks[winner].status === 'pending_first_refresh'
        ? '另一種阿卡莉已確認完成解鎖任務，互斥條件不成立'
        : '另一種阿卡莉已確認解鎖，互斥條件不成立';
      tasks[loser] = { ...tasks[loser], status: 'not_unlocked', blocked: true,
        reason: Math.min(leftStrength, rightStrength) ? `${reason}；${conflict}` : reason };
    }
  }
  return {
    tasks, directTasks, confirmed, exclusivePair,
    statuses: Object.fromEntries(Object.entries(tasks).map(([id, task]) => [id, task.status])),
  };
}

export function getCompCoreIds(comp: {
  units: readonly string[];
  builds: ReadonlyArray<{ championId: string }>;
  strategy?: {
    lateAdditionIds?: readonly string[];
    mainCarryId?: string | null;
    mainTankId?: string | null;
    rerollTargetIds?: readonly string[];
  };
}) {
  const lateAdditions = new Set(comp.strategy?.lateAdditionIds);
  const builds = comp.builds.length ? comp.builds.map((build) => build.championId) : comp.units;
  const targets = [comp.strategy?.mainCarryId, comp.strategy?.mainTankId, ...(comp.strategy?.rerollTargetIds ?? [])];
  return [...new Set([...builds, ...targets])].filter((id): id is string => Boolean(id && !lateAdditions.has(id)));
}

export function evaluateUnlockRequirements(ids: readonly string[], resolution?: UnlockTaskResolution) {
  const mutuallyExclusive = resolution?.exclusivePair?.every((id) => ids.includes(id))
    ? ['陣容核心需要兩種互斥的阿卡莉'] : [];
  const unresolved = [...new Set(ids)].flatMap((id) => {
    const task = resolution?.tasks[id];
    return task && task.status !== 'unlocked' ? [{ id, ...task }] : [];
  });
  const describe = (task: UnlockTask) => `${task.name}：${task.reason}`;
  const blockingReasons = [...mutuallyExclusive, ...unresolved.filter((task) => task.blocked).map(describe)];
  return {
    blocked: blockingReasons.length > 0,
    blockingReasons,
    pendingIds: unresolved.filter((task) => task.status === 'pending_first_refresh').map((task) => task.id),
    penalty: Math.min(24, unresolved.reduce((sum, task) => sum + (task.status === 'pending_first_refresh' ? 2 : 12), 0)),
    reasons: unresolved.map(describe),
  };
}

/** Current reliable ownership/offers supersede an older manual task failure. */
export function withConfirmedUnlockEvidence(resolution: UnlockTaskResolution, ids: Iterable<string>): UnlockTaskResolution {
  const confirmed = { ...resolution.confirmed };
  let changed = false;
  for (const id of ids) {
    if (!resolution.directTasks[id] || confirmed[id]) continue;
    confirmed[id] = 'unlocked';
    changed = true;
  }
  return changed ? applyUnlockEvidence(resolution.directTasks, confirmed, resolution.exclusivePair) : resolution;
}

export function resolveDecisionUnlockTasks(
  catalog: S19DataBundle['catalog'],
  resolution: UnlockTaskResolution | undefined,
  owned: Iterable<string>,
  shop: readonly DetectedShopSlot[],
  confirmed: ConfirmedUnlocks = {},
  round: string | null = null,
): UnlockTaskResolution {
  return withConfirmedUnlockEvidence(resolution ?? resolveUnlockTasks(emptyMatchUnlocks, catalog, round),
    [...Object.keys(confirmed), ...owned, ...shop.filter(isReliableShopOffer).map((slot) => slot.championId)]);
}

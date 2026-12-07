import type { ChampionEntry, DetectedShopSlot, LiveDetectionFrame, S19DataBundle, S19Rules } from '../types';
import { isVisionEvidenceFresh } from './visionFreshness';
import type { ShopUnlockStatus } from './shopFeasibility';

export type UnlockRulesSource =
  | (Partial<Pick<S19Rules, 'set'>> & Pick<S19Rules, 'unlock_rules'>)
  | null
  | undefined;

export function getUnlockRulesForSet(
  rules?: UnlockRulesSource,
  set?: number,
): S19Rules['unlock_rules'] | undefined {
  if (!rules?.unlock_rules) return undefined;
  if (typeof set === 'number' && rules.set !== set) return undefined;
  return rules.unlock_rules;
}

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
    Boolean(slot.championId && !slot.empty && (!unlockable.has(slot.championId) || isReliableShopOffer(slot)))
  );
}

export function getDecisionShopOffers(frame: LiveDetectionFrame | null, catalog: S19DataBundle['catalog'], now = Date.now()) {
  return frame?.tftWindowFound && !frame.augmentModalActive && isVisionEvidenceFresh(frame.timestamp, now)
    ? filterDecisionShopOffers(frame.shop, catalog)
    : [];
}

export function getUnlockUnitName(unit: ChampionEntry, rules?: UnlockRulesSource, set?: number): string {
  for (const pair of getUnlockRulesForSet(rules, set)?.exclusive_pairs ?? []) {
    const prefix = pair.display_prefixes?.[unit.id];
    if (prefix) return `${prefix}${unit.name}`;
  }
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
  now = Date.now()
): MatchUnlockState {
  const state = match === previous.match ? previous : { match, observedAt: 0, confirmed: {} };
  const unlockable = new Set(catalog.champions.filter((unit) => unit.unlockable).map((unit) => unit.id));
  const fresh =
    frame && frame.tftWindowFound && frame.timestamp > state.observedAt && isVisionEvidenceFresh(frame.timestamp, now);
  const offers = fresh
    ? getDecisionShopOffers(frame, catalog, now)
        .filter(isReliableShopOffer)
        .map((slot) => slot.championId)
    : [];
  const ids = [...confirmedOwnedIds, ...offers].filter((id) => unlockable.has(id) && !state.confirmed[id]);
  if (!ids.length && !fresh) return state;
  return {
    match,
    observedAt: fresh ? frame.timestamp : state.observedAt,
    confirmed: ids.length
      ? { ...state.confirmed, ...Object.fromEntries(ids.map((id) => [id, 'unlocked' as const])) }
      : state.confirmed,
    manual: state.manual,
  };
}

/** Progress is descriptive evidence, never an automatic claim that a task completed. */
export function recordManualUnlock(
  previous: MatchUnlockState,
  match: number,
  championId: string,
  status: ShopUnlockStatus,
  progress?: number,
  round?: string | null
): MatchUnlockState {
  const state = previous.match === match ? previous : { match, observedAt: 0, confirmed: {} };
  return {
    ...state,
    manual: {
      ...state.manual,
      [championId]: {
        status,
        round,
        progress: Number.isFinite(progress) && progress! >= 0 ? Math.floor(progress!) : undefined,
      },
    },
  };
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
  exclusivePairs: ReadonlyArray<readonly [string, string]>;
}

export function recordManualUnlockProgress(
  previous: MatchUnlockState,
  match: number,
  championId: string,
  progress?: number
): MatchUnlockState {
  const entry = previous.match === match ? previous.manual?.[championId] : undefined;
  return recordManualUnlock(previous, match, championId, entry?.status ?? 'unknown', progress, entry?.round);
}

function parseRound(round: string | null | undefined): [number, number] | null {
  const match = /^(\d+)-(\d+)$/.exec(round ?? '');
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function isRoundAtOrAfter(round: string | null | undefined, threshold: string): boolean {
  const current = parseRound(round);
  const limit = parseRound(threshold);
  return Boolean(current && limit && (current[0] > limit[0] || (current[0] === limit[0] && current[1] >= limit[1])));
}

export function resolveUnlockTasks(
  state: MatchUnlockState,
  catalog: S19DataBundle['catalog'],
  round: string | null,
  rules?: UnlockRulesSource
): UnlockTaskResolution {
  const directTasks: Record<string, UnlockTask> = {};
  const unlockable = catalog.champions.filter((unit) => unit.unlockable);
  const activeUnlockRules = getUnlockRulesForSet(rules, catalog.set);
  const deadlines = activeUnlockRules?.deadlines ?? [];

  for (const champion of unlockable) {
    const manual = state.manual?.[champion.id];
    let status: ShopUnlockStatus = manual?.status ?? 'unknown';
    const condition = champion.unlock?.conditions[0];
    let blocked = false;
    let reason =
      status === 'unlocked'
        ? '本局已確認解鎖'
        : status === 'pending_first_refresh'
          ? '已確認任務完成，待解鎖後首次刷新'
          : status === 'not_unlocked'
            ? '人工確認任務尚未完成'
            : '缺少本局解鎖紀錄';

    const deadline = deadlines.find(
      (entry) =>
        entry.champion_id === champion.id &&
        (!entry.condition_name || champion.unlock?.conditions.some((c) => c.name === entry.condition_name))
    );
    if (deadline) {
      if (status === 'not_unlocked' && isRoundAtOrAfter(manual?.round, deadline.before_round)) {
        reason = `人工確認已錯過${deadline.label_zh_tw}期限`;
        blocked = true;
      } else if (status !== 'unlocked' && status !== 'pending_first_refresh') {
        if (isRoundAtOrAfter(round, deadline.before_round)) {
          status = 'unknown';
          reason = `已過${deadline.label_zh_tw}期限；紀錄不足，請確認當時是否完成`;
        } else {
          reason = deadline.reminder_zh_tw || `${deadline.label_zh_tw}完成任務；請人工記錄進度`;
        }
      }
    }

    directTasks[champion.id] = {
      status,
      reason,
      blocked,
      name: getUnlockUnitName(champion, rules, catalog.set),
      progress: manual?.progress,
      required: condition?.required_value,
    };
  }

  const unlockableIds = new Set(unlockable.map((unit) => unit.id));
  const exclusivePairs: ReadonlyArray<readonly [string, string]> = (activeUnlockRules?.exclusive_pairs ?? [])
    .map((pair) => pair.champion_ids)
    .filter((ids): ids is [string, string] => ids.length === 2 && ids.every((id) => unlockableIds.has(id)));

  return applyUnlockEvidence(directTasks, state.confirmed, exclusivePairs);
}

function applyUnlockEvidence(
  directTasks: UnlockTaskResolution['directTasks'],
  confirmed: ConfirmedUnlocks,
  exclusivePairs: ReadonlyArray<readonly [string, string]>
): UnlockTaskResolution {
  const tasks = { ...directTasks };
  for (const id of Object.keys(confirmed)) {
    if (tasks[id]) tasks[id] = { ...tasks[id], status: 'unlocked', blocked: false, reason: '本局已確認解鎖' };
  }

  for (const pair of exclusivePairs) {
    const [left, right] = pair;
    if (!tasks[left] || !tasks[right]) continue;
    const strength = (id: string) =>
      confirmed[id] ? 3 : tasks[id].status === 'unlocked' ? 2 : tasks[id].status === 'pending_first_refresh' ? 1 : 0;
    const leftStrength = strength(left);
    const rightStrength = strength(right);
    const conflict = `${tasks[left].name} 與 ${tasks[right].name} 解鎖紀錄互相衝突，請人工核對`;
    if (leftStrength && leftStrength === rightStrength) {
      for (const id of pair) tasks[id] = { ...tasks[id], status: 'unknown', blocked: true, reason: conflict };
    } else if (leftStrength !== rightStrength) {
      const [winner, loser] = leftStrength > rightStrength ? pair : [right, left];
      const reason =
        tasks[winner].status === 'pending_first_refresh'
          ? `${tasks[winner].name} 已確認完成解鎖任務，互斥條件不成立`
          : `${tasks[winner].name} 已確認解鎖，互斥條件不成立`;
      tasks[loser] = {
        ...tasks[loser],
        status: 'not_unlocked',
        blocked: true,
        reason: Math.min(leftStrength, rightStrength) ? `${reason}；${conflict}` : reason,
      };
    }
  }

  return {
    tasks,
    directTasks,
    confirmed,
    exclusivePair: exclusivePairs[0] ?? null,
    exclusivePairs,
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
  const pairs = resolution?.exclusivePairs ?? (resolution?.exclusivePair ? [resolution.exclusivePair] : []);
  const mutuallyExclusive = pairs
    .filter((pair) => pair.every((id) => ids.includes(id)))
    .map(([left, right]) => `陣容核心同時需要互斥的 ${resolution?.tasks[left]?.name ?? left} 與 ${resolution?.tasks[right]?.name ?? right}`);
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
  const pairs = resolution.exclusivePairs ?? (resolution.exclusivePair ? [resolution.exclusivePair] : []);
  return changed ? applyUnlockEvidence(resolution.directTasks, confirmed, pairs) : resolution;
}

export function resolveDecisionUnlockTasks(
  catalog: S19DataBundle['catalog'],
  resolution: UnlockTaskResolution | undefined,
  owned: Iterable<string>,
  shop: readonly DetectedShopSlot[],
  confirmed: ConfirmedUnlocks = {},
  round: string | null = null,
  rules?: UnlockRulesSource
): UnlockTaskResolution {
  return withConfirmedUnlockEvidence(resolution ?? resolveUnlockTasks(emptyMatchUnlocks, catalog, round, rules), [
    ...Object.keys(confirmed),
    ...owned,
    ...shop.filter(isReliableShopOffer).map((slot) => slot.championId),
  ]);
}

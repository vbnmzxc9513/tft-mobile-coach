import type { CatalogItemEntry, DetectedItemSlot, EncounterEntry, S19DataBundle } from '../types';

export type SpecialEquipmentCategory = 'emblem' | 'artifact';

export interface SpecialEquipmentEntry {
  itemId: string;
  category: SpecialEquipmentCategory;
  count: number;
  holderIds: string[];
}

export interface MatchSpecialState {
  emblems: SpecialEquipmentEntry[];
  artifacts: SpecialEquipmentEntry[];
  openingEncounterId: string | null;
  openingNote: string;
}

export const MAX_SPECIAL_ITEM_COUNT = 9;

export const emptyMatchSpecialState: MatchSpecialState = Object.freeze({
  emblems: [],
  artifacts: [],
  openingEncounterId: null,
  openingNote: '',
});

export function createEmptyMatchSpecialState(): MatchSpecialState {
  return {
    emblems: [],
    artifacts: [],
    openingEncounterId: null,
    openingNote: '',
  };
}

export function isEmblemCatalogItem(item: Pick<CatalogItemEntry, 'id' | 'name'>): boolean {
  return item.id.includes('Emblem') || item.name.includes('徽章');
}

export function isArtifactCatalogItem(item: Pick<CatalogItemEntry, 'id' | 'name'>): boolean {
  return item.id.includes('Artifact');
}

export function getCatalogEmblems(catalog?: S19DataBundle['catalog'] | null): CatalogItemEntry[] {
  const items = catalog?.items ?? [];
  return items
    .filter((item) => isEmblemCatalogItem(item))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
}

export function getCatalogArtifacts(catalog?: S19DataBundle['catalog'] | null): CatalogItemEntry[] {
  const items = catalog?.items ?? [];
  return items
    .filter((item) => isArtifactCatalogItem(item))
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
}

export function getCatalogEncounters(catalog?: S19DataBundle['catalog'] | null): EncounterEntry[] {
  return (catalog?.encounters ?? []).slice();
}

export function classifySpecialItem(
  itemId: string,
  catalog?: S19DataBundle['catalog'] | null,
): SpecialEquipmentCategory | null {
  if (!itemId) return null;
  const catalogItem = catalog?.items?.find((item) => item.id === itemId);
  if (catalogItem) {
    if (isEmblemCatalogItem(catalogItem)) return 'emblem';
    if (isArtifactCatalogItem(catalogItem)) return 'artifact';
    return null;
  }
  if (itemId.includes('Emblem')) return 'emblem';
  if (itemId.includes('Artifact')) return 'artifact';
  return null;
}

function clampCount(count: number): number {
  if (!Number.isFinite(count)) return 0;
  return Math.max(0, Math.min(MAX_SPECIAL_ITEM_COUNT, Math.floor(count)));
}

function normalizeHolderIds(holderIds: readonly string[], count: number): string[] {
  return holderIds
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
    .slice(0, count);
}

function listKey(category: SpecialEquipmentCategory): 'emblems' | 'artifacts' {
  return category === 'emblem' ? 'emblems' : 'artifacts';
}

export function addOrUpdateSpecialItem(
  state: MatchSpecialState,
  category: SpecialEquipmentCategory,
  itemId: string,
  count?: number,
  holderIds?: readonly string[],
): MatchSpecialState {
  const normalizedId = itemId.trim();
  if (!normalizedId) return state;

  const key = listKey(category);
  const existing = state[key];
  const current = existing.find((entry) => entry.itemId === normalizedId);
  const nextCount = count === undefined ? clampCount((current?.count ?? 0) + 1) : clampCount(count);

  if (nextCount <= 0) {
    return removeSpecialItem(state, category, normalizedId);
  }

  const nextHolders = normalizeHolderIds(holderIds ?? current?.holderIds ?? [], nextCount);
  const updatedEntry: SpecialEquipmentEntry = {
    itemId: normalizedId,
    category,
    count: nextCount,
    holderIds: nextHolders,
  };

  const nextList = current
    ? existing.map((entry) => (entry.itemId === normalizedId ? updatedEntry : entry))
    : [...existing, updatedEntry];

  return {
    ...state,
    [key]: nextList,
  };
}

export function removeSpecialItem(
  state: MatchSpecialState,
  category: SpecialEquipmentCategory,
  itemId: string,
): MatchSpecialState {
  const key = listKey(category);
  const existing = state[key];
  if (!existing.some((entry) => entry.itemId === itemId)) return state;
  return {
    ...state,
    [key]: existing.filter((entry) => entry.itemId !== itemId),
  };
}

export function setSpecialItemHolder(
  state: MatchSpecialState,
  category: SpecialEquipmentCategory,
  itemId: string,
  holderId: string | null,
  slotIndex = 0,
): MatchSpecialState {
  const key = listKey(category);
  const existing = state[key];
  const current = existing.find((entry) => entry.itemId === itemId);
  if (!current) return state;

  const idx = Math.max(0, Math.min(current.count - 1, Math.floor(slotIndex)));
  const cleaned = holderId ? holderId.trim() : '';
  const slots = Array.from({ length: current.count }, (_, index) => current.holderIds[index] ?? '');
  slots[idx] = cleaned;
  const nextHolders = slots.filter((id) => id.length > 0).slice(0, current.count);

  return {
    ...state,
    [key]: existing.map((entry) =>
      entry.itemId === itemId ? { ...entry, holderIds: nextHolders } : entry,
    ),
  };
}

export function setOpeningEncounter(
  state: MatchSpecialState,
  encounterId: string | null,
): MatchSpecialState {
  const nextId = encounterId && encounterId.trim() ? encounterId.trim() : null;
  if (state.openingEncounterId === nextId) return state;
  return {
    ...state,
    openingEncounterId: nextId,
  };
}

export function setOpeningNote(state: MatchSpecialState, note: string): MatchSpecialState {
  const nextNote = note.slice(0, 120);
  if (state.openingNote === nextNote) return state;
  return {
    ...state,
    openingNote: nextNote,
  };
}

export function clearMatchSpecials(): MatchSpecialState {
  return createEmptyMatchSpecialState();
}

export function mergeDetectedSpecials(
  manualState: MatchSpecialState,
  detectedItems: ReadonlyArray<Pick<DetectedItemSlot, 'itemId'>> | null | undefined,
  catalog?: S19DataBundle['catalog'] | null,
): MatchSpecialState {
  if (!detectedItems?.length) return manualState;

  const detectedByCategory: Record<SpecialEquipmentCategory, Map<string, number>> = {
    emblem: new Map(),
    artifact: new Map(),
  };

  for (const item of detectedItems) {
    const category = classifySpecialItem(item.itemId, catalog);
    if (!category) continue;
    const map = detectedByCategory[category];
    map.set(item.itemId, clampCount((map.get(item.itemId) ?? 0) + 1));
  }

  if (detectedByCategory.emblem.size === 0 && detectedByCategory.artifact.size === 0) {
    return manualState;
  }

  const mergeCategory = (
    category: SpecialEquipmentCategory,
    manualEntries: readonly SpecialEquipmentEntry[],
  ): SpecialEquipmentEntry[] => {
    const detected = detectedByCategory[category];
    if (detected.size === 0) return manualEntries.slice();

    const merged: SpecialEquipmentEntry[] = [];
    const seen = new Set<string>();

    for (const entry of manualEntries) {
      seen.add(entry.itemId);
      const detectedCount = detected.get(entry.itemId) ?? 0;
      const count = Math.max(detectedCount, entry.count);
      merged.push({
        itemId: entry.itemId,
        category,
        count,
        holderIds: entry.holderIds.slice(0, count),
      });
    }

    for (const [itemId, detectedCount] of detected) {
      if (seen.has(itemId) || detectedCount <= 0) continue;
      merged.push({
        itemId,
        category,
        count: detectedCount,
        holderIds: [],
      });
    }

    return merged;
  };

  return {
    emblems: mergeCategory('emblem', manualState.emblems),
    artifacts: mergeCategory('artifact', manualState.artifacts),
    openingEncounterId: manualState.openingEncounterId,
    openingNote: manualState.openingNote,
  };
}

export function hasAnyMatchSpecials(state?: MatchSpecialState | null): boolean {
  if (!state) return false;
  return (
    state.emblems.length > 0
    || state.artifacts.length > 0
    || Boolean(state.openingEncounterId)
    || state.openingNote.trim().length > 0
  );
}

export function countMatchSpecials(state?: MatchSpecialState | null): {
  emblemCount: number;
  artifactCount: number;
  hasOpening: boolean;
  totalEntries: number;
} {
  if (!state) {
    return { emblemCount: 0, artifactCount: 0, hasOpening: false, totalEntries: 0 };
  }
  const emblemCount = state.emblems.reduce((sum, entry) => sum + entry.count, 0);
  const artifactCount = state.artifacts.reduce((sum, entry) => sum + entry.count, 0);
  const hasOpening = Boolean(state.openingEncounterId || state.openingNote.trim());
  return {
    emblemCount,
    artifactCount,
    hasOpening,
    totalEntries: emblemCount + artifactCount + (hasOpening ? 1 : 0),
  };
}

export function formatMatchSpecialsSummary(
  state: MatchSpecialState | null | undefined,
  catalog?: S19DataBundle['catalog'] | null,
): string | null {
  if (!state || !hasAnyMatchSpecials(state)) return null;

  const itemNames = new Map((catalog?.items ?? []).map((item) => [item.id, item.name]));
  const champNames = new Map((catalog?.champions ?? []).map((champ) => [champ.id, champ.name]));
  const encounterNames = new Map((catalog?.encounters ?? []).map((enc) => [enc.id, enc.name]));

  const formatEntry = (entry: SpecialEquipmentEntry) => {
    const name = itemNames.get(entry.itemId) ?? entry.itemId;
    const countLabel = entry.count > 1 ? `×${entry.count}` : '';
    const holders = entry.holderIds.map((id) => champNames.get(id) ?? id);
    const holderLabel = holders.length ? `（持有：${holders.join('、')}）` : '';
    return `${name}${countLabel}${holderLabel}`;
  };

  const parts: string[] = [];
  if (state.emblems.length) {
    parts.push(`徽章：${state.emblems.map(formatEntry).join('、')}`);
  }
  if (state.artifacts.length) {
    parts.push(`神器：${state.artifacts.map(formatEntry).join('、')}`);
  }
  if (state.openingEncounterId) {
    parts.push(`開局奇遇：${encounterNames.get(state.openingEncounterId) ?? state.openingEncounterId}`);
  }
  if (state.openingNote.trim()) {
    parts.push(`開局備註：${state.openingNote.trim()}`);
  }

  return parts.length ? parts.join('｜') : null;
}

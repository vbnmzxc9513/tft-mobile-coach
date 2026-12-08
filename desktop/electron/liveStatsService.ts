import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { withCompStrategy, type CompStrategy } from './compStrategy';
import { inferActivationProfile, withCompRuleText } from './ruleText';
import { getActiveDataPackStatus, loadS19Bundle, type DataPackManifest } from './s19Data';

export interface RankedMetrics {
  games: number;
  avgPlace: number;
  winRate: number;
  top4Rate: number;
  pickRate: number;
  tier: 'S' | 'A' | 'B' | 'C' | 'D';
}

export interface LiveChampionStat extends RankedMetrics {
  id: string;
  name: string;
  cost: number;
  unlockable: boolean;
  plannerCode?: string;
  role?: string;
  traits: string[];
  recommendItems: string[];
  imageUrl: string;
}

export interface LiveItemStat extends RankedMetrics {
  id: string;
  name: string;
  desc: string;
  imageUrl: string;
}

export interface LiveTraitStat extends RankedMetrics {
  id: string;
  traitId: string;
  name: string;
  tierLevel: number;
}

export interface LiveAugmentStat {
  id: string;
  name: string;
  desc: string;
  rarity: number;
  rarityLabel: string;
  isRound21: boolean;
  imageUrl: string;
  editorialTier: string | null;
}

export interface CompBuildUnit {
  championId: string;
  championName: string;
  cost: number;
  roleLabel: string;
  itemIds: string[];
  items: string[];
  avgPlace: number;
}

export interface CompSupportUnit {
  championId: string;
  name: string;
  cost: number;
  unlockable: boolean;
}

export interface CompHowToPlay {
  early: string;
  spike: string;
  late: string;
  missed: string;
}

export interface LiveCompStat extends RankedMetrics {
  id: string;
  name: string;
  levelling: string;
  teamCode: string;
  activationLevel: number;
  maxViableLevel: number;
  activationLabel: string;
  activationStage: string;
  howToPlay: CompHowToPlay;
  keyComponents: string[];
  units: string[];
  unitNames: string[];
  builds: CompBuildUnit[];
  supportUnits: CompSupportUnit[];
  strategy?: CompStrategy;
}

export interface LiveStatsBundle {
  set: number;
  patch: string;
  updatedAt: string;
  totalBoardsAnalyzed: number;
  sources: {
    rankedStats: string;
    zhTwMetadata: string;
    teamPlannerCodes?: string;
    augmentStatsNote: string;
  };
  teamPlannerCodes?: Record<string, string>;
  champions: Record<string, LiveChampionStat>;
  items: Record<string, LiveItemStat>;
  traits: Record<string, LiveTraitStat>;
  augments: Record<string, LiveAugmentStat>;
  liveComps: LiveCompStat[];
}

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) TFT-S19-Overlay/1.0',
  Accept: 'application/json',
};

let cachedStats: { manifest: DataPackManifest; bundle: LiveStatsBundle } | null = null;

function getCachePath(set: number): string {
  return path.join(app.getPath('userData'), `tft-set${set}-live-stats-cache-v3.json`);
}

export function clearLiveStatsCache(): void {
  cachedStats = null;
}

function cleanHtml(text: string): string {
  if (!text) return '';
  return text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function computePlaceMetrics(places: number[], totalBoards: number): Omit<RankedMetrics, 'tier'> {
  const counts = places.slice(0, 8);
  const games = counts.reduce((acc, v) => acc + v, 0);
  if (games <= 0) {
    return { games: 0, avgPlace: 4.5, winRate: 0, top4Rate: 0, pickRate: 0 };
  }
  const avgPlace = counts.reduce((acc, c, idx) => acc + (idx + 1) * c, 0) / games;
  const winRate = (counts[0] / games) * 100;
  const top4Rate = ((counts[0] + counts[1] + counts[2] + counts[3]) / games) * 100;
  const pickRate = totalBoards > 0 ? (games / totalBoards) * 100 : 0;
  return {
    games,
    avgPlace: Math.round(avgPlace * 100) / 100,
    winRate: Math.round(winRate * 10) / 10,
    top4Rate: Math.round(top4Rate * 10) / 10,
    pickRate: Math.round(pickRate * 100) / 100,
  };
}

function assignTiers<T extends RankedMetrics>(records: Record<string, T>, minGames = 1000): void {
  const eligible = Object.entries(records)
    .filter(([, v]) => v.games >= minGames)
    .sort((a, b) => a[1].avgPlace - b[1].avgPlace);
  const assignedKeys = new Set<string>();
  const n = eligible.length;
  eligible.forEach(([key], idx) => {
    assignedKeys.add(key);
    const pct = n > 1 ? idx / (n - 1) : 0;
    records[key].tier = pct <= 0.16 ? 'S' : pct <= 0.42 ? 'A' : pct <= 0.72 ? 'B' : pct <= 0.9 ? 'C' : 'D';
  });
  for (const [key, rec] of Object.entries(records)) {
    if (!assignedKeys.has(key)) {
      rec.tier =
        rec.avgPlace <= 4.15 ? 'S' : rec.avgPlace <= 4.38 ? 'A' : rec.avgPlace <= 4.62 ? 'B' : rec.avgPlace <= 4.85 ? 'C' : 'D';
    }
  }
}

function generateTeamCode(unitIds: string[], codeMap: Record<string, string>, setCode: string): string {
  const codes = unitIds.map((u) => codeMap[u]).filter(Boolean).slice(0, 10);
  while (codes.length < 10) codes.push('000');
  return `02${codes.join('')}${setCode}`;
}

export function loadLiveStats(): LiveStatsBundle {
  const { current, rules } = loadS19Bundle();
  const { activeDir, set, patch, livePatch } = getActiveDataPackStatus();
  if (cachedStats?.manifest === current && cachedStats.bundle.set === set) return cachedStats.bundle;
  const liveFile = current.live_stats || `${patch}-live-stats.json`;
  const activeStatsPath = path.join(activeDir, liveFile);
  const activePackStats = JSON.parse(fs.readFileSync(activeStatsPath, 'utf-8')) as LiveStatsBundle;
  if (typeof activePackStats.set === 'number' && Number.isFinite(set) && activePackStats.set !== set) {
    throw new Error(`即時資料棋組不一致（live_stats 為 Set ${activePackStats.set}，預期 Set ${set}）`);
  }

  let stats = activePackStats;
  const cachePath = getCachePath(set);
  if (fs.existsSync(cachePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as LiveStatsBundle;
      const cacheTime = Date.parse(parsed.updatedAt || '');
      const packTime = Date.parse(activePackStats.updatedAt || '');
      // Keep a fresh cache only when it matches the active data pack's ranked patch.
      if (
        parsed.set === set &&
        parsed.patch === livePatch &&
        parsed.liveComps?.[0]?.teamCode &&
        parsed.liveComps?.[0]?.activationLevel &&
        (!Number.isFinite(packTime) || (Number.isFinite(cacheTime) && cacheTime >= packTime))
      ) {
        stats = parsed;
      }
    } catch {
      // Fall through to active data pack snapshot
    }
  }
  const activeRules = { ...rules, patch: rules.patch || patch };
  const normalizedAugments = Object.fromEntries(
    Object.entries(stats.augments || {}).map(([id, aug]) => [id, { ...aug, editorialTier: null }])
  );
  const bundle = {
    ...stats,
    augments: normalizedAugments,
    liveComps: stats.liveComps.map((comp) => withCompRuleText(comp, activeRules)),
  };
  cachedStats = { manifest: current, bundle };
  return bundle;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

export async function refreshLiveStats(): Promise<LiveStatsBundle> {
  const s19 = loadS19Bundle();
  const base = loadLiveStats();
  const { set: setNum, setCode, patch, livePatch } = getActiveDataPackStatus();
  const rules = { ...s19.rules, patch: s19.rules.patch || patch };
  const lolchessSeason = s19.current.lolchess_season || `set${setNum}`;
  const metatftLookup = s19.current.metatft_lookup || `${setCode}_latest_zh_tw.json`;

  const champById = new Map(s19.catalog.champions.map((c) => [c.id, c]));
  const itemById = new Map(s19.catalog.items.map((i) => [i.id, i]));
  const traitById = new Map(s19.catalog.traits.map((t) => [t.id, t]));
  const craftableComponentsByItem = new Map(
    s19.catalog.craftable_items.map((i) => [i.id, i.components])
  );

  // Core MetaTFT ranked stats (required)
  const [mtUnitsRes, mtItemsRes, mtTraitsRes, mtCompsDataRes, mtCompsStatsRes] = await Promise.all([
    fetchJson<{ results: Array<{ unit: string; places: number[] }> }>(
      'https://api-hc.metatft.com/tft-stat-api/units?queue=1100&patch=current'
    ),
    fetchJson<{ results: Array<{ itemName: string; places: number[] }> }>(
      'https://api-hc.metatft.com/tft-stat-api/items?queue=1100&patch=current'
    ),
    fetchJson<{ results: Array<{ trait: string; places: number[] }> }>(
      'https://api-hc.metatft.com/tft-stat-api/traits?queue=1100&patch=current'
    ),
    fetchJson<{ results: { data: { cluster_details: Record<string, Record<string, unknown>> } } }>(
      'https://api-hc.metatft.com/tft-comps-api/comps_data'
    ),
    fetchJson<{ results: Array<{ cluster: string; places: number[] }> }>(
      'https://api-hc.metatft.com/tft-comps-api/comps_stats'
    ),
  ]);

  // Supplementary live metadata (MetaTFT Team Planner hex codes + LoLCHESS zh-TW augments; graceful fallback)
  const [lookupResult, lcAugsResult] = await Promise.allSettled([
    fetchJson<{ units?: Array<{ apiName?: string; code?: string; role?: string }> }>(
      `https://data.metatft.com/lookups/${metatftLookup}`
    ),
    fetchJson<{
      augments?: Array<{
        ingameKey?: string;
        name?: string;
        desc?: string;
        tier?: number;
        isRound21?: boolean;
        imageUrl?: string;
      }>;
    }>(`https://tft.dakgg.io/api/v1/data/augments?hl=zh_TW&season=${lolchessSeason}`),
  ]);

  const sameSetBase = base.set === setNum ? base : null;
  const codeMap: Record<string, string> = { ...(sameSetBase?.teamPlannerCodes || {}) };
  const roleMap: Record<string, string> = {};
  if (lookupResult.status === 'fulfilled' && Array.isArray(lookupResult.value.units)) {
    for (const u of lookupResult.value.units) {
      if (u.apiName && u.code) codeMap[u.apiName] = u.code;
      if (u.apiName && u.role) roleMap[u.apiName] = u.role;
    }
  }

  const augments: Record<string, LiveAugmentStat> = Object.fromEntries(
    Object.entries(sameSetBase?.augments || {}).map(([id, aug]) => [id, { ...aug, editorialTier: null }])
  );
  if (lcAugsResult.status === 'fulfilled' && Array.isArray(lcAugsResult.value.augments)) {
    const rarityLabelMap: Record<number, string> = { 1: '銀色', 2: '金色', 3: '稜鏡' };
    for (const aug of lcAugsResult.value.augments) {
      if (!aug.ingameKey) continue;
      const prev = augments[aug.ingameKey];
      const rarity = Number(aug.tier || prev?.rarity || 1);
      augments[aug.ingameKey] = {
        id: aug.ingameKey,
        name: aug.name || prev?.name || aug.ingameKey,
        desc: cleanHtml(aug.desc || '') || prev?.desc || '',
        rarity,
        rarityLabel: rarityLabelMap[rarity] || prev?.rarityLabel || '增幅',
        isRound21: typeof aug.isRound21 === 'boolean' ? aug.isRound21 : Boolean(prev?.isRound21),
        imageUrl: aug.imageUrl || prev?.imageUrl || '',
        editorialTier: null,
      };
    }
  }

  const totalRow = mtCompsStatsRes.results.find((r) => r.cluster === '');
  const totalBoards = totalRow?.places?.[0] || 1;

  const champions: Record<string, LiveChampionStat> = {};
  for (const row of mtUnitsRes.results) {
    const meta = champById.get(row.unit);
    if (!meta) continue;
    const prev = sameSetBase?.champions[row.unit];
    const metrics = computePlaceMetrics(row.places, totalBoards);
    champions[row.unit] = {
      id: row.unit,
      name: meta.name,
      cost: meta.cost,
      unlockable: meta.unlockable,
      plannerCode: codeMap[row.unit] || prev?.plannerCode || '',
      role: roleMap[row.unit] || prev?.role || '',
      traits: prev?.traits || [],
      recommendItems: prev?.recommendItems || [],
      imageUrl: prev?.imageUrl || '',
      ...metrics,
      tier: 'B',
    };
  }
  assignTiers(champions, 1000);

  const items: Record<string, LiveItemStat> = {};
  for (const row of mtItemsRes.results) {
    const meta = itemById.get(row.itemName);
    if (!meta) continue;
    const prev = sameSetBase?.items[row.itemName];
    const metrics = computePlaceMetrics(row.places, totalBoards);
    items[row.itemName] = {
      id: row.itemName,
      name: meta.name,
      desc: prev?.desc || '',
      imageUrl: prev?.imageUrl || '',
      ...metrics,
      tier: 'B',
    };
  }
  assignTiers(items, 1000);

  const traits: Record<string, LiveTraitStat> = {};
  for (const row of mtTraitsRes.results) {
    const lastUnderscore = row.trait.lastIndexOf('_');
    const suffix = lastUnderscore > 0 ? row.trait.slice(lastUnderscore + 1) : '';
    const isNumeric = /^\d+$/.test(suffix);
    const baseId = isNumeric ? row.trait.slice(0, lastUnderscore) : row.trait;
    const metrics = computePlaceMetrics(row.places, totalBoards);
    traits[row.trait] = {
      id: row.trait,
      traitId: baseId,
      name: traitById.get(baseId)?.name || baseId,
      tierLevel: isNumeric ? Number(suffix) : 1,
      ...metrics,
      tier: 'B',
    };
  }
  assignTiers(traits, 1000);

  const statsByCluster = new Map(
    mtCompsStatsRes.results.filter((r) => r.cluster).map((r) => [String(r.cluster), r])
  );
  const liveComps: LiveCompStat[] = [];
  const detailsMap = mtCompsDataRes.results.data.cluster_details || {};
  for (const [cid, details] of Object.entries(detailsMap)) {
    const stat = statsByCluster.get(cid);
    if (!stat?.places?.length) continue;
    const metrics = computePlaceMetrics(stat.places, totalBoards);
    if (metrics.games < 3000) continue;

    const unitIds = String(details.units_string || '')
      .split(',')
      .map((x) => x.trim())
      .filter((u) => champById.has(u));
    const unitNames = unitIds.map((u) => champById.get(u)!.name);

    const nameTokens = Array.isArray(details.name)
      ? (details.name as Array<{ name: string; type: string }>)
      : [];
    const nameParts = nameTokens.slice(0, 2).map((tk) => {
      if (tk.type === 'trait') return traitById.get(tk.name)?.name || tk.name;
      if (tk.type === 'unit') return champById.get(tk.name)?.name || tk.name;
      return tk.name;
    });

    const rawBuilds = Array.isArray(details.builds)
      ? (details.builds as Array<{ unit?: string; buildName?: string[]; avg?: number }>)
      : [];
    const builds: CompBuildUnit[] = [];
    const compCounts = new Map<string, number>();
    const seenUnits = new Set<string>();
    for (const b of rawBuilds.slice(0, 5)) {
      if (!b.unit || !champById.has(b.unit) || seenUnits.has(b.unit) || !Array.isArray(b.buildName)) continue;
      const itemIds = b.buildName.filter((iid) => itemById.has(iid));
      if (itemIds.length === 0) continue;
      seenUnits.add(b.unit);
      for (const iid of itemIds) {
        for (const compId of craftableComponentsByItem.get(iid) || []) {
          compCounts.set(compId, (compCounts.get(compId) || 0) + 1);
        }
      }
      const role = (champions[b.unit]?.role || '').toLowerCase();
      const isTank = role.includes('tank');
      builds.push({
        championId: b.unit,
        championName: champById.get(b.unit)!.name,
        cost: champById.get(b.unit)!.cost,
        roleLabel: isTank ? '核心主坦' : builds.length === 0 ? '核心主C' : '副C／核心',
        itemIds,
        items: itemIds.map((iid) => itemById.get(iid)!.name),
        avgPlace: Math.round(Number(b.avg || 4.5) * 100) / 100,
      });
    }
    if (builds.length > 0 && builds[0].roleLabel === '核心主坦') {
      const firstCarry = builds.slice(1).find((b) => b.roleLabel !== '核心主坦');
      if (firstCarry) firstCarry.roleLabel = '核心主C';
    }

    const coreIds = new Set(builds.slice(0, 3).map((b) => b.championId));
    const supportUnits: CompSupportUnit[] = unitIds
      .filter((u) => !coreIds.has(u))
      .map((u) => {
        const meta = champById.get(u)!;
        return { championId: u, name: meta.name, cost: meta.cost, unlockable: meta.unlockable };
      });
    const keyComponents = [...compCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k]) => k);

    const levelling = String(details.levelling || 'Standard');
    const activation = inferActivationProfile(levelling, rules);

    liveComps.push(withCompStrategy({
      id: `cluster_${cid}`,
      name: nameParts.join(' ') || unitNames.slice(0, 2).join(' / '),
      levelling,
      teamCode: generateTeamCode(unitIds, codeMap, setCode),
      keyComponents,
      units: unitIds,
      unitNames,
      builds: builds.slice(0, 3),
      supportUnits,
      ...activation,
      ...metrics,
      tier: 'B',
    }, champById, setNum, rules));
  }

  liveComps.sort((a, b) => a.avgPlace - b.avgPlace);
  const topComps = liveComps.slice(0, 25);
  topComps.forEach((comp, idx) => {
    const pct = topComps.length > 1 ? idx / (topComps.length - 1) : 0;
    comp.tier = pct <= 0.2 ? 'S' : pct <= 0.55 ? 'A' : pct <= 0.85 ? 'B' : 'C';
  });

  const nextBundle: LiveStatsBundle = {
    ...base,
    set: setNum,
    patch: livePatch,
    updatedAt: new Date().toISOString(),
    totalBoardsAnalyzed: totalBoards,
    teamPlannerCodes: codeMap,
    champions,
    items,
    traits,
    augments,
    liveComps: topComps,
  };

  // A hot update may replace the pack while the network requests are in progress.
  if (loadS19Bundle() !== s19) return loadLiveStats();
  cachedStats = { manifest: s19.current, bundle: nextBundle };
  try {
    const cachePath = getCachePath(setNum);
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(nextBundle), 'utf-8');
  } catch {
    // Non-fatal
  }
  return nextBundle;
}

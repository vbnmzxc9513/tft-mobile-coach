import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { loadS19Bundle, resolveS19Dir } from './s19Data';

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

export interface LiveCompStat extends RankedMetrics {
  id: string;
  name: string;
  levelling: string;
  units: string[];
  unitNames: string[];
  builds: Array<{
    championId: string;
    championName: string;
    items: string[];
    avgPlace: number;
  }>;
}

export interface LiveStatsBundle {
  set: number;
  patch: string;
  updatedAt: string;
  totalBoardsAnalyzed: number;
  sources: {
    rankedStats: string;
    zhTwMetadata: string;
    augmentStatsNote: string;
  };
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

let cachedStats: LiveStatsBundle | null = null;

function getCachePath(): string {
  return path.join(app.getPath('userData'), 's19-live-stats-cache.json');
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
  const n = eligible.length;
  eligible.forEach(([key], idx) => {
    const pct = n > 1 ? idx / (n - 1) : 0;
    records[key].tier = pct <= 0.16 ? 'S' : pct <= 0.42 ? 'A' : pct <= 0.72 ? 'B' : pct <= 0.9 ? 'C' : 'D';
  });
  for (const rec of Object.values(records)) {
    if (!rec.tier) {
      rec.tier =
        rec.avgPlace <= 4.15 ? 'S' : rec.avgPlace <= 4.38 ? 'A' : rec.avgPlace <= 4.62 ? 'B' : rec.avgPlace <= 4.85 ? 'C' : 'D';
    }
  }
}

export function loadLiveStats(): LiveStatsBundle {
  if (cachedStats) return cachedStats;
  const cachePath = getCachePath();
  if (fs.existsSync(cachePath)) {
    try {
      cachedStats = JSON.parse(fs.readFileSync(cachePath, 'utf-8')) as LiveStatsBundle;
      return cachedStats;
    } catch {
      // Fall through to bundled snapshot
    }
  }
  const bundledPath = path.join(resolveS19Dir(), '19.1-live-stats.json');
  cachedStats = JSON.parse(fs.readFileSync(bundledPath, 'utf-8')) as LiveStatsBundle;
  return cachedStats;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

export async function refreshLiveStats(): Promise<LiveStatsBundle> {
  const s19 = loadS19Bundle();
  const base = loadLiveStats();
  const champById = new Map(s19.catalog.champions.map((c) => [c.id, c]));
  const itemById = new Map(s19.catalog.items.map((i) => [i.id, i]));
  const traitById = new Map(s19.catalog.traits.map((t) => [t.id, t]));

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

  const totalRow = mtCompsStatsRes.results.find((r) => r.cluster === '');
  const totalBoards = totalRow?.places?.[0] || 1;

  const champions: Record<string, LiveChampionStat> = {};
  for (const row of mtUnitsRes.results) {
    const meta = champById.get(row.unit);
    if (!meta) continue;
    const prev = base.champions[row.unit];
    const metrics = computePlaceMetrics(row.places, totalBoards);
    champions[row.unit] = {
      id: row.unit,
      name: meta.name,
      cost: meta.cost,
      unlockable: meta.unlockable,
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
    const prev = base.items[row.itemName];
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
      .filter(Boolean);
    const unitNames = unitIds.map((u) => champById.get(u)?.name).filter(Boolean) as string[];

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
    const builds = rawBuilds
      .slice(0, 3)
      .filter((b) => b.unit && champById.has(b.unit) && Array.isArray(b.buildName) && b.buildName.length > 0)
      .map((b) => ({
        championId: b.unit!,
        championName: champById.get(b.unit!)!.name,
        items: b.buildName!.map((iid) => itemById.get(iid)?.name || iid),
        avgPlace: Math.round(Number(b.avg || 4.5) * 100) / 100,
      }));

    liveComps.push({
      id: `cluster_${cid}`,
      name: nameParts.join(' ') || unitNames.slice(0, 2).join(' / '),
      levelling: String(details.levelling || 'Standard'),
      units: unitIds,
      unitNames,
      builds,
      ...metrics,
      tier: 'B',
    });
  }

  liveComps.sort((a, b) => a.avgPlace - b.avgPlace);
  const topComps = liveComps.slice(0, 25);
  topComps.forEach((comp, idx) => {
    const pct = topComps.length > 1 ? idx / (topComps.length - 1) : 0;
    comp.tier = pct <= 0.2 ? 'S' : pct <= 0.55 ? 'A' : pct <= 0.85 ? 'B' : 'C';
  });

  const nextBundle: LiveStatsBundle = {
    ...base,
    updatedAt: new Date().toISOString(),
    totalBoardsAnalyzed: totalBoards,
    champions,
    items,
    traits,
    liveComps: topComps,
  };

  cachedStats = nextBundle;
  try {
    const cachePath = getCachePath();
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(nextBundle), 'utf-8');
  } catch {
    // Non-fatal if cache write fails
  }
  return nextBundle;
}

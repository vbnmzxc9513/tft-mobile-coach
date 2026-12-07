#!/usr/bin/env node
/**
 * Cross-season TFT data pack migration diff & stale strategy audit CLI.
 *
 * Compares two data packs (e.g. S18/current.json -> S19/current.json or S19 -> S20)
 * or audits a single target pack, reporting:
 *   1. Set/patch metadata diff and catalog additions/removals (champions, traits, items, augments)
 *   2. Rules diffs (XP table, shop slot odds, pool copies, activation profiles, economy benchmarks, item reworks)
 *   3. Stale strategies & broken cross-set references across hero_carry_strategies, unlock_rules,
 *      manual comp guides, variant strategies, live_stats, and visual fingerprints
 *
 * Exits non-zero when any cross-set mismatch, silent old-set carry-over, or broken ID reference is found.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROUND_RE = /^\d+-\d+$/;
const TEAM_CODE_SET_RE = /TFTSet(\d+)$/;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function resolveManifestPath(inputPath) {
  const abs = path.resolve(inputPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Data pack path not found: ${inputPath}`);
  }
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) {
    const manifestPath = path.join(abs, 'current.json');
    if (!fs.existsSync(manifestPath)) {
      throw new Error(`Missing current.json in directory: ${inputPath}`);
    }
    return manifestPath;
  }
  return abs;
}

function tryReadOptionalJson(dir, filename) {
  if (!filename || typeof filename !== 'string') return null;
  const full = path.join(dir, filename);
  if (!fs.existsSync(full)) return null;
  return { filename, path: full, data: readJsonFile(full) };
}

export function loadDataPack(inputPath) {
  const manifestPath = resolveManifestPath(inputPath);
  const dir = path.dirname(manifestPath);
  const current = readJsonFile(manifestPath);
  if (!isPlainObject(current)) {
    throw new Error(`Invalid current.json (must be an object): ${manifestPath}`);
  }

  const catalogFile = typeof current.catalog === 'string' ? current.catalog : null;
  const rulesFile = typeof current.rules === 'string' ? current.rules : null;
  const compsFile = typeof current.comps === 'string' ? current.comps : null;
  const liveStatsFile = typeof current.live_stats === 'string' ? current.live_stats : null;
  const fingerprintsFile = typeof current.fingerprints === 'string' ? current.fingerprints : null;

  const catalogDoc = tryReadOptionalJson(dir, catalogFile);
  const rulesDoc = tryReadOptionalJson(dir, rulesFile);
  const compsDoc = tryReadOptionalJson(dir, compsFile);
  const liveStatsDoc = tryReadOptionalJson(dir, liveStatsFile);
  const fingerprintsDoc = tryReadOptionalJson(dir, fingerprintsFile);

  if (!catalogDoc) {
    throw new Error(`Missing required catalog file (${catalogFile ?? 'unspecified'}) in ${dir}`);
  }
  if (!rulesDoc) {
    throw new Error(`Missing required rules file (${rulesFile ?? 'unspecified'}) in ${dir}`);
  }

  return {
    dir,
    manifestPath,
    current,
    files: {
      catalog: catalogFile,
      rules: rulesFile,
      comps: compsFile,
      live_stats: liveStatsFile,
      fingerprints: fingerprintsFile,
    },
    catalog: catalogDoc.data,
    rules: rulesDoc.data,
    comps: compsDoc?.data ?? null,
    liveStats: liveStatsDoc?.data ?? null,
    fingerprints: fingerprintsDoc?.data ?? null,
  };
}

function getCatalogAugments(catalog) {
  if (Array.isArray(catalog?.augments)) return catalog.augments;
  if (Array.isArray(catalog?.augment_candidates)) return catalog.augment_candidates;
  return [];
}

function getCatalogIndex(catalog) {
  const champions = Array.isArray(catalog?.champions) ? catalog.champions : [];
  const traits = Array.isArray(catalog?.traits) ? catalog.traits : [];
  const items = Array.isArray(catalog?.items) ? catalog.items : [];
  const components = Array.isArray(catalog?.components) ? catalog.components : [];
  const craftableItems = Array.isArray(catalog?.craftable_items) ? catalog.craftable_items : [];
  const augments = getCatalogAugments(catalog);

  const champById = new Map(champions.filter((c) => c?.id).map((c) => [c.id, c]));
  const unlockableIds = new Set(champions.filter((c) => c?.id && c.unlockable).map((c) => c.id));
  const traitById = new Map(traits.filter((t) => t?.id).map((t) => [t.id, t]));
  const itemById = new Map(items.filter((i) => i?.id).map((i) => [i.id, i]));
  const componentById = new Map(components.filter((c) => c?.id).map((c) => [c.id, c]));
  const craftableById = new Map(craftableItems.filter((i) => i?.id).map((i) => [i.id, i]));
  const augmentById = new Map(augments.filter((a) => a?.id).map((a) => [a.id, a]));
  const augmentNames = new Set(augments.filter((a) => typeof a?.name === 'string').map((a) => a.name.trim()));
  const itemNames = new Set([
    ...items.filter((i) => typeof i?.name === 'string').map((i) => i.name.trim()),
    ...craftableItems.filter((i) => typeof i?.name === 'string').map((i) => i.name.trim()),
  ]);

  return {
    champions,
    traits,
    items,
    components,
    craftableItems,
    augments,
    champById,
    unlockableIds,
    traitById,
    itemById,
    componentById,
    craftableById,
    augmentById,
    augmentNames,
    itemNames,
  };
}

function diffEntityList(fromList, toList, mapSummary) {
  const fromMap = new Map(fromList.filter((e) => e?.id).map((e) => [e.id, e]));
  const toMap = new Map(toList.filter((e) => e?.id).map((e) => [e.id, e]));
  const added = [];
  const removed = [];
  let unchangedCount = 0;

  for (const [id, entry] of toMap) {
    if (!fromMap.has(id)) {
      added.push(mapSummary(entry));
    } else {
      unchangedCount += 1;
    }
  }
  for (const [id, entry] of fromMap) {
    if (!toMap.has(id)) {
      removed.push(mapSummary(entry));
    }
  }

  added.sort((a, b) => a.id.localeCompare(b.id));
  removed.sort((a, b) => a.id.localeCompare(b.id));

  return {
    fromCount: fromMap.size,
    toCount: toMap.size,
    addedCount: added.length,
    removedCount: removed.length,
    unchangedCount,
    added,
    removed,
  };
}

function diffNumericMap(fromObj, toObj, keyLabel) {
  const fromRec = isPlainObject(fromObj) ? fromObj : {};
  const toRec = isPlainObject(toObj) ? toObj : {};
  const keys = [...new Set([...Object.keys(fromRec), ...Object.keys(toRec)])]
    .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  const changes = [];
  for (const key of keys) {
    const fromVal = fromRec[key] ?? null;
    const toVal = toRec[key] ?? null;
    if (fromVal !== toVal) {
      const delta =
        typeof fromVal === 'number' && typeof toVal === 'number'
          ? toVal - fromVal
          : null;
      changes.push({ [keyLabel]: key, from: fromVal, to: toVal, delta });
    }
  }
  return changes;
}

function diffArrayMap(fromObj, toObj, keyLabel) {
  const fromRec = isPlainObject(fromObj) ? fromObj : {};
  const toRec = isPlainObject(toObj) ? toObj : {};
  const keys = [...new Set([...Object.keys(fromRec), ...Object.keys(toRec)])]
    .sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
  const changes = [];
  for (const key of keys) {
    const fromVal = Array.isArray(fromRec[key]) ? fromRec[key] : null;
    const toVal = Array.isArray(toRec[key]) ? toRec[key] : null;
    if (JSON.stringify(fromVal) !== JSON.stringify(toVal)) {
      changes.push({ [keyLabel]: key, from: fromVal, to: toVal });
    }
  }
  return changes;
}

function extractItemReworks(rules) {
  if (!isPlainObject(rules)) return { key: null, map: {} };
  if (isPlainObject(rules.item_reworks)) {
    return { key: 'item_reworks', map: rules.item_reworks };
  }
  const versionedKey = Object.keys(rules).find(
    (k) => k.startsWith('item_reworks_') && isPlainObject(rules[k]),
  );
  if (versionedKey) {
    return { key: versionedKey, map: rules[versionedKey] };
  }
  return { key: null, map: {} };
}

function diffRecordKeys(fromObj, toObj) {
  const fromRec = isPlainObject(fromObj) ? fromObj : {};
  const toRec = isPlainObject(toObj) ? toObj : {};
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of Object.keys(toRec)) {
    if (!Object.prototype.hasOwnProperty.call(fromRec, key)) {
      added.push(key);
    } else if (JSON.stringify(fromRec[key]) !== JSON.stringify(toRec[key])) {
      changed.push(key);
    }
  }
  for (const key of Object.keys(fromRec)) {
    if (!Object.prototype.hasOwnProperty.call(toRec, key)) {
      removed.push(key);
    }
  }
  added.sort();
  removed.sort();
  changed.sort();
  return { added, removed, changed };
}

function extractPackMeta(pack) {
  const c = pack.current || {};
  const setNum = Number(c.set ?? pack.catalog?.set);
  return {
    set: Number.isFinite(setNum) ? setNum : null,
    setCode: c.set_code || (Number.isFinite(setNum) ? `TFTSet${setNum}` : null),
    patch: c.patch || pack.catalog?.patch || null,
    livePatch: c.live_patch || c.patch || pack.catalog?.patch || null,
    dataDragonBuild: c.data_dragon_build || pack.catalog?.data_dragon_build || null,
    packVersion: c.pack_version || (c.patch && c.checked_on ? `${c.patch}-${c.checked_on}` : null),
    titleZhTw: c.title_zh_tw || pack.catalog?.title_zh_tw || null,
    checkedOn: c.checked_on || null,
    updatedAt: c.updated_at || c.checked_on || null,
  };
}

function normalizePoolCopies(shop) {
  const raw = shop?.pool_copies_per_champion ?? shop?.base_pool_copies_per_champion;
  if (isPlainObject(raw)) return raw;
  if (Array.isArray(raw)) {
    const costs = Array.isArray(shop?.cost_order) ? shop.cost_order : raw.map((_, idx) => idx + 1);
    const out = {};
    raw.forEach((count, idx) => {
      const cost = costs[idx] ?? idx + 1;
      out[String(cost)] = count;
    });
    return out;
  }
  return {};
}

export function diffDataPacks(fromPack, toPack) {
  const fromMeta = extractPackMeta(fromPack);
  const toMeta = extractPackMeta(toPack);
  const fromIdx = getCatalogIndex(fromPack.catalog);
  const toIdx = getCatalogIndex(toPack.catalog);

  const champSummary = (c) => ({
    id: c.id,
    name: c.name ?? c.id,
    cost: c.cost ?? null,
    unlockable: Boolean(c.unlockable),
  });
  const basicSummary = (e) => ({ id: e.id, name: e.name ?? e.id });

  const championsDiff = diffEntityList(fromIdx.champions, toIdx.champions, champSummary);
  const unlockableAdded = toIdx.champions
    .filter((c) => c.unlockable && !fromIdx.unlockableIds.has(c.id))
    .map(champSummary)
    .sort((a, b) => a.id.localeCompare(b.id));
  const unlockableRemoved = fromIdx.champions
    .filter((c) => c.unlockable && !toIdx.unlockableIds.has(c.id))
    .map(champSummary)
    .sort((a, b) => a.id.localeCompare(b.id));

  const fromPool = normalizePoolCopies(fromPack.rules?.shop);
  const toPool = normalizePoolCopies(toPack.rules?.shop);

  const fromEconRounds = new Map(
    (fromPack.rules?.economy_benchmarks?.rounds || []).map((r) => [r.round, r]),
  );
  const toEconRounds = new Map(
    (toPack.rules?.economy_benchmarks?.rounds || []).map((r) => [r.round, r]),
  );
  const econChangedRounds = [
    ...new Set([...fromEconRounds.keys(), ...toEconRounds.keys()]),
  ]
    .filter((round) => JSON.stringify(fromEconRounds.get(round)) !== JSON.stringify(toEconRounds.get(round)))
    .sort();

  const fromReworks = extractItemReworks(fromPack.rules);
  const toReworks = extractItemReworks(toPack.rules);
  const reworksDiff = diffRecordKeys(fromReworks.map, toReworks.map);

  const activationDiff = diffRecordKeys(
    fromPack.rules?.activation_profiles,
    toPack.rules?.activation_profiles,
  );

  return {
    summary: {
      from: fromMeta,
      to: toMeta,
      isCrossSet: fromMeta.set !== null && toMeta.set !== null && fromMeta.set !== toMeta.set,
      isSetDowngrade: fromMeta.set !== null && toMeta.set !== null && toMeta.set < fromMeta.set,
      isSamePatch: fromMeta.set === toMeta.set && fromMeta.patch === toMeta.patch,
    },
    catalogDiff: {
      champions: {
        ...championsDiff,
        fromUnlockableCount: fromIdx.unlockableIds.size,
        toUnlockableCount: toIdx.unlockableIds.size,
        unlockableAddedCount: unlockableAdded.length,
        unlockableRemovedCount: unlockableRemoved.length,
        unlockableAdded,
        unlockableRemoved,
      },
      traits: diffEntityList(fromIdx.traits, toIdx.traits, basicSummary),
      items: diffEntityList(fromIdx.items, toIdx.items, basicSummary),
      components: diffEntityList(fromIdx.components, toIdx.components, basicSummary),
      craftableItems: diffEntityList(fromIdx.craftableItems, toIdx.craftableItems, basicSummary),
      augments: diffEntityList(fromIdx.augments, toIdx.augments, basicSummary),
    },
    rulesDiff: {
      xpToNextLevel: diffNumericMap(
        fromPack.rules?.experience?.xp_to_next_level,
        toPack.rules?.experience?.xp_to_next_level,
        'level',
      ),
      shopOddsByLevel: diffArrayMap(
        fromPack.rules?.shop?.slot_odds_percent_by_level,
        toPack.rules?.shop?.slot_odds_percent_by_level,
        'level',
      ),
      poolCopiesPerChampion: diffNumericMap(fromPool, toPool, 'cost'),
      activationProfiles: activationDiff,
      economyBenchmarks: {
        fromRoundCount: fromEconRounds.size,
        toRoundCount: toEconRounds.size,
        changedRounds: econChangedRounds,
      },
      itemReworks: {
        fromKey: fromReworks.key,
        toKey: toReworks.key,
        ...reworksDiff,
      },
    },
  };
}

function collectStringValues(obj, keys) {
  const out = [];
  for (const key of keys) {
    const val = obj?.[key];
    if (typeof val === 'string' && val.trim()) {
      out.push({ field: key, ids: [val.trim()] });
    } else if (Array.isArray(val)) {
      const ids = val
        .map((entry) => {
          if (typeof entry === 'string') return entry.trim();
          if (isPlainObject(entry)) {
            return String(entry.id ?? entry.champion_id ?? entry.item_id ?? entry.augment_id ?? '').trim();
          }
          return '';
        })
        .filter(Boolean);
      if (ids.length > 0) {
        out.push({ field: key, ids });
      }
    }
  }
  return out;
}

function looksLikeDataId(value) {
  return /^(?:DA_|TFT\d*_)[A-Za-z0-9_]+$/.test(value);
}

export function auditPackMigration(toPack, fromPack = null) {
  const findings = [];
  const toMeta = extractPackMeta(toPack);
  const fromMeta = fromPack ? extractPackMeta(fromPack) : null;
  const isCrossSet = Boolean(
    fromMeta && fromMeta.set !== null && toMeta.set !== null && fromMeta.set !== toMeta.set,
  );
  const toIdx = getCatalogIndex(toPack.catalog);
  const fromIdx = fromPack ? getCatalogIndex(fromPack.catalog) : null;

  const fromKnownIds = fromIdx
    ? {
        champion: new Set(fromIdx.champById.keys()),
        item: new Set([...fromIdx.itemById.keys(), ...fromIdx.componentById.keys()]),
        augment: new Set(fromIdx.augmentById.keys()),
      }
    : null;

  const addFinding = ({
    category,
    severity = 'error',
    sourceFile,
    entryId,
    field,
    missingIds = [],
    carriedOverFromSet = null,
    message,
  }) => {
    const finding = {
      category,
      severity,
      sourceFile,
      entryId,
      field,
      missingIds,
      message,
    };
    if (carriedOverFromSet !== null) {
      finding.carriedOverFromSet = carriedOverFromSet;
    }
    findings.push(finding);
  };

  const checkMissingIds = ({
    category,
    sourceFile,
    entryId,
    field,
    ids,
    allowedSet,
    kind,
    label,
  }) => {
    const uniqueMissing = [...new Set(ids.filter((id) => !allowedSet.has(id)))];
    if (uniqueMissing.length === 0) return;
    const carriedOver =
      isCrossSet && fromKnownIds && uniqueMissing.some((id) => fromKnownIds[kind]?.has(id))
        ? fromMeta.set
        : null;
    const suffix = carriedOver !== null ? ` (carried over from Set ${carriedOver})` : '';
    addFinding({
      category,
      severity: 'error',
      sourceFile,
      entryId,
      field,
      missingIds: uniqueMissing,
      carriedOverFromSet: carriedOver,
      message: `${label} references missing ${kind} ID(s) in Set ${toMeta.set ?? '?'}: ${uniqueMissing.join(', ')}${suffix}`,
    });
  };

  // 1. Pack metadata, set consistency & SHA-256 checks
  if (!Number.isInteger(toMeta.set) || toMeta.set <= 0) {
    addFinding({
      category: 'pack_metadata',
      sourceFile: 'current.json',
      entryId: 'current.json',
      field: 'set',
      message: `Target current.json must declare a positive integer set (got ${JSON.stringify(toPack.current?.set)})`,
    });
  }

  if (fromMeta && toMeta.set !== null && fromMeta.set !== null && toMeta.set < fromMeta.set) {
    addFinding({
      category: 'pack_metadata',
      sourceFile: 'current.json',
      entryId: 'current.json',
      field: 'set',
      message: `Refusing set downgrade from Set ${fromMeta.set} to Set ${toMeta.set}`,
    });
  }

  const docChecks = [
    ['catalog', toPack.files.catalog, toPack.catalog, true],
    ['rules', toPack.files.rules, toPack.rules, true],
    ['comps', toPack.files.comps, toPack.comps, true],
    ['live_stats', toPack.files.live_stats, toPack.liveStats, false],
    ['fingerprints', toPack.files.fingerprints, toPack.fingerprints, true],
  ];

  for (const [docName, filename, doc, checkExactPatch] of docChecks) {
    if (!doc) continue;
    if (doc.set !== undefined && toMeta.set !== null && doc.set !== toMeta.set) {
      addFinding({
        category: 'pack_metadata',
        sourceFile: filename,
        entryId: docName,
        field: 'set',
        carriedOverFromSet: isCrossSet && doc.set === fromMeta?.set ? fromMeta.set : null,
        message: `${filename} declares set=${doc.set} which does not match current.json set=${toMeta.set}`,
      });
    }
    const expectedPatch = docName === 'live_stats' ? toMeta.livePatch : toMeta.patch;
    if (checkExactPatch && doc.patch !== undefined && expectedPatch && doc.patch !== expectedPatch) {
      addFinding({
        category: 'pack_metadata',
        sourceFile: filename,
        entryId: docName,
        field: 'patch',
        message: `${filename} declares patch="${doc.patch}" which does not match current.json patch="${expectedPatch}"`,
      });
    }
    if (docName === 'live_stats' && doc.patch !== undefined && expectedPatch && doc.patch !== expectedPatch) {
      addFinding({
        category: 'pack_metadata',
        sourceFile: filename,
        entryId: docName,
        field: 'patch',
        message: `${filename} declares live_stats patch="${doc.patch}" which does not match current.json live_patch="${expectedPatch}"`,
      });
    }
  }

  if (isPlainObject(toPack.current?.sha256)) {
    for (const [relFile, expected] of Object.entries(toPack.current.sha256)) {
      const fullPath = path.join(toPack.dir, relFile);
      if (!fs.existsSync(fullPath)) {
        addFinding({
          category: 'pack_metadata',
          sourceFile: 'current.json',
          entryId: relFile,
          field: 'sha256',
          message: `File listed in current.json sha256 does not exist: ${relFile}`,
        });
        continue;
      }
      const actual = sha256File(fullPath);
      if (typeof expected !== 'string' || actual.toLowerCase() !== expected.toLowerCase()) {
        addFinding({
          category: 'pack_metadata',
          sourceFile: relFile,
          entryId: relFile,
          field: 'sha256',
          message: `SHA-256 mismatch for ${relFile} (expected ${expected}, actual ${actual})`,
        });
      }
    }
  }

  const rulesFile = toPack.files.rules || 'rules.json';
  const rules = toPack.rules || {};
  const hasSetSpecificRules =
    (Array.isArray(rules.hero_carry_strategies) && rules.hero_carry_strategies.length > 0) ||
    (Array.isArray(rules.unlock_rules?.deadlines) && rules.unlock_rules.deadlines.length > 0) ||
    (Array.isArray(rules.unlock_rules?.exclusive_pairs) && rules.unlock_rules.exclusive_pairs.length > 0) ||
    (Array.isArray(rules.comp_variants) && rules.comp_variants.length > 0) ||
    (Array.isArray(rules.strategy_variants) && rules.strategy_variants.length > 0);

  if (hasSetSpecificRules && toMeta.set !== null && rules.set === undefined) {
    addFinding({
      category: 'pack_metadata',
      sourceFile: rulesFile,
      entryId: 'rules',
      field: 'set',
      message: `${rulesFile} defines set-specific strategies/unlock_rules but omits top-level "set" (expected ${toMeta.set})`,
    });
  }

  const oldSetPrefix = isCrossSet && fromMeta?.set !== null ? `set${fromMeta.set}.` : null;

  // 2. rules.hero_carry_strategies
  const fromHeroIds = new Set(
    (fromPack?.rules?.hero_carry_strategies || [])
      .map((s) => s?.strategy_id)
      .filter((s) => typeof s === 'string'),
  );
  if (Array.isArray(rules.hero_carry_strategies)) {
    for (const [idx, strategy] of rules.hero_carry_strategies.entries()) {
      const sid = String(strategy?.strategy_id || `hero_carry_strategies[${idx}]`);
      if (oldSetPrefix && sid.toLowerCase().startsWith(oldSetPrefix)) {
        addFinding({
          category: 'hero_carry_strategies',
          sourceFile: rulesFile,
          entryId: sid,
          field: 'strategy_id',
          carriedOverFromSet: fromMeta.set,
          message: `hero_carry_strategies entry "${sid}" still carries Set ${fromMeta.set} strategy prefix in Set ${toMeta.set}`,
        });
      } else if (isCrossSet && fromHeroIds.has(sid)) {
        addFinding({
          category: 'hero_carry_strategies',
          sourceFile: rulesFile,
          entryId: sid,
          field: 'strategy_id',
          carriedOverFromSet: fromMeta.set,
          message: `hero_carry_strategies entry "${sid}" reuses an identical Set ${fromMeta.set} strategy_id in Set ${toMeta.set}`,
        });
      }

      if (strategy?.champion_id) {
        checkMissingIds({
          category: 'hero_carry_strategies',
          sourceFile: rulesFile,
          entryId: sid,
          field: 'champion_id',
          ids: [strategy.champion_id],
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `hero_carry_strategies[${sid}]`,
        });
      }
      if (strategy?.companion_id) {
        checkMissingIds({
          category: 'hero_carry_strategies',
          sourceFile: rulesFile,
          entryId: sid,
          field: 'companion_id',
          ids: [strategy.companion_id],
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `hero_carry_strategies[${sid}]`,
        });
      }
      if (strategy?.required_augment_id) {
        checkMissingIds({
          category: 'hero_carry_strategies',
          sourceFile: rulesFile,
          entryId: sid,
          field: 'required_augment_id',
          ids: [strategy.required_augment_id],
          allowedSet: toIdx.augmentById,
          kind: 'augment',
          label: `hero_carry_strategies[${sid}]`,
        });
      }
      if (Array.isArray(strategy?.offensive_item_ids)) {
        checkMissingIds({
          category: 'hero_carry_strategies',
          sourceFile: rulesFile,
          entryId: sid,
          field: 'offensive_item_ids',
          ids: strategy.offensive_item_ids,
          allowedSet: toIdx.itemById,
          kind: 'item',
          label: `hero_carry_strategies[${sid}]`,
        });
      }
    }
  }

  // 3. rules.unlock_rules
  const unlockRules = rules.unlock_rules;
  if (isPlainObject(unlockRules)) {
    for (const [idx, deadline] of (unlockRules.deadlines || []).entries()) {
      const cid = String(deadline?.champion_id || `deadlines[${idx}]`);
      if (!toIdx.unlockableIds.has(cid)) {
        const carriedOver = isCrossSet && fromKnownIds?.champion.has(cid) ? fromMeta.set : null;
        addFinding({
          category: 'unlock_rules',
          sourceFile: rulesFile,
          entryId: cid,
          field: 'deadlines.champion_id',
          missingIds: [cid],
          carriedOverFromSet: carriedOver,
          message: `unlock_rules deadline references missing or non-unlockable champion_id: ${cid}${
            carriedOver !== null ? ` (carried over from Set ${carriedOver})` : ''
          }`,
        });
      } else if (deadline?.condition_name) {
        const champ = toIdx.champById.get(cid);
        const validConditions = new Set((champ?.unlock?.conditions || []).map((c) => c?.name));
        if (!validConditions.has(deadline.condition_name)) {
          addFinding({
            category: 'unlock_rules',
            sourceFile: rulesFile,
            entryId: cid,
            field: 'deadlines.condition_name',
            missingIds: [deadline.condition_name],
            message: `unlock_rules deadline for ${cid} references unknown condition_name: ${deadline.condition_name}`,
          });
        }
      }
      if (typeof deadline?.before_round !== 'string' || !ROUND_RE.test(deadline.before_round)) {
        addFinding({
          category: 'unlock_rules',
          sourceFile: rulesFile,
          entryId: cid,
          field: 'deadlines.before_round',
          message: `unlock_rules deadline for ${cid} has invalid before_round: ${String(deadline?.before_round)}`,
        });
      }
    }

    for (const [idx, pair] of (unlockRules.exclusive_pairs || []).entries()) {
      const pairIds = Array.isArray(pair?.champion_ids) ? pair.champion_ids : [];
      const pairLabel = pairIds.join(' / ') || `exclusive_pairs[${idx}]`;
      const missingUnlockables = pairIds.filter((id) => !toIdx.unlockableIds.has(id));
      if (missingUnlockables.length > 0) {
        const carriedOver =
          isCrossSet && missingUnlockables.some((id) => fromKnownIds?.champion.has(id))
            ? fromMeta.set
            : null;
        addFinding({
          category: 'unlock_rules',
          sourceFile: rulesFile,
          entryId: pairLabel,
          field: 'exclusive_pairs.champion_ids',
          missingIds: missingUnlockables,
          carriedOverFromSet: carriedOver,
          message: `unlock_rules exclusive_pairs references missing/non-unlockable champion ID(s): ${missingUnlockables.join(', ')}${
            carriedOver !== null ? ` (carried over from Set ${carriedOver})` : ''
          }`,
        });
      }
      if (isPlainObject(pair?.display_prefixes)) {
        const invalidPrefixKeys = Object.keys(pair.display_prefixes).filter((k) => !pairIds.includes(k));
        if (invalidPrefixKeys.length > 0) {
          addFinding({
            category: 'unlock_rules',
            sourceFile: rulesFile,
            entryId: pairLabel,
            field: 'exclusive_pairs.display_prefixes',
            missingIds: invalidPrefixKeys,
            message: `unlock_rules exclusive_pairs display_prefixes references ID(s) not in pair: ${invalidPrefixKeys.join(', ')}`,
          });
        }
      }
    }
  }

  // 4. Variant strategies (supports rules.comp_variants / rules.strategy_variants / rules.strategy_conditions / comps.comp_variants / comps[].variants)
  const auditVariantEntry = (variant, sourceFile, defaultId) => {
    if (!isPlainObject(variant)) return;
    const vid = String(variant.strategy_id || variant.variant_id || variant.id || defaultId);

    const variantSet = variant.applicable_set ?? variant.set;
    if (typeof variantSet === 'number' && toMeta.set !== null && variantSet !== toMeta.set) {
      addFinding({
        category: 'variant_strategies',
        sourceFile,
        entryId: vid,
        field: 'set',
        carriedOverFromSet: isCrossSet && variantSet === fromMeta?.set ? fromMeta.set : null,
        message: `Variant strategy "${vid}" targets Set ${variantSet} instead of Set ${toMeta.set}`,
      });
    }
    if (oldSetPrefix && vid.toLowerCase().startsWith(oldSetPrefix)) {
      addFinding({
        category: 'variant_strategies',
        sourceFile,
        entryId: vid,
        field: 'strategy_id',
        carriedOverFromSet: fromMeta.set,
        message: `Variant strategy "${vid}" carries Set ${fromMeta.set} prefix in Set ${toMeta.set}`,
      });
    }

    const inspectConditionHolder = (obj, prefix = '') => {
      if (!isPlainObject(obj)) return;
      const champFields = collectStringValues(obj, [
        'champion_id',
        'champion_ids',
        'holder_id',
        'holder_ids',
        'holder_champion_ids',
        'recommended_holders',
        'core_units',
        'unit_ids',
        'units',
        'companion_id',
      ]);
      for (const { field, ids } of champFields) {
        checkMissingIds({
          category: 'variant_strategies',
          sourceFile,
          entryId: vid,
          field: prefix ? `${prefix}.${field}` : field,
          ids,
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `variant strategy "${vid}"`,
        });
      }

      const itemFields = collectStringValues(obj, [
        'item_id',
        'item_ids',
        'required_item_ids',
        'preferred_item_ids',
        'alternative_item_ids',
        'exclusive_item_ids',
        'offensive_item_ids',
        'emblem_id',
        'emblem_ids',
        'artifact_id',
        'artifact_ids',
      ]);
      for (const { field, ids } of itemFields) {
        checkMissingIds({
          category: 'variant_strategies',
          sourceFile,
          entryId: vid,
          field: prefix ? `${prefix}.${field}` : field,
          ids,
          allowedSet: toIdx.itemById,
          kind: 'item',
          label: `variant strategy "${vid}"`,
        });
      }

      const augFields = collectStringValues(obj, [
        'augment_id',
        'augment_ids',
        'required_augment_id',
        'required_augment_ids',
        'preferred_augment_ids',
        'exclusive_augment_ids',
      ]);
      for (const { field, ids } of augFields) {
        checkMissingIds({
          category: 'variant_strategies',
          sourceFile,
          entryId: vid,
          field: prefix ? `${prefix}.${field}` : field,
          ids,
          allowedSet: toIdx.augmentById,
          kind: 'augment',
          label: `variant strategy "${vid}"`,
        });
      }
    };

    inspectConditionHolder(variant);
    if (isPlainObject(variant.conditions)) {
      inspectConditionHolder(variant.conditions, 'conditions');
    } else if (Array.isArray(variant.conditions)) {
      variant.conditions.forEach((cond, idx) => inspectConditionHolder(cond, `conditions[${idx}]`));
    }
    if (Array.isArray(variant.holders)) {
      variant.holders.forEach((holder, idx) => inspectConditionHolder(holder, `holders[${idx}]`));
    }
  };

  for (const fieldName of ['comp_variants', 'strategy_variants', 'strategy_conditions']) {
    if (Array.isArray(rules[fieldName])) {
      rules[fieldName].forEach((entry, idx) =>
        auditVariantEntry(entry, rulesFile, `${fieldName}[${idx}]`),
      );
    }
  }

  // 5. Manual comp guides (comps.json)
  const compsFile = toPack.files.comps || 'comps.json';
  if (toPack.comps) {
    if (Array.isArray(toPack.comps.comp_variants)) {
      toPack.comps.comp_variants.forEach((entry, idx) =>
        auditVariantEntry(entry, compsFile, `comp_variants[${idx}]`),
      );
    }
    for (const [idx, comp] of (toPack.comps.comps || []).entries()) {
      const compId = String(comp?.id || `comps[${idx}]`);
      if (Array.isArray(comp?.core_units)) {
        checkMissingIds({
          category: 'manual_comp_guides',
          sourceFile: compsFile,
          entryId: compId,
          field: 'core_units',
          ids: comp.core_units,
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `comp guide "${compId}"`,
        });
      }
      if (Array.isArray(comp?.unlock_targets)) {
        const missingUnlock = comp.unlock_targets.filter((id) => !toIdx.unlockableIds.has(id));
        if (missingUnlock.length > 0) {
          const carriedOver =
            isCrossSet && missingUnlock.some((id) => fromKnownIds?.champion.has(id))
              ? fromMeta.set
              : null;
          addFinding({
            category: 'manual_comp_guides',
            sourceFile: compsFile,
            entryId: compId,
            field: 'unlock_targets',
            missingIds: missingUnlock,
            carriedOverFromSet: carriedOver,
            message: `comp guide "${compId}" unlock_targets references missing/non-unlockable champion ID(s): ${missingUnlock.join(', ')}${
              carriedOver !== null ? ` (carried over from Set ${carriedOver})` : ''
            }`,
          });
        }
      }
      if (Array.isArray(comp?.key_components)) {
        const allowedComponents = toIdx.componentById.size > 0 ? toIdx.componentById : toIdx.itemById;
        checkMissingIds({
          category: 'manual_comp_guides',
          sourceFile: compsFile,
          entryId: compId,
          field: 'key_components',
          ids: comp.key_components,
          allowedSet: allowedComponents,
          kind: 'item',
          label: `comp guide "${compId}"`,
        });
      }
      for (const roleKey of ['carries', 'tanks']) {
        if (!Array.isArray(comp?.[roleKey])) continue;
        const ids = comp[roleKey].map((u) => u?.champion_id).filter(Boolean);
        checkMissingIds({
          category: 'manual_comp_guides',
          sourceFile: compsFile,
          entryId: compId,
          field: `${roleKey}.champion_id`,
          ids,
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `comp guide "${compId}"`,
        });
        for (const unit of comp[roleKey]) {
          for (const itemKey of ['bis_item_ids', 'alt_item_ids']) {
            if (Array.isArray(unit?.[itemKey])) {
              checkMissingIds({
                category: 'manual_comp_guides',
                sourceFile: compsFile,
                entryId: compId,
                field: `${roleKey}.${itemKey}`,
                ids: unit[itemKey],
                allowedSet: toIdx.itemById,
                kind: 'item',
                label: `comp guide "${compId}"`,
              });
            }
          }
        }
      }
      if (typeof comp?.team_code === 'string' && toMeta.set !== null) {
        const match = TEAM_CODE_SET_RE.exec(comp.team_code);
        if (match && Number(match[1]) !== toMeta.set) {
          addFinding({
            category: 'manual_comp_guides',
            sourceFile: compsFile,
            entryId: compId,
            field: 'team_code',
            carriedOverFromSet: isCrossSet && Number(match[1]) === fromMeta?.set ? fromMeta.set : null,
            message: `comp guide "${compId}" team_code targets TFTSet${match[1]} instead of TFTSet${toMeta.set}`,
          });
        }
      }
      if (Array.isArray(comp?.recommended_augment_ids)) {
        checkMissingIds({
          category: 'manual_comp_guides',
          sourceFile: compsFile,
          entryId: compId,
          field: 'recommended_augment_ids',
          ids: comp.recommended_augment_ids,
          allowedSet: toIdx.augmentById,
          kind: 'augment',
          label: `comp guide "${compId}"`,
        });
      }
      if (Array.isArray(comp?.recommended_augments)) {
        const idEntries = comp.recommended_augments.filter((a) => typeof a === 'string' && looksLikeDataId(a));
        if (idEntries.length > 0) {
          checkMissingIds({
            category: 'manual_comp_guides',
            sourceFile: compsFile,
            entryId: compId,
            field: 'recommended_augments',
            ids: idEntries,
            allowedSet: toIdx.augmentById,
            kind: 'augment',
            label: `comp guide "${compId}"`,
          });
        }
        const unmatchedNames = comp.recommended_augments.filter(
          (a) => typeof a === 'string' && !looksLikeDataId(a) && !toIdx.augmentNames.has(a.trim()),
        );
        if (unmatchedNames.length > 0) {
          addFinding({
            category: 'manual_comp_guides',
            severity: 'warning',
            sourceFile: compsFile,
            entryId: compId,
            field: 'recommended_augments',
            missingIds: unmatchedNames,
            message: `comp guide "${compId}" has ${unmatchedNames.length} display-name augment(s) not matched verbatim in catalog: ${unmatchedNames.join(', ')}`,
          });
        }
      }
      if (Array.isArray(comp?.variants)) {
        comp.variants.forEach((v, vIdx) =>
          auditVariantEntry(v, compsFile, `${compId}.variants[${vIdx}]`),
        );
      }
    }
  }

  // 6. Live stats (live_stats.json)
  const liveFile = toPack.files.live_stats || 'live-stats.json';
  if (toPack.liveStats) {
    const ls = toPack.liveStats;
    if (isPlainObject(ls.champions)) {
      checkMissingIds({
        category: 'live_stats',
        sourceFile: liveFile,
        entryId: 'champions',
        field: 'champions',
        ids: Object.keys(ls.champions),
        allowedSet: toIdx.champById,
        kind: 'champion',
        label: 'live_stats.champions',
      });
    }
    if (isPlainObject(ls.items)) {
      checkMissingIds({
        category: 'live_stats',
        sourceFile: liveFile,
        entryId: 'items',
        field: 'items',
        ids: Object.keys(ls.items),
        allowedSet: toIdx.itemById,
        kind: 'item',
        label: 'live_stats.items',
      });
    }
    if (isPlainObject(ls.teamPlannerCodes)) {
      checkMissingIds({
        category: 'live_stats',
        sourceFile: liveFile,
        entryId: 'teamPlannerCodes',
        field: 'teamPlannerCodes',
        ids: Object.keys(ls.teamPlannerCodes),
        allowedSet: toIdx.champById,
        kind: 'champion',
        label: 'live_stats.teamPlannerCodes',
      });
    }
    for (const [idx, comp] of (ls.liveComps || []).entries()) {
      const compId = String(comp?.id || `liveComps[${idx}]`);
      if (Array.isArray(comp?.units)) {
        checkMissingIds({
          category: 'live_stats',
          sourceFile: liveFile,
          entryId: compId,
          field: 'units',
          ids: comp.units,
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `live comp "${compId}"`,
        });
      }
      if (Array.isArray(comp?.builds)) {
        const buildChampIds = comp.builds.map((b) => b?.championId).filter(Boolean);
        checkMissingIds({
          category: 'live_stats',
          sourceFile: liveFile,
          entryId: compId,
          field: 'builds.championId',
          ids: buildChampIds,
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `live comp "${compId}"`,
        });
        const buildItemIds = comp.builds.flatMap((b) => (Array.isArray(b?.itemIds) ? b.itemIds : []));
        checkMissingIds({
          category: 'live_stats',
          sourceFile: liveFile,
          entryId: compId,
          field: 'builds.itemIds',
          ids: buildItemIds,
          allowedSet: toIdx.itemById,
          kind: 'item',
          label: `live comp "${compId}"`,
        });
      }
      if (Array.isArray(comp?.supportUnits)) {
        const supportIds = comp.supportUnits.map((u) => u?.championId).filter(Boolean);
        checkMissingIds({
          category: 'live_stats',
          sourceFile: liveFile,
          entryId: compId,
          field: 'supportUnits.championId',
          ids: supportIds,
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `live comp "${compId}"`,
        });
      }
      if (Array.isArray(comp?.keyComponents)) {
        const allowedComponents = toIdx.componentById.size > 0 ? toIdx.componentById : toIdx.itemById;
        checkMissingIds({
          category: 'live_stats',
          sourceFile: liveFile,
          entryId: compId,
          field: 'keyComponents',
          ids: comp.keyComponents,
          allowedSet: allowedComponents,
          kind: 'item',
          label: `live comp "${compId}"`,
        });
      }
      if (typeof comp?.teamCode === 'string' && toMeta.set !== null) {
        const match = TEAM_CODE_SET_RE.exec(comp.teamCode);
        if (match && Number(match[1]) !== toMeta.set) {
          addFinding({
            category: 'live_stats',
            sourceFile: liveFile,
            entryId: compId,
            field: 'teamCode',
            carriedOverFromSet: isCrossSet && Number(match[1]) === fromMeta?.set ? fromMeta.set : null,
            message: `live comp "${compId}" teamCode targets TFTSet${match[1]} instead of TFTSet${toMeta.set}`,
          });
        }
      }
    }
  }

  // 7. Visual fingerprints
  const fpFile = toPack.files.fingerprints || 'fingerprints.json';
  if (toPack.fingerprints) {
    const fp = toPack.fingerprints;
    for (const group of ['champions', 'champions_mobile', 'champions_mobile_alt']) {
      if (isPlainObject(fp[group])) {
        checkMissingIds({
          category: 'fingerprints',
          sourceFile: fpFile,
          entryId: group,
          field: group,
          ids: Object.keys(fp[group]),
          allowedSet: toIdx.champById,
          kind: 'champion',
          label: `fingerprints.${group}`,
        });
      }
    }
    if (isPlainObject(fp.items)) {
      checkMissingIds({
        category: 'fingerprints',
        sourceFile: fpFile,
        entryId: 'items',
        field: 'items',
        ids: Object.keys(fp.items),
        allowedSet: toIdx.itemById,
        kind: 'item',
        label: 'fingerprints.items',
      });
    }
    if (isPlainObject(fp.augments)) {
      checkMissingIds({
        category: 'fingerprints',
        sourceFile: fpFile,
        entryId: 'augments',
        field: 'augments',
        ids: Object.keys(fp.augments),
        allowedSet: toIdx.augmentById,
        kind: 'augment',
        label: 'fingerprints.augments',
      });
    }
  }

  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warning');

  return {
    ok: errors.length === 0,
    target: toMeta,
    source: fromMeta,
    isCrossSet,
    errorCount: errors.length,
    warningCount: warnings.length,
    staleStrategies: findings,
    errors,
    warnings,
  };
}

export function buildMigrationReport({ fromPath = null, toPath }) {
  const toPack = loadDataPack(toPath);
  const fromPack = fromPath ? loadDataPack(fromPath) : null;
  const diff = fromPack ? diffDataPacks(fromPack, toPack) : null;
  const audit = auditPackMigration(toPack, fromPack);
  return {
    ok: audit.ok,
    mode: fromPack ? 'compare' : 'audit',
    diff,
    audit,
  };
}

export function formatMigrationReport(report) {
  const lines = [];
  const { diff, audit } = report;

  lines.push('=== Cross-Season TFT Data Pack Migration Report ===');
  if (diff) {
    const { from, to, isCrossSet } = diff.summary;
    lines.push(
      `Transition: Set ${from.set} (${from.patch}${from.titleZhTw ? ` · ${from.titleZhTw}` : ''}) -> Set ${to.set} (${to.patch}${to.titleZhTw ? ` · ${to.titleZhTw}` : ''})${isCrossSet ? ' [CROSS-SET]' : ' [SAME-SET]'}`,
    );
    lines.push(
      `DDragon:    ${from.dataDragonBuild ?? 'n/a'} -> ${to.dataDragonBuild ?? 'n/a'}`,
    );
    lines.push('');
    lines.push('Catalog Diff:');
    const c = diff.catalogDiff;
    lines.push(
      `  - Champions:  ${c.champions.fromCount} -> ${c.champions.toCount} (+${c.champions.addedCount} / -${c.champions.removedCount}, ${c.champions.unchangedCount} unchanged; unlockables ${c.champions.fromUnlockableCount} -> ${c.champions.toUnlockableCount})`,
    );
    lines.push(
      `  - Traits:     ${c.traits.fromCount} -> ${c.traits.toCount} (+${c.traits.addedCount} / -${c.traits.removedCount}, ${c.traits.unchangedCount} unchanged)`,
    );
    lines.push(
      `  - Items:      ${c.items.fromCount} -> ${c.items.toCount} (+${c.items.addedCount} / -${c.items.removedCount}, ${c.items.unchangedCount} unchanged)`,
    );
    lines.push(
      `  - Augments:   ${c.augments.fromCount} -> ${c.augments.toCount} (+${c.augments.addedCount} / -${c.augments.removedCount}, ${c.augments.unchangedCount} unchanged)`,
    );

    lines.push('');
    lines.push('Rules Diff:');
    const r = diff.rulesDiff;
    if (r.xpToNextLevel.length === 0) {
      lines.push('  - XP table: no changes');
    } else {
      lines.push(
        `  - XP table: ${r.xpToNextLevel.map((x) => `Lv${x.level}: ${x.from} -> ${x.to}${x.delta != null ? ` (${x.delta >= 0 ? '+' : ''}${x.delta})` : ''}`).join(', ')}`,
      );
    }
    if (r.shopOddsByLevel.length === 0) {
      lines.push('  - Shop odds: no changes');
    } else {
      lines.push(
        `  - Shop odds: changed at level(s) ${r.shopOddsByLevel.map((x) => x.level).join(', ')}`,
      );
    }
    if (r.poolCopiesPerChampion.length === 0) {
      lines.push('  - Pool copies: no changes');
    } else {
      lines.push(
        `  - Pool copies: ${r.poolCopiesPerChampion.map((x) => `${x.cost}-cost: ${x.from} -> ${x.to}`).join(', ')}`,
      );
    }
    lines.push(
      `  - Activation profiles: +${r.activationProfiles.added.length} / -${r.activationProfiles.removed.length} / ~${r.activationProfiles.changed.length}`,
    );
    lines.push(
      `  - Economy benchmarks: ${r.economyBenchmarks.fromRoundCount} -> ${r.economyBenchmarks.toRoundCount} rounds (${r.economyBenchmarks.changedRounds.length} changed)`,
    );
  } else {
    lines.push(
      `Target Pack: Set ${audit.target.set} (${audit.target.patch}${audit.target.titleZhTw ? ` · ${audit.target.titleZhTw}` : ''})`,
    );
  }

  lines.push('');
  lines.push(`Stale Strategy & Reference Audit: ${audit.errorCount} error(s), ${audit.warningCount} warning(s)`);
  for (const err of audit.errors) {
    lines.push(`  ✗ [${err.category}] ${err.sourceFile} (${err.entryId}.${err.field}): ${err.message}`);
  }
  for (const warn of audit.warnings) {
    lines.push(`  ! [${warn.category}] ${warn.sourceFile} (${warn.entryId}.${warn.field}): ${warn.message}`);
  }

  lines.push('');
  lines.push(
    report.ok
      ? `PASS: Set ${audit.target.set} (${audit.target.patch}) migration audit passed.`
      : `FAIL: Set ${audit.target.set} (${audit.target.patch}) migration audit found ${audit.errorCount} blocking issue(s).`,
  );
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const opts = {
    from: null,
    to: null,
    json: false,
    output: null,
    help: false,
  };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--from' && i + 1 < argv.length) {
      opts.from = argv[++i];
    } else if ((arg === '--to' || arg === '--audit') && i + 1 < argv.length) {
      opts.to = argv[++i];
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--output' && i + 1 < argv.length) {
      opts.output = argv[++i];
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }
  if (!opts.from && !opts.to && positional.length === 2) {
    [opts.from, opts.to] = positional;
  } else if (!opts.to && positional.length === 1) {
    [opts.to] = positional;
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.to) {
    console.log(
      [
        'Usage:',
        '  node scripts/check-set-migration.mjs --from <old-pack> --to <new-pack> [--json] [--output <file>]',
        '  node scripts/check-set-migration.mjs --audit <pack> [--json] [--output <file>]',
        '',
        'Examples:',
        '  node scripts/check-set-migration.mjs --from S18/current.json --to S19/current.json',
        '  node scripts/check-set-migration.mjs --from S19 --to ./S20 --json',
      ].join('\n'),
    );
    process.exit(opts.help ? 0 : 2);
  }

  const report = buildMigrationReport({ fromPath: opts.from, toPath: opts.to });
  if (opts.output) {
    const outPath = path.resolve(opts.output);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatMigrationReport(report));
  }
  if (!report.ok) {
    process.exit(1);
  }
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  try {
    main();
  } catch (err) {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DataPackManifest } from './s19Data';

export type PackFileField =
  | 'catalog'
  | 'rules'
  | 'comps'
  | 'live_stats'
  | 'fingerprints'
  | 'vision_config';

export type RequiredPackFileField = Exclude<PackFileField, 'vision_config'>;

export interface ValidatedPackFiles {
  catalog: string;
  rules: string;
  comps: string;
  live_stats: string;
  fingerprints: string;
  vision_config?: string;
}

export interface ValidatedPackManifest {
  raw: string;
  manifest: DataPackManifest;
  set: number | null;
  patch: string;
  version: string;
  updatedAt: string;
  updatedMs: number;
  files: ValidatedPackFiles;
  hashes: Record<string, string>;
}

const PACK_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;
const WINDOWS_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const SHA256_HEX_RE = /^[A-Fa-f0-9]{64}$/;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const TEAM_CODE_SET_RE = /TFTSet(\d+)$/;

const PACK_FIELDS: ReadonlyArray<readonly [PackFileField, string]> = [
  ['catalog', 'catalog'],
  ['rules', 'rules'],
  ['comps', 'comps'],
  ['live_stats', 'live-stats'],
  ['fingerprints', 'fingerprints'],
  ['vision_config', 'vision-config'],
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function isSafePackFilename(name: unknown): name is string {
  if (typeof name !== 'string' || !name) return false;
  if (name.includes('..') || name.includes('/') || name.includes('\\') || path.isAbsolute(name)) {
    return false;
  }
  if (!PACK_FILENAME_RE.test(name)) return false;
  const stem = name.split('.')[0];
  return !WINDOWS_DEVICE_RE.test(stem);
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value);
}

export function sha256Hex(buf: Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function parseManifestTimestamp(value: string): number {
  if (!value) {
    throw new Error('資料包缺少有效的更新時間');
  }
  if (DATE_ONLY_RE.test(value)) {
    const ms = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
      throw new Error(`資料包日期無效：${value}`);
    }
    return ms;
  }
  if (ISO_INSTANT_RE.test(value)) {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) {
      throw new Error(`資料包時間戳記無效：${value}`);
    }
    return ms;
  }
  throw new Error(`資料包時間格式無效：${value}`);
}

export function parsePackManifest(rawInput: string | Buffer): ValidatedPackManifest {
  const raw = Buffer.isBuffer(rawInput) ? rawInput.toString('utf-8') : rawInput;
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainRecord(parsed)) {
    throw new Error('資料包 current.json 必須為 JSON 物件');
  }

  const patch = readNonEmptyString(parsed.patch);
  if (!patch) {
    throw new Error('資料包缺少版號');
  }

  let setNum: number | null = null;
  if (parsed.set !== undefined) {
    if (typeof parsed.set !== 'number' || !Number.isInteger(parsed.set) || parsed.set <= 0) {
      throw new Error(`無效的資料包棋組編號（set）：${String(parsed.set)}`);
    }
    setNum = parsed.set;
  }

  const checkedOn = readNonEmptyString(parsed.checked_on);
  const updatedAt = readNonEmptyString(parsed.updated_at) || checkedOn;
  const updatedMs = parseManifestTimestamp(updatedAt);
  const version = readNonEmptyString(parsed.pack_version) || `${patch}-${checkedOn}`;

  if (!isPlainRecord(parsed.sha256)) {
    throw new Error('資料包缺少 sha256 校驗表');
  }
  const rawHashes = parsed.sha256;

  const seenNames = new Set<string>(['current.json']);
  const files: Partial<Record<PackFileField, string>> = {};
  const hashes: Record<string, string> = {};

  for (const [field, suffix] of PACK_FIELDS) {
    const hasField = Object.prototype.hasOwnProperty.call(parsed, field);
    const fallback = field === 'vision_config' ? 'vision-config.json' : `${patch}-${suffix}.json`;
    let candidate: unknown;

    if (hasField) {
      candidate = parsed[field];
    } else if (field === 'vision_config') {
      if (!Object.prototype.hasOwnProperty.call(rawHashes, fallback)) {
        continue;
      }
      candidate = fallback;
    } else {
      candidate = fallback;
    }

    if (!isSafePackFilename(candidate)) {
      throw new Error(`無效的資料包檔名（${field}）：${String(candidate)}`);
    }

    const lower = candidate.toLowerCase();
    if (seenNames.has(lower)) {
      throw new Error(`重複或保留的資料包檔名（${field}）：${candidate}`);
    }
    seenNames.add(lower);

    const expectedHash = Object.prototype.hasOwnProperty.call(rawHashes, candidate)
      ? rawHashes[candidate]
      : undefined;
    if (!isValidSha256Hex(expectedHash)) {
      throw new Error(`${candidate} 缺少有效的 SHA-256`);
    }

    files[field] = candidate;
    hashes[candidate] = expectedHash.toLowerCase();
  }

  return {
    raw,
    manifest: parsed as unknown as DataPackManifest,
    set: setNum,
    patch,
    version,
    updatedAt,
    updatedMs,
    files: files as ValidatedPackFiles,
    hashes,
  };
}

export function verifyPackFileBytes(
  validated: ValidatedPackManifest,
  filename: string,
  buf: Buffer | Uint8Array,
): void {
  const expected = Object.prototype.hasOwnProperty.call(validated.hashes, filename)
    ? validated.hashes[filename]
    : undefined;
  if (!isValidSha256Hex(expected)) {
    throw new Error(`${filename} 缺少有效的 SHA-256`);
  }
  const actual = sha256Hex(buf);
  if (actual !== expected.toLowerCase()) {
    throw new Error(`SHA-256 校驗失敗：${filename}`);
  }
}

export function listValidatedPackFiles(validated: ValidatedPackManifest): string[] {
  return PACK_FIELDS
    .map(([field]) => validated.files[field])
    .filter((name): name is string => Boolean(name));
}

export interface ValidatedPackDirResult {
  validated: ValidatedPackManifest;
  fileBuffers: Record<string, Buffer>;
}

function collectMissingIds(ids: unknown[], allowed: ReadonlySet<string>): string[] {
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const rawId of ids) {
    if (typeof rawId !== 'string' || !rawId) continue;
    if (!allowed.has(rawId) && !seen.has(rawId)) {
      seen.add(rawId);
      missing.push(rawId);
    }
  }
  return missing;
}

function assertAllIdsInCatalog(
  ids: unknown[],
  allowed: ReadonlySet<string>,
  context: string,
): void {
  const missing = collectMissingIds(ids, allowed);
  if (missing.length > 0) {
    throw new Error(`跨棋組或過期策略引用無效 ID（${context}）：${missing.join(', ')}`);
  }
}

export function validatePackConsistency(
  validated: ValidatedPackManifest,
  docs: Partial<Record<PackFileField, unknown>>,
): void {
  const expectedSet = validated.set;

  // 1. Cross-file set consistency
  if (expectedSet !== null) {
    const setFields: PackFileField[] = ['catalog', 'rules', 'comps', 'live_stats', 'fingerprints'];
    for (const field of setFields) {
      const doc = docs[field];
      if (!isPlainRecord(doc)) continue;
      if (doc.set !== undefined && doc.set !== expectedSet) {
        throw new Error(
          `資料包棋組不一致（${field} 為 Set ${String(doc.set)}，預期 Set ${expectedSet}）`,
        );
      }
    }
  }

  const catalog = isPlainRecord(docs.catalog) ? docs.catalog : null;
  const rules = isPlainRecord(docs.rules) ? docs.rules : null;
  const comps = isPlainRecord(docs.comps) ? docs.comps : null;
  const liveStats = isPlainRecord(docs.live_stats) ? docs.live_stats : null;
  const fingerprints = isPlainRecord(docs.fingerprints) ? docs.fingerprints : null;

  // 2. Set-specific strategies/unlock_rules must declare matching set when manifest declares set
  if (rules && expectedSet !== null) {
    const unlockRules = isPlainRecord(rules.unlock_rules) ? rules.unlock_rules : null;
    const hasSetSpecificRules =
      (Array.isArray(rules.hero_carry_strategies) && rules.hero_carry_strategies.length > 0) ||
      (Array.isArray(unlockRules?.deadlines) && unlockRules.deadlines.length > 0) ||
      (Array.isArray(unlockRules?.exclusive_pairs) && unlockRules.exclusive_pairs.length > 0) ||
      (Array.isArray(rules.comp_variants) && rules.comp_variants.length > 0) ||
      (Array.isArray(rules.strategy_variants) && rules.strategy_variants.length > 0);
    if (hasSetSpecificRules && rules.set !== expectedSet) {
      throw new Error(
        `規則檔包含棋組專屬策略但缺少或不符合 set（預期 Set ${expectedSet}）`,
      );
    }
  }

  if (!catalog) return;

  const hasChampions = Array.isArray(catalog.champions);
  const champIds = new Set<string>();
  const unlockableIds = new Set<string>();
  if (hasChampions) {
    for (const entry of catalog.champions as unknown[]) {
      if (isPlainRecord(entry) && typeof entry.id === 'string' && entry.id) {
        champIds.add(entry.id);
        if (entry.unlockable) unlockableIds.add(entry.id);
      }
    }
  }

  const hasItems = Array.isArray(catalog.items);
  const itemIds = new Set<string>();
  if (hasItems) {
    for (const entry of catalog.items as unknown[]) {
      if (isPlainRecord(entry) && typeof entry.id === 'string' && entry.id) {
        itemIds.add(entry.id);
      }
    }
  }

  const hasComponents = Array.isArray(catalog.components) && catalog.components.length > 0;
  const componentIds = new Set<string>();
  if (hasComponents) {
    for (const entry of catalog.components as unknown[]) {
      if (isPlainRecord(entry) && typeof entry.id === 'string' && entry.id) {
        componentIds.add(entry.id);
      }
    }
  }

  const hasAugments = Array.isArray(catalog.augments);
  const augmentIds = new Set<string>();
  if (hasAugments) {
    for (const entry of catalog.augments as unknown[]) {
      if (isPlainRecord(entry) && typeof entry.id === 'string' && entry.id) {
        augmentIds.add(entry.id);
      }
    }
  }

  // 3. Validate rules.hero_carry_strategies & rules.unlock_rules against target catalog
  if (rules) {
    if (Array.isArray(rules.hero_carry_strategies)) {
      for (const entry of rules.hero_carry_strategies) {
        if (!isPlainRecord(entry)) continue;
        const sid = typeof entry.strategy_id === 'string' ? entry.strategy_id : 'hero_carry_strategy';
        if (hasChampions) {
          assertAllIdsInCatalog([entry.champion_id], champIds, `hero_carry_strategies.${sid}.champion_id`);
          if (entry.companion_id) {
            assertAllIdsInCatalog([entry.companion_id], champIds, `hero_carry_strategies.${sid}.companion_id`);
          }
        }
        if (hasAugments && entry.required_augment_id) {
          assertAllIdsInCatalog(
            [entry.required_augment_id],
            augmentIds,
            `hero_carry_strategies.${sid}.required_augment_id`,
          );
        }
        if (hasItems && Array.isArray(entry.offensive_item_ids)) {
          assertAllIdsInCatalog(
            entry.offensive_item_ids,
            itemIds,
            `hero_carry_strategies.${sid}.offensive_item_ids`,
          );
        }
      }
    }

    if (isPlainRecord(rules.unlock_rules) && hasChampions) {
      if (Array.isArray(rules.unlock_rules.deadlines)) {
        for (const deadline of rules.unlock_rules.deadlines) {
          if (!isPlainRecord(deadline)) continue;
          assertAllIdsInCatalog([deadline.champion_id], unlockableIds, 'unlock_rules.deadlines.champion_id');
        }
      }
      if (Array.isArray(rules.unlock_rules.exclusive_pairs)) {
        for (const pair of rules.unlock_rules.exclusive_pairs) {
          if (!isPlainRecord(pair) || !Array.isArray(pair.champion_ids)) continue;
          assertAllIdsInCatalog(pair.champion_ids, unlockableIds, 'unlock_rules.exclusive_pairs.champion_ids');
        }
      }
    }
  }

  // 4. Validate manual comp guides against target catalog & set
  if (comps && Array.isArray(comps.comps)) {
    for (const entry of comps.comps) {
      if (!isPlainRecord(entry)) continue;
      const cid = typeof entry.id === 'string' ? entry.id : 'comp';
      if (hasChampions && Array.isArray(entry.core_units)) {
        assertAllIdsInCatalog(entry.core_units, champIds, `comps.${cid}.core_units`);
      }
      if (hasChampions && Array.isArray(entry.unlock_targets)) {
        assertAllIdsInCatalog(entry.unlock_targets, unlockableIds, `comps.${cid}.unlock_targets`);
      }
      if (hasChampions) {
        for (const role of ['carries', 'tanks'] as const) {
          if (Array.isArray(entry[role])) {
            const roleIds = (entry[role] as unknown[])
              .filter(isPlainRecord)
              .map((u) => u.champion_id);
            assertAllIdsInCatalog(roleIds, champIds, `comps.${cid}.${role}`);
          }
        }
      }
      if (hasComponents && Array.isArray(entry.key_components)) {
        assertAllIdsInCatalog(entry.key_components, componentIds, `comps.${cid}.key_components`);
      }
      if (expectedSet !== null && typeof entry.team_code === 'string') {
        const match = TEAM_CODE_SET_RE.exec(entry.team_code);
        if (match && Number(match[1]) !== expectedSet) {
          throw new Error(
            `陣容攻略 team_code 棋組不符（${cid} 為 TFTSet${match[1]}，預期 TFTSet${expectedSet}）`,
          );
        }
      }
    }
  }

  // 5. Validate live_stats comps against target catalog & set
  if (liveStats && Array.isArray(liveStats.liveComps)) {
    for (const entry of liveStats.liveComps) {
      if (!isPlainRecord(entry)) continue;
      const cid = typeof entry.id === 'string' ? entry.id : 'liveComp';
      if (hasChampions && Array.isArray(entry.units)) {
        assertAllIdsInCatalog(entry.units, champIds, `live_stats.${cid}.units`);
      }
      if (Array.isArray(entry.builds)) {
        const buildUnits = (entry.builds as unknown[]).filter(isPlainRecord);
        if (hasChampions) {
          assertAllIdsInCatalog(
            buildUnits.map((b) => b.championId),
            champIds,
            `live_stats.${cid}.builds.championId`,
          );
        }
        if (hasItems) {
          assertAllIdsInCatalog(
            buildUnits.flatMap((b) => (Array.isArray(b.itemIds) ? b.itemIds : [])),
            itemIds,
            `live_stats.${cid}.builds.itemIds`,
          );
        }
      }
      if (hasChampions && Array.isArray(entry.supportUnits)) {
        assertAllIdsInCatalog(
          (entry.supportUnits as unknown[]).filter(isPlainRecord).map((u) => u.championId),
          champIds,
          `live_stats.${cid}.supportUnits`,
        );
      }
      if (expectedSet !== null && typeof entry.teamCode === 'string') {
        const match = TEAM_CODE_SET_RE.exec(entry.teamCode);
        if (match && Number(match[1]) !== expectedSet) {
          throw new Error(
            `即時陣容 teamCode 棋組不符（${cid} 為 TFTSet${match[1]}，預期 TFTSet${expectedSet}）`,
          );
        }
      }
    }
  }

  // 6. Validate visual fingerprints keys against target catalog
  if (fingerprints) {
    if (hasChampions && isPlainRecord(fingerprints.champions)) {
      assertAllIdsInCatalog(Object.keys(fingerprints.champions), champIds, 'fingerprints.champions');
    }
    if (hasItems && isPlainRecord(fingerprints.items)) {
      assertAllIdsInCatalog(Object.keys(fingerprints.items), itemIds, 'fingerprints.items');
    }
    if (hasAugments && isPlainRecord(fingerprints.augments)) {
      assertAllIdsInCatalog(Object.keys(fingerprints.augments), augmentIds, 'fingerprints.augments');
    }
  }
}

export function validatePackDir(dir: string): ValidatedPackDirResult {
  const manifestPath = path.join(dir, 'current.json');
  const raw = fs.readFileSync(manifestPath, 'utf-8');
  const validated = parsePackManifest(raw);
  const resolvedRoot = path.resolve(dir);
  const fileBuffers: Record<string, Buffer> = {};
  const parsedDocs: Partial<Record<PackFileField, unknown>> = {};

  for (const [field] of PACK_FIELDS) {
    const filename = validated.files[field];
    if (!filename) continue;
    const filePath = path.resolve(dir, filename);
    if (path.dirname(filePath) !== resolvedRoot) {
      throw new Error(`不安全的資料包路徑：${filename}`);
    }
    const buf = fs.readFileSync(filePath);
    verifyPackFileBytes(validated, filename, buf);
    parsedDocs[field] = JSON.parse(buf.toString('utf-8'));
    fileBuffers[filename] = buf;
  }

  validatePackConsistency(validated, parsedDocs);
  return { validated, fileBuffers };
}

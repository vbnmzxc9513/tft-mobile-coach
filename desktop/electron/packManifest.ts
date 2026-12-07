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

export function validatePackDir(dir: string): ValidatedPackDirResult {
  const manifestPath = path.join(dir, 'current.json');
  const raw = fs.readFileSync(manifestPath, 'utf-8');
  const validated = parsePackManifest(raw);
  const resolvedRoot = path.resolve(dir);
  const fileBuffers: Record<string, Buffer> = {};

  for (const filename of listValidatedPackFiles(validated)) {
    const filePath = path.resolve(dir, filename);
    if (path.dirname(filePath) !== resolvedRoot) {
      throw new Error(`不安全的資料包路徑：${filename}`);
    }
    const buf = fs.readFileSync(filePath);
    verifyPackFileBytes(validated, filename, buf);
    JSON.parse(buf.toString('utf-8'));
    fileBuffers[filename] = buf;
  }

  return { validated, fileBuffers };
}

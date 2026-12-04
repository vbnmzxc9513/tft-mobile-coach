import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface S19Bundle {
  current: Record<string, unknown>;
  catalog: {
    set: number;
    patch: string;
    title_zh_tw: string;
    counts: Record<string, unknown>;
    champions: Array<{
      id: string;
      name: string;
      cost: number;
      tier: number;
      icon: string;
      splash: string;
      unlockable: boolean;
      unlock?: {
        required_level: number;
        requires_post_combat: boolean;
        field_in_combat: boolean;
        conditions: Array<{ name: string; description: string; required_value: number }>;
      };
    }>;
    traits: Array<{ id: string; name: string; unique: boolean; image: string }>;
    components: Array<{ id: string; name: string; short_name: string; image: string }>;
    craftable_items: Array<{
      id: string;
      name: string;
      components: string[];
      component_names: string[];
      image: string;
    }>;
    items: Array<{ id: string; name: string; image: string }>;
    augments: Array<{ id: string; name: string; description: string; image: string }>;
    encounters: Array<{ id: string; name: string }>;
  };
  rules: Record<string, unknown>;
  comps: {
    set: number;
    patch: string;
    note: string;
    comps: Array<Record<string, unknown>>;
  };
}

export interface VisualFingerprints {
  set: number;
  patch: string;
  dims: {
    champions: [number, number];
    augments: [number, number];
    items: [number, number];
  };
  champions: Record<string, number[]>;
  augments: Record<string, number[]>;
  items: Record<string, number[]>;
}

export function resolveS19Dir(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'S19'),
    path.resolve(app.getAppPath(), '..', 'S19'),
    path.resolve(__dirname, '..', '..', 'S19'),
    path.resolve(process.cwd(), '..', 'S19'),
    path.resolve(process.cwd(), 'S19'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'current.json'))) {
      return dir;
    }
  }
  throw new Error(`Unable to locate S19/current.json. Checked: ${candidates.join(', ')}`);
}

let cachedBundle: S19Bundle | null = null;
let cachedFingerprints: VisualFingerprints | null = null;

export function loadS19Bundle(): S19Bundle {
  if (cachedBundle) return cachedBundle;
  const s19Dir = resolveS19Dir();
  const current = JSON.parse(fs.readFileSync(path.join(s19Dir, 'current.json'), 'utf-8')) as {
    rules: string;
    catalog: string;
    comps: string;
  };
  const catalog = JSON.parse(fs.readFileSync(path.join(s19Dir, current.catalog), 'utf-8'));
  const rules = JSON.parse(fs.readFileSync(path.join(s19Dir, current.rules), 'utf-8'));
  const comps = JSON.parse(fs.readFileSync(path.join(s19Dir, current.comps), 'utf-8'));
  cachedBundle = { current, catalog, rules, comps };
  return cachedBundle;
}

export function loadFingerprints(): VisualFingerprints | null {
  if (cachedFingerprints) return cachedFingerprints;
  const s19Dir = resolveS19Dir();
  const fpPath = path.join(s19Dir, '19.1-fingerprints.json');
  if (!fs.existsSync(fpPath)) return null;
  cachedFingerprints = JSON.parse(fs.readFileSync(fpPath, 'utf-8')) as VisualFingerprints;
  return cachedFingerprints;
}

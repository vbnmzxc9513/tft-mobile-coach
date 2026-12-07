import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildMigrationReport,
  formatMigrationReport,
} from './check-set-migration.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(__dirname, 'check-set-migration.mjs');

const s18ManifestPath = path.join(repoRoot, 'S18', 'current.json');
const s19ManifestPath = path.join(repoRoot, 'S19', 'current.json');
const s19Current = JSON.parse(fs.readFileSync(s19ManifestPath, 'utf-8'));
const s19Rules = JSON.parse(fs.readFileSync(path.join(repoRoot, 'S19', s19Current.rules), 'utf-8'));
const s19Comps = JSON.parse(fs.readFileSync(path.join(repoRoot, 'S19', s19Current.comps), 'utf-8'));
const s19Catalog = JSON.parse(fs.readFileSync(path.join(repoRoot, 'S19', s19Current.catalog), 'utf-8'));

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeSignedPack(dir, {
  set = 20,
  patch = '20.1',
  livePatch = '20.1',
  updatedAt = '2027-03-01T10:00:00Z',
  catalog,
  rules,
  comps,
  liveStats,
  fingerprints,
  manifestOverrides = {},
}) {
  fs.mkdirSync(dir, { recursive: true });
  const fileDocs = {
    [`${patch}-catalog.json`]: catalog,
    [`${patch}-rules.json`]: rules,
    [`${patch}-comps.json`]: comps,
    [`${patch}-live-stats.json`]: liveStats,
    [`${patch}-fingerprints.json`]: fingerprints,
  };
  const sha256 = {};
  for (const [name, doc] of Object.entries(fileDocs)) {
    if (!doc) continue;
    const raw = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`, 'utf-8');
    fs.writeFileSync(path.join(dir, name), raw);
    sha256[name] = sha256Buffer(raw);
  }
  const manifest = {
    set,
    set_code: `TFTSet${set}`,
    lolchess_season: `set${set}`,
    metatft_lookup: `TFTSet${set}_latest_zh_tw.json`,
    title_zh_tw: `Set ${set} 測試賽季`,
    patch,
    live_patch: livePatch,
    data_dragon_build: '17.1.1',
    pack_version: `${patch}-17.1.1-20270301-1000`,
    checked_on: updatedAt.slice(0, 10),
    updated_at: updatedAt,
    catalog: `${patch}-catalog.json`,
    rules: `${patch}-rules.json`,
    comps: `${patch}-comps.json`,
    live_stats: `${patch}-live-stats.json`,
    fingerprints: `${patch}-fingerprints.json`,
    sha256,
    ...manifestOverrides,
  };
  fs.writeFileSync(path.join(dir, 'current.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  return path.join(dir, 'current.json');
}

function makeCleanSet20Docs() {
  const catalog = {
    set: 20,
    patch: '20.1',
    title_zh_tw: 'Set 20 測試賽季',
    data_dragon_build: '17.1.1',
    champions: [
      { id: 'TFT20_Galio', name: '加里歐', cost: 2, tier: 2, unlockable: false },
      { id: 'TFT20_Braum', name: '布郎姆', cost: 2, tier: 2, unlockable: false },
      { id: 'TFT20_Sentinel', name: '哨兵', cost: 2, tier: 2, unlockable: false },
      {
        id: 'TFT20_Vex',
        name: '薇可絲',
        cost: 3,
        tier: 3,
        unlockable: true,
        unlock: {
          required_level: 5,
          conditions: [{ name: 'TFT20_Vex_Quest', description: '階段3選秀前完成任務', required_value: 3 }],
        },
      },
      {
        id: 'TFT20_Kayn_Shadow',
        name: '慨影',
        cost: 4,
        tier: 4,
        unlockable: true,
        unlock: { required_level: 7, conditions: [{ name: 'TFT20_Kayn_S', description: '暗影型態', required_value: 1 }] },
      },
      {
        id: 'TFT20_Kayn_Rhaast',
        name: '慨影',
        cost: 4,
        tier: 4,
        unlockable: true,
        unlock: { required_level: 7, conditions: [{ name: 'TFT20_Kayn_R', description: '拉亞斯特型態', required_value: 1 }] },
      },
    ],
    traits: [
      { id: 'TFT20_Bastion', name: '堡壘衛士', unique: false },
      { id: 'TFT20_Arcanist', name: '奧術師', unique: false },
    ],
    components: [
      { id: 'TFT20_Component_Rod', name: '巨型魔棒', short_name: '魔棒' },
      { id: 'TFT20_Component_Gloves', name: '拳套', short_name: '拳套' },
    ],
    craftable_items: [
      {
        id: 'TFT20_JeweledGauntlet',
        name: '寶石手套',
        components: ['TFT20_Component_Rod', 'TFT20_Component_Gloves'],
        component_names: ['魔棒', '拳套'],
      },
    ],
    items: [
      { id: 'TFT20_Component_Rod', name: '巨型魔棒' },
      { id: 'TFT20_Component_Gloves', name: '拳套' },
      { id: 'TFT20_JeweledGauntlet', name: '寶石手套' },
      { id: 'TFT20_HandOfJustice', name: '正義手套' },
      { id: 'TFT20_WarmogsArmor', name: '好戰者鎧甲' },
      { id: 'TFT20_BastionEmblem', name: '堡壘衛士徽章' },
      { id: 'TFT20_Artifact_LichBane', name: '巫妖之禍' },
    ],
    augments: [
      { id: 'TFT20_Galio_HeroAugment', name: '正義巨像', description: '英雄強化' },
      { id: 'TFT20_BastionCrown', name: '堡壘之冠', description: '獲得一個堡壘徽章' },
    ],
  };

  const rules = {
    set: 20,
    patch: '20.1',
    experience: {
      xp_to_next_level: { '1': 2, '2': 2, '3': 6, '4': 10, '5': 20, '6': 36, '7': 68, '8': 76, '9': 76 },
    },
    shop: {
      cost_order: [1, 2, 3, 4, 5],
      slot_odds_percent_by_level: {
        '6': [28, 42, 24, 6, 0],
        '7': [18, 28, 38, 14, 2],
        '8': [15, 20, 32, 30, 3],
      },
      pool_copies_per_champion: { '1': 30, '2': 25, '3': 18, '4': 10, '5': 9 },
    },
    hero_carry_strategies: [
      {
        strategy_id: 'set20.galio.hero-carry',
        champion_id: 'TFT20_Galio',
        activation_level: 6,
        required_augment_id: 'TFT20_Galio_HeroAugment',
        companion_id: 'TFT20_Sentinel',
        offensive_item_ids: ['TFT20_JeweledGauntlet', 'TFT20_HandOfJustice'],
      },
    ],
    unlock_rules: {
      deadlines: [
        {
          champion_id: 'TFT20_Vex',
          condition_name: 'TFT20_Vex_Quest',
          before_round: '3-4',
          label_zh_tw: '階段3選秀前',
          reminder_zh_tw: '階段3選秀前完成任務；請人工記錄進度',
        },
      ],
      exclusive_pairs: [
        {
          champion_ids: ['TFT20_Kayn_Shadow', 'TFT20_Kayn_Rhaast'],
          display_prefixes: { TFT20_Kayn_Shadow: '暗影 ', TFT20_Kayn_Rhaast: '紅凱 ' },
        },
      ],
    },
    comp_variants: [
      {
        strategy_id: 'set20.galio.emblem-variant',
        applicable_set: 20,
        holder_champion_ids: ['TFT20_Braum'],
        emblem_ids: ['TFT20_BastionEmblem'],
        artifact_ids: ['TFT20_Artifact_LichBane'],
        required_augment_ids: ['TFT20_BastionCrown'],
      },
    ],
  };

  const comps = {
    set: 20,
    patch: '20.1',
    note: 'Set 20 guides',
    comps: [
      {
        id: 's20_galio_reroll',
        name: 'S20 正義巨像',
        key_components: ['TFT20_Component_Rod', 'TFT20_Component_Gloves'],
        core_units: ['TFT20_Galio', 'TFT20_Braum', 'TFT20_Vex'],
        unlock_targets: ['TFT20_Vex'],
        carries: [{ champion_id: 'TFT20_Galio', role: '主C', bis_items: ['寶石手套'] }],
        tanks: [{ champion_id: 'TFT20_Braum', role: '主坦', bis_items: ['好戰者鎧甲'] }],
        recommended_augments: ['正義巨像'],
        team_code: '02000000000000000000000000000000TFTSet20',
      },
    ],
  };

  const liveStats = {
    set: 20,
    patch: '20.1',
    updatedAt: '2027-03-01T10:00:00Z',
    totalBoardsAnalyzed: 5000,
    champions: { TFT20_Galio: { id: 'TFT20_Galio', name: '加里歐' } },
    items: { TFT20_JeweledGauntlet: { id: 'TFT20_JeweledGauntlet', name: '寶石手套' } },
    traits: {},
    augments: { TFT20_Galio_HeroAugment: { id: 'TFT20_Galio_HeroAugment', name: '正義巨像' } },
    teamPlannerCodes: { TFT20_Galio: '101' },
    liveComps: [
      {
        id: 'cluster_s20_1',
        name: 'S20 正義巨像',
        teamCode: '02101000000000000000000000000000TFTSet20',
        units: ['TFT20_Galio', 'TFT20_Braum', 'TFT20_Sentinel'],
        keyComponents: ['TFT20_Component_Rod'],
        builds: [
          { championId: 'TFT20_Galio', itemIds: ['TFT20_JeweledGauntlet', 'TFT20_HandOfJustice'] },
        ],
        supportUnits: [{ championId: 'TFT20_Braum' }],
      },
    ],
  };

  const fingerprints = {
    set: 20,
    patch: '20.1',
    dims: { champions: [1, 1], augments: [1, 1], items: [1, 1] },
    champions: { TFT20_Galio: [1, 2, 3] },
    augments: { TFT20_Galio_HeroAugment: [1, 2, 3] },
    items: { TFT20_JeweledGauntlet: [1, 2, 3] },
  };

  return { catalog, rules, comps, liveStats, fingerprints };
}

test('S18 -> S19 real data pack diff generates accurate catalog/rules diff and passes audit', () => {
  const report = buildMigrationReport({ fromPath: s18ManifestPath, toPath: s19ManifestPath });
  assert.equal(report.ok, true);
  assert.equal(report.diff.summary.isCrossSet, true);
  assert.equal(report.diff.summary.from.set, 18);
  assert.equal(report.diff.summary.to.set, 19);
  assert.equal(report.diff.catalogDiff.champions.fromCount, 65);
  assert.equal(report.diff.catalogDiff.champions.toCount, 94);
  assert.equal(report.diff.catalogDiff.champions.addedCount, 94);
  assert.equal(report.diff.catalogDiff.champions.removedCount, 65);
  assert.equal(report.diff.catalogDiff.champions.toUnlockableCount, 32);
  assert.ok(report.diff.catalogDiff.items.addedCount > 0);
  assert.ok(report.diff.catalogDiff.augments.addedCount > 0);

  const lv7XpDiff = report.diff.rulesDiff.xpToNextLevel.find((entry) => entry.level === '7');
  assert.deepEqual(lv7XpDiff, { level: '7', from: 56, to: 60, delta: 4 });
  const cost7Pool = report.diff.rulesDiff.poolCopiesPerChampion.find((entry) => entry.cost === '7');
  assert.deepEqual(cost7Pool, { cost: '7', from: null, to: 9, delta: null });

  const formatted = formatMigrationReport(report);
  assert.match(formatted, /Set 18 \(18\.7\) -> Set 19 \(19\.1/);
  assert.match(formatted, /Lv7: 56 -> 60 \(\+4\)/);
  assert.match(formatted, /PASS: Set 19/);
});

test('CLI passes with exit code 0 on a clean S19 -> S20 migration and writes JSON report', (context) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-mig-clean-'));
  context.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const s20Dir = path.join(tmpDir, 'S20');
  const outFile = path.join(tmpDir, 'report.json');
  writeSignedPack(s20Dir, makeCleanSet20Docs());

  const stdout = execFileSync(
    process.execPath,
    [cliPath, '--from', s19ManifestPath, '--to', s20Dir, '--json', '--output', outFile],
    { encoding: 'utf-8' },
  );
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.equal(report.audit.errorCount, 0);
  assert.equal(report.diff.summary.isCrossSet, true);
  assert.equal(report.diff.summary.from.set, 19);
  assert.equal(report.diff.summary.to.set, 20);
  assert.deepEqual(
    report.diff.rulesDiff.xpToNextLevel.find((x) => x.level === '7'),
    { level: '7', from: 60, to: 68, delta: 8 },
  );
  assert.ok(report.diff.rulesDiff.shopOddsByLevel.some((x) => x.level === '7'));
  assert.deepEqual(JSON.parse(fs.readFileSync(outFile, 'utf-8')), report);
});

test('CLI flags stale S19 hero_carry_strategies, unlock_rules, comp guides, variants, live_stats, and fingerprints on S20 with non-zero exit', (context) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-mig-stale-'));
  context.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const s19Hero = s19Rules.hero_carry_strategies[0];
  const s19Deadline = s19Rules.unlock_rules.deadlines[0];
  const s19Pair = s19Rules.unlock_rules.exclusive_pairs[0];
  const s19Guide = s19Comps.comps[0];
  const s19Champ = s19Catalog.champions[0].id;
  const s19Augment = s19Catalog.augments[0].id;

  const scenarios = [
    {
      name: 'stale hero_carry_strategies copied from S19',
      mutate: (docs) => {
        docs.rules.hero_carry_strategies = [s19Hero];
      },
      expectedCategory: 'hero_carry_strategies',
      expectedCarryOverSet: 19,
    },
    {
      name: 'stale unlock_rules copied from S19',
      mutate: (docs) => {
        docs.rules.unlock_rules = { deadlines: [s19Deadline], exclusive_pairs: [s19Pair] };
      },
      expectedCategory: 'unlock_rules',
      expectedCarryOverSet: 19,
    },
    {
      name: 'stale manual comp guide core_units/unlock_targets/team_code from S19',
      mutate: (docs) => {
        docs.comps.comps = [s19Guide];
      },
      expectedCategory: 'manual_comp_guides',
      expectedCarryOverSet: 19,
    },
    {
      name: 'stale variant strategy referencing missing champion/item/augment IDs',
      mutate: (docs) => {
        docs.rules.comp_variants = [
          {
            strategy_id: 'set19.stale.variant',
            applicable_set: 19,
            holder_champion_ids: [s19Champ],
            emblem_ids: ['TFT19_MissingEmblem'],
            required_augment_ids: [s19Augment],
          },
        ];
      },
      expectedCategory: 'variant_strategies',
      expectedCarryOverSet: 19,
    },
    {
      name: 'rules.json set header still set to 19 inside a Set 20 pack',
      mutate: (docs) => {
        docs.rules.set = 19;
      },
      expectedCategory: 'pack_metadata',
      expectedCarryOverSet: 19,
    },
    {
      name: 'live_stats carrying over S19 champion and TFTSet19 teamCode',
      mutate: (docs) => {
        docs.liveStats.liveComps[0].units.push(s19Champ);
        docs.liveStats.liveComps[0].teamCode = '02101000000000000000000000000000TFTSet19';
      },
      expectedCategory: 'live_stats',
      expectedCarryOverSet: 19,
    },
    {
      name: 'fingerprints carrying over S19 champion key',
      mutate: (docs) => {
        docs.fingerprints.champions[s19Champ] = [0, 0, 0];
      },
      expectedCategory: 'fingerprints',
      expectedCarryOverSet: 19,
    },
  ];

  for (const [idx, scenario] of scenarios.entries()) {
    const dir = path.join(tmpDir, `case-${idx}`);
    const docs = makeCleanSet20Docs();
    scenario.mutate(docs);
    writeSignedPack(dir, docs);

    const run = spawnSync(
      process.execPath,
      [cliPath, '--from', s19ManifestPath, '--to', dir, '--json'],
      { encoding: 'utf-8' },
    );
    assert.equal(run.status, 1, `expected exit code 1 for: ${scenario.name}`);
    const report = JSON.parse(run.stdout);
    assert.equal(report.ok, false, `expected report.ok=false for: ${scenario.name}`);
    const matching = report.audit.errors.filter((err) => err.category === scenario.expectedCategory);
    assert.ok(matching.length > 0, `expected error in ${scenario.expectedCategory} for: ${scenario.name}`);
    assert.ok(
      matching.some((err) => err.carriedOverFromSet === scenario.expectedCarryOverSet),
      `expected carriedOverFromSet=${scenario.expectedCarryOverSet} for: ${scenario.name}`,
    );
  }
});

test('CLI rejects cross-set downgrade (S19 -> S18) with non-zero exit', () => {
  const run = spawnSync(
    process.execPath,
    [cliPath, '--from', s19ManifestPath, '--to', s18ManifestPath, '--json'],
    { encoding: 'utf-8' },
  );
  assert.equal(run.status, 1);
  const report = JSON.parse(run.stdout);
  assert.equal(report.ok, false);
  assert.equal(report.diff.summary.isSetDowngrade, true);
  assert.ok(report.audit.errors.some((err) => err.category === 'pack_metadata' && /downgrade/i.test(err.message)));
});

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildSync } = require('esbuild');
const { loadSource } = require('./load-source.cjs');

const { getHeroCarryStrategies, getStableStrategyId, withCompStrategy } = loadSource('shared/compStrategy.ts');
const { evaluateCompEligibility, getStrategyAugmentIds } = loadSource('src/lib/strategy.ts');
const { emptyMatchUnlocks, getUnlockRulesForSet, getUnlockUnitName, recordManualUnlock, resolveUnlockTasks } =
  loadSource('src/lib/unlockState.ts');

const s19Current = require('../../S19/current.json');
const s19Catalog = require(`../../S19/${s19Current.catalog}`);
const s19Rules = require(`../../S19/${s19Current.rules}`);
const s19Comps = require(`../../S19/${s19Current.comps}`);

const [{ text: electronBundleCode }] = buildSync({
  stdin: {
    contents: `
      export * from './electron/packManifest';
      export {
        clearS19Cache,
        getActiveDataPackStatus,
        getHotDataPackDir,
        getPreviousDataPackDir,
        loadFingerprints,
        loadS19Bundle,
      } from './electron/s19Data';
      export { checkAndUpdateDataPack } from './electron/dataPackService';
      export { clearLiveStatsCache, loadLiveStats, refreshLiveStats } from './electron/liveStatsService';
    `,
    resolveDir: path.join(__dirname, '..'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  write: false,
}).outputFiles;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeRichPack({
  set,
  patch,
  livePatch = patch,
  updatedAt,
  catalog,
  rules,
  comps,
  liveStats,
  fingerprints,
}) {
  const docs = {
    catalog: { name: `${patch}-catalog.json`, data: catalog },
    rules: { name: `${patch}-rules.json`, data: rules },
    comps: { name: `${patch}-comps.json`, data: comps },
    live_stats: { name: `${patch}-live-stats.json`, data: liveStats },
    fingerprints: { name: `${patch}-fingerprints.json`, data: fingerprints },
  };
  const files = {};
  const hashes = {};
  const manifest = {
    set,
    set_code: `TFTSet${set}`,
    lolchess_season: `set${set}`,
    metatft_lookup: `TFTSet${set}_latest_zh_tw.json`,
    title_zh_tw: `Set ${set} (${patch})`,
    patch,
    live_patch: livePatch,
    data_dragon_build: `${set}.0.1`,
    pack_version: `${patch}-${updatedAt.slice(0, 10)}`,
    checked_on: updatedAt.slice(0, 10),
    updated_at: updatedAt,
    sha256: hashes,
  };
  for (const [field, entry] of Object.entries(docs)) {
    const bytes = Buffer.from(JSON.stringify(entry.data), 'utf-8');
    manifest[field] = entry.name;
    files[entry.name] = bytes;
    hashes[entry.name] = sha256(bytes);
  }
  return {
    manifest,
    files,
    manifestBytes() {
      return Buffer.from(JSON.stringify(this.manifest), 'utf-8');
    },
    writeToDir(dir) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'current.json'), this.manifestBytes());
      for (const [name, buf] of Object.entries(this.files)) {
        fs.writeFileSync(path.join(dir, name), buf);
      }
    },
  };
}

function makeSetPackFixture(set, patch, updatedAt, overrides = {}) {
  const champCarry = `TFT${set}_Carry`;
  const champTank = `TFT${set}_Tank`;
  const champUnlock = `TFT${set}_Unlock`;
  const itemA = `TFT${set}_ItemA`;
  const itemB = `TFT${set}_ItemB`;
  const compRod = `TFT${set}_CompRod`;
  const augHero = `TFT${set}_Carry_HeroAugment`;

  const catalog = overrides.catalog ?? {
    set,
    patch,
    title_zh_tw: `Set ${set}`,
    data_dragon_build: `${set}.0.1`,
    counts: {},
    champions: [
      { id: champCarry, name: `主C-${set}`, cost: 2, tier: 2, icon: '', splash: '', unlockable: false },
      { id: champTank, name: `主坦-${set}`, cost: 2, tier: 2, icon: '', splash: '', unlockable: false },
      {
        id: champUnlock,
        name: `解鎖-${set}`,
        cost: 3,
        tier: 3,
        icon: '',
        splash: '',
        unlockable: true,
        unlock: { required_level: 5, conditions: [{ name: `TFT${set}_Quest`, description: '任務', required_value: 2 }] },
      },
    ],
    traits: [{ id: `TFT${set}_Trait`, name: `羈絆-${set}`, unique: false, image: '' }],
    components: [{ id: compRod, name: '魔棒', short_name: '魔棒', image: '' }],
    craftable_items: [{ id: itemA, name: `裝備A-${set}`, components: [compRod, compRod], component_names: ['魔棒', '魔棒'], image: '' }],
    items: [
      { id: compRod, name: '魔棒', image: '' },
      { id: itemA, name: `裝備A-${set}`, image: '' },
      { id: itemB, name: `裝備B-${set}`, image: '' },
    ],
    augments: [{ id: augHero, name: `英雄強化-${set}`, description: '', image: '' }],
    encounters: [],
  };

  const rules = overrides.rules ?? {
    set,
    patch,
    experience: { xp_to_next_level: { '7': set === 20 ? 68 : 60 } },
    shop: { cost_order: [1, 2, 3, 4, 5], slot_odds_percent_by_level: { '6': [30, 40, 25, 5, 0], '7': [19, 30, 40, 10, 1] } },
    hero_carry_strategies: [
      {
        strategy_id: `set${set}.carry.hero-carry`,
        champion_id: champCarry,
        activation_level: 6,
        required_augment_id: augHero,
        offensive_item_ids: [itemA, itemB],
      },
    ],
    unlock_rules: {
      deadlines: [
        {
          champion_id: champUnlock,
          condition_name: `TFT${set}_Quest`,
          before_round: '3-4',
          label_zh_tw: '階段3選秀前',
          reminder_zh_tw: '請記錄進度',
        },
      ],
      exclusive_pairs: [],
    },
  };

  const comps = overrides.comps ?? {
    set,
    patch,
    note: '',
    comps: [
      {
        id: `set${set}_guide`,
        name: `Set ${set} 攻略`,
        key_components: [compRod],
        core_units: [champCarry, champTank, champUnlock],
        unlock_targets: [champUnlock],
        carries: [{ champion_id: champCarry, role: '主C', bis_items: [`裝備A-${set}`] }],
        tanks: [{ champion_id: champTank, role: '主坦', bis_items: [] }],
        team_code: `02000000000000000000000000000000TFTSet${set}`,
      },
    ],
  };

  const liveStats = overrides.liveStats ?? {
    set,
    patch,
    updatedAt,
    totalBoardsAnalyzed: set * 1000,
    sources: { rankedStats: 'test', zhTwMetadata: 'test', augmentStatsNote: 'test' },
    teamPlannerCodes: { [champCarry]: `${set}01` },
    champions: { [champCarry]: { id: champCarry, name: `主C-${set}` } },
    items: { [itemA]: { id: itemA, name: `裝備A-${set}` } },
    traits: {},
    augments: { [augHero]: { id: augHero, name: `英雄強化-${set}`, desc: '', rarity: 2, rarityLabel: '金色', isRound21: true, imageUrl: '', editorialTier: null } },
    liveComps: [
      {
        id: `cluster_set${set}_1`,
        name: `Set ${set} 陣容`,
        levelling: 'Reroll 6',
        teamCode: `02${set}01000000000000000000000000000TFTSet${set}`,
        activationLevel: 6,
        maxViableLevel: 6,
        activationLabel: '6等啟動',
        activationStage: '3-2',
        howToPlay: { early: '', spike: '', late: '', missed: '' },
        keyComponents: [compRod],
        units: [champCarry, champTank],
        unitNames: [`主C-${set}`, `主坦-${set}`],
        builds: [{ championId: champCarry, championName: `主C-${set}`, cost: 2, roleLabel: '核心主C', itemIds: [itemA, itemB], items: [`裝備A-${set}`, `裝備B-${set}`], avgPlace: 3.9 }],
        supportUnits: [{ championId: champTank, name: `主坦-${set}`, cost: 2, unlockable: false }],
        games: 5000,
        avgPlace: 3.9,
        winRate: 18,
        top4Rate: 58,
        pickRate: 5,
        tier: 'S',
      },
    ],
  };

  const fingerprints = overrides.fingerprints ?? {
    set,
    patch,
    dims: { champions: [1, 1], augments: [1, 1], items: [1, 1] },
    champions: { [champCarry]: [1, 2, 3] },
    augments: { [augHero]: [1, 2, 3] },
    items: { [itemA]: [1, 2, 3] },
  };

  return makeRichPack({
    set,
    patch,
    updatedAt,
    catalog,
    rules,
    comps,
    liveStats,
    fingerprints,
  });
}

function createRuntimeEnv(context, bundledFixture) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-set-migration-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'user-data');
  const bundledDir = path.join(root, 'S19');
  fs.mkdirSync(userData, { recursive: true });
  bundledFixture.writeToDir(bundledDir);

  const electron = {
    app: {
      getPath: () => userData,
      getAppPath: () => path.join(root, 'desktop'),
    },
  };
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', '__dirname', electronBundleCode)(
    mod,
    mod.exports,
    (name) => (name === 'electron' ? electron : require(name)),
    __dirname,
  );
  return { ...mod.exports, root, userData, bundledDir };
}

function mockPackServer(context, remoteFixture) {
  context.mock.method(globalThis, 'fetch', async (url) => {
    const pathname = new URL(url).pathname.replace(/^\/+/, '');
    const bytes = pathname === 'current.json' ? remoteFixture.manifestBytes() : remoteFixture.files[pathname];
    if (!bytes) {
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    };
  });
}

test('runtime hero_carry_strategies refuse to inherit Set 19 or untagged rules when active set is 20', () => {
  const s19HeroRule = s19Rules.hero_carry_strategies[1];
  const heroChamp = s19Catalog.champions.find((c) => c.id === s19HeroRule.champion_id);
  assert.ok(heroChamp);
  const units = s19HeroRule.companion_id
    ? [s19HeroRule.champion_id, s19HeroRule.companion_id]
    : [s19HeroRule.champion_id];
  const sampleHeroComp = {
    id: 'deterministic_s19_hero_carry',
    activationLevel: s19HeroRule.activation_level,
    units,
    builds: [
      {
        championId: s19HeroRule.champion_id,
        cost: heroChamp.cost,
        roleLabel: '核心主坦',
        itemIds: s19HeroRule.offensive_item_ids.slice(0, 2),
      },
    ],
  };
  const champions = new Map(s19Catalog.champions.map((c) => [c.id, c]));

  // Sanity check: active on Set 19
  assert.equal(getStableStrategyId(19, sampleHeroComp, s19Rules), s19HeroRule.strategy_id);
  assert.ok(getStrategyAugmentIds(s19Rules, 19).includes(s19HeroRule.required_augment_id));
  assert.equal(evaluateCompEligibility(19, sampleHeroComp, {}, s19Rules).status, 'pending_confirmation');

  // Strict refusal on Set 20 when given Set 19 rules
  assert.deepEqual(getHeroCarryStrategies(s19Rules, 20), []);
  assert.deepEqual(getStrategyAugmentIds(s19Rules, 20), []);
  assert.equal(getStableStrategyId(20, sampleHeroComp, s19Rules), null);
  assert.equal(evaluateCompEligibility(20, sampleHeroComp, {}, s19Rules).status, 'eligible');

  // Strict refusal on Set 20 when given untagged rules (missing `set` field)
  const untaggedRules = { ...s19Rules };
  delete untaggedRules.set;
  assert.deepEqual(getHeroCarryStrategies(untaggedRules, 20), []);
  assert.equal(getStableStrategyId(20, sampleHeroComp, untaggedRules), null);
  assert.equal(evaluateCompEligibility(20, sampleHeroComp, {}, untaggedRules).status, 'eligible');

  // Defensive check: withCompStrategy does not convert hero role under mismatched set
  const rawDefensive = { ...sampleHeroComp, strategy: undefined };
  const convertedSet20 = withCompStrategy(rawDefensive, champions, 20, untaggedRules);
  assert.equal(getStableStrategyId(20, convertedSet20, untaggedRules), null);
});

test('runtime unlock_rules refuse to silently inherit Set 19 or untagged deadlines and exclusive pairs on Set 20', () => {
  const s19Deadline = s19Rules.unlock_rules.deadlines[0];
  const s19Pair = s19Rules.unlock_rules.exclusive_pairs[0];
  const [pairLeft, pairRight] = s19Pair.champion_ids;

  // Worst-case collision test: Set 20 catalog declares set: 20 and happens to contain matching IDs
  const set20CatalogWithSameIds = {
    set: 20,
    patch: '20.1',
    champions: [
      {
        id: s19Deadline.champion_id,
        name: '測試解鎖角',
        cost: 2,
        tier: 2,
        icon: '',
        splash: '',
        unlockable: true,
        unlock: { conditions: [{ name: s19Deadline.condition_name, description: 'test', required_value: 4 }] },
      },
      { id: pairLeft, name: '測試左', cost: 5, tier: 5, icon: '', splash: '', unlockable: true, unlock: { conditions: [] } },
      { id: pairRight, name: '測試右', cost: 5, tier: 5, icon: '', splash: '', unlockable: true, unlock: { conditions: [] } },
    ],
  };

  const untaggedRules = { unlock_rules: s19Rules.unlock_rules };

  for (const staleRules of [s19Rules, untaggedRules]) {
    assert.equal(getUnlockRulesForSet(staleRules, 20), undefined);
    assert.equal(getUnlockUnitName(set20CatalogWithSameIds.champions[1], staleRules, 20), '測試左');

    const missedState = recordManualUnlock(emptyMatchUnlocks, 0, s19Deadline.champion_id, 'not_unlocked', 2, '3-2');
    const resolvedDeadline = resolveUnlockTasks(missedState, set20CatalogWithSameIds, '3-2', staleRules);
    assert.equal(resolvedDeadline.tasks[s19Deadline.champion_id].blocked, false);
    assert.doesNotMatch(resolvedDeadline.tasks[s19Deadline.champion_id].reason, /已錯過/);

    const pairState = recordManualUnlock(emptyMatchUnlocks, 0, pairLeft, 'unlocked');
    const resolvedPair = resolveUnlockTasks(pairState, set20CatalogWithSameIds, '4-2', staleRules);
    assert.deepEqual(resolvedPair.exclusivePairs, []);
    assert.equal(resolvedPair.tasks[pairRight].blocked, false);
    assert.equal(resolvedPair.tasks[pairRight].status, 'unknown');
  }

  // Properly tagged Set 20 rules DO apply on Set 20
  const set20Rules = { set: 20, unlock_rules: s19Rules.unlock_rules };
  const resolvedSet20 = resolveUnlockTasks(
    recordManualUnlock(emptyMatchUnlocks, 0, pairLeft, 'unlocked'),
    set20CatalogWithSameIds,
    '4-2',
    set20Rules,
  );
  assert.equal(resolvedSet20.exclusivePairs.length, 1);
  assert.equal(resolvedSet20.tasks[pairRight].blocked, true);
});

test('hot-update rejects invalid Set 20 migrations, allows clean Set 20 migration, prevents downgrade, and rolls back cleanly on corruption', async (context) => {
  const bundled19 = makeSetPackFixture(19, '19.2', '2026-12-06T08:00:00Z');
  const hot19 = makeSetPackFixture(19, '19.3', '2026-12-07T08:00:00Z');
  const env = createRuntimeEnv(context, bundled19);

  // 1. Upgrade bundled 19.2 -> healthy hot 19.3
  mockPackServer(context, hot19);
  const res19 = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res19.status, 'updated');
  assert.equal(env.getActiveDataPackStatus().set, 19);
  assert.equal(env.getActiveDataPackStatus().patch, '19.3');

  // 2. Reject Set 20 pack with rules.set still set to 19 (even with valid SHA-256!)
  const badRulesSet20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z', {
    rules: { set: 19, patch: '20.1', hero_carry_strategies: [] },
  });
  mockPackServer(context, badRulesSet20);
  const resBadSet = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(resBadSet.status, 'error');
  assert.match(resBadSet.message, /棋組不一致/);
  assert.equal(env.getActiveDataPackStatus().set, 19);
  assert.equal(env.getActiveDataPackStatus().patch, '19.3');
  assert.equal(fs.readdirSync(env.userData).filter((n) => n.startsWith('data-pack-staging')).length, 0);

  // 3. Reject Set 20 pack silently carrying over S19 hero_carry_strategies (broken cross-set IDs)
  const staleHeroSet20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z', {
    rules: {
      set: 20,
      patch: '20.1',
      hero_carry_strategies: s19Rules.hero_carry_strategies,
    },
  });
  mockPackServer(context, staleHeroSet20);
  const resStaleHero = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(resStaleHero.status, 'error');
  assert.match(resStaleHero.message, /無效 ID/);
  assert.equal(env.getActiveDataPackStatus().set, 19);
  assert.equal(env.getActiveDataPackStatus().patch, '19.3');

  // 4. Reject Set 20 pack carrying over S19 unlock_rules
  const staleUnlockSet20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z', {
    rules: {
      set: 20,
      patch: '20.1',
      hero_carry_strategies: [],
      unlock_rules: s19Rules.unlock_rules,
    },
  });
  mockPackServer(context, staleUnlockSet20);
  const resStaleUnlock = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(resStaleUnlock.status, 'error');
  assert.match(resStaleUnlock.message, /無效 ID/);
  assert.equal(env.getActiveDataPackStatus().patch, '19.3');

  // 5. Reject Set 20 pack carrying over S19 comp guides (core_units / TFTSet19 team_code)
  const staleCompsSet20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z', {
    comps: { set: 20, patch: '20.1', note: '', comps: s19Comps.comps },
  });
  mockPackServer(context, staleCompsSet20);
  const resStaleComps = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(resStaleComps.status, 'error');
  assert.equal(env.getActiveDataPackStatus().patch, '19.3');

  // 6. Clean Set 20 pack succeeds and activates Set 20 without leaking S19 cache
  const cleanSet20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z');
  mockPackServer(context, cleanSet20);
  const res20 = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res20.status, 'updated');
  assert.equal(res20.pack.set, 20);
  assert.equal(res20.pack.patch, '20.1');
  assert.equal(env.loadS19Bundle().current.set, 20);
  assert.equal(env.loadFingerprints().set, 20);
  assert.equal(env.loadLiveStats().set, 20);

  // 7. Refuse remote set downgrade (Set 19 served with a LATER timestamp while Set 20 is active)
  const laterSet19 = makeSetPackFixture(19, '19.9', '2027-03-05T08:00:00Z');
  mockPackServer(context, laterSet19);
  const resDowngrade = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(resDowngrade.status, 'error');
  assert.match(resDowngrade.message, /降級/);
  assert.equal(env.getActiveDataPackStatus().set, 20);
  assert.equal(env.getActiveDataPackStatus().patch, '20.1');

  // 8. Corrupt active Set 20 hot pack on disk -> clean rollback to last known good bundled pack (no file mixing)
  const hotDir = env.getHotDataPackDir();
  badRulesSet20.writeToDir(hotDir);
  env.clearS19Cache();
  env.clearLiveStatsCache();
  const rolledBackStatus = env.getActiveDataPackStatus();
  assert.equal(rolledBackStatus.source, 'bundled');
  assert.equal(rolledBackStatus.set, 19);
  assert.equal(rolledBackStatus.patch, '19.2');
  assert.match(rolledBackStatus.hotPackError, /棋組不一致/);
  assert.equal(env.loadS19Bundle().catalog.set, 19);
  assert.equal(env.loadFingerprints().set, 19);
  assert.equal(env.loadLiveStats().set, 19);
});

test('bundled Set 20 app ignores leftover Set 19 hot pack even if Set 19 has a newer timestamp', (context) => {
  const bundled20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z');
  const staleHot19 = makeSetPackFixture(19, '19.9', '2027-03-10T08:00:00Z');
  const env = createRuntimeEnv(context, bundled20);
  staleHot19.writeToDir(env.getHotDataPackDir());
  env.clearS19Cache();

  const status = env.getActiveDataPackStatus();
  assert.equal(status.source, 'bundled');
  assert.equal(status.set, 20);
  assert.equal(status.patch, '20.1');
  assert.equal(status.hotPackError, undefined);
});

test('Set 19 live-stats disk cache cannot leak into Set 20 loadLiveStats or refreshLiveStats', async (context) => {
  const bundled19 = makeSetPackFixture(19, '19.2', '2026-12-06T08:00:00Z');
  const cleanSet20 = makeSetPackFixture(20, '20.1', '2027-03-01T08:00:00Z');
  const env = createRuntimeEnv(context, bundled19);

  // Seed a Set 19 live-stats cache on disk
  const s19CachePath = path.join(env.userData, 'tft-set19-live-stats-cache-v3.json');
  fs.writeFileSync(
    s19CachePath,
    JSON.stringify({
      set: 19,
      patch: '19.2',
      updatedAt: '2099-01-01T00:00:00Z',
      totalBoardsAnalyzed: 99999,
      teamPlannerCodes: { TFT19_Carry: '999' },
      champions: {},
      items: {},
      traits: {},
      augments: { TFT19_OldAug: { id: 'TFT19_OldAug', name: '舊增幅' } },
      liveComps: [{ id: 'old', teamCode: '02999000000000000000000000000000TFTSet19', activationLevel: 8 }],
    }),
    'utf-8',
  );
  assert.equal(env.loadLiveStats().totalBoardsAnalyzed, 99999);

  // Hot-update to Set 20 -> must NOT load Set 19 cache
  mockPackServer(context, cleanSet20);
  const res = await env.checkAndUpdateDataPack({ baseUrlOverride: 'https://pack.example.test' });
  assert.equal(res.status, 'updated');
  const s20Stats = env.loadLiveStats();
  assert.equal(s20Stats.set, 20);
  assert.equal(s20Stats.totalBoardsAnalyzed, 20000);
  assert.equal(s20Stats.augments.TFT19_OldAug, undefined);
});

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildSync } = require('esbuild');

const [{ text: services }] = buildSync({
  stdin: {
    contents: `
      export { loadLiveStats, refreshLiveStats } from './electron/liveStatsService';
      export { clearS19Cache, getActiveDataPackStatus, loadS19Bundle } from './electron/s19Data';
      export { inferActivationProfile } from './shared/ruleText';
      export { getOverlayApi } from './src/lib/bridge';
    `,
    resolveDir: path.join(__dirname, '..'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  write: false,
}).outputFiles;

const legacyComps = [
  { teamCode: 'standard', activationLevel: 8, howToPlay: {
    early: '記得 19.1 升 8 需要 60 XP，4-2 預留刷牌錢。', spike: '', late: '', missed: '',
  } },
  { teamCode: 'reroll', activationLevel: 7, howToPlay: {
    early: '4-1 拉 7。', spike: '40% 機率出 3 費，卡 30 金慢刷。', late: '三星後再補 60 XP 拉 8。', missed: '',
  } },
];

function stats(patch, totalBoardsAnalyzed, updatedAt = '2099-01-01T01:00:00Z', liveComps = legacyComps) {
  return {
    set: 19, patch, updatedAt, totalBoardsAnalyzed,
    champions: {}, items: {}, traits: {}, augments: {},
    liveComps,
  };
}

function packRules(patch, xp, odds) {
  return {
    patch,
    experience: { xp_to_next_level: { 7: xp } },
    shop: { slot_odds_percent_by_level: { 7: [19, 30, odds, 10, 1] } },
  };
}

function fixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-live-stats-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, 'user-data');
  const hotDir = path.join(userData, 'data-pack');
  const cachePath = path.join(userData, 'tft-set19-live-stats-cache-v3.json');
  const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value), 'utf-8');

  function writePack(
    dir,
    rankedPatch,
    boards,
    {
      set = 19,
      rules = packRules('19.1', 60, 40),
      compsFile = 'comps.json',
      statsUpdatedAt,
      catalog = { champions: [], items: [], traits: [], craftable_items: [] },
    } = {},
  ) {
    fs.mkdirSync(dir, { recursive: true });
    const files = {
      'live.json': { ...stats(rankedPatch, boards, statsUpdatedAt), set },
      'catalog.json': catalog,
      'rules.json': rules,
      [compsFile]: { comps: [{ id: compsFile }] },
      'fingerprints.json': { set, patch: rules.patch, dims: { champions: [1, 1], augments: [1, 1], items: [1, 1] }, champions: {}, augments: {}, items: {} },
    };
    const sha256 = {};
    for (const [name, value] of Object.entries(files)) {
      const content = JSON.stringify(value);
      fs.writeFileSync(path.join(dir, name), content, 'utf-8');
      sha256[name] = crypto.createHash('sha256').update(content, 'utf-8').digest('hex');
    }
    writeJson(path.join(dir, 'current.json'), {
      set, title_zh_tw: 'Fixture', patch: rules.patch, live_patch: rankedPatch,
      checked_on: '2099-01-01', updated_at: '2099-01-01T01:00:00Z',
      rules: 'rules.json', catalog: 'catalog.json', comps: compsFile,
      live_stats: 'live.json', fingerprints: 'fingerprints.json',
      sha256,
    });
  }

  const bundledDir = path.join(root, 'S19');
  writePack(bundledDir, '19.1b', 100);
  writePack(hotDir, '19.1b', 100);
  const electron = { app: { getPath: () => userData, getAppPath: () => path.join(root, 'desktop') } };
  const module = { exports: {} };
  const webPack = {
    bundle: { current: { set: 19, patch: '19.2' }, catalog: {}, rules: packRules('19.2', 72, 27.5) },
    liveStats: stats('19.2c', 100),
  };
  new Function('module', 'exports', 'require', '__dirname', 'window', services)(
    module, module.exports, (name) => {
      if (name === 'electron') return electron;
      if (name === 'virtual:tft-data-pack') return webPack;
      return require(name);
    }, __dirname, { location: { search: '' } },
  );
  return {
    ...module.exports,
    writeCache: (bundle) => writeJson(cachePath, bundle),
    readCache: () => JSON.parse(fs.readFileSync(cachePath, 'utf-8')),
    updatePack: (rankedPatch, boards, options) => writePack(hotDir, rankedPatch, boards, options),
    bundledDir,
    hotDir,
  };
}

test('ranked cache accepts a fresh matching patch and rejects a newer cache for a different patch', (context) => {
  const env = fixture(context);
  env.writeCache(stats('19.1a', 999, '2099-01-01T06:00:00Z'));
  assert.equal(env.loadLiveStats().totalBoardsAnalyzed, 100);

  env.clearS19Cache();
  env.writeCache(stats('19.1b', 125, '2099-01-01T02:00:00Z'));
  assert.equal(env.loadLiveStats().totalBoardsAnalyzed, 125);
});

test('legacy status uses catalog versions when the bundled manifest omits them and rejects unverified hot manifests', (context) => {
  const env = fixture(context);
  const bundledManifestPath = path.join(env.bundledDir, 'current.json');
  const bundledCatalogPath = path.join(env.bundledDir, 'catalog.json');
  const manifest = JSON.parse(fs.readFileSync(bundledManifestPath, 'utf-8'));
  delete manifest.set;
  delete manifest.patch;
  delete manifest.live_patch;
  fs.writeFileSync(bundledManifestPath, JSON.stringify(manifest));
  fs.writeFileSync(bundledCatalogPath, JSON.stringify({ set: 20, patch: '20.3', title_zh_tw: '測試棋組' }));

  // Corrupting hotDir by removing patch must fall back to bundled instead of trusting hotDir.
  const hotManifestPath = path.join(env.hotDir, 'current.json');
  const hotManifest = JSON.parse(fs.readFileSync(hotManifestPath, 'utf-8'));
  delete hotManifest.patch;
  fs.writeFileSync(hotManifestPath, JSON.stringify(hotManifest));

  const status = env.getActiveDataPackStatus();
  assert.equal(status.source, 'bundled');
  assert.ok(status.hotPackError);
  assert.equal(status.set, 20);
  assert.equal(status.setCode, 'TFTSet20');
  assert.equal(status.patch, '20.3');
  assert.equal(status.livePatch, '20.3');
  assert.equal(status.packVersion, '20.3-2099-01-01');
});

test('web fallback also normalizes cached guide prose against bundled rules', async (context) => {
  const env = fixture(context);
  const api = env.getOverlayApi();
  const snapshot = await api.getLiveStats();
  assert.match(snapshot.liveComps[0].howToPlay.early, /19\.2 升 8 需要 72 XP/);
  assert.match(snapshot.liveComps[1].howToPlay.spike, /27\.5% 機率出 3 費/);
  assert.equal(await api.refreshLiveStats(), snapshot);
});

test('legacy snapshot and matching ranked cache show the active rules after a rules-only update', (context) => {
  const env = fixture(context);
  assert.match(env.loadLiveStats().liveComps[0].howToPlay.early, /19.1 升 8 需要 60 XP/);
  env.updatePack('19.1b', 150, { rules: packRules('19.2', 72, 27.5), compsFile: 'new-guide-name.json' });
  env.clearS19Cache();
  assert.equal(env.loadS19Bundle().comps.comps[0].id, 'new-guide-name.json');

  const initial = env.loadLiveStats();
  assert.equal(initial.totalBoardsAnalyzed, 150);
  assert.match(initial.liveComps[0].howToPlay.early, /19.2 升 8 需要 72 XP，4-2/);
  assert.match(initial.liveComps[1].howToPlay.spike, /27\.5% 機率出 3 費/);
  assert.match(initial.liveComps[1].howToPlay.late, /72 XP 拉 8/);

  env.writeCache(stats('19.1b', 200, '2099-01-01T02:00:00Z'));
  env.clearS19Cache();
  const fromCache = env.loadLiveStats();
  assert.equal(fromCache.totalBoardsAnalyzed, 200);
  assert.deepEqual(fromCache.liveComps, initial.liveComps);
});

test('online refresh uses the manifest rules when producing and caching new guides', async (context) => {
  const env = fixture(context);
  const pack = { compsFile: 'new-guide-name.json', statsUpdatedAt: '2000-01-01T01:00:00Z' };
  env.updatePack('19.2c', 150, { ...pack, rules: packRules('19.2', 72, 0) });
  const places = [4000, 0, 0, 0, 0, 0, 0, 0];
  context.mock.method(globalThis, 'fetch', async (url) => {
    let results = [];
    if (url.includes('comps_data')) results = { data: { cluster_details: {
      reroll: { levelling: 'Reroll 7' }, standard: { levelling: 'Standard' },
    } } };
    if (url.includes('comps_stats')) results = [{ cluster: 'reroll', places }, { cluster: 'standard', places }];
    return { ok: true, json: async () => ({ results }) };
  });

  const refreshed = await env.refreshLiveStats();
  assert.equal(refreshed.patch, '19.2c');
  const [reroll, standard] = refreshed.liveComps;
  assert.match(reroll.howToPlay.spike, /3 費商店機率為 0%，可刷出時再卡/);
  assert.match(reroll.howToPlay.late, /72 XP 拉 8/);
  assert.match(standard.howToPlay.early, /19\.2 升 8 需要 72 XP，4-2/);
  assert.deepEqual(env.readCache(), refreshed);

  env.updatePack('19.2c', 150, { ...pack, rules: packRules('19.3', 64, 31) });
  env.clearS19Cache();
  const reloaded = env.loadLiveStats();
  assert.equal(reloaded.liveComps[0].id, reroll.id);
  assert.match(reloaded.liveComps[0].howToPlay.spike, /31% 機率出 3 費，卡/);
  assert.match(reloaded.liveComps[1].howToPlay.early, /19\.3 升 8 需要 64 XP/);
});

test('Set 20 rules JSON drives activation profiles and hero-carry strategies in refreshLiveStats with zero code changes', async (context) => {
  const env = fixture(context);
  const set20Rules = {
    set: 20,
    patch: '20.1',
    experience: { xp_to_next_level: { 7: 68 } },
    shop: { cost_order: [1, 2, 3, 4, 5], slot_odds_percent_by_level: { 6: [28, 42, 24, 6, 0], 7: [18, 28, 38, 14, 2] } },
    hero_carry_strategies: [
      {
        strategy_id: 'set20.galio.hero-carry',
        champion_id: 'TFT20_Galio',
        activation_level: 6,
        required_augment_id: 'TFT20_Galio_HeroAugment',
        offensive_item_ids: ['TFT20_JeweledGauntlet', 'TFT20_HandOfJustice'],
      },
    ],
    activation_profiles: {
      '6': {
        activation_level: 6,
        max_viable_level: 6,
        label: 'S20 6等英雄重抽',
        stage: '階段 3-2（S20）',
        how_to_play: {
          early: 'S20 {patch} 開局留 2 費主核。',
          spike: 'S20 啟動！{reroll_odds}卡 50 金追核心三星。',
          late: '三星後再存 {xp_to_8} 上 8。',
          missed: 'S20 錯過 6 等直接轉陣。',
        },
      },
      '8': {
        activation_level: 8,
        max_viable_level: 8,
        label: 'S20 8等速八',
        stage: '階段 4-2（S20）',
        how_to_play: {
          early: 'S20 記得 {patch_prefix}升 8 需要 {xp_to_8}。',
          spike: 'S20 8等開抽。',
          late: 'S20 上 9 補上限。',
          missed: 'S20 血低 7 等鎖血。',
        },
      },
    },
  };
  const set20Catalog = {
    champions: [
      { id: 'TFT20_Galio', name: '加里歐', cost: 2, unlockable: false },
      { id: 'TFT20_Braum', name: '布郎姆', cost: 2, unlockable: false },
    ],
    items: [
      { id: 'TFT20_JeweledGauntlet', name: '珠光護手' },
      { id: 'TFT20_HandOfJustice', name: '正義之手' },
      { id: 'TFT20_WarmogsArmor', name: '好戰者鎧甲' },
    ],
    traits: [],
    craftable_items: [],
  };
  env.updatePack('20.1b', 200, {
    set: 20,
    rules: set20Rules,
    catalog: set20Catalog,
    statsUpdatedAt: '2000-01-01T01:00:00Z',
  });
  env.clearS19Cache();

  const places = [4000, 0, 0, 0, 0, 0, 0, 0];
  context.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('comps_data')) {
      return {
        ok: true,
        json: async () => ({
          results: {
            data: {
              cluster_details: {
                galio: {
                  levelling: 'Reroll 6',
                  units_string: 'TFT20_Galio,TFT20_Braum',
                  builds: [
                    { unit: 'TFT20_Galio', buildName: ['TFT20_JeweledGauntlet', 'TFT20_HandOfJustice'], avg: 3.9 },
                    { unit: 'TFT20_Braum', buildName: ['TFT20_WarmogsArmor'], avg: 4.1 },
                  ],
                },
                fast8: {
                  levelling: 'Fast 8',
                  units_string: 'TFT20_Braum',
                  builds: [{ unit: 'TFT20_Braum', buildName: ['TFT20_WarmogsArmor'], avg: 4.3 }],
                },
              },
            },
          },
        }),
      };
    }
    if (url.includes('comps_stats')) {
      return { ok: true, json: async () => ({ results: [{ cluster: 'galio', places }, { cluster: 'fast8', places }] }) };
    }
    if (url.includes('tft-stat-api/units')) {
      return {
        ok: true,
        json: async () => ({
          results: [
            { unit: 'TFT20_Galio', places },
            { unit: 'TFT20_Braum', places },
          ],
        }),
      };
    }
    if (url.includes('data.metatft.com/lookups')) {
      return {
        ok: true,
        json: async () => ({
          units: [
            { apiName: 'TFT20_Galio', role: 'Tank' },
            { apiName: 'TFT20_Braum', role: 'Tank' },
          ],
        }),
      };
    }
    return { ok: true, json: async () => ({ results: [], augments: [] }) };
  });

  const refreshed = await env.refreshLiveStats();
  assert.equal(refreshed.set, 20);
  const galio = refreshed.liveComps.find((c) => c.id === 'cluster_galio');
  const fast8 = refreshed.liveComps.find((c) => c.id === 'cluster_fast8');
  assert.equal(galio.activationLabel, 'S20 6等英雄重抽');
  assert.equal(galio.activationStage, '階段 3-2（S20）');
  assert.equal(galio.howToPlay.early, 'S20 20.1 開局留 2 費主核。');
  assert.equal(galio.howToPlay.spike, 'S20 啟動！42% 機率出 2 費，卡 50 金追核心三星。');
  assert.equal(galio.howToPlay.late, '三星後再存 68 XP 上 8。');
  assert.equal(galio.strategy.mainCarryId, 'TFT20_Galio');
  assert.equal(galio.strategy.mainTankId, 'TFT20_Braum');
  assert.equal(galio.builds.find((b) => b.championId === 'TFT20_Galio').roleLabel, '核心主C');
  assert.equal(fast8.activationLabel, 'S20 8等速八');
  assert.equal(fast8.howToPlay.early, 'S20 記得 20.1 升 8 需要 68 XP。');

  // Verify bundled S19 rules.json activation_profiles format cleanly for levels 5-9.
  const repoRules = require('../../S19/19.1-rules.json');
  assert.equal(env.inferActivationProfile('Standard', repoRules).howToPlay.early,
    '2～3 階段用低費二星打工帶主C裝保血存錢；記得 19.1 升 8 需要 60 XP，4-2 至少預留 30+ 金刷牌。');
  assert.match(env.inferActivationProfile('Reroll 7', repoRules).howToPlay.spike, /40% 機率出 3 費，卡 30–50 金/);
});

test('a refresh started before a ranked patch update cannot replace the new active stats', async (context) => {
  const env = fixture(context);
  env.writeCache(stats('19.1b', 125, '2099-01-01T02:00:00Z'));
  let releaseFetch;
  const gate = new Promise((resolve) => { releaseFetch = resolve; });
  context.mock.method(globalThis, 'fetch', async (url) => {
    await gate;
    const results = url.includes('comps_data') ? { data: { cluster_details: {} } } : [];
    return { ok: true, json: async () => ({ results }) };
  });

  const refreshing = env.refreshLiveStats();
  env.updatePack('19.1c', 150);
  env.clearS19Cache();
  releaseFetch();

  const refreshed = await refreshing;
  assert.equal(refreshed.patch, '19.1c');
  assert.equal(refreshed.totalBoardsAnalyzed, 150);
  assert.equal(env.loadLiveStats(), refreshed);
  assert.equal(env.readCache().totalBoardsAnalyzed, 125);
});

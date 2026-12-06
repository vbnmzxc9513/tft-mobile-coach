const assert = require('node:assert/strict');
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

  function writePack(dir, rankedPatch, boards, { rules = packRules('19.1', 60, 40), compsFile = 'comps.json', statsUpdatedAt } = {}) {
    fs.mkdirSync(dir, { recursive: true });
    writeJson(path.join(dir, 'current.json'), {
      set: 19, title_zh_tw: 'Fixture', patch: rules.patch, live_patch: rankedPatch,
      checked_on: '2099-01-01', updated_at: '2099-01-01T01:00:00Z',
      rules: 'rules.json', catalog: 'catalog.json', comps: compsFile, live_stats: 'live.json',
    });
    writeJson(path.join(dir, 'live.json'), stats(rankedPatch, boards, statsUpdatedAt));
    writeJson(path.join(dir, 'catalog.json'), { champions: [], items: [], traits: [], craftable_items: [] });
    writeJson(path.join(dir, 'rules.json'), rules);
    writeJson(path.join(dir, compsFile), { comps: [{ id: compsFile }] });
  }

  writePack(path.join(root, 'S19'), '19.1b', 100);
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

test('legacy status uses catalog versions when the manifest omits them', (context) => {
  const env = fixture(context);
  const manifestPath = path.join(env.hotDir, 'current.json');
  const catalogPath = path.join(env.hotDir, 'catalog.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  delete manifest.set;
  delete manifest.patch;
  delete manifest.live_patch;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  fs.writeFileSync(catalogPath, JSON.stringify({ set: 20, patch: '20.3', title_zh_tw: '測試棋組' }));

  const status = env.getActiveDataPackStatus();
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
  assert.match(standard.howToPlay.early, /19\.2 升 8 需 72 XP，4-2/);
  assert.deepEqual(env.readCache(), refreshed);

  env.updatePack('19.2c', 150, { ...pack, rules: packRules('19.3', 64, 31) });
  env.clearS19Cache();
  const reloaded = env.loadLiveStats();
  assert.equal(reloaded.liveComps[0].id, reroll.id);
  assert.match(reloaded.liveComps[0].howToPlay.spike, /31% 機率出 3 費，卡/);
  assert.match(reloaded.liveComps[1].howToPlay.early, /19\.3 升 8 需 64 XP/);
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

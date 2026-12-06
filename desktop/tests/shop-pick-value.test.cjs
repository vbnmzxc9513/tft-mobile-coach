const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { evaluateShopPickValues } = loadSource('src/lib/shopPickValue.ts');
const catalog = require('../../S19/19.1-catalog.json');
const liveStats = require('../../S19/19.1-live-stats.json');
const base = {
  s19: { current: { set: 19 }, catalog, comps: { comps: [] } }, liveStats,
  shop: [{ slot: 0, championId: 'DA_Annie19' }],
  detectedTraits: [], boardUnitIds: [], benchUnitIds: [],
  pinnedCompId: null, currentLevel: 5, stageNum: 3,
};

test('incomplete inferred board with a pinned route cannot produce a replacement score', () => {
  const result = evaluateShopPickValues({ ...base, boardUnitIds: ['DA_Braum19'],
    pinnedCompId: liveStats.liveComps[0].id, boardReliable: false });
  assert.equal(result.values.get(0).score, null);
});

test('verified copies still show an upgrade when board identity is incomplete', () => {
  const result = evaluateShopPickValues({ ...base, boardReliable: false,
    benchUnitIds: ['DA_Annie19', 'DA_Annie19'] });
  assert.equal(result.values.get(0).score, 36);
  assert.match(result.values.get(0).reason, /二星/);
});

test('missing count or low confidence traits do not invent board evidence', () => {
  const trait = catalog.traits.find((entry) => !entry.unique);
  for (const detected of [
    { traitId: trait.id, count: null, confidence: 0.95 },
    { traitId: trait.id, count: 2, confidence: 0.5 },
    { traitId: trait.id, count: 2, confidence: NaN },
  ]) {
    assert.equal(evaluateShopPickValues({ ...base, detectedTraits: [detected] }).values.get(0).score, null);
  }
});

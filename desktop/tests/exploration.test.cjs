const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');
const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const { collectExplorationEvidence, evaluateRouteReadiness, rankExplorationRoutes } = loadSource('src/lib/explorationEngine.ts');
const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');

const current = require('../../S19/current.json');
const s19 = {
  current,
  catalog: require(`../../S19/${current.catalog}`),
  rules: require(`../../S19/${current.rules}`),
  comps: require(`../../S19/${current.comps}`),
};
const liveStats = require(`../../S19/${current.live_stats}`);
const ashe = 'DA_Ashe19';
const renektonComp = liveStats.liveComps.find((comp) => comp.name === '迅捷先鋒 雷尼克頓');

const frame = ({ shop = [], items = [], activeTraits = [] } = {}) => ({
  shop, items, activeTraits, augments: [], timestamp: 1, sourceName: 'test', scanDurationMs: 10,
});
const offer = (championId, slot = 0) => {
  const champion = s19.catalog.champions.find((unit) => unit.id === championId);
  return { slot, championId, name: champion.name, cost: champion.cost, empty: false };
};
const recommend = (overrides = {}) => computeStageCompRecommendations({
  s19, liveStats, currentStageNum: 3, currentLevel: 6, selectedComponentIds: [],
  boardUnitIds: [], benchUnitIds: [], currentHp: 75, gold: 24, detection: null,
  pinnedCompId: null, ...overrides,
});
const renektonRoute = (overrides) => recommend(overrides).recommendations.find((route) => route.comp.id === renektonComp.id);

test('current affordable shop, owned copies, pairs, and a visible upgrade move a real S19 route by different amounts', () => {
  const detection = frame({ shop: [offer(ashe)] });
  const empty = renektonRoute();
  const shop = renektonRoute({ detection });
  const owned = renektonRoute({ benchUnitIds: [ashe] });
  const pair = renektonRoute({ boardUnitIds: [ashe], benchUnitIds: [ashe] });
  const upgrade = renektonRoute({ boardUnitIds: [ashe], benchUnitIds: [ashe], detection });
  assert.ok(empty.score < shop.score && shop.score < owned.score && owned.score < pair.score && pair.score < upgrade.score);
  assert.deepEqual(renektonRoute({ poolChampionIds: [ashe] }), empty);
  assert.deepEqual(shop.matchedUnitNames, []);
  assert.deepEqual(shop.readiness.affordableCore, ['艾希']);
  assert.deepEqual(owned.matchedUnitNames, ['艾希']);
  assert.deepEqual(upgrade.readiness.upgrades, [{ name: '艾希', copies: 3 }]);

  const broke = renektonRoute({ gold: 0, detection, benchUnitIds: [ashe, ashe] });
  assert.deepEqual(broke.readiness.upgrades, []);
  assert.deepEqual(broke.readiness.pairs, ['艾希']);
  const unknown = renektonRoute({ gold: null, detection });
  assert.deepEqual(unknown.readiness.affordableCore, []);
  assert.deepEqual(unknown.readiness.visibleCore, ['艾希']);

  const seven = { boardUnitIds: [ashe], benchUnitIds: Array(6).fill(ashe) };
  const doubleShop = frame({ shop: [offer(ashe), offer(ashe, 1)] });
  assert.deepEqual(renektonRoute({ ...seven, gold: 4, detection }).readiness.upgrades, []);
  assert.deepEqual(renektonRoute({ ...seven, gold: 3, detection: doubleShop }).readiness.upgrades, []);
  assert.deepEqual(renektonRoute({ ...seven, gold: 4, detection: doubleShop }).readiness.upgrades, [{ name: '艾希', copies: 9 }]);
});

test('a recipe needs two actual components and a finished item is never counted as spare components', () => {
  const recipe = s19.catalog.craftable_items.find((item) => item.components.length === 2 && item.components[0] === item.components[1]);
  const comp = { ...renektonComp, builds: [{ ...renektonComp.builds[0], itemIds: [recipe.id], items: [recipe.name] }] };
  const [part] = recipe.components;
  const assess = (selected, items = []) => evaluateRouteReadiness(comp,
    collectExplorationEvidence(s19.catalog, [], [], selected, frame({ items: items.map((itemId) => ({ itemId })) }), 24), 6, 70, 3);
  const overlap = assess([part], [part]);
  const craftable = assess([part, part]);
  const finished = assess([], [recipe.id]);
  assert.equal(overlap.craftableItem, undefined);
  assert.equal(craftable.craftableItem, recipe.name);
  assert.equal(finished.craftableItem, undefined);
  assert.equal(finished.equippedItem, recipe.name);
  assert.ok(finished.itemFit > craftable.itemFit && craftable.itemFit > overlap.itemFit);
});

test('shared traits stay bounded and duplicate route names appear once before locking', () => {
  const detection = frame({
    shop: ['DA_Garen19', 'DA_19_Ahri', 'DA_Alune19'].map(offer),
    activeTraits: [{ name: '重裝戰士', count: 4 }, { name: '奧術大師', count: 2 }],
  });
  const inputs = { currentStageNum: 4, currentLevel: 7, gold: 40 };
  const before = recommend({ ...inputs, detection: frame({ shop: detection.shop }) });
  const after = recommend({ ...inputs, detection });
  for (const route of after.recommendations) {
    const base = before.recommendations.find((r) => r.comp.id === route.comp.id);
    assert.ok(route.score >= base.score && route.score <= base.score + 9, route.comp.name);
  }
  const variants = after.viableRecommendations.filter((r) => r.comp.name === '編舞者 阿璃');
  assert.ok(variants.length > 1);
  const choices = rankExplorationRoutes(variants);
  assert.equal(choices.length, 1);
  const complete = rankExplorationRoutes(after.viableRecommendations);
  assert.deepEqual(complete.map(({ goal }) => goal), ['穩血', '成型', '上限']);
  assert.equal(new Set(complete.map(({ route }) => route.comp.name)).size, 3);
});

test('low HP and thin budgets penalize delayed boards and lock out a speculative level-nine ceiling card', () => {
  const fastNine = liveStats.liveComps.find((comp) => comp.activationLevel === 9);
  const byId = (result, id) => result.recommendations.find((route) => route.comp.id === id);
  const inputs = { currentStageNum: 4, currentLevel: 8, goldPr: 75 };
  const healthy = byId(recommend({ ...inputs, currentHp: 80, gold: 60 }), fastNine.id);
  const lowHp = byId(recommend({ ...inputs, currentHp: 32, gold: 60 }), fastNine.id);
  const lowGold = byId(recommend({ ...inputs, currentHp: 80, gold: 4 }), fastNine.id);
  assert.ok(healthy.score > lowHp.score && healthy.score > lowGold.score);
  assert.equal(healthy.readiness.canChaseCeiling, true);
  assert.equal(lowHp.readiness.canChaseCeiling, false);
  assert.equal(lowGold.readiness.canChaseCeiling, false);
  const choices = rankExplorationRoutes(recommend({ ...inputs, currentLevel: 7, currentHp: 32, gold: 18 }).viableRecommendations);
  assert.ok(choices.length && choices[0].goal === '穩血' && choices[0].route.comp.activationLevel <= 7);
});

test('shared HUD renders distinct goals, current evidence and lock controls before selecting a comp', () => {
  const detection = frame({ shop: [offer(ashe)] });
  const boardUnitIds = [ashe];
  const benchUnitIds = [ashe];
  const recommendationResult = recommend({ boardUnitIds, benchUnitIds, detection });
  for (const android of [false, true]) {
    global.window = android ? { tftAndroid: {} } : {};
    try {
      const html = renderToStaticMarkup(React.createElement(LiveHudTab, {
        s19, liveStats, config: { pinnedCompId: null, calibration: {} }, detection,
        readings: { round: { value: '3-2', source: 'auto' }, level: { value: 6, source: 'auto' }, gold: { value: 24, source: 'auto' } },
        currentHp: 75, boardUnitIds, benchUnitIds, selectedComponentIds: [], recommendationResult,
      }));
      assert.match(html, /class="match-goal">穩血<.*class="match-goal">成型<.*class="match-goal">上限</);
      assert.match(html, /商店可補 艾希 第 3 張/);
      assert.match(html, /下一步.*確認核心/);
      assert.equal((html.match(/鎖定並複製代碼/g) || []).length, 3);
    } finally {
      delete global.window;
    }
  }
});

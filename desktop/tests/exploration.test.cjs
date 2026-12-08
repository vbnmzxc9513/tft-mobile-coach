const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');
const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const { collectExplorationEvidence, evaluateRouteReadiness, rankExplorationRoutes } = loadSource('src/lib/explorationEngine.ts');
const { buildCompRoadmap } = loadSource('src/lib/scoringEngine.ts');
const { buildRerollAdvice, getShopTargetAccess } = loadSource('src/lib/shopFeasibility.ts');
const { computeLockedPlan } = loadSource('src/lib/lockedPlanEngine.ts');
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
  shop, items, activeTraits, augments: [], timestamp: 1, tftWindowFound: true, sourceName: 'test', scanDurationMs: 10,
});
const offer = (championId, slot = 0) => {
  const champion = s19.catalog.champions.find((unit) => unit.id === championId);
  return { slot, championId, name: champion.name, cost: champion.cost, confidence: 0.95, empty: false };
};
const recommend = (overrides = {}) => computeStageCompRecommendations({
  s19, liveStats, currentStageNum: 3, currentLevel: 6, selectedComponentIds: [],
  boardUnitIds: [], benchUnitIds: [], currentHp: 75, gold: 24, detection: null,
  pinnedCompId: null, now: 1, ...overrides,
});
const renektonRoute = (overrides) => recommend({ augmentChoices: { DA_Renekton19_HeroAugment: 'selected' }, ...overrides }).recommendations.find((route) => route.comp.id === renektonComp.id);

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

for (const { id, level, target, late } of [
  { id: 'cluster_430017', level: 6, target: 'DA_Annie19', late: 'DA_Gwen19' },
  { id: 'cluster_430016', level: 5, target: 'DA_Elise19', late: 'DA_Gwen19' },
  { id: 'cluster_430023', level: 5, target: 'DA_Sett19', late: 'DA_Aphelios19' },
]) {
  test(`ranked cluster ${id} chases its low-cost core and lists the five-cost champion as a later addition`, () => {
    const comp = liveStats.liveComps.find((entry) => entry.id === id);
    const champion = s19.catalog.champions.find((unit) => unit.id === target);
    const highCost = s19.catalog.champions.find((unit) => unit.id === late);
    assert.equal(comp.activationLevel, level);
    assert.deepEqual(comp.strategy.rerollTargetIds, [target]);
    assert.ok(comp.strategy.lateAdditionIds.includes(late));
    const advice = buildRerollAdvice({ s19, level, gold: 58, hp: 75, targetIds: comp.strategy.rerollTargetIds });
    assert.ok(advice.includes(champion.name) && advice.includes('三星') && !advice.includes(highCost.name));
    const roadmap = buildCompRoadmap({ comp, currentStageNum: 3, s19, transitionBoard: { units: [], holderSummary: '前排' } });
    assert.ok(roadmap[1].headline.includes(champion.name));
    assert.ok(roadmap[1].keyUnits.some((unit) => unit.championId === target && unit.tag.includes('追三星')));
    assert.ok(!roadmap[1].keyUnits.some((unit) => unit.championId === late));
    assert.ok(roadmap[3].keyUnits.some((unit) => unit.championId === late));
    if (target === 'DA_Annie19') {
      assert.equal(comp.strategy.mainCarryId, target);
      assert.equal(comp.strategy.mainTankId, 'DA_Tibbers19');
      assert.ok(roadmap[1].keyUnits.some((unit) => unit.championId === target && unit.tag.includes('主C')));
      const legacy = { ...comp, strategy: undefined, builds: comp.builds.map((build) => ({
        ...build,
        roleLabel: build.championId === target ? '核心主坦' : build.championId === late ? '核心主C' : build.roleLabel,
      })) };
      const legacyRoadmap = buildCompRoadmap({ comp: legacy, currentStageNum: 3, s19,
        transitionBoard: { units: [], holderSummary: '前排' } });
      assert.deepEqual(legacyRoadmap, roadmap);
      const lockedPlan = computeLockedPlan({ comp, s19, round: '3-2', level, gold: 5, hp: 80, roadmap,
        shop: [offer(late, 0), offer(target, 1)], boardUnitIds: [], benchUnitIds: [], transitionUnitIds: [],
        componentIds: [], equippedItemIds: [] });
      assert.equal(lockedPlan.shopPicks[0].tag, '★ 必買');
      assert.equal(lockedPlan.shopPicks[0].slot, 1);
      assert.equal(lockedPlan.shopPicks[1].tag, '後期補強');
      assert.equal(lockedPlan.shopPicks[1].purchaseNote, '預算差 2 金');
    }
  });
}

test('an unlock can guarantee one offer at zero ordinary odds without allowing a slow roll', () => {
  const gwen = s19.catalog.champions.find((unit) => unit.id === 'DA_Gwen19');
  assert.deepEqual(getShopTargetAccess(gwen, 6, s19.rules, 'pending_first_refresh'), {
    normalShop: false, guaranteedFirstRefresh: true,
  });
  assert.deepEqual(getShopTargetAccess(gwen, 6, s19.rules, 'unlocked'), {
    normalShop: false, guaranteedFirstRefresh: false,
  });
  assert.equal(getShopTargetAccess(gwen, 8, s19.rules).normalShop, false);
  assert.equal(getShopTargetAccess(gwen, 8, s19.rules, 'unlocked').normalShop, true);
  assert.doesNotMatch(buildRerollAdvice({
    targetIds: [gwen.id], s19, level: 6, hp: 70, gold: 58,
    unlocks: new Map([[gwen.id, 'pending_first_refresh']]),
  }), /三星/);
});

test('slow-roll advice uses purchase and reroll costs, and shop upgrades share the available gold', () => {
  const advice = (gold) => buildRerollAdvice({
    targetIds: [ashe], s19, level: 6, hp: 80, gold, unlocks: new Map([[ashe, 'unlocked']]),
  });
  assert.match(advice(null), /先確認金錢/);
  assert.match(advice(3), /不足以同時支付一次刷新與買牌/);
  assert.match(advice(53), /有多餘金幣再慢刷/);
  assert.match(advice(54), /慢刷 艾希 三星/);
  const bench = [ashe, ashe, 'DA_Renekton19', 'DA_Renekton19'];
  const detection = frame({ shop: [offer(ashe), offer('DA_Renekton19', 1)] });
  const assess = (gold) => evaluateRouteReadiness(renektonComp,
    collectExplorationEvidence(s19.catalog, [], bench, [], detection, gold), 6, 75, 3);
  assert.equal(assess(2).upgrades.length, 1);
  assert.deepEqual(new Set(assess(4).upgrades.map((unit) => unit.name)), new Set(['艾希', '雷尼克頓']));
});

test('Annie carry at 3-2 is eligible only with the explicitly selected hero augment', () => {
  const id = 'cluster_430017';
  const augmentId = 'DA_Annie19_HeroAugment';
  const comp = liveStats.liveComps.find((entry) => entry.id === id);
  const detection = {
    ...frame({ items: [{ itemId: 'DA_JeweledGauntlet' }, { itemId: 'DA_SpearOfShojin' }] }),
    augmentModalActive: true,
    augments: [{ slot: 0, augmentId, confidence: 1 }],
  };
  const scenario = {
    currentStageNum: 3, currentLevel: 6, currentHp: 80, gold: 50, detection,
    boardUnitIds: ['DA_Annie19', 'DA_Elise19', 'DA_Lux19', 'DA_KSante19', 'DA_Tibbers19', 'DA_Neeko19'],
  };
  for (const augmentChoices of [undefined, { [augmentId]: 'missing' }]) {
    const result = recommend({ ...scenario, augmentChoices, pinnedCompId: id });
    assert.ok(result.recommendations.every((route) => route.comp.id !== id));
    assert.ok(result.viableRecommendations.every((route) => route.comp.id !== id));
    assert.notEqual(result.topPick?.comp.id, id);
    assert.ok(result.routeTree?.branches.every((branch) => branch.comp.id !== id) ?? true);
    assert.notEqual(result.pivotSuggestion?.currentComp.comp.id, id);
    assert.ok(result.pivotSuggestion?.alternatives.every((route) => route.comp.id !== id) ?? true);
  }
  const accepted = recommend({ ...scenario, augmentChoices: { [augmentId]: 'selected' } });
  assert.ok(accepted.viableRecommendations.some((route) => route.comp.id === id));

  const alone = recommend({ ...scenario, liveStats: { ...liveStats, liveComps: [comp] }, pinnedCompId: id });
  assert.deepEqual(alone.recommendations, []);
  assert.equal(alone.topPick, null);
  assert.equal(alone.routeTree, null);
  assert.equal(alone.pivotSuggestion, null);
});

test('shared traits stay bounded and duplicate route names appear once before locking', () => {
  const detection = frame({
    shop: ['DA_Garen19', 'DA_19_Ahri', 'DA_Alune19'].map(offer),
    activeTraits: [{ name: '重裝戰士', count: 4, confidence: 0.95 }, { name: '奧術大師', count: 2, confidence: 0.95 }],
  });
  const baseAhri = liveStats.liveComps.find((c) => c.name === '編舞者 阿璃');
  assert.ok(baseAhri);
  const duplicateAhri = { ...baseAhri, id: `${baseAhri.id}_alt`, avgPlace: Number((baseAhri.avgPlace + 0.15).toFixed(2)) };
  const statsWithDuplicateName = {
    ...liveStats,
    liveComps: liveStats.liveComps.filter((c) => c.name === '編舞者 阿璃').length > 1
      ? liveStats.liveComps
      : [...liveStats.liveComps, duplicateAhri],
  };
  const inputs = { currentStageNum: 4, currentLevel: 7, gold: 40, liveStats: statsWithDuplicateName };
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
  const existingFastNine = liveStats.liveComps.find((comp) => comp.activationLevel === 9);
  const fastNine = existingFastNine ?? {
    ...liveStats.liveComps.find((comp) => comp.activationLevel === 8),
    id: 'cluster_fixture_fast9',
    levelling: 'Fast 9',
    activationLevel: 9,
    maxViableLevel: 9,
  };
  const statsWithFastNine = existingFastNine
    ? liveStats
    : { ...liveStats, liveComps: [...liveStats.liveComps, fastNine] };
  const byId = (result, id) => result.recommendations.find((route) => route.comp.id === id);
  const inputs = { currentStageNum: 4, currentLevel: 8, goldPr: 75, liveStats: statsWithFastNine };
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
const { rankPivotRoutes } = loadSource('src/lib/lockedPlanEngine.ts');
const { withCompStrategy } = loadSource('electron/compStrategy.ts');

test('Annie hero variant eligibility and role conversion survive cluster reassignment and reject old-ID reuse', () => {
  const annie = liveStats.liveComps.find((comp) => comp.id === 'cluster_430017');
  const reassigned = { ...annie, id: 'cluster_999999', strategy: undefined, builds: annie.builds.map((build) => ({
    ...build, roleLabel: build.championId === 'DA_Annie19' ? '核心主坦' : build.roleLabel,
  })) };
  const oldIdReused = { ...renektonComp, id: annie.id, strategy: undefined, builds: renektonComp.builds.map((build) => ({
    ...build, itemIds: build.championId === 'DA_Renekton19' ? ['DA_GargoyleStoneplate', 'DA_WarmogsArmor'] : build.itemIds,
  })) };
  const inputs = { liveStats: { ...liveStats, liveComps: [reassigned, oldIdReused] } };
  for (const augmentChoices of [{}, { DA_Annie19_HeroAugment: 'missing' }]) {
    const result = recommend({ ...inputs, augmentChoices });
    assert.deepEqual(result.recommendations.map((route) => route.comp.id), [oldIdReused.id]);
  }
  const accepted = recommend({ ...inputs, augmentChoices: { DA_Annie19_HeroAugment: 'selected' } });
  assert.ok(accepted.recommendations.some((route) => route.comp.id === reassigned.id));
  const converted = withCompStrategy(reassigned, new Map(s19.catalog.champions.map((unit) => [unit.id, unit])), 19, s19.rules);
  assert.equal(converted.strategy.mainCarryId, 'DA_Annie19');
  assert.deepEqual(converted.strategy.rerollTargetIds, ['DA_Annie19']);
  const normal = withCompStrategy({ ...oldIdReused, strategy: undefined },
    new Map(s19.catalog.champions.map((unit) => [unit.id, unit])), 19, s19.rules);
  assert.notEqual(normal.strategy.mainCarryId, 'DA_Annie19');
});

test('empty or short viable lists never fill top pick, route branches or manual pivots with expired reroll routes', () => {
  const expired = liveStats.liveComps.filter((comp) => comp.activationLevel <= 6);
  const viable = liveStats.liveComps.filter((comp) => comp.activationLevel >= 8).slice(0, 2);
  for (let count = 0; count <= 2; count++) {
    const result = recommend({ currentLevel: 9, currentStageNum: 5,
      liveStats: { ...liveStats, liveComps: [...expired, ...viable.slice(0, count)] },
      augmentChoices: { DA_Annie19_HeroAugment: 'selected' },
    });
    assert.equal(result.viableRecommendations.length, count);
    if (!count) {
      assert.equal(result.topPick, null);
      assert.equal(result.routeTree, null);
    } else {
      assert.ok(result.topPick.windowStatus !== 'too_late');
      assert.equal(result.routeTree.branches.length, count);
      assert.ok(result.routeTree.branches.every((branch) => branch.windowStatus !== 'too_late'));
    }
    const pivots = rankPivotRoutes(true, 'other', result.recommendations, [], []);
    assert.equal(pivots.length, count);
    assert.ok(pivots.every(({ route }) => route.windowStatus !== 'too_late'));
  }
});


test('unverified, hidden and malformed trait reads never add recommendation score', () => {
  const baseline = recommend();
  const assertSame = (detection) => assert.deepEqual(recommend({ detection }).recommendations.map((route) => [route.comp.id, route.score]),
    baseline.recommendations.map((route) => [route.comp.id, route.score]));
  for (const count of [null, undefined, -1, 0, 1.5, 11, NaN]) {
    assertSame(frame({ activeTraits: [{ name: '重裝戰士', count, confidence: 0.95 }] }));
  }
  for (const confidence of [undefined, NaN, 0.79]) {
    assertSame(frame({ activeTraits: [{ name: '重裝戰士', count: 4, confidence }] }));
  }
  assertSame({ ...frame({ activeTraits: [{ name: '重裝戰士', count: 4, confidence: 0.95 }] }), traitPanelVisible: false });
});

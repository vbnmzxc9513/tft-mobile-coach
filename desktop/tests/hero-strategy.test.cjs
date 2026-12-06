const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { evaluateCompEligibility, getStrategyAugmentIds } = loadSource('src/lib/strategy.ts');
const { getStableStrategyId, withCompStrategy } = loadSource('electron/compStrategy.ts');
const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const current = require('../../S19/current.json');
const s19 = { current, catalog: require(`../../S19/${current.catalog}`),
  rules: require(`../../S19/${current.rules}`), comps: require(`../../S19/${current.comps}`) };
const liveStats = require(`../../S19/${current.live_stats}`);
const champions = new Map(s19.catalog.champions.map((champion) => [champion.id, champion]));
const variants = [
  ['cluster_430003', 'DA_Renekton19', 'renekton'],
  ['cluster_430018', 'DA_Renekton19', 'renekton'],
  ['cluster_430013', 'DA_Olaf19', 'olaf'],
  ['cluster_430019', 'DA_Lillia19', 'lillia'],
  ['cluster_430016', 'DA_Elise19', 'elise'],
  ['cluster_430023', 'DA_Sett19', 'sett'],
];

for (const [id, championId, key] of variants) {
  test(`${key} hero carry ${id} needs explicit selection after ID reassignment, and converts tank role to carry`, () => {
    const raw = liveStats.liveComps.find((comp) => comp.id === id);
    const comp = { ...raw, id: 'cluster_reassigned' };
    const augmentId = `${championId}_HeroAugment`;
    assert.ok(s19.catalog.augments.find((augment) => augment.id === augmentId));
    assert.ok(getStrategyAugmentIds(19).includes(augmentId));
    assert.equal(getStableStrategyId(19, comp), `set19.${key}.hero-carry`);
    const converted = withCompStrategy(comp, champions, 19);
    assert.equal(converted.strategy.mainCarryId, championId);
    assert.notEqual(converted.strategy.mainTankId, championId);
    assert.equal(converted.builds.find((build) => build.championId === championId).roleLabel, '核心主C');
    assert.ok(converted.strategy.rerollTargetIds.includes(championId));
    const recommend = (augmentChoices) => computeStageCompRecommendations({
      s19, liveStats: { ...liveStats, liveComps: [comp] }, currentStageNum: 3,
      currentLevel: comp.activationLevel, currentHp: 80, gold: 50,
      boardUnitIds: comp.units.slice(0, comp.activationLevel), benchUnitIds: [], selectedComponentIds: [],
      detection: { augments: [{ augmentId, confidence: 1 }], augmentModalActive: true, shop: [], items: [] },
      pinnedCompId: comp.id, augmentChoices,
    });
    for (const [choices, status] of [[{}, 'pending_confirmation'], [{ [augmentId]: 'missing' }, 'unavailable']]) {
      assert.equal(evaluateCompEligibility(19, comp, choices).status, status);
      const blocked = recommend(choices);
      assert.deepEqual(blocked.recommendations, []);
      assert.equal(blocked.topPick, null);
      assert.equal(blocked.routeTree, null);
    }
    assert.equal(recommend({ [augmentId]: 'selected' }).topPick.comp.id, comp.id);
    // Reusing the same upstream ID with a defensive loadout is an ordinary tank route.
    const normal = { ...comp, strategy: undefined, builds: comp.builds.map((build) => ({ ...build,
      itemIds: build.championId === championId ? ['DA_GargoyleStoneplate', 'DA_WarmogsArmor'] : build.itemIds,
    })) };
    assert.equal(getStableStrategyId(19, normal), null);
    assert.equal(evaluateCompEligibility(19, normal).status, 'eligible');
    assert.equal(getStableStrategyId(20, comp), null);
  });
}

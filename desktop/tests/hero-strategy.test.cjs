const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { evaluateCompEligibility, getStrategyAugmentIds } = loadSource('src/lib/strategy.ts');
const { getStableStrategyId, withCompStrategy } = loadSource('shared/compStrategy.ts');
const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const current = require('../../S19/current.json');
const s19 = { current, catalog: require(`../../S19/${current.catalog}`),
  rules: require(`../../S19/${current.rules}`), comps: require(`../../S19/${current.comps}`) };
const liveStats = require(`../../S19/${current.live_stats}`);
const champions = new Map(s19.catalog.champions.map((champion) => [champion.id, champion]));
const allSevenHeroCarries = [
  {
    key: 'annie',
    championId: 'DA_Annie19',
    activationLevel: 6,
    companionId: 'DA_Tibbers19',
    tankId: 'DA_Shyvana19',
    shiftedItems: ['DA_RabadonsDeathcap', 'DA_ArchangelsStaff', 'DA_BlueBuff'],
  },
  {
    key: 'renekton',
    championId: 'DA_Renekton19',
    activationLevel: 6,
    tankId: 'DA_Zac19',
    shiftedItems: ['DA_Deathblade', 'DA_HandOfJustice', 'DA_InfinityEdge'],
  },
  {
    key: 'olaf',
    championId: 'DA_Olaf19',
    activationLevel: 5,
    tankId: 'DA_Taric19',
    shiftedItems: ['DA_GuinsoosRageblade', 'DA_InfinityEdge', 'DA_KrakensFury'],
  },
  {
    key: 'lillia',
    championId: 'DA_Lillia19',
    activationLevel: 5,
    tankId: 'DA_Gragas19',
    shiftedItems: ['DA_JeweledGauntlet', 'DA_HandOfJustice', 'DA_StrikersFlail'],
  },
  {
    key: 'elise',
    championId: 'DA_Elise19',
    activationLevel: 5,
    tankId: 'DA_Shyvana19',
    shiftedItems: ['DA_Bloodthirster', 'DA_JeweledGauntlet', 'DA_RabadonsDeathcap'],
  },
  {
    key: 'sett',
    championId: 'DA_Sett19',
    activationLevel: 5,
    tankId: 'DA_Leona19',
    shiftedItems: ['DA_Bloodthirster', 'DA_SteraksGage', 'DA_EdgeOfNight'],
  },
  {
    key: 'kennen',
    championId: 'DA_Kennen19',
    activationLevel: 5,
    tankId: 'DA_Taric19',
    shiftedItems: ['DA_JeweledGauntlet', 'DA_HandOfJustice', 'DA_NashorsTooth'],
  },
];

function makeHeroCompFixture({ championId, activationLevel, companionId, tankId, shiftedItems }) {
  const hero = champions.get(championId);
  const tank = champions.get(tankId);
  const units = [...new Set([championId, ...(companionId ? [companionId] : []), tankId, 'DA_Ashe19', 'DA_Galio19'])];
  return {
    id: 'cluster_reassigned',
    name: `Hero ${hero.name}`,
    levelling: `Reroll ${activationLevel}`,
    teamCode: '02000000000000000000000000000000TFTSet19',
    activationLevel,
    maxViableLevel: activationLevel,
    activationLabel: `${activationLevel}等啟動`,
    activationStage: activationLevel === 5 ? '階段 2～3-1' : '階段 3-2',
    howToPlay: { early: '', spike: '', late: '', missed: '' },
    keyComponents: [],
    units,
    unitNames: units.map((id) => champions.get(id)?.name || id),
    builds: [
      {
        championId,
        championName: hero.name,
        cost: hero.cost,
        roleLabel: '核心主坦',
        itemIds: shiftedItems,
        items: shiftedItems,
        avgPlace: 4.1,
      },
      {
        championId: tankId,
        championName: tank.name,
        cost: tank.cost,
        roleLabel: '核心主坦',
        itemIds: ['DA_GargoyleStoneplate', 'DA_WarmogsArmor'],
        items: ['石像鬼磐核', '好戰者鎧甲'],
        avgPlace: 4.2,
      },
    ],
    supportUnits: [],
    games: 10000,
    avgPlace: 4.1,
    winRate: 14,
    top4Rate: 56,
    pickRate: 1.5,
    tier: 'A',
  };
}

for (const spec of allSevenHeroCarries) {
  test(`${spec.key} hero carry needs explicit selection with shifted offensive builds and converts tank role to carry`, () => {
    const comp = makeHeroCompFixture(spec);
    const { championId, key } = spec;
    const augmentId = `${championId}_HeroAugment`;
    assert.ok(s19.catalog.augments.find((augment) => augment.id === augmentId));
    assert.ok(getStrategyAugmentIds(s19.rules, 19).includes(augmentId));
    assert.equal(getStableStrategyId(19, comp, s19.rules), `set19.${key}.hero-carry`);
    const converted = withCompStrategy(comp, champions, 19, s19.rules);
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
      assert.equal(evaluateCompEligibility(19, comp, choices, s19.rules).status, status);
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
    assert.equal(getStableStrategyId(19, normal, s19.rules), null);
    assert.equal(evaluateCompEligibility(19, normal, {}, s19.rules).status, 'eligible');
    assert.equal(getStableStrategyId(20, comp, s19.rules), null);
  });
}

test('normal tank Renekton (Gargoyle + Steraks + Titans) stays unblocked while offensive Renekton is gated', () => {
  const tankRenekton = makeHeroCompFixture({
    championId: 'DA_Renekton19',
    activationLevel: 6,
    tankId: 'DA_Zac19',
    shiftedItems: ['DA_GargoyleStoneplate', 'DA_SteraksGage', 'DA_TitansResolve'],
  });
  tankRenekton.builds.push({
    championId: 'DA_Ashe19',
    championName: '艾希',
    cost: 2,
    roleLabel: '核心主C',
    itemIds: ['DA_Deathblade', 'DA_GuinsoosRageblade', 'DA_HextechGunblade'],
    items: ['死神之刃', '鬼索的狂暴之刃', '海克斯科技槍刃'],
    avgPlace: 4.1,
  });
  assert.equal(getStableStrategyId(19, tankRenekton, s19.rules), null);
  assert.equal(evaluateCompEligibility(19, tankRenekton, {}, s19.rules).status, 'eligible');
  const resolved = withCompStrategy(tankRenekton, champions, 19, s19.rules);
  assert.equal(resolved.strategy.mainCarryId, 'DA_Ashe19');
  assert.equal(resolved.strategy.mainTankId, 'DA_Renekton19');

  // Verify live shifted clusters: Elise (Bloodthirster+JG+Rabadons) is hero-gated; tank Renekton cluster_430018 stays eligible.
  const liveElise = liveStats.liveComps.find((c) => c.id === 'cluster_430016');
  if (liveElise) {
    assert.equal(getStableStrategyId(19, liveElise, s19.rules), 'set19.elise.hero-carry');
  }
  const liveTankRenekton = liveStats.liveComps.find((c) => c.id === 'cluster_430018');
  if (liveTankRenekton && liveTankRenekton.builds.find((b) => b.championId === 'DA_Renekton19')?.itemIds?.includes('DA_GargoyleStoneplate')) {
    assert.equal(getStableStrategyId(19, liveTankRenekton, s19.rules), null);
    assert.equal(evaluateCompEligibility(19, liveTankRenekton, {}, s19.rules).status, 'eligible');
  }
});

test('activation_levels array on hero_carry_strategies matches any listed activation level', () => {
  const multiLevelRule = [{
    strategy_id: 'set19.kennen.multi',
    champion_id: 'DA_Kennen19',
    activation_level: 5,
    activation_levels: [5, 6],
    required_augment_id: 'DA_Kennen19_HeroAugment',
    offensive_item_ids: ['DA_JeweledGauntlet', 'DA_HandOfJustice'],
  }];
  const lv5 = makeHeroCompFixture({
    championId: 'DA_Kennen19',
    activationLevel: 5,
    tankId: 'DA_Taric19',
    shiftedItems: ['DA_JeweledGauntlet', 'DA_HandOfJustice'],
  });
  assert.equal(getStableStrategyId(19, lv5, multiLevelRule), 'set19.kennen.multi');
  assert.equal(getStableStrategyId(19, { ...lv5, activationLevel: 6 }, multiLevelRule), 'set19.kennen.multi');
  assert.equal(getStableStrategyId(19, { ...lv5, activationLevel: 7 }, multiLevelRule), null);
});

test('Set 20 hero_carry_strategies in rules JSON control eligibility, role conversion, and recommendation gating with zero code changes', () => {
  const set20Rules = {
    ...s19.rules,
    set: 20,
    patch: '20.1',
    hero_carry_strategies: [
      {
        strategy_id: 'set20.galio.hero-carry',
        champion_id: 'TFT20_Galio',
        activation_level: 6,
        required_augment_id: 'TFT20_Galio_HeroAugment',
        companion_id: 'TFT20_Sentinel',
        offensive_item_ids: ['TFT20_JeweledGauntlet', 'TFT20_HandOfJustice', 'TFT20_StrikersFlail'],
      },
    ],
  };
  const set20Catalog = {
    ...s19.catalog,
    set: 20,
    patch: '20.1',
    champions: [
      { id: 'TFT20_Galio', name: '加里歐', cost: 2, tier: 2, icon: '', splash: '', unlockable: false },
      { id: 'TFT20_Braum', name: '布郎姆', cost: 2, tier: 2, icon: '', splash: '', unlockable: false },
      { id: 'TFT20_Sentinel', name: '哨兵', cost: 2, tier: 2, icon: '', splash: '', unlockable: false },
    ],
    augments: [
      { id: 'TFT20_Galio_HeroAugment', name: '正義巨像', description: '英雄強化', image: '' },
    ],
    items: [
      { id: 'TFT20_JeweledGauntlet', name: '珠光護手', image: '' },
      { id: 'TFT20_HandOfJustice', name: '正義之手', image: '' },
      { id: 'TFT20_WarmogsArmor', name: '好戰者鎧甲', image: '' },
    ],
  };
  const set20Bundle = {
    current: { ...s19.current, set: 20, patch: '20.1' },
    catalog: set20Catalog,
    rules: set20Rules,
    comps: { set: 20, patch: '20.1', note: '', comps: [] },
  };
  const set20Champs = new Map(set20Catalog.champions.map((c) => [c.id, c]));
  const comp = {
    id: 'cluster_set20_galio',
    name: 'S20 正義巨像',
    levelling: 'Reroll 6',
    teamCode: '02000000000000000000000000000000TFTSet20',
    activationLevel: 6,
    maxViableLevel: 6,
    activationLabel: '6等啟動',
    activationStage: '階段 3-2',
    howToPlay: { early: '', spike: '', late: '', missed: '' },
    keyComponents: [],
    units: ['TFT20_Galio', 'TFT20_Braum', 'TFT20_Sentinel'],
    unitNames: ['加里歐', '布郎姆', '哨兵'],
    builds: [
      {
        championId: 'TFT20_Galio',
        championName: '加里歐',
        cost: 2,
        roleLabel: '核心主坦',
        itemIds: ['TFT20_JeweledGauntlet', 'TFT20_HandOfJustice'],
        items: ['珠光護手', '正義之手'],
        avgPlace: 3.8,
      },
      {
        championId: 'TFT20_Braum',
        championName: '布郎姆',
        cost: 2,
        roleLabel: '副坦／核心',
        itemIds: ['TFT20_WarmogsArmor'],
        items: ['好戰者鎧甲'],
        avgPlace: 4.1,
      },
    ],
    supportUnits: [],
    games: 10000,
    avgPlace: 3.9,
    winRate: 0.2,
    top4Rate: 0.6,
    pickRate: 0.1,
    tier: 'S',
  };

  assert.deepEqual(getStrategyAugmentIds(set20Rules, 20), ['TFT20_Galio_HeroAugment']);
  assert.deepEqual(getStrategyAugmentIds(set20Rules, 19), []);
  assert.equal(getStableStrategyId(20, comp, set20Rules), 'set20.galio.hero-carry');
  assert.equal(getStableStrategyId(comp, set20Rules), 'set20.galio.hero-carry');

  const converted = withCompStrategy(comp, set20Champs, set20Rules);
  assert.equal(converted.strategy.mainCarryId, 'TFT20_Galio');
  assert.equal(converted.strategy.mainTankId, 'TFT20_Braum');
  assert.equal(converted.builds.find((b) => b.championId === 'TFT20_Galio').roleLabel, '核心主C');
  assert.deepEqual(converted.strategy.rerollTargetIds, ['TFT20_Galio', 'TFT20_Braum']);

  assert.equal(evaluateCompEligibility(20, comp, {}, set20Rules).status, 'pending_confirmation');
  assert.equal(evaluateCompEligibility(20, comp, { TFT20_Galio_HeroAugment: 'missing' }, set20Rules).status, 'unavailable');
  assert.equal(evaluateCompEligibility(20, comp, { TFT20_Galio_HeroAugment: 'selected' }, set20Rules).status, 'eligible');

  const recommend = (augmentChoices) => computeStageCompRecommendations({
    s19: set20Bundle,
    liveStats: { set: 20, patch: '20.1', updatedAt: '2026-12-07T00:00:00Z', totalBoardsAnalyzed: 10000,
      champions: {}, items: {}, traits: {}, augments: {}, liveComps: [comp] },
    currentStageNum: 3, currentLevel: 6, currentHp: 80, gold: 50,
    boardUnitIds: ['TFT20_Galio', 'TFT20_Braum', 'TFT20_Sentinel'], benchUnitIds: [], selectedComponentIds: [],
    detection: null, pinnedCompId: comp.id, augmentChoices,
  });
  assert.equal(recommend({}).topPick, null);
  assert.equal(recommend({ TFT20_Galio_HeroAugment: 'missing' }).topPick, null);
  assert.equal(recommend({ TFT20_Galio_HeroAugment: 'selected' }).topPick.comp.id, comp.id);

  // Missing companion or defensive items falls back to ordinary non-hero comp.
  assert.equal(getStableStrategyId(20, { ...comp, units: ['TFT20_Galio', 'TFT20_Braum'] }, set20Rules), null);
  assert.equal(getStableStrategyId(20, { ...comp, builds: [{ ...comp.builds[0], itemIds: ['TFT20_WarmogsArmor'] }] }, set20Rules), null);
});

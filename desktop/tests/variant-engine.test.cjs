const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');

const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const { computeLockedPlan } = loadSource('src/lib/lockedPlanEngine.ts');
const { describeRouteBlock } = loadSource('src/lib/strategy.ts');
const matchSpecials = loadSource('src/lib/matchSpecials.ts');
const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');
const { CompAdvisorTab } = loadSource('src/components/CompAdvisorTab.tsx');

const current = require('../../S19/current.json');
const s19 = {
  current,
  catalog: require(`../../S19/${current.catalog}`),
  rules: require(`../../S19/${current.rules}`),
  comps: require(`../../S19/${current.comps}`),
};
const liveStats = require(`../../S19/${current.live_stats}`);

const classicalJhinFixture = {
  id: 'cluster_jhin_fixture',
  name: '古典樂 瑟雷西',
  levelling: 'Fast 8',
  teamCode: '0240843243a41942a40041141544a000TFTSet19',
  activationLevel: 8,
  maxViableLevel: 8,
  activationLabel: '8等啟動（4費營運）',
  activationStage: '階段 4-1～4-2',
  howToPlay: { early: 'early', spike: 'spike', late: 'late', missed: 'missed' },
  keyComponents: ['DA_Component_BFSword', 'DA_Component_RecurveBow'],
  games: 50000,
  avgPlace: 4.15,
  winRate: 14.5,
  top4Rate: 56.2,
  pickRate: 4.2,
  tier: 'S',
  units: [
    'DA_Galio19', 'DA_Jhin19', 'DA_KSante19', 'DA_Lucian19',
    'DA_Mel19', 'DA_Nasus19', 'DA_Smeech19', 'DA_Thresh19', 'DA_Vladimir19',
  ],
  unitNames: ['加里歐', '燼', '卡桑帝', '路西恩', '梅爾', '納瑟斯', '斯米奇', '瑟雷西', '弗拉迪米爾'],
  builds: [
    {
      championId: 'DA_Thresh19',
      championName: '瑟雷西',
      cost: 4,
      roleLabel: '核心主坦',
      itemIds: ['DA_Crownguard', 'DA_GargoyleStoneplate', 'DA_SpiritVisage'],
      items: ['皇冠守衛', '石像鬼磐核', '振奮盔甲'],
      avgPlace: 4.05,
    },
    {
      championId: 'DA_Jhin19',
      championName: '燼',
      cost: 4,
      roleLabel: '核心主C',
      itemIds: ['DA_InfinityEdge', 'DA_LastWhisper', 'DA_Mosher19_Emblem'],
      items: ['無盡之刃', '最後耳語', '殺戮者徽章'],
      avgPlace: 4.1,
    },
    {
      championId: 'DA_Vladimir19',
      championName: '弗拉迪米爾',
      cost: 5,
      roleLabel: '副C／核心',
      itemIds: ['DA_BlueBuff', 'DA_Morellonomicon', 'DA_Mosher19_Emblem'],
      items: ['藍Buff', '黑魔禁書', '殺戮者徽章'],
      avgPlace: 4.12,
    },
  ],
  supportUnits: [],
};

const illbeatsDravenFixture = {
  id: 'cluster_draven_fixture',
  name: 'IllBeats 達瑞文',
  levelling: 'Lvl 7',
  teamCode: '02400000000000000000000000000000TFTSet19',
  activationLevel: 7,
  maxViableLevel: 7,
  activationLabel: '7等啟動（3費慢刷重抽）',
  activationStage: '階段 3-5～4-1',
  howToPlay: { early: 'early', spike: 'spike', late: 'late', missed: 'missed' },
  keyComponents: ['DA_Component_BFSword', 'DA_Component_SparringGloves'],
  games: 25000,
  avgPlace: 4.35,
  winRate: 12.1,
  top4Rate: 53.0,
  pickRate: 2.1,
  tier: 'A',
  units: [
    'DA_Braum19', 'DA_Draven19', 'DA_Illaoi19', 'DA_Kaisa19',
    'DA_Olaf19', 'DA_Swain19', 'DA_Vayne19', 'DA_Yuumi19',
  ],
  unitNames: ['布郎姆', '達瑞文', '伊羅旖', '凱莎', '歐拉夫', '斯溫', '汎', '悠咪'],
  builds: [
    {
      championId: 'DA_Draven19',
      championName: '達瑞文',
      cost: 3,
      roleLabel: '核心主C',
      itemIds: ['DA_InfinityEdge', 'DA_SpearOfShojin', 'DA_StrikersFlail'],
      items: ['無盡之刃', '精進之矛', '打手連枷'],
      avgPlace: 4.2,
    },
    {
      championId: 'DA_Braum19',
      championName: '布郎姆',
      cost: 4,
      roleLabel: '核心主坦',
      itemIds: ['DA_Crownguard', 'DA_GargoyleStoneplate', 'DA_WarmogsArmor'],
      items: ['皇冠守衛', '石像鬼磐核', '好戰者鎧甲'],
      avgPlace: 4.25,
    },
    {
      championId: 'DA_Kaisa19',
      championName: '凱莎',
      cost: 4,
      roleLabel: '副C／核心',
      itemIds: ['DA_GuinsoosRageblade', 'DA_IllBeats19_Emblem', 'DA_LastWhisper'],
      items: ['鬼索的狂暴之刃', 'ILLBEATS徽章', '最後耳語'],
      avgPlace: 4.3,
    },
  ],
  supportUnits: [],
};

const fixtureStats = {
  ...liveStats,
  liveComps: [classicalJhinFixture, illbeatsDravenFixture],
};

function recommendFixture(overrides = {}) {
  return computeStageCompRecommendations({
    s19,
    liveStats: fixtureStats,
    currentStageNum: 3,
    currentLevel: 6,
    selectedComponentIds: [],
    boardUnitIds: [],
    benchUnitIds: [],
    currentHp: 75,
    gold: 40,
    detection: null,
    pinnedCompId: null,
    now: 1,
    ...overrides,
  });
}

test('IllBeats Draven standard vs Gold Collector vs ILLBEATS Emblem yield three distinct scores and holder boosts', () => {
  const getDraven = (overrides) => recommendFixture(overrides).recommendations.find((r) => r.comp.id === illbeatsDravenFixture.id);

  const standard = getDraven({});
  const goldCollector = getDraven({
    specialState: matchSpecials.addOrUpdateSpecialItem(
      matchSpecials.createEmptyMatchSpecialState(),
      'artifact',
      'DA_Artifact_GoldCollector',
      1,
    ),
  });
  const goldOnDraven = getDraven({
    specialState: matchSpecials.addOrUpdateSpecialItem(
      matchSpecials.createEmptyMatchSpecialState(),
      'artifact',
      'DA_Artifact_GoldCollector',
      1,
      ['DA_Draven19'],
    ),
  });
  const illbeatsEmblem = getDraven({
    specialState: matchSpecials.addOrUpdateSpecialItem(
      matchSpecials.createEmptyMatchSpecialState(),
      'emblem',
      'DA_IllBeats19_Emblem',
      1,
    ),
  });
  const emblemOnVayne = getDraven({
    specialState: matchSpecials.addOrUpdateSpecialItem(
      matchSpecials.createEmptyMatchSpecialState(),
      'emblem',
      'DA_IllBeats19_Emblem',
      1,
      ['DA_Vayne19'],
    ),
  });

  // Three distinct core scores: Standard < Gold Collector < ILLBEATS Emblem
  assert.ok(standard.score < goldCollector.score, `Expected standard (${standard.score}) < goldCollector (${goldCollector.score})`);
  assert.ok(goldCollector.score < illbeatsEmblem.score, `Expected goldCollector (${goldCollector.score}) < illbeatsEmblem (${illbeatsEmblem.score})`);
  assert.ok(goldCollector.score < goldOnDraven.score, `Expected holder match on Draven (${goldOnDraven.score}) > unassigned (${goldCollector.score})`);
  assert.ok(illbeatsEmblem.score < emblemOnVayne.score, `Expected holder match on Vayne (${emblemOnVayne.score}) > unassigned (${illbeatsEmblem.score})`);

  // Standard route replaces Kai'Sa emblem with Red Buff and stays viable
  assert.equal(standard.variantSummary.variantType, 'standard');
  assert.deepEqual(
    standard.comp.builds.find((b) => b.championId === 'DA_Kaisa19').itemIds,
    ['DA_GuinsoosRageblade', 'DA_RedBuff', 'DA_LastWhisper'],
  );

  // Gold Collector replaces Draven Striker's Flail
  assert.equal(goldCollector.variantSummary.strategyId, 'set19.illbeats-draven.gold-collector');
  assert.ok(goldCollector.comp.builds.find((b) => b.championId === 'DA_Draven19').itemIds.includes('DA_Artifact_GoldCollector'));

  // Vision-detected artifact also triggers the variant via fusion without manual state
  const detectedGold = getDraven({
    detection: {
      timestamp: 1,
      sourceName: 'test',
      tftWindowFound: true,
      scanDurationMs: 5,
      shop: [],
      augments: [],
      augmentModalActive: false,
      items: [{ slot: 0, itemId: 'DA_Artifact_GoldCollector', name: '金幣蒐集者', confidence: 0.92, tier: null, avgPlace: null, winRate: null, top4Rate: null }],
    },
  });
  assert.equal(detectedGold.score, goldCollector.score);
  assert.equal(detectedGold.variantSummary.strategyId, 'set19.illbeats-draven.gold-collector');
});

test('Classical Jhin needs 0 Slayer Emblems in standard and 1 in emblem variant across compEngine and lockedPlanEngine', () => {
  const countEmblems = (builds) => builds.flatMap((b) => b.itemIds ?? b.items.map((i) => i.id)).filter((id) => id === 'DA_Mosher19_Emblem').length;

  // Standard (0 emblems): viable, 0 Slayer Emblems in both compEngine and lockedPlanEngine
  const stdRec = recommendFixture({ currentStageNum: 4, currentLevel: 8 }).recommendations.find((r) => r.comp.id === classicalJhinFixture.id);
  assert.ok(stdRec);
  assert.equal(stdRec.variantSummary.variantType, 'standard');
  assert.equal(countEmblems(stdRec.comp.builds), 0);

  const stdPlan = computeLockedPlan({
    comp: classicalJhinFixture,
    round: '4-2',
    level: 8,
    gold: 40,
    hp: 75,
    boardUnitIds: [],
    benchUnitIds: [],
    shop: [],
    transitionUnitIds: [],
    componentIds: ['DA_Component_BFSword', 'DA_Component_BFSword'],
    equippedItemIds: [],
    s19,
  });
  assert.equal(countEmblems(stdPlan.equipment), 0);
  const jhinStd = stdPlan.equipment.find((b) => b.championId === 'DA_Jhin19');
  const vladStd = stdPlan.equipment.find((b) => b.championId === 'DA_Vladimir19');
  assert.ok(jhinStd.items.some((item) => item.id === 'DA_Deathblade' && item.canCraft));
  assert.ok(vladStd.items.some((item) => item.id === 'DA_VoidStaff'));
  assert.equal(stdPlan.variantSummary.variantType, 'standard');

  // 1x Slayer Emblem (unassigned): exactly 1 Slayer Emblem (on Jhin), Vladimir swaps to Void Staff
  const oneUnassignedState = matchSpecials.addOrUpdateSpecialItem(
    matchSpecials.createEmptyMatchSpecialState(),
    'emblem',
    'DA_Mosher19_Emblem',
    1,
  );
  const onePlan = computeLockedPlan({
    comp: classicalJhinFixture,
    round: '4-2',
    level: 8,
    gold: 40,
    hp: 75,
    boardUnitIds: [],
    benchUnitIds: [],
    shop: [],
    transitionUnitIds: [],
    componentIds: [],
    equippedItemIds: [],
    specialState: oneUnassignedState,
    s19,
  });
  assert.equal(countEmblems(onePlan.equipment), 1);
  assert.ok(onePlan.equipment.find((b) => b.championId === 'DA_Jhin19').items.some((i) => i.id === 'DA_Mosher19_Emblem' && i.observed));
  assert.ok(onePlan.equipment.find((b) => b.championId === 'DA_Vladimir19').items.some((i) => i.id === 'DA_VoidStaff'));
  assert.equal(onePlan.variantSummary.strategyId, 'set19.classical-jhin.slayer-emblem');
  assert.ok(onePlan.variantSummary.holderGuidance.some((line) => line.includes('燼') && line.includes('弗拉迪米爾')));

  // 1x Slayer Emblem assigned to Vladimir: exactly 1 Slayer Emblem (on Vladimir), Jhin swaps to Deathblade
  const oneOnVladState = matchSpecials.setSpecialItemHolder(oneUnassignedState, 'emblem', 'DA_Mosher19_Emblem', 'DA_Vladimir19');
  const vladPlan = computeLockedPlan({
    comp: classicalJhinFixture,
    round: '4-2',
    level: 8,
    gold: 40,
    hp: 75,
    boardUnitIds: [],
    benchUnitIds: [],
    shop: [],
    transitionUnitIds: [],
    componentIds: [],
    equippedItemIds: [],
    specialState: oneOnVladState,
    s19,
  });
  assert.equal(countEmblems(vladPlan.equipment), 1);
  assert.ok(vladPlan.equipment.find((b) => b.championId === 'DA_Vladimir19').items.some((i) => i.id === 'DA_Mosher19_Emblem' && i.observed));
  assert.ok(vladPlan.equipment.find((b) => b.championId === 'DA_Jhin19').items.some((i) => i.id === 'DA_Deathblade'));
  assert.ok(vladPlan.variantSummary.holderGuidance.some((line) => line.includes('弗拉迪米爾')));
});

test('standard routes stay viable without specials and required-only Set 20 variant blocks until condition met', () => {
  // All live S19 comps with variant families remain unblocked with empty specials
  const emptyRes = computeStageCompRecommendations({
    s19,
    liveStats,
    currentStageNum: 4,
    currentLevel: 8,
    selectedComponentIds: [],
    boardUnitIds: [],
    benchUnitIds: [],
    currentHp: 75,
    gold: 40,
    detection: null,
    pinnedCompId: null,
    now: 1,
  });
  assert.ok(emptyRes.recommendations.length > 0);
  const liveJhin = emptyRes.recommendations.find((r) => r.comp.units.includes('DA_Jhin19') && r.comp.units.includes('DA_Thresh19') && r.comp.units.includes('DA_Vladimir19'));
  if (liveJhin) {
    assert.equal(liveJhin.variantSummary.variantType, 'standard');
    assert.equal(liveJhin.comp.builds.flatMap((b) => b.itemIds).filter((id) => id === 'DA_Mosher19_Emblem').length, 0);
  }

  // Required-only Set 20 opener variant blocks route until opening encounter is present
  const set20S19 = {
    ...s19,
    current: { ...s19.current, set: 20 },
    rules: {
      ...s19.rules,
      set: 20,
      hero_carry_strategies: [],
      comp_variants: [
        {
          strategy_id: 'set20.portal.only',
          family_id: 'set20.portal',
          variant_type: 'opener',
          label_zh_tw: '傳送門限定',
          source: 'test',
          applicable_patch: '20.1',
          matcher: { activation_levels: [8], required_unit_ids: ['DA_Jhin19'] },
          conditions: {
            required: [{ kind: 'encounter', id: 'S20_ENC_PORTAL', score_bonus: 5, reason_zh_tw: '需傳送門奇遇開局' }],
          },
        },
      ],
    },
  };
  assert.equal(describeRouteBlock(set20S19, classicalJhinFixture, {}, undefined, {}), '需傳送門奇遇開局');
  assert.equal(describeRouteBlock(set20S19, classicalJhinFixture, {}, undefined, { openingEncounterId: 'S20_ENC_PORTAL' }), null);
});

test('LiveHudTab and CompAdvisorTab render active variant badge, reasons, and holder guidance', () => {
  const emblemState = matchSpecials.addOrUpdateSpecialItem(
    matchSpecials.createEmptyMatchSpecialState(),
    'emblem',
    'DA_Mosher19_Emblem',
    1,
    ['DA_Vladimir19'],
  );
  const recRes = recommendFixture({ currentStageNum: 4, currentLevel: 8, specialState: emblemState });
  const lockedPlan = computeLockedPlan({
    comp: classicalJhinFixture,
    round: '4-2',
    level: 8,
    gold: 40,
    hp: 75,
    boardUnitIds: [],
    benchUnitIds: [],
    shop: [],
    transitionUnitIds: [],
    componentIds: [],
    equippedItemIds: [],
    specialState: emblemState,
    s19,
  });

  global.window = {};
  try {
    const liveHtml = renderToStaticMarkup(React.createElement(LiveHudTab, {
      s19,
      liveStats: fixtureStats,
      config: { pinnedCompId: classicalJhinFixture.id, calibration: {} },
      detection: null,
      readings: {
        round: { value: '4-2', source: 'manual' },
        level: { value: 8, source: 'manual' },
        gold: { value: 40, source: 'manual' },
        hp: { value: 75, source: 'manual' },
      },
      boardUnitIds: [],
      benchUnitIds: [],
      selectedComponentIds: [],
      specialState: emblemState,
      fusedSpecialState: emblemState,
      pinnedComp: classicalJhinFixture,
      lockedPlan,
      recommendationResult: recRes,
    }));
    assert.match(liveHtml, /1 殺戮者徽章變體/);
    assert.match(liveHtml, /攜帶者建議/);
    assert.match(liveHtml, /弗拉迪米爾/);

    const advisorHtml = renderToStaticMarkup(React.createElement(CompAdvisorTab, {
      s19,
      championStats: fixtureStats.champions,
      stageNum: 4,
      currentLevel: 8,
      goldEvaluation: null,
      selectedComponentIds: [],
      boardUnitIds: [],
      poolUnitIds: [],
      detection: null,
      recommendationResult: recRes,
      ragResult: null,
    }));
    assert.match(advisorHtml, /1 殺戮者徽章變體/);
    assert.match(advisorHtml, /攜帶者/);
  } finally {
    delete global.window;
  }
});

test('desktop/src modules contain zero hardcoded DA_*19 set IDs', () => {
  const pattern = /\bDA_[A-Za-z0-9_]*19[A-Za-z0-9_]*\b/g;
  const targets = [
    'src/lib/matchSpecials.ts',
    'src/lib/augmentFit.ts',
    'src/lib/strategy.ts',
    'src/lib/compEngine.ts',
    'src/lib/lockedPlanEngine.ts',
    'src/lib/explorationEngine.ts',
    'src/hooks/useMatchState.ts',
    'src/hooks/useCompRecommendations.ts',
    'src/components/LiveHudTab.tsx',
    'src/components/CompAdvisorTab.tsx',
    'src/components/StatsTab.tsx',
    'src/HudOverlay.tsx',
  ];
  for (const rel of targets) {
    const code = fs.readFileSync(path.join(__dirname, '..', rel), 'utf-8');
    const matches = code.match(pattern) || [];
    assert.deepEqual(matches, [], `${rel} must not contain hardcoded Set 19 IDs`);
  }
});

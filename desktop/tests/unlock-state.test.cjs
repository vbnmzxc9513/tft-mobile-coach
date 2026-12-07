const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const {
  emptyMatchUnlocks, evaluateUnlockRequirements, getUnlockUnitName, observeMatchUnlocks, recordManualUnlock,
  recordManualUnlockProgress, resolveUnlockTasks, withConfirmedUnlockEvidence,
} = loadSource('src/lib/unlockState.ts');
const { computeLockedPlan } = loadSource('src/lib/lockedPlanEngine.ts');
const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const { describeRouteBlock } = loadSource('src/lib/strategy.ts');
const { getShopTargetAccess } = loadSource('src/lib/shopFeasibility.ts');
const { evaluateShopPickValues } = loadSource('src/lib/shopPickValue.ts');
const current = require('../../S19/current.json');
const s19 = { current, catalog: require(`../../S19/${current.catalog}`), rules: require(`../../S19/${current.rules}`), comps: require(`../../S19/${current.comps}`) };
const liveStats = require(`../../S19/${current.live_stats}`);
const kobuko = s19.catalog.champions.find((unit) => unit.name === '柯布柯').id;
const comp = liveStats.liveComps.find((route) => route.id === 'cluster_430012');
const frame = (timestamp, confidence = 0.95) => ({ timestamp, tftWindowFound: true, shop: [{ championId: kobuko, confidence, empty: false }], items: [], activeTraits: [] });
const observe = (state, match, input, owned, now = input?.timestamp ?? 0) => observeMatchUnlocks(state, match, input, s19.catalog, owned, now);

test('confirmed shop unlock survives shop changes, hidden frames and selling; new match clears it', () => {
  const found = observe(emptyMatchUnlocks, 0, frame(10));
  assert.equal(found.confirmed[kobuko], 'unlocked');
  const changed = observe(found, 0, { ...frame(20), shop: [] });
  assert.equal(changed.confirmed[kobuko], 'unlocked');
  assert.equal(observe(changed, 0, { ...frame(30), tftWindowFound: false }).confirmed[kobuko], 'unlocked');
  assert.deepEqual(observe(changed, 1, { ...frame(40), shop: [] }).confirmed, {});
});

test('weak, stale, empty and augment-modal detections cannot confirm an unlock; manual ownership can', () => {
  for (const input of [frame(10, 0.79), { ...frame(10), shop: [{ championId: kobuko, confidence: 1, empty: true }] }, { ...frame(10), augmentModalActive: true }]) {
    assert.deepEqual(observe(emptyMatchUnlocks, 0, input).confirmed, {});
  }
  const state = observe(emptyMatchUnlocks, 0, { ...frame(20), shop: [] });
  assert.deepEqual(observe(state, 0, frame(10)).confirmed, {});
  assert.deepEqual(observe(emptyMatchUnlocks, 0, frame(10), [], 8011).confirmed, {});
  assert.deepEqual(observe(emptyMatchUnlocks, 0, frame(10, Infinity)).confirmed, {});
  assert.equal(observe(state, 0, null, [kobuko]).confirmed[kobuko], 'unlocked');
});

test('exploration and locked advice retain confirmed unlock after offers disappear, and ownership is evidence', () => {
  const confirmedUnlocks = observe(emptyMatchUnlocks, 0, frame(10)).confirmed;
  const base = { s19, liveStats: { ...liveStats, liveComps: [comp] }, currentStageNum: 3, currentLevel: 5,
    selectedComponentIds: [], boardUnitIds: [], benchUnitIds: [], currentHp: 80, gold: 60, detection: null, pinnedCompId: null };
  const route = computeStageCompRecommendations({ ...base, confirmedUnlocks }).recommendations[0];
  assert.match(route.actionNow, /慢刷.*柯布柯/);
  const input = { s19, comp: route.comp, round: '3-2', level: 5, gold: 60, hp: 80,
    boardUnitIds: ['DA_Ziggs19'], boardCopyIds: Array(9).fill('DA_Ziggs19'), benchUnitIds: [], shop: [], transitionUnitIds: [], componentIds: [], equippedItemIds: [] };
  assert.match(computeLockedPlan({ ...input, confirmedUnlocks }).action, /慢刷.*柯布柯/);
  assert.match(computeLockedPlan({ ...input, boardUnitIds: ['DA_Ziggs19', kobuko], boardCopyIds: [...input.boardCopyIds, kobuko] }).action, /慢刷.*柯布柯/);
  assert.match(computeLockedPlan(input).action, /確認解鎖/);
});

const seraphine = 'DA_Seraphine19_Indie';

test('manual task state survives observations, resets per match, and progress alone never confirms completion', () => {
  const state = recordManualUnlock(emptyMatchUnlocks, 0, seraphine, 'not_unlocked', 4, '2-3');
  const next = observe(state, 0, { ...frame(10), shop: [] });
  assert.equal(next.manual[seraphine].progress, 4);
  assert.equal(resolveUnlockTasks(next, s19.catalog, '2-3', s19.rules).statuses[seraphine], 'not_unlocked');
  assert.deepEqual(observe(next, 1, null).manual, undefined);
  assert.equal(recordManualUnlock(next, 1, kobuko, 'pending_first_refresh').manual[seraphine], undefined);
});

test('Seraphine deadline distinguishes missing history, stale progress, confirmed missed and completed', () => {
  const missing = resolveUnlockTasks(emptyMatchUnlocks, s19.catalog, '3-2', s19.rules);
  assert.equal(missing.statuses[seraphine], 'unknown');
  assert.match(missing.tasks[seraphine].reason, /紀錄不足/);
  const early = recordManualUnlock(emptyMatchUnlocks, 0, seraphine, 'not_unlocked', 2, '2-3');
  assert.equal(resolveUnlockTasks(early, s19.catalog, '3-2', s19.rules).statuses[seraphine], 'unknown');
  const missed = recordManualUnlock(early, 0, seraphine, 'not_unlocked', 2, '3-2');
  assert.match(resolveUnlockTasks(missed, s19.catalog, '3-2', s19.rules).tasks[seraphine].reason, /已錯過/);
  assert.equal(resolveUnlockTasks(missed, s19.catalog, null, s19.rules).tasks[seraphine].blocked, true);
  const progressOnly = recordManualUnlockProgress(early, 0, seraphine, 3);
  assert.equal(progressOnly.manual[seraphine].round, '2-3');
  assert.equal(resolveUnlockTasks(progressOnly, s19.catalog, '3-2', s19.rules).tasks[seraphine].blocked, false);
  const done = recordManualUnlock(missed, 0, seraphine, 'pending_first_refresh', 4, '2-3');
  assert.equal(resolveUnlockTasks(done, s19.catalog, '3-2', s19.rules).statuses[seraphine], 'pending_first_refresh');
  const confirmed = { ...missed, confirmed: { [seraphine]: 'unlocked' } };
  assert.equal(resolveUnlockTasks(confirmed, s19.catalog, '3-2', s19.rules).statuses[seraphine], 'unlocked');
});

test('two Akali variants use rules mutual exclusion and report contradictory positives', () => {
  const kda = 'DA_AkaliKDA19', td = 'DA_Akali_TrueDamage19';
  const state = recordManualUnlock(emptyMatchUnlocks, 0, kda, 'unlocked');
  const tasks = resolveUnlockTasks(state, s19.catalog, '4-2', s19.rules);
  assert.equal(tasks.statuses[td], 'not_unlocked');
  assert.match(tasks.tasks[td].reason, /互斥/);
  const both = resolveUnlockTasks(recordManualUnlock(state, 0, td, 'unlocked'), s19.catalog, '4-2', s19.rules);
  assert.match(both.tasks[kda].reason, /衝突/);
  assert.match(both.tasks[td].reason, /衝突/);
  assert.equal(both.tasks[kda].blocked, true);
  assert.equal(both.tasks[td].blocked, true);

  const pending = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, kda, 'pending_first_refresh'), s19.catalog, '4-2', s19.rules);
  assert.equal(pending.statuses[kda], 'pending_first_refresh');
  assert.equal(pending.tasks[td].blocked, true);
  const definitive = withConfirmedUnlockEvidence(pending, [td]);
  assert.equal(definitive.statuses[td], 'unlocked');
  assert.equal(definitive.tasks[kda].blocked, true);
  assert.match(definitive.tasks[kda].reason, /互斥.*衝突/);
  assert.equal(pending.tasks[kda].blocked, false, 'applying fresh evidence does not change the input');
  assert.equal(evaluateUnlockRequirements([kda, td], resolveUnlockTasks(emptyMatchUnlocks, s19.catalog, null, s19.rules)).blocked, true);
});

test('late uncertain Seraphine lowers route score; confirmed missed suppresses exploration and stops locked reroll', () => {
  const raw = liveStats.liveComps.find((route) => route.builds.some((build) => build.championId === seraphine));
  assert.ok(raw);
  const base = { s19, liveStats: { ...liveStats, liveComps: [raw] }, currentStageNum: 3, currentLevel: raw.activationLevel,
    selectedComponentIds: [], boardUnitIds: [], benchUnitIds: [], currentHp: 80, gold: 60, detection: null, pinnedCompId: null };
  const known = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, seraphine, 'unlocked'), s19.catalog, '3-2', s19.rules);
  const unknown = resolveUnlockTasks(emptyMatchUnlocks, s19.catalog, '3-2', s19.rules);
  const missingRoute = computeStageCompRecommendations({ ...base, unlockTasks: unknown }).recommendations[0];
  const knownRoute = computeStageCompRecommendations({ ...base, unlockTasks: known }).recommendations[0];
  assert.ok(missingRoute.score < knownRoute.score);
  assert.match(missingRoute.actionNow, /紀錄不足/);
  const missed = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, seraphine, 'not_unlocked', 2, '3-2'), s19.catalog, '3-2', s19.rules);
  assert.equal(computeStageCompRecommendations({ ...base, unlockTasks: missed }).topPick, null);
  const locked = computeLockedPlan({ s19, comp: knownRoute.comp, round: '3-2', level: base.currentLevel, gold: 60, hp: 80,
    boardUnitIds: [], benchUnitIds: [], shop: [], transitionUnitIds: [], componentIds: [], equippedItemIds: [], unlockTasks: missed });
  assert.match(locked.action, /停止.*刷新/);
  const observed = computeStageCompRecommendations({ ...base, unlockTasks: missed, benchUnitIds: [seraphine] });
  assert.ok(observed.topPick, 'reliable ownership supersedes an obsolete manual missed-task entry');
  assert.equal(computeStageCompRecommendations({
    ...base, unlockTasks: missed, benchUnitIds: [seraphine], confirmedOwnedIds: [],
  }).topPick, null, 'an unconfirmed roster identity cannot override a missed task');
  assert.doesNotMatch(computeLockedPlan({ s19, comp: knownRoute.comp, round: '3-2', level: base.currentLevel, gold: 60, hp: 80,
    boardUnitIds: [], benchUnitIds: [seraphine], shop: [], transitionUnitIds: [], componentIds: [], equippedItemIds: [], unlockTasks: missed }).action ?? '', /已錯過|停止.*刷新/);
});

test('weak shop portraits cannot bypass pending unlock in exploration or locked reroll', () => {
  const base = { s19, liveStats: { ...liveStats, liveComps: [comp] }, currentStageNum: 3, currentLevel: 5,
    selectedComponentIds: [], boardUnitIds: [], benchUnitIds: [], currentHp: 80, gold: 60, detection: frame(1, 0.5), pinnedCompId: null, boardCopyIds: Array(9).fill('DA_Ziggs19') };
  assert.match(computeStageCompRecommendations(base).recommendations[0].actionNow, /確認解鎖/);
  const target = computeStageCompRecommendations(base).recommendations[0].comp;
  const locked = { s19, comp: target, round: '3-2', level: 5, gold: 60, hp: 80,
    boardUnitIds: ['DA_Ziggs19'], boardCopyIds: Array(9).fill('DA_Ziggs19'), benchUnitIds: [], shop: frame(1, 0.5).shop,
    transitionUnitIds: [], componentIds: [], equippedItemIds: [] };
  assert.match(computeLockedPlan(locked).action, /確認解鎖/);
  const tasks = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, kobuko, 'pending_first_refresh'), s19.catalog, '3-2', s19.rules);
  assert.match(computeLockedPlan({ ...locked, unlockTasks: tasks }).action, /先取得解鎖首張/);
});


test('next picks preserve a confirmed unlock across shops, and pending offers have no normal odds', () => {
  const unit = s19.catalog.champions.find(({ id }) => id === kobuko);
  const ordinary = { championId: 'DA_Ziggs19', confidence: 0.5, empty: false };
  const stats = { ...liveStats, liveComps: [comp], champions: Object.fromEntries(
    [kobuko, ordinary.championId].map((id) => [id, liveStats.champions[id]])) };
  const base = { s19, liveStats: stats, currentStageNum: 3, currentLevel: 5, currentHp: 80, gold: 60,
    selectedComponentIds: [], boardUnitIds: [], benchUnitIds: [], pinnedCompId: null, now: 10_000 };
  const pick = (options) => computeStageCompRecommendations({ ...base, detection: null, ...options }).routeTree
    .nextPicks.find((candidate) => candidate.championId === kobuko);

  assert.equal(pick({}), undefined);
  for (const detection of [frame(2_000 - 1), frame(10_000, 0.79), frame(10_000, Infinity),
    { ...frame(10_000), shop: [{ ...frame(10_000).shop[0], empty: true }] },
    { ...frame(10_000), augmentModalActive: true }, { ...frame(10_000), tftWindowFound: false }]) {
    assert.equal(pick({ detection }), undefined);
  }
  assert.equal(pick({ detection: frame(10_000) }).inShopNow, true);
  const confirmedUnlocks = observe(emptyMatchUnlocks, 0, frame(10_000)).confirmed;
  const next = pick({ confirmedUnlocks });
  assert.equal(next.inShopNow, false);
  assert.ok(next.rollHitPct > 0);

  const pending = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, kobuko, 'pending_first_refresh'), s19.catalog, '3-2', s19.rules);
  assert.deepEqual(getShopTargetAccess(unit, 5, s19.rules, 'pending_first_refresh'), { normalShop: false, guaranteedFirstRefresh: true });
  const first = pick({ unlockTasks: pending });
  assert.equal(first.pickTag, '解鎖首刷');
  assert.equal(first.guaranteedFirstRefresh, true);
  assert.equal(first.inShopNow, false);
  assert.equal(first.rollHitPct, 0);

  const planned = computeStageCompRecommendations({ ...base, unlockTasks: pending,
    detection: { ...frame(10_000), shop: [ordinary] } });
  assert.equal(planned.routeTree.nextPicks.find(({ championId }) => championId === ordinary.championId).inShopNow, true);
});

test('blocked core prevents pin and strategy shop signals, while unknown leaves fallback routes selectable', () => {
  const knownMissed = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, seraphine, 'not_unlocked', 2, '3-2'), s19.catalog, '3-2', s19.rules);
  const unknown = resolveUnlockTasks(emptyMatchUnlocks, s19.catalog, '3-2', s19.rules);
  const guide = s19.comps.comps.find((entry) => entry.id === 'kda_neeko_seraphine_reroll');
  const ordinary = liveStats.liveComps.find((route) => route.builds.every((build) => build.championId !== seraphine)
    && route.activationLevel >= 8);
  assert.match(describeRouteBlock(s19, comp, {}, knownMissed), /已錯過/);
  assert.match(describeRouteBlock(s19, guide, {}, knownMissed), /已錯過/);
  assert.equal(describeRouteBlock(s19, comp, {}, unknown), null);
  assert.equal(describeRouteBlock(s19, guide, {}, unknown), null);
  assert.equal(describeRouteBlock(s19, ordinary, {}, knownMissed), null);

  const base = { s19, liveStats: { ...liveStats, liveComps: [comp, ordinary] }, currentStageNum: 3, currentLevel: 5,
    currentHp: 80, gold: 60, selectedComponentIds: [], boardUnitIds: [], benchUnitIds: [], pinnedCompId: comp.id,
    unlockTasks: knownMissed, now: 10_000,
    detection: { ...frame(10_000), shop: [{ championId: seraphine, confidence: 0.7, empty: false, slot: 0 }] } };
  const result = computeStageCompRecommendations(base);
  assert.deepEqual(result.recommendations.map((entry) => entry.comp.id), [ordinary.id]);
  assert.ok(result.routeTree.nextPicks.every((entry) => entry.championId !== seraphine));
  assert.ok(result.routeTree.transitionHighlightIds.every((id) => id !== seraphine));

  const shop = [
    ...base.detection.shop,
    { championId: 'DA_Ziggs19', confidence: 0.95, empty: false, slot: 1 },
  ];
  const locked = computeLockedPlan({ s19, comp, round: '3-2', level: 5, gold: 60, hp: 80, boardUnitIds: [], benchUnitIds: [],
    shop, transitionUnitIds: [], componentIds: [], equippedItemIds: [], unlockTasks: knownMissed });
  assert.deepEqual(locked.shopPicks, []);
  assert.match(locked.action, /停止.*刷新/);
  const board = { s19, liveStats, shop, detectedTraits: [], boardUnitIds: ['DA_Neeko19'],
    pinnedCompId: comp.id, stageNum: 3, currentLevel: 5, unlockTasks: knownMissed };
  const score = evaluateShopPickValues(board);
  assert.equal(score.values.has(0), false);
  assert.deepEqual(score, evaluateShopPickValues({ ...board, pinnedCompId: null }));
});

test('the live stat and curated guide pin controls expose the same deadline block', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');
  const { StatsTab } = loadSource('src/components/StatsTab.tsx');
  const { emptyMatchReadings } = loadSource('src/lib/matchReadings.ts');
  const unlockTasks = resolveUnlockTasks(recordManualUnlock(emptyMatchUnlocks, 0, seraphine, 'not_unlocked', 2, '3-2'), s19.catalog, '3-2', s19.rules);
  const ranked = renderToStaticMarkup(React.createElement(StatsTab, {
    s19, liveStats: { ...liveStats, liveComps: [comp] }, pinnedCompId: null, unlockTasks,
  }));
  assert.match(ranked, /disabled="" title="瑟菈紛：人工確認已錯過階段2選秀前期限"/);

  const guideId = 'kda_neeko_seraphine_reroll';
  const guide = s19.comps.comps.find((route) => route.id === guideId);
  const recommendationResult = { recommendations: [], viableRecommendations: [] };
  const previousWindow = global.window;
  try {
    global.window = {};
    const hud = { s19, liveStats, readings: emptyMatchReadings, boardUnitIds: [], benchUnitIds: [],
      selectedComponentIds: [], detection: null, recommendationResult, unlockTasks };
    const picker = renderToStaticMarkup(React.createElement(LiveHudTab, {
      ...hud, config: { pinnedCompId: null, calibration: {} },
    }));
    assert.match(picker, /賭妮可瑟菈紛[^<]*<\/strong><small>[^<]+<\/small><small>瑟菈紛：人工確認已錯過階段2選秀前期限<\/small><button class="btn-secondary" disabled="">鎖定攻略/);
    const pinned = renderToStaticMarkup(React.createElement(LiveHudTab, {
      ...hud, config: { pinnedCompId: guideId, calibration: {} },
      pinnedBlock: describeRouteBlock(s19, guide, {}, unlockTasks),
    }));
    assert.match(pinned, /已暫停鎖定陣容.*已錯過階段2選秀前期限.*我要轉陣.*解除鎖定/);
    assert.doesNotMatch(pinned, /複製代碼|商店取捨/);
  } finally {
    global.window = previousWindow;
  }
});

test('Set 20 mock rules drive custom unlock deadlines and exclusive pairs with zero code changes', () => {
  const s20Catalog = {
    champions: [
      {
        id: 'S20_Vex_Unlock',
        name: '薇可絲',
        cost: 3,
        unlockable: true,
        unlock: { conditions: [{ name: 'S20_Vex_Quest', description: '階段3選秀前裝備3件成品裝', required_value: 3 }] },
      },
      { id: 'S20_Kayn_Shadow', name: '慨影', cost: 4, unlockable: true, unlock: { conditions: [{ name: 'S20_Kayn_S', description: '暗影型態' }] } },
      { id: 'S20_Kayn_Rhaast', name: '慨影', cost: 4, unlockable: true, unlock: { conditions: [{ name: 'S20_Kayn_R', description: '拉亞斯特型態' }] } },
    ],
  };
  const s20Rules = {
    unlock_rules: {
      deadlines: [
        {
          champion_id: 'S20_Vex_Unlock',
          condition_name: 'S20_Vex_Quest',
          before_round: '3-4',
          label_zh_tw: '階段3選秀前',
          reminder_zh_tw: '階段3選秀前合出3件成品裝；請人工記錄進度',
        },
      ],
      exclusive_pairs: [
        {
          champion_ids: ['S20_Kayn_Shadow', 'S20_Kayn_Rhaast'],
          display_prefixes: { S20_Kayn_Shadow: '暗影 ', S20_Kayn_Rhaast: '紅凱 ' },
        },
      ],
    },
  };

  assert.equal(getUnlockUnitName(s20Catalog.champions[1], s20Rules), '暗影 慨影');
  assert.equal(getUnlockUnitName(s20Catalog.champions[2], s20Rules), '紅凱 慨影');

  const beforeDeadline = resolveUnlockTasks(emptyMatchUnlocks, s20Catalog, '3-3', s20Rules);
  assert.match(beforeDeadline.tasks.S20_Vex_Unlock.reason, /階段3選秀前合出3件成品裝/);
  assert.equal(beforeDeadline.tasks.S20_Vex_Unlock.blocked, false);

  const afterDeadlineUnknown = resolveUnlockTasks(emptyMatchUnlocks, s20Catalog, '3-4', s20Rules);
  assert.equal(afterDeadlineUnknown.statuses.S20_Vex_Unlock, 'unknown');
  assert.match(afterDeadlineUnknown.tasks.S20_Vex_Unlock.reason, /已過階段3選秀前期限；紀錄不足/);

  const missedAt34 = resolveUnlockTasks(
    recordManualUnlock(emptyMatchUnlocks, 0, 'S20_Vex_Unlock', 'not_unlocked', 1, '3-4'),
    s20Catalog, '4-1', s20Rules
  );
  assert.equal(missedAt34.tasks.S20_Vex_Unlock.blocked, true);
  assert.match(missedAt34.tasks.S20_Vex_Unlock.reason, /人工確認已錯過階段3選秀前期限/);

  const shadowUnlocked = resolveUnlockTasks(
    recordManualUnlock(emptyMatchUnlocks, 0, 'S20_Kayn_Shadow', 'unlocked'),
    s20Catalog, '4-2', s20Rules
  );
  assert.equal(shadowUnlocked.statuses.S20_Kayn_Rhaast, 'not_unlocked');
  assert.equal(shadowUnlocked.tasks.S20_Kayn_Rhaast.blocked, true);
  assert.match(shadowUnlocked.tasks.S20_Kayn_Rhaast.reason, /暗影 慨影.*互斥/);

  const bothCore = evaluateUnlockRequirements(['S20_Kayn_Shadow', 'S20_Kayn_Rhaast'], beforeDeadline);
  assert.equal(bothCore.blocked, true);
  assert.match(bothCore.blockingReasons[0], /暗影 慨影.*紅凱 慨影/);
});

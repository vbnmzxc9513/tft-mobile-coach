const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');
const { computeLockedPlan, rankPivotRoutes, targetFromGuide } = loadSource('src/lib/lockedPlanEngine.ts');
const { ageMatchReadings, applyDetectedTelemetry, emptyMatchReadings } = loadSource('src/lib/matchReadings.ts');
const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');
const { StatsTab } = loadSource('src/components/StatsTab.tsx');
const { describeCompBlock, evaluateCompEligibility } = loadSource('src/lib/strategy.ts');
const { BoardUnitEditor } = loadSource('src/components/BoardUnitEditor.tsx');

const s19 = {
  catalog: {
    champions: [{ id: 'carry', name: '主C', cost: 3 }, { id: 'tank', name: '主坦', cost: 3 }, { id: 'front', name: '過渡前排', cost: 1 }],
    traits: [],
    components: [{ id: 'rod', short_name: '大棒' }, { id: 'tear', short_name: '水滴' }],
    craftable_items: [{ id: 'staff', name: '法杖', components: ['rod', 'tear'] }],
  },
  comps: { comps: [] },
};
const comp = {
  id: 'pinned', name: '鎖定陣容', tier: 'S', activationLevel: 6, units: ['carry', 'tank', 'support'],
  builds: [
    { championId: 'carry', championName: '輸出棋子', roleLabel: '核心主C', itemIds: ['staff'], items: ['法杖'] },
    { championId: 'tank', championName: '前排棋子', roleLabel: '核心主坦', itemIds: [], items: [] },
  ],
};
const slot = (slot, championId, name) => ({ slot, championId, name });
const shop = [slot(0, 'carry', '主C'), slot(1, 'front', '過渡前排'), slot(2, 'other', '其餘棋子')];
const plan = (overrides = {}) => computeLockedPlan({
  s19, comp, round: '3-2', level: 6, gold: 31, hp: 75, boardUnitIds: ['carry'],
  benchUnitIds: ['carry'], shop, transitionUnitIds: ['front', 'tank'], componentIds: ['rod', 'tear'],
  equippedItemIds: [], ...overrides,
});

test('locked plan prefers development in Stage 1, builds interest at normal gold, and rolls above 50', () => {
  assert.match(plan({ round: '1-3', level: 2 }).action, /開局.*對子.*前排/);
  assert.match(plan().action, /先存利息/);
  assert.match(plan({ gold: 53 }).action, /卡 50 金慢刷/);
  assert.match(plan({ round: '4-2', level: 7, gold: 51, comp: { ...comp, activationLevel: 8 } }).action, /4-2.*升 8/);
});

test('35 HP overrides hoarding and conditional advice respects missing readings', () => {
  assert.match(plan({ gold: 60, hp: 35 }).action, /HP 35.*別硬存 50.*D 牌/);
  assert.match(plan({ level: 5, hp: 32 }).action, /HP 32.*拉等.*止血/);
  assert.match(plan({ hp: null, round: null, gold: null }).action, /確認回合、等級與金錢/);
});

test('shop combines field and bench copies and tracks pairs, upgrades, and item components', () => {
  const result = plan();
  assert.equal(result.shopPicks[0].upgrade, '可升二星');
  assert.equal(plan({ benchUnitIds: [] }).shopPicks[0].upgrade, '湊對子');
  assert.equal(plan({ benchUnitIds: Array(7).fill('carry') }).shopPicks[0].upgrade, '可升三星');
  assert.equal(result.shopPicks[1].tag, '⚡ 過渡');
  assert.deepEqual(result.skip, ['其餘棋子']);
  assert.deepEqual(result.transitionUnitIds, ['front']);
  assert.match(result.coreProgress, /1\/2.*主坦/);
  assert.match(result.itemPlan, /法杖可合/);
  assert.match(plan({ componentIds: ['rod'] }).itemPlan, /缺 水滴/);
  assert.doesNotMatch(plan({ equippedItemIds: ['staff'] }).itemPlan, /可合/);
});

test('locked shop plans reserve gold for core purchases and only promise affordable chained upgrades', () => {
  const offers = [slot(0, 'front', '過渡前排'), slot(1, 'carry', '主C'), slot(2, 'carry', '主C')];
  const short = plan({ gold: 4, benchUnitIds: [], shop: offers }).shopPicks;
  assert.deepEqual(short.map(({ slot }) => slot), [1, 2, 0]);
  assert.equal(short[0].upgrade, '湊對子');
  assert.equal(short[1].upgrade, '');
  assert.match(short[1].purchaseNote, /預算差 2 金/);
  assert.equal(short[2].purchaseNote, '');
  const enough = plan({ gold: 6, benchUnitIds: [], shop: offers }).shopPicks;
  assert.equal(enough[1].upgrade, '連買後可升二星');
  assert.match(enough[2].purchaseNote, /預算差 1 金/);
  assert.ok(plan({ gold: null, shop: offers }).shopPicks.every(({ purchaseNote, upgrade }) =>
    purchaseNote === '待確認金錢' && upgrade === ''));
});

test('milestones cover every stage, identify the current one, and distinguish reroll and fast-9 levels', () => {
  const reroll = plan({ round: '3-2' });
  assert.deepEqual(reroll.milestones.map((step) => step.stage), [1, 2, 3, 4, 5]);
  assert.equal(reroll.milestones[2].state, 'current');
  assert.match(reroll.milestones[2].target, /Lv6 啟動/);
  assert.match(reroll.milestones[0].gear, /法杖/);

  const fast9 = plan({ comp: { ...comp, activationLevel: 9 }, round: '4-2' });
  assert.match(fast9.milestones[3].target, /Lv8 過渡/);
  assert.match(fast9.milestones[4].target, /Lv9 啟動/);
  assert.ok(plan({ round: null }).milestones.every((step) => step.state === 'unverified'));

  const compRoadmap = plan({ roadmap: [
    { stage: 2, targetLevelLabel: '2-5 Lv5', headline: '留三個低費羈絆棋', detail: '留 30 金',
      keyUnits: [{ name: '打工前排' }], unlockReminders: ['解鎖關鍵棋'] },
  ] });
  assert.equal(compRoadmap.milestones[1].target, '2-5 Lv5');
  assert.equal(compRoadmap.milestones[1].units, '打工前排');
  assert.deepEqual(compRoadmap.milestones[1].unlocks, ['解鎖關鍵棋']);
});

test('role loadouts show recipes, count duplicate items, and favor tank gear when low on HP', () => {
  const duplicate = { ...comp, builds: [
    { ...comp.builds[0], itemIds: ['staff', 'staff'], items: ['法杖', '法杖'] },
    { ...comp.builds[1], itemIds: ['staff'], items: ['法杖'] },
  ] };
  const result = plan({ comp: duplicate, equippedItemIds: ['staff'] });
  assert.deepEqual(result.equipment.map((group) => group.items.map((item) => item.observed)), [[true, false], [false]]);
  assert.deepEqual(result.equipment[1].items[0].recipe, ['大棒', '水滴']);
  assert.match(result.itemPlan, /前排棋子 · 法杖可合（大棒＋水滴）/);
  const critical = plan({ comp: duplicate, hp: 32 });
  assert.equal(critical.equipment[0].role, '核心主坦');
  assert.match(critical.itemPlan, /前排棋子/);
});

test('locked rerolls confirm shop access and preserve enough gold to buy a target after refreshing', () => {
  const rules = { ...s19, rules: { shop: { slot_odds_percent_by_level: { '6': [30, 40, 25, 5, 0] } } },
    catalog: { ...s19.catalog, champions: [...s19.catalog.champions, { id: 'late', name: '五費', cost: 5 }] } };
  const route = (id) => ({ ...comp, strategy: { rerollTargetIds: [id] } });
  const blocked = plan({ s19: rules, comp: route('late'), gold: 60 });
  assert.match(blocked.action, /確認解鎖任務與目前等級的商店機率/);
  assert.doesNotMatch(blocked.action, /慢刷五費/);
  assert.match(plan({ s19: rules, comp: route('carry'), gold: 55 }).action, /慢刷 主C 三星/);
  assert.match(plan({ s19: rules, comp: route('carry'), gold: 54 }).action, /有多餘金幣再慢刷/);
  assert.match(plan({ s19: rules, comp: route('carry'), gold: 4, hp: 25 }).action, /不足以同時支付一次刷新與買牌/);
});

test('locked equipment plans share one component inventory across roles and repeated recipes', () => {
  const repeated = { ...comp, builds: [
    { ...comp.builds[0], itemIds: ['staff', 'staff'], items: ['法杖', '法杖'] },
    { ...comp.builds[1], itemIds: ['staff'], items: ['法杖'] },
  ] };
  const single = plan({ comp: repeated });
  assert.deepEqual(single.equipment.map(({ items }) => items.map(({ canCraft }) => canCraft)), [[true, false], [false]]);
  assert.deepEqual(single.equipment[1].items[0].missing, ['大棒', '水滴']);
  const two = plan({ comp: repeated, componentIds: ['rod', 'tear', 'rod', 'tear'] });
  assert.deepEqual(two.equipment.map(({ items }) => items.map(({ canCraft }) => canCraft)), [[true, false], [true]]);
  const lowHp = plan({ comp: repeated, hp: 20 });
  assert.deepEqual(lowHp.equipment.map(({ items }) => items.map(({ canCraft }) => canCraft)), [[true], [false, false]]);
});

test('pivots are opt-in and rank eligible alternatives by board/bench retention', () => {
  const route = (id, score, units) => ({ comp: { ...comp, id, units }, score, windowStatus: 'prepare', transitionBoard: { units: [] } });
  const routes = [route('pinned', 99, []), route('meta', 90, []), route('reuse', 85, ['carry', 'front'])];
  assert.deepEqual(rankPivotRoutes(false, 'pinned', routes, ['carry'], ['front']), []);
  assert.deepEqual(rankPivotRoutes(true, 'pinned', routes, ['carry'], ['front']).map(({ route, retention }) =>
    [route.comp.id, retention]), [['reuse', 100], ['meta', 0]]);
});

test('valid telemetry is timestamped and missed reads keep the last valid values and manual edits', () => {
  assert.equal(emptyMatchReadings.gold.value, null);
  const auto = applyDetectedTelemetry(emptyMatchReadings, { round: '1-4', level: 2, gold: 0, hp: 89 }, {}, 1);
  assert.deepEqual(auto.round, { value: '1-4', source: 'auto', observedAt: 1 });
  assert.deepEqual(auto.gold, { value: 0, source: 'auto', observedAt: 1 });
  const manual = { ...auto, level: { value: 3, source: 'manual' } };
  assert.deepEqual(applyDetectedTelemetry(manual, { round: '1-5', level: 4, hp: 101 }, { level: 100 }, 99), {
    round: { ...auto.round, source: 'auto_recent' },
    gold: { ...auto.gold, source: 'auto_recent' },
    level: manual.level,
    hp: { ...auto.hp, source: 'auto_recent' },
  });
  assert.deepEqual(applyDetectedTelemetry(manual, { level: 5 }, { level: 100 }, 100).level,
    { value: 5, source: 'auto', observedAt: 100 });
});

test('old frames do not refresh the age and a new match clears unobserved data', () => {
  const observed = applyDetectedTelemetry(emptyMatchReadings, { round: '3-2', gold: 11, hp: 78 }, {}, 1000);
  const hidden = applyDetectedTelemetry(observed, { round: '3-3', gold: null }, {}, 3000);
  assert.deepEqual(hidden.gold, { value: 11, source: 'auto_recent', observedAt: 1000 });
  assert.deepEqual(applyDetectedTelemetry(hidden, { gold: 11 }, {}, 45_000, 1000).gold, hidden.gold);
  assert.deepEqual(applyDetectedTelemetry(hidden, undefined, {}, 50_000).gold, hidden.gold);
  assert.deepEqual(ageMatchReadings(observed, 6000).hp, { ...observed.hp, source: 'auto_recent' });
  assert.deepEqual(applyDetectedTelemetry(hidden, { round: '1-2', level: 2 }, {}, 55_000).gold, emptyMatchReadings.gold);
  assert.deepEqual(applyDetectedTelemetry(hidden, { hp: 39 }, {}, 5100).hp,
    { value: 39, source: 'auto', observedAt: 5100 });
});
test('just reaching two stars does not show a three-star reminder', () => {
  assert.doesNotMatch(plan({ benchUnitIds: ['carry', 'carry'] }).upgradeProgress, /三星/);
  assert.match(plan({ benchUnitIds: Array(6).fill('carry') }).upgradeProgress, /差 2 張三星/);
});

test('mobile and desktop show the locked comp even outside the top three, with no alternatives or fabricated telemetry', () => {
  const routes = [1,2,3,4].map((rank) => ({ comp: { ...comp, id: `rank-${rank}`, name: `候選${rank}` }, windowBadge: '', score: 100-rank }));
  for (const isAndroid of [true, false]) {
    global.window = isAndroid ? { tftAndroid: {} } : {};
    const html = renderToStaticMarkup(React.createElement(LiveHudTab, {
      s19, liveStats: { champions: {}, liveComps: [comp] }, config: { pinnedCompId: 'pinned', calibration: {} },
      readings: emptyMatchReadings, currentHp: null, boardUnitIds: [], benchUnitIds: ['carry', 'carry'],
      selectedComponentIds: [], lockedPlan: plan(), pinnedComp: comp, detection: null,
      recommendationResult: { recommendations: [...routes, { comp, isPinned: true }], viableRecommendations: routes },
    }));
    assert.match(html, /已鎖定陣容 · 鎖定陣容/);
    assert.match(html, /主C×2/);
    assert.match(html, /未偵測/);
    assert.match(html, /等級里程碑/);
    assert.match(html, /階段 1.*階段 2.*階段 3.*階段 4.*階段 5\+/);
    assert.match(html, /陣容裝備配置/);
    assert.match(html, /核心主C · 輸出棋子.*法杖/);
    assert.match(html, /核心主坦 · 前排棋子/);
    const readout = html.slice(0, html.indexOf('</section>'));
    assert.doesNotMatch(readout, /2-3|Lv4|18金/);
    assert.doesNotMatch(html, /候選[1-4]/);
  }
  const editor = renderToStaticMarkup(React.createElement(BoardUnitEditor, {
    s19, detection: { shop }, boardUnitIds: [], benchUnitIds: ['carry', 'carry'],
    onAddBenchUnit() {}, onAddBoardUnit() {},
  }));
  assert.match(editor, /備戰區/);
  assert.match(editor, /主C（1）/);
});


test('manual guide locks keep the opening, augments, unlock targets, and published stage notes', () => {
  const current = require('../../S19/current.json');
  const bundle = { current,
    catalog: require(`../../S19/${current.catalog}`), comps: require(`../../S19/${current.comps}`) };
  const pinnedCompId = 'kda_neeko_seraphine_reroll';
  const guide = bundle.comps.comps.find(({ id }) => id === pinnedCompId);
  const pinnedComp = targetFromGuide(guide, bundle);
  const lockedPlan = plan({ s19: bundle, comp: pinnedComp, round: '2-1', level: 3 });
  assert.equal(lockedPlan.guide.conditions, guide.conditions);
  assert.deepEqual(lockedPlan.guide.recommendedAugments, guide.recommended_augments);
  assert.deepEqual(lockedPlan.guide.unlocks.map(({ id }) => id), guide.unlock_targets);
  assert.deepEqual(lockedPlan.milestones.slice(1).map(({ goal }) => goal), Object.values(guide.stage_plan));
  assert.equal(lockedPlan.milestones[1].state, 'current');
  assert.equal(lockedPlan.milestones[1].target, null);
  assert.equal(lockedPlan.action, null);

  const readings = applyDetectedTelemetry(emptyMatchReadings, { round: '2-1', level: 3 }, {}, 1);
  for (const isAndroid of [true, false]) {
    global.window = isAndroid ? { tftAndroid: {} } : {};
    const shared = {
      s19: bundle, liveStats: { champions: {}, liveComps: [] },
      readings, boardUnitIds: [], benchUnitIds: [], selectedComponentIds: [], detection: null,
      recommendationResult: { recommendations: [], viableRecommendations: [] },
    };
    const picker = renderToStaticMarkup(React.createElement(LiveHudTab, {
      ...shared, config: { pinnedCompId: null, calibration: {} }, lockedPlan: null,
    }));
    assert.match(picker, /選擇人工攻略.*賭妮可瑟菈紛.*鎖定攻略/);
    const locked = renderToStaticMarkup(React.createElement(LiveHudTab, {
      ...shared, config: { pinnedCompId, calibration: {} }, lockedPlan, pinnedComp,
    }));
    assert.match(locked, /已鎖定陣容 · 賭妮可瑟菈紛/);
    assert.match(locked, /開局條件.*開局妮可、莉莉亞/);
    assert.match(locked, /攻略推薦增幅.*稜鏡票券/);
    assert.match(locked, /瑟菈紛.*在階段2聯合徵召前重抽4次/);
    assert.match(locked, /match-milestone-current.*2-3 前手動刷新 4 次解鎖瑟菈紛/);
    const stale = renderToStaticMarkup(React.createElement(LiveHudTab, {
      ...shared, config: { pinnedCompId: 'missing-guide', calibration: {} }, lockedPlan: null,
    }));
    assert.match(stale, /資料包中找不到陣容.*解除鎖定/);
  }
});


test('shared HUD records an explicit hero augment choice and the rankings cannot pin an ineligible Annie route', () => {
  const current = require('../../S19/current.json');
  const bundle = { current, rules: require(`../../S19/${current.rules}`),
    catalog: require(`../../S19/${current.catalog}`), comps: require(`../../S19/${current.comps}`) };
  const stats = require(`../../S19/${current.live_stats}`);
  const pinnedCompId = 'cluster_430017';
  const augmentId = 'DA_Annie19_HeroAugment';
  const annie = stats.liveComps.find(({ id }) => id === pinnedCompId);
  const liveStats = { ...stats, liveComps: [annie] };
  const blocked = (choices) => describeCompBlock(evaluateCompEligibility(current.set, annie, choices, bundle.rules), bundle.catalog.augments);
  assert.match(blocked({}), /需確認已選「泰貝爾！我看不到舞台」/);
  assert.match(blocked({ [augmentId]: 'missing' }), /本局未選「泰貝爾！我看不到舞台」/);
  assert.equal(blocked({ [augmentId]: 'selected' }), null);
  assert.equal(evaluateCompEligibility(20, annie, {}, bundle.rules).status, 'eligible');

  const rankings = (augmentChoices, pin = null) => renderToStaticMarkup(React.createElement(StatsTab, {
    s19: bundle, liveStats, pinnedCompId: pin, augmentChoices,
  }));
  assert.match(rankings({}), /disabled="" title="需確認已選「泰貝爾！我看不到舞台」"/);
  assert.doesNotMatch(rankings({ [augmentId]: 'selected' }), /disabled=""/);
  assert.match(rankings({}, pinnedCompId), /解除釘選/);

  for (const isAndroid of [true, false]) {
    global.window = isAndroid ? { tftAndroid: {} } : {};
    const surface = (augmentChoices) => renderToStaticMarkup(React.createElement(LiveHudTab, {
      s19: bundle, liveStats, config: { pinnedCompId, calibration: {} }, detection: null,
      readings: emptyMatchReadings, boardUnitIds: [], benchUnitIds: [], selectedComponentIds: [],
      pinnedBlock: blocked(augmentChoices), pinnedComp: blocked(augmentChoices) ? undefined : annie, lockedPlan: null,
      augmentChoices, onChangeAugmentChoice() {}, recommendationResult: { recommendations: [], viableRecommendations: [] },
    }));
    const waiting = surface({});
    assert.match(waiting, /登記已選增幅.*泰貝爾！我看不到舞台.*<option value="unknown" selected="">未確認/);
    assert.match(waiting, /已暫停鎖定陣容.*需確認已選/);
    assert.doesNotMatch(waiting, /複製代碼/);
    const chosen = surface({ [augmentId]: 'selected' });
    assert.match(chosen, /<option value="selected" selected="">已選/);
    assert.match(chosen, /已鎖定陣容 · Ionic Spark 安妮.*複製代碼/);
  }
});

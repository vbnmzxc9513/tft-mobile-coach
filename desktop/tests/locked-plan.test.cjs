const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');
const { computeLockedPlan, rankPivotRoutes } = loadSource('src/lib/lockedPlanEngine.ts');
const { applyDetectedTelemetry, emptyMatchReadings } = loadSource('src/lib/matchReadings.ts');
const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');
const { BoardUnitEditor } = loadSource('src/components/BoardUnitEditor.tsx');

const s19 = {
  catalog: {
    champions: [{ id: 'carry', name: '主C' }, { id: 'tank', name: '主坦' }, { id: 'front', name: '過渡前排' }],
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

test('pivots are opt-in and rank eligible alternatives by board/bench retention', () => {
  const route = (id, score, units) => ({ comp: { ...comp, id, units }, score, windowStatus: 'prepare', transitionBoard: { units: [] } });
  const routes = [route('pinned', 99, []), route('meta', 90, []), route('reuse', 85, ['carry', 'front'])];
  assert.deepEqual(rankPivotRoutes(false, 'pinned', routes, ['carry'], ['front']), []);
  assert.deepEqual(rankPivotRoutes(true, 'pinned', routes, ['carry'], ['front']).map(({ route, retention }) =>
    [route.comp.id, retention]), [['reuse', 100], ['meta', 0]]);
});

test('telemetry marks only valid observed values auto, preserves manual input temporarily, and clears missing auto fields', () => {
  assert.equal(emptyMatchReadings.gold.value, null);
  const auto = applyDetectedTelemetry(emptyMatchReadings, { round: '1-4', level: 2, gold: 0 }, {}, 1);
  assert.deepEqual(auto.round, { value: '1-4', source: 'auto' });
  assert.deepEqual(auto.gold, { value: 0, source: 'auto', observedAt: 1 });
  const manual = { ...auto, level: { value: 3, source: 'manual' } };
  assert.deepEqual(applyDetectedTelemetry(manual, { round: '1-5', level: 4 }, { level: 100 }, 99), {
    round: { value: null, source: 'unverified' }, gold: { value: 0, source: 'auto_recent', observedAt: 1 }, level: manual.level,
  });
  assert.deepEqual(applyDetectedTelemetry(manual, { level: 5 }, { level: 100 }, 100).level, { value: 5, source: 'auto' });
});

test('gold remains a labelled previous reading for 8 seconds without extending its lifetime', () => {
  const observed = applyDetectedTelemetry(emptyMatchReadings, { round: '2-2', gold: 11 }, {}, 1000);
  const hidden = applyDetectedTelemetry(observed, { round: '2-2', gold: null }, {}, 3000);
  assert.deepEqual(hidden.gold, { value: 11, source: 'auto_recent', observedAt: 1000 });
  assert.deepEqual(applyDetectedTelemetry(hidden, { gold: 11 }, {}, 4500, 1000).gold, hidden.gold);
  assert.deepEqual(applyDetectedTelemetry(hidden, undefined, {}, 9000).gold, emptyMatchReadings.gold);
  assert.deepEqual(applyDetectedTelemetry(hidden, { round: '2-3', gold: null }, {}, 5000).gold, emptyMatchReadings.gold);
  assert.deepEqual(applyDetectedTelemetry(hidden, { gold: 15 }, {}, 5000).gold,
    { value: 15, source: 'auto', observedAt: 5000 });
  const manual = { ...hidden, gold: { value: 23, source: 'manual' } };
  assert.deepEqual(applyDetectedTelemetry(manual, { gold: 15 }, { gold: 5000 }, 5500, 4500).gold, manual.gold);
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

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { withActiveRuleText } = loadSource('src/lib/ruleText.ts');
const { evaluateGoldPr } = loadSource('src/lib/economyEngine.ts');
const { computeStageCompRecommendations } = loadSource('src/lib/compEngine.ts');
const { buildRerollAdvice, shopTierOdds } = loadSource('src/lib/shopFeasibility.ts');
const current = require('../../S19/current.json');
const originalRules = require(`../../S19/${current.rules}`);
const rules = structuredClone(originalRules);
rules.patch = '19.2';
rules.experience.xp_to_next_level['7'] = 72;

test('manual guides, local retrieval and coach answers share the replacement XP and item notes', async (t) => {
  const { targetFromGuide } = loadSource('src/lib/lockedPlanEngine.ts');
  const { retrieveLocalRagContext } = loadSource('src/lib/ragRetriever.ts');
  const { askCoach } = loadSource('electron/aiClient.ts');
  const stats = require(`../../S19/${current.live_stats}`);
  const bundle = {
    current: { ...current, patch: rules.patch },
    catalog: require(`../../S19/${current.catalog}`),
    comps: require(`../../S19/${current.comps}`),
    rules: { ...rules, item_reworks_19_2: { DA_BlueBuff: '新版裝備說明' } },
  };
  const guide = bundle.comps.comps.find((entry) => entry.id === 'jazz_choreo_ahri');
  const updated = targetFromGuide(guide, bundle);
  assert.match(updated.guide.stage_plan['3'], /19\.2 升 8 需要 72 XP/);
  assert.match(guide.stage_plan['3'], /60 XP/, 'The source guide remains usable with its original rules');
  const context = retrieveLocalRagContext({
    query: '升8 經驗 XP', s19: bundle, liveStats: stats, stageNum: 3, currentLevel: 7,
    goldEvaluation: { actionTip: '', interestTip: '' }, boardUnitIds: [], selectedComponentNames: [], routeTree: null,
  });
  assert.match(context.promptBlock, /72 XP/);
  assert.doesNotMatch(context.promptBlock, /60 XP/);
  let system;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    system = JSON.parse(options.body).messages[0].content;
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
  });
  await askCoach({ provider: 'openai', openaiApiKey: 'fixture', openaiBaseUrl: 'https://example.invalid', openaiModel: '' },
    bundle, stats, { messages: [{ role: 'user', text: '升八' }] });
  assert.match(system, /7 升 8 需要 72 XP/);
  assert.match(system, /新版裝備說明/);
  assert.doesNotMatch(system, /60 XP/);
});

test('rule updates change economy, recommendation action and roadmap XP without changing the round', () => {
  assert.equal(withActiveRuleText('4-2 升8需60 XP，19.1 升8需60 XP', rules), '4-2 升8需72 XP，19.2 升8需72 XP');
  assert.equal(withActiveRuleText('升8需60 XP，升9需68 XP', rules), '升8需72 XP，升9需68 XP');
  const economy = evaluateGoldPr({ round: '3-5', stageNum: 3, currentLevel: 7, gold: 40,
    config: originalRules.economy_benchmarks, rules });
  assert.match(economy.benchmark.note, /72 XP/);
  assert.doesNotMatch(economy.benchmark.note, /60 XP/);
  assert.match(economy.methodologyNote, /19.2 升 8 需 72 XP/);
  const liveStats = require(`../../S19/${current.live_stats}`);
  const comp = liveStats.liveComps.find((entry) => entry.activationLevel === 8);
  const result = computeStageCompRecommendations({ s19: { current, rules,
    catalog: require(`../../S19/${current.catalog}`), comps: require(`../../S19/${current.comps}`) },
    liveStats: { ...liveStats, liveComps: [comp] }, currentStageNum: 3, currentLevel: 7,
    selectedComponentIds: [], boardUnitIds: [], pinnedCompId: null, detection: null });
  assert.match(result.topPick.actionNow, /72 XP/);
  assert.match(result.topPick.roadmap.find((node) => node.stage === 3).headline, /72 XP/);
  assert.match(result.topPick.roadmap.find((node) => node.stage === 2).detail, /72 XP/);
});

test('a rules update removes stale XP comparisons from the stage guide', () => {
  const action = originalRules.stage_decision_guide.find((entry) => entry.stage.startsWith('階段 4')).action;
  assert.equal(withActiveRuleText(action, originalRules), action);
  const updated = withActiveRuleText(action, rules);
  assert.match(updated, /注意 19\.2 升 8 要 72 XP！4-1／4-2 拉 8/);
  assert.doesNotMatch(updated, /比 S18|60 XP/);
});

test('fallback economy benchmarks describe level planning without a fixed XP price', () => {
  for (const [round, stageNum] of [['3-5', 3], ['4-1', 4]]) {
    const result = evaluateGoldPr({ round, stageNum, currentLevel: 7, gold: 40 });
    assert.match(result.benchmark.note, /升 8/);
    assert.doesNotMatch(result.benchmark.note, /19\.1|\d+ XP/);
  }
});

test('reroll advice follows reordered shop odds and shares the 5 and 7 cost tier', () => {
  const s19 = { rules, catalog: require(`../../S19/${current.catalog}`) };
  const params = { s19, level: 6, gold: 60, hp: 80, targetIds: ['DA_Ashe19'], unlocks: new Map([['DA_Ashe19', 'unlocked']]) };
  assert.match(buildRerollAdvice(params), /三星/);
  const changed = structuredClone(s19);
  changed.rules.shop.cost_order = [1, 3, 4, 2, 5];
  changed.rules.shop.slot_odds_percent_by_level['6'] = [30, 0, 8, 49, 13];
  assert.equal(shopTierOdds(2, 6, changed.rules), 49);
  assert.equal(shopTierOdds(5, 6, changed.rules), 13);
  assert.equal(shopTierOdds(7, 6, changed.rules), 13);
  assert.match(buildRerollAdvice({ ...params, s19: changed }), /三星/);
  changed.rules.shop.slot_odds_percent_by_level['6'] = [30, 49, 8, 0, 13];
  assert.doesNotMatch(buildRerollAdvice({ ...params, s19: changed }), /慢刷.*三星/);
});

test('web bundle imports renamed files from the replacement manifest', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { buildSync } = require('esbuild');
  const { bundledDataPackModule } = await import('../scripts/bundled-data-pack.mjs');
  const manifest = { catalog: 'next-catalog.json', rules: 'next-rules.json', comps: 'renamed-guide.json', live_stats: 'next-stats.json' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tft-pack-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'current.json'), JSON.stringify(manifest));
    for (const name of Object.values(manifest)) fs.writeFileSync(path.join(dir, name), JSON.stringify({ loaded: name }));
    const contents = bundledDataPackModule(manifest).replaceAll('/@fs/__PACK_ROOT__', dir.replaceAll('\\', '/'));
    const result = buildSync({ stdin: { contents, resolveDir: dir }, bundle: true, platform: 'node', format: 'cjs', write: false });
    const module = { exports: {} };
    new Function('module', 'exports', result.outputFiles[0].text)(module, module.exports);
    assert.equal(module.exports.bundle.comps.loaded, 'renamed-guide.json');
    assert.equal(module.exports.bundle.rules.loaded, 'next-rules.json');
    assert.equal(module.exports.liveStats.loaded, 'next-stats.json');
    assert.throws(() => bundledDataPackModule({ ...manifest, comps: '../wrong.json' }), /Invalid/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

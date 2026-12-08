const { test } = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');

const { evaluateAugmentFit, getAugmentFitPriority } = loadSource('src/lib/augmentFit.ts');
const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');
const { StatsTab } = loadSource('src/components/StatsTab.tsx');
const { HudOverlay } = loadSource('src/HudOverlay.tsx');

const current = require('../../S19/current.json');
const s19 = {
  current,
  catalog: require(`../../S19/${current.catalog}`),
  rules: require(`../../S19/${current.rules}`),
  comps: require(`../../S19/${current.comps}`),
};
const liveStats = require(`../../S19/${current.live_stats}`);

test('hero carry required augment returns unlock badge and suppresses when past activation level', () => {
  const heroRule = s19.rules.hero_carry_strategies[0];
  const champ = s19.catalog.champions.find((unit) => unit.id === heroRule.champion_id);

  const early = evaluateAugmentFit(heroRule.required_augment_id, s19, {
    stageNum: 2,
    currentLevel: 4,
  });
  assert.equal(early.fitLevel, 'unlock');
  assert.equal(early.badge, '解鎖專屬玩法');
  assert.ok(early.reasons.some((reason) => reason.includes(champ.name)));

  const confirmed = evaluateAugmentFit(heroRule.required_augment_id, s19, {
    stageNum: 3,
    currentLevel: 6,
    augmentChoices: { [heroRule.required_augment_id]: 'selected' },
  });
  assert.equal(confirmed.fitLevel, 'unlock');
  assert.ok(confirmed.reasons.some((reason) => reason.includes('已確認')));

  const tooLate = evaluateAugmentFit(heroRule.required_augment_id, s19, {
    stageNum: 4,
    currentLevel: 7,
  });
  assert.equal(tooLate.fitLevel, 'neutral');
  assert.equal(tooLate.badge, null);
  assert.equal(tooLate.suppressed, true);
});

test('pinned comp with recommended_augment_ids returns pinned fit and custom reason note', () => {
  const guide = s19.comps.comps[0];
  const sampleAug = s19.catalog.augments[0];
  const pinnedGuide = {
    ...guide,
    recommended_augment_ids: [sampleAug.id],
    recommended_augment_notes: { [sampleAug.id]: '開局經濟與節奏最穩' },
  };
  const customS19 = {
    ...s19,
    comps: { ...s19.comps, comps: [pinnedGuide] },
  };

  const result = evaluateAugmentFit(sampleAug.id, customS19, {
    pinnedComp: pinnedGuide,
    stageNum: 2,
    currentLevel: 4,
  });
  assert.equal(result.fitLevel, 'pinned');
  assert.equal(result.badge, '契合目前目標');
  assert.deepEqual(result.matchedCompNames, [pinnedGuide.name]);
  assert.ok(result.reasons[0].includes('開局經濟與節奏最穩'));
  assert.ok(getAugmentFitPriority('pinned') > getAugmentFitPriority('unlock'));
  assert.ok(getAugmentFitPriority('unlock') > getAugmentFitPriority('route'));
  assert.ok(getAugmentFitPriority('route') > getAugmentFitPriority('neutral'));
});

test('Fast-9 econ augments and Lv5/6 reroll augments respect stage, level, and econ suppression', () => {
  const fast9Guide = s19.comps.comps.find((comp) => comp.style.includes('速9'));
  const rerollGuide = s19.comps.comps.find((comp) => comp.style.includes('低費'));
  const econAugId = 'DA_LevelUp';
  const rerollAugId = 'DA_PrismaticTicket';

  const enrichedS19 = {
    ...s19,
    comps: {
      ...s19.comps,
      comps: [
        { ...fast9Guide, recommended_augment_ids: [econAugId] },
        { ...rerollGuide, recommended_augment_ids: [rerollAugId] },
      ],
    },
  };

  // Fast-9 allowed in stage <= 3
  const stage2Fast9 = evaluateAugmentFit(econAugId, enrichedS19, {
    pinnedComp: enrichedS19.comps.comps[0],
    stageNum: 2,
    currentLevel: 4,
    goldPr: 35,
  });
  assert.equal(stage2Fast9.fitLevel, 'pinned');
  assert.equal(stage2Fast9.badge, '契合目前目標');

  // Fast-9 allowed in stage 4 when goldPr >= 55
  const richStage4Fast9 = evaluateAugmentFit(econAugId, enrichedS19, {
    pinnedComp: enrichedS19.comps.comps[0],
    stageNum: 4,
    currentLevel: 8,
    goldPr: 70,
  });
  assert.equal(richStage4Fast9.fitLevel, 'pinned');

  // Fast-9 suppressed in stage 4 when goldPr < 55
  const poorStage4Fast9 = evaluateAugmentFit(econAugId, enrichedS19, {
    pinnedComp: enrichedS19.comps.comps[0],
    stageNum: 4,
    currentLevel: 8,
    goldPr: 35,
  });
  assert.equal(poorStage4Fast9.fitLevel, 'neutral');
  assert.equal(poorStage4Fast9.badge, null);
  assert.equal(poorStage4Fast9.suppressed, true);

  // Lv5/6 reroll allowed at Lv5, suppressed at Lv7+
  const lv5Reroll = evaluateAugmentFit(rerollAugId, enrichedS19, {
    pinnedComp: enrichedS19.comps.comps[1],
    stageNum: 3,
    currentLevel: 5,
  });
  assert.equal(lv5Reroll.fitLevel, 'pinned');

  const lv7Reroll = evaluateAugmentFit(rerollAugId, enrichedS19, {
    pinnedComp: enrichedS19.comps.comps[1],
    stageNum: 4,
    currentLevel: 7,
  });
  assert.equal(lv7Reroll.fitLevel, 'neutral');
  assert.equal(lv7Reroll.badge, null);
  assert.equal(lv7Reroll.suppressed, true);
});

test('LiveHudTab, StatsTab, and HudOverlay drop global tier-S augment badges and render contextual fit', () => {
  const heroRule = s19.rules.hero_carry_strategies[0];
  const heroAug = s19.catalog.augments.find((aug) => aug.id === heroRule.required_augment_id);
  const pinnedGuide = s19.comps.comps[0];
  const guideAugName = pinnedGuide.recommended_augments[0];
  const guideAug = s19.catalog.augments.find((aug) => aug.name === guideAugName);

  const detection = {
    timestamp: 1,
    sourceName: 'test',
    tftWindowFound: true,
    scanDurationMs: 8,
    shop: [],
    items: [],
    augmentModalActive: true,
    augments: [
      {
        slot: 0,
        box: { x: 0.2, y: 0.3, w: 0.1, h: 0.1 },
        augmentId: heroAug.id,
        name: heroAug.name,
        rarityLabel: '金級',
        editorialTier: 'S',
        desc: heroAug.description,
        confidence: 0.96,
      },
      {
        slot: 1,
        box: { x: 0.45, y: 0.3, w: 0.1, h: 0.1 },
        augmentId: guideAug.id,
        name: guideAug.name,
        rarityLabel: '稜鏡',
        editorialTier: 'S',
        desc: guideAug.description,
        confidence: 0.96,
      },
    ],
  };

  let liveHtml = '';
  global.window = {};
  try {
    liveHtml = renderToStaticMarkup(React.createElement(LiveHudTab, {
      s19,
      liveStats,
      config: { pinnedCompId: pinnedGuide.id, calibration: {} },
      detection,
      readings: {
        round: { value: '2-1', source: 'manual' },
        level: { value: 4, source: 'manual' },
        gold: { value: 12, source: 'manual' },
        hp: { value: 100, source: 'manual' },
      },
      boardUnitIds: [],
      benchUnitIds: [],
      selectedComponentIds: [],
      pinnedComp: {
        id: pinnedGuide.id,
        name: pinnedGuide.name,
        teamCode: pinnedGuide.team_code,
        activationLevel: 8,
        tier: null,
        units: pinnedGuide.core_units,
        guide: pinnedGuide,
        builds: [],
      },
      recommendationResult: {
        recommendations: [],
        viableRecommendations: [],
        topPick: null,
        pivotSuggestion: null,
        routeTree: null,
      },
    }));
  } finally {
    delete global.window;
  }

  assert.match(liveHtml, /解鎖專屬玩法/);
  assert.match(liveHtml, /契合目前目標/);
  assert.doesNotMatch(liveHtml, /tier-pill tier-S/);

  // Ensure HudOverlay source drops aug.editorialTier and StatsTab has no editorialTier sort/render
  const fs = require('node:fs');
  const path = require('node:path');
  const hudSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'HudOverlay.tsx'), 'utf-8');
  const statsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'StatsTab.tsx'), 'utf-8');
  assert.equal(hudSrc.includes('aug.editorialTier'), false);
  assert.equal(statsSrc.includes('editorialTier'), false);
  assert.ok(typeof HudOverlay === 'function' && typeof StatsTab === 'function');
});

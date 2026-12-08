const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { loadSource } = require('./load-source.cjs');

const matchSpecials = loadSource('src/lib/matchSpecials.ts');
const { LiveHudTab } = loadSource('src/components/LiveHudTab.tsx');

const current = require('../../S19/current.json');
const s19 = {
  current,
  catalog: require(`../../S19/${current.catalog}`),
  rules: require(`../../S19/${current.rules}`),
  comps: require(`../../S19/${current.comps}`),
};
const liveStats = require(`../../S19/${current.live_stats}`);

test('catalog-derived emblem, artifact, and encounter lists work dynamically with zero hardcoded IDs', () => {
  const emblems = matchSpecials.getCatalogEmblems(s19.catalog);
  const artifacts = matchSpecials.getCatalogArtifacts(s19.catalog);
  const encounters = matchSpecials.getCatalogEncounters(s19.catalog);

  assert.equal(emblems.length, 21);
  assert.equal(artifacts.length, 32);
  assert.equal(encounters.length, 25);
  assert.ok(emblems.every((item) => item.id.includes('Emblem') || item.name.includes('徽章')));
  assert.ok(artifacts.every((item) => item.id.includes('Artifact')));

  // Synthetic future set catalog works identically without Set 19 IDs
  const set20Catalog = {
    items: [
      { id: 'DA_Set20_Emblem', name: '未來徽章', image: 'emblem.png' },
      { id: 'DA_Artifact_FutureBlade', name: '未來神器', image: 'artifact.png' },
      { id: 'DA_InfinityEdge', name: '無盡之刃', image: 'ie.png' },
    ],
    encounters: [{ id: 'DA_20_FastStart', name: '極速開局' }],
  };
  assert.deepEqual(matchSpecials.getCatalogEmblems(set20Catalog).map((i) => i.id), ['DA_Set20_Emblem']);
  assert.deepEqual(matchSpecials.getCatalogArtifacts(set20Catalog).map((i) => i.id), ['DA_Artifact_FutureBlade']);
  assert.deepEqual(matchSpecials.getCatalogEncounters(set20Catalog).map((e) => e.id), ['DA_20_FastStart']);
  assert.equal(matchSpecials.classifySpecialItem('DA_InfinityEdge', set20Catalog), null);
});

test('match specials reducers manage emblems, artifacts, holders, encounter, note, and clear cleanly', () => {
  const [emblem] = matchSpecials.getCatalogEmblems(s19.catalog);
  const [artifact] = matchSpecials.getCatalogArtifacts(s19.catalog);
  const [encounter] = matchSpecials.getCatalogEncounters(s19.catalog);
  const [champA, champB] = s19.catalog.champions;

  let state = matchSpecials.createEmptyMatchSpecialState();
  assert.equal(matchSpecials.hasAnyMatchSpecials(state), false);

  state = matchSpecials.addOrUpdateSpecialItem(state, 'emblem', emblem.id, 1);
  assert.equal(state.emblems.length, 1);
  assert.equal(state.emblems[0].count, 1);

  state = matchSpecials.setSpecialItemHolder(state, 'emblem', emblem.id, champA.id);
  assert.deepEqual(state.emblems[0].holderIds, [champA.id]);

  // Increment count and assign second holder, then shrink count back to 1
  state = matchSpecials.addOrUpdateSpecialItem(state, 'emblem', emblem.id, 2);
  state = matchSpecials.setSpecialItemHolder(state, 'emblem', emblem.id, champB.id, 1);
  assert.deepEqual(state.emblems[0].holderIds, [champA.id, champB.id]);

  state = matchSpecials.addOrUpdateSpecialItem(state, 'emblem', emblem.id, 1);
  assert.deepEqual(state.emblems[0].holderIds, [champA.id]);

  // Add artifact, encounter, and note
  state = matchSpecials.addOrUpdateSpecialItem(state, 'artifact', artifact.id, 1, [champB.id]);
  state = matchSpecials.setOpeningEncounter(state, encounter.id);
  state = matchSpecials.setOpeningNote(state, '三金開局');
  assert.equal(matchSpecials.hasAnyMatchSpecials(state), true);
  assert.deepEqual(matchSpecials.countMatchSpecials(state), {
    emblemCount: 1,
    artifactCount: 1,
    hasOpening: true,
    totalEntries: 3,
  });

  const summary = matchSpecials.formatMatchSpecialsSummary(state, s19.catalog);
  assert.ok(summary.includes(emblem.name));
  assert.ok(summary.includes(champA.name));
  assert.ok(summary.includes(artifact.name));
  assert.ok(summary.includes(encounter.name));
  assert.ok(summary.includes('三金開局'));

  // Removing via count <= 0 or removeSpecialItem
  const reduced = matchSpecials.addOrUpdateSpecialItem(state, 'emblem', emblem.id, 0);
  assert.equal(reduced.emblems.length, 0);
  const removedArtifact = matchSpecials.removeSpecialItem(reduced, 'artifact', artifact.id);
  assert.equal(removedArtifact.artifacts.length, 0);

  const cleared = matchSpecials.clearMatchSpecials();
  assert.equal(matchSpecials.hasAnyMatchSpecials(cleared), false);
});

test('mergeDetectedSpecials fuses detected and manual counts via Math.max while keeping manual holders', () => {
  const [emblemA, emblemB] = matchSpecials.getCatalogEmblems(s19.catalog);
  const [artifactA] = matchSpecials.getCatalogArtifacts(s19.catalog);
  const [craftable] = s19.catalog.craftable_items;
  const [champA] = s19.catalog.champions;

  let manual = matchSpecials.createEmptyMatchSpecialState();
  manual = matchSpecials.addOrUpdateSpecialItem(manual, 'emblem', emblemA.id, 1, [champA.id]);
  manual = matchSpecials.addOrUpdateSpecialItem(manual, 'artifact', artifactA.id, 2, [champA.id]);

  const detectedItems = [
    { itemId: emblemA.id },
    { itemId: emblemA.id }, // detected 2 > manual 1 -> fused count 2, keep manual holder
    { itemId: emblemB.id }, // detected only -> added with empty holders
    { itemId: artifactA.id }, // detected 1 < manual 2 -> fused count 2, keep manual holder
    { itemId: craftable.id }, // ordinary craftable -> ignored
  ];

  const fused = matchSpecials.mergeDetectedSpecials(manual, detectedItems, s19.catalog);
  const fusedEmblemA = fused.emblems.find((entry) => entry.itemId === emblemA.id);
  const fusedEmblemB = fused.emblems.find((entry) => entry.itemId === emblemB.id);
  const fusedArtifactA = fused.artifacts.find((entry) => entry.itemId === artifactA.id);

  assert.equal(fusedEmblemA.count, 2);
  assert.deepEqual(fusedEmblemA.holderIds, [champA.id]);
  assert.equal(fusedEmblemB.count, 1);
  assert.deepEqual(fusedEmblemB.holderIds, []);
  assert.equal(fusedArtifactA.count, 2);
  assert.deepEqual(fusedArtifactA.holderIds, [champA.id]);
});

test('LiveHudTab renders collapsible specials editor across desktop and Android with catalog options', () => {
  const [emblem] = matchSpecials.getCatalogEmblems(s19.catalog);
  const [artifact] = matchSpecials.getCatalogArtifacts(s19.catalog);
  const [encounter] = matchSpecials.getCatalogEncounters(s19.catalog);
  const [champ] = s19.catalog.champions;

  let specialState = matchSpecials.createEmptyMatchSpecialState();
  specialState = matchSpecials.addOrUpdateSpecialItem(specialState, 'emblem', emblem.id, 1, [champ.id]);
  specialState = matchSpecials.addOrUpdateSpecialItem(specialState, 'artifact', artifact.id, 1);
  specialState = matchSpecials.setOpeningEncounter(specialState, encounter.id);

  for (const android of [false, true]) {
    global.window = android ? { tftAndroid: {} } : {};
    try {
      const html = renderToStaticMarkup(React.createElement(LiveHudTab, {
        s19,
        liveStats,
        config: { pinnedCompId: null, calibration: {} },
        detection: null,
        readings: {
          round: { value: '2-1', source: 'manual' },
          level: { value: 4, source: 'manual' },
          gold: { value: 12, source: 'manual' },
          hp: { value: 100, source: 'manual' },
        },
        boardUnitIds: [champ.id],
        benchUnitIds: [],
        selectedComponentIds: [],
        specialState,
        fusedSpecialState: specialState,
        recommendationResult: {
          recommendations: [],
          viableRecommendations: [],
          topPick: null,
          pivotSuggestion: null,
          routeTree: null,
        },
      }));
      assert.match(html, /登記徽章、神器與開局（徽章 1 · 神器 1 · 開局）/);
      assert.ok(html.includes(emblem.name));
      assert.ok(html.includes(artifact.name));
      assert.ok(html.includes(encounter.name));
    } finally {
      delete global.window;
    }
  }
});

test('useMatchState resets specialState at both auto match-change and manual 1-1..1-3 reset sites', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useMatchState.ts'), 'utf-8');
  const resetCalls = src.match(/updateSpecialState\(reduceClearMatchSpecials\(\)\)/g) || [];
  assert.ok(resetCalls.length >= 2, `Expected >= 2 match reset calls for specialState, found ${resetCalls.length}`);
  assert.match(src, /if\s*\(next\.match\s*!==\s*before\.match\)[\s\S]{0,220}updateSpecialState\(reduceClearMatchSpecials\(\)\)/);
  assert.match(src, /\/\^1-\[1-3\]\$\/\.test\(round\)[\s\S]{0,220}updateSpecialState\(reduceClearMatchSpecials\(\)\)/);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { inferBoard } = loadSource('src/lib/boardInferenceEngine.ts');
const catalog = require('../../S19/19.1-catalog.json');
const liveStats = require('../../S19/19.1-live-stats.json');
const s19 = { catalog };
const input = (counts, overrides = {}) => ({
  s19, liveStats, activeTraits: Object.entries(counts).map(([name, count]) => ({ name, count })),
  currentLevel: 4, hiddenTraitCount: 0, knownOwnedIds: [], previousBoardIds: [], stageNum: 2, ...overrides,
});

test('complete trait counts recover the exact board', () => {
  const ids = ['DA_Annie19', 'DA_Braum19', 'DA_Olaf19', 'DA_Sona19'];
  const counts = Object.fromEntries([...new Set(ids.flatMap((id) => liveStats.champions[id].traits))]
    .map((trait) => [trait, ids.filter((id) => liveStats.champions[id].traits.includes(trait)).length]));
  const result = inferBoard(input(counts));
  assert.equal(result.confidence, 'high');
  assert.equal(result.candidateCount, 1);
  assert.deepEqual(result.inferredUnitIds, ids);
  assert.deepEqual(result.lockedCertainIds, ids);
  assert.equal(result.emblemSuspected, false);
});

test('a one-count residual remains a hypothesis instead of certain board evidence', () => {
  const result = inferBoard(input({
    '重裝戰士': 4, IllBeats: 1, '奧術大師': 1, 'Ionic Spark': 1, '合作': 1, '搖滾樂': 1, '殺五社': 1,
  }, { hiddenTraitCount: 1 }));
  for (const id of ['DA_Annie19', 'DA_Braum19', 'DA_Olaf19']) {
    assert.ok(result.inferredUnitIds.includes(id));
  }
  assert.deepEqual(result.lockedCertainIds, []);
  assert.equal(result.confidence, 'low');
  assert.equal(result.emblemSuspected, true);
});

test('known held units and earlier certain units resolve ties without exceeding the level cap', () => {
  const blank = input({ 'Ionic Spark': 1 }, { currentLevel: 1 });
  assert.ok(inferBoard(blank).candidateCount > 1);
  assert.deepEqual(inferBoard({ ...blank, knownOwnedIds: ['DA_Elise19'], previousBoardIds: ['DA_Lux19'] }).inferredUnitIds, ['DA_Elise19']);
  assert.deepEqual(inferBoard({ ...blank, knownOwnedIds: ['DA_Elise19'], previousBoardIds: ['DA_Lux19'] }).lockedCertainIds, []);
  assert.deepEqual(inferBoard({ ...blank, previousBoardIds: ['DA_Lux19'] }).inferredUnitIds, ['DA_Lux19']);
  assert.deepEqual(inferBoard(input({ 'Ionic Spark': null })).inferredUnitIds, []);
});

test('pinned and previously held units cannot turn an ambiguous trait into confirmed placement', () => {
  const result = inferBoard(input({ 'Ionic Spark': 1 }, {
    currentLevel: 1, knownOwnedIds: ['DA_Elise19'], previousBoardIds: ['DA_Elise19'], pinnedCompUnitIds: ['DA_Elise19'],
  }));
  assert.deepEqual(result.inferredUnitIds, ['DA_Elise19']);
  assert.deepEqual(result.lockedCertainIds, []);
  assert.ok(result.candidateCount > 1);
  assert.equal(result.confidence, 'low');
});

test('conflicting or weak OCR counts cannot certify a board', () => {
  for (const activeTraits of [
    [{ name: '重裝戰士', count: 1, confidence: 0.5 }],
    [{ name: '重裝戰士', count: 1 }, { name: '重裝戰士', count: 4 }],
    [{ name: '重裝戰士', count: 1 }, { name: '搖滾樂', count: null }],
  ]) {
    const result = inferBoard(input({}, { activeTraits }));
    assert.deepEqual(result.lockedCertainIds, []);
    assert.equal(result.confidence, 'low');
  }
});

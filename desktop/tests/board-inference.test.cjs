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

test('2-7 Lv4 locks Annie, Braum, and Olaf with a one-count residual', () => {
  const result = inferBoard(input({
    '重裝戰士': 4, IllBeats: 1, '奧術大師': 1, 'Ionic Spark': 1, '合作': 1, '搖滾樂': 1, '殺五社': 1,
  }, { hiddenTraitCount: 1 }));
  for (const id of ['DA_Annie19', 'DA_Braum19', 'DA_Olaf19']) {
    assert.ok(result.lockedCertainIds.includes(id));
    assert.ok(result.inferredUnitIds.includes(id));
  }
  assert.equal(result.emblemSuspected, true);
});

test('known held units and earlier certain units resolve ties without exceeding the level cap', () => {
  const blank = input({ 'Ionic Spark': 1 }, { currentLevel: 1 });
  assert.ok(inferBoard(blank).candidateCount > 1);
  assert.deepEqual(inferBoard({ ...blank, knownOwnedIds: ['DA_Elise19'], previousBoardIds: ['DA_Lux19'] }).inferredUnitIds, ['DA_Elise19']);
  assert.deepEqual(inferBoard({ ...blank, previousBoardIds: ['DA_Lux19'] }).inferredUnitIds, ['DA_Lux19']);
  assert.deepEqual(inferBoard(input({ 'Ionic Spark': null })).inferredUnitIds, []);
});

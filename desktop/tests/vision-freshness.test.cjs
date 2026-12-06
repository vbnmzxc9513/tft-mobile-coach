const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadSource } = require('./load-source.cjs');
const { getFreshDecisionFrame, isVisionEvidenceFresh, getNextVisionEvidenceDeadline } = loadSource('src/lib/visionFreshness.ts');

test('paused capture expires all frame decision evidence while preserving the original observation', () => {
  const frame = { timestamp: 10_000, tftWindowFound: true, activeTraits: [{ name: '搖滾樂', count: 2 }], shop: [{ championId: 'DA_Olaf19' }] };
  assert.equal(getFreshDecisionFrame(frame, 18_000), frame);
  assert.equal(getFreshDecisionFrame(frame, 18_001), null);
  assert.equal(getFreshDecisionFrame(frame, 9_999), null);
  assert.equal(getFreshDecisionFrame({ ...frame, tftWindowFound: false }, 10_000), null);
  assert.deepEqual(getFreshDecisionFrame({ ...frame, traitPanelVisible: false }, 10_000).activeTraits, []);
  assert.equal(frame.activeTraits[0].count, 2);
  for (const timestamp of [null, undefined, NaN, Infinity]) assert.equal(isVisionEvidenceFresh(timestamp, 10_000), false);
});

test('the next wall-clock deadline advances after each evidence source expires without a new frame', () => {
  const observations = [10_000, 12_000, null, NaN];
  assert.equal(getNextVisionEvidenceDeadline(observations, 15_000), 18_001);
  assert.equal(getNextVisionEvidenceDeadline(observations, 18_001), 20_001);
  assert.equal(getNextVisionEvidenceDeadline(observations, 20_001), null);
  assert.equal(getNextVisionEvidenceDeadline([30_000], 20_000), null);
});

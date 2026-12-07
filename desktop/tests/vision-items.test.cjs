const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadSource } = require('./load-source.cjs');

const root = path.resolve(__dirname, '..', '..');
const fp = require('../../S19/19.1-fingerprints.json');
const cfg = require('../../S19/vision-config.json');
const stats = require('../../S19/19.1-live-stats.json');
const catalog = require('../../S19/19.1-catalog.json');

const { localVisionMatcher } = loadSource('electron/visionEngine.ts', {
  app: { getPath: () => path.join(root, 'nonexistent-test-cache'), getAppPath: () => path.join(root, 'desktop') },
});
const {
  applyManualItemOverrides,
  evaluateItemCandidates,
  inferItemCategory,
  DEFAULT_DESKTOP_ITEM_THRESHOLDS,
} = loadSource('shared/itemRecognition.ts');
const { collectExplorationEvidence } = loadSource('src/lib/explorationEngine.ts');

localVisionMatcher.reloadFingerprints();

function blendVectors(vecA, weightA, vecB, weightB) {
  const out = new Float32Array(vecA.length);
  for (let i = 0; i < vecA.length; i += 1) {
    out[i] = Math.max(0, Math.min(255, Math.round(vecA[i] * weightA + vecB[i] * weightB)));
  }
  return out;
}

function addDeterministicNoise(vec, amplitude) {
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    const wave = Math.sin(i * 1.73 + 0.4) * amplitude + Math.cos(i * 0.61) * (amplitude * 0.5);
    out[i] = Math.max(0, Math.min(255, Math.round(vec[i] + wave)));
  }
  return out;
}

function createFakeNativeImage(width, height, bgra) {
  return {
    getSize: () => ({ width, height }),
    toBitmap: () => bgra,
    crop: ({ x, y, width: cw, height: ch }) => {
      const out = Buffer.alloc(cw * ch * 4);
      for (let row = 0; row < ch; row += 1) {
        const srcOff = ((y + row) * width + x) * 4;
        bgra.copy(out, row * cw * 4, srcOff, srcOff + cw * 4);
      }
      return createFakeNativeImage(cw, ch, out);
    },
    resize: ({ width: rw, height: rh }) => {
      const out = Buffer.alloc(rw * rh * 4);
      for (let py = 0; py < rh; py += 1) {
        const sy = Math.min(height - 1, Math.floor((py + 0.5) * height / rh));
        for (let px = 0; px < rw; px += 1) {
          const sx = Math.min(width - 1, Math.floor((px + 0.5) * width / rw));
          const src = (sy * width + sx) * 4;
          const dst = (py * rw + px) * 4;
          out[dst] = bgra[src];
          out[dst + 1] = bgra[src + 1];
          out[dst + 2] = bgra[src + 2];
          out[dst + 3] = 255;
        }
      }
      return createFakeNativeImage(rw, rh, out);
    },
  };
}

function paintItemIntoSlot(bgra, imgW, imgH, box, rgbVec, cols, rows) {
  const x0 = Math.round(box.x * imgW);
  const y0 = Math.round(box.y * imgH);
  const w = Math.max(2, Math.round(box.w * imgW));
  const h = Math.max(2, Math.round(box.h * imgH));
  for (let dy = 0; dy < h; dy += 1) {
    const gy = Math.min(rows - 1, Math.floor(dy * rows / h));
    for (let dx = 0; dx < w; dx += 1) {
      const gx = Math.min(cols - 1, Math.floor(dx * cols / w));
      const cIdx = (gy * cols + gx) * 3;
      const pIdx = ((y0 + dy) * imgW + (x0 + dx)) * 4;
      bgra[pIdx] = rgbVec[cIdx + 2];
      bgra[pIdx + 1] = rgbVec[cIdx + 1];
      bgra[pIdx + 2] = rgbVec[cIdx];
      bgra[pIdx + 3] = 255;
    }
  }
}

test('published S19 fingerprints include tagged components, completed items, emblems, and artifacts', () => {
  const counts = { component: 0, completed: 0, emblem: 0, artifact: 0 };
  for (const category of Object.values(fp.item_categories)) {
    counts[category] += 1;
  }
  assert.equal(counts.component, 8);
  assert.equal(counts.completed, 36);
  assert.ok(counts.emblem >= 15, `expected >= 15 emblems, got ${counts.emblem}`);
  assert.ok(counts.artifact >= 25, `expected >= 25 artifacts, got ${counts.artifact}`);
  assert.equal(Object.keys(fp.items).length, Object.keys(fp.item_categories).length);
});

test('localVisionMatcher recognizes components, completed items, emblems, and artifacts with categories', () => {
  const samples = [
    [Object.keys(fp.item_categories).find((id) => fp.item_categories[id] === 'component'), 'component'],
    [Object.keys(fp.item_categories).find((id) => fp.item_categories[id] === 'completed'), 'completed'],
    [Object.keys(fp.item_categories).find((id) => fp.item_categories[id] === 'emblem'), 'emblem'],
    [Object.keys(fp.item_categories).find((id) => fp.item_categories[id] === 'artifact'), 'artifact'],
  ];
  for (const [itemId, expectedCategory] of samples) {
    const decision = localVisionMatcher.matchItemVector(fp.items[itemId], false);
    assert.equal(decision.status, 'matched', `${itemId} should match cleanly`);
    assert.equal(decision.itemId, itemId);
    assert.equal(decision.category, expectedCategory);
    assert.ok(decision.confidence >= 0.99);
  }
});

test('category-aware fallback rejects ambiguous emblems/artifacts instead of misreporting standard items', () => {
  // 1. Cross-category conflict: standard item narrowly leads over artifact -> must NOT report standard item
  const crossConflict = evaluateItemCandidates([
    { id: 'DA_SunfireCape', category: 'completed', score: 0.79 },
    { id: 'DA_Item_Artifact_TalismanOfAscension', category: 'artifact', score: 0.76 },
  ], DEFAULT_DESKTOP_ITEM_THRESHOLDS);
  assert.equal(crossConflict.status, 'unknown');
  assert.equal(crossConflict.reason, 'cross_category_conflict');
  assert.equal(crossConflict.category, 'artifact');

  // 2. Ambiguous emblem margin: two emblems closely tied above 0.80 -> must NOT pick arbitrarily
  const tightEmblems = evaluateItemCandidates([
    { id: 'EmblemA', category: 'emblem', score: 0.84 },
    { id: 'EmblemB', category: 'emblem', score: 0.82 },
  ], DEFAULT_DESKTOP_ITEM_THRESHOLDS);
  assert.equal(tightEmblems.status, 'unknown');
  assert.equal(tightEmblems.reason, 'ambiguous_margin');
  assert.equal(tightEmblems.category, 'emblem');

  // 3. Low-confidence emblem in [0.65, 0.80) band -> unknown low_confidence fallback
  const weakEmblem = evaluateItemCandidates([
    { id: 'EmblemA', category: 'emblem', score: 0.74 },
    { id: 'CompA', category: 'component', score: 0.50 },
  ], DEFAULT_DESKTOP_ITEM_THRESHOLDS);
  assert.equal(weakEmblem.status, 'unknown');
  assert.equal(weakEmblem.reason, 'low_confidence');
  assert.equal(weakEmblem.category, 'emblem');

  // 4. Real-vector blend of two close emblems triggers fallback instead of confident wrong match
  const emblemIds = Object.keys(fp.item_categories).filter((id) => fp.item_categories[id] === 'emblem');
  const blendedEmblems = blendVectors(fp.items[emblemIds[0]], 0.5, fp.items[emblemIds[1]], 0.5);
  const blendedDecision = localVisionMatcher.matchItemVector(blendedEmblems, false);
  assert.equal(blendedDecision.status, 'unknown');

  // 5. Real-vector noisy emblem falls back cleanly to unknown/low_confidence (never misreports standard item)
  const noisyEmblem = addDeterministicNoise(fp.items[emblemIds[0]], 85);
  const noisyDecision = localVisionMatcher.matchItemVector(noisyEmblem, false);
  assert.notEqual(noisyDecision.status, 'matched', 'heavily degraded emblem must not match with false confidence');
  assert.equal(inferItemCategory('Custom_Emblem_X'), 'emblem');
  assert.equal(inferItemCategory('Custom_Artifact_Y'), 'artifact');
});

test('analyzeImage emits emblems/artifacts, routes ambiguous slots to lowConfidenceItems, and preserves manual overrides', () => {
  const width = 1280;
  const height = 720;
  const bgra = Buffer.alloc(width * height * 4, 0xff);
  for (let i = 0; i < bgra.length; i += 4) bgra.fill(18, i, i + 3);

  const slots = cfg.desktop_16x9.itemSlots;
  const [cols, rows] = fp.dims.items;
  const emblemId = Object.keys(fp.item_categories).find((id) => fp.item_categories[id] === 'emblem');
  const artifactId = Object.keys(fp.item_categories).find((id) => fp.item_categories[id] === 'artifact');
  const completedId = 'DA_SunfireCape';
  const closeArtifactId = 'DA_Item_Artifact_TalismanOfAscension';

  paintItemIntoSlot(bgra, width, height, slots[0], fp.items[emblemId], cols, rows);
  paintItemIntoSlot(bgra, width, height, slots[1], fp.items[artifactId], cols, rows);
  // Slot 2: cross-category blend where SunfireCape narrowly leads TalismanOfAscension
  const ambiguousVec = blendVectors(fp.items[completedId], 0.55, fp.items[closeArtifactId], 0.45);
  paintItemIntoSlot(bgra, width, height, slots[2], ambiguousVec, cols, rows);

  const image = createFakeNativeImage(width, height, bgra);
  const calibration = { shopYOffset: 0, augmentYOffset: 0, showBoxes: false };

  const frame = localVisionMatcher.analyzeImage(image, 'League of Legends (TM) Client', true, stats, new Set(), calibration);
  assert.deepEqual(
    frame.items.map(({ slot, itemId, category }) => [slot, itemId, category]),
    [
      [0, emblemId, 'emblem'],
      [1, artifactId, 'artifact'],
    ],
  );
  assert.equal(frame.lowConfidenceItems.length, 1);
  assert.equal(frame.lowConfidenceItems[0].slot, 2);
  assert.equal(frame.lowConfidenceItems[0].status, 'unknown');
  assert.ok(
    ['cross_category_conflict', 'ambiguous_margin', 'low_confidence'].includes(frame.lowConfidenceItems[0].reason),
  );

  // Manual override on ambiguous slot 2 + unslotted manual logged component must both be preserved
  const manualComponentId = catalog.components[0].id;
  const overridden = localVisionMatcher.analyzeImage(
    image,
    'League of Legends (TM) Client',
    true,
    stats,
    new Set(),
    calibration,
    new Set(),
    false,
    'window',
    [
      { slot: 2, itemId: closeArtifactId },
      { itemId: manualComponentId },
    ],
  );
  assert.equal(overridden.lowConfidenceItems.length, 0, 'manual slot override clears low-confidence fallback for that slot');
  assert.deepEqual(
    overridden.items.map(({ slot, itemId, category, manualOverride }) => [slot, itemId, category, Boolean(manualOverride)]),
    [
      [0, emblemId, 'emblem', false],
      [1, artifactId, 'artifact', false],
      [2, closeArtifactId, 'artifact', true],
      [3, manualComponentId, 'component', true],
    ],
  );

  // Exploration evidence keeps manual selectedComponentIds intact and never injects unknown items
  const evidence = collectExplorationEvidence(catalog, [], [], [manualComponentId], frame, 20);
  assert.equal(evidence.components.get(manualComponentId), 1);
  assert.equal(evidence.finished.has(emblemId), true);
  assert.equal(evidence.finished.has(artifactId), true);
  assert.equal(evidence.finished.has(completedId), false);
  assert.equal(evidence.finished.has('unknown'), false);

  // Direct helper check: manual override beats auto-detected item on the same slot
  const merged = applyManualItemOverrides(
    frame.items,
    frame.lowConfidenceItems,
    [{ slot: 0, itemId: artifactId, name: '手動神器' }],
  );
  assert.equal(merged.items[0].itemId, artifactId);
  assert.equal(merged.items[0].manualOverride, true);
  assert.equal(merged.items[0].confidence, 1);
});

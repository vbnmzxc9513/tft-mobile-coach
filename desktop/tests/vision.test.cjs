const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadSource } = require('./load-source.cjs');

const root = path.resolve(__dirname, '..', '..');
const cfg = require('../../S19/vision-config.json');
const samples = cfg.digitTemplates.glyphs;
const { localVisionMatcher } = loadSource('electron/visionEngine.ts', {
  app: { getPath: () => path.join(root, 'nonexistent-test-cache'), getAppPath: () => path.join(root, 'desktop') },
});
localVisionMatcher.reloadFingerprints();
const digits = new Set('0123456789');

function glyphRow(text, noise = false) {
  const width = 50;
  const height = 18;
  const pixels = new Float32Array(width * height).fill(16);
  let x0 = noise ? 6 : 1;
  if (noise) for (let y = 4; y <= 7; y += 1) pixels[y * width + 1] = 255;
  const narrowOne = [
    '010','110','110','010','010','010','010','010','010','010','010','111',
  ];
  for (const char of text) {
    const columns = char === '1' ? 3 : char === '-' ? 4 : 8;
    for (let y = 0; y < 12; y += 1) for (let x = 0; x < columns; x += 1) {
      const bright = char === '1' ? narrowOne[y][x] === '1'
        : char === '-' ? y === 5 || y === 6 : samples[char][y * columns + x] > 128;
      if (bright) pixels[(y + 2) * width + x0 + x] = 240;
    }
    x0 += columns + 2;
  }
  return { pixels, width, height };
}

test('desktop OCR preserves narrow digits, reads round/level fixtures, and drops short coin highlights', () => {
  const rounds = new Set([...digits, '-']);
  const recognize = (sample, chars, removeNoise) => {
    const { pixels, width, height } = glyphRow(sample, removeNoise);
    return localVisionMatcher.recognizeDigitsFromGrayGrid(pixels, width, height, chars, removeNoise, removeNoise ? "gold" : "round")?.text;
  };
  for (const round of ['1-3', '1-4', '2-2', '2-7', '3-3', '4-3']) assert.equal(recognize(round, rounds, false), round);
  for (const level of ['2','3','4','5','6']) assert.equal(recognize(level, digits, false), level);
  for (const gold of ['3','11','29','47']) assert.equal(recognize(gold, digits, true), gold);
  assert.equal(recognize('', digits, false), undefined);
});

test('8×17 ones with long hooks survive aspect correction while a nearly full-height overlay boundary is rejected', () => {
  const width = 38;
  const height = 26;
  const pixels = new Float32Array(width * height).fill(13);
  for (const x of [3, 14]) {
    for (let y = 5; y < 22; y += 1) {
      for (let col = 0; col < 3; col += 1) pixels[y * width + x + 5 + col] = 232;
    }
    for (let row = 0; row < 7; row += 1) {
      for (let col = 0; col < 5; col += 1) if (col + row >= 3) pixels[(5 + row) * width + x + col] = 232;
    }
  }
  const scan = () => localVisionMatcher.recognizeDigitsFromGrayGrid(pixels, width, height, digits, true, 'gold')?.text;
  assert.equal(scan(), '11');
  for (let row = 1; row <= 23; row += 1) for (let col = 0; col < 10; col += 1) pixels[row * width + 27 + col] = 255;
  assert.equal(scan(), '11');
  for (let row = 0; row < height; row += 1) pixels.fill(13, row * width, row * width + 27);
  assert.equal(scan(), undefined);
});

test('gold OCR uses the middle strokes to distinguish a flat-top 3 from a close 5', () => {
  const rows = [
    '01111100', '01111110', '01000001', '00110000', '00110000', '00111100',
    '00011110', '00000111', '00000111', '11010111', '11111110', '01111100',
  ];
  const width = 14;
  const height = 18;
  const pixels = new Float32Array(width * height).fill(16);
  rows.forEach((row, y) => [...row].forEach((value, x) => {
    if (value === '1') pixels[(y + 2) * width + x + 2] = 240;
  }));
  assert.equal(localVisionMatcher.recognizeDigitsFromGrayGrid(pixels, width, height, digits)?.text, '5');
  assert.equal(localVisionMatcher.recognizeDigitsFromGrayGrid(pixels, width, height, digits, true, 'gold')?.text, '3');
});

test('desktop bench pixels use the shared nine-slot layout and classify star badges', () => {
  const { scanBenchSlot, classifyShopGlow } = loadSource('electron/rosterVision.ts');
  const width = 960;
  const height = 540;
  const data = new Uint8Array(width * height * 4);
  const stars = [[54, 132, 192], [244, 229, 216], [72, 213, 249]];
  const boxes = cfg.desktop_16x9.benchSlots;
  const fill = (x, y, w, h, color) => {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) {
      data.set(color, ((y + dy) * width + x + dx) * 4);
    }
  };
  boxes.forEach((box, slot) => {
    const x = Math.round(box.x * width) + 8;
    const y = Math.round(box.y * height) + 10;
    fill(x - 10, y, 8, 4, stars[slot % 3]);
    fill(x, y, 33, slot === 4 ? 1 : 3, [72, 208, 39]);
  });
  const results = boxes.map((box, slot) => scanBenchSlot({ width, height, data }, box, slot));
  assert.deepEqual(results.map((slot) => slot.starLevel), [1, 2, 3, 1, null, 3, 1, 2, 3]);
  assert.equal(results[4].occupied, false);
  assert.equal(classifyShopGlow({ gold: 0.4, cyan: 0 }, [{ gold: 0.38, cyan: 0 }]), null);
  assert.equal(classifyShopGlow({ gold: 0.43, cyan: 0 }, [{ gold: 0.07, cyan: 0 }]), 'upgrade');
});
